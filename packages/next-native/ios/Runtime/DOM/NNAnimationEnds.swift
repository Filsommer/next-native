// DOM end events observe CSS runs. They never hold fill, drive the players or settle an overlay.
// A run belongs to the element, even when layout and the layer each play some of its keyframes.
import UIKit

final class NNAnimationEnds {
    private weak var document: NNDocument?
    private var listeners: [ObjectIdentifier: Int] = [:]
    private var global = 0
    private var timer: Timer?
    private var confirming = false
    private var wake = Double.infinity
    private var pending: [ObjectIdentifier: [String: Run]] = [:]

    private final class Run {
        weak var element: NNElement?
        let name: String
        var slot: Int? // animation occurrence, nil for transitions
        var start: Double
        var elapsed: Double
        var delay: Double
        var end: Double
        var paused: Double?
        var boxKey: String?
        var property: NNProp?
        var destination: NNStyleValue?
        var before: NNStyleValue?
        var duration = 0.0
        var minimumEnd = 0.0
        var away = false
        init(_ el: NNElement, _ name: String, _ slot: Int?, _ start: Double, _ duration: Double, _ delay: Double) {
            element = el
            self.name = name
            self.slot = slot
            self.start = start
            elapsed = duration
            self.delay = delay
            end = start + duration + delay
        }
    }

    init(_ document: NNDocument) { self.document = document }

    static func mask(_ events: [NNValue]?) -> Int {
        guard let events else { return 0 }
        var result = 0
        for e in events {
            if e.string == "onAnimationEnd" { result |= 1 }
            if e.string == "onTransitionEnd" { result |= 2 }
        }
        return result
    }

    // A pushed route can keep its mounted islands in a detached tree. Only that tree
    // has parkedEnv. Never treat an ordinary detached element as a pending navigation.
    private func mounted(_ el: NNElement) -> Bool {
        if let rendered = NNLayoutAnimations.rendered(el, in: document) { return rendered }
        return el.closest { $0.parkedEnv != nil } != nil
    }

    private func interest(_ el: NNElement) -> Int {
        var mask = global, node: NNElement? = el
        while let e = node, mask != 3 {
            mask |= listeners[ObjectIdentifier(e)] ?? 0
            node = e.parent
        }
        return mask
    }

    func listen(_ el: NNElement?, _ mask: Int) {
        let before: Int
        if let el {
            let id = ObjectIdentifier(el)
            before = listeners[id] ?? 0
            if before == mask { return }
            listeners[id] = mask == 0 ? nil : mask
        } else {
            before = global
            global = mask
        }
        if global == 0 && listeners.isEmpty {
            timer?.invalidate()
            document?.animationEnds = nil
        } else if let root = el ?? document?.root, root.style != nil {
            // A ref can subscribe after the mount transaction. Adopt only clocks still playing.
            walk(root, adopt: mask & ~before, now: CACurrentMediaTime())
        }
    }

    func forget(_ el: NNElement) {
        let id = ObjectIdentifier(el)
        pending[id] = nil
        if listeners.removeValue(forKey: id) != nil && listeners.isEmpty && global == 0 {
            timer?.invalidate()
            document?.animationEnds = nil
        }
    }

    private func walk(_ el: NNElement, adopt: Int, now: Double) {
        guard !el.isText, let s = el.cascadeStyle else { return }
        let mask = interest(el)
        let id = ObjectIdentifier(el)
        if let runs = pending[id] {
            for (key, r) in runs where mask & (r.slot == nil ? 2 : 1) == 0 { pending[id]?[key] = nil }
        }
        if adopt & mask != 0, mounted(el) {
            if adopt & mask & 1 != 0 { animations(el, nil, s, now, adopting: true) }
            if adopt & mask & 2 != 0 {
                for (key, tr) in el.box?.view.transitions ?? [:] where tr.end > now {
                    if let old = tr.fromStyle { transitions(el, old, s, now, adopting: key) }
                }
                document?.layoutAnimations.state(of: el)?.observeTransitions(self, el, now)
            }
        }
        for c in el.flowChildren { walk(c, adopt: adopt, now: now) }
    }

    func restyle(_ el: NNElement, _ old: NNComputedStyle?, _ s: NNComputedStyle, _ now: Double) {
        // An ancestor may have no listener of its own.
        if !pending.isEmpty, s.display == "none", el.style?.display != "none", document?.presentsContent(el) != true { hide(el) }
        let mask = interest(el)
        guard mask != 0, NNLayoutAnimations.rendered(el, in: document, own: s) != false else { return }
        if mask & 1 != 0 { animations(el, el.style, s, now) }
        if mask & 2 != 0, let old { transitions(el, old, s, now) }
    }

    func shown(_ el: NNElement, _ s: NNComputedStyle, _ now: Double) {
        if interest(el) & 1 != 0 { animations(el, nil, s, now) }
    }

    private func hide(_ el: NNElement) {
        pending[ObjectIdentifier(el)] = nil
        for c in el.flowChildren { hide(c) }
    }

    // Reconcile after syncRow has resolved changes that were invisible while the row had no view.
    func returned(_ el: NNElement) {
        let id = ObjectIdentifier(el)
        if let runs = pending[id], let s = el.style {
            for (key, r) in runs {
                if let p = r.property, s[p] != r.destination || NNLayoutAnimations.transitionTiming([p], in: s) == nil { pending[id]?[key] = nil; continue }
                r.away = false
                if r.paused == nil { schedule(r.end) }
            }
        }
        for c in el.flowChildren { returned(c) }
    }

    private func animations(_ el: NNElement, _ old: NNComputedStyle?, _ s: NNComputedStyle, _ now: Double, adopting: Bool = false) {
        let id = ObjectIdentifier(el)
        let names = s[.animationName].list ?? []
        if pending[id] == nil && names.allSatisfy({ $0.keyword == "none" }) { return }
        let prior = old?.display == "none" ? nil : old?[.animationName].list
        let changed = !adopting && prior != names
        let previous = changed ? prior.map { NNBoxAnimations.previousSlots($0.map { $0.keyword ?? "" }, names.map { $0.keyword ?? "" }) } : nil
        let runs = pending[id]
        func at(_ p: NNProp, _ i: Int) -> NNStyleValue? { s[p].list.flatMap { $0.isEmpty ? nil : $0[i % $0.count] } }
        if changed, let runs {
            for (key, r) in runs where r.slot != nil { pending[id]?[key] = nil }
        }
        for (i, n) in names.enumerated() {
            let key = "#\(i)"
            guard let name = n.keyword, name != "none", document?.styles.keyframes[name] != nil,
                  at(.animationTimeline, i).map({ $0.keyword == "auto" }) ?? true,
                  at(.animationIterationCount, i)?.keyword != "infinite" else { pending[id]?[key] = nil; continue }
            let active = (at(.animationDuration, i)?.number ?? 0) * (at(.animationIterationCount, i)?.number ?? 1)
            let delay = at(.animationDelay, i)?.number ?? 0
            // Read the old slot before installing the new one. An absent finite run already sent its end.
            let j = changed ? previous?[i] : i
            let existing = j.flatMap { runs?["#\($0)"] }
            if existing == nil, !adopting, let j {
                guard let counts = old?[.animationIterationCount].list, !counts.isEmpty,
                      counts[j % counts.count].keyword == "infinite" else { continue }
            }
            let r = existing ?? Run(el, name, j ?? i, now, active, delay)
            if existing == nil, !adopting, j != nil, let start = clock(el, r), start > 0 { r.start = start }
            r.slot = i
            if adopting {
                // A just-mounted view can still be waiting for its first layout.
                guard existing == nil, let start = clock(el, r) ?? el.box?.view.animations?.pendingStart,
                      start == 0 || start + delay + active > now else { continue }
                if start > 0 { r.start = start }
            }
            if at(.animationPlayState, i)?.keyword == "paused" { r.paused = r.paused ?? now }
            else if let since = r.paused { r.start += now - since; r.paused = nil }
            r.elapsed = active
            r.delay = delay
            r.end = r.start + delay + active
            pending[id, default: [:]][key] = r
            if r.paused == nil && !r.away { schedule(r.end) }
        }
    }

    private func clock(_ el: NNElement, _ r: Run) -> Double? {
        guard let i = r.slot else { return nil }
        let occurrence = el.style?[.animationName].list?.prefix(i).filter { $0.keyword == r.name }.count ?? 0
        let layout = document?.layoutAnimations.state(of: el)?.animationStart(r.name, occurrence)
        let box = el.box?.view
        let clock = box.flatMap { $0.animations?.animationClock(r.name, occurrence, $0) }
        let layer = clock?.start
        r.minimumEnd = clock?.minimumEnd ?? 0
        if layer == 0 || layout == 0 { return 0 }
        if let layer, let layout { return max(layer, layout) }
        return layer ?? layout
    }

    private static let groups = NNBoxAnimations.kinds + [
        ("", [.color, .outlineColor, .textDecorationColor, .caretColor, .fontSize, .fontWeight, .lineHeight,
              .letterSpacing, .outlineWidth, .outlineOffset, .flexGrow, .flexShrink, .boxShadow, .textShadow,
              .borderTopLeftRadius, .borderTopRightRadius, .borderBottomRightRadius, .borderBottomLeftRadius], []),
        ("", [.borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth], ["border"])
    ]

    private func transitions(_ el: NNElement, _ old: NNComputedStyle, _ s: NNComputedStyle, _ now: Double, adopting: String? = nil) {
        let id = ObjectIdentifier(el)
        // Some continuous changes have a computed value but no native interpolation.
        // They still own a CSS clock. Do not infer runs for discrete changes like display.
        for kind in Self.groups where adopting == nil || adopting == kind.key {
            for p in kind.props {
                let key = p.name
                let existing = pending[id]?[key]
                guard old[p] != s[p] || existing != nil else { continue }
                guard let t = NNLayoutAnimations.transitionTiming([p], names: kind.names, in: s) else {
                    pending[id]?[key] = nil
                    continue
                }
                guard old[p] != s[p], adopting == nil || existing == nil else { continue }
                if let existing, now < existing.start + existing.delay, existing.before == s[p] {
                    pending[id]?[key] = nil // reversed before leaving the start value
                    continue
                }
                let r = Run(el, NNHTMLSerializer.cssName(key), nil, now, t.duration, t.delay)
                r.boxKey = kind.key
                r.property = p
                r.destination = s[p]
                r.before = old[p]
                r.duration = t.duration
                pending[id, default: [:]][key] = r
                // Read the native track after this transaction, including reversal shortening.
                schedule(kind.key.isEmpty ? r.end : now)
            }
        }
    }

    func reconcile(_ el: NNElement, _ state: NNLayoutAnimations.State, _ now: Double) {
        let id = ObjectIdentifier(el)
        guard let runs = pending[id] else { return }
        for (key, r) in runs where r.slot == nil && r.boxKey == nil && r.end > now && state.transitionEnd(key) == nil {
            pending[id]?[key] = nil // cancelled before the last sample
        }
    }

    func layout(_ el: NNElement, _ key: String, _ start: Double, _ duration: Double, _ delay: Double, _ now: Double) {
        let id = ObjectIdentifier(el)
        guard interest(el) & 2 != 0, start.isNaN || start + duration + delay > now else { return }
        if let r = pending[id]?[key], !start.isNaN && r.start == start { return }
        let name = key.hasPrefix("--") ? key : NNHTMLSerializer.cssName(key)
        let r = Run(el, name, nil, start.isNaN ? now : start, duration, delay)
        pending[id, default: [:]][key] = r
        schedule(r.end)
    }

    private func schedule(_ end: Double) {
        guard end.isFinite, end < wake else { return }
        timer?.invalidate()
        wake = end
        let t = Timer(timeInterval: max(0, end - CACurrentMediaTime()), repeats: false) { [weak self] _ in
            NNEventLoop.afterEvent { [weak self] in self?.check() }
        }
        timer = t
        RunLoop.main.add(t, forMode: .common)
    }

    // A one-shot display link confirms a frame at or past the deadline. Run JS outside the
    // display link, after layout's own callback, and validate the run again on that turn.
    @objc private func frame(_ link: CADisplayLink) {
        link.invalidate()
        let stamp = link.timestamp
        NNEventLoop.afterEvent { [weak self] in
            self?.confirming = false
            self?.check(frame: stamp)
        }
    }

    private func check(frame: Double = 0) {
        if frame == 0 { wake = .infinity }
        guard let document, document.animationEnds === self else { return }
        let now = CACurrentMediaTime()
        for (id, runs) in pending {
            for (key, r) in runs.sorted(by: { $0.key < $1.key }) where pending[id]?[key] === r && r.paused == nil && !r.away {
                guard let el = r.element, let target = el.isPseudo ? el.parent : el,
                      el.tag != "::before" || target.pseudoBefore === el, el.tag != "::after" || target.pseudoAfter === el,
                      document.element(target.id) === target, mounted(el),
                      interest(el) & (r.slot == nil ? 2 : 1) != 0 else { pending[id]?[key] = nil; continue }
                if el.box == nil && el.closest({ $0.virtual != nil }) != nil { r.away = true; continue }
                if r.slot != nil {
                    if let start = clock(el, r) {
                        if start == 0 && el.box?.view.window != nil && now < r.end + 0.5 { schedule(now + 0.016); continue }
                        if start > 0 { r.end = max(start + r.delay + r.elapsed, r.minimumEnd) }
                    }
                } else if let group = r.boxKey {
                    if !group.isEmpty, let tr = el.box?.view.transitions[group] {
                        r.elapsed = r.duration * tr.shortening
                        r.end = tr.end
                    }
                } else if let end = document.layoutAnimations.state(of: el)?.transitionEnd(key), end.isFinite {
                    r.end = end
                }
                if now < r.end { schedule(r.end); continue }
                if frame < r.end, el.box?.view.window != nil {
                    if !confirming {
                        confirming = true
                        CADisplayLink(target: self, selector: #selector(self.frame(_:))).add(to: .main, forMode: .common)
                    }
                    continue
                }
                pending[id]?[key] = nil
                let pseudo = el.isPseudo ? el.tag : ""
                if r.slot != nil {
                    document.dispatch("animationEnd", at: target, payload: ["animationName": r.name, "elapsedTime": r.elapsed, "pseudoElement": pseudo])
                } else {
                    document.dispatch("transitionEnd", at: target, payload: ["propertyName": r.name, "elapsedTime": r.elapsed, "pseudoElement": pseudo])
                }
                if document.animationEnds !== self { return }
            }
            if pending[id]?.isEmpty == true { pending[id] = nil }
        }
    }
}

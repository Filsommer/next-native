// CSS animations and transitions on Core Animation.
//
// Animations: each @keyframes animation is sampled at 60 Hz into one CAKeyframeAnimation per layer property
// (transform, opacity, background color), evaluating per-keyframe easing and per-function transform interpolation
// in Swift (as CSS defines them, e.g. rotate(0) → rotate(360deg) turns once instead of interpolating two identical
// matrices). Keyframe values may read the element's custom properties (tw-animate-css: `opacity:
// var(--tw-enter-opacity,1)` with `fade-in-0` on the element). Iterations, direction, delay and fill mode map to
// CAMediaTiming. Each surviving occurrence of a name keeps its clock across list edits. Other changes
// (box size, vars, the element's own transform) rebuild it from the same start time, so restyles (presses) never
// restart it. A new animation starts with the commit that first shows it (Core Animation stamps that time on an
// animation added without a begin time), like the web's animation start time at its first painted frame; a rebuild
// before that commit (a popup placed, then placed again) starts afresh too, so no frame is lost to the wait. A Motion
// shim list (runtime keyframes with `--nn-motion-epoch`, the shim's clock) replacing another of the shim's starts at
// the offset between the two clocks the old one had instead, so a running value it emits again goes on where it is.
// `animation-play-state: paused` stops an animation's clock where it is (a speed-0 copy at the elapsed time it holds);
// running again, it continues from there.
//
// Scroll-driven animations (Scroll-driven Animations 1): an animation whose `animation-timeline` is `scroll()`, `view()`
// or a named `scroll-timeline` / `view-timeline` runs on its scroller's offset instead of the clock: built as a speed-0
// animation (its whole range one unit of time) and re-added at the offset's progress from the scroll callbacks (the
// page's NNScreenController.scrollViewDidScroll, an overflow box's contentDidScroll) and after each layout, on the UI
// thread, with no JS. A view timeline follows its subject's layout position in the scroller (no transforms; a sticky
// subject's earliest / latest qualifying offsets) against the scrollport and its insets. `animation-range` in px, % of
// the timeline or a named range (`entry 10%`); outside it the fill mode decides; a scroller that cannot scroll, `none`
// or an unknown name: no effect. Names are looked up as Chrome does (the element's or an ancestor's own, else the one
// declaring descendant of the nearest `timeline-scope` ancestor).
//
// Transitions follow CSS Transitions 1 §3 as Android's (dom/NNAnimations.kt): from the before-change or current value,
// reversals shortened, per-property durations, delays and easings (`transition: opacity 150ms, transform 300ms`), each a
// CAKeyframeAnimation sampled with its easing (steps(), linear()) and colors mixed in Oklab.
//
// Overlays (Presentation/NNOverlays) wait for a closing popup's animations to end before it unmounts, as Base UI
// does on the web: `NNBoxView.animationsEnd()` reads when the layer's animations end (nil while one has not been
// committed yet); `holdsEnd` keeps an exit animation's last frame (instead of the box's own values) until the
// element is gone.

import UIKit
import yoga

final class NNBoxAnimations {
    #if DEBUG
    /// Test hook: launched with `NN_FREEZE_ANIMATIONS=1`, every animation holds its first frame (screenshots are
    /// compared with Chrome's paused first frame).
    private static let frozen = ProcessInfo.processInfo.environment["NN_FREEZE_ANIMATIONS"] != nil
    #endif
    private var style: NNComputedStyle?
    private var table: NNStyleTable?
    private var signature = ""
    private var keys: [String] = []
    /// The animation names last started, and when each started (CACurrentMediaTime, before its delay; nil until the
    /// commit that first shows it).
    private var names: [String] = []
    private var starts: [CFTimeInterval?] = []
    /// The Motion shim's clock the delays of the list last started count from (`--nn-motion-epoch`, s), nil for others.
    private var epoch: CFTimeInterval?
    /** The elapsed time (s) each paused animation holds; nil while it runs. */
    private var held: [CFTimeInterval?] = []
    /// The custom properties the animations were built with (keyframe values read them).
    private var vars: [String: String] = [:], inherited = NNInheritedVars()
    /// Keep the last frame of finite animations until the element goes (a closing overlay part: NNOverlays).
    var holdsEnd = false
    /// The scroll-driven animations on layers: per spec index, what `scrolled` re-adds at the scroller's progress.
    private var scrollDriven: [(index: Int, layer: CALayer, key: String, anim: CAAnimation)] = []
    private var scrollSpecs: [Int: Spec] = [:]
    /// The views with scroll-driven animations (`scrolled` moves them).
    private static let scrollViews = NSHashTable<NNBoxView>.weakObjects()
    /// Per animation, the progress last shown (nil: no effect): an unchanged one is not added again (a long list's rows
    /// off screen hold their first frame); and the elements timeline names resolved to (a lookup may search the page).
    private var shown: [Int: Double?] = [:]
    private var named: [String: Weak] = [:]
    /// Per scroll-driven animation whose keyframes name a timeline range (`entry 20%`), their places in its range as
    /// they were built (empty: inactive, left out); `scrolled` builds them again when they move.
    private var placedOffsets: [Int: [Double]] = [:]
    private struct Weak { weak var element: NNElement? }

    // Match by name and occurrence, as in animationClock. A new copy of a name gets its own clock.
    static func previousSlots(_ old: [String], _ names: [String]) -> [Int?] {
        var slots: [String: [Int]] = [:]
        for i in old.indices.reversed() { slots[old[i], default: []].append(i) }
        return names.map { slots[$0]?.popLast() }
    }

    var pendingStart: Double? { signature.isEmpty ? 0 : nil }

    /// Before delay, as recorded on a rebuild or stamped on the layer at commit. Zero means not stamped yet.
    func animationClock(_ name: String, _ occurrence: Int, _ view: NNBoxView) -> (start: Double?, minimumEnd: Double)? {
        guard let i = names.indices.filter({ names[$0] == name }).dropFirst(occurrence).first else { return nil }
        let prefix = "nn-animation-\(i)-"
        let animation = keys.first { $0.hasPrefix(prefix) }.flatMap { view.layer.animation(forKey: $0) }
            ?? fadeKeys.first { $0.1.hasPrefix(prefix) }.flatMap { $0.0.animation(forKey: $0.1) }
        // Both repeat fields at zero mean one play in CA, even for CSS iteration-count: 0.
        var minimumEnd = 0.0
        if let a = animation, a.repeatCount == 0, a.repeatDuration == 0 {
            minimumEnd = a.beginTime + a.duration * (a.autoreverses ? 2 : 1)
        }
        return (starts[i] ?? animation?.beginTime, minimumEnd)
    }

    func update(_ view: NNBoxView, style: NNComputedStyle, table: NNStyleTable) {
        self.style = style
        self.table = table
        view.setNeedsLayout()
    }

    /// Builds the animations when they, the box size (percentages depend on it) or the values they read changed;
    /// starts only newly added animations.
    func layout(_ view: NNBoxView) {
        guard let s = style, let table else { return }
        let size = view.bounds.size
        let specs = Self.specs(s)
        let base = [NNProp.translate, .rotate, .scale, .transform, .transformOrigin, .opacity, .backgroundColor, .backgroundPosition,
                    .backgroundSize, .backgroundImage].map { "\(s[$0])" }
        let context = view.box.flatMap(NNTransform.context) // the parent's perspective / 3D context (NNTransform)
        // keyframes with a timeline range name, placed on their view timeline now (they move with the subject's size,
        // its scrollport's and the insets: `scrolled` builds them again then)
        var placed: [Int: [Double]] = [:]
        for (i, spec) in specs.enumerated() where spec.timeline != nil {
            if let f = table.keyframes[spec.name], f.contains(where: { $0.range != nil }) { placed[i] = self.placed(spec, f, of: view) ?? [] }
        }
        // Repeat mode, insets or an arriving image can change which axes move at the same box size.
        let tiles = view.gradientLayer?.sublayers?.compactMap { ($0 as? NNBackgroundClipLayer)?.laid }.map { "\($0.slack),\($0.period)" } ?? []
        let signature = "\(specs)|\(size)|\(base)|\(tiles)|\(holdsEnd)|\(context.map { "\($0)" } ?? "")|\(placed.sorted { $0.key < $1.key }.map(\.value))"
        guard signature != self.signature || s.animationVars != vars || s.inheritedVars != inherited else { scrolled(view); return }
        self.signature = signature
        placedOffsets = placed
        vars = s.animationVars
        inherited = s.inheritedVars
        let now = CACurrentMediaTime()
        let started = specs.map(\.name)
        let previous = started == names || names.isEmpty ? nil : Self.previousSlots(names, started)
        // when Core Animation showed the animations being replaced: stamped on the layer's copy at that commit; one
        // no longer on the layer ran to its end (removed on completion), so the rebuilt one stays ended too
        var lag: CFTimeInterval?
        for i in starts.indices {
            if starts[i] == nil {
                let prefix = "nn-animation-\(i)-"
                let added = keys.filter { $0.hasPrefix(prefix) }.map { (view.layer, $0) } + fadeKeys.filter { $0.1.hasPrefix(prefix) }
                let onLayer = added.compactMap { $0.0.animation(forKey: $0.1) }
                if let t = onLayer.map(\.beginTime).first(where: { $0 > 0 }) { starts[i] = t }
                else if !added.isEmpty, onLayer.isEmpty, let j = previous == nil ? i : previous?.firstIndex(of: i),
                        !specs[j].iterations.isInfinite {
                    starts[i] = now - max(specs[j].delay, 0) - specs[j].duration * specs[j].iterations - 0.001
                    continue
                }
            }
            if lag == nil, let e = epoch, let t = starts[i] { lag = t - e }
        }
        if started != names {
            // the Motion shim's lists count their delays from its clock: a list replacing one of the shim's starts at the
            // offset between the two clocks the element's last one had, so a running value emitted again (a negative
            // delay) goes on where it is, as on the web, instead of losing the commit latency (runtime/shims/motion.js)
            let next = s.animationVars["--nn-motion-epoch"].flatMap(Double.init).map { $0 / 1000 }
            // an element an island committed over the launch's kept render: its first animations run on that render's
            // clock (JS/NNLaunchSnapshot), so its entrance goes on where the kept elements' was
            let continued = names.isEmpty ? view.element?.animationStart : nil
            if continued != nil { view.element?.animationStart = nil }
            names = started
            let initial = continued ?? next.flatMap { e in lag.map { e + $0 } }
            let carried = epoch != nil && next != nil ? nil : previous
            starts = specs.indices.map { i in carried?[i].flatMap { starts[$0] } ?? initial }
            held = specs.indices.map { i in carried?[i].flatMap { held[$0] } }
            epoch = next
        }
        keys.forEach { view.layer.removeAnimation(forKey: $0) }
        for (layer, key) in fadeKeys { layer.removeAnimation(forKey: key); (layer as? NNBackgroundClipLayer)?.moving = (false, false) }
        keys = []
        fadeKeys = []
        scrollDriven = []
        scrollSpecs = [:]
        shown = [:]
        named = [:]
        Self.scrollViews.remove(view)
        guard size.width > 0 || size.height > 0 else { return }
        for (i, var spec) in specs.enumerated() {
            guard var frames = table.keyframes[spec.name], !frames.isEmpty else { continue }
            if spec.timeline != nil { // its range is one unit of time, split between the iterations; no delays
                spec.duration = spec.iterations.isFinite && spec.iterations > 0 ? 1 / spec.iterations : 1
                spec.delay = 0
                scrollSpecs[i] = spec
                Self.scrollViews.add(view)
            }
            // a timeline range name's keyframes at their places (outside 0…1 too: no implicit 0 % / 100 % then); on a
            // clock they are ignored (Chrome 158: data/chrome-edge3.json)
            if frames.contains(where: { $0.range != nil }) {
                var at = (placedOffsets[i] ?? []).makeIterator()
                frames = frames.compactMap { f in f.range == nil ? f : spec.timeline == nil ? nil : at.next().map { NNKeyframe(offset: $0, decls: f.decls) } }
                guard !frames.isEmpty else { continue }
            }
            func add(_ layer: CALayer, _ anim: CAAnimation, _ key: String) {
                if spec.timeline != nil { scrollDriven.append((i, layer, key, anim)) } else { layer.add(anim, forKey: key) }
            }
            var start = i < starts.count ? starts[i] : nil
            // a delay is timed from now: its begin time is set here, not stamped at the commit
            if start == nil, spec.delay > 0, i < starts.count { starts[i] = now; start = now }
            // play state: paused holds the elapsed time, running again continues from it
            var pausedAt: CFTimeInterval?
            if i < held.count {
                if spec.paused {
                    if held[i] == nil { held[i] = start.map { max(now - $0, 0) } ?? 0 }
                    pausedAt = held[i]
                } else if let h = held[i] {
                    starts[i] = now - h
                    start = starts[i]
                    held[i] = nil
                }
            }
            for (keyPath, anim) in Self.build(spec, frames: frames, style: s, table: table, size: size, start: start, holdsEnd: holdsEnd,
                                              pausedAt: spec.timeline != nil ? 0 : pausedAt, context: context) {
                let key = "nn-animation-\(i)-\(keyPath)"
                // a glass box fades its content, and its glass materializes instead (NNBoxView+Material.swift)
                if keyPath == "opacity", view.isGlassBox, let keyframes = anim as? CAKeyframeAnimation {
                    for layer in view.fadeLayers {
                        add(layer, anim, key)
                        fadeKeys.append((layer, key))
                    }
                    view.glassFollow(keyframes)
                    continue
                }
                // the background colour on the layer that paints it (the transitions' target): a fill layer (mixed
                // radii, clips, shadows) or a uniformly rounded box's bleed layer (NNBoxView.paintBackground)
                if keyPath == "backgroundColor", let colour = anim as? CAPropertyAnimation, let target = view.fillLayer ?? view.bleedLayer {
                    let moved = colour.copy() as! CAPropertyAnimation
                    if target === view.fillLayer { moved.keyPath = "fillColor" }
                    add(target, moved, key)
                    fadeKeys.append((target, key))
                    continue
                }
                if keyPath == "backgroundPosition", let keyframes = anim as? CAKeyframeAnimation {
                    // on each background layer's clip layer (laid out before the animations), moved by its own tile
                    for case let layer as NNBackgroundClipLayer in view.gradientLayer?.sublayers ?? [] {
                        let t = layer.laid ?? NNBackgroundTile(index: layer.index, style: s, size: size)
                        let moves = keyframes.values?.compactMap { $0 as? [CGFloat] }.map { d in
                            CGPoint(x: t.slack.width * d[0] / 100 + d[1], y: t.slack.height * d[2] / 100 + d[3])
                        } ?? []
                        let (points, times) = Self.folded(moves, period: t.period)
                        // No slack for a percentage, or space ignoring position. Keep the clock for a later
                        // resize even when there is no Core Animation copy to supply a begin time.
                        guard points.contains(where: { $0 != .zero }) else {
                            if start == nil, spec.timeline == nil, i < starts.count { starts[i] = now }
                            continue
                        }
                        let per = keyframes.copy() as! CAKeyframeAnimation
                        per.values = points.map { NSValue(caTransform3D: CATransform3DMakeTranslation($0.x, $0.y, 0)) }
                        per.keyTimes = times.map { NSNumber(value: $0) }
                        layer.moving = (x: (t.period.x ?? 0) > 0, y: (t.period.y ?? 0) > 0)
                        add(layer, per, key)
                        fadeKeys.append((layer, key))
                    }
                    continue
                }
                add(view.layer, anim, key)
                keys.append(key)
            }
        }
        scrolled(view)
    }

    /// Moves the scroll-driven animations of every view to their scrollers' offsets (the scroll callbacks, a layout).
    static func scrolled() {
        for view in scrollViews.allObjects { view.animations?.scrolled(view) }
        NNMotionScroll.scrolled() // Motion's useScroll values (DOM/NNMotionScroll)
    }

    /// Whether a style declares or scopes timeline names (`scroll-timeline-name`, `view-timeline-name`, `timeline-scope`).
    static func namesTimelines(_ s: NNComputedStyle?) -> Bool {
        guard let s else { return false }
        return [NNProp.scrollTimelineName, .viewTimelineName, .timelineScope].contains { s[$0].keyword != "none" }
    }

    /// Whether any view runs scroll-driven animations (only then do timeline name changes matter).
    static var following: Bool { scrollViews.anyObject != nil }

    /// A flush changed, added or removed timeline name declarations (a class change, a declarer removed or moved):
    /// named timelines are looked up again and their followers moved, as a scroll would (Android:
    /// NNDocument.recheckNamedTimelines). Nothing resizes or scrolls then, so `scrolled` would not run.
    static func timelineNamesChanged() {
        for view in scrollViews.allObjects { view.animations?.named = [:] }
        scrolled()
    }

    /// Re-adds the view's scroll-driven animations at their scrollers' progress (none where they have no effect).
    func scrolled(_ view: NNBoxView) {
        // keyframes placed on a view timeline: new places (the subject or its scrollport resized) build them again
        for (i, old) in placedOffsets {
            guard let spec = scrollSpecs[i], let frames = table?.keyframes[spec.name] else { continue }
            let now = placed(spec, frames, of: view) ?? []
            if now.count != old.count || zip(now, old).contains(where: { abs($0 - $1) > 1e-9 }) { signature = ""; layout(view); return }
        }
        guard !scrollDriven.isEmpty else { return }
        var changed: [Int: Double?] = [:]
        for (i, spec) in scrollSpecs {
            // outside its range only a fill shows it (CSS Animations 1 §3.13), at its first or last frame
            let p = progress(spec, of: view).flatMap { p in p >= 0 || spec.fillsBackwards ? p <= 1 || spec.fillsForwards ? min(max(p, 0), 1) : nil : nil }
            if let old = shown[i], old == p { continue }
            shown[i] = .some(p)
            changed[i] = .some(p)
        }
        for (i, layer, key, anim) in scrollDriven {
            guard let entry = changed[i] else { continue }
            guard let p = entry else { layer.removeAnimation(forKey: key); continue }
            let at = anim.copy() as! CAAnimation
            at.timeOffset = p * (1 - 1e-9) // its last frame, not the time it ends at
            layer.add(at, forKey: key)
        }
    }

    /// Where a scroll-driven animation is in its range (0…1, outside it before / after), nil while its timeline is
    /// inactive (no scroller, one that cannot scroll, a subject without a box). The scroller: the page's scroll view for
    /// `scroll(root)`, an overflow box's (`self`, the nearest ancestor's, else the page's: `nearest`, `view()`), or the
    /// named timeline's: a `scroll-timeline`'s own box (<html>'s: the page), a `view-timeline` subject's nearest. The
    /// offset as window.scrollY / scrollTop count it, clamped to the scroll range (no overscroll).
    private func progress(_ spec: Spec, of view: NNBoxView) -> Double? {
        timeline(spec, of: view).flatMap { Self.progress(offset: $0.offset, range: $0.range, view: $0.view, start: spec.rangeStart, end: spec.rangeEnd) }
    }

    /// The places in a scroll-driven animation's range of its keyframes with a timeline range name, in their order; nil
    /// while the timeline is inactive or the range empty.
    private func placed(_ spec: Spec, _ frames: [NNKeyframe], of view: NNBoxView) -> [Double]? {
        guard let t = timeline(spec, of: view) else { return nil }
        var out: [Double] = []
        for f in frames {
            guard let r = f.range else { continue }
            guard let o = Self.keyframeOffset(r, f.offset, range: t.range, view: t.view, start: spec.rangeStart, end: spec.rangeEnd) else { return nil }
            out.append(o)
        }
        return out
    }

    /// A scroll-driven animation's scroller offset, its scroll range and a view timeline's subject geometry (nil:
    /// inactive). The scroller and offset: see `progress`.
    private func timeline(_ spec: Spec, of view: NNBoxView) -> (offset: Double, range: Double, view: NNViewGeometry?)? {
        guard let timeline = spec.timeline, let element = view.box?.owner else { return nil }
        var page: UIScrollView? { Self.pageScroller(of: view) }
        func scroller(_ e: NNElement) -> UIScrollView? { e.box?.view.contentHost as? UIScrollView }
        // the nearest scroll container around `e`: its scroll view and element (the page's, nil: from a fixed box or none)
        func nearest(_ e: NNElement) -> (UIScrollView?, NNElement?) {
            var c = e.style?[.position].keyword == "fixed" ? nil : e.parent
            while let cur = c, scroller(cur) == nil, cur.style?[.position].keyword != "fixed" { c = cur.parent }
            if let cur = c, let sv = scroller(cur) { return (sv, cur) }
            return (page, nil)
        }
        var source: UIScrollView?, axis = "block", port: NNElement?, subject: NNElement?, insets: [NNStyleValue] = []
        if let k = timeline.keyword { // a named timeline: a scroll timeline before a view timeline of the same name
            let cached = named[k]?.element
            guard let found = cached.flatMap({ Self.declares($0, k) ? $0 : nil }) ?? Self.namedTimeline(k, for: element) else { return nil }
            named[k] = Weak(element: found)
            if found.style?[.scrollTimelineName].keyword == k {
                source = found.parent == nil ? page : scroller(found)
                port = found.parent == nil ? nil : found
                axis = found.style?[.scrollTimelineAxis].keyword ?? "block"
            } else {
                subject = found
                axis = found.style?[.viewTimelineAxis].keyword ?? "block"
                insets = found.style?[.viewTimelineInset].list ?? []
                (source, port) = nearest(found)
            }
        } else if let l = timeline.list, l.count == 4, l[0].keyword == "view" { // ["view", axis, inset start, inset end]
            subject = element
            axis = l[1].keyword ?? "block"
            insets = [l[2], l[3]]
            (source, port) = nearest(element)
        } else if let l = timeline.list, l.count == 3 {
            axis = l[2].keyword ?? "block"
            switch l[1].keyword {
            case "root": source = page
            case "self": source = scroller(element)
            default: source = nearest(element).0
            }
        }
        guard let sv = source else { return nil }
        let vertical = axis == "block" || axis == "y", at = Self.position(sv, vertical: vertical)
        var geometry: NNViewGeometry?
        if let subject {
            var root = element
            while let p = root.parent { root = p }
            guard let g = Self.geometry(subject, in: sv, vertical: vertical, padding: (port ?? root).style, insets: insets) else { return nil }
            geometry = g
        }
        return (at.offset, at.range, geometry)
    }

    // MARK: - Scrollers (shared with Motion's useScroll: DOM/NNMotionScroll)

    /// The page's scroll view of the document `view` is in.
    static func pageScroller(of view: UIView) -> UIScrollView? {
        var v: UIView? = view
        while let cur = v, !(cur is NNDocumentView) { v = cur.superview }
        return (v as? NNDocumentView)?.document?.view.superview as? UIScrollView
    }

    /// A scroller's offset on an axis as window.scrollY / scrollTop count it (not clamped: a bounce goes past the range),
    /// its scroll range and its viewport's length (innerHeight / clientHeight), CSS px.
    static func position(_ sv: UIScrollView, vertical: Bool) -> (offset: Double, range: Double, port: Double) {
        let inset = sv.adjustedContentInset
        let offset = vertical ? sv.contentOffset.y + inset.top : sv.contentOffset.x + inset.left
        let port = vertical ? sv.bounds.height - inset.top - inset.bottom : sv.bounds.width - inset.left - inset.right
        let content = vertical ? sv.contentSize.height : sv.contentSize.width
        return (Double(offset), Double(content - port), Double(port))
    }

    /// A box's place in a scroller's content: its border box's offset on the axis from the scroller's padding box at
    /// scroll 0 (`scroller` nil: the page's, from the document's origin), as layout places it (untransformed, as an
    /// offsetTop chain up to a positioned scroller), and its padding box's length (clientHeight / clientWidth).
    static func subject(_ box: NNBox, in scroller: NNBox?, vertical: Bool) -> (inset: Double, length: Double) {
        func border(_ b: NNBox, _ e: YGEdge) -> CGFloat { CGFloat(YGNodeLayoutGetBorder(b.yoga, e)) }
        var p = vertical ? box.layoutFrame.minY : box.layoutFrame.minX
        var v = box.view.superview
        while let cur = v {
            if let b = (cur as? NNBoxView)?.box {
                if b === scroller { p -= border(b, vertical ? .top : .left); break }
                p += vertical ? b.layoutFrame.minY : b.layoutFrame.minX
            }
            v = cur.superview
        }
        let size = vertical ? box.layoutFrame.height - border(box, .top) - border(box, .bottom)
                            : box.layoutFrame.width - border(box, .left) - border(box, .right)
        return (Double(p), Double(max(0, size)))
    }

    /// Whether `e` names a scroll or view timeline `name`.
    private static func declares(_ e: NNElement, _ name: String) -> Bool {
        e.style?[.scrollTimelineName].keyword == name || e.style?[.viewTimelineName].keyword == name
    }

    /// The element whose timeline `name` refers to from `element`, as Chrome 158 looks it up: the element's own or an
    /// ancestor's, else, at the nearest ancestor whose `timeline-scope` names it (or `all`), the one element declaring it
    /// among that ancestor's descendants (a descendant scoping the name hides its subtree); none or several there, or no
    /// such ancestor: inactive (nil). Android twin: NNDocument.namedTimeline. (Scroll-driven Animations 1 §4.2's later "global names" lookup, a sibling found
    /// without a scope and the last of several winning, is not what Chrome does: data/chrome-edge2.json.)
    static func namedTimeline(_ name: String, for element: NNElement) -> NNElement? {
        func scopes(_ e: NNElement) -> Bool {
            let v = e.style?[.timelineScope]
            return v?.keyword == "all" || v?.list?.contains { $0.keyword == name } == true
        }
        var e: NNElement? = element
        while let cur = e {
            if declares(cur, name) { return cur }
            if scopes(cur) {
                var found: [NNElement] = []
                func visit(_ n: NNElement) { for c in n.children where !scopes(c) && found.count < 2 { if declares(c, name) { found.append(c) }; visit(c) } }
                visit(cur)
                return found.count == 1 ? found[0] : nil
            }
            e = cur.parent
        }
        return nil
    }

    /// A view timeline subject's geometry in its scroll view's content on the axis (CSS px): its layout position (its
    /// view's place, transforms left out; a sticky box's container's plus its layout frame: unshifted, with its insets
    /// and containing block), the scrollport's size and the visibility range's insets (`auto`: the scroller's
    /// `scroll-padding`; % of the scrollport). nil: no box, or not in that scroll view.
    private static func geometry(_ subject: NNElement, in sv: UIScrollView, vertical: Bool, padding: NNComputedStyle?, insets: [NNStyleValue]) -> NNViewGeometry? {
        guard let box = subject.box, let container = box.view.superview else { return nil }
        // a point of `from`'s bounds (its own coordinates, origin zero) in the scroll view's content, as laid out
        func origin(_ from: UIView) -> CGPoint? {
            var q = CGPoint.zero, v = from
            while v !== sv {
                guard let up = v.superview else { return nil }
                let a = v.layer.anchorPoint, p = v.layer.position, b = v.bounds
                q.x += p.x - a.x * b.width - b.minX
                q.y += p.y - a.y * b.height - b.minY
                v = up
            }
            return q
        }
        let s = subject.style, sticky = s?[.position].keyword == "sticky"
        guard let q = origin(sticky ? container : box.view) else { return nil }
        let f = box.layoutFrame, i = sv.adjustedContentInset
        let port = Double(vertical ? sv.bounds.height - i.top - i.bottom : sv.bounds.width - i.left - i.right)
        func inset(_ k: Int) -> Double {
            var v = k < insets.count ? insets[k] : .keyword("auto")
            if v.keyword == "auto" { v = padding?[vertical ? (k == 0 ? .scrollPaddingTop : .scrollPaddingBottom) : (k == 0 ? .scrollPaddingLeft : .scrollPaddingRight)] ?? .number(0) }
            switch v { case .number(let n): return n; case .percent(let p): return port * p / 100; default: return 0 }
        }
        let start = sticky ? (vertical ? q.y + f.minY : q.x + f.minX) : (vertical ? q.y : q.x)
        var g = NNViewGeometry(start: Double(start), size: Double(vertical ? f.height : f.width), port: port, insetStart: inset(0), insetEnd: inset(1))
        if sticky, let s {
            let (lo, hi, _) = NNPositioning.limits(box, s, container: container)
            let o = Double(vertical ? q.y : q.x)
            g.sticky = (lo: (vertical ? s[.top] : s[.left]).number, hi: (vertical ? s[.bottom] : s[.right]).number,
                        limitLo: o + Double(vertical ? lo.y : lo.x), limitHi: o + Double(vertical ? hi.y : hi.x))
        }
        return g
    }

    /// The progress at `offset` of a scroll range `range` long (px) between the animation's range start and end; nil
    /// when it cannot scroll (an inactive timeline). The timeline: the scroll range, or a view timeline's cover range
    /// (`view`: its subject's geometry). Range edges: `normal` (the timeline's ends), px from the timeline's start, % of
    /// it, a named range and an offset in it (`cover`, `contain`, `entry`, `exit`, `entry-crossing`, `exit-crossing`,
    /// `scroll`: §3.1; on a scroll timeline every name is its whole range). Its end is after the animation (just over 1:
    /// no effect without a fill), unless the timeline is at its own end there (Web Animations 2's progress timeline
    /// boundary, as Chrome 157: the end keyframe).
    static func progress(offset: Double, range rawRange: Double, view g: NNViewGeometry? = nil, start: NNStyleValue?, end: NNStyleValue?) -> Double? {
        guard let t = attachment(range: rawRange, view: g, start: start, end: end) else { return nil }
        let (a, b) = (t.a, t.b), o = min(max(offset, 0), t.range)
        guard b > a else { return o < a ? -1 : 2 }
        let p = (o - a) / (b - a)
        return p >= 1 && o < t.hi ? max(p, (1.0).nextUp) : p
    }

    /// A keyframe selector's place with a timeline range name (`entry 20%`: `range` "entry", `fraction` 0.2) in the
    /// animation's range (0…1; outside it before / after), as `progress` places the scroll offsets (Scroll-driven
    /// Animations 1 §4.4.2; on a scroll timeline a name is its whole range, as Chrome 158: data/chrome-edge3.json). nil:
    /// inactive, or an empty range.
    static func keyframeOffset(_ range: String, _ fraction: Double, range rawRange: Double, view g: NNViewGeometry? = nil,
                               start: NNStyleValue?, end: NNStyleValue?) -> Double? {
        guard let t = attachment(range: rawRange, view: g, start: start, end: end), t.b > t.a else { return nil }
        let (ra, rb) = t.named(range)
        return (ra + (rb - ra) * fraction - t.a) / (t.b - t.a)
    }

    /// The animation's range on its timeline in scroll offsets (`a`…`b`), the timeline's end (`hi`), the scroll range
    /// and the named ranges; nil when it cannot scroll (an inactive timeline). See `progress`.
    private static func attachment(range rawRange: Double, view g: NNViewGeometry?, start: NNStyleValue?, end: NNStyleValue?)
        -> (a: Double, b: Double, hi: Double, range: Double, named: (String) -> (Double, Double))? {
        // a scroll timeline whose scroller cannot scroll is inactive; a view timeline is not (Chrome 158: a box in an
        // overflow box that does not overflow is at its cover progress)
        guard rawRange > 0.5 || g != nil else { return nil }
        let range = max(rawRange, 0)
        var named: (String) -> (Double, Double) = { _ in (0, range) }
        var lo = 0.0, hi = range
        if let g {
            // where the subject's edge (`k` past its start) meets the scroll offset plus `c`: the earliest or latest such
            // offset (a sticky subject can stay there over a range of offsets)
            func meet(_ k: Double, _ c: Double, latest: Bool) -> Double {
                let plain = g.start + k - c
                guard let st = g.sticky else { return plain }
                func f(_ o: Double) -> Double { // non-increasing in o
                    let d = NNPositioning.shift(CGFloat(g.start), CGFloat(g.start + g.size), CGFloat(o), CGFloat(o + g.port), st.lo, st.hi,
                                                CGFloat(st.limitLo), CGFloat(st.limitHi))
                    return g.start + Double(d) + k - o - c
                }
                let span = abs(g.start - st.limitLo) + abs(st.limitHi - g.start - g.size) + g.port + g.size + 1
                var a = plain - span, b = plain + span
                for _ in 0..<64 { let m = (a + b) / 2; if latest ? f(m) >= 0 : f(m) > 0 { a = m } else { b = m } }
                return latest ? a : b
            }
            let ps = g.insetStart, pe = g.port - g.insetEnd
            let cover = (meet(0, pe, latest: true), meet(g.size, ps, latest: false))
            let first = (meet(0, ps, latest: false), meet(g.size, pe, latest: false)), last = (meet(0, ps, latest: true), meet(g.size, pe, latest: true))
            let contain = (min(first.0, first.1), max(last.0, last.1))
            guard cover.1 > cover.0 else { return nil }
            (lo, hi) = cover
            named = { name in
                switch name {
                case "contain": return contain
                case "entry": return (cover.0, contain.0)
                case "exit": return (contain.1, cover.1)
                case "entry-crossing": return (cover.0, first.1)
                case "exit-crossing": return (last.0, cover.1)
                case "scroll": return (0, range)
                default: return cover
                }
            }
        }
        func at(_ v: NNStyleValue?, _ normal: Double, _ a: Double, _ b: Double) -> Double {
            switch v {
            case .number(let n)?: return a + n
            case .percent(let p)?: return a + (b - a) * p / 100
            case .list(let l)? where l.count == 2:
                if let k = l[0].keyword { let (ra, rb) = named(k); return at(l[1], ra, ra, rb) } // `entry 10%`
                return at(l[0], a, a, b) + at(l[1], a, a, b) - a // calc(% + px)
            default: return normal
            }
        }
        return (at(start, lo, lo, hi), at(end, hi, lo, hi), hi, range, named)
    }

    /// A background layer's moves (evenly timed samples) on axes whose tiles repeat at `period`: folded into one step
    /// back (-step, 0], which looks the same, so the tiles laid for the box (and one more: NNBackgroundClipLayer.moving)
    /// cover it on every frame; where a move passes a whole step the track jumps (two keyframes at that time). An axis
    /// of period 0 does not move (`space`). Returns the values and their key times.
    static func folded(_ moves: [CGPoint], period: (x: CGFloat?, y: CGFloat?)) -> ([CGPoint], [Double]) {
        let px = period.x ?? 0, py = period.y ?? 0
        func fold(_ v: CGFloat, _ p: CGFloat, _ k: CGFloat) -> CGFloat { p > 0 ? v - k * p : v }
        func turn(_ v: CGFloat, _ p: CGFloat) -> CGFloat { p > 0 ? (v / p).rounded(.up) : 0 }
        var moves = moves
        for i in moves.indices { if period.x == 0 { moves[i].x = 0 }; if period.y == 0 { moves[i].y = 0 } }
        guard moves.count > 1, px > 0 || py > 0 else { return (moves, moves.indices.map { Double($0) / Double(max(moves.count - 1, 1)) }) }
        var points: [CGPoint] = [], times: [Double] = []
        let dt = 1 / Double(moves.count - 1)
        for i in 0..<(moves.count - 1) {
            let a = moves[i], b = moves[i + 1]
            // the fractions of this sample interval where a move crosses a whole step (a few per frame at most)
            var cuts: [CGFloat] = [0, 1]
            for (u, v, p) in [(a.x, b.x, px), (a.y, b.y, py)] where p > 0 && u != v {
                let lo = min(u, v), hi = max(u, v)
                var k = (lo / p).rounded(.down) + 1
                while k * p < hi, cuts.count < 64 { cuts.append((k * p - u) / (v - u)); k += 1 }
            }
            cuts.sort()
            for (f0, f1) in zip(cuts, cuts.dropFirst()) where f1 > f0 {
                let mid = CGPoint(x: a.x + (b.x - a.x) * (f0 + f1) / 2, y: a.y + (b.y - a.y) * (f0 + f1) / 2)
                let kx = turn(mid.x, px), ky = turn(mid.y, py)
                for f in [f0, f1] {
                    let p = CGPoint(x: fold(a.x + (b.x - a.x) * f, px, kx), y: fold(a.y + (b.y - a.y) * f, py, ky))
                    let time = (Double(i) + Double(f)) * dt
                    if let last = points.last, last == p, times.last == time { continue }
                    points.append(p); times.append(time)
                }
            }
        }
        return (points, times)
    }

    /// Keyframe opacity animations on a glass box's content and decoration layers.
    private var fadeKeys: [(CALayer, String)] = []

    /// The transition a glass box's appearance follows when one of `props` (or `all`) is transitioned.
    static func glassTransition(from old: NNComputedStyle?, to new: NNComputedStyle, for props: [String]) -> NNGlassTransition? {
        guard old != nil, new.material.isGlass,
              let t = NNLayoutAnimations.transitionTiming(props.compactMap { NNProp.byName[$0]?.first }, names: props, in: new), t.duration > 0 else { return nil }
        return NNGlassTransition(duration: t.duration, delay: t.delay, timing: t.timing)
    }

    // MARK: - Keyframe animations

    private struct Spec: CustomStringConvertible {
        var name: String, duration: Double, timing: NNTimingFunction, delay: Double, iterations: Double, direction: String, fill: String
        var paused: Bool
        /// A scroll timeline (`["scroll", scroller, axis]` or a name), nil for time; the part of its range it plays over.
        var timeline: NNStyleValue? = nil, rangeStart: NNStyleValue? = nil, rangeEnd: NNStyleValue? = nil
        var fillsBackwards: Bool { fill == "backwards" || fill == "both" }
        var fillsForwards: Bool { fill == "forwards" || fill == "both" }
        var description: String { "\(name) \(duration) \(timing) \(delay) \(iterations) \(direction) \(fill) \(paused) \(timeline.map { "\($0) \(String(describing: rangeStart)) \(String(describing: rangeEnd))" } ?? "")" }
    }

    /// Whether an `!important` declaration holds the property: a running animation does not override it (CSS Cascade 5
    /// §6.1: the animation origin is below the important ones).
    static func locked(_ p: NNProp, _ s: NNComputedStyle) -> Bool { !s.important.isEmpty && s.important.contains(p) }

    /// The animation longhands zipped by index (shorter lists repeat, as in CSS).
    private static func specs(_ s: NNComputedStyle) -> [Spec] {
        let names = s[.animationName].list ?? []
        func at(_ p: NNProp, _ i: Int) -> NNStyleValue? { s[p].list.flatMap { $0.isEmpty ? nil : $0[i % $0.count] } }
        return names.enumerated().compactMap { i, n in
            // a scroll timeline ignores the duration (`auto`: its whole range); `none`: no timeline, no effect
            let tl = at(.animationTimeline, i), scroll = tl?.keyword == "auto" || tl == nil ? nil : tl
            guard let name = n.keyword, name != "none", tl?.keyword != "none", let duration = at(.animationDuration, i)?.number,
                  duration > 0 || scroll != nil else { return nil }
            let count = at(.animationIterationCount, i)
            return Spec(name: name, duration: duration, timing: NNTimingFunction(at(.animationTimingFunction, i)),
                        delay: at(.animationDelay, i)?.number ?? 0,
                        iterations: count?.keyword == "infinite" ? .infinity : count?.number ?? 1,
                        direction: at(.animationDirection, i)?.keyword ?? "normal", fill: at(.animationFillMode, i)?.keyword ?? "none",
                        paused: at(.animationPlayState, i)?.keyword == "paused",
                        timeline: scroll, rangeStart: scroll == nil ? nil : at(.animationRangeStart, i), rangeEnd: scroll == nil ? nil : at(.animationRangeEnd, i))
        }
    }

    /// A transform resolved to px: the individual properties and the function list.
    fileprivate struct TransformState {
        var translate: (CGFloat, CGFloat)?, rotate: CGFloat?, scale: (CGFloat, CGFloat)?
        var functions: [(String, [CGFloat])]
        /// A transition's transform-origin (px x, y, z; nil: the style's), as Android's Transform.ox / oy.
        var origin: [CGFloat]? = nil
    }

    fileprivate enum Value {
        case transform(TransformState), number(Double), color(NNColor)
        /// The four border colours, top first.
        case colors([NNColor])
        /// An animated background-position's change from the box's own: [x %, x px, y %, y px] (each background layer
        /// then moves by its tile: NNAnimations.layout).
        case shift([CGFloat])
    }

    private static func build(_ spec: Spec, frames: [NNKeyframe], style s: NNComputedStyle, table: NNStyleTable, size: CGSize,
                              start: CFTimeInterval?, holdsEnd: Bool, pausedAt: CFTimeInterval?, context: NNTransform.Context?) -> [(String, CAAnimation)] {
        // keyframe values read the element's custom properties: its own, then inherited ones, then @property initials
        let lookup: (String) -> String? = { s.animationVars[$0] ?? s.inheritedVars[$0] }
        /// A keyframe declaration's value; templates are finished for the element (nil: invalid, ignored as in CSS).
        func value(_ d: NNDecl) -> NNStyleValue? {
            // `revert-layer` in a keyframe rolls back to the author's value (CSS Cascade 5 §7.4): the element's own
            if d.value == .keyword("revert-layer") { return s[d.prop] }
            guard case .template(let text) = d.value else { return NNStyleResolver.remResolved(d.value, table.rem) }
            guard let t = table.finish(text, lookup: lookup) else { return nil }
            return d.prop.isComposed || d.prop.isColor ? NNCSSText.value(d.prop, t, currentColor: s.color) : NNCSSText.plain(d.prop, t)
        }
        func transformState(_ decls: [NNDecl]?) -> TransformState? {
            var st = baseTransform(s, size: size)
            var touched = decls == nil
            for d in decls ?? [] {
                guard [.transform, .translate, .rotate, .scale].contains(d.prop), !Self.locked(d.prop, s), let v = value(d) else { continue }
                touched = true
                apply(d.prop, v, to: &st, size: size)
            }
            return touched ? st : nil
        }
        // per property: keyframes that set it, plus implicit 0% / 100% stops with the element's own value
        typealias Stop = (offset: Double, value: Value, easing: NNTimingFunction)
        var tracks: [String: [Stop]] = [:]
        // background-position: its change from the box's own (the first layer's; every layer moves by it: shadcn's
        // shimmer has one), each layer then shifted by its tile (Backgrounds 3 §3.6: (area - tile) × % + offset)
        let em = s[.fontSize].number ?? 16
        func position(_ v: NNStyleValue?) -> [Double]? {
            guard let p = v?.list?.first?.list else { return nil }
            let n = p.compactMap { v -> Double? in if case .em(let e) = v { return e * em }; return v.number }
            return n.count == 4 ? n : nil
        }
        let ownPosition = position(s[.backgroundPosition]) ?? [0, 0, 0, 0]
        func shift(_ v: NNStyleValue?) -> Value? { position(v).map { p in .shift((0..<4).map { CGFloat(p[$0] - ownPosition[$0]) }) } }
        for f in frames {
            let easing = f.decls.first { $0.prop == .animationTimingFunction }.map { NNTimingFunction($0.value.list?.first ?? $0.value) } ?? spec.timing
            if let t = transformState(f.decls) { tracks["transform", default: []].append((f.offset, .transform(t), easing)) }
            for d in f.decls where !Self.locked(d.prop, s) {
                switch d.prop {
                case .opacity: if let n = value(d)?.number { tracks["opacity", default: []].append((f.offset, .number(n), easing)) }
                case .backgroundColor: if let c = value(d)?.color { tracks["backgroundColor", default: []].append((f.offset, .color(s.colorMatrix.apply(c)), easing)) }
                case .backgroundPosition: if let v = shift(value(d)) { tracks["backgroundPosition", default: []].append((f.offset, v, easing)) }
                default: break
                }
            }
        }
        func own(_ keyPath: String) -> Value {
            switch keyPath {
            case "transform": return .transform(transformState(nil)!)
            case "opacity": return .number(s[.opacity].number ?? 1)
            case "backgroundPosition": return .shift([0, 0, 0, 0])
            default: return .color(s[.backgroundColor].color.map(s.colorMatrix.apply) ?? .clear)
            }
        }
        var out: [(String, CAAnimation)] = []
        for (keyPath, var stops) in tracks {
            stops.sort { $0.offset < $1.offset }
            if stops.first!.offset > 0 { stops.insert((0, own(keyPath), spec.timing), at: 0) }
            if stops.last!.offset < 1 { stops.append((1, own(keyPath), spec.timing)) }
            let count = min(max(Int(spec.duration * 60), 2), 600)
            var values: [Any] = [], times: [NSNumber] = []
            for k in 0...count {
                var t = Double(k) / Double(count)
                if spec.direction == "reverse" || spec.direction == "alternate-reverse" { t = 1 - t }
                let j = max(stops.lastIndex { $0.offset <= t } ?? 0, 0)
                let a = stops[min(j, stops.count - 1)], b = stops[min(j + 1, stops.count - 1)]
                let u = b.offset > a.offset ? a.easing((t - a.offset) / (b.offset - a.offset)) : 0
                // a steps() interval holds each sample until the next (a key just before it), no blend between them;
                // smooth intervals blend (Android: NNTrack.held)
                if k > 0, case .steps = a.easing, let last = values.last { values.append(last); times.append(NSNumber(value: (Double(k) - 0.01) / Double(count))) }
                values.append(layerValue(interpolate(a.value, b.value, u), style: s, size: size, context: context))
                times.append(NSNumber(value: Double(k) / Double(count)))
            }
            // the background layers move in their clip layers (NNBackgroundClipLayer: the painting area, under the glyph
            // mask of background-clip: text): the clip layer's sublayer transform, run by Core Animation
            let anim = CAKeyframeAnimation(keyPath: keyPath == "backgroundPosition" ? "sublayerTransform" : keyPath)
            anim.values = values
            if values.count > count + 1 { anim.keyTimes = times }
            anim.calculationMode = .linear
            anim.duration = spec.duration
            let alternate = spec.direction.hasPrefix("alternate")
            anim.autoreverses = alternate
            anim.repeatCount = Float(alternate ? spec.iterations / 2 : spec.iterations)
            // a new animation starts with the frame that first shows it (no begin time: CA stamps its commit's, like
            // the web's first painted frame); a rebuild (new box size, new var values) continues from that time
            // (a known start takes a negative delay into its begin time: the animation runs from before that start too,
            // as CSS's, which a Motion shim list carried onto an earlier list's clock shows when this commit is quicker)
            if let start { anim.beginTime = start + spec.delay }
            else if spec.delay < 0 { anim.timeOffset = -spec.delay }
            // a negative delay starts part of the way in and ends that much sooner (CA would wrap round to its start)
            if spec.delay < 0, start == nil, !spec.iterations.isInfinite {
                anim.repeatCount = 0
                anim.repeatDuration = max(spec.duration * spec.iterations + spec.delay, 0)
            }
            let fill = holdsEnd ? (spec.fill == "backwards" || spec.fill == "both" ? "both" : "forwards") : spec.fill
            switch fill {
            case "forwards": anim.fillMode = .forwards
            case "backwards": anim.fillMode = .backwards
            case "both": anim.fillMode = .both
            default: break
            }
            // kept after completion when filling forwards; infinite ones also survive the app going to background
            anim.isRemovedOnCompletion = !(fill == "forwards" || fill == "both" || spec.iterations.isInfinite)
            if let h = pausedAt { // its clock stopped: the frame at the elapsed time it holds
                anim.speed = 0
                anim.beginTime = 0
                anim.timeOffset = max(h - spec.delay, 0)
                anim.isRemovedOnCompletion = false
            }
            if pausedAt == nil, spec.timeline == nil, !spec.iterations.isInfinite {
                asksTopRate(anim, until: (start ?? CACurrentMediaTime()) + spec.delay + spec.duration * spec.iterations)
            }
            #if DEBUG
            if frozen { anim.speed = 0; anim.beginTime = 0; anim.timeOffset = 0 }
            #endif
            out.append((keyPath, anim))
        }
        return out
    }

    private static func baseTransform(_ s: NNComputedStyle, size: CGSize) -> TransformState {
        var st = TransformState(functions: [])
        for p in [NNProp.translate, .rotate, .scale, .transform] { apply(p, s[p], to: &st, size: size) }
        let o = s[.transformOrigin].list ?? []
        st.origin = o.count >= 2 ? [NNTransform.length(o[0], size.width), NNTransform.length(o[1], size.height), o.count > 2 ? NNTransform.length(o[2], 0) : 0]
            : [size.width / 2, size.height / 2, 0]
        return st
    }

    private static func apply(_ p: NNProp, _ v: NNStyleValue, to st: inout TransformState, size: CGSize) {
        switch p {
        case .translate:
            if let l = v.list, l.count == 2 { st.translate = (NNTransform.length(l[0], size.width), NNTransform.length(l[1], size.height)) } else { st.translate = nil }
        case .rotate: st.rotate = v.number.map { CGFloat($0) }
        case .scale:
            if let l = v.list, l.count >= 2 { st.scale = (CGFloat(l[0].number ?? 1), CGFloat(l[1].number ?? 1)) } else { st.scale = nil } // (z: the static matrix's)
        case .transform:
            st.functions = (v.list ?? []).compactMap { fn in
                guard let parts = fn.list, let name = parts.first?.keyword else { return nil }
                let args = parts.dropFirst().enumerated().map { i, a in
                    name == "translate" || name == "translate3d" ? NNTransform.length(a, i == 0 ? size.width : i == 1 ? size.height : 0) : CGFloat(a.number ?? 0)
                }
                return (name, args)
            }
        default: break
        }
    }

    /// `colors`: the space colors mix in (CSS Color 4 §12: Oklab for animations and transitions, as Chrome).
    private static func interpolate(_ a: Value, _ b: Value, _ u: Double, colors: String = "oklab") -> Value {
        let k = CGFloat(u)
        func mix(_ x: CGFloat, _ y: CGFloat) -> CGFloat { x + (y - x) * k }
        switch (a, b) {
        case (.number(let x), .number(let y)): return .number(x + (y - x) * u)
        case (.shift(let x), .shift(let y)): return .shift(zip(x, y).map { mix($0, $1) })
        case (.color(let x), .color(let y)): return .color(x.mixed(with: y, weight: 1 - min(max(u, 0), 1), in: colors))
        case (.colors(let x), .colors(let y)): return .colors(zip(x, y).map { $0.mixed(with: $1, weight: 1 - min(max(u, 0), 1), in: colors) })
        case (.transform(let x), .transform(let y)):
            var out = TransformState(functions: [])
            if let p = x.origin, let q = y.origin { out.origin = zip(p, q).map { mix($0, $1) } }
            if x.translate != nil || y.translate != nil {
                let p = x.translate ?? (0, 0), q = y.translate ?? (0, 0)
                out.translate = (mix(p.0, q.0), mix(p.1, q.1))
            }
            if x.rotate != nil || y.rotate != nil { out.rotate = mix(x.rotate ?? 0, y.rotate ?? 0) }
            if x.scale != nil || y.scale != nil {
                let p = x.scale ?? (1, 1), q = y.scale ?? (1, 1)
                out.scale = (mix(p.0, q.0), mix(p.1, q.1))
            }
            // same function types (a missing list counts as their identities): interpolate the arguments
            let n = max(x.functions.count, y.functions.count)
            let names = (0..<n).map { i in i < x.functions.count ? x.functions[i].0 : y.functions[i].0 }
            let compatible = (0..<n).allSatisfy { i in
                (i >= x.functions.count || x.functions[i].0 == names[i]) && (i >= y.functions.count || y.functions[i].0 == names[i])
            }
            if compatible {
                out.functions = (0..<n).map { i in
                    var p = i < x.functions.count ? x.functions[i].1 : identity(names[i])
                    var q = i < y.functions.count ? y.functions[i].1 : identity(names[i])
                    // a missing rotate3d is a zero rotation about the other's axis
                    if names[i] == "rotate3d", i >= x.functions.count, q.count == 4 { p = Array(q[..<3]) + [0] }
                    if names[i] == "rotate3d", i >= y.functions.count, p.count == 4 { q = Array(p[..<3]) + [0] }
                    return (names[i], zip(p, q).map { mix($0, $1) })
                }
            } else { // mismatched lists: through their 2D decompositions (Android: NNAnimations.kt decomposedMix)
                out.functions = [("matrix", decomposedMix(x.functions, y.functions, u))]
            }
            return .transform(out)
        default: return u < 0.5 ? a : b
        }
    }

    /// Two function lists' matrices interpolated through their 2D decompositions (CSS Transforms 1, the 2D "unmatrix":
    /// translation, scale, angle and the rest of the 2×2 part), as `matrix()` arguments; the Kotlin twin's decomposedMix.
    private static func decomposedMix(_ p: [(String, [CGFloat])], _ q: [(String, [CGFloat])], _ u: Double) -> [CGFloat] {
        func of(_ l: [(String, [CGFloat])]) -> [Double] {
            let m = l.reduce(NNMatrix4.identity) { $0 * NNTransform.function(.list([.keyword($1.0)] + $1.1.map { .number(Double($0)) }), size: .zero) }.m
            var (r0x, r0y, r1x, r1y) = (m[0], m[4], m[1], m[5])
            var sx = hypot(r0x, r0y), sy = hypot(r1x, r1y)
            if r0x * r1y - r0y * r1x < 0 { if r0x < r1y { sx = -sx } else { sy = -sy } } // one axis flipped
            if sx != 0 { r0x /= sx; r0y /= sx }
            if sy != 0 { r1x /= sy; r1y /= sy }
            let angle = atan2(r0y, r0x)
            if angle != 0 { // rotate(-angle)
                let (sn, cs, m11, m12, m21, m22) = (-r0y, r0x, r0x, r0y, r1x, r1y)
                (r0x, r0y, r1x, r1y) = (cs * m11 + sn * m21, cs * m12 + sn * m22, -sn * m11 + cs * m21, -sn * m12 + cs * m22)
            }
            return [m[3], m[7], sx, sy, angle * 180 / .pi, r0x, r0y, r1x, r1y]
        }
        var a = of(p), b = of(q)
        if (a[2] < 0 && b[3] < 0) || (a[3] < 0 && b[2] < 0) { a[2] = -a[2]; a[3] = -a[3]; a[4] += a[4] < 0 ? 180 : -180 }
        if a[4] == 0 { a[4] = 360 }
        if b[4] == 0 { b[4] = 360 }
        if abs(a[4] - b[4]) > 180 { if a[4] > b[4] { a[4] -= 360 } else { b[4] -= 360 } } // not the long way round
        let v = (0..<9).map { a[$0] + (b[$0] - a[$0]) * u }
        let m = (NNMatrix4.translate(v[0], v[1]) * .rotate(0, 0, 1, deg: v[4]) * NNMatrix4(m: [v[5], v[7], 0, 0, v[6], v[8], 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
                 * .scale(v[2], v[3])).m
        return [m[0], m[4], m[1], m[5], m[3], m[7]].map { CGFloat($0) }
    }

    private static func identity(_ name: String) -> [CGFloat] {
        switch name {
        case "scale": return [1, 1]
        case "matrix": return [1, 0, 0, 1, 0, 0]
        case "rotate", "perspective": return [0]
        case "translate3d": return [0, 0, 0]
        case "scale3d": return [1, 1, 1]
        case "rotate3d": return [0, 0, 1, 0]
        case "matrix3d": return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
        default: return [0, 0]
        }
    }

    private static func layerValue(_ v: Value, style s: NNComputedStyle, size: CGSize, context: NNTransform.Context? = nil) -> Any {
        switch v {
        case .number(let n): return n
        case .shift(let p): return p // made a translation per background layer (layout)
        case .color(let c): return c.uiColor.cgColor
        case .colors(let c): return c[0].uiColor.cgColor // a uniform border's
        case .transform(let st):
            // a zero scale factor is sampled as a millionth: a singular matrix shows nothing (NNTransform: scale(0, 0, 0)),
            // and Core Animation, which interpolates between samples by decomposing them, then squashed the other axis
            // too between `scaleX(0)` and the next sample (m22 0.84 at 1.5 % of a scroll-driven scaleX(0 → 1), whose first
            // sample interval spans ~20 px of scroll: view-timelines); drawn alike
            func nz(_ v: CGFloat) -> Double { v == 0 ? 1e-6 : Double(v) }
            let list = st.functions.map { f in
                NNStyleValue.list([.keyword(f.0)] + f.1.map { NNStyleValue.number(f.0.hasPrefix("scale") ? nz($0) : Double($0)) })
            }
            let m = NNTransform.matrix(s, size: size, list: list,
                                       translate: st.translate.map { .list([.number(Double($0.0)), .number(Double($0.1))]) } ?? .keyword("none"),
                                       rotate: st.rotate.map { .number(Double($0)) } ?? .keyword("none"),
                                       scale: st.scale.map { .list([.number(nz($0.0)), .number(nz($0.1))]) } ?? .keyword("none"),
                                       origin: st.origin.map { .list($0.map { .number(Double($0)) }) }, context: context)
            return NSValue(caTransform3D: m)
        }
    }

    // MARK: - Transitions

    /// The transitioned layer properties: what each covers, and the names that cover it besides its properties'.
    static let kinds: [(key: String, props: [NNProp], names: [String])] = [
        ("opacity", [.opacity], []),
        ("transform", [.transform, .translate, .rotate, .scale, .transformOrigin], []),
        ("backgroundColor", [.backgroundColor], ["background"]),
        ("borderColor", [.borderTopColor, .borderRightColor, .borderBottomColor, .borderLeftColor], ["border"]),
    ]

    /// A running transition (CSS Transitions 1 §3): its values, the reversing-adjusted start value and shortening factor,
    /// its clock (CACurrentMediaTime of the style change) and timing.
    struct Transition {
        fileprivate var from: Value, to: Value, reversingStart: Value
        var shortening: Double, start: CFTimeInterval, delay: Double, duration: Double, timing: NNTimingFunction
        /// The before-change style `from` came from (nil: a running transition's value): a resize resolves it again.
        var fromStyle: NNComputedStyle? = nil
        var end: CFTimeInterval { start + delay + duration }
        func progress(_ now: CFTimeInterval) -> Double {
            let elapsed = now - start - delay
            return duration <= 0 ? (elapsed >= 0 ? 1 : 0) : timing(min(max(elapsed / duration, 0), 1))
        }
    }

    private static func same(_ a: Value, _ b: Value) -> Bool {
        switch (a, b) {
        case (.number(let x), .number(let y)): return abs(x - y) < 1e-6
        case (.shift(let x), .shift(let y)): return x == y
        case (.color(let x), .color(let y)): return (x.a == 0 && y.a == 0) || x == y
        case (.colors(let x), .colors(let y)): return zip(x, y).allSatisfy { ($0.a == 0 && $1.a == 0) || $0 == $1 }
        case (.transform(let x), .transform(let y)):
            func eq(_ p: (CGFloat, CGFloat)?, _ q: (CGFloat, CGFloat)?) -> Bool { p?.0 == q?.0 && p?.1 == q?.1 }
            return eq(x.translate, y.translate) && x.rotate == y.rotate && eq(x.scale, y.scale) && x.origin == y.origin && x.functions.count == y.functions.count
                && zip(x.functions, y.functions).allSatisfy { $0.0 == $1.0 && $0.1 == $1.1 }
        default: return false
        }
    }

    /// What a style shows of a kind at a size: the colors as painted (the filters' color matrix applied, wide-gamut ones
    /// kept: they mix in Oklab as Chrome does).
    private static func value(_ key: String, _ s: NNComputedStyle, size: CGSize) -> Value {
        switch key {
        case "opacity": return .number(min(max(s[.opacity].number ?? 1, 0), 1))
        case "transform": return .transform(baseTransform(s, size: size))
        case "backgroundColor": return .color(s[.backgroundColor].color.map(s.colorMatrix.apply) ?? .clear)
        default: return .colors([s[.borderTopColor], s[.borderRightColor], s[.borderBottomColor], s[.borderLeftColor]].map { $0.color.map(s.colorMatrix.apply) ?? .clear })
        }
    }

    /// Starts, retargets, reverses or cancels the box's transitions for a style change from `old` (nil: never on
    /// screen, so none) to `new`, as CSS Transitions 1 §3 (and Android's NNAnimations): from the before-change value or the
    /// running transition's current value; a reversal to where it started takes the reversing shortening factor; an end
    /// equal to the current value, or a style that no longer transitions the property, cancels it (the new value shows).
    /// Each runs as a CAKeyframeAnimation sampled at 60 Hz with its easing (steps(), linear() as CSS defines them; colors in
    /// Oklab), over the model values the style set.
    /// Cancels every transition running on the box: an element shown again after `display: none` (it or an ancestor)
    /// had none while it was not rendered (CSS Transitions 1 §3: a box no longer rendered cancels its running
    /// transitions; Chrome shows it at its values, or from its starting style). Kotlin twin: NNAnimations.transitions(fresh).
    static func cancelTransitions(_ view: NNBoxView) {
        guard !view.transitions.isEmpty else { return }
        for key in view.transitions.keys {
            for l in [view.layer, view.fillLayer].compactMap({ $0 }) + view.borderLayers {
                for k in [key, "fillColor", "borderColor", "strokeColor"] { l.removeAnimation(forKey: "nn-transition-\(k)") }
            }
        }
        view.transitions = [:]
    }

    static func transition(_ view: NNBoxView, from old: NNComputedStyle?, to new: NNComputedStyle) {
        let alpha = CGFloat(new[.opacity].number ?? 1) * view.inlineAlpha
        // glass is never faded: its content is, and the glass appears and disappears (NNBoxView+Material.swift)
        let glass = view.isGlassBox
        if glass {
            view.setGlassOpacity(alpha, transition: old?[.opacity] != new[.opacity] ? glassTransition(from: old, to: new, for: ["opacity"]) : nil)
        } else if view.cssOpacity != 1 {
            view.cssOpacity = 1 // no longer glass: the alpha takes the opacity again
            for l in view.fadeLayers { l.opacity = 1 }
        }
        let size = view.bounds.size
        let now = CACurrentMediaTime()
        let layer = view.layer
        if !glass { view.alpha = alpha }
        let context = view.box.flatMap(NNTransform.context)
        layer.transform = NNTransform.matrix(new, size: size, context: context)
        for kind in kinds {
            if glass, kind.key == "opacity" { continue }
            // the layer that paints it: the background's fill layer, a uniform solid border's 'border' sublayer or
            // mixed radii's 'stroke' layer, a filled ring (NNBoxView.paintBorders); a border drawn in bands (one-sided,
            // dashed, mixed: NNBorders) runs its own (`bands`)
            let border = kind.key == "borderColor" && view.borderLayers.count == 1 ? view.borderLayers[0] : nil
            let banded = kind.key == "borderColor" && border?.name != "border" && border?.name != "stroke"
            let (target, keyPath): (CALayer, String) = kind.key == "backgroundColor" ? view.fillLayer.map { ($0, "fillColor") } ?? view.bleedLayer.map { ($0, kind.key) } ?? (layer, kind.key)
                : border?.name == "border" ? (border!, "borderColor") : border?.name == "stroke" ? (border!, "fillColor") : (layer, kind.key)
            func cancel() {
                view.transitions[kind.key] = nil
                layer.removeAnimation(forKey: "nn-transition-\(kind.key)")
                target.removeAnimation(forKey: "nn-transition-\(keyPath)")
            }
            var running = view.transitions[kind.key]
            if let r = running, now >= r.end { view.transitions[kind.key] = nil; running = nil }
            // (a box not shown yet whose transition from its starting style runs: restyled before its first frame, it
            // goes on or retargets as one on screen)
            guard old != nil || running != nil, let t = NNLayoutAnimations.transitionTiming(kind.props, names: kind.names, in: new) else {
                if running != nil || target.animation(forKey: "nn-transition-\(keyPath)") != nil { cancel() }
                continue
            }
            let after = value(kind.key, new, size: size)
            // transform-origin moves along only when the transition names it (or `all`): Chrome 157 snaps it under
            // Tailwind's `transition-transform` (transform, translate, scale, rotate)
            let origin = kind.key != "transform" || NNLayoutAnimations.transitionTiming([.transformOrigin], in: new) != nil
            func untimed(_ v: Value) -> Value {
                guard !origin, case .transform(var x) = v, case .transform(let y) = after else { return v }
                x.origin = y.origin
                return .transform(x)
            }
            let from: Value, reversingStart: Value
            var shortening = 1.0, fromStyle: NNComputedStyle? = nil
            if let r = running {
                if same(r.to, after) { continue } // the same end: it runs on
                let current = untimed(interpolate(r.from, r.to, r.progress(now), colors: "oklab"))
                if same(current, after) { cancel(); continue }
                from = current
                if same(r.reversingStart, after) {
                    shortening = min(max(abs(r.progress(now) * r.shortening + 1 - r.shortening), 0), 1)
                    reversingStart = r.to
                } else { reversingStart = current }
            } else {
                guard let old else { continue }
                let before = untimed(value(kind.key, old, size: size))
                if same(before, after) { continue }
                from = before
                fromStyle = old
                reversingStart = before
            }
            let tr = Transition(from: from, to: after, reversingStart: reversingStart, shortening: shortening, start: now,
                                delay: t.delay < 0 ? t.delay * shortening : t.delay, duration: t.duration * shortening, timing: t.timing, fromStyle: fromStyle)
            view.transitions[kind.key] = tr
            let count = min(max(Int(tr.duration * 60), 2), 600)
            if banded { bands(view, tr, count: count, now: now); continue }
            let values: [Any] = (0...count).map { k in
                let u = tr.duration <= 0 ? (k == 0 ? 0 : 1) : tr.timing(Double(k) / Double(count))
                let v = interpolate(from, after, u, colors: "oklab")
                if kind.key == "opacity", case .number(let n) = v { return n * Double(view.inlineAlpha) }
                return layerValue(v, style: new, size: size, context: context)
            }
            target.add(animation(keyPath, values, tr, view, now: now), forKey: "nn-transition-\(keyPath)")
        }
        view.retiredBorderLayers = [] // (no transition took them)
    }
}

extension NNBoxAnimations {
    /// A transition's Core Animation run of `values` (samples at 60 Hz). A box first shown by the coming commit (a
    /// starting style's transition): timed from that frame, as the web's first style change (no begin time: Core
    /// Animation stamps the commit's); else from `now` (a negative delay starts part of the way in).
    fileprivate static func animation(_ keyPath: String, _ values: [Any], _ tr: Transition, _ view: NNBoxView, now: CFTimeInterval) -> CAKeyframeAnimation {
        let a = CAKeyframeAnimation(keyPath: keyPath)
        a.values = values
        if case .steps = tr.timing { a.calculationMode = .discrete } else { a.calculationMode = .linear }
        a.duration = max(tr.duration, 0.001)
        if tr.delay != 0 || view.layer.presentation() != nil { a.beginTime = now + tr.delay }
        a.fillMode = .backwards // the start value during the delay; the model value (the end) after
        asksTopRate(a, until: tr.start + max(tr.delay, 0) + a.duration)
        return a
    }

    /// ProMotion: a finite CSS animation or a transition runs at the display's top rate. Core Animation drew them at 60 Hz
    /// on an iPhone 17 Pro without a request, and at 86–97 Hz with only the animation's own `preferredFrameRateRange` (120
    /// Hz for the fast start, 80 then 60 Hz for the tail); NNFrameRate's display link, which the scrolling and navigation
    /// boosts use, holds 114–122 Hz until `end`. Both are asked: the hint
    /// (as the layout keyframes', NNLayoutProjection.frameRate) and the link. Infinite ones (a spinner, a float) ask
    /// nothing, so an idle screen still idles.
    static func asksTopRate(_ a: CAAnimation, until end: CFTimeInterval) {
        #if DEBUG // the phone A/B of welcome-card-morph-smooth: `-NNCSSTopRate none|hint|link` (default: both)
        let mode = UserDefaults.standard.string(forKey: "NNCSSTopRate")
        if mode == "none" { return }
        if mode != "link" { a.preferredFrameRateRange = NNLayoutProjection.frameRate }
        if mode != "hint" { MainActor.assumeIsolated { NNFrameRate.hold(until: end) } }
        #else
        a.preferredFrameRateRange = NNLayoutProjection.frameRate
        MainActor.assumeIsolated { NNFrameRate.hold(until: end) }
        #endif
    }

    /// The box resized while its transform transitions: its percentages are resolved at the new size, the start too when
    /// it came from the before-change style (a `translate-x-full` sheet whose content grows mid-slide: Chrome 157 moves it
    /// by the new width), on the same clock, as Android's (NNAnimations.kt transitions, `resized`). NNBoxView.layoutSubviews.
    static func resized(_ view: NNBoxView, style s: NNComputedStyle) {
        guard var tr = view.transitions["transform"], CACurrentMediaTime() < tr.end else { return }
        let size = view.bounds.size, to = value("transform", s, size: size)
        var from = tr.fromStyle.map { value("transform", $0, size: size) } ?? tr.from
        if case .transform(var x) = from, case .transform(let y) = to, NNLayoutAnimations.transitionTiming([.transformOrigin], in: s) == nil {
            x.origin = y.origin; from = .transform(x) // (an origin the transition does not name moved at once)
        }
        guard !same(tr.to, to) || !same(tr.from, from) else { return }
        tr.to = to; tr.from = from
        view.transitions["transform"] = tr
        let context = view.box.flatMap(NNTransform.context), count = min(max(Int(tr.duration * 60), 2), 600)
        let values: [Any] = (0...count).map { k in
            layerValue(interpolate(from, to, tr.duration <= 0 ? (k == 0 ? 0 : 1) : tr.timing(Double(k) / Double(count))), style: s, size: size, context: context)
        }
        view.layer.add(animation("transform", values, tr, view, now: tr.start), forKey: "nn-transition-transform")
    }

    /// A border-color transition of a border drawn in bands (NNBorders: one-sided, dashed, mixed sides): each band's colour
    /// runs from the replaced layers' (as drawn now) to its own when the two are built alike; otherwise a side appears or
    /// disappears (the Tailwind tab underline's `border-transparent` → a colour, which premultiplied is exactly a fade):
    /// the new layers fade in, the replaced ones fade out. Android samples the four colours (NNAnimator setAnimatedBorders).
    fileprivate static func bands(_ view: NNBoxView, _ tr: Transition, count: Int, now: CFTimeInterval) {
        let old = view.retiredBorderLayers, new = view.borderLayers
        view.retiredBorderLayers = []
        let us = (0...count).map { k in tr.duration <= 0 ? (k == 0 ? 0.0 : 1.0) : tr.timing(Double(k) / Double(count)) }
        func add(_ l: CALayer, _ keyPath: String, _ values: [Any]) { l.add(animation(keyPath, values, tr, view, now: now), forKey: "nn-transition-\(keyPath)") }
        func leaves(_ l: CALayer) -> [CAShapeLayer] {
            let kids = l.sublayers ?? []
            return kids.isEmpty ? [l as? CAShapeLayer].compactMap { $0 } : kids.flatMap(leaves)
        }
        func color(_ c: CGColor?) -> NNColor? {
            guard let c, let s = CGColorSpace(name: CGColorSpace.extendedSRGB), let v = c.converted(to: s, intent: .defaultIntent, options: nil)?.components, v.count == 4 else { return nil }
            return NNColor(r: Double(v[0]), g: Double(v[1]), b: Double(v[2]), a: Double(v[3]))
        }
        let from = old.flatMap(leaves), to = new.flatMap(leaves)
        let alike = !from.isEmpty && from.count == to.count && zip(from, to).allSatisfy { ($0.fillColor == nil) == ($1.fillColor == nil) }
            && zip(old, new).allSatisfy { $0.name == $1.name && $0.opacity == $1.opacity } && old.count == new.count
        if alike {
            for (o, n) in zip(from, to) {
                let keyPath = n.fillColor != nil ? "fillColor" : "strokeColor"
                let shown = o.presentation() ?? o
                guard let a = color(keyPath == "fillColor" ? shown.fillColor : shown.strokeColor),
                      let b = color(keyPath == "fillColor" ? n.fillColor : n.strokeColor), a != b else { continue }
                add(n, keyPath, us.map { a.mixed(with: b, weight: 1 - min(max($0, 0), 1), in: "oklab").uiColor.cgColor })
            }
            return
        }
        for n in new { add(n, "opacity", us.map { Float(min(max($0, 0), 1)) * n.opacity }) }
        guard !old.isEmpty else { return }
        for o in old {
            let o0 = (o.presentation() ?? o).opacity
            o.opacity = 0 // (removed by the next paint)
            add(o, "opacity", us.map { Float(1 - min(max($0, 0), 1)) * o0 })
        }
        view.fadingBorderLayers += old
        view.arrangeDecorations() // under the new border
    }
}

// MARK: - Stacking

/// When each of a box's animation names was first applied (CACurrentMediaTime of that sync), and the elapsed time a
/// paused one holds: the clocks NNBoxAnimations.stackingUntil reads (the Kotlin twin's NNStackingClock).
struct NNStackingClock {
    var names: [String] = [], seen: [CFTimeInterval] = [], held: [CFTimeInterval?] = []
}

extension NNBoxAnimations {
    /// Properties whose non-initial values make a stacking context (NNBoxView.isStackingContext).
    static let stackingProps: Set<NNProp> = [.opacity, .transform, .translate, .rotate, .scale, .filter, .backdropFilter,
                                             .clipPath, .mask, .perspective, .mixBlendMode, .isolation]

    /// Web Animations 1 §5.4.6 (side effects of animation): while an animation of a property that makes a stacking
    /// context is current (before or active phase: also during its delay, and while paused) or in effect (filled
    /// forwards), the box is a stacking context, as if `will-change` named the property. Until when the box's @keyframes
    /// animations keep it one (CACurrentMediaTime; `.infinity`: as long as the style keeps them), nil: they do not.
    static func stackingUntil(_ s: NNComputedStyle, table: NNStyleTable, clock: inout NNStackingClock, now: CFTimeInterval, holdsEnd: Bool = false) -> CFTimeInterval? {
        let specs = specs(s)
        let names = specs.map(\.name)
        if names != clock.names {
            let previous = clock.names.isEmpty ? nil : previousSlots(clock.names, names)
            clock.seen = names.indices.map { i in previous?[i].map { clock.seen[$0] } ?? now }
            clock.held = names.indices.map { i in previous?[i].flatMap { clock.held[$0] } }
            clock.names = names
        }
        var until: CFTimeInterval?
        for (i, spec) in specs.enumerated() {
            guard let frames = table.keyframes[spec.name],
                  frames.contains(where: { $0.decls.contains { stackingProps.contains($0.prop) } }) else { continue }
            if spec.paused { // its clock stops; running again, it continues from the elapsed time it held
                if clock.held[i] == nil { clock.held[i] = now - clock.seen[i] }
                until = .infinity
                continue
            }
            if let h = clock.held[i] { clock.seen[i] = now - h; clock.held[i] = nil }
            // A held exit also fills forwards. Its positioned children must fade with it until unmount.
            let forever = holdsEnd || spec.iterations.isInfinite || spec.fill == "forwards" || spec.fill == "both"
            let end = forever ? .infinity : clock.seen[i] + spec.delay + spec.duration * spec.iterations
            if end > now { until = max(until ?? end, end) }
        }
        return until
    }

    /// Until when a running transition of opacity or a transform keeps the box a stacking context (as an animation:
    /// Web Animations 1 §5.4.6), nil: none runs.
    static func transitionStackingUntil(_ view: NNBoxView, now: CFTimeInterval) -> CFTimeInterval? {
        [view.transitions["opacity"], view.transitions["transform"]].compactMap { $0?.end }.filter { $0 > now }.max()
    }
}

/// A view progress timeline's subject in its scroller's content on the timeline's axis (CSS px): its layout position
/// and size, the scrollport's size and the visibility range's insets (Scroll-driven Animations 1 §3.1); a sticky
/// subject's `top` / `bottom` (or `left` / `right`) and its containing block's content edges (NNPositioning.shift).
/// The Kotlin twin: dom/NNAnimations.kt NNViewGeometry.
struct NNViewGeometry {
    var start: Double, size: Double, port: Double, insetStart: Double, insetEnd: Double
    var sticky: (lo: Double?, hi: Double?, limitLo: Double, limitHi: Double)? = nil
}

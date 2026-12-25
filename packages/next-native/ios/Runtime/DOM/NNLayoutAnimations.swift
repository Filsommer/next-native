// CSS animations and transitions of layout properties (width, height, their min/max, padding, margin, inset, gap):
// the twin of android/…/dom/NNLayoutAnimations.kt. Core Animation cannot run them (they move other boxes), so each
// frame the document sets the animated values on the boxes' Yoga nodes and lays out again (a display link while any
// runs). Yoga lays out only what the change dirtied: the animated box, its ancestors and what they place after it.
//
// Keyframes (`@keyframes accordion-down { from { height: 0 } to { height: var(--accordion-panel-height) } }`) run with
// the element's animation longhands (duration, delay, iterations, direction, fill, play state, per-keyframe easing);
// implicit 0 % / 100 % stops take the element's own value. Transitions follow CSS Transitions 1 §3 as the other
// properties' (NNAnimations): from the before-change value or the running transition's current value, a reversal to
// where it started shortened, an end equal to the current value or a style without the transition cancels it.
// An animation overrides a transition of the same property, as in CSS.
//
// Values interpolate as `calc(% + px)`. An intrinsic keyword (auto, fit-content, min-content, max-content) of width or
// height interpolates with a length when it is `calc-size(<keyword>, size)` or the element has `interpolate-size:
// allow-keywords` (CSS Values 5 §7, as Chrome): its size is the box laid out with the keyword, measured by an extra
// layout whenever the document restyles during the animation. Otherwise a keyword is discrete (an animation flips at
// half of its interval, a transition does not run), as in CSS.
//
// Registered `<color>` / `<length>` custom properties (`@property`, NNStyleTable.syntax) that transition-property names
// (Tailwind 4's `transition` / `transition-colors`: `--tw-gradient-from/via/to`) transition too, as in Chrome: each frame
// the element restyles with their animated values over its cascade's (NNStyleResolver.compute `animatedVars`), so the
// templates reading them (a gradient's stops, a `bg-(--x)` color, a `p-(--x)` padding) are finished again. Colors mix in
// sRGB when both ends are legacy colors (hex, rgb(), hsl(), named; the converter writes a non-legacy one as color()),
// else in Oklab (CSS Color 4 §12.1, as Chrome); lengths in px. `all` does not cover them (Chrome).
//
// An SVG shape whose only animation (or transition) is of `stroke-dashoffset` (a progress ring's or a line chart's
// draw-in) is handed to its svg's drawing once its clock started (NNSVGDashTrack): one iteration sampled from the same
// keyframes and easing, which Core Animation plays on the shape layer's lineDashPhase (NNInlineSVGView), so no frame
// restyles, lays out or redraws anything; a restyle that changes the animation hands it over again or takes it back.
//
// An element waiting for its exit (the disclosure shim's closing panel, `onAnimationsEnd` among its handlers) keeps
// its animations' last frame until it goes, and gets `animationsEnd` once they and its Core Animation ones ended.

import QuartzCore
import yoga
import UIKit

final class NNLayoutAnimations {
    /// The properties animated through layout.
    static let props: [NNProp] = [.width, .height, .minWidth, .minHeight, .maxWidth, .maxHeight, .paddingTop, .paddingRight,
                                  .paddingBottom, .paddingLeft, .marginTop, .marginRight, .marginBottom, .marginLeft,
                                  .top, .right, .bottom, .left, .rowGap, .columnGap]
    private static let propSet = Set(props)
    /// The paint properties animated through the style (Filter Effects 1 §'Interpolation of filters'): each frame the
    /// element restyles with the animated value (an animation origin over its cascade), so its color matrix reaches what
    /// it and its descendants paint, and its blur, drop shadow and backdrop are drawn again (`paintStyle`).
    static let paintProps: [NNProp] = [.filter, .backdropFilter, .clipPath, .color]
    private static let paintSet = Set(paintProps)
    /// The outer `<svg>` (a box: its transform and opacity are Core Animation's, NNAnimations) animates the SVG paint
    /// properties its shapes inherit through its style too, as `filter`: each frame it restyles and its shapes inherit them.
    static let outerSVGProps: [NNProp] = [.fill, .fillOpacity, .stroke, .strokeOpacity, .strokeWidth, .strokeDasharray,
                                          .strokeDashoffset, .strokeMiterlimit]
    private static let outerSVGSet = Set(outerSVGProps)
    private static let intrinsic: Set<String> = ["auto", "fit-content", "min-content", "max-content"]

    /// One CSS animation's clock: `start` (the animation clock, `now()`, before the delay), NaN until the first frame that shows it
    /// stamps it (Chrome's start time: its first painted frame shows elapsed 0).
    struct Timeline {
        var duration: Double, delay: Double, iterations: Double, direction: String, fill: String, timing: NNTimingFunction
        var start: Double
        /// The elapsed time a paused animation holds.
        var held: Double?

        /// The active duration (Web Animations §4.6.3: 0 when the duration or the iteration count is, so 0 s × infinite is 0).
        var active: Double { duration == 0 || iterations == 0 ? 0 : duration * iterations }

        /// The directed progress through the iteration at `now` (nil: no effect), and whether it ended (Web Animations
        /// §4.8: an infinite overall progress has simple progress 0, so 1 at the end; an infinite iteration is even, as
        /// Chrome's: forwards when alternate, reversed when alternate-reverse).
        func progress(_ now: Double, holdsEnd: Bool) -> (Double?, ended: Bool) {
            let local = (held ?? (start.isNaN ? 0 : now - start)) - delay
            let active = active
            let forwards = holdsEnd || fill == "forwards" || fill == "both"
            var overall: Double
            if local < 0 {
                guard fill == "backwards" || fill == "both" else { return (nil, false) }
                overall = 0
            } else if local >= active {
                guard forwards else { return (nil, true) }
                overall = iterations
            } else {
                overall = local / duration // active > 0: duration > 0
            }
            var iteration = overall.isFinite ? floor(overall) : overall
            var p = overall.isFinite ? overall - iteration : 0
            if p == 0, overall > 0, local >= active { p = 1; iteration -= 1 } // the end of the last iteration
            let even = !iteration.isFinite || iteration.truncatingRemainder(dividingBy: 2) == 0
            let reversed: Bool
            switch direction {
            case "reverse": reversed = true
            case "alternate": reversed = !even
            case "alternate-reverse": reversed = even
            default: reversed = false
            }
            return (reversed ? 1 - p : p, local >= active)
        }

        /// When it ends (nil: infinite or paused).
        func end(_ now: Double) -> Double? { held != nil || !active.isFinite ? nil : (start.isNaN ? now : start) + max(delay, 0) + active }
    }

    fileprivate struct Stop { var offset: Double, value: NNStyleValue, easing: NNTimingFunction }

    fileprivate struct Keyframes {
        var name: String, timeline: Timeline, tracks: [NNProp: [Stop]]
    }

    fileprivate struct Running {
        var from: NNStyleValue, to: NNStyleValue, reversingStart: NNStyleValue, shortening: Double
        var start: Double, delay: Double, duration: Double, timing: NNTimingFunction
        /// Unstamped (NaN start): it has not shown a frame yet, so it ends no sooner than a full run from now.
        var end: Double { start.isNaN ? .infinity : start + delay + duration }
        func progress(_ now: Double) -> Double {
            let elapsed = (start.isNaN ? 0 : now - start) - delay
            return duration <= 0 ? (elapsed >= 0 ? 1 : 0) : timing(min(max(elapsed / duration, 0), 1))
        }
    }

    final class State {
        weak var element: NNElement?
        fileprivate var keyframes: [Keyframes] = []
        fileprivate var running: [NNProp: Running] = [:]
        /// Registered custom properties' transitions (`srgb`: both ends legacy colors), and their values at the last frame
        /// as CSS text (what the element is styled with: `animatedVars`).
        fileprivate var vars: [String: (run: Running, srgb: Bool)] = [:]
        fileprivate(set) var varValues: [String: String] = [:]
        /// The px size of a keyword endpoint per property (the box laid out with the keyword), nil until measured.
        fileprivate var measured: [NNProp: Double] = [:]
        /// The values set on the Yoga node last (nil: none, the style's own).
        fileprivate(set) var current: [NNProp: NNStyleValue] = [:]
        /// The animated paint values the element is styled with (`paintStyle`), and its paint values without them.
        fileprivate(set) var paint: [NNProp: NNStyleValue] = [:]
        fileprivate var base: [NNProp: NNStyleValue] = [:]
        var holdsEnd = false
        /// An SVG content element: its animated values are all paint values (NNSVGAnimation).
        fileprivate var svg = false
        /// The outer svg: its inherited SVG paint values are paint values too (`outerSVGProps`).
        fileprivate var outer = false
        /// Not rendered (`display: none` on it or an ancestor): nothing runs and it is styled with its cascade; rendered
        /// again, its animations start over (CSS Animations 1 §3). `sleep`, `wake`, `apply`.
        fileprivate var dormant = false
        fileprivate var pendingWakeLayout = false
        /// A clipped, distant paint loop keeps its original timeline but requests no frames.
        fileprivate var distant = false
        /// Its stroke-dashoffset animation is played by the svg's drawing (`el.svgDashTrack`, `dashTrack`): no frames here.
        fileprivate var native = false
        /// The drawing cannot play it (NNInlineSVGView draws the svg as a picture): restyled each frame as before.
        fileprivate var refused = false
        init(_ el: NNElement) { element = el }

        var isIdle: Bool { keyframes.isEmpty && running.isEmpty && vars.isEmpty }
        /// Whether one still changes (or holds) a value at `now`.
        func active(_ now: Double) -> Bool {
            holdsEnd && !isIdle || running.values.contains { now < $0.end } || vars.values.contains { now < $0.run.end }
                || keyframes.contains { !$0.timeline.progress(now, holdsEnd: false).ended }
        }
        /// Whether any animation or transition is actually advancing over time (excludes paused keyframes and held ends).
        func advances(_ now: Double) -> Bool {
            running.values.contains { now < $0.end } || vars.values.contains { now < $0.run.end }
                || keyframes.contains { $0.timeline.held == nil && !$0.timeline.progress(now, holdsEnd: false).ended }
        }
        /// Earliest time > now when a value on this state can change; `now` if continuous, nil if nothing advances.
        func nextChangeTime(_ now: Double) -> Double? {
            var earliest: Double?
            func note(_ t: Double?) {
                guard let t else { return }
                earliest = earliest.map { min($0, t) } ?? t
            }
            for r in running.values where now < r.end {
                note(NNLayoutAnimations.nextRunningTime(r, now: now))
                if let e = earliest, e <= now { return now }
            }
            for v in vars.values where now < v.run.end {
                note(NNLayoutAnimations.nextRunningTime(v.run, now: now))
                if let e = earliest, e <= now { return now }
            }
            for k in keyframes {
                note(NNLayoutAnimations.nextKeyframeTime(k, now: now))
                if let e = earliest, e <= now { return now }
            }
            return earliest
        }
        /// When every animation ends (nil: one is infinite or paused).
        func end(_ now: Double) -> Double? {
            var e = now
            for k in keyframes { guard let t = k.timeline.end(now) else { return nil }; e = max(e, t) }
            for r in running.values + vars.values.map(\.run) { e = max(e, r.start.isNaN ? now + r.delay + r.duration : r.end) }
            return e
        }
    }

    private var states: [ObjectIdentifier: State] = [:]
    private weak var document: NNDocument?
    private var link: CADisplayLink?
    private var timer: DispatchWorkItem?
    private var pausedOutOfSight = false
    /// Elements waiting for `animationsEnd`.
    private var waiters: [ObjectIdentifier: (element: NNElement, polls: Int)] = [:]
    private var waitScheduled = false
    /// Whether keyword endpoints wait for a measuring layout.
    private var needsMeasure = false

    init(_ document: NNDocument) { self.document = document }

    var isEmpty: Bool { states.isEmpty }
    /// Elements whose content is referenced, not rendered in place (a gradient's stops, a marker's, a pattern's, a
    /// `<use>`'s symbol or defs content): their own and their ancestors' `display` does not apply (SVG 2 §'display').
    private static let svgReferenced: Set<String> = ["defs", "symbol", "linearGradient", "radialGradient", "pattern", "marker",
                                                   "clipPath", "mask", "filter"]

    /// Whether `el` is rendered: no `display: none` on it or an ancestor up to the document's root (a hidden tab or panel);
    /// nil: not in the document. For SVG content, none up to the outer svg past a referenced element's (its content draws
    /// where it is referenced). A wrapper whose content is presented outside the page (`NNDocument.presentsContent`) hides
    /// nothing. `own`: the style `el` is being restyled to. Not rendered, its animations end (CSS Animations 1 §3:
    /// `display: none`) and its transitions do not start.
    static func rendered(_ el: NNElement, in document: NNDocument?, own: NNComputedStyle? = nil) -> Bool? {
        var x = el, inside = false, svgContent = true, hidden = false
        while true {
            if svgContent, !NNSVGAnimation.isContent(x.tag, parent: x.parent?.tag) { svgContent = false } // the outer svg
            if !hidden, !(svgContent && inside), ((x === el ? own ?? x.style : x.style)?.display ?? "none") == "none",
               document?.presentsContent(x) != true { hidden = true }
            if svgContent, !inside { inside = svgReferenced.contains(x.tag) }
            guard let p = x.parent else { return x === document?.root ? !hidden : nil }
            x = p
        }
    }

    /// Below an element presented outside the page (a presented route's boundary, a dialog's sheet: `display: none` in
    /// the page, NNDocument.presentsContent): its box is made by that layout, after the flush's (NNDocument.layoutPresented).
    static func presentedOutside(_ el: NNElement, in document: NNDocument?) -> Bool {
        var x: NNElement? = el.parent
        while let p = x {
            if p.style?.display == "none", document?.presentsContent(p) == true { return true }
            x = p.parent
        }
        return false
    }

    /// Not rendered: its animations and transitions end and it is styled with its cascade (restyled by the next flush
    /// when `dirty`: dropped by a frame, not by its own restyle); kept to start them over when it is rendered again.
    private func sleep(_ state: State, dirty: Bool) -> Bool {
        if state.native, let el = state.element { // (restyled by the flush that hid it, or the next one)
            state.native = false
            setTrack(el, nil)
            if dirty { el.styleDirty = true; document?.setNeedsFlush() }
        }
        state.distant = false
        state.dormant = true
        state.pendingWakeLayout = false
        state.keyframes = []
        state.running = [:]
        state.vars = [:]
        state.current = [:]
        state.base = [:] // its before-change values are its cascade's when it transitions next
        guard !state.paint.isEmpty || !state.varValues.isEmpty else { return false }
        state.paint = [:]
        state.varValues = [:]
        guard dirty, let el = state.element else { return false }
        restyleNext(el)
        return true
    }

    /// Rendered again: its animations start over (a state that slept, not an SVG content element's: `apply`).
    private func wake(_ state: State, _ el: NNElement) {
        guard let document, let s = el.cascadeStyle else { return }
        state.dormant = false
        restyle(el, old: nil, new: s, table: document.styles, now: Self.now())
        state.pendingWakeLayout = !state.current.isEmpty
        state.current = [:] // set on its box after the layout (`apply`)
        if !state.paint.isEmpty { restyleNext(el) }
    }

    /// `el` is below an element shown again after `display: none` (NNDocument.shownAgain).
    func shown(_ el: NNElement) {
        if let state = states[ObjectIdentifier(el)], state.dormant, !state.svg { wake(state, el) }
    }

    /// `root` is `display: none` now: the animated boxes below it are laid out no more, so they sleep (`apply`), those
    /// that only layout values animate too.
    func hid(_ root: NNElement) {
        for state in states.values where !state.svg && !state.dormant {
            guard let el = state.element, let box = el.box else { continue }
            var x = el.parent
            while let p = x, p !== root { x = p.parent }
            guard x != nil else { continue }
            box.placement = nil // applied by its next sync
            document?.markNeedsSync(el)
        }
    }

    /// The next flush restyles `el` with the values it has here now (a ::before / ::after / ::details-content with its
    /// element: NNDocument.resolvePseudos, syncDetailsContent).
    private func restyleNext(_ el: NNElement, schedule: Bool = true) {
        (el.tag == "::before" || el.tag == "::after" || el.tag == NNDocument.detailsContentTag ? el.parent ?? el : el).styleDirty = true
        if schedule { document?.setNeedsFlush() }
    }

    /// Whether `el` has animations or transitions running here (tests).
    func animates(_ el: NNElement) -> Bool { states[ObjectIdentifier(el)].map { !$0.dormant } ?? false }
    func state(of el: NNElement) -> State? { states[ObjectIdentifier(el)] }
    /// The durations of the element's registered custom properties' transitions (tests: a reversal is shortened).
    func varDurations(_ el: NNElement) -> [String: Double] { states[ObjectIdentifier(el)]?.vars.mapValues(\.run.duration) ?? [:] }
    /// The registered custom properties' animated values the element is styled with (NNStyleResolver.compute).
    func animatedVars(_ el: NNElement) -> [String: String] { states.isEmpty ? [:] : states[ObjectIdentifier(el)]?.varValues ?? [:] }
    /// A transition of the element runs at `now` (NNDocument.shownAgain cancels it: `restyle` with no before-change style).
    func transitions(_ el: NNElement, now: Double) -> Bool { states[ObjectIdentifier(el)]?.running.values.contains { now < $0.end } ?? false }

    // MARK: - Style changes

    /// Whether a style has anything for this file (a quick test before `restyle`).
    static func involved(_ s: NNComputedStyle, svg: Bool = false, outer: Bool = false) -> Bool {
        if let names = s[.animationName].list, names.contains(where: { $0.keyword != nil && $0.keyword != "none" }) { return true }
        // the common case first: no transition at all (one duration of 0, no delay)
        if let d = s[.transitionDuration].number, d <= 0, (s[.transitionDelay].number ?? 0) <= 0 { return false }
        if !s.transitionVars.isEmpty { return true }
        return transitionTimings(s).contains { $0.duration + $0.delay > 0 && $0.names.contains { n in n == "all" || covers(n, svg: svg, outer: outer) } }
    }

    private static func covers(_ name: String, svg: Bool, outer: Bool) -> Bool {
        (NNProp.byName[name] ?? []).contains { accepts($0, svg: svg, outer: outer) }
    }

    /// Whether this file animates `p` of an element (an SVG content element's: NNSVGAnimation.props; `outer`: the outer svg).
    private static func accepts(_ p: NNProp, svg: Bool, outer: Bool = false) -> Bool {
        svg ? NNSVGAnimation.set.contains(p) : propSet.contains(p) || paintSet.contains(p) || outer && outerSVGSet.contains(p)
    }

    /// The animated properties that are paint values (restyled: `paintStyle`).
    private static func paintProps(svg: Bool, outer: Bool) -> [NNProp] { svg ? NNSVGAnimation.props : outer ? paintProps + outerSVGProps : paintProps }

    /// The SVG interpolator also mixes ordinary foreground colors, inherited through paintStyle.
    private static func svgValue(_ p: NNProp, _ state: State) -> Bool { state.svg || p == .color || state.outer && outerSVGSet.contains(p) }

    /// `transition-property` with each name's duration, delay and easing (the lists matched by index, repeated as in CSS).
    static func transitionTimings(_ s: NNComputedStyle) -> [(names: [String], duration: Double, delay: Double, timing: NNStyleValue?)] {
        let names: [String]
        switch s[.transitionProperty] {
        case .keyword(let k): names = [k]
        case .list(let l): names = l.compactMap(\.keyword)
        default: names = []
        }
        func list(_ p: NNProp) -> [NNStyleValue] {
            switch s[p] {
            // one easing written as a list (`[x1, y1, x2, y2]`, `["steps", n, pos]`, `["linear", y0, x0, …]`: they
            // hold numbers; a list of keywords and lists is one easing each: `["linear", "ease"]`)
            case .list(let l) where !l.isEmpty && (p != .transitionTimingFunction || l.allSatisfy { $0.list != nil || $0.keyword != nil }):
                return l
            case let v: return [v]
            }
        }
        let durations = list(.transitionDuration), delays = list(.transitionDelay), timings = list(.transitionTimingFunction)
        return names.enumerated().map { i, n in
            ([n], max(durations[i % durations.count].number ?? 0, 0), delays[i % delays.count].number ?? 0, timings[i % timings.count])
        }
    }

    /// The transition timing of `prop` (the last name covering it wins), nil when not transitioned.
    private static func timing(of prop: NNProp, in s: NNComputedStyle) -> (duration: Double, delay: Double, timing: NNTimingFunction)? {
        transitionTiming([prop], in: s)
    }

    /// The transition timing of what `props` paint (or a name of `names`; the last entry covering one wins), nil when
    /// not transitioned (NNBoxAnimations' transitions too).
    static func transitionTiming(_ props: [NNProp], names extra: [String] = [], in s: NNComputedStyle) -> (duration: Double, delay: Double, timing: NNTimingFunction)? {
        var found: (Double, Double, NNStyleValue?)?
        for t in transitionTimings(s) where t.names.contains(where: { n in
            n == "all" || extra.contains(n) || (NNProp.byName[n] ?? []).contains(where: props.contains)
        }) {
            found = (t.duration, t.delay, t.timing)
        }
        guard let f = found, f.0 + f.1 > 0 else { return nil }
        return (f.0, f.1, NNTimingFunction(f.2))
    }

    /// The transition of a discrete property `transition-behavior: allow-discrete` lets run (CSS Transitions 2 §2.5:
    /// `display`, `overlay`; the last entry naming it, or `all`, decides): its duration and delay, nil when it does not
    /// transition (not named, `normal`, or no time).
    static func discreteTransition(_ name: String, in s: NNComputedStyle) -> (duration: Double, delay: Double)? {
        let behavior = s[.transitionBehavior]
        if behavior == .keyword("normal") { return nil } // the initial value: almost every element
        let behaviors: [NNStyleValue]
        if case .list(let l) = behavior, !l.isEmpty { behaviors = l } else { behaviors = [behavior] }
        var found: (Double, Double)?
        for (i, t) in transitionTimings(s).enumerated() where t.names.contains(name) || t.names.contains("all") {
            found = behaviors[i % behaviors.count].keyword == "allow-discrete" ? (t.duration, t.delay) : nil
        }
        guard let f = found, f.0 + f.1 > 0 else { return nil }
        return f
    }

    /// A restyle of `el` from `old` (nil: a new element, or one that was never laid out) to `new`, at `now`.
    func restyle(_ el: NNElement, old: NNComputedStyle?, new s: NNComputedStyle, table: NNStyleTable, now: Double) {
        document?.animationEnds?.restyle(el, old, s, now)
        let key = ObjectIdentifier(el)
        let waits = Self.waits(el)
        if waits { waitFor(el) }
        let existing = states[key].flatMap { $0.element === el ? $0 : nil } // (a dead element's: its address taken again)
        let svg = NNSVGAnimation.isContent(el.tag, parent: el.parent?.tag), outer = !svg && el.tag == "svg"
        guard existing != nil || Self.involved(s, svg: svg, outer: outer) else { return }
        let state = existing ?? State(el)
        state.distant = false
        state.holdsEnd = waits
        state.svg = svg
        state.outer = outer
        var old = old
        if svg, let rendered = Self.rendered(el, in: document, own: s), !rendered || state.dormant {
            guard rendered else { // nothing runs while not rendered
                if Self.involved(s, svg: true) { _ = sleep(state, dirty: false); states[key] = state } else { states[key] = nil }
                return
            }
            state.dormant = false // rendered again: its animations start over, no transition from its hidden style
            old = nil
        } else if state.dormant { // not rendered, unless this is its own `display` (or its starting style: `old`)
            guard old != nil || el.style?.display == "none" && s.display != "none" else {
                if !Self.involved(s, outer: outer) { states[key] = nil }
                return
            }
            state.dormant = false
        }
        updateKeyframes(state, s, table: table, now: now)
        if let old { updateTransitions(state, old: old, new: s, now: now); updateVarTransitions(state, old: old, new: s, now: now) } else { state.running = [:]; state.vars = [:] }
        if let ends = document?.animationEnds { state.observeTransitions(ends, el, now) }
        state.running = state.running.filter { now < $0.value.end }
        state.vars = state.vars.filter { now < $0.value.run.end }
        for p in Self.paintProps(svg: svg, outer: outer) { state.base[p] = s[p] }
        if state.isIdle {
            if existing != nil { states[key] = nil }
            state.current = [:]
            state.paint = [:]
            state.varValues = [:]
            state.native = false
            setTrack(el, nil)
            return
        }
        states[key] = state
        if !svg, state.keyframes.contains(where: { k in k.tracks.values.contains { $0.contains { isKeywordEndpoint($0.value, s) } } })
            || state.running.values.contains(where: { isKeywordEndpoint($0.from, s) || isKeywordEndpoint($0.to, s) }) {
            needsMeasure = true
        }
        (state.current, state.paint) = Self.split(values(state, s, now: now), state)
        state.varValues = varValues(state, now: now)
        // played by the drawing: the same animation (on its clock, for this style's values) or another one, which runs
        // here until a frame hands it over (a new one's clock starts with that frame)
        if state.native || el.svgDashTrack != nil {
            let track = dashTrack(state, s)
            state.native = track != nil
            if track != nil { state.paint = [:] }
            setTrack(el, track)
            if track != nil { return }
        }
        scheduleNext(now: now)
    }

    /// Layout values and paint values.
    private static func split(_ v: [NNProp: NNStyleValue], _ state: State) -> ([NNProp: NNStyleValue], [NNProp: NNStyleValue]) {
        if state.svg { return ([:], v) }
        let paint = v.filter { paintSet.contains($0.key) || state.outer && outerSVGSet.contains($0.key) }
        return (paint.isEmpty ? v : v.filter { paint[$0.key] == nil }, paint)
    }

    /// Reuse the cascade under the last painted sample when only the play state changed.
    func restorePaintBase(_ el: NNElement, _ s: inout NNComputedStyle) {
        guard let state = states[ObjectIdentifier(el)] else { return }
        for p in state.paint.keys { if let v = state.base[p] { s[p] = v } }
    }

    /// A paint transition can mask a change of destination when the last frame still equals
    /// the element's style. Compare the underlying cascade before skipping a restyle.
    func paintTargetChanged(_ el: NNElement, _ s: NNComputedStyle) -> Bool {
        guard let state = states[ObjectIdentifier(el)] else { return false }
        return state.paint.keys.contains { state.base[$0] != s[$0] }
    }

    /// The style an element is painted with: `s` (its cascade, which the animations read) with its animated paint values,
    /// and what the resolver derives from them (NNStyleResolver.derivePaint: the color matrix, the material).
    func paintStyle(_ el: NNElement, _ s: NNComputedStyle, parent: NNComputedStyle?, env: NNStyleEnv) -> NNComputedStyle {
        guard let state = states[ObjectIdentifier(el)], !state.paint.isEmpty else { return s }
        var m = s
        for (p, v) in state.paint { m[p] = v }
        NNStyleResolver.derivePaint(&m, parent: parent, env: env)
        return m
    }

    private func updateKeyframes(_ state: State, _ s: NNComputedStyle, table: NNStyleTable, now: Double) {
        let names = s[.animationName].list ?? []
        let previous = state.keyframes.isEmpty ? [] : NNBoxAnimations.previousSlots(state.keyframes.map(\.name), names.map { $0.keyword ?? "" })
        func at(_ p: NNProp, _ i: Int) -> NNStyleValue? { s[p].list.flatMap { $0.isEmpty ? nil : $0[i % $0.count] } }
        let lookup: (String) -> String? = { s.animationVars[$0] ?? s.inheritedVars[$0] }
        var out: [Keyframes] = []
        for (i, n) in names.enumerated() {
            guard let name = n.keyword, name != "none", let duration = at(.animationDuration, i)?.number, duration >= 0,
                  let frames = table.keyframes[name] else { continue }
            var tracks: [NNProp: [Stop]] = [:]
            let timing = NNTimingFunction(at(.animationTimingFunction, i))
            for f in frames where f.range == nil { // (a named range's stop: on view timelines only)
                let easing = f.decls.first { $0.prop == .animationTimingFunction }.map { NNTimingFunction($0.value.list?.first ?? $0.value) } ?? timing
                for d in f.decls where Self.accepts(d.prop, svg: state.svg, outer: state.outer) && !NNBoxAnimations.locked(d.prop, s) {
                    // Ordinary boxes use this interpolator for color transitions only. Keep their cascade keyframes intact.
                    if d.prop == .color && !state.svg && !state.outer { continue }
                    // invalid: ignored; `revert-layer` rolls back to the author's value (CSS Cascade 5 §7.4): the element's own
                    guard var v = d.value == .keyword("revert-layer") ? s[d.prop] : Self.keyframeValue(d, table: table, lookup: lookup, currentColor: s.color) else { continue }
                    // a length the converter left for the runtime (`calc(min(50px, 30%))`, `2ch`, `5vmin`): computed for the
                    // element as its declarations are (NNStyleResolver), min()/max() of a percentage kept as an expression. Not
                    // cq* units: their container is measured after the layout and only rule-declared values restyle with it,
                    // so one stays a keyword the layout ignores (the element's own value, as before) rather than the viewport's
                    if case .keyword(let k) = v, NNEnvLength.isRuntime(k), !NNEnvLength.usesContainerUnits(v), let env = document?.env,
                       let r = NNEnvLength.evaluate(k, env: env, containers: nil, font: NNFontContext(s, fontSize: s.fontSize, table: table),
                                                    percent: NNProp.percentLengths.contains(d.prop)) { v = r.value }
                    tracks[d.prop, default: []].append(Stop(offset: f.offset, value: v, easing: easing))
                }
            }
            guard !tracks.isEmpty else { continue }
            for (p, var stops) in tracks { // implicit 0 % / 100 % stops: the element's own value
                stops.sort { $0.offset < $1.offset }
                if stops.first!.offset > 0 { stops.insert(Stop(offset: 0, value: s[p], easing: timing), at: 0) }
                if stops.last!.offset < 1 { stops.append(Stop(offset: 1, value: s[p], easing: timing)) }
                tracks[p] = stops
            }
            let count = at(.animationIterationCount, i)
            var timeline = Timeline(duration: duration, delay: at(.animationDelay, i)?.number ?? 0,
                                    iterations: count?.keyword == "infinite" ? .infinity : max(count?.number ?? 1, 0),
                                    direction: at(.animationDirection, i)?.keyword ?? "normal", fill: at(.animationFillMode, i)?.keyword ?? "none",
                                    timing: timing, start: .nan)
            if !previous.isEmpty, let j = previous[i] {
                let old = state.keyframes[j]
                timeline.start = old.timeline.start
                timeline.held = old.timeline.held
            }
            let paused = at(.animationPlayState, i)?.keyword == "paused"
            if paused, timeline.held == nil { timeline.held = timeline.start.isNaN ? 0 : now - timeline.start }
            if !paused, let h = timeline.held { timeline.start = now - h; timeline.held = nil }
            out.append(Keyframes(name: name, timeline: timeline, tracks: tracks))
        }
        state.keyframes = out
    }

    /// A keyframe declaration's value: templates finished for the element; `calc-size(<keyword>, size)` kept as its
    /// interpolable keyword.
    private static func keyframeValue(_ d: NNDecl, table: NNStyleTable, lookup: (String) -> String?, currentColor: NNColor) -> NNStyleValue? {
        guard case .template(let text) = d.value else { return NNStyleResolver.remResolved(d.value, table.rem) }
        guard let t = table.finish(text, lookup: lookup) else { return nil }
        if d.prop.isComposed || d.prop.isColor { return NNCSSText.value(d.prop, t, currentColor: currentColor) }
        if let k = calcSize(t) { return .keyword("calc-size(\(k))") }
        return NNCSSText.plain(d.prop, t)
    }

    /// The basis keyword of `calc-size(<keyword>, size)` (the only form taken).
    static func calcSize(_ text: String) -> String? {
        let t = text.trimmingCharacters(in: .whitespaces).lowercased()
        guard t.hasPrefix("calc-size(") else { return nil }
        let inner = t.dropFirst(10).split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        guard inner.count == 2, intrinsic.contains(inner[0]), inner[1] == "size)" else { return nil }
        return inner[0]
    }

    private func endpoint(_ s: NNComputedStyle, _ p: NNProp) -> NNStyleValue {
        let v = s[p]
        if p == .height && s.calcHeight || p == .width && s.calcWidth, case .keyword(let k) = v {
            return .keyword("calc-size(\(k))")
        }
        return v
    }

    private func updateTransitions(_ state: State, old: NNComputedStyle, new s: NNComputedStyle, now: Double) {
        for p in state.svg ? NNSVGAnimation.props : Self.props + Self.paintProps + (state.outer ? Self.outerSVGProps : []) {
            var r = state.running[p]
            if let cur = r, now >= cur.end { state.running[p] = nil; r = nil }
            guard let t = Self.timing(of: p, in: s) else { state.running[p] = nil; continue }
            let after = endpoint(s, p)
            let from: NNStyleValue
            var reversingStart: NNStyleValue
            var shortening = 1.0
            if let r {
                if r.to == after { continue } // the same end: it runs on
                let current = interpolate(r.from, r.to, r.progress(now), p, state, s) ?? after
                if current == after { state.running[p] = nil; continue }
                from = current
                if r.reversingStart == after {
                    shortening = min(max(abs(r.progress(now) * r.shortening + 1 - r.shortening), 0), 1)
                    reversingStart = r.to
                } else { reversingStart = current }
            } else {
                // a paint value: the one without animations (the element was styled with them: paintStyle)
                let before = Self.svgValue(p, state) || Self.paintSet.contains(p) ? state.base[p] ?? old[p] : endpoint(old, p)
                guard before != after else { continue }
                from = before
                reversingStart = before
            }
            // not interpolable (a keyword without interpolate-size, filter lists that do not match): no transition
            // (CSS Transitions 1 §2.1 with transition-behavior: normal, the only one taken)
            let pair = Self.svgValue(p, state) ? NNSVGAnimation.interpolate(from, after, 0.5, p) != nil
                : p == .clipPath ? NNClipShape.interpolateInset(from, after, 0.5) != nil
                : Self.paintSet.contains(p) ? NNFilterList.matches(from, after) : interpolable(from, s, p) && interpolable(after, s, p)
            guard pair else { state.running[p] = nil; continue }
            state.running[p] = Running(from: from, to: after, reversingStart: reversingStart, shortening: shortening, start: .nan,
                                       delay: t.delay < 0 ? t.delay * shortening : t.delay, duration: t.duration * shortening, timing: t.timing)
        }
    }

    /// The transitions of the registered custom properties `s` names (CSS Transitions 1 §3 as `updateTransitions`: from the
    /// before-change value, or the running transition's current one; a reversal shortened). Its before-change values are
    /// `old`'s cascade values (NNComputedStyle.transitionVars), never animated ones.
    private func updateVarTransitions(_ state: State, old: NNComputedStyle, new s: NNComputedStyle, now: Double) {
        guard !state.vars.isEmpty || !s.transitionVars.isEmpty else { return }
        let color = s[.color].color ?? NNColor(r: 0, g: 0, b: 0)
        for name in Set(state.vars.keys).union(s.transitionVars.keys) {
            var r = state.vars[name]
            if let cur = r, now >= cur.run.end { state.vars[name] = nil; r = nil }
            guard let t = Self.varTiming(name, in: s), let text = s.transitionVars[name], let after = Self.typedVar(text, color: color) else {
                state.vars[name] = nil
                continue
            }
            let from: NNStyleValue, srgb: Bool
            var reversingStart: NNStyleValue
            var shortening = 1.0
            if let r {
                if r.run.to == after.value { continue } // the same end: it runs on
                let current = Self.mixVar(r.run.from, r.run.to, r.run.progress(now), srgb: r.srgb)
                if current == after.value { state.vars[name] = nil; continue }
                (from, srgb) = (current, r.srgb && after.legacy)
                if r.run.reversingStart == after.value {
                    shortening = min(max(abs(r.run.progress(now) * r.run.shortening + 1 - r.run.shortening), 0), 1)
                    reversingStart = r.run.to
                } else { reversingStart = current }
            } else {
                guard let b = old.transitionVars[name].flatMap({ Self.typedVar($0, color: old[.color].color ?? color) }), b.value != after.value,
                      Self.sameType(b.value, after.value) else { continue }
                (from, srgb, reversingStart) = (b.value, b.legacy && after.legacy, b.value)
            }
            state.vars[name] = (Running(from: from, to: after.value, reversingStart: reversingStart, shortening: shortening, start: .nan,
                                        delay: t.delay < 0 ? t.delay * shortening : t.delay, duration: t.duration * shortening, timing: t.timing), srgb)
        }
    }

    /// The timing of a custom property's transition: the last entry naming it (`all` does not: Chrome), nil when none
    /// (or no time).
    private static func varTiming(_ name: String, in s: NNComputedStyle) -> (duration: Double, delay: Double, timing: NNTimingFunction)? {
        guard let f = transitionTimings(s).last(where: { $0.names.contains(name) }), f.duration + f.delay > 0 else { return nil }
        return (f.duration, f.delay, NNTimingFunction(f.timing))
    }

    /// A registered custom property's value as a transition interpolates it: a color (`legacy`: hex, rgb(), hsl(), hwb(),
    /// a named color) or a length in px; nil when it cannot (a percentage, calc(): discrete, no transition).
    static func typedVar(_ text: String, color: NNColor) -> (value: NNStyleValue, legacy: Bool)? {
        let t = text.trimmingCharacters(in: .whitespaces).lowercased()
        if t == "0" { return (.number(0), false) }
        if t.hasSuffix("px"), let n = Double(t.dropLast(2)) { return (.number(n), false) } // (the converter writes lengths in px)
        guard case .color(let c)? = NNCSSText.colorValue(.color, t, currentColor: color) else { return nil }
        let legacy = t.hasPrefix("#") || t.hasPrefix("rgb") || t.hasPrefix("hsl") || t.hasPrefix("hwb") || t.allSatisfy(\.isLetter)
        return (.color(c), legacy)
    }

    private static func sameType(_ a: NNStyleValue, _ b: NNStyleValue) -> Bool {
        switch (a, b) {
        case (.number, .number), (.color, .color): return true
        default: return false
        }
    }

    /// Between two typed values at `u`.
    static func mixVar(_ a: NNStyleValue, _ b: NNStyleValue, _ u: Double, srgb: Bool) -> NNStyleValue {
        switch (a, b) {
        case (.number(let x), .number(let y)): return .number(x + (y - x) * u)
        case (.color(let x), .color(let y)): return u <= 0 ? a : u >= 1 ? b : .color(x.mixed(with: y, weight: 1 - u, in: srgb ? "srgb" : "oklab"))
        default: return u < 0.5 ? a : b
        }
    }

    /// A typed value as CSS text (what the templates read).
    static func varText(_ v: NNStyleValue) -> String {
        func n(_ x: Double) -> String { String(format: "%.6f", x) }
        switch v {
        case .number(let x): return "\(n(x))px"
        case .color(let c): return "color(\(c.displayP3 ? "display-p3" : "srgb") \(n(c.r)) \(n(c.g)) \(n(c.b)) / \(n(c.a)))"
        default: return ""
        }
    }

    /// The registered custom properties' values at `now` as CSS text.
    private func varValues(_ state: State, now: Double) -> [String: String] {
        guard !state.vars.isEmpty else { return [:] }
        var out: [String: String] = [:]
        for (name, v) in state.vars { out[name] = Self.varText(Self.mixVar(v.run.from, v.run.to, v.run.progress(now), srgb: v.srgb)) }
        return out
    }

    // MARK: - Values

    private func isKeywordEndpoint(_ v: NNStyleValue, _ s: NNComputedStyle) -> Bool {
        guard case .keyword(let k) = v else { return false }
        return k.hasPrefix("calc-size(") || (Self.intrinsic.contains(k) && s[.interpolateSize].keyword == "allow-keywords")
    }

    private func keyword(_ v: NNStyleValue) -> String? {
        guard case .keyword(let k) = v else { return nil }
        return k.hasPrefix("calc-size(") ? String(k.dropFirst(10).dropLast()) : k
    }

    /// A value as layout takes it (`calc-size(auto)` lays out as `auto`).
    private func plain(_ v: NNStyleValue) -> NNStyleValue { keyword(v).map(NNStyleValue.keyword) ?? v }

    /// A length expression of the resolver (NNEnvLength: `[min | max | calc | *, operands…]`).
    static func isExpression(_ v: NNStyleValue) -> Bool {
        guard case .list(let l) = v, case .keyword(let k)? = l.first else { return false }
        return k == "min" || k == "max" || k == "calc" || k == "*"
    }

    private func interpolable(_ v: NNStyleValue, _ s: NNComputedStyle, _ p: NNProp) -> Bool {
        if Self.paintSet.contains(p) { return true } // a pair's lists: NNFilterList.matches
        if Self.isExpression(v) { return true }
        switch v {
        case .number, .percent: return true
        case .list(let l): return l.count == 2 && l.allSatisfy { if case .number = $0 { return true }; if case .percent = $0 { return true }; return false }
        default: return (p == .width || p == .height) && isKeywordEndpoint(v, s)
        }
    }

    /// `calc(% + px)` parts of a value; a keyword endpoint by its measured size.
    private func parts(_ v: NNStyleValue, _ p: NNProp, _ state: State, _ s: NNComputedStyle) -> (Double, Double)? {
        switch v {
        case .number(let n): return (0, n)
        case .percent(let q): return (q, 0)
        case .list(let l) where l.count == 2:
            if case .percent(let q) = l[0], case .number(let n) = l[1] { return (q, n) }
            return nil
        default:
            guard (p == .width || p == .height), isKeywordEndpoint(v, s), let m = state.measured[p] else { return nil }
            return (0, m)
        }
    }

    /// The value between `a` and `b` at `u`; nil when it cannot be interpolated (a keyword not measured yet).
    private func interpolate(_ a: NNStyleValue, _ b: NNStyleValue, _ u: Double, _ p: NNProp, _ state: State, _ s: NNComputedStyle) -> NNStyleValue? {
        if Self.svgValue(p, state) { return NNSVGAnimation.interpolate(a, b, u, p) ?? (u < 0.5 ? a : b) }
        if p == .clipPath { return NNClipShape.interpolateInset(a, b, u) ?? (u < 0.5 ? a : b) }
        if Self.paintSet.contains(p) { return NNFilterList.interpolate(a, b, u) }
        if u == 0 { return plain(a) }
        if u == 1 { return plain(b) }
        guard let x = parts(a, p, state, s), let y = parts(b, p, state, s) else {
            // min() / max() / calc() expressions (of a percentage, NNEnvLength) with each other or with lengths: the
            // weighted sum of both, resolved by layout (CSS Values 4 §10: calc(), its comparison functions interpolate as
            // calc((1 - u) · a + u · b); WPT min-max-percentage-length-interpolation)
            if Self.isExpression(a) || Self.isExpression(b) {
                // (a keyword endpoint by its measured size; not measured yet: waits)
                func operand(_ v: NNStyleValue) -> NNStyleValue? {
                    if Self.isExpression(v) { return v }
                    guard let (q, n) = parts(v, p, state, s) else { return nil }
                    return q == 0 ? .number(n) : n == 0 ? .percent(q) : .list([.percent(q), .number(n)])
                }
                guard let ea = operand(a), let eb = operand(b) else { return interpolable(a, s, p) && interpolable(b, s, p) ? nil : plain(u < 0.5 ? a : b) }
                return .list([.keyword("calc"), .list([.keyword("*"), .number(1 - u), ea]), .list([.keyword("*"), .number(u), eb])])
            }
            if interpolable(a, s, p), interpolable(b, s, p) { return nil } // waits for its measure
            return plain(u < 0.5 ? a : b) // discrete
        }
        let q = x.0 + (y.0 - x.0) * u, n = x.1 + (y.1 - x.1) * u
        if q == 0 { return .number(n) }
        return n == 0 ? .percent(q) : .list([.percent(q), .number(n)])
    }

    /// The animated values of a state at `now` (absent: the style's own).
    private func values(_ state: State, _ s: NNComputedStyle, now: Double) -> [NNProp: NNStyleValue] {
        var out: [NNProp: NNStyleValue] = [:]
        for (p, r) in state.running where r.start.isNaN || now >= r.start {
            out[p] = interpolate(r.from, r.to, r.progress(now), p, state, s) ?? plain(r.from)
        }
        for k in state.keyframes {
            let (progress, _) = k.timeline.progress(now, holdsEnd: state.holdsEnd)
            guard let t = progress else { continue }
            for (p, stops) in k.tracks { out[p] = sample(stops, t, p, state, s) }
        }
        return out
    }

    /// A keyframe track's value at the directed progress `t` through its iteration.
    private func sample(_ stops: [Stop], _ t: Double, _ p: NNProp, _ state: State, _ s: NNComputedStyle) -> NNStyleValue {
        let j = max(stops.lastIndex { $0.offset <= t } ?? 0, 0)
        let a = stops[min(j, stops.count - 1)], b = stops[min(j + 1, stops.count - 1)]
        let u = b.offset > a.offset ? a.easing((t - a.offset) / (b.offset - a.offset)) : 0
        return interpolate(a.value, b.value, u, p, state, s) ?? plain(a.value)
    }

    /// The state's animation as a track its svg's drawing plays (nil: it runs here, frame by frame): only
    /// `stroke-dashoffset` animates, by one animation or one transition whose clock started (stamped by a frame), not
    /// paused nor held for an exit. One iteration sampled at 120 per second (a ProMotion screen's frames; the direction's
    /// reversal in the samples, alternation and iterations left to the player, as NNBoxAnimations does).
    /// Only a shape the drawing strokes with dashes of its own style plays one (NNSVGBuilder.shape reads the shape's
    /// track): a group's (or another ancestor's) value its shapes inherit runs here, frame by frame.
    private func dashTrack(_ state: State, _ s: NNComputedStyle) -> NNSVGDashTrack? {
        guard state.svg, !state.refused, !state.dormant, !state.holdsEnd, state.vars.isEmpty,
              let el = state.element, NNSVGBuilder.shapes.contains(el.tag), s[.strokeDasharray] != .keyword("none") else { return nil }
        let p = NNProp.strokeDashoffset
        func count(_ d: Double) -> Int { min(max(Int((d * 120).rounded(.up)), 2), 1200) }
        if state.running.isEmpty, state.keyframes.count == 1, let k = state.keyframes.first, k.tracks.count == 1, let stops = k.tracks[p] {
            let t = k.timeline
            guard !t.start.isNaN, t.held == nil, t.duration > 0, t.iterations > 0 else { return nil }
            let n = count(t.duration), reverse = t.direction == "reverse" || t.direction == "alternate-reverse"
            return NNSVGDashTrack(values: (0...n).map { i in sample(stops, reverse ? 1 - Double(i) / Double(n) : Double(i) / Double(n), p, state, s) },
                                  begin: t.start + t.delay, duration: t.duration, iterations: t.iterations, alternate: t.direction.hasPrefix("alternate"),
                                  backwards: t.fill == "backwards" || t.fill == "both", forwards: t.fill == "forwards" || t.fill == "both")
        }
        // a transition shows its start value during its delay (its effect fills backwards), then the style's own
        if state.keyframes.isEmpty, state.running.count == 1, let r = state.running[p], !r.start.isNaN, r.duration > 0 {
            let n = count(r.duration)
            return NNSVGDashTrack(values: (0...n).map { i in interpolate(r.from, r.to, r.timing(Double(i) / Double(n)), p, state, s) ?? plain(r.from) },
                                  begin: r.start + r.delay, duration: r.duration, iterations: 1, alternate: false, backwards: true, forwards: false)
        }
        return nil
    }

    /// Hands the state's animation to its svg's drawing: styled with its cascade's value while the drawing plays it. True
    /// when the element restyles.
    private func setNative(_ state: State, _ track: NNSVGDashTrack) -> Bool {
        guard let el = state.element else { return false }
        state.native = true
        state.paint = [:]
        guard setTrack(el, track) else { return false }
        el.styleDirty = true
        return true
    }

    /// Sets the track `el`'s svg's drawing plays: the svg syncs again (its signature covers the track, NNInlineSVGView),
    /// also when `el`'s restyle gives the same style (an animation handed over at the cascade's own value).
    @discardableResult private func setTrack(_ el: NNElement, _ track: NNSVGDashTrack?) -> Bool {
        guard el.svgDashTrack != track else { return false }
        el.svgDashTrack = track
        document?.markNeedsSync(el)
        document?.setNeedsFlush()
        return true
    }

    /// Whether the outer svg of `el` draws its shapes as layers (NNInlineSVGView), which play dash tracks; nil: it has
    /// not drawn yet.
    private static func drawsLayers(_ el: NNElement, _ document: NNDocument?) -> Bool? {
        var x = el
        while NNSVGAnimation.isContent(x.tag, parent: x.parent?.tag), let p = x.parent { x = p }
        guard let view = document?.hostedView(for: x) as? NNInlineSVGView else { return false }
        return view.drawsLayers
    }

    /// The svg's drawing cannot play `el`'s track (NNInlineSVGView: drawn as a picture): it runs here again, frame by frame.
    func refuseDashTrack(_ el: NNElement) {
        guard setTrack(el, nil) else { return }
        guard let state = states[ObjectIdentifier(el)] else { return }
        state.refused = true
        state.native = false
        el.styleDirty = true
        document?.setNeedsFlush()
        start()
    }

    /// The style a box lays out with: `s` with its animated values (an `aspect-ratio: auto <ratio>` element's: over its
    /// cascade's style, resolved again: DOM/NNAutoRatio).
    func layoutStyle(_ el: NNElement, _ s: NNComputedStyle) -> NNComputedStyle {
        guard let state = states[ObjectIdentifier(el)], !state.current.isEmpty else { return s }
        var m = el.autoRatioCascade?.style ?? s
        for (p, v) in state.current { m[p] = v }
        if let l = el.autoRatioCascade?.layout { NNAutoRatio.resolve(&m, l) }
        return m
    }

    // MARK: - Frames

    fileprivate static func nextRunningTime(_ r: Running, now: Double) -> Double {
        guard !r.start.isNaN, r.duration > 0 else { return now }
        let local = now - r.start - r.delay
        if local < 0 { return r.start + r.delay + 0.0005 }
        guard case .steps(let n, _) = r.timing else { return now }
        let x = min(max(local / r.duration, 0), 1)
        let k = floor(x * Double(n)) + 1
        let nextLocal = min((k / Double(n)) * r.duration, r.duration)
        return min(r.start + r.delay + nextLocal + 0.0005, r.end + 0.0005)
    }

    fileprivate static func nextKeyframeTime(_ k: Keyframes, now: Double) -> Double? {
        let tl = k.timeline
        if tl.held != nil || tl.progress(now, holdsEnd: false).ended { return nil }
        guard !tl.start.isNaN, tl.duration > 0 else { return now }
        let active = tl.active
        let local = now - tl.start - tl.delay
        if local < 0 { return tl.start + tl.delay + 0.0005 }
        if local >= active { return nil }
        let overall = local / tl.duration
        let iteration = floor(overall)
        let p = overall - iteration
        let even = !iteration.isFinite || iteration.truncatingRemainder(dividingBy: 2) == 0
        let reversed: Bool
        switch tl.direction {
        case "reverse": reversed = true
        case "alternate": reversed = !even
        case "alternate-reverse": reversed = even
        default: reversed = false
        }
        let t = reversed ? 1 - p : p
        var minDp = 1 - p
        for stops in k.tracks.values where stops.count >= 2 {
            let a: Stop, b: Stop
            if !reversed {
                let j = max(stops.lastIndex { $0.offset <= t } ?? 0, 0)
                a = stops[min(j, stops.count - 1)]
                b = stops[min(j + 1, stops.count - 1)]
            } else {
                let first = stops.firstIndex { $0.offset >= t } ?? (stops.count - 1)
                let j = max(first - 1, 0)
                a = stops[min(j, stops.count - 2)]
                b = stops[min(j + 1, stops.count - 1)]
            }
            let span = b.offset - a.offset
            if span <= 0 { continue }
            guard case .steps(let n, _) = a.easing else { return now }
            let x = min(max((t - a.offset) / span, 0), 1)
            let dp: Double
            if !reversed {
                let nextK = min(floor(x * Double(n)) + 1, Double(n))
                dp = (a.offset + (nextK / Double(n)) * span) - t
            } else {
                let nextK = max(ceil(x * Double(n)) - 1, 0)
                dp = t - (a.offset + (nextK / Double(n)) * span)
            }
            if dp > 1e-9 { minDp = min(minDp, dp) }
        }
        let dt = min(minDp * tl.duration, active - local)
        return now + max(dt, 0.001) + 0.0005
    }

    private func nextTickTime(_ now: Double) -> Double? {
        var earliest: Double?
        for state in states.values where !state.native && !state.dormant && !state.distant {
            guard let t = state.nextChangeTime(now) else { continue }
            if t <= now { return now }
            earliest = earliest.map { min($0, t) } ?? t
        }
        return earliest
    }

    private func stopAll() {
        link?.invalidate()
        link = nil
        timer?.cancel()
        timer = nil
    }

    private func scheduleNext(now: Double) {
        guard let document else { stopAll(); return }
        guard let next = nextTickTime(now) else { stopAll(); pausedOutOfSight = false; return }
        if outOfSight(document) {
            link?.isPaused = true
            timer?.cancel()
            timer = nil
            pausedOutOfSight = true
            return
        }
        pausedOutOfSight = false
        let wait = next - now
        if wait > 0.001 {
            link?.invalidate()
            link = nil
            timer?.cancel()
            timer = nil
            // Under a synthetic testClock, callers step frames directly with testFrame().
            #if DEBUG
            if Self.testClock != nil { return }
            #endif
            let item = DispatchWorkItem { [weak self] in
                guard let self else { return }
                self.timer = nil
                self.tick()
            }
            timer = item
            DispatchQueue.main.asyncAfter(deadline: .now() + wait, execute: item)
            return
        }
        timer?.cancel()
        timer = nil
        start()
    }

    private func start() {
        guard link == nil else { link?.isPaused = false; return }
        let l = CADisplayLink(target: NNWeakTarget(self), selector: #selector(NNWeakTarget.tick))
        l.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        l.add(to: .main, forMode: .common)
        link = l
    }

    /// The page is in a window (NNDocumentView): frames paused while it was out of sight go on.
    func shown() {
        seen = true
        if resumeVisibleLoops() { document?.setNeedsFlush() }
        if pausedOutOfSight || link?.isPaused == true {
            pausedOutOfSight = false
            scheduleNext(now: Self.now())
        }
    }
    private var seen = false

    /// The outer box element representing `el` (an SVG content element's: its outer `<svg>`).
    private static func visualElement(_ el: NNElement?) -> NNElement? {
        var e = el
        while let x = e, x.boxView == nil { e = x.parent }
        return e
    }

    /// A page that was on screen and is out of sight (another tab, a covered page; no animated box is in a window either:
    /// a dialog's stay in its own): its frames wait until it is back, the clocks run on (Kotlin twin: hidden).
    private func outOfSight(_ document: NNDocument) -> Bool {
        seen && document.view.window == nil && !states.values.contains {
            Self.visualElement($0.element)?.boxView?.window != nil
        }
    }

    /// Reflow can reveal a loop after style resolution. Sample only returning paint loops on
    /// their original clocks. A changed sample needs a style pass before this flush returns.
    func resumeVisibleLoops(scrolling: Bool = false) -> Bool {
        guard hasDistant else { return false }
        hasDistant = false
        let now = Self.now()
        var resume = false, changed = false
        for state in states.values where state.distant {
            guard let el = state.element, let s = el.cascadeStyle else { continue }
            if Self.distantPaint(el, state) { hasDistant = true; continue }
            state.distant = false
            resume = true
            let paint = values(state, s, now: now)
            if paint != state.paint {
                state.paint = paint
                restyleNext(el, schedule: false)
                if scrolling && state.svg { unflushedSVG[ObjectIdentifier(el)] = el } else { changed = true }
            }
        }
        if resume { start() }
        return changed
    }
    private var hasDistant = false

    /// Called when the viewport scrolls: flushes any offscreen animated elements that just entered the viewport band.
    func viewportMoved() {
        if resumeVisibleLoops(scrolling: true) { document?.setNeedsFlush() }
        guard let document, !unflushedFull.isEmpty || !unflushedSVG.isEmpty else { return }
        if unflushedFull.values.contains(where: { Self.nearViewport($0) }) {
            unflushedFull.removeAll()
            unflushedSVG.removeAll()
            document.setNeedsFlush()
            return
        }
        if !unflushedSVG.isEmpty {
            let ready = unflushedSVG.filter { Self.nearViewport($0.value) }
            if !ready.isEmpty {
                for k in ready.keys { unflushedSVG.removeValue(forKey: k) }
                if !document.flushSVG(Array(ready.values)) {
                    unflushedSVG.removeAll()
                    document.setNeedsFlush()
                }
            }
        }
    }

    fileprivate func tick() {
        guard let document else { stopAll(); return }
        if outOfSight(document) {
            link?.isPaused = true
            timer?.cancel()
            timer = nil
            pausedOutOfSight = true
            return
        }
        // one time for both (as the Kotlin twin's tick): a later time could stop the link after a frame short of the
        // end, so the end value (a transition's, or the style's own after it) would never be applied
        let now = Self.now()
        ticks &+= 1
        _ = apply(now: now, stamp: true)
        // boxes all more than a screen away from the viewport show nothing while they move: their frames lay nothing
        // out until one comes near or they end (each layout is the whole document's; Kotlin twin: tick). SVG content
        // paint-only changes restyle and redraw only their outer `<svg>` without a full document flush.
        let advancing = nextTickTime(now) != nil
        if !unflushedFull.isEmpty && (!advancing || unflushedFull.values.contains(where: { Self.nearViewport($0) })) {
            unflushedFull.removeAll()
            unflushedSVG.removeAll()
            document.flush()
        } else if !unflushedSVG.isEmpty {
            let ready = unflushedSVG.filter { key, el in
                guard let st = states[key] else { return true }
                return !st.advances(now) || Self.nearViewport(el)
            }
            if !ready.isEmpty {
                for k in ready.keys { unflushedSVG.removeValue(forKey: k) }
                if !document.flushSVG(Array(ready.values)) {
                    unflushedSVG.removeAll()
                    document.flush()
                }
            }
        }
        // (asked again: the flush may have started another)
        scheduleNext(now: now)
    }

    /// Elements whose animated values changed while offscreen and have not been flushed yet.
    private var unflushedFull: [ObjectIdentifier: NNElement] = [:]
    private var unflushedSVG: [ObjectIdentifier: NNElement] = [:]
    /// Display-link / timer frames so far (tests: a frame costs one flush).
    private(set) var ticks = 0

    /// Whether `el`'s box view (or an SVG content element's outer `<svg>`) is within a screen's height of its window.
    private static func nearViewport(_ el: NNElement) -> Bool {
        guard let outer = visualElement(el), let view = outer.boxView, let window = view.window else { return true }
        let r = view.convert(view.bounds, to: nil), h = window.bounds.height
        if r.maxY > -h && r.minY < 2 * h { return true }
        guard outer.tag == "svg" else { return false }
        // A distant SVG can still paint here through a reference or visible overflow.
        var node = el
        while true {
            if node.props["id"] != nil || svgReferenced.contains(node.tag) { return true }
            guard node !== outer, let parent = node.parent else { break }
            node = parent
        }
        guard let style = outer.style, style[.overflowX].keyword != "visible",
              style[.overflowY].keyword != "visible" else { return true }
        // convert follows the model layer. A presentation transform may be elsewhere.
        var box = outer.box
        while let b = box {
            if b.view.animatesStacking { return true }
            box = b.parentBox
        }
        return false
    }

    // A looping filter or clip can extend beyond its own box. Use a clipping parent's
    // bounds, and never suspend a track that can move layout or has an end to deliver.
    private static func distantPaint(_ el: NNElement, _ state: State) -> Bool {
        if state.svg { return distantSVG(el) }
        guard !state.outer, !el.isPseudo, let clip = el.box?.parentBox, let parent = clip.owner,
              parent.box === clip, let s = parent.style,
              ["hidden", "clip"].contains(s[.overflowX].keyword),
              ["hidden", "clip"].contains(s[.overflowY].keyword),
              state.keyframes.allSatisfy({ $0.tracks.keys.allSatisfy(paintSet.contains) }),
              !nearViewport(parent) else { return false }
        var ancestor: NNBox? = clip
        while let box = ancestor {
            guard !box.view.animatesStacking, let style = box.owner?.style, NNTransform.isIdentity(style),
                  !["sticky", "fixed"].contains(style[.position].keyword) else { return false }
            ancestor = box.parentBox
        }
        return true
    }

    /// Inner SVG shapes have no box. Skip only looping paint, keeping the clock running so the first
    /// frame back in range samples the current time. Referenced artwork may draw elsewhere.
    private static func distantSVG(_ el: NNElement) -> Bool {
        var x = el
        while NNSVGAnimation.isContent(x.tag, parent: x.parent?.tag) {
            guard x.props["id"] == nil, !svgReferenced.contains(x.tag), let p = x.parent else { return false }
            x = p
        }
        // The layout box bounds the artwork only if both axes clip.
        guard x.tag == "svg", x.props["id"] == nil, let s = x.style,
              s[.overflowX].keyword != "visible", s[.overflowY].keyword != "visible", !nearViewport(x) else { return false }
        // UIKit converts static transforms, but a presentation transform can differ from the model layer.
        var box = x.box
        while let b = box {
            if b.view.animatesStacking { return false }
            box = b.parentBox
        }
        return true
    }

    /// Sets every animated box's values for `now` on its Yoga node; true when one changed (the document lays out).
    @discardableResult
    func apply(now: Double, stamp: Bool = false) -> Bool {
        var changed = false
        // between frames (a flush while the display link or step timer runs: a commit's, or a frame's own) the paint values
        // stay the last frame's: a value moved with the clock would restyle the element and post another flush, whose apply
        // sees the clock moved again (flushes back to back, not one a frame, for as long as one animates). The next frame
        // sets them; an element's restyle sets a new animation's or transition's first values (Kotlin twin: apply).
        let between = !stamp && (link != nil || timer != nil || pausedOutOfSight)
        for (key, state) in states {
            if stamp && state.distant { continue }
            var woke = false
            if stamp { // the first frame showing them: their clocks start (elapsed 0 was laid out by the flush before)
                for i in state.keyframes.indices where state.keyframes[i].timeline.start.isNaN { state.keyframes[i].timeline.start = now }
                for (p, r) in state.running where r.start.isNaN { state.running[p]?.start = now }
                for (n, v) in state.vars where v.run.start.isNaN { state.vars[n]?.run.start = now }
            }
            guard let el = state.element, let s = el.cascadeStyle else { states[key] = nil; continue }
            if state.svg {
                guard let rendered = Self.rendered(el, in: document) else { states[key] = nil; continue }
                if !rendered { // ends while not rendered (no display link restyling a hidden spinner)
                    if !state.dormant, sleep(state, dirty: true) { unflushedFull[key] = el; changed = true }
                    continue
                }
                if state.dormant, let table = document?.styles { // shown again: its animations start over
                    state.dormant = false
                    updateKeyframes(state, s, table: table, now: now)
                    if state.isIdle { states[key] = nil; continue }
                    for p in NNSVGAnimation.props { state.base[p] = s[p] }
                    scheduleNext(now: now)
                    woke = true
                }
                if state.native || state.distant { continue } // played by the drawing or waiting for the viewport
                if let track = dashTrack(state, s) {
                    // (the svg's drawing is shape layers, built by the flush that showed the first frame; a picture cannot play it)
                    switch Self.drawsLayers(el, document) {
                    case true?: if setNative(state, track) { unflushedFull[key] = el; changed = true }; continue
                    case false?: state.refused = true
                    case nil: break // not drawn yet: this frame runs here, the next one may hand it over
                    }
                }
            } else if state.dormant || el.box?.placement == nil {
                // not laid out: ends under `display: none` (shown again it starts over: `wake`); content presented outside
                // the page is laid out after this; one without a box (a virtual list's row away) is dropped
                let rendered = Self.rendered(el, in: document)
                if rendered == false { if !state.dormant, sleep(state, dirty: true) { unflushedFull[key] = el; changed = true } }
                else if rendered == nil || el.box == nil && !state.dormant && !Self.presentedOutside(el, in: document) { states[key] = nil }
                continue
            }
            // Layout still has to observe removal and display:none above a suspended loop.
            if state.distant { continue }
            // Do this before restyleNext, which posts its own flush even if tick skips layout.
            if stamp, !woke, !state.holdsEnd, state.running.isEmpty, state.vars.isEmpty, !state.keyframes.isEmpty,
               state.keyframes.allSatisfy({ $0.timeline.iterations.isInfinite }), Self.distantPaint(el, state) {
                state.distant = true
                hasDistant = true
                continue
            }
            let hold = between && !woke
            // Hold the last frame unless wake cleared the first sample or Yoga measured an intrinsic endpoint.
            if state.pendingWakeLayout { state.pendingWakeLayout = false }
            else if hold, state.measured.isEmpty { continue }
            if !hold, !state.active(now) { // (held: ended by the next frame, with its end value)
                state.running = [:]
                state.vars = [:]
                // finished keyframes stay (not replayed by a restyle); one styled with paint values stays until the
                // restyle that drops them: without it, that restyle would take the last animated value for the
                // before-change value and start a transition to the end again (one per frame, never reaching it)
                if state.keyframes.isEmpty, state.paint.isEmpty { states[key] = nil }
            }
            let (v, paint) = Self.split(values(state, s, now: now), state) // a finished animation filling forwards (or both) holds its end
            if !hold, paint != state.paint { // restyled with them (paintStyle) by the next flush
                state.paint = paint
                restyleNext(el, schedule: !stamp)
                if state.svg && state.vars.isEmpty && state.current.isEmpty && !woke { unflushedSVG[key] = el } else { unflushedFull[key] = el }
                changed = true
            }
            let vars = hold ? state.varValues : varValues(state, now: now)
            if vars != state.varValues { // restyled with them (NNStyleResolver.compute animatedVars) by the next flush
                state.varValues = vars
                restyleNext(el, schedule: !stamp)
                unflushedFull[key] = el
                changed = true
            }
            guard v != state.current, let box = el.box, var place = box.placement else { continue }
            state.current = v
            let m = layoutStyle(el, box.tablePart.adjust(el.style ?? s)) // (layout's resolved style: DOM/NNAutoRatio)
            if NNYoga.hasMixedLengths(m) { place.containingBlock = NNYoga.containingBlock(m, box.yoga, place, box: box) }
            NNYoga.apply(m, to: box.yoga, place)
            box.animatedStyle = v.isEmpty ? nil : m
            document?.markNeedsSync(el) // synced again: its container's measures of it (a flex item's min-content) follow
            unflushedFull[key] = el
            changed = true
        }
        return changed
    }

    /// After the document's layout: keyword endpoints measured (the boxes laid out with the keyword once), then the values
    /// for `now`; true when the document lays out again.
    func afterLayout(_ layout: () -> Void) -> Bool {
        if !waiters.isEmpty { scheduleWait() } // after the flush that starts what they wait for
        guard !states.isEmpty else { return false }
        for state in states.values where state.dormant && !state.svg { // laid out again (what was presented outside the page…)
            if let el = state.element, el.box?.placement != nil, Self.rendered(el, in: document) == true { wake(state, el) }
        }
        if needsMeasure {
            needsMeasure = false
            var measuring: [(State, NNBox, [NNProp: String])] = []
            for state in states.values {
                guard let el = state.element, let s = el.cascadeStyle, let box = el.box, let place = box.placement else { continue }
                var keywords: [NNProp: String] = [:]
                for p in [NNProp.width, .height] {
                    let endpoints = state.keyframes.flatMap { $0.tracks[p]?.map(\.value) ?? [] } + (state.running[p].map { [$0.from, $0.to] } ?? [])
                    if let k = endpoints.first(where: { isKeywordEndpoint($0, s) }).flatMap(keyword) { keywords[p] = k }
                }
                guard !keywords.isEmpty else { continue }
                var m = layoutStyle(el, box.tablePart.adjust(el.style ?? s))
                for (p, k) in keywords { m[p] = .keyword(k) }
                NNYoga.apply(m, to: box.yoga, place)
                measuring.append((state, box, keywords))
            }
            if !measuring.isEmpty {
                layout()
                for (state, box, keywords) in measuring {
                    let content = YGNodeStyleGetBoxSizing(box.yoga) == .contentBox
                    for p in keywords.keys {
                        let horizontal = p == .width
                        var size = Double(horizontal ? YGNodeLayoutGetWidth(box.yoga) : YGNodeLayoutGetHeight(box.yoga))
                        if content {
                            let edges: [YGEdge] = horizontal ? [.left, .right] : [.top, .bottom]
                            for e in edges { size -= Double(YGNodeLayoutGetPadding(box.yoga, e) + YGNodeLayoutGetBorder(box.yoga, e)) }
                        }
                        state.measured[p] = max(size, 0)
                    }
                    state.current = [:] // set again below
                }
            }
        }
        return apply(now: Self.now())
    }

    /// The document restyled: keyword endpoints are measured again after its layout (their content may have changed).
    func contentChanged() { if states.values.contains(where: { !$0.measured.isEmpty }) { needsMeasure = true } }

    // MARK: - animationsEnd

    private static func waits(_ el: NNElement) -> Bool { (el.props["$events"]?.array?.contains(.string("onAnimationsEnd"))) == true }

    /// The element's handlers changed: it waits for `animationsEnd` now (and holds its animations' last frames), or no more.
    func eventsChanged(_ el: NNElement) {
        let waits = Self.waits(el)
        states[ObjectIdentifier(el)]?.holdsEnd = waits
        el.boxView?.holdsAnimationEnd = waits // its Core Animation exit holds its last frame too
        if waits { waitFor(el) } else { waiters[ObjectIdentifier(el)] = nil }
        document?.setNeedsFlush()
    }

    private func waitFor(_ el: NNElement) {
        let key = ObjectIdentifier(el)
        if waiters[key] == nil { waiters[key] = (el, 0) }
    }

    private func scheduleWait() {
        guard !waitScheduled else { return }
        waitScheduled = true
        DispatchQueue.main.async { [weak self] in self?.checkWaiters() }
    }

    /// Dispatches `animationsEnd` to the waiting elements whose animations (layout and Core Animation) ended; looks
    /// again when the next one ends (Core Animation's are stamped by the commit that shows them: a frame later).
    private func checkWaiters() {
        waitScheduled = false
        guard let document else { return }
        let now = Self.now()
        var next: Double?
        for (key, w) in waiters {
            let el = w.element
            guard Self.waits(el) else { waiters[key] = nil; continue }
            var end: Double? = states[key]?.end(now) ?? now
            if let view = el.boxView {
                view.layoutIfNeeded()
                if let e = view.animationsEnd() { end = end.map { max($0, e) } } else if w.polls < 30 { end = now + 1.0 / 60 }
            }
            guard let e = end else { continue } // infinite: never
            if e > now + 0.001 {
                waiters[key] = (el, w.polls + 1)
                next = min(next ?? e, e)
                continue
            }
            waiters[key] = nil
            NNEventLoop.afterEvent { [weak document, weak el] in
                guard let document, let el, let delegate = document.delegate else { return }
                _ = delegate.document(document, dispatch: "animationsEnd", to: el, payload: [:])
            }
        }
        if let next {
            waitScheduled = true
            DispatchQueue.main.asyncAfter(deadline: .now() + max(next - now, 0.001)) { [weak self] in self?.checkWaiters() }
        }
    }
}

/// CADisplayLink retains its target.
private final class NNWeakTarget: NSObject {
    weak var owner: NNLayoutAnimations?
    init(_ owner: NNLayoutAnimations) { self.owner = owner }
    @objc func tick() { owner?.tick() }
}

/// Filter Effects 1 §'Interpolation of filters' (`filter`, `backdrop-filter`): lists whose functions match pairwise
/// (the shorter one padded with the longer one's functions at their initial values for interpolation, `none` all of
/// them) interpolate function by function; anything else (other orders, `url()`) is discrete.
enum NNFilterList {
    /// Whether the lists interpolate (else a pair is discrete: an animation flips half-way, a transition does not run).
    static func matches(_ a: NNStyleValue, _ b: NNStyleValue) -> Bool {
        let names = { (v: NNStyleValue) in (v.list ?? []).map { $0.list?.first?.keyword ?? "" } }
        let (p, q) = (names(a), names(b))
        return max(p.count, q.count) > 0 && !(p + q).contains("url") && !(p + q).contains("") && zip(p, q).allSatisfy { $0 == $1 }
    }

    static func interpolate(_ a: NNStyleValue, _ b: NNStyleValue, _ u: Double) -> NNStyleValue {
        guard matches(a, b) else { return u < 0.5 ? a : b }
        let x = a.list ?? [], y = b.list ?? []
        let n = max(x.count, y.count)
        let longer = x.count >= y.count ? x : y
        let out: [NNStyleValue] = (0..<n).map { i in
            let f = i < x.count ? x[i] : initial(longer[i]), g = i < y.count ? y[i] : initial(longer[i])
            return mix(f, g, u)
        }
        return .list(out)
    }

    /// A function at its initial value for interpolation (blur 0, color functions their identity, a transparent shadow).
    private static func initial(_ f: NNStyleValue) -> NNStyleValue {
        guard let parts = f.list, let name = parts.first?.keyword else { return f }
        switch name {
        case "drop-shadow": return .list([.keyword(name), .number(0), .number(0), .number(0), .color(.clear)])
        case "brightness", "contrast", "opacity", "saturate": return .list([.keyword(name), .number(1)])
        default: return .list([.keyword(name), .number(0)])
        }
    }

    private static func mix(_ f: NNStyleValue, _ g: NNStyleValue, _ u: Double) -> NNStyleValue {
        guard let a = f.list, let b = g.list, a.count == b.count, let name = a.first?.keyword else { return u < 0.5 ? f : g }
        let args: [NNStyleValue] = zip(a.dropFirst(), b.dropFirst()).map { v, w in
            switch (v, w) {
            case (.number(let x), .number(let y)):
                let n = x + (y - x) * u
                // the functions' arguments are not negative (an easing's overshoot is clamped), hue-rotate's and shadow offsets are
                return .number(name == "hue-rotate" || name == "drop-shadow" ? n : max(n, 0))
            case (.color(let x), .color(let y)): return .color(x.mixed(with: y, weight: 1 - min(max(u, 0), 1), in: "oklab"))
            default: return u < 0.5 ? v : w
            }
        }
        // a drop shadow's blur is not negative either
        var out = [a[0]] + args
        if name == "drop-shadow", out.count == 5, case .number(let r) = out[3] { out[3] = .number(max(r, 0)) }
        return .list(out)
    }
}

/// A shape's `stroke-dashoffset` animation as its svg's drawing plays it (NNLayoutAnimations.dashTrack): `values`, one
/// iteration's computed values evenly spaced in time (the direction's reversal applied), from `begin` (the animation
/// clock, CACurrentMediaTime: its start + delay) for `duration` s, `iterations` times (alternating: every other one
/// backwards), filling before `begin` (`backwards`) and after its end (`forwards`) with the nearest value; outside those,
/// the style's own. The drawing resolves the values against its viewport and pathLength (NNSVGBuilder) and plays them on
/// the shape layer's lineDashPhase (NNInlineSVGView.layers).
struct NNSVGDashTrack: Equatable {
    var values: [NNStyleValue]
    var begin: Double, duration: Double, iterations: Double
    var alternate: Bool, backwards: Bool, forwards: Bool
}

/// CSS animations and transitions of SVG content elements (CSS Animations 1 and CSS Transitions 1 on the properties SVG 2
/// §'Styling' lists as animatable; the twin of android/…/dom/NNLayoutAnimations.kt's NNSVGAnimation). An element drawn by
/// its svg has no box or layer of its own, so its animated paint and geometry values restyle it each frame (the paint path
/// of NNLayoutAnimations, as `filter`'s) and the svg draws again: its signature reads the element's computed values
/// (NNInlineSVGView). The outer `<svg>` is a box: its own transform and opacity run on its layer (NNBoxAnimations).
enum NNSVGAnimation {
    static let props: [NNProp] = [.transform, .translate, .rotate, .scale, .transformOrigin, .opacity, .color, .fill, .fillOpacity,
                                  .stroke, .strokeOpacity, .strokeWidth, .strokeDasharray, .strokeDashoffset, .strokeMiterlimit,
                                  .stopColor, .stopOpacity, .floodColor, .floodOpacity, .lightingColor, .cx, .cy, .r, .rx, .ry, .x, .y, .width, .height]
    static let set = Set(props)
    /// Values that are not negative (an easing's overshoot is clamped, CSS Values 4 §3: the property's range).
    private static let nonNegative: Set<NNProp> = [.opacity, .fillOpacity, .strokeOpacity, .stopOpacity, .floodOpacity, .strokeWidth,
                                                   .strokeMiterlimit, .r, .rx, .ry, .width, .height]

    /// An element its svg draws (any SVG element but the outer `<svg>`, which is a box), by its tag and its parent's.
    static func isContent(_ tag: String, parent: String?) -> Bool {
        NNInlineStyle.isSVG(tag) && (tag != "svg" || parent.map(NNInlineStyle.isSVG) == true)
    }

    /// The value between `a` and `b` at `u` by computed value type (CSS Values 4 §3): numbers and lengths of one unit,
    /// `calc(% + px)` mixes, colors in Oklab, lists of the same shape element by element (transform functions of the same
    /// names, the shorter list padded with the other's functions at identity, CSS Transforms 1 §9; dash arrays repeated to
    /// their least common multiple, SVG 2 §13.5.4); nil when not interpolable (discrete: it flips half-way).
    static func interpolate(_ a: NNStyleValue, _ b: NNStyleValue, _ u: Double, _ p: NNProp) -> NNStyleValue? {
        var v: NNStyleValue?
        if p == .transform { v = transform(a, b, u) }
        else if p == .translate || p == .scale || p == .rotate { let (x, y) = individual(a, b, p); v = mix(x, y, u) }
        else if p == .strokeDasharray {
            // computed as written ("6 5", "10px, 5%": NNCSSText), drawn as text (NNSVG.dashes)
            guard let x = dashes(a), let y = dashes(b), !x.isEmpty, !y.isEmpty else { return nil }
            var (g, h) = (x.count, y.count)
            while h > 0 { (g, h) = (h, g % h) }
            let n = x.count * y.count / g
            guard let l = mix(.list((0..<n).map { x[$0 % x.count] }), .list((0..<n).map { y[$0 % y.count] }), u)?.list else { return nil }
            return .keyword(l.map { d -> String in
                switch d {
                case .percent(let q): return "\(max(q, 0))%"
                case .em(let e): return "\(max(e, 0))em"
                default: return "\(max(d.number ?? 0, 0))"
                }
            }.joined(separator: " "))
        } else { v = mix(a, b, u) }
        guard let out = v, nonNegative.contains(p) else { return v }
        func clamp(_ v: NNStyleValue) -> NNStyleValue {
            switch v {
            case .number(let n): return .number(p == .strokeMiterlimit ? max(n, 1) : max(n, 0))
            case .percent(let n): return .percent(max(n, 0))
            case .em(let n): return .em(max(n, 0))
            default: return v
            }
        }
        return clamp(out)
    }

    private static func mix(_ a: NNStyleValue, _ b: NNStyleValue, _ u: Double) -> NNStyleValue? {
        func m(_ x: Double, _ y: Double) -> Double { x + (y - x) * u }
        switch (a, b) {
        case (.number(let x), .number(let y)): return .number(m(x, y))
        case (.percent(let x), .percent(let y)): return .percent(m(x, y))
        case (.em(let x), .em(let y)): return .em(m(x, y))
        case (.viewport(let x, let h), .viewport(let y, let k)) where h == k: return .viewport(m(x, y), height: h)
        case (.color(let x), .color(let y)): return .color(x.mixed(with: y, weight: 1 - min(max(u, 0), 1), in: "oklab"))
        case (.keyword(let x), .keyword(let y)) where x == y: return a
        case (.list(let x), .list(let y)) where x.count == y.count:
            var out: [NNStyleValue] = []
            for (p, q) in zip(x, y) { guard let v = mix(p, q, u) else { return nil }; out.append(v) }
            return .list(out)
        default:
            guard let x = calc(a), let y = calc(b) else { return nil }
            let q = m(x.0, y.0), n = m(x.1, y.1)
            return q == 0 ? .number(n) : n == 0 ? .percent(q) : .list([.percent(q), .number(n)])
        }
    }

    /// `translate`, `scale`, `rotate` as a pair of one shape (CSS Transforms 2 §5.1, §9): `none` is the identity in the
    /// other side's shape (a rotation about its axis by 0), a 2D translate or scale is 3D with a z of 0 (a scale's 1).
    private static func individual(_ a: NNStyleValue, _ b: NNStyleValue, _ p: NNProp) -> (NNStyleValue, NNStyleValue) {
        if a.keyword == "none", b.keyword == "none" { return (a, b) }
        if p == .rotate {
            func zero(_ other: NNStyleValue) -> NNStyleValue { other.list.map { .list(Array($0.dropLast()) + [.number(0)]) } ?? .number(0) }
            return (a.keyword == "none" ? zero(b) : a, b.keyword == "none" ? zero(a) : b)
        }
        let unit = NNStyleValue.number(p == .scale ? 1 : 0)
        let n = max(a.list?.count ?? 0, b.list?.count ?? 0)
        func padded(_ v: NNStyleValue) -> NNStyleValue {
            let l = v.keyword == "none" ? [] : v.list ?? [v]
            return .list(l + Array(repeating: unit, count: max(n - l.count, 0)))
        }
        return (padded(a), padded(b))
    }

    /// A dash array's lengths (px, %, em); nil for `none` or another unit (discrete).
    private static func dashes(_ v: NNStyleValue) -> [NNStyleValue]? {
        switch v {
        case .number, .percent, .em: return [v] // one length ("30" decodes as a number)
        case .list(let l): return l.allSatisfy { $0.number != nil } ? l : nil
        default: break
        }
        guard case .keyword(let text) = v, text != "none" else { return nil }
        var out: [NNStyleValue] = []
        for part in text.split(whereSeparator: { $0 == " " || $0 == "," }) {
            let t = String(part)
            if t.hasSuffix("%"), let n = Double(t.dropLast()) { out.append(.percent(n)) }
            else if t.hasSuffix("em"), let n = Double(t.dropLast(2)) { out.append(.em(n)) }
            else if let n = Double(t.hasSuffix("px") ? String(t.dropLast(2)) : t) { out.append(.number(n)) }
            else { return nil }
        }
        return out
    }

    /// `calc(% + px)` parts of a length.
    private static func calc(_ v: NNStyleValue) -> (Double, Double)? {
        switch v {
        case .number(let n): return (0, n)
        case .percent(let q): return (q, 0)
        case .list(let l) where l.count == 2:
            if case .percent(let q) = l[0], case .number(let n) = l[1] { return (q, n) }
            return nil
        default: return nil
        }
    }

    private static func transform(_ a: NNStyleValue, _ b: NNStyleValue, _ u: Double) -> NNStyleValue? {
        func functions(_ v: NNStyleValue) -> [[NNStyleValue]]? { v.keyword == "none" ? [] : v.list?.compactMap(\.list) }
        guard let x = functions(a), let y = functions(b) else { return nil }
        var out: [NNStyleValue] = []
        for i in 0..<max(x.count, y.count) {
            var p = i < x.count ? x[i] : nil, q = i < y.count ? y[i] : nil
            if let f = p, let g = q, f.first?.keyword != g.first?.keyword { (p, q) = (threeD(f, like: g), threeD(g, like: f)) }
            guard let name = (p ?? q)?.first?.keyword, (q ?? p)?.first?.keyword == name,
                  let v = mix(.list(p ?? identity(q!)), .list(q ?? identity(p!)), u) else { return nil }
            out.append(v)
        }
        return .list(out)
    }

    /// A 2D translate or scale as its 3D primitive when the other side's function is (a z of 0, a scale's 1).
    private static func threeD(_ f: [NNStyleValue], like g: [NNStyleValue]) -> [NNStyleValue] {
        switch (f.first?.keyword, g.first?.keyword) {
        case ("translate", "translate3d") where f.count == 3: return [.keyword("translate3d"), f[1], f[2], .number(0)]
        case ("scale", "scale3d") where f.count == 3: return [.keyword("scale3d"), f[1], f[2], .number(1)]
        default: return f
        }
    }

    /// A transform function at identity (its name kept; rotate3d keeps its axis).
    private static func identity(_ f: [NNStyleValue]) -> [NNStyleValue] {
        let name = f.first?.keyword ?? ""
        if name == "matrix" { return [f[0]] + [1, 0, 0, 1, 0, 0].map { NNStyleValue.number($0) } }
        if name == "rotate3d", f.count == 5 { return Array(f[..<4]) + [.number(0)] }
        let one: Double = name.hasPrefix("scale") ? 1 : 0
        return [f[0]] + f.dropFirst().map { _ in NNStyleValue.number(one) }
    }
}

// The animation clock: what layout animations' frames, restyles and `animationsEnd` read (CACurrentMediaTime's seconds;
// Kotlin twin: NNLayoutAnimations.now). Core Animation's own animations (NNBoxView) keep the media clock: the render
// server runs them. At the file's end, so release builds keep their line numbers (traps embed #line).
extension NNLayoutAnimations {
    #if DEBUG
    /// Tests only: the time the clock reads while set (the DOM harness advances it step by step and shows a frame with
    /// `testFrame`, so a sample is the value at that exact time); nil: CACurrentMediaTime.
    nonisolated(unsafe) static var testClock: Double?
    static func now() -> Double { testClock ?? CACurrentMediaTime() }
    /// Tests only: one display-link frame (`tick`) at the clock's time.
    func testFrame() { tick() }
    #else
    @inline(__always) static func now() -> Double { CACurrentMediaTime() }
    #endif
}

extension NNLayoutAnimations.State {
    func animationStart(_ name: String, _ occurrence: Int) -> Double? {
        guard let start = keyframes.filter({ $0.name == name }).dropFirst(occurrence).first?.timeline.start else { return nil }
        return start.isNaN ? 0 : start
    }

    func observeTransitions(_ ends: NNAnimationEnds, _ el: NNElement, _ now: Double) {
        ends.reconcile(el, self, now)
        for (p, r) in running { ends.layout(el, p.name, r.start, r.duration, r.delay, now) }
        for (key, v) in vars { ends.layout(el, key, v.run.start, v.run.duration, v.run.delay, now) }
    }

    func transitionEnd(_ key: String) -> Double? {
        if let p = NNProp.byName[key]?.first { return running[p]?.end }
        return vars[key]?.run.end
    }
}

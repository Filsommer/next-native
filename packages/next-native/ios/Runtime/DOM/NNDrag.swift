// Motion 12.42's drag (framer-motion VisualElementDragControls + PanSession, motion-dom inertia), played on the UI
// thread. The Motion shim gives a drag component one `$drag` prop (axis, the ids of its x / y motion values and their
// shown values, constraints, elasticity, the release's inertia options) and every element whose style reads a value
// native can compute from a dragged one a `$mv` prop (key → [shown value, root value id, number maps]: the value
// itself or useTransform of it with number ranges). A touch down on a drag element (the closest one: Motion's drag lock)
// that moves 3 px (PanSession's threshold; useDragControls' start at once: natively the drag begins at the lift) drags it: each move sets the root values (origin + the finger's offset,
// Motion's applyConstraints with dragElastic outside the constraints) and draws every bound element with an additive
// layer animation over its CSS (the translation, a scale ratio, an opacity difference to what the shim last rendered);
// its lift (or a cancel: a scroll took the touch) releases it: Motion's inertia per axis from the finger's velocity
// (PanSession's getVelocity over 100 ms of its per-frame history: a finger resting before the lift has none), with its
// boundary spring, sampled at 60 Hz into keyframes once (no work per frame), one release per value (dragging another
// element leaves it playing). JS hears the drag's start, end (Motion's info: point, delta, offset, velocity) and settle (the final values,
// which the shim sets: its re-render shows them, and an override ends once the element's `$mv` shows what native drew);
// each move too when something in JS follows the values (`live`: onDrag, a listener, a function useTransform). The
// page's touch-action (the shim's `pan-x` for drag="y", as Motion's) keeps scroll views and the back swipe off the
// dragged axis (NNTouchAction). A touch on an element whose values are still released stops them where they are
// (Motion's stopAnimation); so does JS animating one (the shim's `yield`: Motion's new animation replaces the inertia),
// its elements then showing JS's values from their next render. Android twin: dom/NNDrag.kt + render/NNDragTrack (lockstep).

import QuartzCore
import UIKit

final class NNDrag {
    private weak var document: NNDocument?
    init(_ document: NNDocument) { self.document = document }

    /// Elements with a `$mv` per root value id, and the drag elements.
    private var bound: [Int: [Weak]] = [:]
    private struct Weak { weak var element: NNElement? }
    /// Root values native drives now (a drag or its release), their live values; `runs`: the release sampling each one
    /// (one per drag's release: two elements' releases play side by side).
    private var live: [Int: Double] = [:]
    private var runs: [Int: Run] = [:]
    /// Values JS took back mid-release (`yield`): their elements' overrides end with their next `$mv`.
    /// `yieldVelocities`: the last yield's values' velocities (px/s; the shim starts the state's spring with them).
    private(set) var yieldVelocities: [Int: Double] = [:]
    private var yielded = Set<Int>()
    /// Elements drawn by an override, until their `$mv` shows what native drew (`settled`).
    private var overridden: [ObjectIdentifier: Weak] = [:]
    private var settled: [Int: Double] = [:]
    private var session: Session? {
        didSet {
            if oldValue !== session, asksTopRate { asksTopRate = false; MainActor.assumeIsolated { NNFrameRate.end() } }
            if oldValue !== session { stopAutoScroll() }
        }
    }
    /// ProMotion: a finger dragging asks the display's top rate (as a scroll view's drag, Render/NNFrameRate's
    /// dragStart), from the drag's start until its session ends; the release's keyframes ask it themselves
    ///.
    private(set) var asksTopRate = false
    /// The touch down point and time (a drag useDragControls starts from it).
    private var down: (p: CGPoint, t: Double)?
    private var redraw: [Weak] = []

    /// The end of a flush: the elements re-rendered while driven, drawn over their new CSS.
    func didFlush() {
        relaid()
        guard !redraw.isEmpty else { return }
        let list = redraw.compactMap(\.element)
        redraw = []
        for el in list { if let r = run(of: el), r.start.isFinite { drawRun(r, [el]) } else { drawLive([el]) } }
    }

    private func run(of el: NNElement) -> Run? { Self.roots(el).lazy.compactMap { self.runs[$0] }.first }

    var isEmpty: Bool { bound.isEmpty }

    #if DEBUG
    /// `-NNDragTrace YES`: the drag's steps in the device log (probes).
    private static let tracing = UserDefaults.standard.bool(forKey: "NNDragTrace")
    static func trace(_ s: @autoclosure () -> String) { if tracing { NSLog("NNDrag %@", s()) } }
    private func trace(_ s: @autoclosure () -> String) { Self.trace(s()) }
    #else
    @inline(__always) private func trace(_ s: @autoclosure () -> String) {}
    @inline(__always) static func trace(_ s: @autoclosure () -> String) {}
    #endif

    // MARK: - Props

    /// The element's `$drag` / `$mv` changed.
    func update(_ el: NNElement) {
        for id in Self.roots(el) {
            var list = bound[id, default: []]
            list.removeAll { $0.element == nil }
            if !list.contains(where: { $0.element === el }) { list.append(Weak(element: el)) }
            bound[id] = list
        }
        guard overridden[ObjectIdentifier(el)] != nil || Self.roots(el).contains(where: { live[$0] != nil }) else { return }
        if !yielded.isEmpty, Self.roots(el).contains(where: yielded.contains), !Self.roots(el).contains(where: { live[$0] != nil }) {
            return clear(el) // JS took its values back: its CSS shows JS's
        }
        // driven: drawn again over what it shows now (the shim re-rendered it mid-drag: whileDrag, onDragEnd's values),
        // once the flush applied its CSS transform (the additive value depends on it: didFlush)
        if Self.roots(el).contains(where: { live[$0] != nil }) {
            redraw.append(Weak(element: el))
            document?.setNeedsFlush()
            return
        }
        if shows(el) { clear(el) } // a re-render showing what native drew: its override ends
    }

    private static func roots(_ el: NNElement) -> [Int] {
        var ids: [Int] = []
        if let mv = el.props["$mv"]?.object { for (_, v) in mv { if let a = v.array, a.count > 1, let id = a[1].number { ids.append(Int(id)) } } }
        return ids
    }

    /// Whether the element's `$mv` shows the settled values (native's override draws nothing more).
    private func shows(_ el: NNElement) -> Bool {
        guard let mv = el.props["$mv"]?.object else { return true }
        for (_, v) in mv {
            guard let a = v.array, a.count > 1, let shown = a[0].number, let id = a[1].number, let root = settled[Int(id)] else { continue }
            if abs(Self.mapped(root, a.count > 2 ? a[2] : nil) - shown) > 0.01 { return false }
        }
        return true
    }

    // MARK: - Touches (NNDocumentView)

    struct Spec {
        var axis = "xy", x = 0, y = 0, vx = 0.0, vy = 0.0
        var elastic = [0.35, 0.35, 0.35, 0.35] // left, right, top, bottom
        var constraints: [Double?]? // left, right, top, bottom (relative), or from `ref`
        var ref: Int?
        var momentum = true, power = 0.8, timeConstant = 750.0, stiffness = 200.0, damping = 40.0, restDelta = 1.0, restSpeed = 10.0
        var min: Double?, max: Double?
        var snap = "", lock = false, live = false
        /// The app hears the drag's end (onDragEnd, `w`): the release waits at the lift until JS has run it (`play`).
        var waits = false
        /// Reorder.Item's (`as`): the scroll container scrolls near its edges while dragged (Motion's autoScrollIfNeeded).
        var autoScroll = false
        init?(_ v: NNValue?) {
            guard let o = v?.object, o["off"] == nil else { return nil }
            axis = o["a"]?.string ?? "xy"
            x = (o["x"]?.number ?? 0).saturatingInt; y = (o["y"]?.number ?? 0).saturatingInt
            vx = o["vx"]?.number ?? 0; vy = o["vy"]?.number ?? 0
            if let e = o["e"]?.array?.compactMap(\.number), e.count == 4 { elastic = e }
            if let c = o["c"]?.array, c.count == 4 { constraints = c.map(\.number) }
            ref = o["cr"]?.number.map(\.saturatingInt)
            if let t = o["t"]?.object {
                momentum = t["m"]?.number != 0
                power = t["p"]?.number ?? power; timeConstant = t["tc"]?.number ?? timeConstant
                stiffness = t["k"]?.number ?? stiffness; damping = t["d"]?.number ?? damping
                restDelta = t["rd"]?.number ?? restDelta; restSpeed = t["rs"]?.number ?? restSpeed
                min = t["min"]?.number; max = t["max"]?.number
            }
            snap = o["snap"]?.string ?? ""
            lock = o["lock"] != nil
            live = o["live"] != nil
            waits = o["w"] != nil
            autoScroll = o["as"] != nil
        }
    }

    private final class Session {
        let element: NNElement
        let spec: Spec
        let start: CGPoint
        var history: [(x: Double, y: Double, t: Double)]
        var origin = (x: 0.0, y: 0.0)
        var bounds: (x: (Double?, Double?), y: (Double?, Double?)) = ((nil, nil), (nil, nil))
        var constrained = false
        var started = false
        var direction: String?
        var last: CGPoint
        /// What scroll containers inside the document view scrolled under the finger since the down (auto-scroll): added
        /// to its points, as Motion's PanSession moves its origin by an element's scroll (the page's scroll moves the
        /// finger's own document-view point: `last`).
        var shift = (x: 0.0, y: 0.0)
        /// Where its layout box was (document view points): a re-render moving it under the finger moves the origin.
        var laidAt: CGPoint?
        init(_ el: NNElement, _ spec: Spec, _ p: CGPoint, _ t: Double) {
            element = el; self.spec = spec; start = p; last = p
            history = [(Double(p.x), Double(p.y), t)]
        }
        func drags(_ axis: String) -> Bool { spec.axis.contains(axis) && (direction == nil || direction == axis) }
    }

    /// The touch the drag follows and the document view its points are in (NNDragRecognizer: the page's and the fixed
    /// layer's views may both see a touch; the one finding a drag element under it owns it).
    private weak var touch: UITouch?
    private weak var source: UIView?

    /// A touch went down on `el` at `p` (`view`'s points), `t` its timestamp (s).
    func touchBegan(_ el: NNElement?, at p: CGPoint, time t: Double, touch: UITouch? = nil, in view: UIView? = nil) {
        if let touch, touch === self.touch, session != nil { return } // the same touch, its drag found by another view
        self.touch = touch
        source = view
        down = (p, t * 1000)
        session = nil
        trace("down \(p) on \(el?.tag ?? "-")#\(el?.id ?? 0) drag \(el?.closest({ $0.props["$drag"] != nil })?.id ?? 0)")
        guard let el, let target = el.closest({ $0.props["$drag"] != nil && $0.props["$drag"]?.object?["listen"] == nil }),
              let spec = Spec(target.props["$drag"]) else { return }
        begin(target, spec, p, t * 1000)
    }

    private func begin(_ el: NNElement, _ spec: Spec, _ p: CGPoint, _ t: Double) {
        let s = Session(el, spec, p, t)
        // Motion's onSessionStart: stopAnimation (a running release stops where it is drawn)
        let frozen = freeze([spec.x, spec.y])
        s.origin = (frozen[spec.x] ?? live[spec.x] ?? spec.vx, frozen[spec.y] ?? live[spec.y] ?? spec.vy)
        session = s
        s.laidAt = box(el)?.origin
        resolveConstraints(s)
    }

    /// The dragged element's layout moved while the finger holds it (Reorder: the list re-rendered in a new order): the
    /// drag's origin and values move the other way, so it stays drawn under the finger and later moves are from its new
    /// place (Motion's VisualElementDragControls on a projection layout change). Android: NNDragTouches.relaid.
    private func relaid() {
        // (in the content of what auto-scroll moved under the finger: an inner scroller's scroll is no move of the slot)
        guard let s = session, let at = s.laidAt, let b = box(s.element)?.origin else { return }
        let now = CGPoint(x: b.x + s.shift.x, y: b.y + s.shift.y)
        guard now != at else { return }
        s.laidAt = now
        let dx = Double(now.x - at.x), dy = Double(now.y - at.y)
        if s.spec.axis.contains("x") { s.origin.x -= dx; if let v = live[s.spec.x] { live[s.spec.x] = v - dx } }
        if s.spec.axis.contains("y") { s.origin.y -= dy; if let v = live[s.spec.y] { live[s.spec.y] = v - dy } }
        if s.started { drawLive() }
    }

    /// useDragControls: start (from the touch down), stop (as a lift), cancel (no release); the shim's yield: JS animates
    /// a released value (Motion's value.start / jump stop the inertia, no onDragTransitionEnd): the release stops where it
    /// is drawn, held until its elements render JS's values; returns the values it stopped at (a state animation the shim
    /// starts then starts from them: a sheet's exit after onDragEnd).
    @discardableResult
    func control(_ el: NNElement, _ op: String) -> [Int: Double] {
        guard let spec = Spec(el.props["$drag"]) else { return [:] }
        switch op {
        case "yield": // (a settled release's too: a release done at once, values onDragTransitionEnd set)
            let idle = [spec.x, spec.y].filter { live[$0] == nil && runs[$0] == nil }
            let frozen = freeze([spec.x, spec.y], velocities: true)
            for id in Array(frozen.keys) + idle { live[id] = nil; yielded.insert(id) }
            unlift() // (JS took the values back: no settle comes)
            return frozen
        case "start": // the lift: the drag begins now, no move needed (Motion's 3 px threshold is a pointer's, not a lift's)
            guard let down else { return [:] }
            if session?.element !== el { begin(el, spec, down.p, down.t) }
            if let s = session, !s.started { moved(s, to: s.last, ms: down.t, lift: true) }
        case "stop": if let s = session, s.element === el { end(s, at: s.last, time: CACurrentMediaTime(), lifted: true) }
        default:
            if let s = session, s.element === el {
                session = nil
                if s.started { dispatch("motionDragEnd", s, payload: values(s)); settle([s.spec.x, s.spec.y], cancelled: true, element: el) }
            }
        }
        return [:]
    }

    func touchMoved(to p: CGPoint, time t: Double, touch: UITouch? = nil, in view: UIView? = nil) {
        if let touch, touch !== self.touch || view !== source { return }
        guard let s = session else { return trace("move \(p): no session") }
        moved(s, to: p, ms: t * 1000)
    }

    /// The finger at `p` (document view points; with what scrolled under it: `shift`). `lift`: useDragControls' start
    /// begins the drag where the finger rests (natively a drag begins at its lift, the long press or a grip's touch, not at
    /// a move): lifted, whileDrag, onDragStart now; the values move from the next move on.
    private func moved(_ s: Session, to raw: CGPoint, ms: Double, lift isLift: Bool = false) {
        s.last = raw
        let p = CGPoint(x: raw.x + s.shift.x, y: raw.y + s.shift.y)
        let offset = (Double(p.x - s.start.x), Double(p.y - s.start.y))
        if !s.started {
            guard isLift || hypot(offset.0, offset.1) >= 3 else { return } // PanSession's distanceThreshold
            s.started = true
            if !asksTopRate { asksTopRate = true; MainActor.assumeIsolated { NNFrameRate.begin() } }
            lift(s.element)
            if s.spec.autoScroll { startAutoScroll() }
            if !isLift { s.history.append((Double(p.x), Double(p.y), ms)) }
            dispatch("motionDragStart", s, payload: info(s, raw, now: ms))
            if isLift { return }
        } else {
            s.history.append((Double(p.x), Double(p.y), ms))
        }
        // the drag's values again: the last release's `yield` may come after the down, or after the lift
        yielded.subtract([s.spec.x, s.spec.y])
        if s.spec.lock && s.direction == nil { // Motion's getCurrentDirection: 10 px decide it, no move until then
            s.direction = abs(offset.1) > 10 ? "y" : abs(offset.0) > 10 ? "x" : nil
            if let d = s.direction, s.spec.live { dispatch("motionDirectionLock", s, payload: ["axis": d]) }
            return
        }
        if s.drags("x") { live[s.spec.x] = Self.constrain(s.origin.x + offset.0, s.bounds.x, (s.spec.elastic[0], s.spec.elastic[1]), s.constrained) }
        if s.drags("y") { live[s.spec.y] = Self.constrain(s.origin.y + offset.1, s.bounds.y, (s.spec.elastic[2], s.spec.elastic[3]), s.constrained) }
        drawLive()
        if s.spec.live { dispatch("motionDrag", s, payload: info(s, raw, now: ms)) }
    }

    /// The touch lifted (`lifted`), or a scroll / the system took it.
    func touchEnded(at p: CGPoint?, time t: Double, lifted: Bool, touch: UITouch? = nil, in view: UIView? = nil) {
        if let touch, touch !== self.touch || (view != nil && view !== source) { return }
        trace("end \(String(describing: p)) lifted \(lifted) session \(session != nil) started \(session?.started ?? false)")
        down = nil // (a useDragControls start after this is no lift: the finger is gone)
        guard let s = session else { return }
        end(s, at: p ?? s.last, time: t, lifted: lifted)
    }

    private func end(_ s: Session, at p: CGPoint, time t: Double, lifted: Bool) {
        session = nil
        let ids = [s.spec.x, s.spec.y].filter { live[$0] != nil }
        guard s.started else {
            // PanSession: a press that never dragged resumes a stopped release (snap / constraints), else it stays
            if !ids.isEmpty {
                if !s.spec.snap.isEmpty || s.constrained { if release(s, velocity: (0, 0)).atOnce { settle(ids, cancelled: false, element: s.element) } } // (no end event: not `instant`)
                else { settle(ids, cancelled: false, element: s.element) }
            }
            return
        }
        // Motion's getPanInfo at the end: a lift's own point (a cancel's: the last move), the velocity of its history up to
        // the lift (a point per frame while down: a finger resting 100 ms before the lift has velocity 0)
        let ms = t * 1000
        let payload = info(s, lifted ? p : s.last, now: ms)
        // onDragEnd may animate the values (a sheet's exit): Motion's postRender call runs before its inertia's first frame,
        // so the release waits at the lift until JS has run it (JS is on main: the end's dispatch returns after its render
        // and the `yield` that render sends), at most 250 ms; a yield meanwhile answers the lift's values and velocities
        let (atOnce, r) = release(s, velocity: Self.velocity(Self.frames(s.history, now: ms)), held: s.spec.waits)
        dispatch("motionDragEnd", s, payload: payload, then: r.map { r in { [weak self] in self?.play(r, s) } }) // (Motion: after its startAnimation)
        if let r { DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in self?.play(r, s) } }
        if atOnce { settle([s.spec.x, s.spec.y], cancelled: false, element: s.element, instant: true) }
    }

    // MARK: - Constraints and the release (Motion's math: also android dom/NNDrag.kt)

    private func resolveConstraints(_ s: Session) {
        if let c = s.spec.constraints {
            s.bounds = ((c[0], c[1]), (c[2], c[3]))
            s.constrained = true
        } else if let id = s.spec.ref, let doc = document, let c = doc.element(id), let cb = box(c), let lb = box(s.element) {
            // calcViewportConstraints: the element's laid-out box inside the ref's (flipped when the ref's is smaller)
            func axis(_ l0: Double, _ l1: Double, _ c0: Double, _ c1: Double) -> (Double?, Double?) {
                var mn = c0 - l0, mx = c1 - l1
                if c1 - c0 < l1 - l0 { swap(&mn, &mx) }
                return (mn, mx)
            }
            s.bounds = (axis(lb.minX, lb.maxX, cb.minX, cb.maxX), axis(lb.minY, lb.maxY, cb.minY, cb.maxY))
            s.constrained = true
        }
    }

    private func box(_ el: NNElement) -> CGRect? {
        guard let v = el.boxView, let sv = v.superview, let doc = document?.view else { return nil }
        let b = v.bounds, a = v.layer.anchorPoint, c = v.center
        return sv.convert(CGRect(x: c.x - a.x * b.width, y: c.y - a.y * b.height, width: b.width, height: b.height), to: doc)
    }

    /// Motion's applyConstraints: outside a bound, `elastic` of the way past it (none: at the bound).
    static func constrain(_ v: Double, _ b: (Double?, Double?), _ e: (Double, Double), _ on: Bool) -> Double {
        guard on else { return v }
        if let mn = b.0, v < mn { return e.0 != 0 ? mn + (v - mn) * e.0 : mn }
        if let mx = b.1, v > mx { return e.1 != 0 ? mx + (v - mx) * e.1 : mx }
        return v
    }

    /// Motion's history at `now` (ms) from `h` (the down point, then the moves): PanSession samples the pointer every frame
    /// while it is down (updatePoint is a keep-alive frame callback from the first move), so its history is the down
    /// point, then a point per frame from the drag's start, each at the latest move: a resting finger adds points where it
    /// rests. Rebuilt at 60 Hz back from `now`, as far as getVelocity looks (100 ms and two frames); times relative to
    /// `now`, so the choice does not depend on the clock's magnitude (the frame 6 back is exactly 100 ms old, not more:
    /// getVelocity's newest older point is 7 frames back, 116.7 ms).
    static func frames(_ h: [(x: Double, y: Double, t: Double)], now: Double) -> [(x: Double, y: Double, t: Double)] {
        guard h.count >= 2 else { return h }
        let f = 1000 / fps, end = Swift.max(now, h[h.count - 1].t), start = h[1].t - end
        var grid: [(x: Double, y: Double, t: Double)] = []
        var k = 0, i = h.count - 1
        while Double(k) * f <= 100 + 2 * f, -Double(k) * f > start {
            let t = -Double(k) * f
            while i > 1 && h[i].t - end > t { i -= 1 }
            grid.append((h[i].x, h[i].y, t))
            k += 1
        }
        return [(h[0].x, h[0].y, h[0].t - end), (h[1].x, h[1].y, start)] + grid.reversed()
    }

    /// PanSession's getVelocity (px/s): from the newest point more than 100 ms before the last one (the second one when the
    /// first is more than 200 ms older), to the last.
    static func velocity(_ h: [(x: Double, y: Double, t: Double)]) -> (Double, Double) {
        guard h.count >= 2, let last = h.last else { return (0, 0) }
        var i = h.count - 1, at = i
        while i >= 0 {
            at = i
            if last.t - h[i].t > 100 { break }
            i -= 1
        }
        if at == 0, h.count > 2, last.t - h[0].t > 200 { at = 1 }
        let p = h[at]
        let dt = (last.t - p.t) / 1000
        guard dt != 0 else { return (0, 0) }
        let vx = (last.x - p.x) / dt, vy = (last.y - p.y) / dt
        return (vx.isInfinite ? 0 : vx, vy.isInfinite ? 0 : vy)
    }

    /// Motion's inertia (motion-dom generators/inertia + spring), `t` in ms from the release.
    struct Inertia {
        let origin: Double, target: Double, amplitude: Double, tc: Double, restDelta: Double, restSpeed: Double
        let min: Double?, max: Double?, k: Double, d: Double
        private var boundaryT: Double?
        private var spring: Spring?
        private(set) var value: Double
        private(set) var done = false

        init(origin: Double, velocity: Double, power: Double, timeConstant: Double, stiffness: Double, damping: Double, restDelta: Double, restSpeed: Double, min: Double?, max: Double?) {
            self.origin = origin
            amplitude = power * velocity
            target = origin + amplitude
            tc = timeConstant; self.restDelta = restDelta; self.restSpeed = restSpeed
            self.min = min; self.max = max; k = stiffness; d = damping
            value = origin
            catchBoundary(0)
        }
        private func out(_ v: Double) -> Bool { (min.map { v < $0 } ?? false) || (max.map { v > $0 } ?? false) }
        private func nearest(_ v: Double) -> Double {
            guard let mn = min else { return max! }
            guard let mx = max else { return mn }
            return abs(mn - v) < abs(mx - v) ? mn : mx
        }
        private func latest(_ t: Double) -> Double { target - amplitude * exp(-t / tc) }
        private mutating func friction(_ t: Double) {
            let delta = -amplitude * exp(-t / tc)
            done = abs(delta) <= restDelta
            value = done ? target : target + delta
        }
        private mutating func catchBoundary(_ t: Double) {
            guard out(value) else { return }
            boundaryT = t
            // getGeneratorVelocity: over the last 5 ms (none at 0), px/s
            let prev = Swift.max(t - 5, 0)
            let v = t - prev == 0 ? 0 : (value - latest(prev)) * 1000 / (t - prev)
            spring = Spring(from: value, to: nearest(value), velocity: v, stiffness: k, damping: d, restDelta: restDelta, restSpeed: restSpeed)
        }
        mutating func next(_ t: Double) -> Double {
            var updated = false
            if spring == nil && boundaryT == nil { updated = true; friction(t); catchBoundary(t) }
            if let bt = boundaryT, t >= bt, var s = spring {
                value = s.next(t - bt)
                done = s.done
                spring = s
                return value
            }
            if !updated { friction(t) }
            return value
        }
    }

    /// Motion's physics spring (mass 1), `velocity` px/s, `t` ms.
    struct Spring {
        let origin: Double, target: Double, v0: Double, zeta: Double, w0: Double, restDelta: Double, restSpeed: Double
        private(set) var done = false
        init(from: Double, to: Double, velocity: Double, stiffness: Double, damping: Double, restDelta: Double, restSpeed: Double) {
            origin = from; target = to
            v0 = -velocity / 1000
            zeta = damping / (2 * stiffness.squareRoot())
            w0 = stiffness.squareRoot() / 1000
            self.restDelta = restDelta; self.restSpeed = restSpeed
        }
        mutating func next(_ t: Double) -> Double {
            let d0 = target - origin
            var x: Double, v: Double // v in px/ms
            if zeta < 1 {
                let wd = w0 * (1 - zeta * zeta).squareRoot()
                let A = (v0 + zeta * w0 * d0) / wd
                let env = exp(-zeta * w0 * t)
                x = target - env * (A * sin(wd * t) + d0 * cos(wd * t))
                v = env * ((zeta * w0 * A + d0 * wd) * sin(wd * t) + (zeta * w0 * d0 - A * wd) * cos(wd * t))
            } else if zeta == 1 {
                let C = v0 + w0 * d0
                x = target - exp(-w0 * t) * (d0 + C * t)
                v = exp(-w0 * t) * (w0 * C * t - v0)
            } else {
                let wd = w0 * (zeta * zeta - 1).squareRoot()
                let env = exp(-zeta * w0 * t), f = Swift.min(wd * t, 300)
                x = target - env * ((v0 + zeta * w0 * d0) * sinh(f) + wd * d0 * cosh(f)) / wd
                let P = (v0 + zeta * w0 * d0) / wd
                v = env * ((zeta * w0 * P - d0 * wd) * sinh(f) + (zeta * w0 * d0 - P * wd) * cosh(f))
            }
            done = abs(v * 1000) <= restSpeed && abs(target - x) <= restDelta
            return done ? target : x
        }
    }

    private final class Run {
        var samples: [Int: [Double]] = [:]
        /// `start` infinite: held at the lift (its first samples) until it plays; `lift`: each value's velocity then.
        var start = Double.infinity, count = 0
        var lift: [Int: Double] = [:]
        func value(_ id: Int, at t: Double) -> Double? {
            guard let s = samples[id], !s.isEmpty else { return nil }
            let f = Swift.max(0, (t - start) * NNDrag.fps)
            let i = Swift.min(Int(f), s.count - 1), j = Swift.min(i + 1, s.count - 1), u = f - Double(i)
            return i == s.count - 1 ? s[i] : s[i] + (s[j] - s[i]) * u
        }
        /// px/s at `t`: the lift's while held, else the samples' (0 once ended).
        func velocity(_ id: Int, at t: Double) -> Double {
            guard t >= start + 0.008, let a = value(id, at: t - 0.008), let b = value(id, at: t) else { return lift[id] ?? 0 }
            return (b - a) / 0.008
        }
    }
    static let fps = 60.0

    /// Motion's startAnimation: each dragged axis from its value with the velocity (none without momentum). `atOnce`: it is
    /// done at once (no move: Motion's inertia finishes on its first frame, after onDragEnd): the caller settles it then,
    /// after the drag's end event (JS taking the values back there does not cancel that settle, as in Chrome). `held`: it
    /// waits at the lift (`run`, drawn as the drag left it) until `play`.
    @discardableResult
    private func release(_ s: Session, velocity v: (Double, Double), held: Bool = false) -> (atOnce: Bool, run: Run?) {
        _ = freeze([s.spec.x, s.spec.y]) // (a release still sampling one of these values: replaced, from where it is)
        var axes: [(Int, Inertia)] = []
        let r = Run()
        for (axis, id, vel) in [("x", s.spec.x, v.0), ("y", s.spec.y, v.1)] where s.drags(axis) {
            guard let from = live[id] else { continue }
            var mn = s.spec.min, mx = s.spec.max
            if s.constrained { (mn, mx) = axis == "x" ? s.bounds.x : s.bounds.y }
            if s.spec.snap.contains(axis) { mn = 0; mx = 0 }
            axes.append((id, Inertia(origin: from, velocity: s.spec.momentum ? vel : 0, power: s.spec.power, timeConstant: s.spec.timeConstant,
                                     stiffness: s.spec.stiffness, damping: s.spec.damping, restDelta: s.spec.restDelta, restSpeed: s.spec.restSpeed, min: mn, max: mx)))
            // the value's own velocity at the lift: the finger's, times the elasticity past a constraint
            let b = axis == "x" ? s.bounds.x : s.bounds.y, e = s.spec.elastic, i = axis == "x" ? 0 : 2
            r.lift[id] = vel * (!s.constrained ? 1 : b.1.map { from > $0 } == true ? e[i + 1] : b.0.map { from < $0 } == true ? e[i] : 1)
        }
        for (id, var g) in axes {
            var list: [Double] = []
            var i = 0
            while true { // at most 10 s
                let x = g.next(Double(i) * 1000 / Self.fps)
                list.append(x)
                if g.done || i >= 600 { break }
                i += 1
            }
            r.samples[id] = list
            r.count = max(r.count, list.count)
            runs[id] = r
        }
        if r.count <= 1 || !held {
            play(r, s)
            return (r.count <= 1, nil)
        }
        return (false, r)
    }

    /// The release plays from now (once; not when stopped or replaced meanwhile: a yield, a new touch).
    private func play(_ r: Run, _ s: Session) {
        guard !r.start.isFinite, r.samples.isEmpty || r.samples.keys.contains(where: { runs[$0] === r }) else { return }
        r.start = CACurrentMediaTime()
        drawRun(r, elements(r.samples.keys))
        let ids = Array(r.samples.keys), duration = Double(max(r.count - 1, 0)) / Self.fps
        if r.count <= 1 { return }
        if s.spec.live { follow(s, r) }
        DispatchQueue.main.asyncAfter(deadline: .now() + duration) { [weak self] in
            guard let self, ids.contains(where: { self.runs[$0] === r }) else { return } // (stopped, replaced)
            self.settle(ids, cancelled: false, element: s.element)
        }
    }

    /// Live: the release's values to JS each frame (something there follows them).
    private func follow(_ s: Session, _ r: Run) {
        let link = CADisplayLink(target: Ticker { [weak self, weak s] link in
            guard let self, let s, self.runs[s.spec.x] === r || self.runs[s.spec.y] === r else { link.invalidate(); return }
            let t = CACurrentMediaTime()
            if t - r.start > Double(r.count) / Self.fps { link.invalidate(); return }
            self.dispatch("motionDrag", s, payload: ["vx": r.value(s.spec.x, at: t) ?? s.spec.vx, "vy": r.value(s.spec.y, at: t) ?? s.spec.vy])
        }, selector: #selector(Ticker.tick(_:)))
        link.add(to: .main, forMode: .common)
    }
    private final class Ticker: NSObject {
        let body: (CADisplayLink) -> Void
        init(_ body: @escaping (CADisplayLink) -> Void) { self.body = body }
        @objc func tick(_ l: CADisplayLink) { body(l) }
    }

    /// Stops the releases of `ids` where they are now (each with the other values it samples; one held at the lift: there);
    /// returns their values (`velocities`: and keeps their velocities as `yieldVelocities`).
    private func freeze(_ ids: [Int], velocities: Bool = false) -> [Int: Double] {
        let t = CACurrentMediaTime()
        var out: [Int: Double] = [:], speed: [Int: Double] = [:]
        for id in ids {
            guard let r = runs[id] else { continue }
            for (rid, _) in r.samples where runs[rid] === r {
                if let v = r.value(rid, at: t) { out[rid] = v; live[rid] = v; speed[rid] = r.velocity(rid, at: t) }
                runs[rid] = nil
            }
        }
        if velocities { yieldVelocities = speed }
        if !out.isEmpty { drawLive(elements(out.keys)) }
        return out
    }

    /// The release ended (or a drag stopped without one): JS gets the values; native's drawing ends with the re-render.
    private func settle(_ ids: [Int], cancelled: Bool, element: NNElement? = nil, instant: Bool = false) {
        var final: [Int: Double] = [:]
        for id in ids { if let v = runs[id]?.samples[id]?.last ?? live[id] { final[id] = v } }
        for id in ids { live[id] = nil; runs[id] = nil }
        for (id, v) in final { settled[id] = v }
        let target = element ?? bound[ids.first ?? -1]?.first(where: { $0.element?.props["$drag"] != nil })?.element
        if let target, target.props["$events"]?.array?.contains(.string("onMotionDragSettle")) == true {
            let spec = Spec(target.props["$drag"])
            var payload: [String: Any] = ["vx": final[spec?.x ?? -1] ?? spec?.vx ?? 0, "vy": final[spec?.y ?? -1] ?? spec?.vy ?? 0]
            if instant { payload["instant"] = true } // (right after the drag's end: what onDragEnd left stays, the shim)
            NNEventLoop.afterEvent { [weak self, weak target] in
                guard let self, let target else { return }
                self.send("motionDragSettle", target, payload)
                self.endOverrides()
            }
        } else { endOverrides() }
    }

    /// Overrides whose element shows the settled values end (not one still driven: another drag, its release); the others
    /// with their element's next `$mv` (update).
    private func endOverrides() {
        unlift()
        for (_, w) in overridden { if let el = w.element, !Self.roots(el).contains(where: { live[$0] != nil }), shows(el) { clear(el) } }
        overridden = overridden.filter { $0.value.element != nil }
    }

    // MARK: - Lift and auto-scroll

    /// Dragged elements drawn over their siblings: a drag is a transform (Motion writes the element's `transform`), so
    /// the element is a stacking context painted with the positioned boxes, over later in-flow siblings (CSS 2.1 Appendix
    /// E; NNBoxView.dragLift), from the drag's start until its release settles.
    private var lifted: [Weak] = []
    private func lift(_ el: NNElement) {
        guard let v = el.boxView, !v.dragLift else { return }
        v.dragLift = true
        lifted.append(Weak(element: el))
    }
    private func unlift() {
        lifted.removeAll { w in
            guard let el = w.element, let spec = Spec(el.props["$drag"]) else { w.element?.boxView?.dragLift = false; return true }
            if session?.element === el || [spec.x, spec.y].contains(where: { live[$0] != nil || runs[$0] != nil }) { return false }
            el.boxView?.dragLift = false
            return true
        }
    }

    /// Motion's autoScrollIfNeeded (Reorder.Item, `as`), each display frame while the finger holds the drag: within 50 pt
    /// of an edge of the closest scroll view that scrolls along the drag's axis (the page's: its area between the bars),
    /// it scrolls towards that edge at up to 1.5 pt/ms (the speed squared up to the edge), once a move heads there, up to
    /// where the content ended when it started; the finger stays where it is, so the drag follows the content (a scroll
    /// of the page moves the finger's own point, an inner one adds to `shift`) and JS hears it as a move.
    private var autoLink: CADisplayLink?
    private var autoTick = 0.0
    private var autoEdge: (view: UIScrollView, axis: String, end: Bool, limit: CGFloat)?
    private func startAutoScroll() {
        guard autoLink == nil else { return }
        autoTick = CACurrentMediaTime()
        let link = CADisplayLink(target: Ticker { [weak self] _ in self?.autoScroll() }, selector: #selector(Ticker.tick(_:)))
        link.add(to: .main, forMode: .common)
        autoLink = link
    }
    private func stopAutoScroll() {
        autoLink?.invalidate()
        autoLink = nil
        autoEdge = nil
    }
    /// One frame of it at `now` (s; the DOM suite passes its own clock).
    func autoScroll(now: Double = CACurrentMediaTime()) {
        let dt = Swift.max(0, Swift.min(40, (now - autoTick) * 1000)) // (Motion's frame delta, capped)
        autoTick = now
        guard let s = session, s.started, let doc = source ?? document?.view, let view = s.element.boxView else { return stopAutoScroll() }
        let v = Self.velocity(Self.frames(s.history, now: now * 1000))
        let axis = s.spec.axis == "xy" ? (abs(v.0) > abs(v.1) ? "x" : "y") : s.spec.axis == "x" ? "x" : "y"
        guard let sv = Self.scroller(of: view, axis) else { return }
        let finger = doc.convert(s.last, to: sv)
        var shown = sv.bounds.inset(by: sv.adjustedContentInset)
        if let w = sv.window { shown = shown.intersection(sv.convert(w.bounds.inset(by: w.safeAreaInsets), from: w)) }
        let y = axis == "y", at = y ? finger.y : finger.x, lo = y ? shown.minY : shown.minX, hi = y ? shown.maxY : shown.maxX
        guard let a = Self.autoScrollAmount(Double(at), Double(lo), Double(hi), dt: dt) else { autoEdge = nil; return }
        let end = at - lo >= 50, amount = CGFloat(a)
        if autoEdge?.view !== sv || autoEdge?.end != end || autoEdge?.axis != axis {
            guard end ? (y ? v.1 : v.0) > 0 : (y ? v.1 : v.0) < 0 else { return } // started by a move towards the edge
            let inset = sv.adjustedContentInset
            autoEdge = (sv, axis, end, y ? sv.contentSize.height + inset.bottom - sv.bounds.height : sv.contentSize.width + inset.right - sv.bounds.width)
        }
        guard let edge = autoEdge else { return }
        let cur = y ? sv.contentOffset.y : sv.contentOffset.x, floor = y ? -sv.adjustedContentInset.top : -sv.adjustedContentInset.left
        let to = Swift.max(floor, Swift.min(edge.limit, cur + amount))
        guard abs(to - cur) > 0.01 else { return }
        sv.contentOffset = y ? CGPoint(x: sv.contentOffset.x, y: to) : CGPoint(x: to, y: sv.contentOffset.y)
        let d = (y ? sv.contentOffset.y : sv.contentOffset.x) - cur // (what UIKit applied: offsets are whole pixels)
        guard d != 0 else { return }
        var p = s.last
        if doc.isDescendant(of: sv) { if y { p.y += d } else { p.x += d } } // the page: the finger's point moved with it
        else if y { s.shift.y += Double(d) } else { s.shift.x += Double(d) }
        moved(s, to: p, ms: now * 1000)
    }

    /// Motion's autoScrollIfNeeded speed (points this frame, `dt` ms) for a finger at `at` between a scroll view's shown
    /// edges `lo` and `hi`: within 50 pt of one, towards it at up to 1.5 pt/ms, squared up to the edge (nil: in neither
    /// zone). Android: NNDrag.autoScrollAmount.
    static func autoScrollAmount(_ at: Double, _ lo: Double, _ hi: Double, dt: Double) -> Double? {
        func speed(_ d: Double) -> Double { let i = Swift.min(1, 1 - d / 50); return 1.5 * i * i * dt }
        return at - lo < 50 ? -speed(at - lo) : hi - at < 50 ? speed(hi - at) : nil
    }

    /// The closest scroll view around `view` that scrolls along `axis` (Motion's findScrollableAncestor: overflow that
    /// scrolls with more content than room), else the page's.
    private static func scroller(of view: UIView, _ axis: String) -> UIScrollView? {
        var v = view.superview, page: UIScrollView?
        while let cur = v {
            if let sv = cur as? UIScrollView, sv.isScrollEnabled {
                if sv is NNPageScrollView { page = sv; break }
                let inset = sv.adjustedContentInset
                if axis == "y" ? sv.contentSize.height + inset.top + inset.bottom > sv.bounds.height + 0.5
                    : sv.contentSize.width + inset.left + inset.right > sv.bounds.width + 0.5 { return sv }
            }
            v = cur.superview
        }
        return page
    }

    // MARK: - Drawing

    /// A `$mv` value from its root through its steps in turn: useTransform's number maps (`[input, output]`, Motion's
    /// interpolate, clamped; a third member `{c: 0}` unclamped, `{e: […]}` each segment's easing sampled evenly), and
    /// useSpring's `{s: [id, stiffness, damping, mass, restDelta, restSpeed]}` through `spring` (its value now for an
    /// input; none: the input, as a spring at rest: DOM/NNMotionScroll).
    static func mapped(_ root: Double, _ chain: NNValue?, spring: ((Int, Double, [Double]) -> Double)? = nil) -> Double {
        var v = root
        for m in chain?.array ?? [] {
            if let s = m.object?["s"]?.array?.compactMap(\.number), s.count == 6 { v = spring?(Int(s[0]), v, Array(s[1...])) ?? v; continue }
            guard let p = m.array, p.count >= 2, let a = p[0].array?.compactMap(\.number), let b = p[1].array?.compactMap(\.number), a.count >= 2, a.count == b.count else { continue }
            let o = p.count > 2 ? p[2].object : nil
            let eases = o?["e"]?.array?.map { $0.array?.compactMap(\.number) }
            v = interpolate(a, b, v, clamp: o?["c"]?.number != 0, ease: eases)
        }
        return v
    }

    /// Motion's interpolate (motion-dom) at `v` (descending stops reversed): the segment `v` is in (the first / last beyond
    /// them), its progress through the segment's easing (sampled at evenly spaced points; clamped to 0…1, as Motion's
    /// cubic Béziers saturate), clamped to the stops unless `clamp` is false.
    static func interpolate(_ a: [Double], _ b: [Double], _ x: Double, clamp: Bool = true, ease: [[Double]?]? = nil) -> Double {
        if a.count == 2 && b[0] == b[1] { return b[1] }
        if a[0] > a[a.count - 1] { return interpolate(a.reversed(), b.reversed(), x, clamp: clamp, ease: ease) } // (Motion's)
        let v = clamp ? Swift.min(Swift.max(x, a[0]), a[a.count - 1]) : x
        if a[0] == a[1] && v < a[0] { return b[0] }
        var i = 0
        while i < a.count - 2 && v >= a[i + 1] { i += 1 }
        var t = a[i + 1] == a[i] ? 1 : (v - a[i]) / (a[i + 1] - a[i])
        if let e = ease, i < e.count, let pts = e[i], pts.count > 1 {
            let q = Swift.min(Swift.max(t, 0), 1) * Double(pts.count - 1), j = Swift.min(pts.count - 2, Int(q))
            t = pts[j] + (pts[j + 1] - pts[j]) * (q - Double(j))
        }
        return b[i] + (b[i + 1] - b[i]) * t
    }

    /// What native draws over the element's CSS for root values `value(id)` (its `$mv` entries `only` keeps): the
    /// additive transform, outside the CSS transform (anchor-relative: the rotation's difference, then the scale ratio,
    /// about the transform-origin where the element's CSS transform puts it, a static translation or rotation included,
    /// then the x / y difference, all inside the CSS `rotate` / `scale` properties; Android: NNDrag.over) and the opacity
    /// difference; nil: nothing bound. An x / y in % is of the element's border box (CSS translate's), in vw / vh of
    /// `viewport` (a scroll's: the shim sends these units only then); a rotation in degrees.
    static func delta(_ el: NNElement, _ value: (Int) -> Double?, only: (([NNValue]) -> Bool)? = nil, viewport: CGSize? = nil,
                      spring: ((Int, Double, [Double]) -> Double)? = nil) -> (CATransform3D, Double)? {
        guard let mv = el.props["$mv"]?.object else { return nil }
        var shown: [String: Double] = [:], now: [String: Double] = [:]
        var any = false
        let size = el.boxView?.bounds.size ?? .zero
        for (k, v) in mv {
            guard let a = v.array, a.count > 1, let s = a[0].number, let id = a[1].number else { continue }
            shown[k] = s
            guard only?(a) != false, let r = value(Int(id)) else { now[k] = s; continue }
            now[k] = mapped(r, a.count > 2 ? a[2] : nil, spring: spring); any = true
            let basis: Double = switch a.count > 2 ? a[2].array?.last?.array?.dropFirst(2).first?.object?["u"]?.string : nil {
            case "%": (k == "x" ? size.width : size.height) / 100
            case "vw": (viewport?.width ?? 0) / 100
            case "vh": (viewport?.height ?? 0) / 100
            default: 1
            }
            now[k]! *= basis
        }
        guard any else { return nil }
        func ratio(_ k: String) -> Double { let s = shown[k] ?? 1; return s == 0 ? 1 : (now[k] ?? 1) / s }
        let sx = ratio("scale") * ratio("scaleX"), sy = ratio("scale") * ratio("scaleY")
        let turn = ((now["rotate"] ?? 0) - (shown["rotate"] ?? 0)) * .pi / 180
        // Motion's keys are the `transform` property's: inside the CSS `rotate` / `scale` properties (Tailwind's
        // `rotate-45`, `scale-150`), whose matrix is `around`
        var around: CATransform3D?
        if let s = el.style, s[.rotate].number != nil || s[.scale].list != nil {
            let m = NNTransform.matrix(s, size: size, list: [])
            if abs(m.m11 * m.m22 - m.m12 * m.m21) > 1e-9 { around = m }
        }
        // the scale and rotation are about `transform-origin` where the CSS transform (shown x / y, a plain translation, a
        // rotation) puts it (the layer's anchor is its center: NNTransform folds the origin in)
        var o = CGPoint.zero
        if sx != 1 || sy != 1 || turn != 0, let layer = el.boxView?.layer {
            if let l = el.style?[.transformOrigin].list, l.count >= 2 {
                o = CGPoint(x: NNTransform.length(l[0], size.width) - size.width / 2, y: NNTransform.length(l[1], size.height) - size.height / 2)
            }
            o = apply(around.map { CATransform3DConcat(layer.transform, CATransform3DInvert($0)) } ?? layer.transform, o)
        }
        let dx = CGFloat((now["x"] ?? 0) - (shown["x"] ?? 0)), dy = CGFloat((now["y"] ?? 0) - (shown["y"] ?? 0))
        var t = CATransform3DMakeTranslation(-o.x, -o.y, 0)
        if turn != 0 { t = CATransform3DConcat(t, CATransform3DMakeRotation(CGFloat(turn), 0, 0, 1)) }
        t = CATransform3DConcat(t, CATransform3DMakeScale(CGFloat(sx), CGFloat(sy), 1))
        t = CATransform3DConcat(t, CATransform3DMakeTranslation(o.x + dx, o.y + dy, 0))
        if let around { t = CATransform3DConcat(CATransform3DConcat(CATransform3DInvert(around), t), around) }
        return (t, (now["opacity"] ?? 0) - (shown["opacity"] ?? 0))
    }

    /// Where the transform `m` puts the point `p` (of the z = 0 plane).
    static func apply(_ m: CATransform3D, _ p: CGPoint) -> CGPoint {
        let w = m.m14 * p.x + m.m24 * p.y + m.m44
        let x = m.m11 * p.x + m.m21 * p.y + m.m41, y = m.m12 * p.x + m.m22 * p.y + m.m42
        return w == 0 || w == 1 ? CGPoint(x: x, y: y) : CGPoint(x: x / w, y: y / w)
    }

    private func elements(_ ids: some Sequence<Int>) -> [NNElement] {
        var out: [NNElement] = [], seen = Set<ObjectIdentifier>()
        for id in ids { for w in bound[id] ?? [] { if let el = w.element, seen.insert(ObjectIdentifier(el)).inserted { out.append(el) } } }
        return out
    }

    /// The live values as constant overrides (the finger's drag, a stopped release); an element a release draws keeps it.
    private func drawLive(_ list: [NNElement]? = nil) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for el in list ?? elements(live.keys.filter { runs[$0] == nil }) where run(of: el)?.start.isFinite != true {
            guard let layer = el.boxView?.layer, let (t, o) = Self.delta(el, { self.live[$0] }) else { continue }
            layer.add(Self.hold("transform", NSValue(caTransform3D: t)), forKey: "nnDrag")
            if o != 0 || layer.animation(forKey: "nnDragOpacity") != nil { layer.add(Self.hold("opacity", o), forKey: "nnDragOpacity") }
            overridden[ObjectIdentifier(el)] = Weak(element: el)
        }
        CATransaction.commit()
    }

    static func hold(_ path: String, _ value: Any) -> CABasicAnimation {
        let a = CABasicAnimation(keyPath: path)
        a.fromValue = value; a.toValue = value
        a.isAdditive = true
        a.duration = .greatestFiniteMagnitude
        a.isRemovedOnCompletion = false
        return a
    }

    /// A release's samples as keyframes on every element bound to its values (held at the end).
    private func drawRun(_ r: Run, _ list: [NNElement]) {
        for el in list {
            guard let layer = el.boxView?.layer else { continue }
            var transforms: [NSValue] = [], opacity: [Double] = []
            for i in 0..<max(r.count, 1) {
                guard let (t, o) = Self.delta(el, { id in r.samples[id].map { $0[min(i, $0.count - 1)] } ?? self.live[id] }) else { break }
                transforms.append(NSValue(caTransform3D: t)); opacity.append(o)
            }
            guard !transforms.isEmpty else { continue }
            func keyframes(_ path: String, _ values: [Any]) -> CAKeyframeAnimation {
                let a = CAKeyframeAnimation(keyPath: path)
                a.values = values
                a.calculationMode = .linear
                a.isAdditive = true
                a.duration = max(Double(values.count - 1) / Self.fps, 0.001)
                a.beginTime = layer.convertTime(r.start, from: nil)
                a.fillMode = .both
                a.isRemovedOnCompletion = false
                a.preferredFrameRateRange = NNLayoutProjection.frameRate // ProMotion: the top rate (a lifted finger no longer asks)
                return a
            }
            layer.add(keyframes("transform", transforms), forKey: "nnDrag")
            if opacity.contains(where: { $0 != 0 }) { layer.add(keyframes("opacity", opacity), forKey: "nnDragOpacity") } else { layer.removeAnimation(forKey: "nnDragOpacity") }
            overridden[ObjectIdentifier(el)] = Weak(element: el)
        }
    }

    /// A shared element now drawn in its lead's box (DOM/NNLayoutProjection: a layoutId follower) shows none of its own
    /// drag: Motion projects it onto the lead's box, its dragged transform included (Chrome: the closing photo crossfades
    /// in the card's box; drawn over it, it trailed the card by the drag's offset).
    func undraw(_ el: NNElement) { if overridden[ObjectIdentifier(el)] != nil { clear(el) } }

    private func clear(_ el: NNElement) {
        overridden[ObjectIdentifier(el)] = nil
        el.boxView?.layer.removeAnimation(forKey: "nnDrag")
        el.boxView?.layer.removeAnimation(forKey: "nnDragOpacity")
    }

    /// The element's drawn transform over its CSS now (Motion measures a shared element's snapshot with its transform:
    /// a photo dragged down closes into its card from where it is drawn), nil when native draws nothing over it.
    func transform(of el: NNElement) -> CATransform3D? {
        guard overridden[ObjectIdentifier(el)] != nil else { return nil }
        let t = CACurrentMediaTime()
        return Self.delta(el, { id in self.runs[id]?.value(id, at: t) ?? self.live[id] ?? self.settled[id] })?.0
    }

    // MARK: - Events

    private func values(_ s: Session) -> [String: Any] {
        ["vx": live[s.spec.x] ?? s.origin.x, "vy": live[s.spec.y] ?? s.origin.y]
    }

    /// Motion's PanInfo (page points: the document view's, with what scrolled under the finger) at `now` (ms), with the
    /// values now.
    private func info(_ s: Session, _ raw: CGPoint, now: Double) -> [String: Any] {
        let p = CGPoint(x: raw.x + s.shift.x, y: raw.y + s.shift.y)
        let last = s.history.count > 1 ? s.history[s.history.count - 2] : s.history[0]
        let v = Self.velocity(Self.frames(s.history, now: now))
        var out = values(s)
        out["point"] = ["x": Double(p.x), "y": Double(p.y)]
        out["delta"] = ["x": Double(p.x) - last.x, "y": Double(p.y) - last.y]
        out["offset"] = ["x": Double(p.x - s.start.x), "y": Double(p.y - s.start.y)]
        out["velocity"] = ["x": v.0, "y": v.1]
        return out
    }

    /// `then`: after JS ran it (or at once when nothing listens).
    private func dispatch(_ name: String, _ s: Session, payload: [String: Any], then: (() -> Void)? = nil) {
        let el = s.element
        guard el.props["$events"]?.array?.contains(.string("on" + name.prefix(1).uppercased() + name.dropFirst())) == true else { then?(); return }
        // a move while the last one still waits for JS replaces it (Motion's onDrag runs once a frame, with the latest
        // point): a busy JS turn (a re-order's render) never leaves a backlog of old moves behind the finger
        if name == "motionDrag", queuedMove == nil || queuedMove?.element === el {
            if queuedMove != nil { queuedMove = (el, payload); return }
            queuedMove = (el, payload)
            NNEventLoop.afterEvent { [weak self] in
                guard let self, let q = self.queuedMove else { return }
                self.queuedMove = nil
                self.send(name, q.element, q.payload)
            }
            return
        }
        NNEventLoop.afterEvent { [weak self, weak el] in
            if let self, let el { self.send(name, el, payload) }
            then?()
        }
    }
    /// The `motionDrag` waiting for JS (`dispatch`).
    private var queuedMove: (element: NNElement, payload: [String: Any])?

    private func send(_ name: String, _ el: NNElement, _ payload: [String: Any]) {
        guard let document, let delegate = document.delegate else { return }
        _ = delegate.document(document, dispatch: name, to: el, payload: payload)
    }
}

/// Hands a document view's touches to its document's drag (NNDrag). A gesture recognizer, not the responder chain: UIKit
/// keeps delivering a touch to the recognizers it found at the touch down, while the views under the finger may be
/// re-hosted by the commit a drag's start causes (the photo of a fixed full-screen view lost every later move and its
/// lift through the chain). Only observes: never recognizes, never cancels or delays the views' touches.
final class NNDragRecognizer: UIGestureRecognizer {
    init() {
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
    }

    private var document: NNDocument? { (view as? NNDocumentView)?.document }
    private weak var tracked: UITouch?

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard tracked == nil || tracked?.phase == .ended || tracked?.phase == .cancelled, let t = touches.first,
              let view, let document, let drag = document.dragging else { return }
        tracked = t
        let p = t.location(in: view)
        drag.touchBegan(document.element(at: p, in: view), at: p, time: t.timestamp, touch: t, in: view)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let t = touches.first(where: { $0 === tracked }), let view else { return }
        document?.dragging?.touchMoved(to: t.location(in: view), time: t.timestamp, touch: t, in: view)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        if let t = touches.first(where: { $0 === tracked }), let view {
            document?.dragging?.touchEnded(at: t.location(in: view), time: t.timestamp, lifted: true, touch: t, in: view)
            tracked = nil
        }
        if event.allTouches?.allSatisfy({ $0.phase == .ended || $0.phase == .cancelled }) != false { state = .failed }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        if let t = touches.first(where: { $0 === tracked }) {
            document?.dragging?.touchEnded(at: nil, time: t.timestamp, lifted: false, touch: t, in: view)
            tracked = nil
        }
        state = .failed
    }

    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
}

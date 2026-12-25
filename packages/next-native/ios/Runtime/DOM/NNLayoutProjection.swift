// Motion's layout animations (`layout`, `layoutId`, LayoutGroup, layoutRoot/Scroll/Anchor): the twin of
// android/…/dom/NNLayoutProjection.kt. The motion shim gives each such element one `$layout` prop (its options and a
// tick that changes on every render Motion measures it for); native has every box before and after a commit, so no
// JS runs per frame and nothing is read back from JS.
//
// Motion 12.42's projection (motion-dom create-projection-node): a re-rendered element's box is snapshotted before
// the commit lays out (its visual box: mid-animation, where it is now), and after the layout it animates from there to
// its new box: progress 0 → 1 (Motion's 0 → 1000, from rest, `velocity: 0`) mixes the two boxes linearly. A box whose
// closest projecting ancestor animates too moves relative to that ancestor's animated box (calcRelativeBox), so
// children are never left behind; a layout child that does not animate itself rides on its parent's box at its own
// size (scale correction). Each element is drawn into its box by a transform: the map from its laid-out box to its
// animated box, less the maps its ancestors' layers already apply. `layoutId`: elements sharing an id form a stack;
// the newest is the lead and animates out of the previous lead's box (crossfading when both are present: the lead in
// over the first half, circOut; the follower out from 50 to 95 %); the followers are drawn in the lead's box, hidden
// once it settles. A leaving lead (AnimatePresence) hands over to the previous present member, which animates back
// from it; the leaver gets `layoutExitComplete` when that ends.
//
// Played here: each frame's transform (and opacity, corner radius) is sampled at 60 Hz from the commit on and handed
// to Core Animation as additive keyframe animations (keys `nnLayout…`, outside `animationsEnd`'s `nn-` ones), so the
// boxes' CSS transforms and opacities underneath keep working. A later commit re-samples every running animation from
// that moment (the boxes' functions of time do not change), so an interruption starts from where the boxes are.
// Motion's first frame of a new layout animation shows its start (progress 0); the commit starting one reaches the
// screen after its views' first layout and drawing (Halo's photo view: ~36 ms after the flush sampled it, two frames of
// a spring's fastest part skipped), so those keyframes start at Core Animation's commit (beginTime 0) and their boxes'
// clocks move by that lag once the commit shows it (`settleClock`). Only the started boxes and the boxes drawn with them
// (`lateBoxes`) take the late start: a box already moving on its own carries on from its absolute start, as in Motion.
//

import QuartzCore
import UIKit

final class NNLayoutProjection {
    // MARK: - Geometry (page CSS px, Motion's Box: min/max per axis)

    struct Box: Equatable {
        var x0, y0, x1, y1: Double
        var w: Double { x1 - x0 }
        var h: Double { y1 - y0 }
        init(_ x0: Double, _ y0: Double, _ x1: Double, _ y1: Double) { self.x0 = x0; self.y0 = y0; self.x1 = x1; self.y1 = y1 }
        init(_ r: CGRect) { self.init(Double(r.minX), Double(r.minY), Double(r.maxX), Double(r.maxY)) }

        static func mix(_ a: Box, _ b: Box, _ p: Double) -> Box {
            Box(a.x0 + (b.x0 - a.x0) * p, a.y0 + (b.y0 - a.y0) * p, a.x1 + (b.x1 - a.x1) * p, a.y1 + (b.y1 - a.y1) * p)
        }
        /// calcRelativePosition: the box relative to `parent`'s anchor point (its min unless `anchor`), same lengths.
        func relative(to parent: Box, anchor: (Double, Double)?) -> Box {
            let ax = parent.x0 + (anchor.map { $0.0 * parent.w } ?? 0), ay = parent.y0 + (anchor.map { $0.1 * parent.h } ?? 0)
            return Box(x0 - ax, y0 - ay, x0 - ax + w, y0 - ay + h)
        }
        /// calcRelativeBox: a relative box placed in `parent`.
        func placed(in parent: Box, anchor: (Double, Double)?) -> Box {
            let ax = parent.x0 + (anchor.map { $0.0 * parent.w } ?? 0), ay = parent.y0 + (anchor.map { $0.1 * parent.h } ?? 0)
            return Box(ax + x0, ay + y0, ax + x0 + w, ay + y0 + h)
        }
        /// boxEqualsRounded
        func roundedEquals(_ b: Box) -> Bool {
            Self.round(x0) == Self.round(b.x0) && Self.round(x1) == Self.round(b.x1) && Self.round(y0) == Self.round(b.y0) && Self.round(y1) == Self.round(b.y1)
        }
        private static func round(_ v: Double) -> Double { (v + 0.5).rounded(.down) } // JS Math.round
        /// isDeltaZero(calcBoxDelta(self → b)): centers within 0.01 px, lengths' ratio within 1e-4.
        func deltaIsZero(to b: Box) -> Bool {
            func axis(_ s0: Double, _ s1: Double, _ t0: Double, _ t1: Double) -> Bool {
                let scale = (t1 - t0) / (s1 - s0), translate = (t0 + t1) / 2 - (s0 + s1) / 2
                return (scale.isNaN || abs(scale - 1) <= 0.0001) && (translate.isNaN || abs(translate) <= 0.01)
            }
            return axis(x0, x1, b.x0, b.x1) && axis(y0, y1, b.y0, b.y1)
        }
        var aspect: Double { h == 0 ? 1 : w / h } // Motion's aspectRatio
    }

    // MARK: - Timing (a layout's progress 0 → 1)

    struct Timing {
        enum Kind { case instant, eased, spring }
        var kind = Kind.eased
        var delay = 0.0, duration = 0.45
        var bezier: (Double, Double, Double, Double)? = (0.4, 0, 0.1, 1)
        var samples: [Double]?
        var stiffness = 100.0, damping = 10.0, mass = 1.0, restDelta = 0.0005, restSpeed = 0.002
        /// A duration/bounce spring: done at its duration.
        var fixed: Double?
        /// Seconds from the start to the end (delay included).
        private(set) var end = 0.45

        init() {}
        init(_ o: NNObject?) {
            guard let o else { return }
            delay = o["dl"]?.number ?? 0
            switch o["k"]?.string {
            case "i": kind = .instant
            case "s":
                kind = .spring
                stiffness = o["st"]?.number ?? 100; damping = o["da"]?.number ?? 10; mass = o["ma"]?.number ?? 1
                restDelta = o["rd"]?.number ?? 0.0005; restSpeed = o["rs"]?.number ?? 0.002; fixed = o["fx"]?.number
            default:
                duration = o["du"]?.number ?? 0.3
                if let e = o["e"]?.array?.compactMap(\.number), e.count == 4 { bezier = (e[0], e[1], e[2], e[3]) } else { bezier = nil }
                samples = o["s"]?.array?.compactMap(\.number)
            }
            end = computeEnd()
        }

        private func computeEnd() -> Double {
            switch kind {
            case .instant: return delay
            case .eased: return delay + duration
            case .spring:
                if let fixed { return delay + fixed }
                var t = 0.0 // Motion checks rest on each frame
                while t < 10 { t += 1.0 / 60; if spring(t).done { break } }
                return delay + t
            }
        }

        /// Progress at `t` seconds after the start.
        func progress(_ t: Double) -> Double {
            let local = t - delay
            if local < 0 { return kind == .instant ? 0 : 0 }
            switch kind {
            case .instant: return 1
            case .eased:
                guard duration > 0 else { return 1 }
                let x = min(max(local / duration, 0), 1)
                if let b = bezier { return Self.cubicBezier(x, b) }
                if let s = samples, s.count > 1 {
                    let f = x * Double(s.count - 1), i = min(Int(f), s.count - 2)
                    return s[i] + (s[i + 1] - s[i]) * (f - Double(i))
                }
                return x
            case .spring:
                if let fixed, local >= fixed { return 1 }
                let r = spring(local)
                return r.done ? 1 : r.value
            }
        }

        /// Motion's spring generator from 0 to 1 at rest (closed forms; done by its rest thresholds).
        func spring(_ t: Double) -> (value: Double, done: Bool) {
            let w0 = (stiffness / mass).squareRoot(), z = damping / (2 * (stiffness * mass).squareRoot())
            let x: Double, v: Double
            if z < 1 {
                let wd = w0 * (1 - z * z).squareRoot(), a = z * w0 / wd, e = exp(-z * w0 * t)
                x = 1 - e * (a * sin(wd * t) + cos(wd * t))
                v = e * ((z * w0 * a + wd) * sin(wd * t))
            } else if z == 1 {
                let e = exp(-w0 * t)
                x = 1 - e * (1 + w0 * t)
                v = e * w0 * w0 * t
            } else {
                let wo = w0 * (z * z - 1).squareRoot(), e = exp(-z * w0 * t), ft = min(wo * t, 300)
                x = 1 - e * (z * w0 * sinh(ft) + wo * cosh(ft)) / wo
                v = e * (z * w0 * (z * w0 / wo) - wo) * sinh(ft)
            }
            if fixed != nil { return (x, false) }
            return (x, abs(v) <= restSpeed && abs(1 - x) <= restDelta)
        }

        /// Motion's cubicBezier (binary subdivision on x).
        static func cubicBezier(_ x: Double, _ b: (Double, Double, Double, Double)) -> Double {
            if b.0 == b.1 && b.2 == b.3 { return x }
            func at(_ t: Double, _ a1: Double, _ a2: Double) -> Double { (((1 - 3 * a2 + 3 * a1) * t + (3 * a2 - 6 * a1)) * t + 3 * a1) * t }
            var lo = 0.0, hi = 1.0, t = 0.0
            for _ in 0..<12 {
                t = lo + (hi - lo) / 2
                let cx = at(t, b.0, b.2) - x
                if abs(cx) <= 0.0000001 { break }
                if cx > 0 { hi = t } else { lo = t }
            }
            return at(t, b.1, b.3)
        }
    }

    /// Motion's arc() for a layout: the translation bends along a quadratic curve (≥ 20 px moves).
    struct Arc { var strength = 0.5, peak = 0.5, direction: String?, rotate = 0.0 }

    // MARK: - Nodes

    final class Node {
        weak var element: NNElement?
        /// "both", "position", "size", "preserve-aspect"; nil: a projection node only (layoutScroll / layoutRoot).
        var mode: String?
        var layoutId: String?, group: String?, dependency: String?
        var root = false, scroll = false, crossfade = true, transformed = false
        var anchor: (Double, Double)?, anchorOff = false
        var timing = Timing(), arc: Arc?
        var radius: Double?
        var tick = 0.0, present = true
        /// The bulge side an auto-direction arc took last (Motion keeps it per arc() object).
        var bulge: Double?

        // a commit
        var snapshot: Box?, snapshotOpacity = 1.0, snapshotRadius: Double?
        /// Where a drag drew it then (DOM/NNDrag): the box an element taking its layoutId resumes from (Motion's shared
        /// snapshot is the box with its transform; its own next layout keeps the laid-out one).
        var dragged: Box?
        weak var resumeFrom: Node?
        var resumed = false
        var layout: Box?, targetLayout: Box?
        var depth = 0
        // the running animation
        var motion: Motion?
        var generation = 0
        var hidden = false

        init(_ el: NNElement) { element = el }
    }

    /// A box's movement: from `origin` to `layout` (page boxes, or relative to `parent`'s animated box).
    struct Motion {
        var start: Double, timing: Timing
        var origin: Box, layout: Box
        var parent: Node?
        var anchor: (Double, Double)?
        /// The arc's control point (from the origin's translation to 0) and rotation.
        var control: (Double, Double)?, from: (Double, Double) = (0, 0), rotate = 0.0, tangent0 = 0.0, tangentDelta = 0.0
        var crossfade = false, shared = false, fromOpacity = 1.0
        /// The stack's only member (the one it resumes from has left): its opacity mixes from the leaver's.
        var onlyMember = false
        var attached = false
        var fromRadius: Double?
    }

    final class Stack {
        var members: [Node] = []
        var lead: Node?, prevLead: Node?
    }

    private(set) var nodes: [ObjectIdentifier: Node] = [:]
    private var stacks: [String: Stack] = [:]
    private weak var document: NNDocument?
    private var pending = false
    /// Motion's updateBlockedByResize: until then (or the first commit after a resize) nothing is measured to animate.
    private var blockedUntil = 0.0, unblock = false
    /// The last commit's late keyframes wait for Core Animation's commit time: a layer that got them, the time sampled
    /// from and the boxes drawn late (`settleClock` moves their clocks by the lag once the commit stamped it).
    private var unsettled: (layer: CALayer, base: Double, boxes: Set<ObjectIdentifier>)?

    init(_ document: NNDocument) { self.document = document }

    var isEmpty: Bool { nodes.isEmpty && stacks.isEmpty }
    func node(_ el: NNElement) -> Node? { nodes[ObjectIdentifier(el)] }

    // MARK: - Props (the shim's `$layout`)

    /// The element's `$layout` changed (or came with it): registered, measured before this commit when its tick or
    /// presence changed, promoted or relegated in its stack.
    func update(_ el: NNElement, _ value: NNValue?) {
        let key = ObjectIdentifier(el)
        guard let o = value?.object else {
            if let n = nodes[key] { removeFromStack(n); nodes[key] = nil }
            return
        }
        let isNew = nodes[key] == nil
        let n = nodes[key] ?? Node(el)
        nodes[key] = n
        let tick = o["k"]?.number ?? 0, present = o["p"]?.number != 0 && o["p"] != .bool(false)
        let oldId = n.layoutId
        n.mode = o["m"]?.string
        n.layoutId = o["id"]?.string
        n.group = o["g"]?.string
        n.dependency = o["d"]?.string
        n.root = o["root"] != nil
        n.scroll = o["scroll"] != nil
        n.crossfade = o["xf"]?.number != 0
        n.transformed = o["tf"] != nil
        n.radius = o["r"]?.number
        if case .bool(false)? = o["a"] { n.anchor = nil; n.anchorOff = true } else if let a = o["a"]?.array?.compactMap(\.number), a.count == 2 {
            n.anchor = (a[0], a[1]); n.anchorOff = false
        } else { n.anchor = nil; n.anchorOff = false }
        let t = o["t"]?.object
        n.timing = Timing(t)
        n.arc = t?["arc"]?.object.map { a in Arc(strength: a["s"]?.number ?? 0.5, peak: a["pk"]?.number ?? 0.5, direction: a["dir"]?.string, rotate: a["rot"]?.number ?? 0) }
        if isNew {
            n.tick = tick
            n.present = present
            if let id = n.layoutId { add(n, to: id) }
            return
        }
        if oldId != n.layoutId {
            if let oldId { stacks[oldId].map { remove(n, from: $0, id: oldId) } }
            if let id = n.layoutId { add(n, to: id) }
        }
        let blocked = CACurrentMediaTime() < blockedUntil
        settleClock()
        if tick != n.tick || present != n.present {
            if blocked { unblock = true; markPending() } else { willUpdate(n) }
        }
        n.tick = tick
        if present != n.present {
            n.present = present
            if present { if let s = stack(n) { promote(n, in: s) } } else {
                // blocked by a resize: Motion's willUpdate completes the exit at once
                let handed = stack(n).map { relegate(n, in: $0) } ?? false
                if !handed || blocked { exitComplete([n]) }
            }
        }
    }

    /// A Reorder group rendered (the shim's `$layoutTick` on its element): its items, the outermost `$layout` elements in it,
    /// are measured as if each re-rendered (Motion re-renders every Reorder.Item with its group; the shim ticks them with
    /// one prop: a re-render of each cost 20 ms a re-order for 100 rows, JavaScriptCore without a JIT). One with a
    /// layoutDependency is not (Motion's item re-renders without a measure). Android: NNLayoutProjection.groupTicked.
    func groupTicked(_ group: NNElement) {
        let blocked = CACurrentMediaTime() < blockedUntil
        settleClock()
        for n in nodes.values where n.dependency == nil && n.present {
            guard let el = n.element, outermost(el, in: group) else { continue }
            if blocked { unblock = true; markPending() } else { willUpdate(n) }
        }
    }

    private func outermost(_ el: NNElement, in group: NNElement) -> Bool {
        var e = el.parent
        while let p = e {
            if p === group { return true }
            if nodes[ObjectIdentifier(p)] != nil { return false }
            e = p.parent
        }
        return false
    }

    /// Elements leaving the document (`child`'s subtree): a shared one is measured where it was, for whoever takes
    /// its id next in this commit.
    func removed(_ child: NNElement) {
        settleClock()
        for (key, n) in nodes {
            guard let el = n.element, Self.isInside(el, child) else { continue }
            if n.layoutId != nil { willUpdate(n) }
            nodes[key] = nil
            removeFromStack(n)
            n.element = nil // gone: a stack keeps it (its snapshot) only until this commit's layout
        }
    }

    private static func isInside(_ el: NNElement, _ ancestor: NNElement) -> Bool {
        var e: NNElement? = el
        while let c = e { if c === ancestor { return true }; e = c.parent }
        return false
    }

    // MARK: - Stacks (Motion's NodeStack)

    private func stack(_ n: Node) -> Stack? { n.layoutId.flatMap { stacks[$0] } }

    private func add(_ n: Node, to id: String) {
        let s = stacks[id] ?? Stack()
        stacks[id] = s
        if !s.members.contains(where: { $0 === n }) { s.members.append(n) }
        // members gone without a snapshot are dropped
        s.members.removeAll { $0 !== n && $0 !== s.lead && $0 !== s.prevLead && $0.element == nil && $0.snapshot == nil }
        promote(n, in: s)
    }

    private func removeFromStack(_ n: Node) {
        guard let id = n.layoutId, let s = stacks[id] else { return }
        remove(n, from: s, id: id)
    }

    private func remove(_ n: Node, from s: Stack, id: String) {
        s.members.removeAll { $0 === n }
        if s.prevLead === n { s.prevLead = nil }
        if s.lead === n, let prev = s.members.last { promote(prev, in: s) }
        if s.members.isEmpty && (s.lead === n || s.lead == nil) && n.snapshot == nil { stacks[id] = nil }
    }

    private func promote(_ n: Node, in s: Stack) {
        let prev = s.lead
        guard n !== prev else { return }
        s.prevLead = prev
        s.lead = n
        n.hidden = false
        guard let prev else { return }
        if prev.snapshot == nil { snapshot(prev) }
        if prev.dependency == nil || prev.dependency != n.dependency {
            n.resumeFrom = prev
            n.resumed = true
            if let snap = prev.dragged ?? prev.snapshot {
                n.snapshot = snap
                n.snapshotOpacity = prev.snapshotOpacity
                n.snapshotRadius = prev.radius
            }
            markPending()
        }
        if !n.crossfade { prev.hidden = true }
    }

    /// Hands a leaving lead's place to the previous present member; false when there is none.
    private func relegate(_ n: Node, in s: Stack) -> Bool {
        guard let i = s.members.firstIndex(where: { $0 === n }) else { return false }
        for m in s.members[..<i].reversed() where m.present && m.element?.parent != nil {
            promote(m, in: s)
            return true
        }
        return false
    }

    // MARK: - Snapshots (before the commit's layout)

    private func markPending() {
        guard !pending else { return }
        pending = true
        document?.setNeedsFlush()
    }

    /// Motion's willUpdate: the box is measured now (before the layout), its group's too.
    private func willUpdate(_ n: Node) {
        if n.snapshot == nil { snapshot(n) }
        markPending()
        guard let g = n.group else { return }
        for m in nodes.values where m.group == g && m.snapshot == nil && m !== n { snapshot(m) }
    }

    private func snapshot(_ n: Node) {
        guard let el = n.element, CACurrentMediaTime() >= blockedUntil, let box = visualBox(n, CACurrentMediaTime()) else { return }
        // a shared element native drags (DOM/NNDrag): where it is drawn, for the element resuming from it
        n.dragged = nil
        if n.layoutId != nil, let t = document?.dragging?.transform(of: el), let layer = el.boxView?.layer {
            n.dragged = Self.apply(CATransform3DConcat(layer.transform, t), to: box, anchor: layer.anchorPoint)
        }
        guard box.w != 0 || box.h != 0 else { return }
        n.snapshot = box
        n.snapshotOpacity = Double(n.element?.boxView?.layer.opacity ?? 1)
        markPending()
    }

    /// Where the element is drawn at `t`: its animated box, the lead's for a follower, else its laid-out box under its
    /// ancestors' animations.
    private func visualBox(_ n: Node, _ t: Double) -> Box? {
        if let b = drawnBox(n, t) { return b }
        guard let laid = measure(n) else { return nil }
        guard let p = renderParent(n), let pl = p.layout, let pb = drawnBox(p, t) else { return laid }
        return Self.map(laid, from: pl, to: pb)
    }

    /// The box the element's own projection draws it in at `t` (nil: none, it is where it is laid out).
    private func drawnBox(_ n: Node, _ t: Double) -> Box? {
        if let s = stack(n), let lead = s.lead, lead !== n, lead.element != nil, let lb = target(lead, t) {
            guard let own = n.layout, let ll = lead.layout, Self.positionOnly(n.mode, own, ll) else { return lb }
            return Box(lb.x0, lb.y0, lb.x0 + own.w, lb.y0 + own.h)
        }
        return target(n, t)
    }

    /// The node's animated box at `t` (Motion's target), nil once its movement ended.
    private func target(_ n: Node, _ t: Double) -> Box? {
        guard let m = n.motion, t < end(n) else { return nil }
        let p = m.timing.progress(t - m.start)
        if let parent = m.parent {
            guard let pb = target(parent, t) ?? parent.layout else { return nil }
            return Box.mix(m.origin, m.layout, p).placed(in: pb, anchor: m.anchor)
        }
        var b = Box.mix(m.origin, m.layout, p)
        if let c = m.control { // the translation of the centre along the arc, the lengths mixed linearly
            let q = 1 - p
            let tx = q * q * m.from.0 + 2 * q * p * c.0, ty = q * q * m.from.1 + 2 * q * p * c.1
            let cx = (m.layout.x0 + m.layout.x1) / 2 + tx, cy = (m.layout.y0 + m.layout.y1) / 2 + ty
            b = Box(cx - b.w / 2, cy - b.h / 2, cx + b.w / 2, cy + b.h / 2)
        }
        return b
    }

    private func end(_ n: Node) -> Double {
        guard let m = n.motion else { return 0 }
        let own = m.start + m.timing.end
        return m.parent.map { max(own, end($0)) } ?? own
    }

    private func active(_ n: Node, _ t: Double) -> Bool { n.motion != nil && t < end(n) }

    /// The affine map (per axis) taking `from` to `to`, applied to `b`.
    static func map(_ b: Box, from: Box, to: Box) -> Box {
        let sx = from.w == 0 ? 1 : to.w / from.w, sy = from.h == 0 ? 1 : to.h / from.h
        return Box(to.x0 + (b.x0 - from.x0) * sx, to.y0 + (b.y0 - from.y0) * sy, to.x0 + (b.x1 - from.x0) * sx, to.y0 + (b.y1 - from.y0) * sy)
    }

    static func positionOnly(_ mode: String?, _ snapshot: Box, _ layout: Box) -> Bool {
        mode == "position" || (mode == "preserve-aspect" && abs(snapshot.aspect - layout.aspect) > 0.2)
    }

    // MARK: - Measuring (page CSS px: the document view's coordinates)

    /// The element's laid-out border box (untransformed by its own transform), in page coordinates; layoutScroll
    /// ancestors' scroll offsets taken out (their content's coordinates).
    func measure(_ n: Node) -> Box? {
        guard let el = n.element, let v = el.boxView, v.superview != nil, let doc = document?.view else { return nil }
        let b = v.bounds, a = v.layer.anchorPoint, c = v.center
        var r = v.superview!.convert(CGRect(x: c.x - a.x * b.width, y: c.y - a.y * b.height, width: b.width, height: b.height), to: doc)
        var s: UIView? = v.superview
        while let cur = s, cur !== doc {
            if let sv = cur as? UIScrollView, let owner = Self.owner(of: sv), let on = nodes[ObjectIdentifier(owner)], on.scroll, owner !== el {
                r = r.offsetBy(dx: sv.contentOffset.x, dy: sv.contentOffset.y)
            }
            s = cur.superview
        }
        return Box(r)
    }

    private static func owner(of view: UIView) -> NNElement? {
        var v: UIView? = view
        while let cur = v { if let bv = cur as? NNBoxView, let o = bv.box?.owner { return o }; v = cur.superview }
        return nil
    }

    /// The nearest ancestor node whose view draws this one's (its layer's transforms apply to it).
    private func renderParent(_ n: Node) -> Node? {
        guard let v = n.element?.boxView, let doc = document?.view else { return nil }
        var s = v.superview
        while let cur = s, cur !== doc {
            if let bv = cur as? NNBoxView, let o = bv.box?.owner, let p = nodes[ObjectIdentifier(o)], p.mode != nil { return p }
            s = cur.superview
        }
        return nil
    }

    /// Motion's getClosestProjectingParent: the nearest ancestor node that projects (animates, is a layoutRoot); none
    /// past one with its own translate or scale.
    private func projectingParent(_ n: Node, _ t: Double) -> Node? {
        var e = n.element?.parent
        while let el = e {
            if let p = nodes[ObjectIdentifier(el)] {
                if p.transformed { return nil }
                if active(p, t) || p.root { return p }
            }
            e = el.parent
        }
        return nil
    }

    private func depth(_ el: NNElement) -> Int { var d = 0, e = el.parent; while let c = e { d += 1; e = c.parent }; return d }

    // MARK: - Viewport (Motion's resize listener)

    /// The viewport's width changed (a rotation, a fold, a window resize): as Motion on `window.innerWidth`, running
    /// layout animations finish (drawn at their new layout box; no onLayoutAnimationComplete, leavers get their exit)
    /// and commits within 250 ms do not animate (the first one lifts the block, as Motion's update()).
    func viewportResized() {
        settleClock()
        blockedUntil = CACurrentMediaTime() + 0.25
        unblock = false
        var finished = false
        for s in stacks.values { if let lead = s.lead, lead.motion != nil, active(lead, CACurrentMediaTime()) { exitComplete(s.members.filter { !$0.present }) } }
        for n in nodes.values {
            if n.motion != nil { n.motion = nil; n.generation += 1; finished = true }
            n.snapshot = nil; n.resumeFrom = nil; n.resumed = false
        }
        for s in stacks.values { for m in s.members { m.snapshot = nil } }
        if finished { markPending() } // the flush replays: the keyframes go
    }

    // MARK: - After the layout (Motion's didUpdate)

    /// Called at the end of a flush: animates what was snapshotted, then samples every running animation.
    func didUpdate() {
        guard pending else { return }
        pending = false
        settleClock()
        let now = CACurrentMediaTime()
        if unblock { unblock = false; blockedUntil = 0 }
        var all = Array(nodes.values)
        for n in all {
            n.layout = measure(n)
            if let el = n.element { n.depth = depth(el) }
        }
        all.sort { $0.depth < $1.depth }
        var started: [Node] = []
        for n in all where n.snapshot != nil || n.resumed { if decide(n, now) { started.append(n) } }
        // layout children of projecting parents ride on them (scale correction)
        for n in all {
            if n.motion?.attached == true { n.motion = nil }
            guard n.mode != nil, !active(n, now), !n.anchorOff, let l = n.layout, let p = projectingParent(n, now), let pl = p.layout else { continue }
            var m = Motion(start: now, timing: Timing(), origin: l.relative(to: pl, anchor: n.anchor), layout: l.relative(to: pl, anchor: n.anchor))
            m.timing.kind = .instant
            m.parent = p
            m.anchor = n.anchor
            m.attached = true
            n.motion = m
        }
        for n in all { n.snapshot = nil; n.resumeFrom = nil; n.resumed = false }
        for s in stacks.values { s.lead?.snapshot = nil }
        let waiting = unsettled.map { u in all.filter { u.boxes.contains(ObjectIdentifier($0)) } } ?? [] // (not shown yet)
        play(now, all, late: lateBoxes(started + waiting, all, now))
        for n in started { events(n) }
    }

    /// Motion's notifyLayoutUpdate + the didUpdate listener: whether the node starts animating.
    private func decide(_ n: Node, _ now: Double) -> Bool {
        guard n.mode != nil, let layout = n.layout, var snap = n.snapshot else { return false }
        if let s = stack(n), s.lead !== n { return false }
        let shared = n.resumed
        if n.mode == "size" {
            snap = Box(layout.x0, layout.y0, layout.x0 + snap.w, layout.y0 + snap.h)
        } else if Self.positionOnly(n.mode, snap, layout) {
            snap = Box(snap.x0, snap.y0, snap.x0 + layout.w, snap.y0 + layout.h)
        }
        let changed = !layout.deltaIsZero(to: snap)
        var relativeChanged = false
        var rootRelative: (Node, Box, Box)?
        if !shared, let rp = projectingParent(n, now), !rp.resumed, let ps = rp.snapshot, let pl = rp.layout {
            let rs = snap.relative(to: ps, anchor: n.anchor), rl = layout.relative(to: pl, anchor: n.anchor)
            relativeChanged = !rs.roundedEquals(rl)
            if rp.root { rootRelative = (rp, rs, rl) }
        }
        let targetChanged = n.targetLayout.map { !$0.roundedEquals(layout) } ?? true
        let onlyRelative = !changed && relativeChanged
        defer { n.targetLayout = layout }
        guard n.root || shared || onlyRelative || (changed && (targetChanged || !active(n, now))) else {
            if !changed { n.motion = nil }
            return false
        }
        var m = Motion(start: now, timing: n.root ? Self.instant : n.timing, origin: snap, layout: layout)
        if let (rp, rs, rl) = rootRelative {
            m.parent = rp; m.origin = rs; m.layout = rl; m.anchor = n.anchor
        } else if !onlyRelative, !n.anchorOff, let rp = projectingParent(n, now), rp.resumed == shared, !rp.scroll, m.timing.kind != .instant,
                  let pt = drawnBox(rp, now) ?? rp.layout, let pl = rp.layout {
            m.parent = rp; m.anchor = n.anchor
            m.origin = snap.relative(to: pt, anchor: n.anchor)
            m.layout = layout.relative(to: pl, anchor: n.anchor)
        } else if let a = n.arc {
            arc(&m, a, n)
        }
        if shared {
            m.shared = true
            let members = stack(n)?.members.count ?? 0
            m.crossfade = members > 1 && n.crossfade && !ancestorCrossfades(n, now)
            m.onlyMember = members <= 1
            m.fromOpacity = n.snapshotOpacity
            m.fromRadius = n.snapshotRadius
        }
        n.motion = m
        n.generation += 1
        return true
    }

    private static let instant: Timing = { var t = Timing(); t.kind = .instant; return t }()

    private func ancestorCrossfades(_ n: Node, _ t: Double) -> Bool {
        var e = n.element?.parent
        while let el = e { if let p = nodes[ObjectIdentifier(el)], p.motion?.crossfade == true, active(p, t) { return true }; e = el.parent }
        return false
    }

    /// arc(): the control point of the centre's path from its translation to 0 (Motion's createArcPath).
    private func arc(_ m: inout Motion, _ a: Arc, _ n: Node) {
        let tx = (m.origin.x0 + m.origin.x1) / 2 - (m.layout.x0 + m.layout.x1) / 2
        let ty = (m.origin.y0 + m.origin.y1) / 2 - (m.layout.y0 + m.layout.y1) / 2
        guard (tx * tx + ty * ty).squareRoot() >= 20 else { return }
        let dx = -tx, dy = -ty
        var signed: Double
        switch a.direction {
        case "cw": signed = -a.strength
        case "ccw": signed = a.strength
        default: signed = (abs(dx) >= abs(dy) ? dx : dy) < 0 ? -a.strength : a.strength
        }
        func control(_ s: Double) -> (Double, Double) {
            let d = (dx * dx + dy * dy).squareRoot()
            return (tx + dx * a.peak + (-dy / d) * s * d, ty + dy * a.peak + (dx / d) * s * d)
        }
        var c = control(signed)
        if a.direction == nil {
            let vertical = abs(dx) < abs(dy)
            let midX: Double = tx + dx * a.peak, midY: Double = ty + dy * a.peak
            let off: Double = vertical ? c.0 - midX : c.1 - midY
            let sign: Double = off > 0 ? 1 : off < 0 ? -1 : 0
            if let prev = n.bulge, sign != 0, sign != prev { signed = -signed; c = control(signed) } else if sign != 0 { n.bulge = sign }
        }
        m.control = c
        m.from = (tx, ty)
    }

    // MARK: - Events

    private func events(_ n: Node) {
        guard let el = n.element, let m = n.motion else { return }
        let generation = n.generation
        dispatch("layoutAnimationStart", el, if: "onLayoutAnimationStart")
        completion(n, generation, after: m.start + m.timing.end - CACurrentMediaTime())
    }

    private func completion(_ n: Node, _ generation: Int, after delay: Double) {
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, delay)) { [weak self, weak n] in
            guard let self, let n, n.generation == generation else { return }
            self.settleClock() // a start Core Animation stamped later ends that much later
            if let m = n.motion, case let left = m.start + m.timing.end - CACurrentMediaTime(), left > 0.002 {
                return self.completion(n, generation, after: left)
            }
            if let el = n.element { self.dispatch("layoutAnimationComplete", el, if: "onLayoutAnimationComplete") }
            // stack.exitAnimationComplete: the members leaving get their exit
            if let s = self.stack(n), s.lead === n { self.exitComplete(s.members.filter { !$0.present }) }
        }
    }

    private func exitComplete(_ list: [Node]) {
        for n in list { if let el = n.element { dispatch("layoutExitComplete", el, if: "onLayoutExitComplete") } }
    }

    private func dispatch(_ name: String, _ el: NNElement, if handler: String) {
        guard el.props["$events"]?.array?.contains(.string(handler)) == true else { return }
        NNEventLoop.afterEvent { [weak document, weak el] in
            guard let document, let el, let delegate = document.delegate else { return }
            _ = delegate.document(document, dispatch: name, to: el, payload: [:])
        }
    }

    // MARK: - Playing (Core Animation)

    private static let fps = 60.0
    #if DEBUG
    /// Tests: the last transforms (a, d, tx, ty per sample) and opacity factors played per element id.
    var played: [Int: (transforms: [CATransform3D], opacity: [Double]?)] = [:]
    #endif

    /// The boxes drawn late (from the commit that shows them on): `seeds` and every box drawn with one of them, either
    /// way (its projecting parent, its lead, the box it is drawn in, while that one moves), so the boxes drawn together
    /// share one clock. Any other box keeps its absolute start: a commit starting another animation does not set a box
    /// already moving back by its lag (Motion: a running animation carries on).
    private func lateBoxes(_ seeds: [Node], _ all: [Node], _ now: Double) -> Set<ObjectIdentifier> {
        var late = Set(seeds.map(ObjectIdentifier.init))
        guard !late.isEmpty else { return late }
        let links = all.flatMap { n in
            [n.motion?.parent, stack(n)?.lead, renderParent(n)].compactMap { $0 }.filter { $0 !== n && active($0, now) }.map { (n, $0) }
        }
        var grew = true
        while grew {
            grew = false
            for (a, b) in links where late.contains(ObjectIdentifier(a)) != late.contains(ObjectIdentifier(b)) {
                late.insert(ObjectIdentifier(a)); late.insert(ObjectIdentifier(b)); grew = true
            }
        }
        return late
    }

    /// Samples every drawn box from `now` until the last animation ends and hands them to the layers; the `late` ones
    /// from the commit that shows them on (Core Animation's time, `settleClock`), the others from `now`.
    private func play(_ now: Double, _ all: [Node], late lateBoxes: Set<ObjectIdentifier>) {
        var stamped: CALayer?
        var drawn: [Node] = []
        var last = now
        for n in all where n.element?.boxView != nil {
            let lead = stack(n).flatMap { s in s.lead !== n ? s.lead : nil }
            let follows = lead.map { active($0, now) } ?? false
            if active(n, now) || follows || (renderParent(n).map { active($0, now) } ?? false) { drawn.append(n) }
            if active(n, now) { last = max(last, end(n)) }
            if let lead, active(lead, now) { last = max(last, end(lead)) }
        }
        let count = max(1, Int(((last - now) * Self.fps).rounded(.up)))
        for n in all {
            guard let view = n.element?.boxView else { continue }
            let layer = view.layer
            let late = lateBoxes.contains(ObjectIdentifier(n))
            let lead = stack(n).flatMap { s in s.lead !== n && s.lead?.element != nil ? s.lead : nil }
            guard drawn.contains(where: { $0 === n }), let laid = n.layout else {
                layer.removeAnimation(forKey: "nnLayout")
                layer.removeAnimation(forKey: "nnLayoutOpacity")
                layer.removeAnimation(forKey: "nnLayoutRadius")
                hide(layer, lead != nil || n.hidden, after: 0, now: now, late: late)
                continue
            }
            if lead != nil, let el = n.element { document?.dragging?.undraw(el) } // (drawn in its lead's box only)
            var transforms: [CATransform3D] = [], opacity: [Double] = [], radius: [Double] = []
            var fades = false, rounds = false
            let model = Double(layer.opacity), modelRadius = Double(layer.cornerRadius)
            let parent = renderParent(n)
            for i in 0...count {
                let t = now + Double(i) / Self.fps
                let box = drawnBox(n, t) ?? laid
                var local = box
                if let p = parent, let pl = p.layout, let pb = drawnBox(p, t) { local = Self.map(box, from: pb, to: pl) }
                transforms.append(Self.transform(from: laid, to: local, anchor: layer.anchorPoint))
                // opacity: a shared lead fades in, its followers out (Motion's mixValues)
                var f = 1.0
                if n.hidden {
                    f = 0
                    fades = true
                } else if let lead, let m = lead.motion, t < self.end(lead), m.shared {
                    // crossfading out; under a crossfading ancestor (no crossfade of its own) it stays as it was
                    f = m.crossfade ? 1 - Self.compress(0.5, 0.95, m.timing.progress(t - m.start)) : 1
                    fades = true
                } else if lead != nil {
                    f = 0
                    fades = true
                } else if let m = n.motion, m.shared, t < self.end(n) {
                    let p = m.timing.progress(t - m.start)
                    if m.crossfade { f = Self.circOut(Self.compress(0, 0.5, p)) } else if m.onlyMember, model > 0 { f = (m.fromOpacity + (model - m.fromOpacity) * p) / model }
                    fades = fades || f != 1
                }
                opacity.append(model * (f - 1))
                // corner radius set through Motion (style / animate): kept round on screen (percentages of the box)
                if let r = n.radius {
                    var visual = r
                    if let m = n.motion, m.shared, let from = m.fromRadius, t < self.end(n) { visual = max(0, from + (r - from) * m.timing.progress(t - m.start)) }
                    let total = parent.flatMap { p in p.layout.flatMap { pl in drawnBox(p, t).map { pb in Self.map(local, from: pl, to: pb) } } } ?? box
                    let sx = laid.w == 0 ? 1 : total.w / laid.w, sy = laid.h == 0 ? 1 : total.h / laid.h
                    let s = (sx * sy).squareRoot()
                    radius.append(s > 0 ? visual / s : visual)
                    rounds = rounds || abs(radius.last! - modelRadius) > 0.01
                }
            }
            let duration = Double(count) / Self.fps
            func keyframes(_ path: String, _ values: [Any], additive: Bool = true) -> CAKeyframeAnimation {
                let a = CAKeyframeAnimation(keyPath: path)
                a.values = values
                a.calculationMode = .linear
                a.isAdditive = additive
                a.duration = duration
                a.beginTime = late ? 0 : layer.convertTime(now, from: nil)
                a.fillMode = .both
                a.isRemovedOnCompletion = true
                // ProMotion: the display's top rate while a box moves (NNLayoutAnimations' link asks the same)
                a.preferredFrameRateRange = Self.frameRate
                return a
            }
            if late { stamped = stamped ?? layer }
            // the additive transform is applied on top of the model's (its CSS transform), around the same anchor
            layer.add(keyframes("transform", transforms.map { NSValue(caTransform3D: $0) }), forKey: "nnLayout")
            if fades { layer.add(keyframes("opacity", opacity), forKey: "nnLayoutOpacity") } else { layer.removeAnimation(forKey: "nnLayoutOpacity") }
            // (the radius itself, not added: a layer mounted in this commit may not have its CSS radius yet)
            if rounds { layer.add(keyframes("cornerRadius", radius, additive: false), forKey: "nnLayoutRadius") } else { layer.removeAnimation(forKey: "nnLayoutRadius") }
            hide(layer, lead != nil || n.hidden, after: duration, now: now, late: late)
            #if DEBUG
            if let id = n.element?.id { played[id] = (transforms, fades ? opacity.map { model == 0 ? 1 : 1 + $0 / model } : nil) }
            #endif
        }
        unsettled = stamped.map { ($0, now, lateBoxes) }
    }

    static let frameRate = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)

    /// The commit that showed the last late keyframes stamped their begin: the late boxes' clocks move by the lag
    /// (their functions of time then match what the layers draw: snapshots, interruptions and the complete events).
    private func settleClock() {
        guard let (layer, base, boxes) = unsettled, let a = layer.animation(forKey: "nnLayout") else { unsettled = nil; return }
        guard a.beginTime > 0 else { return } // not committed yet: those boxes are late in the next keyframes too
        unsettled = nil
        let lag = layer.convertTime(a.beginTime, to: nil) - base
        guard lag > 0, lag < 1 else { return }
        for n in nodes.values where boxes.contains(ObjectIdentifier(n)) { n.motion?.start += lag }
    }

    /// Whether the layer is a hidden follower now (no hits: Motion's settled follower is drawn at opacity 0 in its lead's
    /// box, or visibility: hidden; never at its own place).
    static func hides(_ layer: CALayer) -> Bool {
        guard let a = layer.animation(forKey: "nnLayoutHide") else { return false }
        let now = CACurrentMediaTime()
        guard a.beginTime > 0 else { return (a.value(forKey: "nnAt") as? Double ?? 0) <= now } // (not committed yet)
        return layer.convertTime(a.beginTime, to: nil) + (a.value(forKey: "nnAfter") as? Double ?? 0) <= now
    }

    /// A follower stays hidden once its lead settled: an additive -1 on its opacity from `after` seconds on (from `now`,
    /// or from the commit for late keyframes).
    private func hide(_ layer: CALayer, _ hidden: Bool, after: Double, now: Double, late: Bool) {
        guard hidden else { layer.removeAnimation(forKey: "nnLayoutHide"); return }
        let a = CAKeyframeAnimation(keyPath: "opacity")
        a.values = [0, 0, -1]
        a.keyTimes = [0, NSNumber(value: after / (after + 0.001)), 1]
        a.isAdditive = true
        a.duration = after + 0.001
        a.beginTime = late ? 0 : layer.convertTime(now, from: nil)
        a.fillMode = .forwards
        a.isRemovedOnCompletion = false
        a.setValue(after, forKey: "nnAfter")
        a.setValue(now + after, forKey: "nnAt")
        layer.add(a, forKey: "nnLayoutHide")
    }

    /// The layer transform drawing the box laid out at `from` at `to` (both in its superview's unprojected space):
    /// scale, then translate, around the layer's anchor point.
    static func transform(from: Box, to: Box, anchor: CGPoint) -> CATransform3D {
        let sx = from.w == 0 ? 1 : to.w / from.w, sy = from.h == 0 ? 1 : to.h / from.h
        let ax = Double(anchor.x), ay = Double(anchor.y)
        let tx = (to.x0 + ax * to.w) - (from.x0 + ax * from.w), ty = (to.y0 + ay * to.h) - (from.y0 + ay * from.h)
        var t = CATransform3DMakeScale(CGFloat(sx), CGFloat(sy), 1)
        t.m41 = CGFloat(tx)
        t.m42 = CGFloat(ty)
        return t
    }

    /// The bounding box of `b` under `t` around its anchor point.
    static func apply(_ t: CATransform3D, to b: Box, anchor: CGPoint) -> Box {
        let a = CGAffineTransform(a: t.m11, b: t.m12, c: t.m21, d: t.m22, tx: t.m41, ty: t.m42)
        let ax = b.x0 + Double(anchor.x) * b.w, ay = b.y0 + Double(anchor.y) * b.h
        let r = CGRect(x: b.x0 - ax, y: b.y0 - ay, width: b.w, height: b.h).applying(a)
        return Box(Double(r.minX) + ax, Double(r.minY) + ay, Double(r.maxX) + ax, Double(r.maxY) + ay)
    }

    static func compress(_ lo: Double, _ hi: Double, _ p: Double) -> Double { p < lo ? 0 : p > hi ? 1 : (p - lo) / (hi - lo) }
    /// Motion's circOut (the reversed circIn, 1 - sin(acos(p))).
    static func circOut(_ p: Double) -> Double { sin(acos(1 - p)) }
}

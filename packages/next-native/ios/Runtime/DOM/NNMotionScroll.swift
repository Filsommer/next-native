// Motion's useScroll graphs drawn on the UI thread (Android twin: dom/NNMotionScroll.kt, lockstep). The Motion shim
// gives every element whose style reads a value native can compute from a useScroll value (the value, useTransform's
// number maps of it, chained, useSpring of those) a `$mv` entry with the value's source: key → [shown value, root id,
// steps, {c: container id (0: the page), a: axis, p: 1 for a progress, t: target id, o: points}]. On each scroll
// callback of the page or an overflow box (NNBoxAnimations.scrolled: the triggers of CSS scroll() timelines), and after
// each flush (a range or a target's place may have changed), the root values come from the scrollers as Motion's
// scroll info / resolveOffsets compute them (the offset; or the progress through the points' scroll offsets, each a
// target edge minus a container edge, the target's layout place in the container, clamped to 0…1), go through the
// steps (NNDrag.mapped) and draw each element as a drag does: an additive transform and opacity over its CSS, which the
// shim rendered at the shown values and does not render again per scroll. A spring (Motion's followValue: restarted
// from where it is, with its velocity, whenever its input changes) is sampled at 60 Hz until it rests into keyframes
// from now, made again at each callback: no work per frame, no JS. JS still hears every change (useScroll's
// listeners: useMotionValueEvent).

import QuartzCore
import UIKit

final class NNMotionScroll {
    private weak var document: NNDocument?
    private static let all = NSHashTable<NNMotionScroll>.weakObjects()
    init(_ document: NNDocument) { self.document = document; Self.all.add(self) }

    private struct Weak { weak var element: NNElement? }
    private var bound: [Weak] = []
    /// useSpring values by id: where each is heading and from where.
    private var springs: [Int: Spring] = [:]

    /// Whether the element's `$mv` has a value that follows a scroll.
    static func follows(_ el: NNElement) -> Bool {
        el.props["$mv"]?.object?.values.contains { ($0.array?.count ?? 0) > 3 } == true
    }

    /// The element's `$mv` changed: drawn again once the flush applied its CSS (the additive value depends on it).
    func update(_ el: NNElement) {
        bound.removeAll { $0.element == nil || $0.element === el }
        if Self.follows(el) { bound.append(Weak(element: el)) } else { clear(el) }
        document?.setNeedsFlush()
    }

    /// The end of a flush: the CSS just applied, a target moved or a range changed.
    func didFlush() { if !bound.isEmpty { draw() } }

    /// A scroller moved or its range changed (NNBoxAnimations.scrolled).
    static func scrolled() { for m in all.allObjects where !m.bound.isEmpty { m.draw() } }

    // MARK: - Drawing

    private func draw() {
        let els = bound.compactMap(\.element)
        if els.count != bound.count { bound = els.map { Weak(element: $0) } }
        var roots: [Int: Double] = [:]
        for el in els {
            for (_, v) in el.props["$mv"]?.object ?? [:] {
                guard let a = v.array, a.count > 3, let id = a[1].number.map({ Int($0) }), roots[id] == nil, let src = a[3].object else { continue }
                roots[id] = value(src)
            }
        }
        let now = CACurrentMediaTime(), follows: ([NNValue]) -> Bool = { $0.count > 3 }
        let viewport = document.map { CGSize(width: $0.env.width, height: $0.env.height) }
        // the springs head for their inputs now (Motion restarts them at each change), then run on in a copy
        var frames: [[(CATransform3D, Double)?]] = [els.map { el in
            NNDrag.delta(el, { roots[$0] }, only: follows, viewport: viewport, spring: { id, input, p in Self.follow(&self.springs, id, p, input, now) })
        }]
        var sim = springs
        while frames.count <= Self.maxSamples, sim.values.contains(where: { !$0.resting(now + Double(frames.count - 1) / NNDrag.fps) }) {
            let t = now + Double(frames.count) / NNDrag.fps
            frames.append(els.map { el in NNDrag.delta(el, { roots[$0] }, only: follows, viewport: viewport, spring: { id, input, p in Self.follow(&sim, id, p, input, t) }) })
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for (i, el) in els.enumerated() {
            guard let layer = el.boxView?.layer else { continue }
            guard frames[0][i] != nil else { clear(el); continue }
            var list = frames.compactMap { $0[i] }
            // (a value no spring moves is the same in every sample: held, not a track)
            if list.allSatisfy({ CATransform3DEqualToTransform($0.0, list[0].0) && $0.1 == list[0].1 }) { list = [list[0]] }
            let transforms = list.map { NSValue(caTransform3D: $0.0) }, opacity = list.map(\.1)
            let fade = opacity.contains { $0 != 0 } || layer.animation(forKey: Self.opacityKey) != nil
            if list.count == 1 {
                layer.add(NNDrag.hold("transform", transforms[0]), forKey: Self.key)
                if fade { layer.add(NNDrag.hold("opacity", opacity[0]), forKey: Self.opacityKey) }
            } else {
                layer.add(keyframes("transform", transforms, layer, now), forKey: Self.key)
                if fade { layer.add(keyframes("opacity", opacity, layer, now), forKey: Self.opacityKey) }
            }
        }
        CATransaction.commit()
    }

    private static let key = "nnMotionScroll", opacityKey = "nnMotionScrollOpacity"
    /// At most 10 s of a spring's samples (Motion's springs rest well before).
    private static let maxSamples = 600

    private func keyframes(_ path: String, _ values: [Any], _ layer: CALayer, _ start: CFTimeInterval) -> CAKeyframeAnimation {
        let a = CAKeyframeAnimation(keyPath: path)
        a.values = values
        a.calculationMode = .linear
        a.isAdditive = true
        a.duration = Double(values.count - 1) / NNDrag.fps
        a.beginTime = layer.convertTime(start, from: nil)
        a.fillMode = .both
        a.isRemovedOnCompletion = false
        return a
    }

    private func clear(_ el: NNElement) {
        el.boxView?.layer.removeAnimation(forKey: Self.key)
        el.boxView?.layer.removeAnimation(forKey: Self.opacityKey)
    }

    // MARK: - Sources (Motion's scroll info and resolveOffsets)

    /// A source's value now: the scroller's offset (a bounce included), or its progress through the points (0…1).
    private func value(_ src: NNObject) -> Double? {
        guard let document else { return nil }
        let c = Int(src["c"]?.number ?? 0), vertical = src["a"]?.string != "x"
        let box = c == 0 ? nil : document.element(c)?.box
        guard let sv = c == 0 ? document.view.superview as? UIScrollView : box?.view.contentHost as? UIScrollView else { return nil }
        let at = NNBoxAnimations.position(sv, vertical: vertical), range = max(at.range, 0)
        // (scrollY / scrollTop as JS reads them: a bounce goes past 0…range; only the progress is clamped)
        let offset = at.offset
        guard src["p"] != nil else { return offset }
        var inset = 0.0, length = range + at.port // (no target: the container's content, Motion's)
        if let t = src["t"]?.number {
            guard let target = document.element(Int(t))?.box else { return nil }
            (inset, length) = NNBoxAnimations.subject(target, in: box, vertical: vertical)
        }
        let points = (src["o"]?.array ?? []).compactMap { p -> [Double]? in
            guard let e = p.array, e.count == 2, let t = e[0].array?.compactMap(\.number), let c = e[1].array?.compactMap(\.number), t.count == 2, c.count == 2 else { return nil }
            return t + c
        }
        return Self.progress(points, at: offset, inset: inset, target: length, port: at.port)
    }

    /// Motion's progress at scroll offset `at`: each point's scroll offset (target edge − container edge: a fraction of
    /// the length plus px), evenly spaced progress between them, unclamped, then clamped to 0…1.
    static func progress(_ points: [[Double]], at: Double, inset: Double, target: Double, port: Double) -> Double {
        guard points.count > 1 else { return 0 }
        let stops = points.map { inset + $0[0] * target + $0[1] - ($0[2] * port + $0[3]) }
        let p = NNDrag.interpolate(stops, stops.indices.map { Double($0) / Double(stops.count - 1) }, at, clamp: false)
        return min(max(p, 0), 1)
    }

    // MARK: - Springs (Motion's followValue + spring generator)

    /// Spring `id` (stiffness, damping, mass, restDelta, restSpeed: `p`) heading for `input` from time `t` on; its value then.
    static func follow(_ table: inout [Int: Spring], _ id: Int, _ p: [Double], _ input: Double, _ t: Double) -> Double {
        var s = table[id] ?? Spring(at: input, p)
        s.head(for: input, at: t)
        table[id] = s
        return s.value(t)
    }

    struct Spring {
        let k: Double, c: Double, m: Double, restDelta: Double, restSpeed: Double
        private var from: Double, to: Double, v0 = 0.0, t0 = 0.0
        init(at x: Double, _ p: [Double]) { k = p[0]; c = p[1]; m = max(p[2], 1e-6); restDelta = p[3]; restSpeed = p[4]; from = x; to = x }

        /// Restarted from where it is at `t`, with its velocity, when its target changes.
        mutating func head(for target: Double, at t: Double) {
            guard target != to else { return }
            let x = value(t), v = resting(t) ? 0 : velocity(t)
            from = x; v0 = v; to = target; t0 = t
        }
        func value(_ t: Double) -> Double { resting(t) ? to : position(t - t0) }
        func resting(_ t: Double) -> Bool {
            from == to && v0 == 0 || abs(velocity(t)) <= restSpeed && abs(to - position(t - t0)) <= restDelta
        }
        private func velocity(_ t: Double) -> Double { let h = 0.001, u = max(t - t0, 0); return (position(u + h) - position(u)) / h }
        /// The closed form (motion-dom's spring): `u` s after its start.
        private func position(_ u: Double) -> Double {
            let d = to - from, w0 = (k / m).squareRoot(), z = c / (2 * (k * m).squareRoot()), v = -v0
            if z < 1 {
                let wd = w0 * (1 - z * z).squareRoot()
                return to - exp(-z * w0 * u) * ((v + z * w0 * d) / wd * sin(wd * u) + d * cos(wd * u))
            }
            if z == 1 { return to - exp(-w0 * u) * (d + (v + w0 * d) * u) }
            let wd = w0 * (z * z - 1).squareRoot(), f = min(wd * u, 300)
            return to - exp(-z * w0 * u) * ((v + z * w0 * d) * sinh(f) + wd * d * cosh(f)) / wd
        }
    }
}

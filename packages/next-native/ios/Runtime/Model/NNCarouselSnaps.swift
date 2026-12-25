// A carousel's snaps along its axis (scroll offsets; `period`: a loop's, 0: none) and Embla 8.6's DragHandler rule for
// where a release rests (allowedForce): a force (the finger's velocity × 400, + forward) under `threshold` goes to the
// snap nearest the offset plus the force; a stronger one to the snap after `from` — the selected one: the snap the
// carousel was on, or heading for when the finger caught it (Embla's index.add(±1)) — and with skipSnaps, once the drag
// has passed another snap, to the snap nearest half way to the force's. DOM/NNCarousel. Kotlin twin: model/NNCarouselSnaps.kt.
import CoreGraphics

struct NNCarouselSnaps {
    var snaps: [CGFloat] = [], period: CGFloat = 0

    /// The snap position (a loop's copy) nearest to `v`.
    func nearest(_ v: CGFloat) -> CGFloat {
        var best = v, distance = CGFloat.infinity
        for s in snaps {
            let c = period > 0 ? s + period * ((v - s) / period).rounded() : s
            if abs(c - v) < distance { distance = abs(c - v); best = c }
        }
        return best
    }

    /// The snap position after `v` going forward (or back), a loop's copies included.
    func next(_ v: CGFloat, _ forward: Bool) -> CGFloat? {
        var candidates = snaps
        if period > 0 {
            let k = (v / period).rounded(.down)
            candidates = snaps.flatMap { s in [-1, 0, 1, 2].map { s + period * (k + $0) } }
        }
        let ahead = candidates.filter { forward ? $0 > v + 0.5 : $0 < v - 0.5 }
        return forward ? ahead.min() : ahead.max()
    }

    /// Where a release at offset `now` with `force` rests (unclamped).
    func release(now: CGFloat, force: CGFloat, from: CGFloat, threshold: CGFloat, skip: Bool) -> CGFloat {
        let aim = nearest(now + force)
        if abs(force) < threshold { return aim }
        if skip, abs(nearest(now) - from) > 0.5 { return nearest(now + (aim - now) / 2) }
        return next(from, force > 0) ?? from
    }
}

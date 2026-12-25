// CSS Borders 4 `corner-shape` (§5.3, corner shaping): each rounded corner's curve is a superellipse `superellipse(K)`
// (n = 2^|K|; round = 1, squircle = 2, bevel = 0, scoop = -1, square = ∞, notch = -∞) inside the corner's radius box.
// The edges inside or outside the border box (the padding edge, a spread shadow, an outline) are the curve offset along
// its normals, as Chrome draws them: this is the geometry of WPT's reference renderer (css-borders/corner-shape/
// resources/render-corner-shape.js, `corner_clip_out_path`), each curve sampled into a polyline. The box's edge is the
// inset rectangle less each corner's cut-out (CGPath.subtracting).
// Used by NNCorners whenever a rounded corner is not `round`. Kotlin twin: render/NNCornerShape.kt.
import CoreGraphics
import Foundation

enum NNCornerShape {
    /// A stored parameter (the converter writes ±infinity as ±1e9): beyond ±1000 the curve is the square (notch).
    static func clamped(_ k: Double) -> Double { k >= 1000 ? .infinity : k <= -1000 ? -.infinity : k }

    private struct V {
        var x, y: Double
        init(_ x: Double, _ y: Double) { self.x = x; self.y = y }
        static func + (a: V, b: V) -> V { V(a.x + b.x, a.y + b.y) }
        static func - (a: V, b: V) -> V { V(a.x - b.x, a.y - b.y) }
        static func * (a: V, s: Double) -> V { V(a.x * s, a.y * s) }
        var normalized: V { let l = hypot(x, y); return l > 0 ? self * (1 / l) : self }
        var perpendicular: V { V(-y, x) }
        func dot(_ b: V) -> Double { x * b.x + y * b.y }
        func cross(_ b: V) -> Double { x * b.y - y * b.x }
    }

    private static func intersection(_ a0: V, _ a1: V, _ b0: V, _ b1: V) -> V? {
        let a = a1 - a0, b = b1 - b0, d = a.cross(b)
        guard abs(d) >= 1e-6 else { return nil }
        return a0 + a * ((b0 - a0).cross(b) / d)
    }

    private static func segmentIntersection(_ a0: V, _ a1: V, _ b0: V, _ b1: V) -> V? {
        let a = a1 - a0, b = b1 - b0, d = a.cross(b)
        guard abs(d) >= 1e-6 else { return nil }
        let o = b0 - a0, s = o.cross(b) / d
        if s >= 0, s <= 1 { return a0 + a * s }
        let u = o.cross(a) / d
        if u >= 0, u <= 1 { return b0 + b * u }
        return nil
    }

    /// Chrome's radius of a corner grown (or shrunk) by `outset` (a spread shadow, an outline: CSS Backgrounds 3 §7.1.1).
    private static func adjusted(_ coverage: Double, _ r: Double, _ outset: Double) -> Double {
        if outset == 0 || r > outset || coverage > 1 { return r + outset }
        return r + outset * (1 - pow(1 - r / outset, 3) * (1 - pow(coverage, 3)))
    }

    /// The curve of one corner from where it leaves the incoming side to where it meets the outgoing one (nil: the corner
    /// is the inset rectangle's corner point). `outer` is the inset rectangle's corner, `v3` points back along the
    /// incoming side, `v2` along the outgoing one.
    private static func corner(_ startRadius: Double, _ endRadius: Double, _ startInset: Double, _ endInset: Double,
                               _ outer: V, _ v3: V, _ v2: V, _ kIn: Double, step: Double) -> [V]? {
        let k = clamped(kIn)
        guard startRadius > 0, endRadius > 0, k != .infinity else { return nil }
        let originalOuter = outer + v3 * -endInset + v2 * -startInset
        let originalStart = originalOuter + v3 * endRadius, originalEnd = originalOuter + v2 * startRadius
        let n0 = pow(2, abs(k)), convexHalf = pow(0.5, 1 / n0), half = k < 0 ? 1 - convexHalf : convexHalf
        let controlX = min(max(half / (2.0.squareRoot() - 1) - 1 / 2.0.squareRoot(), 0), 1)
        let insetDiff = min(max(endInset - startInset, -startRadius), endRadius)
        if k <= 0, insetDiff == -startRadius || insetDiff == endRadius { return nil }
        var startControl = controlX, endControl = controlX
        if insetDiff != 0 {
            let delta = (startRadius * startRadius + endRadius * endRadius - insetDiff * insetDiff).squareRoot()
            let nx = endRadius * insetDiff + startRadius * delta, ny = -startRadius * insetDiff + endRadius * delta
            let bevel = startRadius * ny / (startRadius * ny + endRadius * nx)
            startControl = k < 0 ? bevel * (2 * controlX) : 1 - (1 - bevel) * (2 * (1 - controlX))
            endControl = 2 * controlX - startControl
        }
        let us = V((1 - startControl) * startRadius, startControl * endRadius).normalized
        let ue = V(endControl * startRadius, (1 - endControl) * endRadius).normalized
        let startNormal = v3 * us.x + v2 * us.y, endNormal = v3 * ue.x + v2 * ue.y
        var start = originalStart + startNormal * startInset, end = originalEnd + endNormal * endInset
        let startTangent = startNormal.perpendicular * -1, endTangent = endNormal.perpendicular
        var miterStart = start, miterEnd = end
        if startInset < 0 {
            miterStart = intersection(start, start + startTangent, outer + v3, outer) ?? start
            if k >= 0 { start = miterStart }
        }
        if endInset < 0 {
            miterEnd = intersection(end, end + endTangent, outer + v2, outer) ?? end
            if k >= 0 { end = miterEnd }
        }
        let height = (end - start).dot(v2)
        let curveOuter = end + v2 * -height, curveCenter = start + v2 * height
        func map(_ x: Double, _ y: Double, _ c: V) -> V { c + (end - c) * x + (start - c) * y }
        // the parameters sampled: where the curve crosses every `step` in x and y (as the reference does), and evenly
        func ts(_ n: Double) -> [Double] {
            var set: Set<Double> = [0, 1]
            for i in 1..<32 { set.insert(Double(i) / 32) }
            let denom = log(1 / n)
            if end.x != start.x {
                var x = min(start.x, end.x)
                while x < max(start.x, end.x) {
                    let t = log((x - start.x) / (end.x - start.x)) / denom
                    if t > 0, t < 1 { set.insert(t) }
                    x += step
                }
            }
            if end.y != start.y {
                var y = min(start.y, end.y)
                while y < max(start.y, end.y) {
                    let t = log(1 - (y - start.y) / (end.y - start.y)) / denom
                    if t > 0, t < 1 { set.insert(t) }
                    y += step
                }
            }
            return set.sorted()
        }
        var points = [miterStart]
        if k < 0, startInset < 0, endInset < 0, -endInset >= startRadius || -startInset >= endRadius,
           let x = segmentIntersection(miterStart, start, miterEnd, end) {
            points.append(x)
        } else if k == -.infinity {
            points.append(curveCenter)
        } else if k > 0 || k <= -1 {
            let n = pow(2, abs(k)), c = k < 0 ? curveOuter : curveCenter
            for t in ts(n) { points.append(map(pow(t, 1 / n), pow(1 - t, 1 / n), c)) }
        } else if k > -1, k < 0 {
            let c = intersection(start, start + startTangent, end, end + endTangent) ?? start
            for t in ts(2) { points.append(map(1 - (1 - t).squareRoot(), 1 - t.squareRoot(), c)) }
        }
        points.append(miterEnd)
        return points
    }

    /// The edge `inset` (top, right, bottom, left; negative: outside) of a border box of `size` whose corners (top-left,
    /// top-right, bottom-right, bottom-left) have the fitted radii `rx`/`ry` and the superellipse parameters `shapes`.
    /// `spread`: an outside edge's radii grow as a spread shadow's (CSS Backgrounds 3 §7.1.1); an outline's do not (its
    /// curves are the box's offset along their normals, as Chrome and WPT's outline-offset references draw them).
    /// `step`: the curves' sampling distance (points on iOS).
    static func path(size: CGSize, rx: [CGFloat], ry: [CGFloat], shapes: [Double], inset: [CGFloat], step: Double = 0.5,
                     spread: Bool = true) -> CGPath {
        let w = Double(size.width), h = Double(size.height)
        let (t, r, b, l) = (Double(inset[0]), Double(inset[1]), Double(inset[2]), Double(inset[3]))
        let left = l, top = t, right = w - r, bottom = h - b
        guard right > left, bottom > top else { return CGMutablePath() }
        func adjustedInset(_ i: Int, _ ix: Double, _ iy: Double) -> (Double, Double) {
            guard spread else { return (ix, iy) }
            let x = Double(rx[i]), y = Double(ry[i]), coverage = 2 * min(w > 0 ? x / w : 0, h > 0 ? y / h : 0)
            return (x - adjusted(coverage, x, -ix), y - adjusted(coverage, y, -iy))
        }
        let tr = adjustedInset(1, r, t), br = adjustedInset(2, r, b), bl = adjustedInset(3, l, b), tl = adjustedInset(0, l, t)
        let corners: [(V, [V]?)] = [
            (V(right, top), corner(Double(ry[1]), Double(rx[1]), tr.1, tr.0, V(right, top), V(-1, 0), V(0, 1), shapes[1], step: step)),
            (V(right, bottom), corner(Double(rx[2]), Double(ry[2]), br.0, br.1, V(right, bottom), V(0, -1), V(-1, 0), shapes[2], step: step)),
            (V(left, bottom), corner(Double(ry[3]), Double(rx[3]), bl.1, bl.0, V(left, bottom), V(1, 0), V(0, -1), shapes[3], step: step)),
            (V(left, top), corner(Double(rx[0]), Double(ry[0]), tl.0, tl.1, V(left, top), V(0, 1), V(1, 0), shapes[0], step: step)),
        ]
        // the inset rectangle less each corner's cut-out (its curve closed through the rectangle's corner point, even-odd),
        // as the reference clips them out one by one: adjacent cut-outs may overlap (a notch next to a bevel at an inset)
        var shape: CGPath = CGPath(rect: CGRect(x: left, y: top, width: right - left, height: bottom - top), transform: nil)
        for (outer, curve) in corners {
            guard let curve else { continue }
            let cut = CGMutablePath()
            cut.addLines(between: (curve + [outer]).map { CGPoint(x: $0.x, y: $0.y) })
            cut.closeSubpath()
            shape = shape.subtracting(cut, using: .evenOdd)
        }
        return shape
    }
}

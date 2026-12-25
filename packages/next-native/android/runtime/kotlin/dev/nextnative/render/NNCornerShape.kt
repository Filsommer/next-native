// CSS Borders 4 `corner-shape` (§5.3, corner shaping): each rounded corner's curve is a superellipse `superellipse(K)`
// (n = 2^|K|; round = 1, squircle = 2, bevel = 0, scoop = -1, square = ∞, notch = -∞) inside the corner's radius box.
// The edges inside or outside the border box (the padding edge, a spread shadow, an outline) are the curve offset along
// its normals, as Chrome draws them: this is the geometry of WPT's reference renderer (css-borders/corner-shape/
// resources/render-corner-shape.js, `corner_clip_out_path`), each curve sampled into a polyline. The box's edge is the
// inset rectangle less each corner's cut-out (Path.op).
// Used by NNBoxView whenever a rounded corner is not `round`. Swift twin: ios/Runtime/DOM/NNCornerShape.swift.
package dev.nextnative.render

import android.graphics.Path
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sqrt

object NNCornerShape {
    /** A stored parameter (the converter writes ±infinity as ±1e9): beyond ±1000 the curve is the square (notch). */
    fun clamped(k: Double): Double = if (k >= 1000) Double.POSITIVE_INFINITY else if (k <= -1000) Double.NEGATIVE_INFINITY else k

    private class V(@JvmField val x: Double, @JvmField val y: Double) {
        operator fun plus(b: V) = V(x + b.x, y + b.y)
        operator fun minus(b: V) = V(x - b.x, y - b.y)
        operator fun times(s: Double) = V(x * s, y * s)
        fun normalized(): V { val l = hypot(x, y); return if (l > 0) this * (1 / l) else this }
        fun perpendicular() = V(-y, x)
        fun dot(b: V) = x * b.x + y * b.y
        fun cross(b: V) = x * b.y - y * b.x
    }

    private fun intersection(a0: V, a1: V, b0: V, b1: V): V? {
        val a = a1 - a0
        val b = b1 - b0
        val d = a.cross(b)
        if (abs(d) < 1e-6) return null
        return a0 + a * ((b0 - a0).cross(b) / d)
    }

    private fun segmentIntersection(a0: V, a1: V, b0: V, b1: V): V? {
        val a = a1 - a0
        val b = b1 - b0
        val d = a.cross(b)
        if (abs(d) < 1e-6) return null
        val o = b0 - a0
        val s = o.cross(b) / d
        if (s in 0.0..1.0) return a0 + a * s
        val u = o.cross(a) / d
        if (u in 0.0..1.0) return b0 + b * u
        return null
    }

    /** Chrome's radius of a corner grown (or shrunk) by `outset` (a spread shadow, an outline: CSS Backgrounds 3 §7.1.1). */
    private fun adjusted(coverage: Double, r: Double, outset: Double): Double {
        if (outset == 0.0 || r > outset || coverage > 1) return r + outset
        return r + outset * (1 - (1 - r / outset).pow(3) * (1 - coverage.pow(3)))
    }

    /** The curve of one corner from where it leaves the incoming side to where it meets the outgoing one (null: the corner
     *  is the inset rectangle's corner point). `outer` is the inset rectangle's corner, `v3` points back along the
     *  incoming side, `v2` along the outgoing one. */
    private fun corner(startRadius: Double, endRadius: Double, startInset: Double, endInset: Double,
                       outer: V, v3: V, v2: V, kIn: Double, step: Double): List<V>? {
        val k = clamped(kIn)
        if (startRadius <= 0 || endRadius <= 0 || k == Double.POSITIVE_INFINITY) return null
        val originalOuter = outer + v3 * -endInset + v2 * -startInset
        val originalStart = originalOuter + v3 * endRadius
        val originalEnd = originalOuter + v2 * startRadius
        val convexHalf = 0.5.pow(1 / 2.0.pow(abs(k)))
        val half = if (k < 0) 1 - convexHalf else convexHalf
        val controlX = min(max(half / (sqrt(2.0) - 1) - 1 / sqrt(2.0), 0.0), 1.0)
        val insetDiff = min(max(endInset - startInset, -startRadius), endRadius)
        if (k <= 0 && (insetDiff == -startRadius || insetDiff == endRadius)) return null
        var startControl = controlX
        var endControl = controlX
        if (insetDiff != 0.0) {
            val delta = sqrt(startRadius * startRadius + endRadius * endRadius - insetDiff * insetDiff)
            val nx = endRadius * insetDiff + startRadius * delta
            val ny = -startRadius * insetDiff + endRadius * delta
            val bevel = startRadius * ny / (startRadius * ny + endRadius * nx)
            startControl = if (k < 0) bevel * (2 * controlX) else 1 - (1 - bevel) * (2 * (1 - controlX))
            endControl = 2 * controlX - startControl
        }
        val us = V((1 - startControl) * startRadius, startControl * endRadius).normalized()
        val ue = V(endControl * startRadius, (1 - endControl) * endRadius).normalized()
        val startNormal = v3 * us.x + v2 * us.y
        val endNormal = v3 * ue.x + v2 * ue.y
        var start = originalStart + startNormal * startInset
        var end = originalEnd + endNormal * endInset
        val startTangent = startNormal.perpendicular() * -1.0
        val endTangent = endNormal.perpendicular()
        var miterStart = start
        var miterEnd = end
        if (startInset < 0) {
            miterStart = intersection(start, start + startTangent, outer + v3, outer) ?: start
            if (k >= 0) start = miterStart
        }
        if (endInset < 0) {
            miterEnd = intersection(end, end + endTangent, outer + v2, outer) ?: end
            if (k >= 0) end = miterEnd
        }
        val height = (end - start).dot(v2)
        val curveOuter = end + v2 * -height
        val curveCenter = start + v2 * height
        val s0 = start
        val e0 = end
        fun map(x: Double, y: Double, c: V) = c + (e0 - c) * x + (s0 - c) * y
        // the parameters sampled: where the curve crosses every `step` in x and y (as the reference does), and evenly
        fun ts(n: Double): List<Double> {
            val set = sortedSetOf(0.0, 1.0)
            for (i in 1 until 32) set.add(i / 32.0)
            val denom = ln(1 / n)
            if (e0.x != s0.x) {
                var x = min(s0.x, e0.x)
                while (x < max(s0.x, e0.x)) {
                    val t = ln((x - s0.x) / (e0.x - s0.x)) / denom
                    if (t > 0 && t < 1) set.add(t)
                    x += step
                }
            }
            if (e0.y != s0.y) {
                var y = min(s0.y, e0.y)
                while (y < max(s0.y, e0.y)) {
                    val t = ln(1 - (y - s0.y) / (e0.y - s0.y)) / denom
                    if (t > 0 && t < 1) set.add(t)
                    y += step
                }
            }
            return set.toList()
        }
        val points = ArrayList<V>()
        points.add(miterStart)
        val self = if (k < 0 && startInset < 0 && endInset < 0 && (-endInset >= startRadius || -startInset >= endRadius))
            segmentIntersection(miterStart, start, miterEnd, end) else null
        if (self != null) points.add(self)
        else if (k == Double.NEGATIVE_INFINITY) points.add(curveCenter)
        else if (k > 0 || k <= -1) {
            val n = 2.0.pow(abs(k))
            val c = if (k < 0) curveOuter else curveCenter
            for (t in ts(n)) points.add(map(t.pow(1 / n), (1 - t).pow(1 / n), c))
        } else if (k > -1 && k < 0) {
            val c = intersection(start, start + startTangent, end, end + endTangent) ?: start
            for (t in ts(2.0)) points.add(map(1 - sqrt(1 - t), 1 - sqrt(t), c))
        }
        points.add(miterEnd)
        return points
    }

    /** The edge `inset` (top, right, bottom, left; negative: outside) of a border box `w` × `h` whose corners (top-left,
     *  top-right, bottom-right, bottom-left) have the fitted radii `radii` (x, y per corner) and the superellipse
     *  parameters `shapes`, into `out` (reset), offset by (`dx`, `dy`). `spread`: an outside edge's radii grow as a spread
     *  shadow's (CSS Backgrounds 3 §7.1.1); an outline's do not (its curves are the box's offset along their normals, as
     *  Chrome and WPT's outline-offset references draw them). `step`: the curves' sampling distance. */
    fun path(out: Path, w: Float, h: Float, radii: FloatArray, shapes: DoubleArray, inset: FloatArray, dx: Float = 0f, dy: Float = 0f,
             spread: Boolean = true, step: Double = 1.0) {
        out.reset()
        val wd = w.toDouble()
        val hd = h.toDouble()
        val rx = DoubleArray(4) { radii[it * 2].toDouble() }
        val ry = DoubleArray(4) { radii[it * 2 + 1].toDouble() }
        val t = inset[0].toDouble()
        val r = inset[1].toDouble()
        val b = inset[2].toDouble()
        val l = inset[3].toDouble()
        val left = l
        val top = t
        val right = wd - r
        val bottom = hd - b
        if (right <= left || bottom <= top) return
        fun adjustedInset(i: Int, ix: Double, iy: Double): DoubleArray {
            if (!spread) return doubleArrayOf(ix, iy)
            val x = rx[i]
            val y = ry[i]
            val coverage = 2 * min(if (wd > 0) x / wd else 0.0, if (hd > 0) y / hd else 0.0)
            return doubleArrayOf(x - adjusted(coverage, x, -ix), y - adjusted(coverage, y, -iy))
        }
        val tr = adjustedInset(1, r, t)
        val br = adjustedInset(2, r, b)
        val bl = adjustedInset(3, l, b)
        val tl = adjustedInset(0, l, t)
        val corners = listOf(
            V(right, top) to corner(ry[1], rx[1], tr[1], tr[0], V(right, top), V(-1.0, 0.0), V(0.0, 1.0), shapes[1], step),
            V(right, bottom) to corner(rx[2], ry[2], br[0], br[1], V(right, bottom), V(0.0, -1.0), V(-1.0, 0.0), shapes[2], step),
            V(left, bottom) to corner(ry[3], rx[3], bl[1], bl[0], V(left, bottom), V(1.0, 0.0), V(0.0, -1.0), shapes[3], step),
            V(left, top) to corner(rx[0], ry[0], tl[0], tl[1], V(left, top), V(0.0, 1.0), V(1.0, 0.0), shapes[0], step),
        )
        // the inset rectangle less each corner's cut-out (its curve closed through the rectangle's corner point, even-odd),
        // as the reference clips them out one by one: adjacent cut-outs may overlap (a notch next to a bevel at an inset)
        out.addRect((left + dx).toFloat(), (top + dy).toFloat(), (right + dx).toFloat(), (bottom + dy).toFloat(), Path.Direction.CW)
        val cut = Path()
        for ((outer, curve) in corners) {
            if (curve == null) continue
            cut.reset()
            cut.fillType = Path.FillType.EVEN_ODD
            cut.moveTo((curve[0].x + dx).toFloat(), (curve[0].y + dy).toFloat())
            for (i in 1 until curve.size) cut.lineTo((curve[i].x + dx).toFloat(), (curve[i].y + dy).toFloat())
            cut.lineTo((outer.x + dx).toFloat(), (outer.y + dy).toFloat())
            cut.close()
            out.op(cut, Path.Op.DIFFERENCE)
        }
    }
}

// The pure part of dom/NNLayoutProjection (Motion's projection boxes, a layout's progress: eases, Motion's spring),
// the twin of the nested types of ios/Runtime/DOM/NNLayoutProjection.swift; the JVM harness tests it
// (android/tests/kotlin/LayoutMathTests.kt) with the iOS DOM suite's vectors.

package dev.nextnative.dom

import dev.nextnative.model.NNValue
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.cos
import kotlin.math.cosh
import kotlin.math.exp
import kotlin.math.sin
import kotlin.math.sinh
import kotlin.math.sqrt

object NNLayoutMath {
    /** The edges (CSS px) of the column `content` is in, given the layouts' boxes around it (`true`: fixed or absolute,
     *  which count from half the viewport's height: not a floating button, a toast; one in flow or sticky from 44 px
     *  beside the content), null: nothing beside it. */
    fun columnEdges(content: FloatArray, w: Float, h: Float, boxes: List<Pair<FloatArray, Boolean>>): FloatArray? {
        val x0 = content[0]; val x1 = x0 + content[2]
        val y0 = maxOf(content[1], 0f); val y1 = minOf(content[1] + content[3], h)
        var left = 0f; var right = w
        for ((r, floating) in boxes) {
            if (r[2] <= 0.5f) continue
            val height = if (floating) minOf(r[1] + r[3], h) - maxOf(r[1], 0f) else minOf(r[1] + r[3], y1) - maxOf(r[1], y0)
            if (height < if (floating) h / 2 else maxOf(1f, minOf(44f, (y1 - y0) / 2))) continue
            if (r[0] + r[2] <= x0 + 1) left = maxOf(left, r[0] + r[2]) else if (r[0] >= x1 - 1) right = minOf(right, r[0])
        }
        return if (left > 1 || right < w - 1) floatArrayOf(left, right) else null
    }

    /** The band (CSS px, viewport y) a segment's slide moves in: between the layouts' boxes above and below `content` on a
     *  viewport `h` high (boxes at least half as wide as the column `x0`..`x1`, on screen: a header, a footer, a tab bar;
     *  not a floating button or a sidebar), from the viewport's edge where there is none (the status bar's and navigation
     *  bar's bands are then the page's); null: from edge to edge. Twin of iOS NNSegmentTransition.band(content:). */
    fun bandEdges(content: FloatArray, h: Float, x0: Float, x1: Float, boxes: List<FloatArray>): FloatArray? {
        val c0 = maxOf(content[1], 0f); val c1 = minOf(content[1] + content[3], h)
        if (c1 <= c0) return null
        val mid = (c0 + c1) / 2
        var top = 0f; var bottom = h
        for (r in boxes) {
            val y0 = maxOf(r[1], 0f); val y1 = minOf(r[1] + r[3], h)
            if (y1 - y0 <= 0.5f || minOf(r[0] + r[2], x1) - maxOf(r[0], x0) < (x1 - x0) / 2) continue
            if (y1 <= mid) top = maxOf(top, y1) else if (y0 >= mid) bottom = minOf(bottom, y0)
        }
        return if (top <= 1 && bottom >= h - 1) null else floatArrayOf(top, bottom)
    }

    const val FPS = 60.0

    // MARK: geometry (page CSS px, Motion's Box)

    data class Box(val x0: Double, val y0: Double, val x1: Double, val y1: Double) {
        val w: Double get() = x1 - x0
        val h: Double get() = y1 - y0
        fun relative(parent: Box, anchor: DoubleArray?): Box {
            val ax = parent.x0 + (anchor?.let { it[0] * parent.w } ?: 0.0); val ay = parent.y0 + (anchor?.let { it[1] * parent.h } ?: 0.0)
            return Box(x0 - ax, y0 - ay, x0 - ax + w, y0 - ay + h)
        }
        fun placed(parent: Box, anchor: DoubleArray?): Box {
            val ax = parent.x0 + (anchor?.let { it[0] * parent.w } ?: 0.0); val ay = parent.y0 + (anchor?.let { it[1] * parent.h } ?: 0.0)
            return Box(ax + x0, ay + y0, ax + x0 + w, ay + y0 + h)
        }
        fun roundedEquals(b: Box): Boolean = r(x0) == r(b.x0) && r(x1) == r(b.x1) && r(y0) == r(b.y0) && r(y1) == r(b.y1)
        private fun r(v: Double) = Math.floor(v + 0.5)
        fun deltaIsZero(b: Box): Boolean {
            fun axis(s0: Double, s1: Double, t0: Double, t1: Double): Boolean {
                val scale = (t1 - t0) / (s1 - s0); val translate = (t0 + t1) / 2 - (s0 + s1) / 2
                return (scale.isNaN() || abs(scale - 1) <= 0.0001) && (translate.isNaN() || abs(translate) <= 0.01)
            }
            return axis(x0, x1, b.x0, b.x1) && axis(y0, y1, b.y0, b.y1)
        }
        val aspect: Double get() = if (h == 0.0) 1.0 else w / h
        companion object {
            fun mix(a: Box, b: Box, p: Double) = Box(a.x0 + (b.x0 - a.x0) * p, a.y0 + (b.y0 - a.y0) * p, a.x1 + (b.x1 - a.x1) * p, a.y1 + (b.y1 - a.y1) * p)
        }
    }

    // MARK: timing (a layout's progress 0 → 1)

    class Timing(o: Map<String, NNValue>? = null) {
        enum class Kind { INSTANT, EASED, SPRING }
        var kind = Kind.EASED
        var delay = 0.0; var duration = 0.45
        var bezier: DoubleArray? = doubleArrayOf(0.4, 0.0, 0.1, 1.0)
        var samples: DoubleArray? = null
        var stiffness = 100.0; var damping = 10.0; var mass = 1.0; var restDelta = 0.0005; var restSpeed = 0.002
        var fixed: Double? = null
        var end = 0.45; private set

        init {
            if (o != null) {
                delay = o["dl"]?.number ?: 0.0
                when (o["k"]?.string) {
                    "i" -> kind = Kind.INSTANT
                    "s" -> {
                        kind = Kind.SPRING
                        stiffness = o["st"]?.number ?: 100.0; damping = o["da"]?.number ?: 10.0; mass = o["ma"]?.number ?: 1.0
                        restDelta = o["rd"]?.number ?: 0.0005; restSpeed = o["rs"]?.number ?: 0.002; fixed = o["fx"]?.number
                    }
                    else -> {
                        duration = o["du"]?.number ?: 0.3
                        val e = o["e"]?.array?.mapNotNull { it.number }
                        bezier = if (e != null && e.size == 4) e.toDoubleArray() else null
                        samples = o["s"]?.array?.mapNotNull { it.number }?.toDoubleArray()
                    }
                }
                end = computeEnd()
            }
        }

        fun instant(): Timing { kind = Kind.INSTANT; end = computeEnd(); return this }

        private fun computeEnd(): Double = when (kind) {
            Kind.INSTANT -> delay
            Kind.EASED -> delay + duration
            Kind.SPRING -> fixed?.let { delay + it } ?: run {
                var t = 0.0
                while (t < 10) { t += 1.0 / 60; if (spring(t).second) break }
                delay + t
            }
        }

        fun progress(t: Double): Double {
            val local = t - delay
            if (local < 0) return 0.0
            return when (kind) {
                Kind.INSTANT -> 1.0
                Kind.EASED -> {
                    if (duration <= 0) return 1.0
                    val x = (local / duration).coerceIn(0.0, 1.0)
                    val b = bezier; val s = samples
                    if (b != null) cubicBezier(x, b)
                    else if (s != null && s.size > 1) { val f = x * (s.size - 1); val i = minOf(f.toInt(), s.size - 2); s[i] + (s[i + 1] - s[i]) * (f - i) }
                    else x
                }
                Kind.SPRING -> {
                    val f = fixed
                    if (f != null && local >= f) 1.0 else { val r = spring(local); if (r.second) 1.0 else r.first }
                }
            }
        }

        /** Motion's spring generator from 0 to 1 at rest (closed forms; done by its rest thresholds). */
        fun spring(t: Double): Pair<Double, Boolean> {
            val w0 = sqrt(stiffness / mass); val z = damping / (2 * sqrt(stiffness * mass))
            val x: Double; val v: Double
            if (z < 1) {
                val wd = w0 * sqrt(1 - z * z); val a = z * w0 / wd; val e = exp(-z * w0 * t)
                x = 1 - e * (a * sin(wd * t) + cos(wd * t))
                v = e * ((z * w0 * a + wd) * sin(wd * t))
            } else if (z == 1.0) {
                val e = exp(-w0 * t)
                x = 1 - e * (1 + w0 * t)
                v = e * w0 * w0 * t
            } else {
                val wo = w0 * sqrt(z * z - 1); val e = exp(-z * w0 * t); val ft = minOf(wo * t, 300.0)
                x = 1 - e * (z * w0 * sinh(ft) + wo * cosh(ft)) / wo
                v = e * (z * w0 * (z * w0 / wo) - wo) * sinh(ft)
            }
            if (fixed != null) return Pair(x, false)
            return Pair(x, abs(v) <= restSpeed && abs(1 - x) <= restDelta)
        }

        companion object {
            /** Motion's cubicBezier (binary subdivision on x). */
            fun cubicBezier(x: Double, b: DoubleArray): Double {
                if (b[0] == b[1] && b[2] == b[3]) return x
                fun at(t: Double, a1: Double, a2: Double) = (((1 - 3 * a2 + 3 * a1) * t + (3 * a2 - 6 * a1)) * t + 3 * a1) * t
                var lo = 0.0; var hi = 1.0; var t = 0.0
                for (i in 0 until 12) {
                    t = lo + (hi - lo) / 2
                    val cx = at(t, b[0], b[2]) - x
                    if (abs(cx) <= 0.0000001) break
                    if (cx > 0) hi = t else lo = t
                }
                return at(t, b[1], b[3])
            }
        }
    }

    class Arc(val strength: Double, val peak: Double, val direction: String?, val rotate: Double)


    fun map(b: Box, from: Box, to: Box): Box {
        val sx = if (from.w == 0.0) 1.0 else to.w / from.w; val sy = if (from.h == 0.0) 1.0 else to.h / from.h
        return Box(to.x0 + (b.x0 - from.x0) * sx, to.y0 + (b.y0 - from.y0) * sy, to.x0 + (b.x1 - from.x0) * sx, to.y0 + (b.y1 - from.y0) * sy)
    }

    fun positionOnly(mode: String?, snapshot: Box, layout: Box): Boolean =
        mode == "position" || (mode == "preserve-aspect" && abs(snapshot.aspect - layout.aspect) > 0.2)

    fun compress(lo: Double, hi: Double, p: Double): Double = if (p < lo) 0.0 else if (p > hi) 1.0 else (p - lo) / (hi - lo)
    /** Motion's circOut (the reversed circIn, 1 - sin(acos(p))). */
    fun circOut(p: Double): Double = sin(acos(1 - p))
}

/** One box's sampled projection for main: per sample (60 Hz from `startNanos`, or from the frame that first draws
 *  its commit's tracks: `clock`) scale x, scale y, translation x and y (px, from the laid-out box's top-left), an
 *  opacity factor and the corner radii to draw (rx, ry px; NaN: its own). `hideAfter`: a follower stays hidden once its
 *  lead settled. A track of no samples only hides (or shows) it. */
class NNLayoutTrack(@JvmField val startNanos: Long, @JvmField val count: Int, @JvmField val samples: FloatArray,
                    @JvmField val hideAfter: Boolean, @JvmField val fades: Boolean, @JvmField val rounds: Boolean,
                    @JvmField val clock: NNLayoutClock? = null) {
    companion object { const val STRIDE = 7 }

    /** Main: the track's start at frame `now` (`stamp`: a frame draws it, which pins a clock not pinned yet). */
    fun start(now: Long, stamp: Boolean): Long {
        val c = clock ?: return startNanos
        if (c.shownNanos == 0L) { if (!stamp) return now; c.shownNanos = now }
        return c.shownNanos
    }
}

/** A commit's tracks' start: the frame main first drew them at (0 until then). */
class NNLayoutClock { @Volatile @JvmField var shownNanos = 0L }

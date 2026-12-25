// Motion 12.42's drag math (framer-motion constraints / PanSession's velocity, motion-dom inertia + its boundary
// spring, useTransform's number maps) and what a drag draws over a box view: pure Kotlin (the JVM harness runs its
// vectors: android/tests/kotlin/DragMathTests.kt); iOS twin: DOM/NNDrag.swift. The gesture: dom/NNDrag.kt.

package dev.nextnative.dom

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.cosh
import kotlin.math.exp
import kotlin.math.sin
import kotlin.math.sinh
import kotlin.math.sqrt

/** A `$mv` entry: the value the shim last rendered, its root value's id, its steps, and for a useScroll value its
 *  source (dom/NNMotionScroll). */
class NNDragBinding(val shown: Double, val root: Int, val steps: List<NNMvStep>, val source: NNScrollSource? = null)

/** A step from a `$mv` root: useTransform's number map (Motion's interpolate: clamped unless `clamp` is false, each
 *  segment's easing sampled evenly or null; `unit` its output's: px, %, vw, vh, deg), or useSpring's (its value id;
 *  stiffness, damping, mass, restDelta, restSpeed). */
sealed class NNMvStep {
    class Map(val input: DoubleArray, val output: DoubleArray, val clamp: Boolean = true, val eases: List<DoubleArray?>? = null, val unit: String? = null) : NNMvStep()
    class Spring(val id: Int, val params: DoubleArray) : NNMvStep()
}

/** A useScroll value's source: its scroller's element id (0: the page), axis, a progress (else the offset), its
 *  target's element id (null: the scroller's content) and Motion's offset points (target fraction, px, container
 *  fraction, px). */
class NNScrollSource(val scroller: Int, val vertical: Boolean, val progress: Boolean, val target: Int?, val points: List<DoubleArray>)

/** What a drag draws over a box view now: samples (STRIDE: scale x, scale y, then translation x / y, the opacity
 *  difference and the rotation, CSS px and degrees) from `startNanos` at 60 Hz, held at the last; the view's pivot is
 *  its transform-origin (rotated, then scaled about it, then translated). */
class NNDragDrawn(val samples: FloatArray, val count: Int, val startNanos: Long) {
    /** Where JS stopped it (a yield read on the JS thread: NNDragTouches.drawn): drawn there until main applies the yield. */
    @Volatile var stopNanos = Long.MAX_VALUE
    fun at(nanos: Long, k: Int): Float {
        val f = ((minOf(nanos, stopNanos) - startNanos) / 1e9 * NNDrag.FPS).coerceAtLeast(0.0)
        val i = f.toInt().coerceAtMost(count - 1)
        val j = (i + 1).coerceAtMost(count - 1)
        val u = (f - i).toFloat().coerceIn(0f, 1f)
        return samples[i * STRIDE + k] + (samples[j * STRIDE + k] - samples[i * STRIDE + k]) * u
    }
    companion object { const val STRIDE = 6 }
    fun moving(nanos: Long) = stopNanos == Long.MAX_VALUE && (nanos - startNanos) / 1e9 * NNDrag.FPS < count - 1
}

/** Motion's drag math (framer-motion constraints / PanSession, motion-dom inertia + spring), as iOS's NNDrag. */
object NNDrag {
    const val FPS = 60.0

    /** applyConstraints: outside a bound, `elastic` of the way past it (none: at the bound). */
    fun constrain(v: Double, min: Double?, max: Double?, eMin: Double, eMax: Double, on: Boolean): Double {
        if (!on) return v
        if (min != null && v < min) return if (eMin != 0.0) min + (v - min) * eMin else min
        if (max != null && v > max) return if (eMax != 0.0) max + (v - max) * eMax else max
        return v
    }

    /** Motion's history at `now` (ms) from `h` (the down point, then the moves; x, y, t ms): PanSession samples the
     *  pointer every frame while it is down (updatePoint is a keep-alive frame callback from the first move), so its
     *  history is the down point, then a point per frame from the drag's start, each at the latest move: a resting finger
     *  adds points where it rests. Rebuilt at 60 Hz back from `now`, as far as getVelocity looks (100 ms and two frames);
     *  times relative to `now`, so the choice does not depend on the clock's magnitude (the frame 6 back is exactly
     *  100 ms old, not more: getVelocity's newest older point is 7 frames back, 116.7 ms). */
    fun frames(h: List<DoubleArray>, now: Double): List<DoubleArray> {
        if (h.size < 2) return h
        val f = 1000 / FPS
        val end = maxOf(now, h.last()[2])
        val start = h[1][2] - end
        val grid = ArrayList<DoubleArray>()
        var k = 0
        var i = h.size - 1
        while (k.toDouble() * f <= 100 + 2 * f && -k.toDouble() * f > start) {
            val t = -k.toDouble() * f
            while (i > 1 && h[i][2] - end > t) i--
            grid.add(doubleArrayOf(h[i][0], h[i][1], t))
            k++
        }
        return listOf(doubleArrayOf(h[0][0], h[0][1], h[0][2] - end), doubleArrayOf(h[1][0], h[1][1], start)) + grid.asReversed()
    }

    /** PanSession's getVelocity (px/s) over `h` (x, y, t ms). */
    /** Motion's autoScrollIfNeeded speed (CSS px this frame, `dt` ms) for a finger at `at` between a scroll container's
     *  shown edges `lo` and `hi`: within 50 px of one, towards it at up to 1.5 px/ms, squared up to the edge (null: in
     *  neither zone). ios NNDrag.autoScrollAmount. */
    fun autoScrollAmount(at: Double, lo: Double, hi: Double, dt: Double): Double? {
        fun speed(d: Double): Double { val i = minOf(1.0, 1 - d / 50); return 1.5 * i * i * dt }
        return if (at - lo < 50) -speed(at - lo) else if (hi - at < 50) speed(hi - at) else null
    }

    fun velocity(h: List<DoubleArray>): DoubleArray {
        if (h.size < 2) return doubleArrayOf(0.0, 0.0)
        val last = h.last()
        var i = h.size - 1
        var at = i
        while (i >= 0) {
            at = i
            if (last[2] - h[i][2] > 100) break
            i--
        }
        if (at == 0 && h.size > 2 && last[2] - h[0][2] > 200) at = 1
        val p = h[at]
        val dt = (last[2] - p[2]) / 1000
        if (dt == 0.0) return doubleArrayOf(0.0, 0.0)
        val vx = (last[0] - p[0]) / dt
        val vy = (last[1] - p[1]) / dt
        return doubleArrayOf(if (vx.isInfinite()) 0.0 else vx, if (vy.isInfinite()) 0.0 else vy)
    }

    /** A `$mv` value from its root through its steps in turn: useTransform's maps, and useSpring's through `spring`
     *  (its value now for an input; none: the input, as a spring at rest: dom/NNMotionScroll). */
    fun mapped(root: Double, steps: List<NNMvStep>, spring: ((Int, Double, DoubleArray) -> Double)? = null): Double {
        var v = root
        for (s in steps) v = when (s) {
            is NNMvStep.Map -> interpolate(s.input, s.output, v, s.clamp, s.eases)
            is NNMvStep.Spring -> spring?.invoke(s.id, v, s.params) ?: v
        }
        return v
    }

    /** Motion's interpolate (motion-dom) at `x` (descending stops reversed): the segment `x` is in (the first / last
     *  beyond them), its progress through the segment's easing (sampled at evenly spaced points; clamped to 0…1, as
     *  Motion's cubic Béziers saturate), clamped to the stops unless `clamp` is false. */
    fun interpolate(a: DoubleArray, b: DoubleArray, x: Double, clamp: Boolean = true, eases: List<DoubleArray?>? = null): Double {
        if (a.size == 2 && b[0] == b[1]) return b[1]
        if (a[0] > a[a.size - 1]) return interpolate(a.reversedArray(), b.reversedArray(), x, clamp, eases) // (Motion's)
        val v = if (clamp) x.coerceIn(a[0], a[a.size - 1]) else x
        if (a[0] == a[1] && v < a[0]) return b[0]
        var i = 0
        while (i < a.size - 2 && v >= a[i + 1]) i++
        var t = if (a[i + 1] == a[i]) 1.0 else (v - a[i]) / (a[i + 1] - a[i])
        val pts = eases?.getOrNull(i)
        if (pts != null && pts.size > 1) {
            val q = t.coerceIn(0.0, 1.0) * (pts.size - 1)
            val j = minOf(pts.size - 2, q.toInt())
            t = pts[j] + (pts[j + 1] - pts[j]) * (q - j)
        }
        return b[i] + (b[i + 1] - b[i]) * t
    }

    /** Motion's physics spring (mass 1), velocity px/s, t ms. */
    class Spring(private val origin: Double, private val target: Double, velocity: Double, stiffness: Double, damping: Double,
                 private val restDelta: Double, private val restSpeed: Double) {
        private val v0 = -velocity / 1000
        private val zeta = damping / (2 * sqrt(stiffness))
        private val w0 = sqrt(stiffness) / 1000
        var done = false
            private set
        fun next(t: Double): Double {
            val d0 = target - origin
            val x: Double
            val v: Double
            if (zeta < 1) {
                val wd = w0 * sqrt(1 - zeta * zeta)
                val a = (v0 + zeta * w0 * d0) / wd
                val env = exp(-zeta * w0 * t)
                x = target - env * (a * sin(wd * t) + d0 * cos(wd * t))
                v = env * ((zeta * w0 * a + d0 * wd) * sin(wd * t) + (zeta * w0 * d0 - a * wd) * cos(wd * t))
            } else if (zeta == 1.0) {
                val c = v0 + w0 * d0
                x = target - exp(-w0 * t) * (d0 + c * t)
                v = exp(-w0 * t) * (w0 * c * t - v0)
            } else {
                val wd = w0 * sqrt(zeta * zeta - 1)
                val env = exp(-zeta * w0 * t)
                val f = minOf(wd * t, 300.0)
                x = target - env * ((v0 + zeta * w0 * d0) * sinh(f) + wd * d0 * cosh(f)) / wd
                val p = (v0 + zeta * w0 * d0) / wd
                v = env * ((zeta * w0 * p - d0 * wd) * sinh(f) + (zeta * w0 * d0 - p * wd) * cosh(f))
            }
            done = abs(v * 1000) <= restSpeed && abs(target - x) <= restDelta
            return if (done) target else x
        }
    }

    /** Motion's inertia, t ms from the release. */
    class Inertia(origin: Double, velocity: Double, power: Double, private val tc: Double, private val k: Double, private val d: Double,
                  private val restDelta: Double, private val restSpeed: Double, private val min: Double?, private val max: Double?) {
        private val amplitude = power * velocity
        private val target = origin + amplitude
        private var boundaryT: Double? = null
        private var spring: Spring? = null
        var value = origin
            private set
        var done = false
            private set
        init { catchBoundary(0.0) }
        private fun out(v: Double) = (min != null && v < min) || (max != null && v > max)
        private fun nearest(v: Double): Double {
            if (min == null) return max!!
            if (max == null) return min
            return if (abs(min - v) < abs(max - v)) min else max
        }
        private fun latest(t: Double) = target - amplitude * exp(-t / tc)
        private fun friction(t: Double) {
            val delta = -amplitude * exp(-t / tc)
            done = abs(delta) <= restDelta
            value = if (done) target else target + delta
        }
        private fun catchBoundary(t: Double) {
            if (!out(value)) return
            boundaryT = t
            val prev = maxOf(t - 5, 0.0)
            val v = if (t - prev == 0.0) 0.0 else (value - latest(prev)) * 1000 / (t - prev)
            spring = Spring(value, nearest(value), v, k, d, restDelta, restSpeed)
        }
        fun next(t: Double): Double {
            var updated = false
            if (spring == null && boundaryT == null) { updated = true; friction(t); catchBoundary(t) }
            val bt = boundaryT
            val s = spring
            if (bt != null && t >= bt && s != null) { value = s.next(t - bt); done = s.done; return value }
            if (!updated) friction(t)
            return value
        }
    }

    /** One release axis sampled at 60 Hz until done (at most 10 s). */
    fun samples(g: Inertia): DoubleArray {
        val out = ArrayList<Double>()
        var i = 0
        while (true) {
            out.add(g.next(i * 1000 / FPS))
            if (g.done || i >= 600) break
            i++
        }
        return out.toDoubleArray()
    }

    /** What a spec's bindings draw for root values `value` (NNDragDrawn's samples): scale x / y and (last) the rotation's
     *  difference in degrees, about the transform-origin where the box's own matrix puts it (`over`), translation x / y
     *  (CSS px: now - shown) and the opacity difference; null when none of its roots moves. An x / y in % is of the box
     *  (`units`: its border box's width, height, then vw and vh in CSS px; the shim sends these units only from a
     *  scroll). */
    fun delta(bindings: Map<String, NNDragBinding>, spring: ((Int, Double, DoubleArray) -> Double)? = null, units: DoubleArray? = null, value: (Int) -> Double?): FloatArray? {
        var any = false
        val shown = HashMap<String, Double>()
        val now = HashMap<String, Double>()
        for ((k, b) in bindings) {
            shown[k] = b.shown
            val r = value(b.root)
            if (r == null) { now[k] = b.shown; continue }
            val basis = when ((b.steps.lastOrNull() as? NNMvStep.Map)?.unit) {
                "%" -> (units?.get(if (k == "x") 0 else 1) ?: 0.0) / 100
                "vw" -> (units?.get(2) ?: 0.0) / 100
                "vh" -> (units?.get(3) ?: 0.0) / 100
                else -> 1.0
            }
            now[k] = mapped(r, b.steps, spring) * basis; any = true
        }
        if (!any) return null
        fun ratio(k: String): Double { val s = shown[k] ?: 1.0; return if (s == 0.0) 1.0 else (now[k] ?: 1.0) / s }
        val sx = ratio("scale") * ratio("scaleX")
        val sy = ratio("scale") * ratio("scaleY")
        return floatArrayOf(sx.toFloat(), sy.toFloat(), ((now["x"] ?: 0.0) - (shown["x"] ?: 0.0)).toFloat(),
            ((now["y"] ?: 0.0) - (shown["y"] ?: 0.0)).toFloat(), ((now["opacity"] ?: 0.0) - (shown["opacity"] ?: 0.0)).toFloat(),
            ((now["rotate"] ?: 0.0) - (shown["rotate"] ?: 0.0)).toFloat())
    }

    /** The box's matrix `m` (android.graphics.Matrix's 9 values, px, from its top-left) with a drawn delta over it, in
     *  place: the rotation `turn` (degrees), then the scale `sx` / `sy`, about the transform-origin (`ox`, `oy`) where `m`
     *  puts it (a plain translation or rotation of the CSS included), then the translation `tx` / `ty`, inside `around` (the CSS `rotate` / `scale`
     *  properties' matrix, affine, CSS px of `d` px; `m` ends with it). NNAnimator; iOS NNDrag.delta. */
    fun over(m: FloatArray, turn: Float, sx: Float, sy: Float, tx: Float, ty: Float, ox: Float, oy: Float, around: FloatArray? = null, d: Float = 1f) {
        val a = around?.let { floatArrayOf(it[0], it[1], it[2] * d, it[3], it[4], it[5] * d) }
        if (a != null) multiply(inverse(a), m)
        val w = m[6] * ox + m[7] * oy + m[8]
        val px = (m[0] * ox + m[1] * oy + m[2]) / (if (w == 0f) 1f else w)
        val py = (m[3] * ox + m[4] * oy + m[5]) / (if (w == 0f) 1f else w)
        val c = cos(turn * PI / 180).toFloat()
        val s = sin(turn * PI / 180).toFloat()
        multiply(floatArrayOf(sx * c, -sx * s, px - sx * (c * px - s * py) + tx, sy * s, sy * c, py - sy * (s * px + c * py) + ty), m)
        if (a != null) multiply(a, m)
    }

    /** m = a · m (`a` affine). */
    private fun multiply(a: FloatArray, m: FloatArray) {
        for (i in 0 until 3) {
            val x = m[i]
            val y = m[3 + i]
            m[i] = a[0] * x + a[1] * y + a[2] * m[6 + i]
            m[3 + i] = a[3] * x + a[4] * y + a[5] * m[6 + i]
        }
    }

    private fun inverse(a: FloatArray): FloatArray {
        val k = 1 / (a[0] * a[4] - a[1] * a[3])
        return floatArrayOf(a[4] * k, -a[1] * k, (a[1] * a[5] - a[4] * a[2]) * k, -a[3] * k, a[0] * k, (a[3] * a[2] - a[0] * a[5]) * k)
    }

    /** Motion's scroll progress at offset `at` (resolveOffsets): each point's scroll offset (target edge − container
     *  edge: a fraction of the length plus px), evenly spaced progress between them, unclamped, then clamped to 0…1. */
    fun scrollProgress(points: List<DoubleArray>, at: Double, inset: Double, target: Double, port: Double): Double {
        if (points.size < 2) return 0.0
        val stops = DoubleArray(points.size) { inset + points[it][0] * target + points[it][1] - (points[it][2] * port + points[it][3]) }
        val p = interpolate(stops, DoubleArray(points.size) { it.toDouble() / (points.size - 1) }, at, clamp = false)
        return p.coerceIn(0.0, 1.0)
    }

    /** Spring `id` of `table` (stiffness, damping, mass, restDelta, restSpeed: `p`) heading for `input` from `t` s on
     *  (Motion's followValue); its value then. */
    fun follow(table: HashMap<Int, Follow>, id: Int, p: DoubleArray, input: Double, t: Double): Double {
        val s = table.getOrPut(id) { Follow(input, p) }
        s.head(input, t)
        return s.value(t)
    }

    /** useSpring's spring (motion-dom's closed form), restarted from where it is, with its velocity, when its target
     *  changes; times in seconds. */
    class Follow(x: Double, private val params: DoubleArray) {
        private val k = params[0]; private val c = params[1]; private val m = maxOf(params[2], 1e-6)
        private val restDelta = params[3]; private val restSpeed = params[4]
        private var from = x; private var to = x; private var v0 = 0.0; private var t0 = 0.0

        fun copy(): Follow = Follow(from, params).also { it.to = to; it.v0 = v0; it.t0 = t0 }
        fun head(target: Double, t: Double) {
            if (target == to) return
            val x = value(t)
            val v = if (resting(t)) 0.0 else velocity(t)
            from = x; v0 = v; to = target; t0 = t
        }
        fun value(t: Double) = if (resting(t)) to else position(t - t0)
        fun resting(t: Double) = (from == to && v0 == 0.0) || (abs(velocity(t)) <= restSpeed && abs(to - position(t - t0)) <= restDelta)
        private fun velocity(t: Double): Double { val h = 0.001; val u = maxOf(t - t0, 0.0); return (position(u + h) - position(u)) / h }
        private fun position(u: Double): Double {
            val d = to - from
            val w0 = sqrt(k / m)
            val z = c / (2 * sqrt(k * m))
            val v = -v0
            if (z < 1) {
                val wd = w0 * sqrt(1 - z * z)
                return to - exp(-z * w0 * u) * ((v + z * w0 * d) / wd * sin(wd * u) + d * cos(wd * u))
            }
            if (z == 1.0) return to - exp(-w0 * u) * (d + (v + w0 * d) * u)
            val wd = w0 * sqrt(z * z - 1)
            val f = minOf(wd * u, 300.0)
            return to - exp(-z * w0 * u) * ((v + z * w0 * d) * sinh(f) + wd * d * cosh(f)) / wd
        }
    }
}

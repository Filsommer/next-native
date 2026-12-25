// dom/NNDragMath.kt (Motion's drag: inertia + its boundary spring, PanSession's velocity, applyConstraints with
// dragElastic, useTransform's number maps, what a drag draws): Motion 12.42.2's own values (motion-dom's inertia run in
// node at 60 Hz:), the same vectors as ios/Tests/DOM's motion drag block.
import dev.nextnative.dom.NNDrag
import dev.nextnative.dom.NNDragBinding
import dev.nextnative.dom.NNDragDrawn
import dev.nextnative.dom.NNMvStep
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import kotlin.system.exitProcess

private var failures = 0
private fun check(ok: Boolean, message: () -> String) { if (!ok) { failures++; println("FAIL ${message()}") } }

fun main() {
    // inertia (origin, velocity px/s, bounds; drag's defaults power 0.8, timeConstant 750, restDelta 1, restSpeed 10):
    // sample count, the values at frames 5 / 15 / 30 / 60 and the last, from Motion
    class Case(val name: String, val origin: Double, val v: Double, val k: Double, val d: Double, val min: Double?, val max: Double?, val n: Int, val at: DoubleArray, val last: Double)
    for (c in listOf(
        Case("back", 150.0, 800.0, 200.0, 40.0, 0.0, 0.0, 55, doubleArrayOf(109.324949, 41.856616, 9.678717, 0.0), 0.0),
        Case("glide", 20.0, 500.0, 200.0, 40.0, null, null, 271, doubleArrayOf(62.064273, 133.387476, 214.633152, 314.561145), 420.0),
        Case("hit", 0.0, 600.0, 200.0, 40.0, -100.0, 100.0, 44, doubleArrayOf(50.477128, 113.46227, 103.554326, 100.0), 100.0),
        Case("stiff", 0.0, 600.0, 1e6, 1e7, -100.0, 100.0, 13, doubleArrayOf(50.477128, 100.0, 100.0, 100.0), 100.0),
    )) {
        val s = NNDrag.samples(NNDrag.Inertia(c.origin, c.v, 0.8, 750.0, c.k, c.d, 1.0, 10.0, c.min, c.max))
        val at = intArrayOf(5, 15, 30, 60).map { s[minOf(it, s.size - 1)] }
        check(s.size == c.n && at.indices.all { abs(at[it] - c.at[it]) < 1e-4 } && abs(s.last() - c.last) < 1e-6) {
            "inertia ${c.name}: ${s.size} samples (Motion ${c.n}), at ${at.joinToString()} (Motion ${c.at.joinToString()}), last ${s.last()}"
        }
    }
    // PanSession's getVelocity: over the newest 100 ms; the second point when the first is more than 200 ms old
    val h = listOf(0.0 to 0.0, 16.0 to 10.0, 33.0 to 25.0, 50.0 to 45.0, 66.0 to 70.0, 83.0 to 100.0, 100.0 to 130.0, 116.0 to 160.0).map { doubleArrayOf(0.0, it.second, it.first) }
    val v = NNDrag.velocity(h)
    check(abs(v[1] - 160 / 0.116) < 1e-6 && v[0] == 0.0) { "velocity ${v.joinToString()}" }
    val late = NNDrag.velocity(listOf(doubleArrayOf(0.0, 0.0, 0.0), doubleArrayOf(0.0, 50.0, 300.0), doubleArrayOf(0.0, 60.0, 316.0)))
    check(abs(late[1] - 625) < 1e-6) { "velocity after a pause ${late[1]}" }
    check(NNDrag.velocity(listOf(doubleArrayOf(0.0, 0.0, 0.0))).all { it == 0.0 }) { "velocity of one point" }
    // Motion's history is per frame while the finger is down (PanSession's keep-alive updatePoint): 3 moves of 30 px at
    // 32 ms, a 1 s rest, the lift: velocity 0 (Chrome 158: 'end off 90 v 0'; the moves alone: 900 px/s); a rest, then a
    // move of 30 px: over the rest's last frames (7: the 6th back is exactly 100 ms old), not over the rest; frame-rate
    // moves as before
    val flick = listOf(doubleArrayOf(0.0, 0.0, 0.0), doubleArrayOf(0.0, 30.0, 32.0), doubleArrayOf(0.0, 60.0, 64.0), doubleArrayOf(0.0, 90.0, 96.0))
    val rested = NNDrag.velocity(NNDrag.frames(flick, 1096.0))
    val moving = NNDrag.velocity(NNDrag.frames(flick, 96.0))
    check(rested[1] == 0.0 && rested[0] == 0.0 && abs(moving[1] - 937.5) < 1e-6) { "velocity after a 1 s rest ${rested.joinToString()} (0), at the last move ${moving[1]} (937.5)" }
    val resumed = NNDrag.velocity(NNDrag.frames(listOf(doubleArrayOf(0.0, 0.0, 0.0), doubleArrayOf(0.0, 30.0, 32.0), doubleArrayOf(0.0, 60.0, 1032.0)), 1032.0))
    check(abs(resumed[1] - 30 / 0.7 * 6) < 1e-6) { "velocity of a move after a rest ${resumed[1]} (257.14: 30 px over the rest's last 7 frames)" }
    val framed = NNDrag.velocity(NNDrag.frames(h, 116.0))
    check(abs(framed[1] - 160 / 0.116) < 1e-6 && abs(NNDrag.velocity(NNDrag.frames(listOf(doubleArrayOf(0.0, 0.0, 0.0), doubleArrayOf(0.0, 50.0, 300.0), doubleArrayOf(0.0, 60.0, 316.0)), 316.0))[1] - 625) < 1e-6) {
        "per-frame history of frame-rate moves ${framed[1]} (as the moves')"
    }
    // applyConstraints: elastic past the bound, at the bound without elasticity, unconstrained as is
    check(NNDrag.constrain(200.0, 0.0, 0.0, 0.2, 1.0, true) == 200.0 && NNDrag.constrain(-50.0, 0.0, 0.0, 0.2, 1.0, true) == -10.0
        && NNDrag.constrain(-50.0, 0.0, 0.0, 0.0, 0.0, true) == 0.0 && NNDrag.constrain(-50.0, 0.0, 0.0, 0.0, 0.0, false) == -50.0) { "constraints" }
    // useTransform's number maps (clamped), chained
    fun map(i: DoubleArray, o: DoubleArray, clamp: Boolean = true, eases: List<DoubleArray?>? = null) = NNMvStep.Map(i, o, clamp, eases)
    val fade = map(doubleArrayOf(0.0, 300.0), doubleArrayOf(1.0, 0.0))
    check(NNDrag.mapped(150.0, listOf(fade)) == 0.5 && NNDrag.mapped(-10.0, listOf(fade)) == 1.0 && NNDrag.mapped(400.0, listOf(fade)) == 0.0
        && NNDrag.mapped(150.0, listOf(fade, map(doubleArrayOf(0.0, 1.0), doubleArrayOf(0.0, 100.0)))) == 50.0) { "maps" }
    // what the drag draws: y 0 → 150 and scale 1 → 0.8875 (useTransform(y, [0, 400], [1, 0.7])); nothing once shown
    val scale = listOf(map(doubleArrayOf(0.0, 400.0), doubleArrayOf(1.0, 0.7)))
    val d = NNDrag.delta(mapOf("y" to NNDragBinding(0.0, 7, emptyList()), "scale" to NNDragBinding(1.0, 7, scale))) { if (it == 7) 150.0 else null }!!
    check(abs(d[0] - 0.8875f) < 1e-6 && abs(d[1] - 0.8875f) < 1e-6 && d[2] == 0f && abs(d[3] - 150f) < 1e-4 && d[4] == 0f) { "delta ${d.joinToString()}" }
    val shown = NNDrag.delta(mapOf("y" to NNDragBinding(150.0, 7, emptyList()), "scale" to NNDragBinding(0.8875, 7, scale))) { if (it == 7) 150.0 else null }!!
    check(abs(shown[0] - 1f) < 1e-6 && abs(shown[3]) < 1e-4) { "delta over shown values ${shown.joinToString()}" }
    check(NNDrag.delta(mapOf("opacity" to NNDragBinding(1.0, 8, listOf(fade)))) { null } == null) { "delta of values not driven" }
    // motion-scroll-ui-thread fix (the skeptic's must-fix 2, /scale; Chrome 157 + Motion 12.42.2 = the pre-merge build):
    // the drawn scale is about the transform-origin where the box's own matrix puts it. A 40 × 40 box at left 20,
    // origin 50 % 50 %: x: 100 (plain) + scale: s at s = 2 → left 100 (MAIN 200: about the untranslated origin);
    // x: p (200) beside a plain scale 1.5 → 210; x: p beside a plain rotate 45 → 240 - 20√2; drag y 150 shown, scale 1 → 0.9.
    fun left(base: FloatArray, sx: Float, tx: Float): Float {
        val m = base.copyOf()
        NNDrag.over(m, 0f, sx, sx, tx, 0f, 20f, 20f)
        return 20f + listOf(0f to 0f, 40f to 0f, 0f to 40f, 40f to 40f).minOf { (x, y) -> m[0] * x + m[1] * y + m[2] }
    }
    fun about(a: Float, b: Float, c: Float, e: Float) = floatArrayOf(a, b, 20f - a * 20f - b * 20f, c, e, 20f - c * 20f - e * 20f, 0f, 0f, 1f) // (linear part about the center)
    val r45 = (Math.sqrt(0.5)).toFloat()
    val lefts = listOf(left(floatArrayOf(1f, 0f, 100f, 0f, 1f, 0f, 0f, 0f, 1f), 2f, 0f), left(about(1.5f, 0f, 0f, 1.5f), 1f, 200f), left(about(r45, -r45, r45, r45), 1f, 200f))
    check(abs(lefts[0] - 100f) < 1e-3 && abs(lefts[1] - 210f) < 1e-3 && abs(lefts[2] - (240f - 20f * Math.sqrt(2.0).toFloat())) < 1e-3) { "drawn left edges ${lefts} (100, 210, ${240 - 20 * Math.sqrt(2.0)})" }
    // inside the CSS rotate / scale properties (Tailwind's rotate-45 / scale-150 classes; Chrome = the pre-merge build):
    // x: p (200) under `rotate: 45deg` moves along the rotated axis, under `scale: 1.5` by 1.5 × 200
    fun turned(base: FloatArray, sx: Float, tx: Float): Pair<Float, Float> {
        val m = base.copyOf()
        NNDrag.over(m, 0f, sx, 1f, tx, 0f, 20f, 20f, base)
        return (m[0] * 20 + m[1] * 20 + m[2]) to (m[3] * 20 + m[4] * 20 + m[5])
    }
    val (rx, ry) = turned(about(r45, -r45, r45, r45), 1f, 200f)
    val (zx, zy) = turned(about(1.5f, 0f, 0f, 1.5f), 2f, 200f)
    check(abs(rx - (20 + 200 * r45)) < 1e-2 && abs(ry - (20 + 200 * r45)) < 1e-2 && abs(zx - 320f) < 1e-2 && abs(zy - 20f) < 1e-2) { "x inside rotate / scale properties: ($rx, $ry) (161.4, 161.4), ($zx, $zy) (320, 20)" }
    val photo = floatArrayOf(1f, 0f, 0f, 0f, 1f, 150f, 0f, 0f, 1f).also { NNDrag.over(it, 0f, 0.9f, 0.9f, 0f, 10f, 20f, 20f) }
    check(abs(photo[4] - 0.9f) < 1e-6 && abs(photo[5] - (170f - 0.9f * 20f + 10f) ) < 1e-3) { "a dragged photo shown at y 150 scales about its own center (y 170): ${photo.joinToString()}" }

    // motion-scroll-ui-thread: Motion 12.42.2's own numbers,
    // the vectors of ios/Tests/DOM's motion-scroll-ui-thread block. interpolate: clamp false; an ease per segment (each
    // sampled at 33 points as the shim sends them); descending stops
    val unclamped = doubleArrayOf(-50.0, 50.0, 150.0).map { NNDrag.interpolate(doubleArrayOf(0.0, 100.0), doubleArrayOf(0.0, -50.0), it, clamp = false) }
    check(unclamped == listOf(25.0, -25.0, -75.0)) { "interpolate clamp false: $unclamped" }
    fun bezier(x1: Double, y1: Double, x2: Double, y2: Double): (Double) -> Double = { p ->
        fun at(t: Double, a: Double, b: Double) = ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t
        var lo = 0.0; var hi = 1.0; var t = p
        repeat(40) { if (at(t, x1, x2) > p) hi = t else lo = t; t = (lo + hi) / 2 }
        at(t, y1, y2)
    }
    val sampled = { f: (Double) -> Double -> DoubleArray(33) { f(it / 32.0) } }
    val eased = doubleArrayOf(25.0, 50.0, 75.0, 125.0, 150.0, 175.0).map {
        NNDrag.interpolate(doubleArrayOf(0.0, 100.0, 200.0), doubleArrayOf(0.0, 1.0, 0.0), it, eases = listOf(sampled(bezier(0.0, 0.0, 0.58, 1.0)), sampled(bezier(0.42, 0.0, 1.0, 1.0))))
    }
    val motionEased = listOf(0.378414, 0.684623, 0.906596, 0.906596, 0.684623, 0.378414)
    check(eased.indices.all { abs(eased[it] - motionEased[it]) < 2e-3 }) { "interpolate with easeOut / easeIn segments: $eased (Motion $motionEased)" }
    val desc = doubleArrayOf(0.25, -1.0, 2.0).map { NNDrag.interpolate(doubleArrayOf(1.0, 0.0), doubleArrayOf(0.0, 100.0), it) }
    check(desc == listOf(75.0, 100.0, 0.0)) { "interpolate descending stops: $desc" }
    // resolveOffsets: a 100 px target at 1500 of the page, a 778 px viewport: ["start end", "end start"] at 722 / 1600;
    // ["center center", "100px", 0.5] at 1161 / 1600 / 1161 (a progress clamped to 0–1)
    val startEnd = listOf(doubleArrayOf(0.0, 0.0, 1.0, 0.0), doubleArrayOf(1.0, 0.0, 0.0, 0.0))
    val pr = doubleArrayOf(500.0, 1111.0, 1700.0).map { NNDrag.scrollProgress(startEnd, it, 1500.0, 100.0, 778.0) }
    check(pr[0] == 0.0 && abs(pr[1] - (1111.0 - 722) / 878) < 1e-12 && pr[2] == 1.0) { "scroll progress through a target: $pr" }
    val three = listOf(doubleArrayOf(0.5, 0.0, 0.5, 0.0), doubleArrayOf(0.0, 100.0, 0.0, 0.0), doubleArrayOf(0.5, 0.0, 0.5, 0.0))
    check(abs(NNDrag.scrollProgress(three, 1380.5, 1500.0, 100.0, 778.0) - 0.25) < 1e-12) { "three points (1161, 1600, 1161)" }
    check(NNDrag.scrollProgress(listOf(doubleArrayOf(0.0, 0.0, 0.0, 0.0), doubleArrayOf(1.0, 0.0, 1.0, 0.0)), 0.0, 0.0, 778.0, 778.0) == 1.0) { "nothing to scroll: progress 1" }
    // followValue's spring (stiffness 100, damping 30): 0 → 1, retargeted to 2 at 100 ms with its velocity
    val springs = HashMap<Int, NNDrag.Follow>()
    val p = doubleArrayOf(100.0, 30.0, 1.0, 0.001, 0.01)
    NNDrag.follow(springs, 1, p, 0.0, 0.0)
    NNDrag.follow(springs, 1, p, 1.0, 0.0)
    val early = doubleArrayOf(0.05, 0.1).map { springs[1]!!.value(it) }
    check(abs(early[0] - 0.078867) < 1e-3 && abs(early[1] - 0.213354) < 1e-3) { "spring 0 → 1 at 50 / 100 ms: $early (Motion 0.078867, 0.213354)" }
    NNDrag.follow(springs, 1, p, 2.0, 0.1)
    val after = doubleArrayOf(0.15, 0.3, 0.6).map { springs[1]!!.value(it) }
    val motionAfter = listOf(0.422053, 1.083322, 1.708243)
    check(after.indices.all { abs(after[it] - motionAfter[it]) < 2e-3 }) { "spring retargeted to 2 at 100 ms: $after (Motion $motionAfter)" }
    check(springs[1]!!.value(2.2) == 2.0 && springs[1]!!.resting(2.2)) { "the spring rests at its target (Motion: 2.0 s)" }
    check(NNDrag.mapped(0.5, listOf(NNMvStep.Spring(1, p), map(doubleArrayOf(0.0, 2.0), doubleArrayOf(0.0, 100.0)))) { _, input, _ -> input * 2 } == 50.0) { "a spring step in a chain" }
    // motion-scroll-units-rotate: the vectors of ios/Tests/DOM's block. At 800 px of [0, 1000]: -40 % of a 90 px box, 16 vw /
    // 16 vh of 402 × 874, a badge 72° and 1.8; a drag's rotate (useTransform(x, [-200, 200], [-30, 30])) shown at x 50 /
    // 7.5°, the finger at 100: 7.5° more, about the origin where the CSS puts it
    val range = doubleArrayOf(0.0, 1000.0)
    fun unit(o: DoubleArray, u: String?) = listOf(NNMvStep.Map(range, o, unit = u))
    val units = doubleArrayOf(402.0, 90.0, 402.0, 874.0)
    val u = NNDrag.delta(mapOf("y" to NNDragBinding(0.0, 9, unit(doubleArrayOf(0.0, -50.0), "%"))), units = units) { if (it == 9) 800.0 else null }!!
    val vv = NNDrag.delta(mapOf("x" to NNDragBinding(0.0, 9, unit(doubleArrayOf(0.0, 20.0), "vw")), "y" to NNDragBinding(0.0, 9, unit(doubleArrayOf(0.0, 20.0), "vh"))), units = units) { if (it == 9) 800.0 else null }!!
    check(abs(u[3] + 36f) < 1e-4 && abs(vv[2] - 64.32f) < 1e-4 && abs(vv[3] - 139.84f) < 1e-3) { "units: ${u[3]} (-36), ${vv[2]} / ${vv[3]} (64.32 / 139.84)" }
    val badge = NNDrag.delta(mapOf("rotate" to NNDragBinding(0.0, 9, unit(doubleArrayOf(0.0, 90.0), null)), "scale" to NNDragBinding(1.0, 9, unit(doubleArrayOf(1.0, 2.0), null)))) { if (it == 9) 800.0 else null }!!
    check(badge.size == NNDragDrawn.STRIDE && abs(badge[5] - 72f) < 1e-4 && abs(badge[0] - 1.8f) < 1e-6 && badge[2] == 0f && badge[3] == 0f) { "a rotating badge: ${badge.joinToString()}" }
    val tilt = NNDrag.delta(mapOf("x" to NNDragBinding(50.0, 7, emptyList()), "rotate" to NNDragBinding(7.5, 7, listOf(map(doubleArrayOf(-200.0, 200.0), doubleArrayOf(-30.0, 30.0)))))) { if (it == 7) 100.0 else null }!!
    val r = (7.5 * Math.PI / 180).toFloat()
    val turnedBy = floatArrayOf(cos(r), -sin(r), 70f - 20f * cos(r) + 20f * sin(r), sin(r), cos(r), 20f - 20f * sin(r) - 20f * cos(r), 0f, 0f, 1f) // (the CSS: translateX(50px) rotate(7.5deg) about 20, 20)
    NNDrag.over(turnedBy, tilt[5], tilt[0], tilt[1], tilt[2], tilt[3], 20f, 20f)
    check(abs(tilt[5] - 7.5f) < 1e-5 && abs(turnedBy[0] - cos(2 * r)) < 1e-5 && abs(turnedBy[3] - sin(2 * r)) < 1e-5 && abs(turnedBy[0] * 20 + turnedBy[1] * 20 + turnedBy[2] - 120f) < 1e-3 && abs(turnedBy[3] * 20 + turnedBy[4] * 20 + turnedBy[5] - 20f) < 1e-3) { "a drag's rotate over shown values: ${turnedBy.joinToString()}" }
    if (failures > 0) { println("$failures drag math failure(s)"); exitProcess(1) }
    println("drag math: all passed")
}

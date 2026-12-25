// dom/NNLayoutMath.kt (Motion's layout projection: boxes, a layout's progress): the vectors of ios/Tests/DOM's motion
// layout block (NNLayoutProjection.Timing, Box), so both twins mix and time a layout animation alike.
import dev.nextnative.dom.NNLayoutMath
import dev.nextnative.model.NNValue
import kotlin.math.abs
import kotlin.system.exitProcess

private var failures = 0
private fun check(ok: Boolean, message: () -> String) { if (!ok) { failures++; println("FAIL ${message()}") } }

fun main() {
    val n = { v: Double -> NNValue.Number(v) }
    // spring 500/25 from rest (Motion's default translation spring): 0.3-0.5 at 50 ms, overshoot at 200 ms, rests by its thresholds
    val spring = NNLayoutMath.Timing(mapOf("k" to NNValue.Str("s"), "st" to n(500.0), "da" to n(25.0), "ma" to n(1.0), "rd" to n(0.0005), "rs" to n(0.002)))
    val s1 = spring.progress(0.05); val s2 = spring.progress(0.2)
    check(s1 > 0.3 && s1 < 0.5 && s2 > 1 && spring.progress(spring.end) == 1.0 && spring.end > 0.4 && spring.end < 1.2) { "layout spring 500/25: $s1 at 50 ms, $s2 at 200 ms, rests at ${spring.end} s" }
    // the twins' exact values (ios/Tests/DOM checks the same)
    check(abs(s1 - 0.390087) < 1e-5 && abs(s2 - 1.098963) < 1e-5) { "layout spring values: $s1 $s2" }
    // a duration/bounce spring ends at its duration; Motion's default layout ease, 0.45 s [0.4, 0, 0.1, 1]
    val fixed = NNLayoutMath.Timing(mapOf("k" to NNValue.Str("s"), "st" to n(351.78), "da" to n(28.13), "ma" to n(1.0), "fx" to n(0.5)))
    check(fixed.end == 0.5 && fixed.progress(0.5) == 1.0 && fixed.progress(0.25) != 1.0) { "duration spring: end ${fixed.end}" }
    val ease = NNLayoutMath.Timing(mapOf("k" to NNValue.Str("e"), "du" to n(0.45), "e" to NNValue.Arr(listOf(0.4, 0.0, 0.1, 1.0).map(n)), "dl" to n(0.1)))
    check(ease.progress(0.05) == 0.0 && abs(ease.progress(0.1 + 0.225) - 0.824382) < 1e-5 && ease.end == 0.55) { "layout ease: ${ease.progress(0.325)} at half, end ${ease.end}" }
    // boxes: relative to a parent's top-left / anchor, placed back; delta zero within Motion's precision
    val parent = NNLayoutMath.Box(10.0, 20.0, 110.0, 220.0)
    val child = NNLayoutMath.Box(30.0, 50.0, 60.0, 90.0)
    val rel = child.relative(parent, null)
    check(rel == NNLayoutMath.Box(20.0, 30.0, 50.0, 70.0) && rel.placed(parent, null) == child) { "relative box: $rel" }
    check(child.relative(parent, doubleArrayOf(0.5, 0.5)) == NNLayoutMath.Box(-30.0, -70.0, 0.0, -30.0)) { "anchored relative box" }
    check(child.deltaIsZero(NNLayoutMath.Box(30.005, 50.0, 60.005, 90.0)) && !child.deltaIsZero(NNLayoutMath.Box(30.1, 50.0, 60.1, 90.0))) { "delta zero within 0.01 px" }
    check(NNLayoutMath.map(child, parent, NNLayoutMath.Box(10.0, 20.0, 210.0, 220.0)) == NNLayoutMath.Box(50.0, 50.0, 110.0, 90.0)) { "map" }
    check(abs(NNLayoutMath.circOut(NNLayoutMath.compress(0.0, 0.5, 0.25)) - 0.866) < 0.001) { "crossfade in at 25 %" }
    // a commit that starts a layout animation: its tracks start with the frame main first draws them at (Motion's first
    // frame shows progress 0), not when nn-core sampled them (MAIN: startNanos, the flush's time: Halo's photo view
    // drawn partway into its spring); every track of that commit reads the one pinned start
    val clock = dev.nextnative.dom.NNLayoutClock()
    val a = dev.nextnative.dom.NNLayoutTrack(1_000L, 30, FloatArray(31 * 7), false, false, false, clock)
    val b = dev.nextnative.dom.NNLayoutTrack(1_000L, 30, FloatArray(31 * 7), true, false, false, clock)
    val plain = dev.nextnative.dom.NNLayoutTrack(1_000L, 30, FloatArray(31 * 7), false, false, false)
    val mounted = a.start(40_000_000L, stamp = false) // the mount's own step, before any frame: its first sample
    val first = a.start(48_000_000L, stamp = true)
    check(mounted == 40_000_000L && first == 48_000_000L && b.start(64_000_000L, stamp = true) == 48_000_000L && clock.shownNanos == 48_000_000L && plain.start(48_000_000L, true) == 1_000L) {
        "late tracks: mounted $mounted, first frame $first, the other track ${b.start(64_000_000L, true)}, plain ${plain.start(48_000_000L, true)}"
    }
    println(if (failures == 0) "LayoutMath: all checks passed" else "LayoutMath: $failures failed")
    // ipad-split-column-slide: the content column beside a layout's sidebar (ios/Tests/DOM "iscs", the same cases at 1032x1376)
    fun column(content: FloatArray, vararg boxes: Pair<FloatArray, Boolean>) = NNLayoutMath.columnEdges(content, 1032f, 1376f, boxes.toList())?.toList()
    val side = floatArrayOf(0f, 0f, 280f, 1376f) to true
    val columns = listOf(column(floatArrayOf(280f, 0f, 752f, 710f), side), column(floatArrayOf(400f, 0f, 500f, 710f), side), // (a centred page: the whole column)
        column(floatArrayOf(266f, 0f, 500f, 710f)), column(floatArrayOf(266f, 0f, 500f, 710f), floatArrayOf(960f, 1300f, 56f, 56f) to true), // (none, a floating button)
        column(floatArrayOf(232f, 88f, 568f, 900f), floatArrayOf(16f, 88f, 200f, 600f) to false, floatArrayOf(816f, 88f, 200f, 600f) to false), // (both sides, in flow)
        column(floatArrayOf(16f, 72f, 1000f, 900f), floatArrayOf(0f, 0f, 1032f, 56f) to false)) // (a header above)
    check(columns == listOf(listOf(280f, 1032f), listOf(280f, 1032f), null, null, listOf(216f, 816f), null)) { "content columns $columns" }
    // nested-slide-clip: the band a segment's slide moves in, between the layouts' boxes above and below it (ios/Tests/DOM
    // "nsc", the same cases at 402x874): a header, a footer, nothing, a short page, a floating button and a sidebar, a sticky
    // header over scrolled content, a header and a tab bar, a header scrolled away
    fun band(content: FloatArray, vararg boxes: FloatArray) = NNLayoutMath.bandEdges(content, 874f, 0f, 402f, boxes.toList())?.toList()
    val bands = listOf(band(floatArrayOf(0f, 100f, 402f, 1500f), floatArrayOf(0f, 0f, 402f, 100f)), band(floatArrayOf(0f, 0f, 402f, 700f), floatArrayOf(0f, 780f, 402f, 94f)),
        band(floatArrayOf(0f, 0f, 402f, 2000f)), band(floatArrayOf(0f, 100f, 402f, 200f), floatArrayOf(0f, 0f, 402f, 100f)),
        band(floatArrayOf(0f, 0f, 402f, 900f), floatArrayOf(330f, 790f, 56f, 56f), floatArrayOf(0f, 0f, 100f, 874f)),
        band(floatArrayOf(0f, -500f, 402f, 2000f), floatArrayOf(0f, 0f, 402f, 100f)),
        band(floatArrayOf(0f, 100f, 402f, 2000f), floatArrayOf(0f, 0f, 402f, 100f), floatArrayOf(0f, 791f, 402f, 83f)),
        band(floatArrayOf(0f, -200f, 402f, 2000f), floatArrayOf(0f, -300f, 402f, 100f)))
    check(bands == listOf(listOf(100f, 874f), listOf(0f, 780f), null, listOf(100f, 874f), null, listOf(100f, 874f), listOf(100f, 791f), null)) { "slide bands $bands" }
    if (failures > 0) exitProcess(1)
}

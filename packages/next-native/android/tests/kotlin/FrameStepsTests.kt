// model/NNFrameSteps (render/NNCarousel's clock: Embla's fixed 1/60 s steps) over the vectors of ios/Tests/DOM's
// frame-steps block: one second of frames gives 60 steps (+ the first frame's 2) at any refresh rate, as Embla in Chrome.
import dev.nextnative.model.NNFrameSteps
import kotlin.math.abs
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checked = 0
private fun check(ok: Boolean, message: () -> String) { checked++; if (!ok) failures.add(message()) }

/** One second of frames at `hz` (frame k at k/hz s, `jitter` ns early/late alternately): the steps and the time drift moves by. */
private fun second(hz: Int, jitter: Long = 0): Pair<Int, Double> {
    val c = NNFrameSteps()
    val t0 = 5_000_000_000_000L
    var steps = 0; var moved = 0.0
    for (k in 0..hz) {
        val a0 = c.alpha
        val n = c.frame(t0 + k * 1_000_000_000L / hz + if (k in 1 until hz) (if (k % 2 == 0) jitter else -jitter) else 0)
        steps += n; moved += n + c.alpha - a0
    }
    return steps to moved
}

fun main() {
    for (hz in listOf(60, 90, 120, 144)) {
        val (steps, moved) = second(hz)
        check(steps == 62 && abs(moved - 62) < 1e-6) { "$hz Hz for 1 s: $steps steps, drift $moved (want 62: the first frame's 2, as Embla's, + 60)" }
    }
    val (jSteps, jMoved) = second(120, 300_000)
    check(jSteps == 62 && abs(jMoved - 62) < 1e-6) { "120 Hz ± 0.3 ms for 1 s: $jSteps steps, drift $jMoved" }
    run {
        val c = NNFrameSteps()
        c.frame(0); val stalled = c.frame(500_000_000L)
        check(stalled == 4) { "a 0.5 s stall: $stalled steps (at most 4)" }
        val half = c.frame(500_000_000L + 8_333_333L)
        check(half == 0 && abs(c.alpha - 0.5) < 1e-3) { "half a step: $half steps, alpha ${c.alpha}" }
    }
    println("frame steps: $checked checks, ${failures.size} failures")
    for (f in failures) println("FAIL: $f")
    if (failures.isNotEmpty()) exitProcess(1)
}

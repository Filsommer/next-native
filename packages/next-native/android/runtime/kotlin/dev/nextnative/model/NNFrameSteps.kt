// Embla's clock (8.6 Animations): its engine updates in fixed 1/60 s steps, as many as the frames' time adds up to, so
// a 120 Hz display gets one every second frame and `duration`/`speed` mean per second what they mean in Chrome; it
// renders between the last two updates at the remainder (`alpha`). A frame steps at most 4 (a stalled frame does not
// jump); the first frame steps twice, as Embla's animate. render/NNCarousel's Choreographer frames. Swift twin: Model/NNFrameSteps.swift.
package dev.nextnative.model

import kotlin.math.max
import kotlin.math.min

class NNFrameSteps {
    /** How far (in steps) the time since the last whole step runs into the next one, 0..<1. */
    var alpha = 0.0
        private set
    private var last = -1L

    /** The whole steps due at a frame at `nanos` (a monotonic clock). */
    fun frame(nanos: Long): Int {
        if (last < 0) { last = nanos; alpha = 0.0; return 2 }
        val a = alpha + min(max(0L, nanos - last) * 60 / 1e9, 4.0)
        last = nanos
        val n = (a + 1e-6).toInt() // two 8.333 ms frames make one step, whatever the float rounding
        alpha = max(0.0, a - n)
        return n
    }
}

// The test input of the level meter's capture (js/NNRecorder.kt NNAudioCapture), the twin of iOS's NNTestTone
// (JS/Web/iOS/NNRecorder.swift): debuggable builds only (MainActivity), where an emulator's microphone records silence.
// Spec `tone[:<Hz>][,ramp[:<s>]][,repeat]` (`--es NNTestAudio tone:440,ramp:2,repeat`): a sine (default 1 kHz) at
// amplitude 0.8; `ramp` raises it from 0 over <s> seconds (default 3), then holds; `repeat` starts the ramp again every
// <s> seconds (a rising, dropping level: the bars of a waveform move). `--ez NNTestMicTone true` = `tone:1000,ramp:3`.
// Numbers are plain decimals (ASCII digits, optionally `.` and digits: no sign, exponent, hex or suffix); spaces around
// the spec and its comma-separated parts are ignored, no other character (a tab, a newline). Anything else: null (the
// microphone). iOS parses with the same rules. Any thread.
package dev.nextnative.model

class NNTestTone(val hz: Double, val ramp: Double, val repeat: Boolean) {
    /** Sample [n] at [rate] Hz. */
    fun sample(n: Long, rate: Int): Float {
        val t = n.toDouble() / rate
        val level = if (ramp <= 0) 1.0 else if (repeat) (t % ramp) / ramp else minOf(1.0, t / ramp)
        return (0.8 * level * Math.sin(2 * Math.PI * hz * t)).toFloat()
    }

    companion object {
        fun parse(spec: String?): NNTestTone? {
            val parts = spec?.trim(' ')?.split(",")?.map { it.trim(' ') } ?: return null
            val head = parts[0].split(":")
            if (head[0] != "tone" || head.size > 2) return null
            val hz = if (head.size == 2) number(head[1])?.takeIf { it > 0 && it < 24000 } ?: return null else 1000.0
            var ramp = 0.0; var repeat = false
            for (p in parts.drop(1)) {
                val kv = p.split(":")
                when {
                    kv[0] == "ramp" && kv.size == 1 -> ramp = 3.0
                    kv[0] == "ramp" && kv.size == 2 -> ramp = number(kv[1])?.takeIf { it > 0 && it.isFinite() } ?: return null
                    p == "repeat" -> repeat = true
                    else -> return null
                }
            }
            return NNTestTone(hz, ramp, repeat && ramp > 0)
        }

        private val decimal = Regex("[0-9]+(\\.[0-9]+)?")
        private fun number(s: String) = if (decimal.matches(s)) s.toDouble() else null
    }
}

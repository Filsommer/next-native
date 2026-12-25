// MediaRecorder's audioBitsPerSecond (the page's number, as text) as both Android encoders get it: 128,000 when it is
// not a whole number, clamped to 32,000-256,000 as iOS (NNRecorder.settings: AVAudioRecorder's AAC range). The
// framework MediaRecorder threw on -1 in setAudioEncodingBitRate (NotReadableError; twin-small-leftovers). Any thread.
package dev.nextnative.model

object NNAudioBitRate {
    fun of(arg: String): Int = (arg.toIntOrNull() ?: 128000).coerceIn(32000, 256000)
}

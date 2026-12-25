// model/NNAudioBitRate.kt: the bits per second both Android recorders get (the framework MediaRecorder and NNAacWriter),
// the vectors of ios/Tests/DOM's microphone-native-recorder fix block (NNRecorder.settings) plus -1, 0 and non-numbers.
// MAIN: the framework path passed the page's number raw (-1: NotReadableError).
import dev.nextnative.model.NNAudioBitRate
import kotlin.system.exitProcess

fun main() {
    val asked = listOf("8000", "16000", "24000", "32000", "64000", "256000", "510000", "-1", "0", "", "x", "128000.5")
    val want = listOf(32000, 32000, 32000, 32000, 64000, 256000, 256000, 32000, 32000, 128000, 128000, 128000)
    val got = asked.map { NNAudioBitRate.of(it) }
    if (got != want) { println("FAIL audioBitsPerSecond $asked -> $got, want $want"); exitProcess(1) }
    println("audio bit rate: ${asked.size} values clamped as iOS")
}

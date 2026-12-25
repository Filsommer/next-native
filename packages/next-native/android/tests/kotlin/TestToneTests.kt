// model/NNTestTone.kt: the level meter's test input (debuggable builds' `--es NNTestAudio <spec>`), the vectors of
// ios/Tests/DOM's juno-waveform-test-tone block (NNTestTone): parsed specs, refused ones, samples (the repeating ramp
// drops at its period; `tone:1000,ramp:3` = the earlier NNTestMicTone signal).
import dev.nextnative.model.NNTestTone
import kotlin.system.exitProcess

fun main() {
    var fail = 0
    fun check(ok: Boolean, what: String) { if (!ok) { println("FAIL $what"); fail++ } }
    val good = listOf("tone" to Triple(1000.0, 0.0, false), "tone:440,ramp" to Triple(440.0, 3.0, false),
        "tone:440,ramp:2,repeat" to Triple(440.0, 2.0, true), " tone:440 , ramp:2.5 , repeat " to Triple(440.0, 2.5, true),
        "tone,repeat" to Triple(1000.0, 0.0, false))
    for ((spec, want) in good) {
        val t = NNTestTone.parse(spec)
        check(t != null && Triple(t.hz, t.ramp, t.repeat) == want, "parse '$spec' -> ${t?.let { Triple(it.hz, it.ramp, it.repeat) }}, want $want")
    }
    val bad = listOf("", "tone:", "tone:0", "tone:x", "tone:30000", "beep", "tone:440,ramp:0", "tone:440,ramp:-1",
        "tone:440,loud", "tone:440:3", "tone:440,ramp:2:3", "tone,", "tone:nan", "tone: 440", "tone:440d", "tone:440f", "tone:440,ramp: 2", "tone:440,ramp:2d", "tone\n", "tone\t",
        "tone:1e3", "tone:0x1p3", "tone:.5", "tone:440.")
    for (spec in bad) check(NNTestTone.parse(spec) == null, "parse '$spec' -> not null")
    check(NNTestTone.parse(null) == null, "parse null")
    fun near(spec: String, n: List<Long>, want: List<Double>) {
        val t = NNTestTone.parse(spec)!!
        val got = n.map { t.sample(it, 48000).toDouble() }
        check(got.zip(want).all { (a, b) -> Math.abs(a - b) < 1e-5 }, "samples '$spec' $n -> $got, want $want")
    }
    near("tone:440,ramp:2,repeat", listOf(50000, 95011, 96011), listOf(0.360844, -0.318246, 0.000054))
    near("tone:1000,ramp:3", listOf(50000, 95011, 200003), listOf(-0.240563, 0.321328, -0.793156))
    near("tone", listOf(7, 200003), listOf(0.634683, -0.793156))
    val old = NNTestTone.parse("tone:1000,ramp:3")!!
    check((0L until 200000L step 997).all { k -> Math.abs(old.sample(k, 48000) - (0.8 * minOf(1.0, k / 144000.0) * Math.sin(2 * Math.PI * 1000 * k / 48000)).toFloat()) < 1e-5 },
        "tone:1000,ramp:3 differs from the NNTestMicTone signal")
    if (fail > 0) exitProcess(1)
    println("test tone: ${good.size} specs, ${bad.size + 1} refused, samples as iOS")
}

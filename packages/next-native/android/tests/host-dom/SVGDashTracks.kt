// svg-stroke-animation's hand-over through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's
// svg-stroke-animation block (its own-value and group cases). A shape's stroke-dashoffset animation handed over at the
// shape's own value (a to-only draw-in from its own offset, a marching dash from 0, a delay without backwards fill) gives
// the svg a new drawing signature although its restyle gives the same style (iOS skipped the svg's sync there: nothing
// played); a group's animation, which its shapes inherit, is not handed over (the drawing plays shapes' own tracks only)
// and runs frame by frame. (The svg is 0 × 0: its drawing is never built, android.graphics is a stub on the host JVM;
// it is styled, animated and its signature computed all the same.) Usage: java … SVGDashTracksKt (yoga-fixtures/run.sh compiles it with the runtime).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNLayoutAnimations
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.math.abs
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    fun anim(name: String, d: Double, delay: Double, n: String, fill: String, timing: String = "linear") =
        """"animationName": ["$name"], "animationDuration": [$d], "animationTimingFunction": ["$timing"], "animationDelay": [$delay], "animationIterationCount": [$n], "animationDirection": ["normal"], "animationFillMode": ["$fill"], "animationPlayState": ["running"]"""
    val table = NNStyleTable("""
    {"v": 1, "rem": 16, "inherited": ["strokeDasharray", "strokeDashoffset"], "tags": {"html": [[0, "", {"display": "block"}]], "body": [[0, "", {"display": "block"}]], "svg": [[0, "", {"display": "block"}]]},
     "classes": {
       "svg-ring": [[1, "", {${anim("dashring", 1.4, 0.3, "1", "both")}}]],
       "svg-ring-own": [[2, "", {"strokeDashoffset": 100, ${anim("dashto", 1.0, 0.0, "1", "forwards", "ease-out")}}]],
       "svg-march": [[3, "", {${anim("dashmarch", 1.0, 0.0, "\"infinite\"", "none")}}]],
       "svg-late": [[4, "", {"strokeDashoffset": 100, ${anim("dashto", 1.0, 0.5, "1", "none")}}]]},
     "keyframes": {"dashring": [[0, {"strokeDashoffset": 100}]], "dashto": [[1, {"strokeDashoffset": 0}]], "dashmarch": [[1, {"strokeDashoffset": -10}]]}}
    """.toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    var clock = 1000.0
    NNLayoutAnimations.testClock = clock
    fun frame(dt: Double) { clock += dt; NNLayoutAnimations.testClock = clock; d.layoutAnimations.tick(clock); flush() }
    var failures = 0
    fun check(ok: Boolean, message: () -> String) { if (!ok) { failures++; println("FAIL ${message()}") } }
    fun el(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
    }
    fun circle(cls: String) = el("circle", mapOf("className" to NNValue.Str(cls), "cx" to NNValue.Number(21.0), "cy" to NNValue.Number(21.0),
        "r" to NNValue.Number(15.915), "fill" to NNValue.Str("none"), "stroke" to NNValue.Str("#000000"), "strokeWidth" to NNValue.Number(4.5),
        "strokeDasharray" to NNValue.Str("100 100")))
    fun svg(kid: NNElement): NNElement {
        val s = el("svg", mapOf("width" to NNValue.Number(0.0), "height" to NNValue.Number(0.0)), listOf(kid))
        d.setRoot(el("html", kids = listOf(el("body", kids = listOf(s))))); flush()
        return s
    }
    for (cls in listOf("svg-ring-own", "svg-march", "svg-late")) {
        val c = circle(cls)
        val s = svg(c)
        val own = c.style?.get(NNProp.strokeDashoffset)
        val before = s.box?.svgSignature
        frame(0.0)
        check(c.svgDashTrack != null && s.box?.svgSignature != null && s.box?.svgSignature != before && c.style?.get(NNProp.strokeDashoffset) == own) {
            "$cls: handed over at its own value, the svg draws again with the track: track ${c.svgDashTrack != null}, signature changed ${s.box?.svgSignature != before}"
        }
    }
    val ring = circle("")
    val g = el("g", mapOf("className" to NNValue.Str("svg-ring")), listOf(ring))
    svg(g)
    frame(0.0)
    frame(0.3 + 0.7)
    val v = ring.style?.get(NNProp.strokeDashoffset)?.number
    check(g.svgDashTrack == null && ring.svgDashTrack == null && v != null && abs(v - 50) < 1e-6) {
        "a group's dash offset animation runs frame by frame: handed over ${g.svgDashTrack != null}, the circle's $v at 50 % (the group's ${g.style?.get(NNProp.strokeDashoffset)}, animates ${d.layoutAnimations.animates(g)})"
    }
    NNLayoutAnimations.testClock = null
    println("svg-dash-tracks: ${if (failures == 0) "all passed" else "$failures failed"}")
    exitProcess(if (failures == 0) 0 else 1)
}

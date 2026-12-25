// tw-gradient-transitions through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's `gt:`
// block. Registered `<color>` / `<length>` custom properties named by transition-property transition (NNLayoutAnimations
// var transitions): Tailwind 4's `bg-linear-to-r from-indigo-500 to-pink-500 hover:from-purple-600 hover:to-pink-600
// transition` (the converter's entries, `on` for the state), `bg-(--my-color) transition-[--my-color]` and
// `p-(--my-pad) transition-[--my-pad]`; expected values: Chrome 157.
// Before: every stop jumped. (The gradient boxes are 0 px high: the host JVM cannot draw a Display P3 gradient,
// android.graphics.ColorSpace is a stub there.) Usage: java … GradientTransitionsKt (yoga-fixtures/run.sh compiles it with the runtime).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNLayoutAnimations
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNColor
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import dev.nextnative.style.oklab
import dev.nextnative.text.NNFonts
import kotlin.math.abs
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val css = "${'$'}css"
    val table = NNStyleTable("""
    {"v": 1, "rem": 16, "tags": {"div": [[0, "", {"display": "block"}]]},
     "syntax": {"--my-color": "color", "--my-pad": "length", "--tw-gradient-from": "color", "--tw-gradient-to": "color", "--tw-gradient-via": "color"},
     "initial": {"--my-color": "#ff0000", "--my-pad": "0px", "--tw-gradient-from": "#00000000", "--tw-gradient-to": "#00000000", "--tw-gradient-via": "#00000000"},
     "local": ["--my-color", "--my-pad", "--tw-gradient-from", "--tw-gradient-position", "--tw-gradient-stops", "--tw-gradient-to", "--tw-gradient-via"],
     "classes": {
       "g": [[1, "", {"height": 0, "--tw-gradient-position": "to right in oklab", "backgroundImage": {"$css": "linear-gradient(var(--tw-gradient-stops))"},
                      "--tw-gradient-stops": "var(--tw-gradient-position), var(--tw-gradient-from) 0%, var(--tw-gradient-to) 100%",
                      "--tw-gradient-from": "color(display-p3 0.3804 0.3722 0.9717 / 1)", "--tw-gradient-to": "color(srgb 0.9647 0.2 0.6039 / 1)",
                      "transitionProperty": ["color", "--tw-gradient-from", "--tw-gradient-via", "--tw-gradient-to", "opacity"],
                      "transitionTimingFunction": [0.4, 0, 0.2, 1], "transitionDuration": 0.15}]],
       "on": [[2, "", {"--tw-gradient-from": "color(srgb 0.5961 0.0627 0.9804 / 1)", "--tw-gradient-to": "color(display-p3 0.8256 0.1412 0.4593 / 1)"}]],
       "all": [[3, "", {"transitionProperty": ["all"]}]],
       "c": [[4, "", {"height": 20, "backgroundColor": {"$css": "var(--my-color)"}, "transitionProperty": ["--my-color"], "transitionDuration": 1,
                      "transitionTimingFunction": "linear"}]],
       "c-on": [[5, "", {"--my-color": "#0000ff"}]],
       "p": [[6, "", {"width": 40, "height": 40, "padding": {"$css": "var(--my-pad)"}, "transitionProperty": ["--my-pad"], "transitionDuration": 1,
                      "transitionTimingFunction": "linear"}]],
       "p-on": [[7, "", {"--my-pad": "20px"}]]}}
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
    fun el(cls: String) = d.createElement("div", mapOf("className" to NNValue.Str(cls)))
    val g = el("g"); val all = el("g all"); val c = el("c"); val p = el("p")
    val root = d.createElement("div")
    for (e in listOf(g, all, c, p)) d.append(e, root)
    d.setRoot(root); flush()
    fun edge(value: String) {
        d.setProps(root, mapOf("style" to NNValue.Obj(mapOf("--edge" to NNValue.Str(value)))))
        flush()
    }
    // Compare two inherited variable chains. Installing the first variable over Android's
    // plain empty map deliberately takes the full cascade (NNVarChain.changed).
    edge("0")
    val previous = d.styleComputes
    edge("1")
    check(g.style?.transitionVars?.isNotEmpty() == true && g.style?.inheritedVars?.get("--edge") == "1") { "gt: transition and inherited values retained" }
    check(d.styleComputes - previous == 1) { "gt: idle transition restyled ${d.styleComputes - previous} elements, expected root only" }
    fun colors(v: NNStyleValue?): List<NNColor> = when (v) {
        is NNStyleValue.Color -> listOf(v.value)
        is NNStyleValue.Lst -> v.items.flatMap { colors(it) }
        is NNStyleValue.Obj -> v.members.keys.sorted().flatMap { colors(v.members[it]) }
        else -> emptyList()
    }
    fun stops(e: NNElement) = colors(e.style?.get(NNProp.backgroundImage)).map { it.oklab.toList() }
    fun near(a: List<List<Double>>, b: List<List<Double>>) =
        a.size == b.size && a.zip(b).all { (x, y) -> (0..2).all { abs(x[it] - y[it]) < 0.003 } }
    val indigo500 = listOf(0.585, 0.0288678, -0.231205); val pink500 = listOf(0.656, 0.239812, -0.0239026)
    check(near(stops(g), listOf(indigo500, pink500))) { "gt: the gradient's stops at rest: ${stops(g)}" }
    d.setProps(g, mapOf("className" to NNValue.Str("g on"))); d.setProps(all, mapOf("className" to NNValue.Str("g all on")))
    d.setProps(c, mapOf("className" to NNValue.Str("c c-on"))); d.setProps(p, mapOf("className" to NNValue.Str("p p-on")))
    flush()
    // the frame of the change shows the start (the style was computed before the transitions started: NNDocument.patch)
    check(near(stops(g), listOf(indigo500, pink500))) { "gt: the change's own frame shows the start stops: ${stops(g)}" }
    val end = listOf(listOf(0.558, 0.153983, -0.243379), listOf(0.592, 0.248987, 0.00253794))
    check(near(stops(all), end)) { "gt: `all` does not cover custom properties (Chrome): ${stops(all)}" }
    frame(0.0) // the first frame showing them: their clocks start
    edge("2") // Keep active clocks and sampled values across an unrelated update.
    frame(0.075)
    check(near(stops(g), listOf(listOf(0.56406, 0.125902, -0.240647), listOf(0.606364, 0.246928, -0.00339633)))) { "gt: stops at 75 of 150 ms (Oklab, ease): ${stops(g)}" }
    val mid = c.style?.get(NNProp.backgroundColor)?.color
    check(mid != null && abs(mid.r - 0.925) < 0.003 && mid.g == 0.0 && abs(mid.b - 0.075) < 0.003) { "gt: --my-color at 75 ms of 1 s, linear: $mid, 0.925 0 0.075 expected (sRGB: legacy ends)" }
    frame(0.175)
    val w = p.box?.layoutFrame?.get(2)?.toDouble()
    check(w != null && abs(w - 50) < 0.01) { "gt: --my-pad at 250 ms of 1 s: width $w, 50 expected (40 + 2 × 5)" }
    frame(0.25) // c at 500 ms: half-way
    d.setProps(c, mapOf("className" to NNValue.Str("c"))); flush()
    val dur = d.layoutAnimations.varDurations(c)["--my-color"]
    check(dur != null && abs(dur - 0.5) < 1e-9) { "gt: reversed at half-way: ${d.layoutAnimations.varDurations(c)}, 0.5 s expected" }
    frame(0.0); frame(0.25)
    val back = c.style?.get(NNProp.backgroundColor)?.color
    check(back != null && abs(back.r - 0.75) < 0.003 && abs(back.b - 0.25) < 0.003) { "gt: back at 250 of 500 ms: $back, rgb(191, 0, 64) expected" }
    frame(1.0)
    check(near(stops(g), end) && d.layoutAnimations.isEmpty && d.layoutAnimations.animatedVars(g).isEmpty()) {
        "gt: ended at the end stops, nothing left running: ${stops(g)}, empty ${d.layoutAnimations.isEmpty}"
    }
    // A changed target dependency must still start a new transition after a style was reused.
    d.setProps(c, mapOf("className" to NNValue.Str("c"), "style" to NNValue.Obj(mapOf("--my-color" to NNValue.Str("var(--quote, #ff0000)")))))
    flush(); frame(0.0); frame(1.0)
    edge("3")
    d.setProps(root, mapOf("style" to NNValue.Obj(mapOf("--edge" to NNValue.Str("3"), "--quote" to NNValue.Str("#0000ff")))))
    flush(); frame(0.0); frame(0.5)
    val halfway = c.style?.get(NNProp.backgroundColor)?.color
    check(halfway != null && abs(halfway.r - 0.5) < 0.003 && abs(halfway.b - 0.5) < 0.003) { "gt: inherited target change after style reuse: $halfway" }
    frame(1.0)
    NNLayoutAnimations.testClock = null
    println("gt gradient-transitions: ${if (failures == 0) "all passed" else "$failures failed"}")
    exitProcess(if (failures == 0) 0 else 1)
}

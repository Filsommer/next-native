// juno-web-parity-gaps through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's block of that
// name. (1) Border and outline widths snap to device pixels (Chrome 157 at
// --force-device-scale-factor 3: `0.5px` computes to 0.333333px, one device row; 2.625: 1px is 0.761905px; MAIN: 1 CSS
// px); a scale change (a display density change) restyles. (3) A percentage flex basis in an auto-height column is
// `content`, the item's height not used (Chrome: a `flex: 1; height: 120px` div over a 21 px child is 21 tall, over a
// 150 px child 150; `flex: auto` keeps 120; MAIN 120). The textarea itself and the emoji (2: Noto Color
// Emoji at the run's size already, as Chrome on Android) are checked on the emulator (the report's probe).
// Usage: java … WebParityGapsKt (yoga-fixtures/run.sh compiles it with the runtime).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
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
    val table = NNStyleTable("""
{"v": 1, "rem": 16, "local": [], "tags": {"*": [[0, "", {"boxSizing": "border-box", "margin": 0, "padding": 0}]], "html": [[1, "", {"display": "block"}]],
   "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]]}, "classes": {}}
""".toByteArray())
    val pending = ArrayDeque<Runnable>()
    val failures = ArrayList<String>()
    fun doc(scale: Double) = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0, scale = scale))
        .also { it.schedule = { r -> pending.add(r) } }
    fun flush(d: NNDocument) { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    fun el(d: NNDocument, style: Map<String, NNValue>, vararg kids: NNElement): NNElement {
        val e = d.createElement("div", mapOf("style" to NNValue.Obj(style)))
        for (k in kids) d.append(k, e)
        return e
    }
    fun page(d: NNDocument, vararg kids: NNElement) {
        val body = d.createElement("body"); for (k in kids) d.append(k, body)
        val html = d.createElement("html"); d.append(body, html); d.setRoot(html); flush(d)
    }
    fun s(v: String) = NNValue.Str(v)
    fun n(v: Double) = NNValue.Number(v)
    fun r4(v: Double) = Math.round(v * 1e4) / 1e4
    // (1) border widths
    val given = listOf(0.25, 0.5, 0.75, 1.0, 1.5, 1.67, 3.9)
    val chrome = mapOf(3.0 to listOf(1.0 / 3, 1.0 / 3, 2.0 / 3, 1.0, 4.0 / 3, 5.0 / 3, 11.0 / 3),
        2.625 to listOf(8.0 / 21, 8.0 / 21, 8.0 / 21, 16.0 / 21, 24.0 / 21, 32.0 / 21, 80.0 / 21), 1.0 to listOf(1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 3.0))
    for ((scale, want) in chrome) {
        val d = doc(scale)
        val boxes = given.map { w -> el(d, mapOf("width" to n(20.0), "height" to n(20.0), "boxSizing" to s("content-box"), "border" to s("${w}px solid #000"), "outline" to s("${w}px solid red"))) }
        page(d, *boxes.toTypedArray())
        val got = boxes.map { it.style?.get(NNProp.borderTopWidth)?.number ?: -1.0 }
        val outlines = boxes.map { it.style?.get(NNProp.outlineWidth)?.number ?: -1.0 }
        if (got.zip(want).any { abs(it.first - it.second) > 1e-4 } || outlines.zip(want).any { abs(it.first - it.second) > 1e-4 })
            failures.add("border widths at scale $scale for $given: ${got.map(::r4)} outline ${outlines.map(::r4)} (Chrome ${want.map(::r4)})")
        if (scale == 3.0) {
            val h = boxes[1].box!!.layoutFrame[3]
            if (abs(h - 20.6667f) > 0.01f) failures.add("a 20 px box with a 0.5px border at 3x is $h tall (Chrome 20.67; MAIN 22)")
        }
    }
    val live = doc(1.0); val lb = el(live, mapOf("border" to s("0.5px solid #000"))); page(live, lb)
    val before = lb.style?.get(NNProp.borderTopWidth)?.number
    live.env = live.env.copy(scale = 3.0); flush(live)
    val after = lb.style?.get(NNProp.borderTopWidth)?.number ?: 0.0
    if (before != 1.0 || abs(after - 1.0 / 3) > 1e-6) failures.add("a scale change restyles: $before -> $after (1 -> 0.333333)")
    // (3) a percentage basis in an auto-height column
    val t = doc(3.0)
    fun column(item: Map<String, NNValue>, child: Double): Pair<NNElement, NNElement> {
        val i = el(t, item, el(t, mapOf("height" to n(child))))
        return el(t, mapOf("display" to s("flex"), "flexDirection" to s("column")), i) to i
    }
    val (c1, short) = column(mapOf("flex" to s("1"), "height" to n(120.0)), 21.0)
    val (c2, tall) = column(mapOf("flex" to s("1"), "height" to n(120.0)), 150.0)
    val (c3, auto) = column(mapOf("flex" to s("auto"), "height" to n(120.0)), 21.0)
    page(t, c1, c2, c3)
    val hs = listOf(short, tall, auto).map { it.box!!.layoutFrame[3] }
    if (hs.zip(listOf(21f, 150f, 120f)).any { abs(it.first - it.second) > 0.5f })
        failures.add("flex: 1 in an auto-height column (div over 21 / 150, flex auto): $hs (Chrome 21 150 120; MAIN 120 120 120)")
    for (f in failures) println("FAIL web-parity-gaps: $f")
    println("web-parity-gaps: 5 checks, ${failures.size} failures")
    if (failures.isNotEmpty()) exitProcess(1)
}

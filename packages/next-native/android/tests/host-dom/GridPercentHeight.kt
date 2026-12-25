// grid-percent-height: the Android twin of the DOM suite's "grid-percent-height" block. A grid item's percentage height
// is of its grid area (CSS Grid §6.2), whatever the grid's own height is: a grid that is a stretched or flexed flex item
// (definite only after layout) gave its items' percentages its own height (tailnext's testimonial cards, `h-full` in a
// `grid` alone in a stretching flex row: each as tall as the grid; corpus-queue-refresh q1b). And an item pinned at its
// area's width keeps its content-box padding and border inside it (a bordered `max-w-sm` card 2 px wider than its
// column). Chrome 158's boxes (gen.py's matrix).
// Usage: java … GridPercentHeightKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.math.abs
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]],
 "div": [[2, "", {"display": "block"}]], "a": [[3, "", {"display": "inline"}]]}}""".toByteArray())
    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL $what") } }
    fun v(x: Any): NNValue = if (x is String) NNValue.Str(x) else NNValue.Number((x as Number).toDouble())
    val card = mapOf("height" to "100%", "maxWidth" to 384, "borderWidth" to 1, "borderStyle" to "solid")
    // (context, columns, the items' style, nested in an <a> as tailnext's cards, Chrome's (x, y, width, height) of each item)
    data class Case(val name: String, val context: String, val columns: Int, val item: Map<String, Any>, val link: Boolean, val want: List<List<Float>>)
    val cases = listOf(
        Case("stretched beside a taller sibling, auto rows", "tall", 1, mapOf("height" to "100%"), false, listOf(listOf(0f, 0f, 382f, 134f), listOf(0f, 146f, 382f, 154f))),
        Case("min-height, stretched beside a taller sibling", "tall", 1, mapOf("minHeight" to "100%"), false, listOf(listOf(0f, 0f, 382f, 134f), listOf(0f, 146f, 382f, 154f))),
        Case("tailnext's cards in a stretching row (q1b)", "row", 1, card, true, listOf(listOf(200f, 0f, 2f, 54f), listOf(200f, 64f, 2f, 74f))),
        Case("tailnext's cards, two columns beside a taller sibling", "tall", 2, card, true, listOf(listOf(0f, 0f, 185f, 302f), listOf(197f, 0f, 185f, 302f))),
        Case("flexed in a 300 px column, 1fr rows", "column", 1, mapOf("height" to "100%"), false, listOf(listOf(0f, 0f, 402f, 144f), listOf(0f, 156f, 402f, 144f))),
        Case("50 % in an auto-height block", "block", 1, mapOf("height" to "50%"), false, listOf(listOf(0f, 0f, 402f, 25f), listOf(0f, 62f, 402f, 35f))),
        // (`calc(% ± px)`: auto while the tracks are sized, of the area at placement; resolved against the last layout's
        // area it took 10 px off its auto row at each of the layouts below; under align-items: center, centred at its height)
        Case("calc(100% - 10px) in an auto-height block", "block", 1, mapOf("height" to "calc(100% - 10px)"), false, listOf(listOf(0f, 0f, 402f, 40f), listOf(0f, 62f, 402f, 60f))),
        Case("calc(100% - 10px), centred in a 300 px grid", "centred", 1, mapOf("height" to "calc(100% - 10px)"), false, listOf(listOf(0f, 5f, 402f, 124f), listOf(0f, 151f, 402f, 144f))),
    )
    for (c in cases) {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        fun el(tag: String, st: Map<String, Any>, vararg kids: NNElement): NNElement {
            val props = HashMap<String, NNValue>(); props["style"] = NNValue.Obj(st.mapValues { v(it.value) })
            if (tag == "a") props["href"] = NNValue.Str("#x")
            val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
        }
        val items = listOf(50, 70).map { h ->
            val content = el("div", mapOf("height" to h))
            el("div", c.item, if (c.link) el("a", emptyMap(), el("div", mapOf("height" to "100%"), content)) else content)
        }
        val gs = HashMap<String, Any>(mapOf("display" to "grid", "rowGap" to 12, "columnGap" to 12))
        if (c.columns == 2) gs["gridTemplateColumns"] = "1fr 1fr"
        if (c.context == "column") gs["gridTemplateRows"] = "1fr 1fr"
        if (c.context == "centred") { gs["height"] = 300; gs["alignItems"] = "center" }
        if (c.context == "tall" || c.context == "column") gs["flexGrow"] = 1
        val g = el("div", gs, *items.toTypedArray())
        val top = when (c.context) {
            "tall" -> el("div", mapOf("display" to "flex", "alignItems" to "stretch"), g, el("div", mapOf("width" to 20, "height" to 300)))
            "row" -> el("div", mapOf("display" to "flex", "alignItems" to "stretch", "justifyContent" to "center"), g)
            "column" -> el("div", mapOf("display" to "flex", "flexDirection" to "column", "height" to 300), g)
            else -> el("div", emptyMap(), g)
        }
        val root = el("div", mapOf("display" to "flow-root"), top)
        val spacer = el("div", mapOf("height" to 1))
        d.setRoot(el("html", emptyMap(), el("body", emptyMap(), root, spacer)))
        fun flush() { d.flush(); var k = 0; while (pending.isNotEmpty() && k++ < 100) pending.removeFirst().run() }
        flush()
        for (h in 2..4) { d.setProps(spacer, mapOf("style" to NNValue.Obj(mapOf("height" to NNValue.Number(h.toDouble()))))); flush() } // (later layouts)
        fun abs(e: NNElement): FloatArray { var x = 0f; var y = 0f; var p = e.box; while (p != null) { x += p.layoutFrame[0]; y += p.layoutFrame[1]; p = p.parentBox }; return floatArrayOf(x, y) }
        val r = abs(root)
        val got = items.map { e -> val a = abs(e); val f = e.box!!.layoutFrame; listOf(a[0] - r[0], a[1] - r[1], f[2], f[3]) }
        check(got.zip(c.want).all { (g1, w1) -> g1.zip(w1).all { (a, b) -> abs(a - b) <= 0.5f } }, "grid-percent-height, ${c.name}: items $got (Chrome ${c.want})")
    }
    println(if (failures == 0) "grid-percent-height: all ${cases.size} cases as Chrome" else "grid-percent-height: $failures failed")
    exitProcess(if (failures == 0) 0 else 1)
}

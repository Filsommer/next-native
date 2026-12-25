// grid-percent-height fix: the Android twin of the DOM suite's "grid-percent-height fix" block (rows 1-7; the svg rows
// need an inline svg's layout, which the host JVM has no typefaces / pictures for: the emulator probe covers them). A grid
// item's percentage min-/max-height resolves against its grid area at placement, not the frame the engine gave it, and a
// plain percentage beside a `calc(% ± px)` one on the same item is kept. MAIN before 5ddfa68a passes all 7, 5ddfa68a
// fails all 7 (grid-percent-height-skeptic's sk-block.swift). Chrome 158's boxes (gen3.py).
// Usage: java … GridPercentLimitsKt (yoga-fixtures/run.sh compiles and runs it)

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
 "div": [[2, "", {"display": "block"}]]}}""".toByteArray())
    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL $what") } }
    fun v(x: Any): NNValue = if (x is String) NNValue.Str(x) else NNValue.Number((x as Number).toDouble())
    // (name, the grid's own style, the first item's style, its content's height, Chrome's (y, height) of the first item)
    data class Case(val name: String, val grid: Map<String, Any>, val item: Map<String, Any>, val content: Int, val want: List<Float>)
    val cases = listOf(
        Case("max-h-1/2 over taller content, 80 px row, auto-height grid", mapOf("gridTemplateRows" to "80px"), mapOf("maxHeight" to "50%", "overflow" to "hidden"), 200, listOf(0f, 40f)),
        Case("max-h-[80%] over taller content, auto row", emptyMap(), mapOf("maxHeight" to "80%", "overflow" to "hidden"), 200, listOf(0f, 160f)),
        Case("min-h-full with vertical margins, auto row", emptyMap(), mapOf("minHeight" to "100%", "marginTop" to 6, "marginBottom" to 4), 10, listOf(6f, 90f)),
        Case("min-h-full, content-box padding and border, auto row", emptyMap(), mapOf("minHeight" to "100%", "padding" to 8, "borderWidth" to 2, "borderStyle" to "solid"), 10, listOf(0f, 110f)),
        Case("max-h-1/2, align-items: start, min-height grid", mapOf("minHeight" to 300, "alignItems" to "start"), mapOf("maxHeight" to "50%", "overflow" to "hidden"), 200, listOf(0f, 150f)),
        Case("h-full max-h-[calc(100% - 20px)], 300 px grid", mapOf("height" to 300), mapOf("height" to "100%", "maxHeight" to "calc(100% - 20px)"), 20, listOf(0f, 280f)),
        Case("h-full max-h-[calc(100% - 20px)], align-items: start, 300 px grid", mapOf("height" to 300, "alignItems" to "start"), mapOf("height" to "100%", "maxHeight" to "calc(100% - 20px)"), 20, listOf(0f, 280f)),
    )
    for (c in cases) {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        fun el(st: Map<String, Any>, vararg kids: NNElement, tag: String = "div"): NNElement {
            val e = d.createElement(tag, hashMapOf("style" to NNValue.Obj(st.mapValues { v(it.value) }))); for (k in kids) d.append(k, e); return e
        }
        val item = el(c.item, el(mapOf("height" to c.content)))
        val g = el(mapOf("display" to "grid", "gridTemplateColumns" to "1fr 1fr", "rowGap" to 12, "columnGap" to 12) + c.grid, item, el(emptyMap(), el(mapOf("height" to 90))))
        val root = el(mapOf("display" to "flow-root"), g)
        val spacer = el(mapOf("height" to 1))
        d.setRoot(el(emptyMap(), el(emptyMap(), root, spacer, tag = "body"), tag = "html"))
        fun flush() { d.flush(); var k = 0; while (pending.isNotEmpty() && k++ < 100) pending.removeFirst().run() }
        flush()
        for (h in 2..4) { d.setProps(spacer, mapOf("style" to NNValue.Obj(mapOf("height" to NNValue.Number(h.toDouble()))))); flush() } // (later layouts)
        fun absY(e: NNElement): Float { var y = 0f; var p = e.box; while (p != null) { y += p.layoutFrame[1]; p = p.parentBox }; return y }
        val got = listOf(absY(item) - absY(root), item.box!!.layoutFrame[3])
        check(got.zip(c.want).all { (a, b) -> abs(a - b) <= 0.5f }, "grid item percentage limits, ${c.name}: item y / height $got (Chrome ${c.want})")
    }
    println(if (failures == 0) "grid percentage limits: all ${cases.size} cases as Chrome" else "grid percentage limits: $failures failed")
    exitProcess(if (failures == 0) 0 else 1)
}

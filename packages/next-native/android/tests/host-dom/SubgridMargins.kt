// wpt-ext4-sizing-2: a column subgrid's own margins at its edge tracks, the Kotlin twin of the DOM suite's `e4s2 subgrid
// margins` block (Grid 2 §9: the subgrid's margin, border and padding are an extra layer of margin on its edge items;
// Chrome 158: WPT css-grid/subgrid/auto-track-sizing-002).
// MAIN: the subgrid's tracks kept its margins (a: 95 wide, past its right edge) and an auto track over it left them out (c: 50).
// Usage: java … SubgridMarginsKt (yoga-fixtures/run.sh compiles and runs it)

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
    NNYogaNative.load(2f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 820.0, height = 1128.0))
    d.schedule = { }
    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL $what") } }
    fun st(kv: Map<String, Any>): Map<String, NNValue> =
        mapOf("style" to NNValue.Obj(kv.mapValues { (_, v) -> if (v is String) NNValue.Str(v) else NNValue.Number((v as Number).toDouble()) }))
    fun el(kv: Map<String, Any>, vararg kids: NNElement): NNElement { val e = d.createElement("div", st(kv)); for (k in kids) d.append(k, e); return e }
    fun absX(e: NNElement): Float { var x = 0f; var p = e.box; while (p != null) { x += p.layoutFrame[0]; p = p.parentBox }; return x }
    fun sub(vararg kids: NNElement, more: Map<String, Any> = emptyMap()) =
        el(mapOf("display" to "grid", "gridTemplateColumns" to "subgrid", "marginLeft" to 10, "marginRight" to 5) + more, *kids)
    fun item(w: Int? = null) = el(if (w == null) mapOf("height" to 10) else mapOf("height" to 10, "width" to w))
    fun fixed(vararg kids: NNElement, cols: String = "100px") = el(mapOf("display" to "grid", "gridTemplateColumns" to cols, "width" to "max-content"), *kids)
    fun auto(vararg kids: NNElement) = el(mapOf("display" to "grid", "gridTemplateColumns" to "auto", "width" to "max-content"), *kids)
    val inner = mapOf<String, Any>("marginLeft" to 3, "marginRight" to 7)
    val a = item(); val b = item(); val c = item(50); val dd = item(); val e = item(50); val f1 = item(); val f2 = item()
    val cBox = auto(sub(c)); val eBox = auto(sub(sub(e, more = inner)))
    // At 100px the two children wrap. Measuring at the 300px maximum loses a row.
    fun tile() = el(mapOf("width" to 60, "height" to 20))
    val wrap = el(mapOf("display" to "flex", "flexWrap" to "wrap", "maxWidth" to 300), tile(), tile())
    val next = item()
    val row = el(mapOf("display" to "grid", "gridTemplateColumns" to "100px", "gridTemplateRows" to "subgrid", "gridRow" to "span 2"), wrap, next)
    d.setRoot(el(emptyMap(),
        fixed(sub(a)),
        fixed(sub(b, more = mapOf("paddingLeft" to 2, "paddingRight" to 3, "borderLeftWidth" to 1, "borderRightWidth" to 4, "borderStyle" to "solid"))),
        cBox,
        fixed(sub(sub(dd, more = inner))),
        eBox,
        fixed(sub(f1, f2, more = mapOf("gridColumn" to "span 2")), cols = "60px 40px"),
        fixed(row)))
    d.flush(); d.flush()
    val got = listOf(a, b, c, dd, e, f1, f2).map { listOf(absX(it), it.box!!.layoutFrame[2]) }
    val want = listOf(listOf(10f, 85f), listOf(13f, 75f), listOf(10f, 50f), listOf(13f, 75f), listOf(13f, 50f), listOf(10f, 50f), listOf(60f, 35f))
    check(got.zip(want).all { (g, w) -> g.zip(w).all { (x, y) -> abs(x - y) < 0.01f } }, "e4s2 subgrid margins: items (x, width) $got (Chrome $want)")
    val widths = listOf(cBox, eBox).map { it.box!!.layoutFrame[2] }
    val y = next.box!!.layoutFrame[1] - wrap.box!!.layoutFrame[1]
    check(y == 40f && row.box!!.layoutFrame[3] == 50f, "wrapped subgrid item: next at $y, row height ${row.box!!.layoutFrame[3]} (Chrome 40, 50)")
    check(abs(widths[0] - 65f) < 0.01f && abs(widths[1] - 75f) < 0.01f, "e4s2 subgrid margins: auto tracks over subgrids $widths (Chrome 65, 75)")

    // Row subgrid item with width:auto and max-width wider than its column (e.g. stat card <p> with max-width:33ch
    // inside a 2-col grid): heightOf() and place() must pin width to the column instead of letting Yoga lay out the
    // root at max-width, or the wrapped item overflows into the next row.
    fun absY(e: NNElement): Float { var y = 0f; var p = e.box; while (p != null) { y += p.layoutFrame[1]; p = p.parentBox }; return y }
    fun wrapBox(more: Map<String, Any> = emptyMap()) = el(
        mapOf("display" to "flex", "flexWrap" to "wrap", "maxWidth" to 240, "marginTop" to 10) + more,
        el(mapOf("width" to 80, "height" to 20)),
        el(mapOf("width" to 80, "height" to 20)),
    )
    val p1 = wrapBox()
    val s1 = el(mapOf("height" to 20, "marginTop" to 5))
    val p2 = wrapBox(mapOf("justifySelf" to "flex-start"))
    val s2 = el(mapOf("height" to 20, "marginTop" to 5))
    val card1 = el(mapOf("display" to "grid", "gridTemplateColumns" to "minmax(0, 1fr)", "gridTemplateRows" to "subgrid", "gridRow" to "span 2", "alignItems" to "flex-start"), p1, s1)
    val card2 = el(mapOf("display" to "grid", "gridTemplateColumns" to "minmax(0, 1fr)", "gridTemplateRows" to "subgrid", "gridRow" to "span 2", "alignItems" to "flex-start"), p2, s2)
    val cards = el(mapOf("display" to "grid", "gridTemplateColumns" to "100px 100px", "columnGap" to 10, "width" to 210), card1, card2)
    d.setRoot(el(emptyMap(), cards))
    d.flush(); d.flush()
    val p1Bottom = absY(p1) + p1.box!!.layoutFrame[3]
    val s1Top = absY(s1)
    check(abs(p1.box!!.layoutFrame[3] - 40f) < 0.01f && s1Top >= p1Bottom + 4.99f,
        "subgrid max-width row sizing: p1=(h=${p1.box!!.layoutFrame[3]}, bottom=$p1Bottom) s1Top=$s1Top (want h=40, s1Top>=55)")
    val p2Bottom = absY(p2) + p2.box!!.layoutFrame[3]
    val s2Top = absY(s2)
    check(p2.box!!.layoutFrame[2] <= 100.01f && abs(p2.box!!.layoutFrame[3] - 40f) < 0.01f && s2Top >= p2Bottom + 4.99f,
        "subgrid max-width justify-self:start: p2=(w=${p2.box!!.layoutFrame[2]}, h=${p2.box!!.layoutFrame[3]}, bottom=$p2Bottom) s2Top=$s2Top")

    println(if (failures == 0) "SubgridMargins: all checks passed" else "SubgridMargins: $failures failed")
    exitProcess(if (failures == 0) 0 else 1)
}

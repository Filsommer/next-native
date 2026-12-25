// halo-sheet-spacing (the DOM suite's halo-sheet-spacing block): what a sheet adds
// around its content, less what the app's CSS keeps clear: a drawer's header and form have their own px-4 (MAIN: 16 more
// each side and 28 more at the top). Widths as Chrome's boxes inside the popup, but for the 16 dp around a small floating
// surface's content; its bleed (a box below the popup's edge) is no content (MAIN: 48 more). Usage: java … SheetInsetsKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNSheets
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.nav.NNRoutePresentation
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.math.abs
import kotlin.system.exitProcess

private class Case(val name: String, val kind: String?, val card: Map<String, Any>, val wrap: Boolean, val kids: List<Map<String, Any>>, val width: Float, val height: Float)

fun main() {
    NNYogaNative.load(3f)
    NNSheets.configured = mapOf("dialog" to "sheet", "popover" to "sheet", "sheet" to "sheet") // (drawers are by default)
    var failures = 0
    var ran = 0
    val table = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [],
      "tags": {"*": [[0, "", {"boxSizing": "border-box", "margin": 0, "padding": 0}]], "html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]]}}""".toByteArray())
    fun pad(p: Int): Map<String, Any> = mapOf("paddingTop" to p, "paddingRight" to p, "paddingBottom" to p, "paddingLeft" to p)
    val none = emptyMap<String, Any>()
    val column: Map<String, Any> = mapOf("display" to "flex", "flexDirection" to "column")
    for (c in listOf(
        Case("drawer", "drawer", column, true, listOf(mapOf("paddingTop" to 16, "paddingLeft" to 16, "paddingRight" to 16), mapOf("paddingLeft" to 16, "paddingRight" to 16, "paddingBottom" to 16)), 370f, 28f + 40 + 40 + 16),
        Case("drawer px-2", "drawer", pad(8), false, listOf(none), 386f, 28f + 40 + 8),
        Case("drawer with a bleed", "drawer", column, false, listOf(pad(16), mapOf("position" to "absolute", "top" to "100%", "left" to 0, "height" to 48, "width" to 10)), 370f, 28f + 40 + 16),
        Case("route with a box below", null, pad(20), false, listOf(none, mapOf("position" to "absolute", "top" to 100, "left" to 0, "height" to 48, "width" to 10)), 362f, 148f),
        Case("shadcn Sheet", "side", column, false, listOf(pad(16)), 370f, 28f + 40 + 16),
        Case("dialog p-6", "dialog", pad(24), false, listOf(none), 354f, 28f + 40 + 24),
        Case("dialog p-0", "dialog", none, false, listOf(pad(10)), 382f, 28f + 40 + 10),
        Case("popover p-2.5", "popover", pad(10), false, listOf(none), 370f, 28f + 40 + 10),
        Case("painted first", "drawer", none, false, listOf(pad(16) + ("backgroundColor" to "#ff0000")), 370f, 28f + 16 + 40 + 16),
        Case("row first", "drawer", mapOf("display" to "flex"), false, listOf(mapOf("paddingTop" to 16, "flexGrow" to 1, "flexBasis" to 0)), 402f, 28f + 16 + 40),
        Case("route p-5", null, pad(20), false, listOf(none), 362f, 28f + 40 + 20),
        Case("route, children px-5", null, none, false, listOf(mapOf("paddingLeft" to 20, "paddingRight" to 20), mapOf("marginLeft" to 20, "marginRight" to 20)), 362f, 28f + 40 + 40),
        Case("route, stretched 4:3 child", null, column + pad(21), false, listOf(mapOf("aspectRatio" to "4/3")), 360f, 28f + 270 + 21), // top includes the card's padding
        Case("route, bare", null, none, false, listOf(none), 370f, 28f + 40),
        Case("route, one child bare", null, none, false, listOf(mapOf("paddingLeft" to 20, "paddingRight" to 20), none), 330f, 28f + 40 + 40),
    )) {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        fun el(st: Map<String, Any>, kids: List<NNElement> = emptyList(), tag: String = "div", props: Map<String, NNValue> = emptyMap()): NNElement {
            val style = NNValue.Obj(st.mapValues { (_, v) -> if (v is String) NNValue.Str(v) else NNValue.Number((v as Number).toDouble()) })
            val e = d.createElement(tag, props + ("style" to style)); for (k in kids) d.append(k, e); return e
        }
        fun s(v: String) = NNValue.Str(v)
        fun seg(slot: String, depth: Int, name: String, vararg kids: NNElement) =
            el(none, kids.toList(), "nn-segment", mapOf("slot" to s(slot), "depth" to NNValue.Number(depth.toDouble()), "segment" to s(name)))
        val boxes = c.kids.map { el(mapOf("height" to 40)) }
        val inner = c.kids.mapIndexed { i, k -> el(k, listOf(boxes[i])) }
        val card = el(c.card, if (c.wrap) listOf(el(column, inner)) else inner,
            props = when (c.kind) { null -> emptyMap(); "side" -> mapOf("\$nnPart" to s("popup"), "data-side" to s("right")); else -> mapOf("\$nnPart" to s("popup")) })
        val top = if (c.kind == null) {
            d.sheets.presentation = NNRoutePresentation(NNRoutePresentation.Style.FORM_SHEET)
            seg("modal", 1, "(__SLOT__)", seg("children", 2, "(.)filters", seg("children", 3, "__PAGE__", card)))
        } else el(none, listOf(card), "nn-overlay", mapOf("kind" to s(if (c.kind == "side") "dialog" else c.kind), "for" to s("x"), "open" to NNValue.Bool(true)))
        d.setRoot(el(none, listOf(el(none, listOf(top), "body")), "html"))
        d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run()
        val spec = d.sheets.specs().firstOrNull()
        val w = boxes[0].box?.layoutFrame?.get(2) ?: -1f
        val h = (spec?.contentHeight ?: -3) / 3f
        ran++
        if (spec == null || abs(w - c.width) > 0.5f || abs(h - c.height) > 0.5f) { failures++; println("FAIL halo-sheet-spacing: ${c.name}: content $w wide, sheet $h high (want ${c.width}, ${c.height})") }
    }
    if (failures > 0) exitProcess(1)
    println("sheet-insets: ok ($ran checks)")
}

// contrarian-review-merge-2 sec (outside tracks 7 and 10): the Kotlin twins'
// cases of the DOM suite's "track 7 caps" block. colSpan 1e20 / 3e9 asked for 2^31 columns (MAIN: OutOfMemoryError at
// -Xmx512m); a border-image tile of 1e-5 px asked for billions of tiles (MAIN: OutOfMemoryError; the outside's 4096 an
// axis still made 16.7 M tiles of a filled middle, 301 MB); a grid line's span of 1e20 wrapped Int (MAIN: the end at
// line 0 instead of none). Legit values keep MAIN's result: MUI's colSpan 1000, 3 px tiles along a 20 000 px box (6665 a
// side, as Chrome draws them; the outside's cap gave 4096). Track 10: a route sheet's field is focusable (the slot is
// display: none in the page; iOS NNFocus.isRendered), and a controlled field keeps its text while an IME composes (iOS
// NNTextControl: markedTextRange). Usage: java … OutsideTrack7And10Kt (yoga-fixtures/run.sh).
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNFocus
import dev.nextnative.dom.NNGridLines
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNBorderImage
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(2f)
    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL OutsideTrack7And10: $what") } }
    val d = NNDocument(NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]],
        "table": [[1, "", {"display": "table"}]], "tbody": [[1, "", {"display": "table-row-group"}]], "tr": [[1, "", {"display": "table-row"}]],
        "td": [[1, "", {"display": "table-cell"}]], "input": [[1, "", {"display": "inline-block"}]], "nn-segment": [[1, "", {"display": "contents"}]]},
        "classes": {
         "bi-fill": [[2, "", {"width": 300, "height": 300, "borderWidth": 30, "borderStyle": "solid", "borderImageSource": ["linear-gradient(red, blue)"],
           "borderImageSlice": [30, 30, 30, 30, "fill"], "borderImageWidth": [0.00001, 0.00001, 0.00001, 0.00001], "borderImageRepeat": ["round", "round"]}]],
         "bi-dots": [[3, "", {"width": 402, "height": 20000, "borderWidth": 3, "borderStyle": "solid", "borderImageSource": ["linear-gradient(red, blue)"],
           "borderImageSlice": [3, 3, 3, 3], "borderImageRepeat": ["round", "round"]}]],
         "hidden": [[4, "", {"display": "none"}]]}}""".toByteArray()),
        NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    fun e(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()) =
        d.createElement(tag, props).also { x -> for (k in kids) d.append(k, x) }
    fun style(vararg s: Pair<String, Double>) = "style" to NNValue.Obj(s.associate { (k, v) -> k to NNValue.Number(v) })
    fun sized() = e("div", mapOf(style("width" to 10.0, "height" to 18.0)))

    // colSpan / rowSpan: HTML's clamps (1...1000, 0...65534), as Chrome's
    for ((key, value) in listOf("colSpan" to 1e20, "colSpan" to 3e9, "colSpan" to 1000.0, "rowSpan" to 1e20)) {
        val cell = e("td", mapOf(key to NNValue.Number(value)), listOf(sized()))
        val other = e("td", emptyMap(), listOf(sized()))
        d.setRoot(e("html", emptyMap(), listOf(e("table", mapOf(style("width" to 400.0)), listOf(e("tbody", emptyMap(), listOf(e("tr", emptyMap(), listOf(cell)), e("tr", emptyMap(), listOf(other)))))))))
        val err = try { d.flush(); null } catch (t: Throwable) { t }
        val want = if (key == "rowSpan") 200f else 400f
        check(err == null && cell.box?.layoutFrame?.get(2) == want, "$key $value: the cell ${cell.box?.layoutFrame?.toList()} (width $want) ${err ?: ""}")
    }
    fun tiles(cls: String, w: Float, h: Float, b: Float, natural: Float): List<Int> {
        val el = e("div", mapOf("className" to NNValue.Str(cls)))
        d.setRoot(e("html", emptyMap(), listOf(el))); d.flush()
        val s = el.style ?: return emptyList()
        return NNBorderImage.pieces(s, floatArrayOf(0f, 0f, w, h), floatArrayOf(b, b, b, b), natural, natural).map { it.tiles.size / 4 }
    }
    val fill = try { tiles("bi-fill", 300f, 300f, 30f, 90f) } catch (t: Throwable) { println("FAIL OutsideTrack7And10: a filled middle of 1e-5 px tiles threw $t"); failures++; emptyList() }
    check(fill.isNotEmpty() && fill.all { it <= NNBorderImage.PIECE_TILES }, "a filled middle of 1e-5 px tiles: $fill")
    val dots = tiles("bi-dots", 402f, 20000f, 3f, 9f)
    check(dots == listOf(1, 132, 1, 6665, 6665, 1, 132, 1), "3 px tiles round a 402 x 20 000 box: $dots (MAIN and Chrome: 6665 a side)")
    val lines = NNGridLines(floatArrayOf(0f, 3f, 4f, 0f, 0f, 10f, 10f, 20f, 20f, 30f, 30f, 0f, 0f, 0f))
    val far = lines.edges(NNStyleValue.Num(2.0), NNStyleValue.Obj(mapOf("span" to NNStyleValue.Num(1e20))), true)
    check(far.first == 10f && far.second == null, "line 2 / span 1e20: $far (10, none)")
    val near = lines.edges(NNStyleValue.Num(2.0), NNStyleValue.Obj(mapOf("span" to NNStyleValue.Num(1.0))), true)
    check(near.first == 10f && near.second == 20f, "line 2 / span 1: $near (10, 20)")

    // a route sheet's field: its slot (`@modal`) is display: none in the page while the sheet shows its content
    // (a tabindex box for a field: no text to measure on the host)
    fun focusable() = e("div", mapOf("tabIndex" to NNValue.Number(0.0), style("width" to 10.0, "height" to 10.0)))
    val field = focusable()
    val intercepted = e("nn-segment", mapOf("slot" to NNValue.Str("children"), "depth" to NNValue.Number(2.0), "segment" to NNValue.Str("(.)note")), listOf(e("div", emptyMap(), listOf(field))))
    val slot = e("nn-segment", mapOf("slot" to NNValue.Str("modal"), "depth" to NNValue.Number(1.0), "segment" to NNValue.Str("(__SLOT__)")), listOf(intercepted))
    val page = focusable()
    d.setRoot(e("html", emptyMap(), listOf(slot, e("div", mapOf("className" to NNValue.Str("hidden")), listOf(page))))); d.flush()
    check(NNFocus.isRouteSheetSlot(slot), "the @modal slot showing (.)note is a route sheet's (display ${slot.style?.display})")
    check(NNFocus.isFocusable(field), "a route sheet's field is focusable (iOS NNFocus.isRendered; MAIN: not, so focus() and Tab skipped it)")
    check(!NNFocus.isFocusable(page), "a field in a display: none box is not")

    // a controlled field while an IME composes: react-dom's restore waits for the composition's end (iOS: markedTextRange)
    val input = d.createElement("input", mapOf("value" to NNValue.Str("ab"), "name" to NNValue.Str("c")), id = 4242) // (a React element: id > 0)
    d.setRoot(e("html", emptyMap(), listOf(input))) // (not flushed: no text to measure on the host)
    val c = d.control(input)
    if (c == null) check(false, "no control for the input") else {
        c.edited("abか", 3, 3, 1, composing = true)
        check(c.value == "abか", "composing: the field keeps its text (${c.value})")
        c.edited("abか!", 4, 4, 2)
        check(c.value == "ab", "composition ended: the controlled value again (${c.value})")
    }
    println("OutsideTrack7And10: ${if (failures == 0) "pass" else "FAIL ($failures)"}")
    exitProcess(if (failures == 0) 0 else 1)
}

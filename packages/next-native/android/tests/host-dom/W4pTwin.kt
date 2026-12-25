// wpt-ext4-paint-overflow on the host JVM: the twin of the DOM suite's `w4p:` checks that need no text drawing.
// (5) a `display: contents` or `display: none` body gives the canvas no background (WPT background-color-body-
// propagation-004 / -007, Chrome 158: white); (6) `quotes` marks are strings as written, "1" "9" the second pair, from the
// table and from an inline style (quote-scoping-001: a contained span's open-quote at depth 1 is "1"); (7) an
// overflow-clip-margin edge past the padding box: the padding box's curve spread (15 px over a 10 px border at
// `border-box 5px`: 15.56, Chrome 158's; at the padding box the border's inner curve, as before).
// Usage: java … W4pTwinKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNRadii
import dev.nextnative.style.NNCSSText
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import dev.nextnative.text.NNFonts
import dev.nextnative.text.NNQuotes
import kotlin.math.abs
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    for (display in listOf("contents", "none")) {
        val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]],
            "body": [[1, "", {"display": "$display", "backgroundColor": "#ff0000"}]], "div": [[2, "", {"display": "block"}]]}}""".toByteArray())
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        d.schedule = { }
        val body = d.createElement("body"); d.append(d.createElement("div"), body)
        val html = d.createElement("html"); d.append(body, html)
        d.setRoot(html); d.flush()
        if (d.canvasColor != null || d.paintsCanvas(body)) failures.add("a display: $display body gives the canvas no background: ${d.canvasColor} (Chrome: white)")
    }
    // (6) the table's list and the inline parser's: keywords as written
    val table = NNStyleTable("""{"v": 1, "rem": 16, "inherited": ["quotes"], "tags": {"html": [[0, "", {"display": "block"}]],
        "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block", "quotes": ["A", "Z", "1", "9"]}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    val q = d.createElement("div")
    val body = d.createElement("body"); d.append(q, body)
    val html = d.createElement("html"); d.append(body, html)
    d.setRoot(html); d.flush()
    val marks = q.style?.let { NNQuotes.marks(it, 1) }
    if (marks != Pair("1", "9")) failures.add("quotes \"A\" \"Z\" \"1\" \"9\" at depth 1: $marks (Chrome: 1 9)")
    val inline = NNCSSText.plain(NNProp.quotes, "\"A\" \"Z\" \"1\" \" \"")
    if (inline != NNStyleValue.Lst(listOf("A", "Z", "1", " ").map { NNStyleValue.Keyword(it) })) failures.add("inline quotes as written: $inline")
    // (7) radii x, y per corner; insets and borders top, right, bottom, left
    val r = FloatArray(8) { 15f }
    val past = NNRadii.clipEdge(r, FloatArray(4) { -5f }, FloatArray(4) { 10f })
    val want = 5f + 15f * (1f + (5f / 15f - 1f).let { it * it * it })
    if (past.any { abs(it - want) > 0.01f }) failures.add("overflow-clip-margin border-box 5px over 15 px radii and a 10 px border: ${past.toList()} (Chrome: 15.55)")
    val atPadding = NNRadii.clipEdge(r, FloatArray(4) { 10f }, FloatArray(4) { 10f })
    if (!atPadding.contentEquals(NNRadii.inner(r, FloatArray(4) { 10f }))) failures.add("at the padding box: the border's inner curve: ${atPadding.toList()}")
    val padding5 = NNRadii.clipEdge(r, FloatArray(4) { 5f }, FloatArray(4) { 10f })
    if (padding5.any { abs(it - 10f) > 0.01f }) failures.add("padding-box 5px: 10 (5 + 5): ${padding5.toList()}")
    for (f in failures) println("FAIL w4p twin: $f")
    println("w4p twin: ${7 - failures.size} / 7 checks passed")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

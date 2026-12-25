// island-page-white-flash through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's
// "dev's style table changes while a page shows" block. Dev's style table changes while a page shows (a CSS edit, or a
// second root layout compiled: its sheets are root-scoped from then on, cli/dev/styles.ts rootSheets).
// NNDocument.setStyles dropped the document's route-scoped set (MAIN: none of the payload's scoped sheets applied until
// the next payload: `.scoped` lost r.css's border and b.css's background); it builds it again from the links its
// payload named. Usage: java … SheetRelinkKt <ios/Tests/Style/fixtures> (yoga-fixtures/run.sh).

import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNRouteMetadata
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.NNRouteResources
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import java.io.File
import kotlin.system.exitProcess

fun main(args: Array<String>) {
    NNYogaNative.load(3f)
    val fonts = NNFonts(emptyMap(), null, "", 3f)
    val plain = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [], "tags": {}, "classes": {}}""".toByteArray())
    val scoped = NNStyleTable(File(args[0], "route-sheets.json").readBytes())
    val d = NNDocument(plain, fonts, NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    val box = d.createElement("div", mapOf("className" to NNValue.Str("scoped")))
    val html = d.createElement("html"); val body = d.createElement("body")
    d.append(box, body); d.append(body, html); d.setRoot(html)
    fun payload(css: List<String>) = NNRoutePayload(NNRoutePayload.Kind.INITIAL, "B", "/", emptyList(), NNRouteMetadata(),
        NNRouteResources(css = css.toMutableList()), emptyList(), true)
    fun seen(): String {
        d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run()
        val st = box.style
        val bg = st?.get(NNProp.backgroundColor)?.color?.let { c -> "#%02x%02x%02x".format(Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)) } ?: "-"
        return "bg $bg border ${(st?.get(NNProp.borderTopWidth)?.number ?: 0.0).toInt()}"
    }
    val failures = ArrayList<String>()
    d.loadSheets(payload(listOf("/_next/static/chunks/r.css", "/_next/static/chunks/b.css")))
    d.setStyles(scoped, fonts)
    val swapped = seen()
    if (swapped != "bg #00ff00 border 2") failures.add("a new table keeps the document's route-scoped sheets (from its links): $swapped (MAIN: bg #e5e7eb border 0)")
    val shown = d.shownSheets // (NNScreen.render: what a segment swap parks)
    d.loadSheets(payload(listOf("/_next/static/chunks/a.css"))) // another root layout's page (no r.css): a new set
    val other = seen()
    if (other != "bg #ff0000 border 0") failures.add("another root layout's payload in the new table: $other (wanted bg #ff0000 border 0)")
    // style-table-navigation: Android swaps another root layout's page in as a segment of the same screen (root layouts
    // in route groups: Edge's landing and /login); back restores the parked segment with the sheets it was shown with
    // (NNScreen.ParkedSegment.sheets). Before, the segment came back under the other root layout's set (Edge's landing
    // with edge.css: white sections, a grey header).
    d.showSheets(shown)
    val back = seen()
    if (back != "bg #00ff00 border 2") failures.add("back on the parked segment: its own sheets again: $back (wanted bg #00ff00 border 2)")
    val shownAgain = d.shownSheets
    d.loadSheets(payload(listOf("/_next/static/chunks/a.css")))
    d.setStyles(NNStyleTable(File(args[0], "route-sheets.json").readBytes()), fonts) // dev's next table meanwhile
    d.showSheets(shownAgain)
    val backNewTable = seen()
    if (backNewTable != "bg #00ff00 border 2") failures.add("back after a new table: the set built again from its links: $backNewTable (wanted bg #00ff00 border 2)")
    // style-table-navigation: one root layout, dev's next table between two payloads: a set recorded with the old table
    // shows the document's set (NNSheetSet.successor), with what it inserted since (iOS's twin; Chrome keeps every sheet)
    val one = NNDocument(NNStyleTable(File(args[0], "route-sheets.json").readBytes()), fonts, NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    one.schedule = { pending.add(it) }
    val box2 = one.createElement("div", mapOf("className" to NNValue.Str("scoped")))
    val html2 = one.createElement("html"); val body2 = one.createElement("body")
    one.append(box2, body2); one.append(body2, html2); one.setRoot(html2)
    fun seen2(): String {
        one.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run()
        val st = box2.style
        val bg = st?.get(NNProp.backgroundColor)?.color?.let { c -> "#%02x%02x%02x".format(Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)) } ?: "-"
        return "bg $bg border ${(st?.get(NNProp.borderTopWidth)?.number ?: 0.0).toInt()}"
    }
    one.loadSheets(payload(listOf("/_next/static/chunks/r.css")))
    val x = seen2(); val entry = one.shownSheets
    one.setStyles(NNStyleTable(File(args[0], "route-sheets.json").readBytes()), fonts)
    one.loadSheets(payload(listOf("/_next/static/chunks/r.css", "/_next/static/chunks/b.css")))
    val y = seen2()
    one.showSheets(entry)
    val backOne = seen2()
    if (x != "bg #e5e7eb border 2" || y != "bg #00ff00 border 2" || backOne != "bg #00ff00 border 2")
        failures.add("a set of the old table shows the document's, with the sheets since: $x, $y, back $backOne (wanted bg #e5e7eb border 2, bg #00ff00 border 2, back bg #00ff00 border 2)")
    // style-table-navigation fix (skeptic §2): a page whose root layout links no stylesheet, dev's next table, another
    // root layout's page (r.css: root-scoped), back: the bare page's set again, empty (Chrome: no stylesheet). MAIN kept
    // r.css (border 2): showSheets returned on the entry's empty links. And its own root layout's page over it (b.css, not
    // root-scoped), back: the document keeps b.css, as Chrome's document keeps every sheet a navigation inserted.
    for ((name, css, want) in listOf(Triple("another root layout's page", "/_next/static/chunks/r.css", "bg #e5e7eb border 0"),
                                     Triple("its own root layout's page", "/_next/static/chunks/b.css", "bg #00ff00 border 0"))) {
        for (after in listOf(false, true)) {
            val bare = NNDocument(NNStyleTable(File(args[0], "route-sheets.json").readBytes()), fonts, NNStyleEnv(dark = false, width = 402.0, height = 874.0))
            bare.schedule = { pending.add(it) }
            val b = bare.createElement("div", mapOf("className" to NNValue.Str("scoped")))
            val h = bare.createElement("html"); val bd = bare.createElement("body")
            bare.append(b, bd); bare.append(bd, h); bare.setRoot(h)
            fun seen3(): String {
                bare.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run()
                val st = b.style
                val bg = st?.get(NNProp.backgroundColor)?.color?.let { c -> "#%02x%02x%02x".format(Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)) } ?: "-"
                return "bg $bg border ${(st?.get(NNProp.borderTopWidth)?.number ?: 0.0).toInt()}"
            }
            bare.loadSheets(payload(emptyList()))
            val first = seen3()
            var entry = bare.shownSheets
            bare.setStyles(NNStyleTable(File(args[0], "route-sheets.json").readBytes()), fonts)
            if (after) entry = bare.shownSheets
            bare.loadSheets(payload(listOf(css)))
            bare.showSheets(entry)
            val backBare = seen3()
            if (first != "bg #e5e7eb border 0" || backBare != want)
                failures.add("a page without stylesheets, a new table (entry recorded ${if (after) "after" else "before"} it), $name, back: $first, back $backBare (wanted bg #e5e7eb border 0, back $want)")
        }
    }
    for (f in failures) println("FAIL island-page-white-flash: $f")
    println("island-page-white-flash sheet relink: ${9 - failures.size}/9 passed")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

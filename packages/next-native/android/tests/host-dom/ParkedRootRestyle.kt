// edge-logged-in-2 item 9 through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's "back over
// another root layout" block. Going back over another root layout's page restyles only what differs: Edge's /login (the
// product root layout) over its landing, one <html> and <body> (each layout's props set on them), the landing parked in
// its segment (a `display: contents` wrapper) and put back by NNScreen.restoreSegment. MAIN restyled the whole landing as
// the back began (showSheets dropped every element's rules, `insert` dirtied the whole subtree and <body>'s change forced
// each element below it). Usage: java … ParkedRootRestyleKt <ios/Tests/Style/fixtures> (yoga-fixtures/run.sh).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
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
    val table = NNStyleTable(File(args[0], "route-sheets.json").readBytes())
    val d = NNDocument(table, fonts, NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    fun payload(css: List<String>) = NNRoutePayload(NNRoutePayload.Kind.INITIAL, "B", "/", emptyList(), NNRouteMetadata(),
        NNRouteResources(css = css.map { "/_next/static/chunks/$it.css" }.toMutableList()), emptyList(), true)
    fun bodyColor(c: String) = mapOf<String, NNValue?>("style" to NNValue.Obj(mapOf("color" to NNValue.Str(c))))
    fun hex(el: NNElement, p: NNProp) = el.style?.get(p)?.color?.let { c -> "#%02x%02x%02x".format(Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)) } ?: "-"
    val html = d.createElement("html"); val body = d.createElement("body", mapOf("style" to NNValue.Obj(mapOf("color" to NNValue.Str("#0000ff")))))
    d.append(body, html)
    fun page(): Triple<NNElement, NNElement, NNElement> {
        val wrapper = d.createElement("nn-slot"); val box = d.createElement("div", mapOf("className" to NNValue.Str("scoped")))
        val text = d.createElement("div") // (a block: no text run, whose fonts the host JVM lacks)
        d.append(text, box); d.append(box, wrapper)
        repeat(3) { d.append(d.createElement("p"), box) }
        return Triple(wrapper, box, text)
    }
    val failures = ArrayList<String>()
    d.loadSheets(payload(listOf("a", "r"))) // the landing's root layout and page
    val (landing, landingBox, landingText) = page()
    d.append(landing, body)
    d.setRoot(html); flush()
    // the login: another root layout's page in the landing's place (NNScreen.swapSegment parks it)
    val landingSheets = d.shownSheets
    d.loadSheets(payload(listOf("b")))
    d.setProps(body, bodyColor("#ff0000"))
    val (login, loginBox, _) = page()
    d.insert(login, body, landing); d.detachElement(landing); flush()
    if (hex(loginBox, NNProp.color) != "#ff0000") failures.add("the login's body color: ${hex(loginBox, NNProp.color)}")
    // back (NNScreen.restoreSegment: showSheets, the root props, reattach)
    val before = d.styleComputes
    d.showSheets(landingSheets)
    d.setProps(body, bodyColor("#0000ff"))
    d.reattach(landing, body, login); d.detachElement(login)
    flush()
    val computes = d.styleComputes - before
    if (computes != 3) failures.add("back over another root layout: $computes styles computed (<html> with the landing's sheets again, <body>, the landing's segment; MAIN: 8, its whole tree)")
    if (hex(landingBox, NNProp.backgroundColor) != "#ff0000" || landingBox.style?.get(NNProp.borderTopWidth)?.number != 2.0 || hex(landingText, NNProp.color) != "#0000ff")
        failures.add("back over another root layout: the landing as it was: ${hex(landingBox, NNProp.backgroundColor)} ${landingBox.style?.get(NNProp.borderTopWidth)?.number} ${hex(landingText, NNProp.color)}")
    // a change of <body> after it still reaches the landing (the kept styles are those of an equal parent only)
    d.setProps(body, bodyColor("#00ff00")); flush()
    if (hex(landingText, NNProp.color) != "#00ff00") failures.add("<body>'s next color inherited: ${hex(landingText, NNProp.color)}")
    // the sheets a soft navigation adds to the landing's set still restyle it
    d.loadSheets(payload(listOf("b", "r"))); flush()
    if (hex(landingBox, NNProp.backgroundColor) != "#00ff00") failures.add("b.css added: ${hex(landingBox, NNProp.backgroundColor)}")
    // The screen's part (NNScreen.swapSegmentNow / restoreSegment): Edge's landing <body> has `dark-mode`, a class
    // `.dark-mode .x` rules test, and the landing `color-scheme: dark` where /login has none. The login's <body> props
    // were set with the landing still in the tree (relativesChanged marked all of it dirty), the scheme's change marked
    // the parked landing too (invalidate: every element), and it came back with `insert` (883 elements restyled as the
    // back swipe began). NNScreen now parks the outgoing page before the root and environment change, an environment
    // change skips parked trees, and reattach keeps their styles when the environment is the one they left with.
    val rel = NNStyleTable("""
    {"v": 1, "rem": 16, "inherited": ["color"], "lightDark": true, "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]],
      "div": [[1, "", {"display": "block"}]]},
     "classes": {"t": [[2, "", {"color": "#111111"}], [3, "", {"color": "#eeeeee"}, {"r": [" ", {"c": ["dark-mode"]}]}]], "dark-mode": [], "plain": []}}
    """.toByteArray())
    val r = NNDocument(rel, fonts, NNStyleEnv(dark = false, width = 402.0, height = 874.0, pageScheme = "dark"))
    r.schedule = { pending.add(it) }
    fun rflush() { r.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    val rHtml = r.createElement("html"); val rBody = r.createElement("body", mapOf("className" to NNValue.Str("dark-mode")))
    r.append(rBody, rHtml)
    fun rows(n: Int): Pair<NNElement, List<NNElement>> { // (a segment > the page's element > its rows)
        val seg = r.createElement("nn-segment"); val box = r.createElement("div")
        val list = (0 until n).map { r.createElement("div", mapOf("className" to NNValue.Str("t"))) }
        list.forEach { r.append(it, box) }
        r.append(box, seg)
        return seg to list
    }
    val (lSeg, lRows) = rows(40)
    r.append(lSeg, rBody); r.setRoot(rHtml); rflush()
    val lit = hex(lRows[0], NNProp.color)
    // the push: the landing parked, the login's <body> and environment, the login in (its content new)
    val (pSeg, _) = rows(3)
    r.detachElement(lSeg); r.setProps(rBody, mapOf("className" to NNValue.Str("plain"))); r.env = r.env.copy(pageScheme = "")
    r.append(pSeg, rBody); rflush()
    // back: the login parked, the landing's <body> and environment, the landing reattached
    val rBefore = r.styleComputes
    r.detachElement(pSeg); r.setProps(rBody, mapOf("className" to NNValue.Str("dark-mode"))); r.env = r.env.copy(pageScheme = "dark")
    r.reattach(lSeg, rBody, null); rflush()
    val rComputes = r.styleComputes - rBefore
    if (lit != "#eeeeee" || lRows.any { hex(it, NNProp.color) != "#eeeeee" } || rComputes >= 10)
        failures.add("back over another root layout (the screen's order): $rComputes styles computed (< 10; MAIN: 44, the landing's 40 rows too), rows ${lRows.map { hex(it, NNProp.color) }.distinct()} (lit $lit)")
    // An environment change while a tree is parked restyles it as it comes back: the device turned dark meanwhile, its
    // light-dark() colour follows (iOS: "an environment change while parked")
    val ld = NNStyleTable("""
    {"v": 1, "rem": 16, "inherited": ["color"], "lightDark": true, "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]],
      "div": [[1, "", {"display": "block", "color": {"${'$'}css": "light-dark(#000000, #ffffff)"}}]]}}
    """.toByteArray())
    val e = NNDocument(ld, fonts, NNStyleEnv(dark = false, width = 402.0, height = 874.0, pageScheme = "light dark"))
    e.schedule = { pending.add(it) }
    fun eflush() { e.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    val eHtml = e.createElement("html"); val eBody = e.createElement("body"); val ePage = e.createElement("nn-slot")
    val eps = (0 until 20).map { e.createElement("div") }
    eps.forEach { e.append(it, ePage) }
    e.append(ePage, eBody); e.append(eBody, eHtml); e.setRoot(eHtml); eflush()
    val light = hex(eps[0], NNProp.color)
    e.detachElement(ePage); e.env = e.env.copy(dark = true); eflush()
    val parkedStill = hex(eps[0], NNProp.color)
    e.reattach(ePage, eBody, null); eflush()
    val shown = eps.map { hex(it, NNProp.color) }.distinct()
    e.detachElement(ePage); eflush()
    val eBefore = e.styleComputes
    e.reattach(ePage, eBody, null); eflush()
    val again = e.styleComputes - eBefore
    if (light != "#000000" || parkedStill != light || shown != listOf("#ffffff") || again >= 5)
        failures.add("an environment change while parked: $light parked $parkedStill back $shown, the same environment again: $again styles computed (< 5; MAIN: 21, its insert restyled it whole)")
    if (failures.isEmpty()) println("parked-root-restyle: ok") else { failures.forEach { println("FAIL parked-root-restyle: $it") }; exitProcess(1) }
}

// juno-gap-web-island-fill (+ fix) through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's
// web-island-fill-flex-parent block and its in-flow block. An `h-full` island root with only absolute content (island.js
// `minHeight` 0) takes a flexed / percentage parent's height (NNWebIsland.definiteHeight); in-flow content taller than
// that parent keeps its own height beside the percentage (MAIN's, Chrome: the flex item's `min-height: auto` / the
// overflow scrolls; b0f9231c cut it at the parent's height). Usage: java … WebIslandFillKt (yoga-fixtures/run.sh).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import dev.nextnative.web.NNWebIsland
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""
{"v": 1, "rem": 16, "inherited": [], "local": [],
 "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]]},
 "classes": {"col": [[10, "", {"display": "flex", "flexDirection": "column", "height": 600}]], "head": [[12, "", {"height": 120}]],
   "grow": [[13, "", {"flexGrow": 1, "flexShrink": 1, "flexBasis": "0%"}]], "ovf": [[14, "", {"overflowY": "auto"}]],
   "row": [[15, "", {"display": "flex", "height": 300}]], "side": [[16, "", {"width": 100}]], "hfull": [[17, "", {"height": "100%"}]], "minh": [[18, "", {"minHeight": 120}]],
   "hscreen": [[19, "", {"height": 778}]], "center": [[20, "", {"display": "flex", "alignItems": "center", "justifyContent": "center"}]]}}
""".toByteArray())
    fun page(rootClass: String, fills: Double = 1.0, htmlClass: String = rootClass, cap: Double = 0.0, frame: Boolean = false, build: (web: (String, Double) -> NNElement, el: (String, List<NNElement>) -> NNElement) -> List<NNElement>): List<Float> {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
        val islands = ArrayList<Pair<NNElement, Double>>()
        val tops = build({ module, minHeight ->
            d.createElement("nn-web", mapOf("module" to NNValue.Str("[project]/m-flow-$module.tsx"), "props" to NNValue.Str("{}"))).also { islands.add(it to minHeight) }
        }, { cls, kids -> d.createElement("div", mapOf("className" to NNValue.Str(cls))).also { e -> kids.forEach { d.append(it, e) } } })
        val body = d.createElement("body", mapOf("className" to NNValue.Str(rootClass)))
        tops.forEach { d.append(it, body) }
        val html = d.createElement("html", mapOf("className" to NNValue.Str(htmlClass)))
        d.append(body, html)
        d.setRoot(html)
        flush()
        for ((e, minHeight) in islands) {
            e.web!!.sized(minHeight.toFloat())
            e.web!!.didRender()
            e.web!!.measured(NNWebIsland.Metrics(width = if (cap > 0) 300f else 0f, fillsWidth = true, fillsHeight = fills, grow = 0.0, empty = false, minHeight = minHeight, maxWidth = cap))
        }
        flush()
        if (frame) return islands.flatMap { listOf(it.first.box?.layoutFrame?.get(0) ?: -1f, it.first.box?.layoutFrame?.get(2) ?: -1f) }
        return islands.map { it.first.box?.layoutFrame?.get(3) ?: -1f }
    }
    val failures = ArrayList<String>()
    // An external startup script held the web form's first render. Only that island reserves space, and
    // neither the module's next instance nor the automation tree should see the spinner as content.
    fun waitingPage(module: String, height: Float? = null, spacer: Boolean = false): Pair<NNWebIsland, () -> Float> {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        d.schedule = {}
        val el = d.createElement("nn-web", mapOf("module" to NNValue.Str(module), "props" to NNValue.Str("{}")))
        val body = d.createElement("body", emptyMap())
        if (spacer) d.append(d.createElement("div", mapOf("style" to NNValue.Obj(mapOf("height" to NNValue.Number(670.0))))), body)
        d.append(el, body)
        d.setRoot(d.createElement("html", emptyMap()).also { d.append(body, it) })
        d.flush()
        val island = el.web!!
        if (height != null) island.sized(height)
        return island to { d.flush(); el.box!!.layoutFrame[3] }
    }
    // A promoted absolute-only root adds its own top offset inside the web page.
    val (button, flushButton) = waitingPage("absolute", spacer = true)
    button.didRender()
    button.measured(NNWebIsland.Metrics(0f, false, 0.0, 0.0, true, body = List(4) { 0.0 }))
    val h = flushButton()
    val y = button.element.box?.layoutFrame?.get(1)
    if (y != 0f || h != 0f) failures.add("absolute page control after 670 px: y=$y height=$h, expected both zero")

    val (slow, height) = waitingPage("slow")
    val initial = height()
    slow.setBootWaiting(true)
    if (initial != 0f || height() != 36f || slow.takesTab || slow.automationInfo("")["height"] != 0.0)
        failures.add("a waiting island reserves 36 px without rendering or publishing a content height")
    if (waitingPage("slow").second() != 0f) failures.add("the waiting island leaked its height to another page")
    slow.setBootWaiting(false)
    if (height() != 0f) failures.add("a reset before render must release the placeholder")
    waitingPage("known", 187f)
    val (known, cachedHeight) = waitingPage("known")
    known.setBootWaiting(true)
    if (cachedHeight() != 187f) failures.add("a waiting island shrank its known height")
    known.sized(18f)
    known.setBootWaiting(false)
    known.didRender()
    if (cachedHeight() != 18f || !known.takesTab) failures.add("the first render replaces the reservation with the actual height")

    // absolute content (minHeight 0): the flexed / stretched parent's height (b0f9231c; MAIN 0)
    val absolute = page("") { web, el -> listOf(
        el("col", listOf(el("head", emptyList()), el("grow", listOf(web("abs-col", 0.0))))),
        el("row", listOf(el("side", emptyList()), el("grow", listOf(web("abs-row", 0.0))))),
    ) }
    if (absolute != listOf(480f, 300f)) failures.add("h-full absolute content in a flex-1 area of a 600 px column / a stretched 300 px row item: $absolute, [480, 300] expected")
    // in-flow content: its own height when taller (MAIN 900 / 900; b0f9231c 600 / 300), the area's when shorter
    val flow = page("") { web, el -> listOf(
        el("col", listOf(el("head", emptyList()), el("grow", listOf(web("col900", 900.0))))),
        el("row", listOf(el("side", emptyList()), el("grow ovf", listOf(web("row900", 900.0))))),
        el("col", listOf(el("head", emptyList()), el("grow", listOf(web("col200", 200.0))))),
    ) }
    if (flow != listOf(900f, 900f, 480f)) failures.add("h-full in-flow content 900 / 900 / 200 px in a 480 px flex-1 area, a 300 px overflow-y row item, a 480 px area: $flow, [900, 900, 480] expected (b0f9231c [600, 300, 480])")
    val chain = page("hfull") { web, el -> listOf(el("hfull", listOf(web("chain2400", 2400.0)))) } + page("hfull") { web, el -> listOf(el("hfull", listOf(web("chain0", 0.0)))) }
    if (chain != listOf(2400f, 874f)) failures.add("html/body/div height: 100%: 2400 px in-flow content / absolute content: $chain, [2400, 874] expected (b0f9231c [874, 874])")
    // docs-sync-4 fix: a px parent keeps the root at its height (in-flow content cut; Chrome paints the overflow)
    val px = page("") { web, el -> listOf(el("head", listOf(web("px900", 900.0)))) }
    if (px != listOf(120f)) failures.add("h-full in-flow content 900 px in a 120 px parent: $px, [120] expected (the skill / LIMITS state the cut)")
    // content that does not fill keeps its height in a px parent and overflows it, as in Chrome (whole-page-island-blank;
    // it was cut at 120); it scrolls in an overflow-y px parent
    val pxRoot = page("", fills = 0.0) { web, el -> listOf(el("head", listOf(web("px900root", 900.0))), el("head ovf", listOf(web("px900scroll", 900.0)))) }
    if (pxRoot != listOf(900f, 900f)) failures.add("a 900 px island root (no h-full) in a 120 px parent / an overflow-y one: $pxRoot, [900, 900] expected (MAIN [120, 900])")
    // the workaround the skill gives: min-h-* on the parent instead of its px height (h-full of an auto-height box is auto)
    val minH = page("") { web, el -> listOf(el("minh", listOf(web("minh900", 900.0)))) } + page("", fills = 0.0) { web, el -> listOf(el("minh", listOf(web("minh900root", 900.0)))) }
    if (minH != listOf(900f, 900f)) failures.add("900 px h-full / plain island content in a min-height: 120 px parent: $minH, [900, 900] expected")
    // whole-page-island-blank: a whole-page island under `<html class="h-screen">` keeps its content's height (the page
    // scrolls to it, as the root block overflows <html> in Chrome); Yoga's at-most measure cut it to one screen (MAIN 778)
    val whole = page("", fills = 0.0, htmlClass = "hscreen") { web, _ -> listOf(web("whole3430", 3430.0)) }
    if (whole != listOf(3430f)) failures.add("a 3430 px whole-page island under a 778 px <html>: $whole, [3430] expected (MAIN [778])")
    // edge-appshell-and-island-geometry (twin of ios/Tests/DOM's "web island max-width"): a root that fills the width up to
    // a max-width (`w-full max-w-[384px]`, island.js `maxWidth`) is capped there and its `justify-center` row centres it
    // (Edge's login form: the whole 402 px row, the form at its left edge); with no cap it takes the row
    val capped = page("", fills = 0.0, cap = 384.0, frame = true) { web, el -> listOf(el("center", listOf(web("cap384", 600.0)))) } +
        page("", fills = 0.0, frame = true) { web, el -> listOf(el("center", listOf(web("nocap", 600.0)))) }
    if (capped != listOf(9f, 384f, 0f, 402f)) failures.add("a w-full max-w-[384px] island / an uncapped one in a justify-center row (x, width): $capped, [9, 384, 0, 402] expected (MAIN [0, 402, 0, 402])")
    for (f in failures) println("FAIL juno-gap-web-island-fill: $f")
    println("juno-gap-web-island-fill: ${14 - failures.size}/14 passed")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

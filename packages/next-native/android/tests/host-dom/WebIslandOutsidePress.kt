// edge-logged-in-2: a touch on a web island is a press outside native's open inline popover, as a tap anywhere on the
// web's one document (Base UI's outside press). Edge's profile menu stayed open on a tap over the Watchlist / Portfolio
// islands (MAIN: no dismiss). An island inside the popup closes nothing. The twin of ios/Tests/DOM's edge-logged-in-2
// block. Usage: java … WebIslandOutsidePressKt (yoga-fixtures/run.sh).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]],
        "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    val log = ArrayList<String>()
    d.delegate = object : NNDocumentDelegate {
        override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
            if (event == "dismiss") element.props["for"]?.string?.let { log.add("$it:${payload["reason"]}") }
            return NNDocument.HANDLED
        }
    }
    fun el(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
    }
    fun web(name: String) = el("nn-web", mapOf("module" to NNValue.Str("[project]/m-press-$name.tsx"), "props" to NNValue.Str("{}")))
    val inMenu = web("in-menu")
    val page = web("page")
    val menu = el("nn-overlay", mapOf("kind" to NNValue.Str("popover"), "for" to NNValue.Str("pop"), "open" to NNValue.Bool(false), "modal" to NNValue.Bool(false)),
        listOf(el("div", mapOf("\$nnPart" to NNValue.Str("positioner")), listOf(el("div", mapOf("\$nnPart" to NNValue.Str("popup")), listOf(inMenu))))))
    d.setRoot(el("html", emptyMap(), listOf(el("body", emptyMap(), listOf(page, menu)))))
    flush()
    d.setProps(menu, mapOf("open" to NNValue.Bool(true))); flush()
    val failures = ArrayList<String>()
    val inMenuWeb = inMenu.web
    val pageWeb = page.web
    if (inMenuWeb == null || pageWeb == null) failures.add("no NNWebIsland for the nn-web elements")
    inMenuWeb?.pressed(); flush()
    if (log.isNotEmpty()) failures.add("a touch on an island inside the open popover closes nothing: $log")
    log.clear()
    pageWeb?.pressed(); flush()
    if (log != listOf("pop:outside-press")) failures.add("a touch on a web island outside the popover closes it (MAIN: none): $log")
    if (failures.isEmpty()) { println("web island outside press: 2/2 ok"); return }
    failures.forEach { println("FAIL $it") }
    exitProcess(1)
}

// vela-copy-a11y through the Kotlin runtime's NNDocument on the host JVM: the twin of
// ios/Tests/DOM's vela-copy-a11y block. A web island whose page has nothing in flow (Vela's cookie banner, a
// createPortal to the body) is a Tab stop at its place while its portals draw (NNWebIsland.overlayDrawn, set by the
// page's `overlay` message), not while nothing shows. MAIN: never a stop. Usage: java … AbsentIslandTabKt (yoga-fixtures/run.sh).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNFocus
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import dev.nextnative.web.NNWebIsland
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [], "local": [],
 "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "button": [[1, "", {"display": "block", "height": 30}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    fun button(id: String) = d.createElement("button", mapOf("id" to NNValue.Str(id)))
    val banner = d.createElement("nn-web", mapOf("module" to NNValue.Str("[project]/pca11y-banner.tsx"), "props" to NNValue.Str("{}")))
    val body = d.createElement("body", emptyMap())
    listOf(button("a"), banner, button("b")).forEach { d.append(it, body) }
    val html = d.createElement("html", emptyMap()); d.append(body, html); d.setRoot(html)
    flush()
    val web = banner.web!!
    web.didRender()
    web.measured(NNWebIsland.Metrics(width = 0f, fillsWidth = false, fillsHeight = 0.0, grow = 0.0, empty = true))
    flush()
    fun order() = NNFocus.order(d).joinToString(" ") { NNFocus.label(it) }
    val hidden = order()
    web.overlayDrawn = true
    val shown = order()
    web.overlayDrawn = false
    val gone = order()
    if (hidden == "#a #b" && shown == "#a nn-web #b" && gone == "#a #b") { println("AbsentIslandTab: pass"); return }
    println("AbsentIslandTab: FAIL: an island with nothing in flow: Tab order $hidden / while its portal draws $shown / after $gone (expected #a #b / #a nn-web #b / #a #b)")
    exitProcess(1)
}

// juno-map-memory fix through the Kotlin runtime's NNDocument on the host
// JVM: the twin of ios/Tests/DOM's "juno-map-memory fix" block. A web island out of sight gives its page back only when
// its screen is away (NNScreen.parked) or its segment left the document (a same-layout link push parks it:
// NNWebIsland.inDocument false); one its own shown page hides with `display: none` or `visibility: hidden` stays in the
// document, so it keeps its page and state, as on the web. Before the fix the release only asked whether the view was
// shown: `visibility: hidden` released it. Usage: java … IslandAwayInDocumentKt (yoga-fixtures/run.sh).

import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [], "local": [],
 "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]]},
 "classes": {"gone": [[1, "", {"display": "none"}]], "unseen": [[1, "", {"visibility": "hidden"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    fun island(name: String) = d.createElement("nn-web", mapOf("module" to NNValue.Str("[project]/$name.tsx"), "props" to NNValue.Str("{}")))
    fun wrap(cls: String?, child: dev.nextnative.dom.NNElement) =
        d.createElement("div", if (cls != null) mapOf("className" to NNValue.Str(cls)) else emptyMap()).also { d.append(child, it) }
    val shown = island("shown"); val gone = island("gone"); val unseen = island("unseen"); val parked = island("parked")
    val segment = wrap(null, parked)
    val body = d.createElement("body", emptyMap())
    listOf(wrap(null, shown), wrap("gone", gone), wrap("unseen", unseen), segment).forEach { d.append(it, body) }
    val html = d.createElement("html", emptyMap()); d.append(body, html); d.setRoot(html)
    flush()
    val before = listOf(shown, gone, unseen, parked).map { it.web!!.inDocument() }
    d.detachElement(segment) // a same-layout push parks the segment (NNScreen.swapSegment's park)
    flush()
    val after = listOf(shown, gone, unseen, parked).map { it.web!!.inDocument() }
    val expected = listOf(true, true, true, false)
    if (before == listOf(true, true, true, true) && after == expected) { println("IslandAwayInDocument: pass"); return }
    println("IslandAwayInDocument: FAIL in the document (shown, display: none, visibility: hidden, parked segment) before the park $before, after $after (want $expected)")
    exitProcess(1)
}

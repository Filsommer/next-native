// island-error-boundary fix (skeptic: no twin guard) through the Kotlin runtime's NNDocument on the host JVM: the twin of
// ios/Tests/DOM's "island-error-boundary fix" block. A web island's page reports a render error (island.js
// fail("render"), release builds too); NNWebIslandView.reportError takes webIslandRenderError (web/NNWebIsland.kt): the
// error.tsx above the island (`[caught error.tsx]`), else global-error.js in place of the page (NNScreen.showClientError
// with `global`, `[island <module>]`); notFound() its fallback; a redirect() nothing; an island the first swap removed
// (two throwing islands) nothing more. Before (f019d4d0): only an island under an error.tsx showed anything. NNScreen
// needs an APK's bundle: `segment` walks as NNScreen.errorSegment, `show` records the call (and the global swap: the
// page leaves the document). Usage: java … WebIslandRenderErrorKt (yoga-fixtures/run.sh).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import dev.nextnative.web.webIslandRenderError
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [], "local": [],
 "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "nn-segment": [[1, "", {"display": "block"}]]}, "classes": {}}""".toByteArray())
    // what the screen does after island(s) `throwing` report (name, message, digest): the log tags and the swaps
    fun run(error: Boolean, islands: List<String>, throwing: List<Triple<String, String, String?>>): String {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
        val props = mutableMapOf<String, NNValue>("depth" to NNValue.Number(1.0),
            "httpFallbacks" to NNValue.Obj(mapOf("404" to NNValue.Str("not-found"))))
        if (error) props["errorComponent"] = NNValue.Obj(mapOf("id" to NNValue.Str("app/e/error.tsx")))
        val segment = d.createElement("nn-segment", props)
        val elements = islands.map { d.createElement("nn-web", mapOf("module" to NNValue.Str("[project]/app/$it.tsx"), "props" to NNValue.Str("{}"))) }
        elements.forEach { d.append(it, segment) }
        val body = d.createElement("body", emptyMap()); d.append(segment, body)
        val html = d.createElement("html", emptyMap()); d.append(body, html); d.setRoot(html)
        flush()
        fun errorSegment(island: NNElement, digest: String?): NNElement? { // NNScreen.errorSegment's walk
            val status = digest?.takeIf { it.startsWith("NEXT_HTTP_ERROR_FALLBACK;") }?.substringAfter(';')
            var el = island.parent
            while (el != null && !(el.tag == "nn-segment" &&
                    if (status != null) el.props["httpFallbacks"]?.obj?.get(status) != null else el.props["errorComponent"]?.obj?.get("id")?.string != null)) el = el.parent
            return el
        }
        val out = mutableListOf<String>()
        for ((name, message, digest) in throwing) {
            val island = elements[islands.indexOf(name)].web ?: return "no island $name"
            val tag = webIslandRenderError(island, message, digest, ::errorSegment) { e, m, dg ->
                val at = errorSegment(e, dg)
                out.add(if (at != null) "segment($m)" else "global($m)")
                if (at == null) { d.detachElement(segment); flush() } // global-error.js in place of the page
            }
            out.add("[$tag]")
        }
        return out.joinToString(" ")
    }
    val cases = listOf(
        "error.tsx" to (run(true, listOf("w"), listOf(Triple("w", "SKBOOM", null))) to "segment(SKBOOM) [caught error.tsx]"),
        "global-error" to (run(false, listOf("w"), listOf(Triple("w", "SKBOOM", null))) to "global(SKBOOM) [island [project]/app/w.tsx]"),
        "notFound()" to (run(true, listOf("w"), listOf(Triple("w", "NEXT_HTTP_ERROR_FALLBACK;404", "NEXT_HTTP_ERROR_FALLBACK;404")))
            to "segment(NEXT_HTTP_ERROR_FALLBACK;404) [caught error.tsx]"),
        "redirect()" to (run(false, listOf("w"), listOf(Triple("w", "NEXT_REDIRECT", "NEXT_REDIRECT;replace;/;307;"))) to "[island [project]/app/w.tsx]"),
        "two islands" to (run(false, listOf("a", "b"), listOf(Triple("a", "SKBOOM-A", null), Triple("b", "SKBOOM-B", null)))
            to "global(SKBOOM-A) [island [project]/app/a.tsx] [island [project]/app/b.tsx]"),
    )
    val failed = cases.filter { (_, v) -> v.first != v.second }
    if (failed.isEmpty()) { println("WebIslandRenderError: pass"); return }
    for ((name, v) in failed) println("WebIslandRenderError: FAIL $name: ${v.first} (want ${v.second})")
    exitProcess(1)
}

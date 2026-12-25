// top-edge-fade-at-rest fix through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's `TLS`
// block. A named scroll timeline through `timeline-scope` (Scroll-driven Animations 1 §4.2): Halo's chat header sits
// beside its list and fades its bar in on the list's timeline (the column scopes `--edge`, the list names it). The bar's
// animation follows the list's box; two lists naming it in one scope, or a nearer ancestor naming it without
// scrolling: inactive (no animation). MAIN: timeline-scope was ignored (no animation). Usage: java … TimelineScopeKt
// (yoga-fixtures/run.sh compiles it with the runtime).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""
    {"v": 1, "rem": 16, "inherited": [],
     "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]]},
     "classes": {"col": [[10, "", {"display": "flex", "flexDirection": "column", "height": 300, "timelineScope": ["--edge"]}]],
       "head": [[11, "", {"height": 40}]],
       "bar": [[12, "", {"height": 40, "opacity": 0, "animationName": ["tlsfade"], "animationDuration": [0], "animationTimingFunction": ["linear"],
                 "animationFillMode": ["both"], "animationTimeline": ["--edge"], "animationRangeStart": [0], "animationRangeEnd": [24]}]],
       "list": [[13, "", {"overflowY": "auto", "height": 100, "flexShrink": 0, "scrollTimelineName": "--edge"}]],
       "tall": [[14, "", {"height": 480}]],
       "own": [[16, "", {"scrollTimelineName": "--edge"}]]},
     "keyframes": {"tlsfade": [[0, {"opacity": 0}], [1, {"opacity": 1}]]}}
    """.toByteArray())
    var failures = 0
    fun check(ok: Boolean, message: () -> String) { if (!ok) { failures++; println("TimelineScope: FAIL ${message()}") } }
    // the bar's timeline scroller (the list's box when resolved) and the list, for a column with `extra` lists
    fun run(extra: Boolean = false, ownName: Boolean = false): Pair<Any?, Any?> {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        fun el(cls: String, kids: List<NNElement> = emptyList()): NNElement {
            val e = d.createElement("div", mapOf("className" to NNValue.Str(cls))); for (k in kids) d.append(k, e); return e
        }
        val bar = el("bar")
        val list = el("list", listOf(el("tall")))
        val col = el("col", listOf(el(if (ownName) "head own" else "head", listOf(bar)), list) + if (extra) listOf(el("list", listOf(el("tall")))) else emptyList())
        val html = d.createElement("html"); val body = d.createElement("body")
        d.append(col, body); d.append(body, html)
        d.setRoot(html); d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run()
        val tl = bar.box?.animations?.timelines?.firstOrNull()
        return (if (tl == null) "none" else tl.scroll?.scroller ?: "page") to list.box
    }
    val (scoped, list) = run()
    check(list != null && scoped === list) { "a sibling list's timeline through timeline-scope: the bar follows ${scoped}, the list's box $list expected" }
    check(run(extra = true).first == "none") { "two lists naming --edge in one scope: inactive, no animation: ${run(extra = true).first}" }
    check(run(ownName = true).first == "none") { "the bar's own ancestor names --edge (not a scroller): the nearest wins, inactive: ${run(ownName = true).first}" }
    if (failures > 0) exitProcess(1)
    println("TimelineScope: all checks passed")
}

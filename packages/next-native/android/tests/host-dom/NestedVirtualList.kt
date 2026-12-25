// edge-island-ref-props-fix: a virtual list's row that holds a virtual list of its own. Building the row on a scroll
// (NNDocument.updateVirtualLists -> NNVirtualList.update -> sync) adds the inner list to `collectingLists`, which was
// the very ArrayList updateVirtualLists iterated: ConcurrentModificationException on nn-core, the app gone (Edge's
// landing on Android, 2 s after its first render). iOS iterates a copy (a Swift array is a value). Fails on the parent.
// Usage: java … NestedVirtualListKt (yoga-fixtures/run.sh)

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
    val failures = ArrayList<String>()
    fun check(ok: Boolean, what: String) { if (!ok) failures.add(what) }
    val table = NNStyleTable("""
    {"v": 1, "rem": 16, "inherited": ["color"], "local": [],
     "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]]},
     "classes": {
       "row": [[10, "", {"display": "block", "height": 100, "--native-virtual-list": "on"}]],
       "inner": [[10, "", {"display": "block", "height": 50, "--native-virtual-list": "on"}]]
     }}
    """.toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val queue = ArrayList<Runnable>()
    d.schedule = { queue.add(it) }
    fun drain() { var n = 0; while (queue.isNotEmpty() && n++ < 50) { val r = ArrayList(queue); queue.clear(); r.forEach { it.run() } } }
    fun el(tag: String, cls: String = "", kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, if (cls.isEmpty()) emptyMap() else mapOf("className" to NNValue.Str(cls))); for (k in kids) d.append(k, e); return e
    }
    val innerRows = (0 until 300).map { el("div", "inner") }
    val inner = el("div", "", innerRows)
    val rows = (0 until 300).map { i -> if (i == 150) el("div", "", listOf(inner)) else el("div", "row") }
    val outer = el("div", "", rows)
    d.setRoot(el("html", "", listOf(el("body", "", listOf(outer)))))
    try {
        d.flush(); drain()
        check(outer.virtual != null, "the outer rows are not a virtual list")
        d.setVisibleRect(15000.0, 15874.0); drain() // row 150 (the inner list) comes into the window
        d.flush(); drain()
        check(inner.virtual != null, "the inner rows are not a virtual list")
        check(outer.virtual?.styledRows?.contains(rows[150]) == true, "the row holding the inner list was not built")
        d.setVisibleRect(16000.0, 16874.0); drain(); d.flush(); drain() // and scrolled inside it
    } catch (e: Throwable) {
        failures.add("threw: $e")
    }
    if (failures.isEmpty()) println("NestedVirtualList: all 3 checks passed")
    else { failures.forEach { println("FAIL $it") }; exitProcess(1) }
}

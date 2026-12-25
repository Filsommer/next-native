// contrarian-review-merge-2 fix round ( 'Fix round'): Android marks the
// structurally matched siblings of a changed parent once per flush (NNDocument.structuralChanged, 12B). A virtual list
// builds a row on a scroll (NNVirtualList.build -> NNDocument.syncRow, force) without a flush: an <li> appended inside a
// row that is scrolled back in before the flush the append queued must not resolve the row with its old structure
// (li:last-child stays on the old last <li>: 1,1,0.5,0.5 instead of 1,1,1,0.5). And dispose() leaves no parent pending.
// The cr2m skeptic's probe (StructProbe.kt, case 1 and 3). Usage: java … VirtualRowStructuralKt (yoga-fixtures/run.sh)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNProp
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
     "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "ul": [[1, "", {"display": "block"}]],
       "li": [[1, "", {"display": "block", "height": 20}]], "div": [[1, "", {"display": "block"}]]},
     "classes": {
       "row": [[10, "", {"display": "block", "height": 100, "--native-virtual-list": "on"}]],
       "last": [[10, "", {"opacity": 1}], [11, "", {"opacity": 0.5}, {"p": ["last"]}]]
     }}
    """.toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val queue = ArrayList<Runnable>()
    d.schedule = { queue.add(it) }
    fun drain() { var n = 0; while (queue.isNotEmpty() && n++ < 50) { val r = ArrayList(queue); queue.clear(); r.forEach { it.run() } } }
    fun el(tag: String, cls: String = "", kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, if (cls.isEmpty()) emptyMap() else mapOf("className" to NNValue.Str(cls))); for (k in kids) d.append(k, e); return e
    }
    fun ops(p: NNElement) = p.children.filter { !it.isText }.joinToString(",") { e ->
        e.style?.get(NNProp.opacity)?.number?.let { if (it == 0.5) "0.5" else "1" } ?: "-"
    }
    val uls = (0 until 300).map { el("ul", "", (0 until 3).map { el("li", "last") }) }
    val rows = uls.map { el("div", "row", listOf(it)) }
    val list = el("div", "", rows)
    d.setRoot(el("html", "", listOf(el("body", "", listOf(list)))))
    d.flush(); drain()
    check(list.virtual != null, "the rows are not a virtual list")
    check(ops(uls[0]) == "1,1,0.5", "first build: ${ops(uls[0])} (want 1,1,0.5)")
    d.setVisibleRect(20000.0, 20874.0); drain()
    check(list.virtual?.styledRows?.contains(rows[0]) == false, "row 0 still built after the scroll down")
    d.append(el("li", "last"), uls[0]) // a commit: a 4th <li> in row 0, its flush queued
    d.setVisibleRect(0.0, 874.0) // scrolled back before that flush: row 0 is built again
    check(list.virtual?.styledRows?.contains(rows[0]) == true, "row 0 not built again on the scroll back")
    check(ops(uls[0]) == "1,1,1,0.5", "row built before the flush: ${ops(uls[0])} (want 1,1,1,0.5)")
    drain(); d.flush()
    check(ops(uls[0]) == "1,1,1,0.5", "after the flush: ${ops(uls[0])} (want 1,1,1,0.5)")
    // dispose with an insert pending: nothing of the freed tree stays in the pending set
    val holder = el("div"); val p = el("ul", "", (0 until 3).map { el("li", "last") }); d.append(p, holder)
    val d2root = el("html", "", listOf(el("body", "", listOf(holder))))
    d.setRoot(d2root); d.flush(); drain()
    d.append(el("li", "last"), p)
    d.dispose()
    val pending = NNDocument::class.java.getDeclaredField("structuralChanged").also { it.isAccessible = true }.get(d) as Set<*>
    check(pending.isEmpty(), "dispose() kept ${pending.size} parent(s) pending")
    if (failures.isEmpty()) println("VirtualRowStructural: all 7 checks passed")
    else { failures.forEach { println("FAIL $it") }; exitProcess(1) }
}

// contrarian-review-merge-2 (dom): NNTable syncs a table's row groups
// and rows with one shared NNYoga.Placement (`partPlace`), and a row's cells with another (`place`). An outside commit
// (6e8a9fe218) made NNDocument.sync write its per-box fields (nonReplaced, centersContent, blockWidth / blockHeight /
// staticX / staticY / contentSizedBlock) into the placement it is given and keep that object as the box's placement,
// instead of a copy. This prints every box's frame of tables whose cells differ in those fields (calc() and percentage
// widths, max-width percentages, aspect-ratio, a <button> cell, anonymous cells after element cells), through relayouts
// (the table resized, cells swapped, a cell's style changed). The check: a cell that is not a <button> keeps its content
// at its top padding edge (with the shared object mutated, the cell before a <button> cell read the button's
// centersContent at the next layout and centred its content: 10 px down, Chrome 0). `NN_TABLE_DUMP=1` prints every
// frame (two runtimes' dumps compared byte for byte: MAIN's and the outside commit's differed in 9 boxes of 70 steps).
// Usage: java … TablePlacementShareKt (yoga-fixtures/run.sh)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(2f)
    val printing = System.getenv("NN_TABLE_DUMP") == "1"
    val failures = ArrayList<String>()
    var checked = 0
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]],
      "button": [[1, "", {"display": "block"}]]}}""".toByteArray())
    fun st(vararg kv: Pair<String, Any>): Map<String, NNValue> =
        mapOf("style" to NNValue.Obj(kv.associate { (k, v) -> k to (if (v is String) NNValue.Str(v) else NNValue.Number((v as Number).toDouble())) }))
    val cellKinds: List<Array<Pair<String, Any>>> = listOf(
        arrayOf("display" to "table-cell", "width" to "calc(50% - 10px)"),
        arrayOf("display" to "table-cell", "width" to "50%"),
        arrayOf("display" to "table-cell", "maxWidth" to "40%", "paddingLeft" to "calc(10% + 2px)"),
        arrayOf("display" to "table-cell"),
        arrayOf("display" to "table-cell", "aspectRatio" to 2, "width" to "30%"),
        arrayOf("display" to "table-cell", "width" to "fit-content"),
        arrayOf("display" to "table-cell", "minWidth" to "calc(20% + 4px)", "position" to "relative"),
    )
    val orders = listOf(listOf(0, 1, 3), listOf(1, 0, 3), listOf(2, 3, 4), listOf(4, 2, 0), listOf(5, 0, 6), listOf(6, 5, 1),
        listOf(0, -1, 1), listOf(-1, 0, -2), listOf(3, -2, 0), listOf(0, -3, 2))
    for ((oi, order) in orders.withIndex()) {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 820.0, height = 1128.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        fun flush() { d.flush(); var k = 0; while (pending.isNotEmpty() && k++ < 100) pending.removeFirst().run() }
        fun el(tag: String, props: Map<String, NNValue>, vararg kids: NNElement): NNElement { val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e }
        val all = ArrayList<Pair<String, NNElement>>()
        val topOf = HashMap<NNElement, Float>() // a content's y in its cell (its padding top), but in a <button> cell
        fun cell(k: Int, r: Int, i: Int): NNElement {
            val content = el("div", st("width" to 40 + 10 * i, "height" to 10 + 5 * r))
            all.add("r$r.c$i.content" to content)
            val c = when (k) {
                -1 -> content // a loose block in the row: an anonymous cell around it
                -2 -> el("button", st("display" to "table-cell", "width" to "25%", "height" to 30), content)
                -3 -> el("div", st("display" to "table-cell", "width" to "calc(100% - 300px)", "boxSizing" to "border-box", "padding" to 3), content)
                else -> el("div", st(*cellKinds[k]), content)
            }
            if (k != -2) topOf[content] = if (k == -3) 3f else 0f
            if (k != -1) all.add("r$r.c$i" to c)
            return c
        }
        val rows = (0 until 3).map { r ->
            val row = el("div", st("display" to "table-row", "maxWidth" to (if (r == 1) "50%" else "none")), *order.mapIndexed { i, k -> cell(k, r, i) }.toTypedArray())
            all.add("r$r" to row); row
        }
        val body = el("div", st("display" to "table-row-group"), *rows.toTypedArray())
        val head = el("div", st("display" to "table-header-group", "width" to "calc(100% - 8px)"), el("div", st("display" to "table-row"), cell(1, 9, 0), cell(-1, 9, 1)))
        all.add("body" to body); all.add("head" to head)
        val tbl = el("div", st("display" to "table", "width" to 600), head, body)
        all.add("table" to tbl)
        val sib = el("div", st("width" to 10, "height" to 10))
        d.setRoot(el("html", emptyMap(), el("div", emptyMap(), tbl, sib)))
        fun dump(step: String) {
            val sb = StringBuilder("order $oi $order $step:")
            for ((n, e) in all) { val f = e.box?.layoutFrame; sb.append(" $n=").append(if (f == null) "-" else f.joinToString(",") { "%.2f".format(it) }) }
            if (printing) println(sb)
            for ((n, e) in all) {
                val want = topOf[e] ?: continue
                val y = e.box?.layoutFrame?.get(1) ?: continue
                checked += 1
                if (y != want) failures.add("order $order $step: $n at y $y in its cell (want $want)")
            }
        }
        flush(); flush(); dump("first")
        d.setProps(tbl, st("display" to "table", "width" to 420)); flush(); dump("narrow")
        d.setProps(sib, st("width" to 12, "height" to 10)); flush(); dump("sibling")
        val r0 = rows[0]; val first = r0.children.firstOrNull { !it.isText }
        if (first != null) { d.remove(first); d.append(first, r0) }; flush(); dump("moved")
        d.setProps(tbl, st("display" to "table", "width" to 700)); flush(); dump("wide")
        val r2 = rows[2]; val c0 = r2.children.firstOrNull()
        if (c0 != null) d.setProps(c0, st("display" to "table-cell", "width" to "calc(30% + 7px)")); flush(); dump("restyled")
        d.setProps(tbl, st("display" to "table", "width" to 600)); flush(); dump("back")
    }
    if (failures.isEmpty()) println("table-placement-share: $checked checks passed")
    else { println("table-placement-share: ${failures.size} of $checked checks failed"); failures.take(12).forEach { println("  FAIL $it") }; exitProcess(1) }
}

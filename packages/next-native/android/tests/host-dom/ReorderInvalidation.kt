// contrarian-review-merge-2 (dom) through the Kotlin runtime's
// NNDocument on the host JVM: the twin of ios/Tests/DOM's block "reorder-invalidation". An outside commit (track 12)
// restyles only a moved row itself on a keyed move within its parent (no longer its whole subtree) and marks the
// structurally matched siblings once per flush instead of once per insert/remove. These are the cases that have to
// match as before, beyond keyed-reorder-last-child's: :only-child, the -of-type forms after a header, :nth-child(An+B
// of S) and :nth-last-child(… of S), `+` / `~` relations and a sibling :has() with an attribute set or removed in the
// same batch as the moves, :empty in a relation, the descendants that read the row's position through `>` / ` `, and an
// inherited colour a row's position decides (the row restyles, its children take its new colour). Steps: moves, a
// removal, an append, a full reverse, a list cut to one row and grown again. Usage: java … ReorderInvalidationKt
// (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

// mode: row = the class is on the <li>; hdr = the same after a leading <p>; desc = on li > span; deep = on li > div >
// div > span; inh = on the <li>, setting `color`, checked on its unclassed child span (inherited)
private class RVariant(val name: String, val sel: String, val mode: String, val want: (Int, List<String>, Set<String>) -> Boolean)

private fun onBefore(i: Int, keys: List<String>, on: Set<String>) = (0 until i).any { keys[it] in on }
private fun onRank(i: Int, keys: List<String>, on: Set<String>) = (0..i).count { keys[it] in on } // 1-based among the on rows

fun main() {
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val on = """{"a": [["data-on"]]}"""
    val variants = listOf(
        RVariant("last", """{"p": ["last"]}""", "row") { i, k, _ -> i == k.size - 1 },
        RVariant("first", """{"p": ["first"]}""", "row") { i, _, _ -> i == 0 },
        RVariant("only", """{"p": ["only"]}""", "row") { _, k, _ -> k.size == 1 },
        RVariant("odd", """{"p": ["nth:2:1"]}""", "row") { i, _, _ -> i % 2 == 0 },
        RVariant("nth-last-child(2)", """{"p": ["nth-last:0:2"]}""", "row") { i, k, _ -> i == k.size - 2 },
        RVariant("first-of-type after a header", """{"p": ["nth-type:0:1"]}""", "hdr") { i, _, _ -> i == 0 },
        RVariant("last-of-type after a header", """{"p": ["nth-last-type:0:1"]}""", "hdr") { i, k, _ -> i == k.size - 1 },
        RVariant("first-child after a header", """{"p": ["first"]}""", "hdr") { _, _, _ -> false },
        RVariant("only-of-type after a header", """{"p": ["only-type"]}""", "hdr") { _, k, _ -> k.size == 1 },
        RVariant("nth-child(odd of [data-on])", """{"o": [["nth:2:1", [$on]]]}""", "row") { i, k, s -> k[i] in s && onRank(i, k, s) % 2 == 1 },
        RVariant("nth-last-child(1 of [data-on])", """{"o": [["nth-last:0:1", [$on]]]}""", "row") { i, k, s -> k[i] in s && (i + 1 until k.size).none { k[it] in s } },
        RVariant("li[data-on] + li", """{"r": ["+", {"t": "li", "a": [["data-on"]]}]}""", "row") { i, k, s -> i > 0 && k[i - 1] in s },
        RVariant("li[data-on] ~ li", """{"r": ["~", {"t": "li", "a": [["data-on"]]}]}""", "row") { i, k, s -> onBefore(i, k, s) },
        RVariant("li:empty + li", """{"r": ["+", {"t": "li", "p": ["empty"]}]}""", "row") { i, _, _ -> i > 0 },
        RVariant("has(~ li[data-on])", """{"h": ["~", {"t": "li", "a": [["data-on"]]}]}""", "row") { i, k, s -> (i + 1 until k.size).any { k[it] in s } },
        RVariant("li:last-child .x", """{"r": [" ", {"t": "li", "p": ["last"]}]}""", "desc") { i, k, _ -> i == k.size - 1 },
        RVariant("li ~ li .x", """{"r": [" ", {"t": "li", "r": ["~", {"t": "li"}]}]}""", "desc") { i, _, _ -> i > 0 },
        RVariant("li[data-on] + li .x", """{"r": [" ", {"t": "li", "r": ["+", {"t": "li", "a": [["data-on"]]}]}]}""", "desc") { i, k, s -> i > 0 && k[i - 1] in s },
        RVariant("li:nth-child(odd of [data-on]) > .x", """{"r": [">", {"t": "li", "o": [["nth:2:1", [$on]]]}]}""", "desc") { i, k, s -> k[i] in s && onRank(i, k, s) % 2 == 1 },
        RVariant("li:nth-last-child(odd) .x (deep)", """{"r": [" ", {"t": "li", "p": ["nth-last:2:1"]}]}""", "deep") { i, k, _ -> (k.size - 1 - i) % 2 == 0 },
        RVariant("li:has(+ li[data-on]) .x (deep)", """{"r": [" ", {"t": "li", "h": ["+", {"t": "li", "a": [["data-on"]]}]}]}""", "deep") { i, k, s -> i < k.size - 1 && k[i + 1] in s },
        RVariant("li:only-child .x (deep)", """{"r": [" ", {"t": "li", "p": ["only"]}]}""", "deep") { _, k, _ -> k.size == 1 },
        RVariant("inherited: li:nth-child(even)", """{"p": ["nth:2:0"]}""", "inh") { i, _, _ -> i % 2 == 1 },
        RVariant("inherited: li:first-child", """{"p": ["first"]}""", "inh") { i, _, _ -> i == 0 },
        RVariant("inherited: li[data-on] ~ li", """{"r": ["~", {"t": "li", "a": [["data-on"]]}]}""", "inh") { i, k, s -> onBefore(i, k, s) },
    )
    val classes = variants.indices.joinToString(", ") { v ->
        if (variants[v].mode == "inh") """"t$v": [[10, "", {"color": "#000000"}], [11, "", {"color": "#ff0000"}, ${variants[v].sel}]]"""
        else """"t$v": [[10, "", {"opacity": 1}], [11, "", {"opacity": 0.5}, ${variants[v].sel}]]"""
    }
    val table = NNStyleTable("""
    {"v": 1, "rem": 16, "inherited": ["color"], "local": [],
     "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "ul": [[1, "", {"display": "block"}]],
       "li": [[1, "", {"display": "block", "height": 20}]], "div": [[1, "", {"display": "block"}]], "span": [[1, "", {"display": "block", "height": 10}]],
       "p": [[1, "", {"display": "block", "height": 5}]]},
     "classes": {$classes}}
    """.toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    fun el(tag: String, cls: String = "", kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, if (cls.isEmpty()) emptyMap() else mapOf("className" to NNValue.Str(cls))); for (k in kids) d.append(k, e); return e
    }
    val lists = ArrayList<NNElement>()
    val rows = ArrayList<HashMap<String, NNElement>>() // per variant: key -> its <li>
    val targets = ArrayList<HashMap<String, NNElement>>() // per variant: key -> the element checked
    fun newRow(v: Int, k: String): NNElement {
        val mode = variants[v].mode
        val row: NNElement; val target: NNElement
        when (mode) {
            "row", "hdr" -> { row = el("li", "t$v"); target = row }
            "inh" -> { target = el("span"); row = el("li", "t$v", listOf(target)) }
            "desc" -> { target = el("span", "t$v"); row = el("li", "", listOf(el("span"), target)) }
            else -> { target = el("span", "t$v"); row = el("li", "", listOf(el("span"), el("div", "", listOf(el("div", "", listOf(target)))))) }
        }
        rows[v][k] = row; targets[v][k] = target
        return row
    }
    var keys = listOf("a", "b", "c", "d", "e")
    var onSet = setOf("b", "d")
    for (v in variants.indices) {
        rows.add(HashMap()); targets.add(HashMap())
        val kids = keys.map { newRow(v, it) }
        for (k in onSet) d.setProps(rows[v][k]!!, mapOf("data-on" to NNValue.Str("")))
        lists.add(el("ul", "", (if (variants[v].mode == "hdr") listOf(el("p")) else emptyList()) + kids))
    }
    d.setRoot(el("html", "", listOf(el("body", "", lists))))
    d.flush()
    fun matches(v: Int, t: NNElement): Boolean =
        if (variants[v].mode == "inh") t.style?.color?.let { it.r == 1.0 && it.g == 0.0 } == true else t.style?.get(NNProp.opacity)?.number == 0.5
    fun verify(step: String) {
        for ((v, x) in variants.withIndex()) {
            val order = lists[v].children.filter { it.tag == "li" }.map { r -> rows[v].entries.first { it.value === r }.key }
            check(order == keys) { "$step: ${x.name}: order ${order.joinToString("")}, want ${keys.joinToString("")}" }
            val got = order.map { matches(v, targets[v][it]!!) }
            val want = order.indices.map { x.want(it, order, onSet) }
            check(got == want) { "$step: ${x.name} in order ${order.joinToString("")} (on ${onSet.sorted().joinToString("")}) matches ${got.map { if (it) 1 else 0 }}, want ${want.map { if (it) 1 else 0 }}" }
        }
    }
    fun setOn(k: String, value: Boolean) {
        for (v in variants.indices) d.setProps(rows[v][k]!!, mapOf("data-on" to if (value) NNValue.Str("") else null))
        onSet = if (value) onSet + k else onSet - k
    }
    fun move(k: String, before: String?) {
        for (v in variants.indices) d.insert(rows[v][k]!!, lists[v], before?.let { rows[v][it] })
        val rest = keys.filter { it != k }
        keys = if (before == null) rest + k else rest.toMutableList().also { it.add(it.indexOf(before), k) }
    }
    fun step(name: String) { d.flush(); verify(name); d.flush(); verify("$name (flushed again)") }
    verify("first render")
    move("b", null); setOn("c", true); setOn("b", false); step("a middle row moved last, [data-on] moved in the same batch") // a c d e b
    move("b", "a"); step("the last row moved first")                                                                       // b a c d e
    setOn("a", true); move("b", "d"); step("[data-on] set, then the first row moved to the middle")                        // a c b d e
    move("e", "c"); setOn("d", false); step("the last row moved up, [data-on] removed")                                    // a e c b d
    for (v in variants.indices) d.remove(rows[v]["d"]!!); keys = keys - "d"; onSet = onSet - "d"; step("the last row removed") // a e c b
    for (v in variants.indices) d.append(newRow(v, "f"), lists[v]); keys = keys + "f"; setOn("f", true); step("an [data-on] row appended") // a e c b f
    for (k in keys.reversed()) move(k, null); step("the list reversed (each row moved last)")                              // f b c e a
    for (k in listOf("b", "c", "e", "a")) { for (v in variants.indices) d.remove(rows[v][k]!!); keys = keys - k; onSet = onSet - k }
    setOn("f", false); step("cut to one row")                                                                             // f
    for (v in variants.indices) d.append(newRow(v, "g"), lists[v]); keys = keys + "g"; step("grown to two")                // f g
    move("f", null); step("the two swapped")                                                                               // g f
    if (failures.isEmpty()) println("reorder-invalidation: $checked checks passed")
    else { println("reorder-invalidation: ${failures.size} of $checked checks failed"); failures.forEach { println("  FAIL $it") }; exitProcess(1) }
}

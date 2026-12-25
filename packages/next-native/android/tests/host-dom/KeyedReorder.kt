// keyed-reorder-last-child through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's block of
// that name. React's keyed reorder moves a mounted row (insertBefore /
// appendChild of a node already in the list); the structural pseudo-classes of the old and new neighbours re-match, on
// the rows themselves (`last:border-0`, first:, odd:, even:, :nth-last-child, `has-[+li]:`) and on their descendants
// through the row (`[li:last-child_&]:border-b-0`, the store-readiness Todos). Usage: java … KeyedReorderKt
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

private class Variant(val name: String, val sel: String, val onRow: Boolean, val deep: Boolean, val want: (Int, Int) -> Boolean)

fun main() {
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    // per variant: the selector of the `.tN` entry (opacity 0.5 when it matches), on the row or on a descendant
    val variants = listOf(
        Variant("last", """{"p": ["last"]}""", true, false) { i, n -> i == n - 1 },
        Variant("first", """{"p": ["first"]}""", true, false) { i, _ -> i == 0 },
        Variant("odd", """{"p": ["nth:2:1"]}""", true, false) { i, _ -> i % 2 == 0 },
        Variant("even", """{"p": ["nth:2:0"]}""", true, false) { i, _ -> i % 2 == 1 },
        Variant("nth-last-child(2)", """{"p": ["nth-last:0:2"]}""", true, false) { i, n -> i == n - 2 },
        Variant("has(+li)", """{"h": ["+", {"t": "li"}]}""", true, false) { i, n -> i < n - 1 },
        Variant("li:last-child .x", """{"r": [" ", {"t": "li", "p": ["last"]}]}""", false, false) { i, n -> i == n - 1 },
        Variant("li:last-child > .x", """{"r": [">", {"t": "li", "p": ["last"]}]}""", false, false) { i, n -> i == n - 1 },
        Variant("li:last-child .x (deep)", """{"r": [" ", {"t": "li", "p": ["last"]}]}""", false, true) { i, n -> i == n - 1 },
        Variant("li:first-child .x", """{"r": [" ", {"t": "li", "p": ["first"]}]}""", false, false) { i, _ -> i == 0 },
        Variant("li:nth-child(odd) .x", """{"r": [" ", {"t": "li", "p": ["nth:2:1"]}]}""", false, false) { i, _ -> i % 2 == 0 },
        Variant("li:nth-child(even) .x", """{"r": [" ", {"t": "li", "p": ["nth:2:0"]}]}""", false, false) { i, _ -> i % 2 == 1 },
        Variant("li + li .x", """{"r": [" ", {"t": "li", "r": ["+", {"t": "li", "q": "li"}]}]}""", false, false) { i, _ -> i > 0 },
        Variant("li:has(+ li) .x", """{"r": [" ", {"t": "li", "h": ["+", {"t": "li"}]}]}""", false, false) { i, n -> i < n - 1 },
    )
    val classes = variants.indices.joinToString(", ") { """"t$it": [[10, "", {"opacity": 1}], [11, "", {"opacity": 0.5}, ${variants[it].sel}]]""" }
    val table = NNStyleTable("""
    {"v": 1, "rem": 16, "inherited": [], "local": [],
     "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "ul": [[1, "", {"display": "block"}]],
       "li": [[1, "", {"display": "block", "height": 20}]], "div": [[1, "", {"display": "block"}]], "span": [[1, "", {"display": "block", "height": 10}]]},
     "classes": {$classes}}
    """.toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    fun el(tag: String, cls: String = "", kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, if (cls.isEmpty()) emptyMap() else mapOf("className" to NNValue.Str(cls))); for (k in kids) d.append(k, e); return e
    }
    // per variant a list of 5 keyed rows; `targets[v][key]` is the element the variant's class is on
    val lists = ArrayList<NNElement>()
    val targets = ArrayList<HashMap<String, NNElement>>()
    fun newRow(v: Int, k: String, t: HashMap<String, NNElement>): NNElement {
        val x = variants[v]
        if (x.onRow) { val r = el("li", "t$v"); t[k] = r; return r }
        val s = el("span", "t$v"); t[k] = s
        return el("li", "", listOf(el("span"), if (x.deep) el("div", "", listOf(el("div", "", listOf(s)))) else s))
    }
    for (v in variants.indices) {
        val t = HashMap<String, NNElement>()
        lists.add(el("ul", "", listOf("a", "b", "c", "d", "e").map { newRow(v, it, t) })); targets.add(t)
    }
    d.setRoot(el("html", "", listOf(el("body", "", lists))))
    d.flush()
    fun row(v: Int, k: String): NNElement { var e = targets[v][k]!!; while (e.tag != "li") e = e.parent!!; return e }
    fun key(v: Int, r: NNElement): String = targets[v].keys.first { row(v, it) === r }
    fun verify(step: String) {
        for ((v, x) in variants.withIndex()) {
            val rows = lists[v].children
            val got = rows.map { r -> targets[v][key(v, r)]!!.style?.get(NNProp.opacity)?.number == 0.5 }
            val want = rows.indices.map { x.want(it, rows.size) }
            check(got == want) { "$step: ${x.name} in order ${rows.joinToString("") { key(v, it) }} matches ${got.map { if (it) 1 else 0 }}, want ${want.map { if (it) 1 else 0 }}" }
        }
    }
    verify("first render")
    // React's moves (placeChild: a mounted row goes before its new next sibling, or appendChild at the end)
    fun move(k: String, before: String?) {
        for (v in variants.indices) d.insert(row(v, k), lists[v], before?.let { row(v, it) })
        d.flush()
    }
    move("b", null); verify("a middle row moved last (a todo ticked)") // a c d e b
    move("b", "a"); verify("the last row moved first")                // b a c d e
    move("b", "d"); verify("the first row moved to the middle")        // a c b d e
    move("e", "c"); verify("the last row moved up")                    // a e c b d
    // a removal and an append: the new and old last rows
    for (v in variants.indices) { val r = row(v, "d"); targets[v].remove("d"); d.remove(r) }
    d.flush(); verify("the last row removed")                          // a e c b
    for (v in variants.indices) d.append(newRow(v, "f", targets[v]), lists[v])
    d.flush(); verify("a row appended")                                // a e c b f
    if (failures.isEmpty()) println("keyed-reorder-last-child: $checked checks passed")
    else { println("keyed-reorder-last-child: ${failures.size} of $checked checks failed"); failures.forEach { println("  FAIL $it") }; exitProcess(1) }
}

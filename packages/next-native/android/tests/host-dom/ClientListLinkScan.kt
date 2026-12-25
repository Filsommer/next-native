// ios-client-list-scroll: the link scan (NNDocument.eachLink, after every applied
// transaction: NNScreen.collectLinks on nn-core) walks a virtual list's built rows only. A client list's rows are all
// elements: MAIN walked every one (10,000 rich rows: ~100,000 elements) for links that have no box. 2,000 rows with a
// next/link each: MAIN's walk reports 2,001 links (the page's own and every row's). The twin of the DOM suite's
// ios-client-list-scroll block. Usage: java … ClientListLinkScanKt (yoga-fixtures/run.sh)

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
    {"v": 1, "rem": 16, "inherited": [], "local": [],
     "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "ul": [[1, "", {"display": "block"}]],
       "li": [[1, "", {"display": "block", "height": 48}]], "a": [[1, "", {"display": "block", "height": 20}]]},
     "classes": {}}
    """.toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val queue = ArrayList<Runnable>()
    d.schedule = { queue.add(it) }
    fun drain() { var n = 0; while (queue.isNotEmpty() && n++ < 50) { val r = ArrayList(queue); queue.clear(); r.forEach { it.run() } } }
    fun el(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
    }
    fun link(href: String) = el("a", mapOf("href" to NNValue.Str(href))).also { d.setClientLink(true, it) }
    val list = el("ul", emptyMap(), (0 until 2000).map { el("li", emptyMap(), listOf(link("/item/$it"))) })
    d.setRoot(el("html", emptyMap(), listOf(el("body", emptyMap(), listOf(link("/top"), list)))))
    d.flush(); drain()
    d.setVisibleRect(0.0, 874.0); drain()
    fun scan(): List<String> { val out = ArrayList<String>(); d.eachLink { e, box -> if (box != null) out.add(e.href ?: "") }; return out }
    fun all(): Int { var n = 0; d.eachLink { _, _ -> n++ }; return n }
    var seen = scan()
    check(list.virtual != null, "the rows are not a virtual list")
    check(all() < 200 && seen.firstOrNull() == "/top" && seen.getOrNull(1) == "/item/0" && "/item/1999" !in seen,
        "link scan of a 2,000-row virtual list: ${all()} links walked (MAIN: 2,001, every row's), first ${seen.take(2)}")
    d.setVisibleRect(48000.0, 48874.0); drain() // row 1,000
    seen = scan()
    val items = seen.drop(1).mapNotNull { it.substringAfterLast('/').toIntOrNull() }
    check(all() < 200 && "/item/0" !in seen && items.any { it in 990..1010 } && items == items.sorted(),
        "link scan after a scroll to row 1,000: ${all()} links walked, rows ${items.firstOrNull()}…${items.lastOrNull()} in order ${items == items.sorted()}")
    if (failures.isEmpty()) println("ClientListLinkScan: all 3 checks passed")
    else { failures.forEach { println("FAIL $it") }; exitProcess(1) }
}

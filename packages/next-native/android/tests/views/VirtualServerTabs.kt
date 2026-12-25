// Real keyboard traversal on a document with deferred Flight rows. No activity or Android widgets
// needed, but NNFocus.move consults the WebView focus owner, which requires a main Looper.
import android.os.Looper
import dev.nextnative.dev.NNDevRows
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNFocus
import dev.nextnative.dom.NNTreeRenderer
import dev.nextnative.flight.NNLazyRows
import dev.nextnative.flight.NNRowKey
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

fun main() {
    Looper.prepareMainLooper()
    testControlContext() // The shell process needs the font map for radio controls.
    NNYogaNative.load(1f)
    val table = NNStyleTable("""{"v":1,"rem":16,"tags":{
      "html":[[1,"",{"display":"block"}]],"body":[[2,"",{"display":"block","margin":0}]],
      "div":[[3,"",{"display":"block"}]],"button":[[4,"",{"display":"block","height":32,"width":100}]],
      "form":[[3,"",{"display":"block"}]],"input":[[4,"",{"display":"block","height":32,"width":100}]]},
      "classes":{"port":[[5,"",{"height":300,"overflowY":"auto"}]],"row":[[6,"",{"height":64}]],
      "gone":[[7,"",{"display":"none"}]],
      "plus":[[8,"",{"display":"none"},{"r":["+",{"c":["marker"]}]}]],
      "sibling":[[9,"",{"display":"none"},{"r":["~",{"c":["marker"]}]}]],
      "hasNext":[[10,"",{"display":"none"},{"h":["+",{"c":["marker"]}]}]],
      "hasLater":[[11,"",{"display":"none"},{"h":["~",{"c":["marker"]}]}]],
      "inner":[[12,"",{"visibility":"hidden"},{"r":[">",{"c":["parent"],"r":["+",{"c":["marker"]}]}]}]],
      "filtered":[[13,"",{"display":"none"},{"o":[["nth:0:32",[{"c":["even"]}]]]}]],
      "nth":[[14,"",{"display":"none"},{"p":["nth:0:63"]}]],
      "space":[[15,"",{"marginTop":8},{"r":["+",{"c":["marker"]}]}]]}}""".toByteArray())
    fun button(id: String, tabIndex: Int = 0, hidden: Boolean = false, cls: String = "") =
        NNNode.Element("button", null, mapOf("id" to NNValue.Str(id), "tabIndex" to NNValue.Number(tabIndex.toDouble()),
            "className" to NNValue.Str(if (hidden) "gone" else cls)), emptyList())
    class Page(vararg lists: (Int) -> List<NNNode>, after: Boolean = true, selector: String? = null) {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        private val queue = ArrayDeque<Runnable>()
        var reads = 0
        init {
            d.schedule = { queue.addLast(it) }
            val ports = lists.map { fields ->
                val kinds = if (selector == null) IntArray(4096) else IntArray(128) { i ->
                    when (i) { 61, 63 -> 1; 62 -> 2; else -> if (i % 2 == 0) 3 else 0 }
                }
                val names = if (selector == null) listOf("row") else listOf("row", "row marker", "row even $selector", "row even")
                val rows = NNLazyRows(kinds, names.map { NNRowKey("div", it) }) { i ->
                    reads++
                    NNNode.Element("div", null, mapOf("className" to NNValue.Str(names[kinds[i]])), fields(i))
                }
                val list = NNNode.Element("div", null, emptyMap(), listOf(NNNode.LazyRows(rows)))
                NNNode.Element("div", null, mapOf("className" to NNValue.Str("port")), listOf(list))
            }
            val tail = if (after) listOf(button("after")) else emptyList()
            val body = NNNode.Element("body", null, emptyMap(), listOf(button("before")) + ports + tail)
            val html = NNNode.Element("html", null, emptyMap(), listOf(body))
            d.setRoot(NNTreeRenderer(d).render(listOf(html)).root!!)
            d.setVisibleRect(0.0, 874.0); d.flush(); drain()
            if (selector == null) {
                check(d.virtualLists.count { it.hasServerRows } == lists.size)
                val before = reads
                val rows = NNDevRows.read(d.virtualLists)
                check(rows?.total == 4096 * lists.size && rows.built == d.virtualLists.sumOf { it.builtCount } && reads == before)
            }
            check(NNFocus.focus(d.element("before")!!, d, scroll = false)); drain()
            reads = 0
        }
        fun drain() {
            var n = 0
            while (queue.isNotEmpty()) { check(++n < 30_000); queue.removeFirst().run() }
        }
        fun tab(forward: Boolean, expected: String) {
            check(NNFocus.move(d, forward))
            drain()
            val actual = d.focusedElement?.props?.get("id")?.string
            check(actual == expected) { "Tab forward=$forward expected $expected, got $actual" }
        }
    }

    // Ordinary entry and Shift-Tab need only the nearest row, even across the unmounted gap.
    Page({ i -> listOf(button("a$i"), button("b$i")) }).apply {
        tab(true, "a0"); tab(true, "b0"); tab(true, "a1")
        check(NNFocus.focus(d.element("after")!!, d, scroll = false))
        tab(false, "b4095")
        check(reads < 128) { "ordinary traversal read $reads rows" }
        d.dispose()
    }

    // An ordinary candidate near the top of a final list still precedes wrap.
    Page({ i -> if (i == 32) listOf(button("early")) else emptyList() }, after = false).apply {
        tab(true, "early")
        check(reads < 128) { "entry into the last list read $reads rows" }
        d.dispose()
    }

    // A positive-only list displaces its implicit scroller stop. The next list's first
    // ordinary button is beyond its mounted rows, so its scroller must not take focus either.
    Page({ i -> if (i == 128) listOf(button("priority", 2)) else emptyList() },
         { i -> if (i == 343) listOf(button("ordinary")) else emptyList() }).apply {
        for (id in listOf("ordinary", "after", "priority", "before")) tab(true, id)
        for (id in listOf("priority", "after", "ordinary", "before")) tab(false, id)
        d.dispose()
    }

    // Row 62 is the 32nd even row. Its neighbors are static markers with no Tab stops.
    // Structural visibility may need sibling elements. Plain nth and spacing keep deferred rows.
    for (selector in listOf("plus", "sibling", "hasNext", "hasLater", "parent", "filtered", "nth", "space")) {
        val forward = !selector.startsWith("has")
        Page({ i -> when (i) {
            62 -> listOf(button("target", cls = "inner"))
            (if (forward) 64 else 60) -> listOf(button("other"))
            else -> emptyList()
        } }, selector = selector).apply {
            val list = d.virtualLists.single()
            val deferred = selector == "nth" || selector == "space"
            check(list.hasServerRows == deferred && list.elementAt(62) == null) { "$selector: unexpected backing or warm row" }
            if (!forward) check(NNFocus.focus(d.element("after")!!, d, scroll = false))
            tab(forward, if (selector == "space") "target" else "other")
            check(d.focusedElement?.box != null && list.builtCount < 64) { "$selector: missing focus box or lost virtualization" }
            d.dispose()
        }
    }

    // Until a named group has a checked or remembered member, entry depends on Tab direction
    // and position in the sorted order. Focusing a member must not check it.
    fun radio(id: String, index: Int = 0, checked: Boolean = false, cls: String = "") =
        NNNode.Element("input", null, mapOf("type" to NNValue.Str("radio"), "name" to NNValue.Str("choice"),
            "id" to NNValue.Str(id), "tabIndex" to NNValue.Number(index.toDouble()),
            "defaultChecked" to NNValue.Bool(checked), "className" to NNValue.Str(cls)), emptyList())
    fun form(vararg fields: NNNode) = NNNode.Element("form", null, emptyMap(), fields.toList())
    fun traverse(forms: List<NNNode>, start: String, vararg moves: String) {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val queue = ArrayDeque<Runnable>()
        d.schedule = { queue.addLast(it) }
        fun drain() { while (queue.isNotEmpty()) queue.removeFirst().run() }
        val body = NNNode.Element("body", null, emptyMap(), forms)
        d.setRoot(NNTreeRenderer(d).render(listOf(NNNode.Element("html", null, emptyMap(), listOf(body)))).root!!)
        d.setVisibleRect(0.0, 874.0); d.flush(); drain()
        check(NNFocus.focus(d.element(start)!!, d, scroll = false)); drain()
        for (move in moves) {
            val id = move.drop(1)
            when (move.first()) {
                '-' -> { d.remove(d.element(id)!!); drain(); continue }
                '+' -> { d.setProps(d.element(id)!!, mapOf("className" to NNValue.Str(""))); drain(); continue }
            }
            check(NNFocus.move(d, move.startsWith('>'))); drain()
            val active = d.focusedElement
            val actual = active?.props?.get("id")?.string
            check(actual == id) { "radio Tab from $start expected $move, got $actual" }
            if (active?.tag == "input") check(active.control?.checked == active.props["defaultChecked"]?.bool)
        }
        d.dispose()
    }
    val mixed = listOf(form(button("start", 1), radio("a", 2), button("mid"), radio("b", 1), radio("c"), button("end")))
    traverse(mixed, "start", ">b", ">mid", ">end", "<mid", "<b", "<start")
    traverse(mixed, "end", "<c", "<mid", "<start", ">mid", ">c", ">end")
    traverse(mixed, "mid", ">c")
    traverse(mixed, "mid", "<a")
    traverse(mixed, "b", ">mid", "-b", "<a")

    // A checked peer outside the scroller suppresses every member inside. The scroller
    // takes a stop of its own. A peer in a different form has no effect.
    fun port(last: NNNode): NNNode {
        val rows = (1..64).map { i ->
            NNNode.Element("div", null, mapOf("className" to NNValue.Str("row")), listOf(if (i == 64) last else radio("r$i")))
        }
        val list = NNNode.Element("div", null, emptyMap(), rows)
        return NNNode.Element("div", null, mapOf("id" to NNValue.Str("port"), "className" to NNValue.Str("port")), listOf(list))
    }
    val outside = radio("picked", checked = true)
    traverse(listOf(form(button("before"), port(radio("r64")), outside)), "before", ">port", ">picked", "<port", "<before")
    traverse(listOf(form(button("before"), port(radio("r64"))), form(outside)), "picked", "<r64", "<before", ">r64", ">picked")

    // A cold checked radio hidden by CSS cannot make Tab skip the first radio and land on mid.
    val cold = port(radio("hidden", checked = true, cls = "gone"))
    // As soon as its class is cleared, it takes precedence over the remembered radio.
    traverse(listOf(form(button("before"), radio("first"), button("mid"), cold)), "before", ">first", "<before", "+hidden", ">mid")

    // CSS-hidden candidates need real style resolution. Keep the queue paused between slices
    // while injecting a repeated Tab and Shift-Tab, or a focus change that cancels the search.
    for (cancel in listOf(false, true)) {
        Page({ i -> listOf(button("row$i", hidden = i < 512)) }).apply {
            val seen = mutableListOf<String?>()
            d.onFocus = { seen.add(it.props["id"]?.string) }
            check(NNFocus.move(d, true) && d.pendingTab != null)
            if (cancel) check(NNFocus.focus(d.element("after")!!, d, scroll = false))
            else { check(NNFocus.move(d, true)); check(NNFocus.move(d, false)) }
            drain()
            val expected = if (cancel) listOf("after") else listOf("row512", "row513", "row512")
            check(seen == expected && d.pendingTab == null) { "expected $expected, saw $seen" }
            d.dispose()
        }
    }
    println("virtual server tabs: adjacency, wrap, bounds, repeats and cancellation passed")
}

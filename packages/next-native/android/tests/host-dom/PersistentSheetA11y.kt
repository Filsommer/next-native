// android-persistent-sheet-a11y: an open Drawer with modal={false} drawn by
// the sheet layer is in the accessibility tree after the page (Chrome: a dialog after the page's content), the provider
// reads it between the page and the tab bar (VoiceOver's order); a modal Dialog over it is read alone, a hidden or closed
// one not at all; the Tab order stays the tree's. MAIN: no node of the sheet. Usage: java … PersistentSheetA11yKt
// (yoga-fixtures/run.sh compiles it with the runtime and runs it after the Yoga dump)

import dev.nextnative.app.NNAccessibilityProvider
import dev.nextnative.dom.NNAccessibility
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNFocus
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    var checked = 0
    val failures = ArrayList<String>()
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]],
        "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]], "button": [[3, "", {"display": "block"}]],
        "nav": [[4, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    fun el(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
    }
    fun s(v: String) = NNValue.Str(v)
    fun b(v: Boolean) = NNValue.Bool(v)
    fun button(label: String) = el("button", mapOf("aria-label" to s(label)))
    fun overlay(kind: String, id: String, name: String, modal: Boolean, kids: List<NNElement>) =
        el("nn-overlay", mapOf("kind" to s(kind), "for" to s(id), "open" to b(false), "modal" to b(modal)),
            listOf(el("div", mapOf("\$nnPart" to s("positioner")),
                listOf(el("div", mapOf("\$nnPart" to s("popup"), "role" to s("dialog"), "aria-label" to s(name)), kids)))))
    val more = button("More")
    val about = overlay("dialog", "about", "About", modal = true, kids = listOf(button("Close")))
    val sheet = overlay("drawer", "sheet", "Insights", modal = false, kids = listOf(more, about))
    val before = button("Before")
    val after = button("After")
    val tab = button("Tab")
    val holder = el("div", emptyMap(), listOf(sheet))
    d.setRoot(el("html", emptyMap(), listOf(el("body", emptyMap(), listOf(el("main", emptyMap(), listOf(before, holder, after)), el("nav", mapOf("aria-label" to s("Tabs")), listOf(tab)))))))
    flush()
    fun names(): List<String> { // every named node in reading order
        val out = ArrayList<String>()
        fun walk(n: dev.nextnative.dom.NNAXNode) { if (n.name.isNotEmpty()) out.add("${n.role} ${n.name}"); n.children.forEach(::walk) }
        NNAccessibility.tree(d).forEach(::walk)
        return out
    }
    fun set(el: NNElement, k: String, v: NNValue?) { d.setProps(el, mapOf(k to v)); d.pendingDialog = null; flush() } // (focus moving in reaches android.os)
    val page = listOf("button Before", "button After", "navigation Tabs", "button Tab")
    check(names() == page) { "closed: the page alone: ${names()}" }
    set(sheet, "open", b(true))
    check(d.sheets.isSheet(sheet)) { "the drawer is presented as a sheet" }
    val open = page + listOf("dialog Insights", "button More")
    check(names() == open) { "open: the page, then the sheet (Chrome: page and dialog both): ${names()} (MAIN: $page)" }
    check(NNFocus.order(d) == listOf(before, more, after, tab)) { "the Tab order is the tree's: ${NNFocus.order(d).map { it.props["aria-label"]?.string }}" }
    set(about, "open", b(true))
    check(names().first() == "dialog About" && names().none { it.contains("Insights") || it.contains("Before") }) { "a modal Dialog opened from it is read alone: ${names()}" }
    set(about, "open", b(false))
    check(names() == open) { "the Dialog closed: ${names()}" }
    set(holder, "aria-hidden", s("true"))
    check(names() == page) { "a sheet in an aria-hidden part of the page is not read: ${names()}" }
    set(holder, "aria-hidden", null)
    set(sheet, "open", b(false))
    check(names() == page) { "closed again: ${names()}" }
    // the host's children: the sheet between the page node and the fixed tab bar (fixed header, page, sheet, bar)
    val p = NNAccessibilityProvider.PAGE_ID
    fun host(roots: IntArray, fixed: Set<Int>, sheets: IntArray, bar: Int = 0) = NNAccessibilityProvider.hostChildren(roots, fixed, sheets, bar).toList()
    fun order(want: List<Int>, roots: List<Int>, fixed: Set<Int>, bar: Int = 0, sheets: List<Int> = listOf(9), what: String) =
        host(roots.toIntArray(), fixed, sheets.toIntArray(), bar).let { got -> check(got == want) { "$what: $got (want $want)" } }
    order(listOf(1, p, 9, 4), listOf(1, 2, 3, 4), setOf(1, 4), bar = 4, what = "header, page, sheet, bar")
    order(listOf(1, p, 9, 4), listOf(1, 2, 3, 4), setOf(1, 4), what = "header, page, sheet, a fixed root that is no TabBar")
    order(listOf(p, 5, 9, 4), listOf(2, 5, 4), setOf(4, 5), bar = 4, what = "page, a fixed shell or button, sheet, bar")
    order(listOf(4, p, 9, 5), listOf(4, 2, 5), setOf(4, 5), bar = 4, what = "a bar before the page stays there")
    // no page root (android-persistent-sheet-a11y fix): the page is a position: fixed shell; the bar came before the sheet
    order(listOf(5, 9, 4), listOf(5, 4), setOf(4, 5), bar = 4, what = "a fixed shell, the bar")
    order(listOf(5, 6, 9, 10, 4, 7), listOf(5, 6, 4, 7), setOf(4, 5, 6, 7), bar = 4, sheets = listOf(9, 10), what = "a shell of two roots, two sheets, the bar, a toast")
    order(listOf(4, 5, 9), listOf(4, 5), setOf(4, 5), bar = 4, what = "the bar, then a fixed shell")
    order(listOf(5, 9), listOf(5), setOf(5), what = "a fixed shell alone")
    // the bar's root in the tree: TabBar.Root's node; a TabBar that is no node of its own: its first item
    fun bar() = NNAccessibility.tree(d).filter { it.sheet == null }.let { NNAccessibility.barIndex(it, d) to it.size }
    check(bar().first == -1) { "no TabBar: ${bar()}" }
    val nav = tab.parent!!
    d.setProps(nav, nav.props + ("data-nn-primitive" to s("tab-bar"))); flush()
    check(bar().let { it.first == it.second - 1 && it.first > 0 }) { "the TabBar's root is the last: ${bar()}" }

    for (f in failures) println("FAIL persistent sheet a11y: $f")
    println("persistent sheet a11y: ${checked - failures.size}/$checked passed")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

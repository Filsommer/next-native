// dom-restyle-after-move: the live document after a move or a class swap
// resolves as a fresh build of the same tree would. Twin of ios/Tests/DOM's block "restyle-after-move".
// (1) An element that becomes a query container, stops being one or is renamed: its deep dependents (an `@xs:` class
//     three levels down, under children whose own style did not change) resolve against the containers they now have
//     (MAIN: the walk's force stopped at the unchanged child; the `@xs:w-12` kept its width). Also a card moved between
//     containers of different widths, and a container's width swapped.
// (2) A move to another parent: the old parent's children match their structural pseudos again (the old list's new
//     last <li>: li:last-child) and the old ancestors' :has() (MAIN: only the new parent's were marked).
// Usage: java … RestyleAfterMoveKt (yoga-fixtures/run.sh)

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
    var checked = 0
    fun check(ok: Boolean, what: String) { checked += 1; if (!ok) failures.add(what) }
    val table = NNStyleTable("""
    {"v": 1, "rem": 16, "inherited": ["color"], "local": [],
     "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "ul": [[1, "", {"display": "block"}]],
       "li": [[1, "", {"display": "block", "height": 20}]], "div": [[1, "", {"display": "block"}]]},
     "classes": {
       "cq": [[10, "", {"containerType": "inline-size"}]],
       "named": [[11, "", {"containerName": "card"}]],
       "wide": [[12, "", {"width": 400}]],
       "narrow": [[13, "", {"width": 200}]],
       "dep": [[20, "", {"opacity": 1, "height": 10}], [21, "@w>=320", {"opacity": 0.5}]],
       "named-dep": [[22, "", {"opacity": 1, "height": 10}], [23, "@card:w>=320", {"opacity": 0.5}]],
       "last": [[30, "", {"opacity": 1}], [31, "", {"opacity": 0.5}, {"p": ["last"]}]],
       "marks": [[40, "", {"opacity": 1}], [41, "", {"opacity": 0.5}, {"h": [">", {"c": ["mark"]}]}]],
       "mark": [[42, "", {"height": 20}]]
     }}
    """.toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    fun el(tag: String, cls: String = "", kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, if (cls.isEmpty()) emptyMap() else mapOf("className" to NNValue.Str(cls))); for (k in kids) d.append(k, e); return e
    }
    fun op(e: NNElement) = e.style?.get(NNProp.opacity)?.number?.let { if (it == 0.5) "0.5" else "1" } ?: "-"
    fun ops(p: NNElement) = p.children.filter { !it.isText }.joinToString(",") { op(it) }
    fun setClass(e: NNElement, c: String) = d.setProps(e, mapOf("className" to NNValue.Str(c)))
    fun deep(leaf: NNElement) = el("div", "", listOf(el("div", "", listOf(leaf)))) // two unclassed levels above the dependent

    // (1) containers gained, lost, renamed, resized; a card moved between containers
    val depLost = el("div", "dep"); val lost = el("div", "wide cq", listOf(deep(depLost)))
    val depGained = el("div", "dep"); val gained = el("div", "wide", listOf(deep(depGained)))
    val depNamed = el("div", "named-dep"); val named = el("div", "wide cq named", listOf(deep(depNamed)))
    val depResized = el("div", "dep"); val resized = el("div", "wide cq", listOf(deep(depResized)))
    val depCard = el("div", "dep"); val card = deep(depCard)
    val wideBox = el("div", "wide cq", listOf(card)); val narrowBox = el("div", "narrow cq")
    // (2) lists
    val ul1 = el("ul", "", (0 until 3).map { el("li", "last") }); val ul2 = el("ul", "", (0 until 2).map { el("li", "last") })
    val mark = el("li", "mark"); val hasList = el("ul", "marks", listOf(el("li"), mark)); val other = el("ul", "", listOf(el("li")))
    val root = el("html", "", listOf(el("body", "", listOf(lost, gained, named, resized, wideBox, narrowBox, ul1, ul2, hasList, other))))
    d.setRoot(root); d.flush()
    check(op(depLost) == "0.5" && op(depGained) == "1" && op(depNamed) == "0.5" && op(depResized) == "0.5" && op(depCard) == "0.5",
        "first build: lost ${op(depLost)} gained ${op(depGained)} named ${op(depNamed)} resized ${op(depResized)} card ${op(depCard)} (want 0.5 1 0.5 0.5 0.5)")
    check(ops(ul1) == "1,1,0.5" && ops(ul2) == "1,0.5" && op(hasList) == "0.5", "first build: lists ${ops(ul1)} / ${ops(ul2)}, :has ${op(hasList)}")

    setClass(lost, "wide"); setClass(gained, "wide cq"); setClass(named, "wide cq"); setClass(resized, "narrow cq")
    d.flush()
    check(op(depLost) == "1", "container lost: the deep dependent ${op(depLost)} (want 1)")
    check(op(depGained) == "0.5", "container gained: the deep dependent ${op(depGained)} (want 0.5)")
    check(op(depNamed) == "1", "container renamed away: the deep named dependent ${op(depNamed)} (want 1)")
    check(op(depResized) == "1", "container narrowed: the deep dependent ${op(depResized)} (want 1)")
    setClass(lost, "wide cq"); setClass(gained, "wide"); setClass(named, "wide cq named"); setClass(resized, "wide cq")
    d.flush()
    check(op(depLost) == "0.5" && op(depGained) == "1" && op(depNamed) == "0.5" && op(depResized) == "0.5",
        "swapped back: lost ${op(depLost)} gained ${op(depGained)} named ${op(depNamed)} resized ${op(depResized)} (want 0.5 1 0.5 0.5)")

    d.append(card, narrowBox); d.flush()
    check(op(depCard) == "1", "card moved into the narrow container: ${op(depCard)} (want 1)")
    d.append(card, wideBox); d.flush()
    check(op(depCard) == "0.5", "card moved back into the wide container: ${op(depCard)} (want 0.5)")

    val moved = ul1.children.last(); d.append(moved, ul2); d.flush()
    check(ops(ul1) == "1,0.5", "the old list after its last <li> left: ${ops(ul1)} (want 1,0.5)")
    check(ops(ul2) == "1,1,0.5", "the new list: ${ops(ul2)} (want 1,1,0.5)")
    d.insert(ul2.children.first(), ul1, null); d.flush() // a first item to the end of the other list
    check(ops(ul1) == "1,1,0.5" && ops(ul2) == "1,0.5", "first <li> moved to the other list's end: ${ops(ul1)} / ${ops(ul2)} (want 1,1,0.5 / 1,0.5)")
    d.append(mark, other); d.flush()
    check(op(hasList) == "1", "ul:has(> .mark) after its .mark moved to another list: ${op(hasList)} (want 1)")
    d.append(mark, hasList); d.flush()
    check(op(hasList) == "0.5", "ul:has(> .mark) with its .mark back: ${op(hasList)} (want 0.5)")

    if (failures.isEmpty()) println("RestyleAfterMove: all $checked checks passed")
    else { failures.forEach { println("FAIL $it") }; println("RestyleAfterMove: ${failures.size} of $checked checks failed"); exitProcess(1) }
}

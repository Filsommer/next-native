// racketshop-followups (3): `html:has([data-launch-sequence]) [data-site-nav] .text-cork-black { color: #fff }` on a web
// island's burger: the island page's <html> holds only the island, so the island sends what the app's document has for
// the rule's descendant :has() (NNWebIsland.rootHas: tag and the attributes selectors read) and the page mirrors it.
// A child :has() (`html:has(> .top)`) is no such rule; nothing without the element. Twin of ios/Tests/DOM's block
// "island rootHas". Usage: java … IslandRootHasKt (yoga-fixtures/run.sh)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import dev.nextnative.web.NNWebIsland
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    fun check(ok: Boolean, what: String) { if (!ok) failures.add(what) }
    val table = NNStyleTable("""
    {"v": 1, "rem": 16, "inherited": ["color"], "local": [],
     "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]],
       "nav": [[1, "", {"display": "block"}]], "section": [[1, "", {"display": "block"}]]},
     "classes": {"b": [[10, "", {"color": "#ffffff"}, {"r": [" ", {"a": [["data-site-nav"]], "r": [" ", {"t": "html", "h": [" ", {"a": [["data-launch-sequence"]], "q": "[data-launch-sequence]"}]}]}]}]],
       "kid": [[11, "", {"color": "#ff0000"}, {"r": [" ", {"t": "html", "h": [">", {"c": ["top"]}]}]}]],
       "hc": [[12, "", {"color": "#00ff00"}, {"h": [" ", {"s": ["checked"], "q": ":checked"}]}]],
       "sh": [[13, "", {"color": "#0000ff"}, {"h": [" ", {"c": ["flyer-sheet"], "q": ".flyer-sheet"}]}]]}}
    """.toByteArray())
    check(table.rootHasCompounds.size == 1, "island rootHas: one html descendant :has() compound: ${table.rootHasCompounds.size}")
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    val burger = d.createElement("div", mapOf("className" to NNValue.Str("b")))
    val nav = d.createElement("nav", mapOf("data-site-nav" to NNValue.Str(""))); d.append(burger, nav)
    val hero = d.createElement("section", mapOf("className" to NNValue.Str("hero"), "data-launch-sequence" to NNValue.Str("1"), "title" to NNValue.Str("x")))
    val body = d.createElement("body", emptyMap()); val main = d.createElement("div", emptyMap())
    d.append(hero, main); d.append(nav, body); d.append(main, body)
    val html = d.createElement("html", emptyMap()); d.append(body, html)
    d.setRoot(html)
    d.flush()
    val got = NNWebIsland.rootHas(d)
    check(got == listOf(mapOf("tag" to "section", "attrs" to mapOf("class" to "hero", "data-launch-sequence" to "1"))), "island rootHas: the hero, its class and data attribute: $got")
    // racketshop-iphone-followups (C-160, C-197): the related `html:has(…)` compound has no class, so a structure change
    // never restyled what it relates to: a push that parks the hero's segment and the back that puts it back left the
    // navbar's styles (`position: fixed`: home 104 pt lower) and the island's burger (dark on the dark bar) as they were
    fun white(e: NNElement) = e.style?.get(NNProp.color)?.color?.let { it.r > 0.99 && it.g > 0.99 && it.b > 0.99 } == true
    check(white(burger), "C-160: the burger white under the launch hero: ${burger.style?.get(NNProp.color)}")
    d.detachElement(main); d.flush()
    check(!white(burger), "C-160: the burger not white once the hero's segment is parked (a push): ${burger.style?.get(NNProp.color)}")
    d.reattach(main, body, null); d.flush()
    check(white(burger), "C-160: the burger white again once the segment is back (the back swipe): ${burger.style?.get(NNProp.color)}")
    // racketshop-iphone-followups fix: a className or `checked` change (props other :has() rules test, `has-[:checked]:`)
    // left the `html:has([data-launch-sequence])` subtree alone: it restyled the whole document (Racketshop: ~25x a flush)
    val box = d.createElement("div", emptyMap()); d.append(box, main); d.flush()
    d.setProps(box, mapOf("className" to NNValue.Str("on")))
    check(!burger.styleDirty && !nav.styleDirty, "cpif fix: a className change below <html> leaves the html:has() reader's subtree clean")
    d.flush()
    d.setState(NNElementState.checked, true, box)
    check(!burger.styleDirty && !nav.styleDirty, "cpif fix: a :checked change below <html> leaves the html:has() reader's subtree clean")
    d.flush()
    d.setProps(hero, mapOf("data-launch-sequence" to null)); d.flush()
    check(!white(burger), "cpif fix: the burger not white once the hero drops data-launch-sequence: ${burger.style?.get(NNProp.color)}")
    d.setProps(hero, mapOf("data-launch-sequence" to NNValue.Str("1"))); d.flush()
    check(white(burger), "cpif fix: the burger white again once the hero has data-launch-sequence: ${burger.style?.get(NNProp.color)}")
    val kid = d.createElement("div", mapOf("className" to NNValue.Str("kid"))); d.append(kid, nav); d.flush()
    fun red() = kid.style?.get(NNProp.color)?.color?.let { it.r > 0.99 && it.g < 0.01 } == true
    d.setProps(body, mapOf("className" to NNValue.Str("top"))); d.flush()
    check(red(), "cpif fix: html:has(> .top) .kid red once <body> has the class: ${kid.style?.get(NNProp.color)}")
    d.setProps(body, mapOf("className" to NNValue.Str(""))); d.flush()
    check(!red(), "cpif fix: html:has(> .top) .kid not red once <body> drops the class: ${kid.style?.get(NNProp.color)}")
    d.remove(hero)
    d.flush()
    check(NNWebIsland.rootHas(d).isEmpty(), "island rootHas: none once the hero is gone: ${NNWebIsland.rootHas(d)}")
    check(!white(burger), "C-160: the burger not white once the hero is removed: ${burger.style?.get(NNProp.color)}")
    d.insert(d.createElement("div", mapOf("data-launch-sequence" to NNValue.Str(""))), main, null); d.flush()
    check(white(burger), "C-160: the burger white once a new hero comes: ${burger.style?.get(NNProp.color)}")
    if (failures.isEmpty()) println("IslandRootHas: all checks passed") else { failures.forEach { println("FAIL: $it") }; exitProcess(1) }
}

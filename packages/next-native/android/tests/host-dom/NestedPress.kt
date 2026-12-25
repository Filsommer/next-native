// A pressable inside a pressable through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's
// nested-press-propagation block. Chrome 157: (1) a `type="button"` (or
// form-less) button inside a link card: the click bubbles (unless a handler stops it) and the link's default still
// navigates unless prevented (MAIN: the button swallowed it); a submit button in a form submits instead. (2) A clickable
// card (`role="button"`, a <button>) holding buttons is a container: its inner buttons are their own nodes (MAIN: one
// leaf); a lone button with a span inside stays one; a `<br>` in a name from content is a space (Chrome: "Spent Add
// stop"; MAIN: "SpentAdd stop"). Usage: java … NestedPressKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNAccessibility
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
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
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]],
        "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]], "a": [[3, "", {"display": "block"}]],
        "form": [[4, "", {"display": "block"}]], "span": [[5, "", {"display": "inline"}]],
        "button": [[6, "", {"display": "inline-block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { } // never flushed
    val log = ArrayList<String>()
    var stopAt = ""; var preventAt = ""
    d.delegate = object : NNDocumentDelegate {
        override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
            if (event != "click" && event != "submit") return 0
            val id = element.props["id"]?.string ?: return 0
            log.add("$id:$event")
            var r = NNDocument.HANDLED
            if (id == stopAt) r = r or NNDocument.STOP_PROPAGATION
            if (id == preventAt) r = r or NNDocument.PREVENT_DEFAULT
            return r
        }
        override fun navigate(document: NNDocument, path: String, link: NNElement) { log.add("navigate $path") }
    }
    fun s(v: String) = NNValue.Str(v)
    fun e(tag: String, id: String, more: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val el = d.createElement(tag, more + mapOf("id" to s(id))); for (k in kids) d.append(k, el); return el
    }
    val button = mapOf("type" to s("button"))
    val pill = e("button", "pill", button, listOf(d.createText("Add")))
    val bare = e("button", "bare", kids = listOf(d.createText("Add 2"))) // type submit, no form
    val sub = e("button", "sub", kids = listOf(d.createText("Send")))
    val lone = e("button", "lone", kids = listOf(d.createText("Plain")))
    val inCard = e("button", "incard", button, listOf(d.createText("Add expense")))
    val card = e("div", "card", mapOf("role" to s("button"), "tabIndex" to NNValue.Number(0.0)), listOf(e("span", "t", kids = listOf(d.createText("Budget"))), inCard))
    val bcard = e("button", "bcard", button, listOf(d.createText("Spent"), e("br", "br"), e("button", "inb", button, listOf(d.createText("Add stop")))))
    val solo = e("button", "solo", button, listOf(e("span", "s", kids = listOf(d.createText("Only")))))
    // the fix's cards (nested-press-propagation-skeptic §3): an author's name, a tile with no text of its own
    val rb = mapOf("role" to s("button"), "tabIndex" to NNValue.Number(0.0))
    val k2 = e("div", "k2", rb + mapOf("aria-label" to s("Open trip")), listOf(d.createText("Trip"), e("button", "k2b", button, listOf(d.createText("Edit")))))
    val k3 = e("div", "k3", rb + mapOf("aria-label" to s("Open photo")), listOf(e("div", "k3pic"), e("button", "k3b", button + mapOf("aria-label" to s("Favorite")), listOf(d.createText("*")))))
    val k3n = e("div", "k3n", rb, listOf(e("div", "k3npic"), e("button", "k3nb", button, listOf(d.createText("Like")))))
    d.setRoot(e("html", "html", kids = listOf(e("body", "body", kids = listOf(
        e("a", "link", mapOf("href" to s("/trip/budget")), listOf(d.createText("Card"), pill)),
        e("a", "link2", mapOf("href" to s("/trip/2")), listOf(d.createText("Card 2"), bare)),
        e("a", "link3", mapOf("href" to s("/trip/3")), listOf(e("form", "fm", kids = listOf(sub)))),
        lone, card, bcard, solo, k2, k3, k3n)))))
    // (scripted clicks: a tap plays a haptic through android.util.Log, not on the host JVM; the default actions are the same)
    fun run(el: NNElement, stop: String = "", prevent: String = ""): String {
        log.clear(); stopAt = stop; preventAt = prevent
        d.click(el, scripted = true)
        return log.joinToString(" ")
    }
    val cases = listOf(
        Triple(run(pill), "pill:click link:click body:click html:click navigate /trip/budget", "pill in a link card"),
        Triple(run(pill, stop = "pill"), "pill:click navigate /trip/budget", "pill stops propagation (Chrome: the link still navigates)"),
        Triple(run(pill, stop = "pill", prevent = "pill"), "pill:click", "pill prevents + stops (no navigation)"),
        Triple(run(bare, stop = "bare"), "bare:click navigate /trip/2", "form-less <button> stops"),
        Triple(run(lone), "lone:click body:click html:click", "a lone button"),
        Triple(run(inCard, stop = "incard"), "incard:click", "a card's inner button stops: the card's handler does not run"),
        Triple(run(inCard), "incard:click card:click body:click html:click", "a card's inner button bubbles to the card"),
    )
    for ((got, want, what) in cases) check(got == want) { "(1) $what: $got (want $want)" }
    val submitted = run(sub) // its form's submission (to the page's own URL), not the link around it
    check(submitted.contains("fm:submit") && !submitted.contains("/trip/3")) { "(1) a submit button in a form inside a link submits: $submitted" }
    val dump = NNAccessibility.dump(d)
    val lines = dump.lines().map { it.trim() }
    check(lines.any { it.startsWith("button \"Add expense\"") } && lines.any { it.startsWith("button \"Add stop\"") } &&
        lines.any { it.startsWith("button \"Only\"") } && lines.any { it.startsWith("button \"Spent Add stop\"") }) { // (the card keeps its name from content, as Chrome's node)
        "(2) a clickable card's inner buttons are their own nodes, a lone button one:\n$dump"
    }
    // (3) a card button keeps an author's name (or has nothing but controls): NNAccessibilityProvider gives its node that
    // name as its content description (MAIN after the merge: text null, TalkBack read the child's text); iOS: an element
    val link = d.root!!.children[0].children[0]
    val named = listOf(card, k2, k3, k3n, bcard, lone, link).map { "${it.props["id"]?.string}=${NNAccessibility.namedContainer(it, NNAccessibility.role(it))}" }
    check(named == listOf("card=false", "k2=true", "k3=true", "k3n=true", "bcard=false", "lone=false", "link=false")) { "(3) namedContainer: $named" }
    if (failures.isEmpty()) println("nested press: $checked checks passed")
    else { println("nested press: ${failures.size} of $checked checks failed"); failures.forEach { println("  FAIL $it") }; exitProcess(1) }
}

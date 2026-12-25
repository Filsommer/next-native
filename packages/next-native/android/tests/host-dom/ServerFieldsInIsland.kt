// A page inside a client Providers is that island's server children: rendered anew (a streamed late boundary, a refresh,
// a Server Action's answer), the island gets new server children in a new placeholder (NNTreePatch: an island change).
// NNForms.userState / carry give a server field there the user's text, focus and caret, as React keeps the DOM node; the
// island's own (JS-rendered, positive id) fields stay out (handed over with it). MAIN stopped at the island: the field
// came back empty and unfocused (probe /srv/14000). A field the patch
// kept is left as it is (the caret where the user has it). The twin of the DOM suite's "fgfdl fix 2 (must-fix 2)" block.
// Usage: java … ServerFieldsInIslandKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.forms.NNForms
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
        "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]], "form": [[3, "", {"display": "block"}]],
        "main": [[4, "", {"display": "block"}]], "input": [[5, "", {"display": "inline-block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { } // never flushed
    d.delegate = object : NNDocumentDelegate {
        override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int = 0
    }
    fun s(v: String) = NNValue.Str(v)
    fun e(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList(), id: Int? = null): NNElement {
        val el = d.createElement(tag, props, id); for (k in kids) d.append(k, el); return el
    }
    // (focus() ends in NNWebIslands.nativeClick, Android-only: on the host JVM it throws after the control, the document's
    // focused control and the states are set; the focus event is not dispatched)
    fun quiet(f: () -> Unit) { try { f() } catch (e: Throwable) { } }
    fun page(q: NNElement) = e("main", kids = listOf(e("form", kids = listOf(q))))
    // mounted: the placeholder holds the island's JS elements (its own field `js`, the JS nn-slot) and, in that slot, the
    // holder (a native nn-slot) of its server children
    val q = e("input", mapOf("name" to s("q")))
    val js = e("input", mapOf("name" to s("js")), id = 1002)
    val holder = e("nn-slot", kids = listOf(page(q)))
    val island = e("nn-island", kids = listOf(e("div", kids = listOf(js, e("nn-slot", kids = listOf(holder), id = 1003)), id = 1001)))
    val html = e("html", kids = listOf(e("body", kids = listOf(island))))
    d.setRoot(html)
    val qc = NNForms.control(q, d)!!
    qc.setValue("abcd"); qc.userEdited = true
    NNForms.control(js, d)!!.let { it.setValue("own"); it.userEdited = true }
    quiet { qc.focus() }
    val focused = d.focusedControl === qc
    qc.setSelection(2, 2)
    val state = NNForms.userState(html, d)
    // rendered anew: a new placeholder with the new server children (not mounted yet: they are its children)
    val q2 = e("input", mapOf("name" to s("q")))
    val js2 = e("input", mapOf("name" to s("js")), id = 1012) // (a JS field the island renders anew: not the server's)
    val html2 = e("html", kids = listOf(e("body", kids = listOf(e("nn-island", kids = listOf(page(q2), js2))))))
    d.setRoot(html2)
    if (state != null) quiet { NNForms.carry(state, html2, d) }
    val c2 = NNForms.control(q2, d)!!
    val sel = state?.fields?.values?.firstOrNull { it.focused }?.selection?.joinToString("-")
    val got = "${c2.value} ${d.focusedControl === c2} $sel"
    check(focused && got == "abcd true 2-2") { "a server field in a client Providers' children, rendered anew: $got (abcd true 2-2: value, focus, the caret carried; MAIN: '' false null)" }
    check(NNForms.control(js2, d)!!.value == "") { "an island's own field takes nothing from the user state: '${NNForms.control(js2, d)!!.value}' ('')" }
    // a patch that keeps the field: carry leaves it (the caret stays where the user moved it since)
    val kept = NNForms.userState(html2, d)
    c2.setSelection(0, 0)
    if (kept != null) quiet { NNForms.carry(kept, html2, d) }
    check(c2.selectionStart == 0 && c2.selectionEnd == 0) { "a kept field's caret after carry: ${c2.selectionStart}-${c2.selectionEnd} (0-0)" }
    if (failures.isEmpty()) println("ServerFieldsInIsland: all $checked checks passed")
    else { failures.forEach { println("FAIL: $it") }; println("ServerFieldsInIsland: ${failures.size} of $checked failed"); exitProcess(1) }
}

// A details' body is laid out in its ::details-content box: the Kotlin twin of ios/Tests/DOM's "tw-states-and-atoms fix"
// block on the host JVM (no inline content at a flush here: the host has no android.graphics text, so the body's inline
// elements are display: none and the owner walks and the dirtying are checked, not line heights; the emulator probe
// shows the heights).
// Usage: java … DetailsContentOwnerKt (libnn on java.library.path; yoga-fixtures/run.sh compiles and runs it).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.boxOwner
import dev.nextnative.dom.layoutParent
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
    // `.m details::details-content` is a tag-level entry (daisyUI 5's menu): in every details' rules, matching only in .m
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]],
        "div": [[1, "", {"display": "block"}]], "span": [[1, "", {"display": "none"}]], "summary": [[1, "", {"display": "block", "height": 24}]],
        "details": [[1, "", {"display": "block", "width": 200}], [2, "details-content", {"height": 0}, {"r": [" ", {"c": ["m"]}]}]]},
        "classes": {"dcp": [[3, "details-content", {"padding": 10}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    fun el(tag: String, cls: String = "", kids: List<NNElement> = emptyList(), open: Boolean = true): NNElement {
        val p = HashMap<String, NNValue>(); if (cls.isNotEmpty()) p["className"] = NNValue.Str(cls); if (open) p["open"] = NNValue.Bool(true)
        val e = d.createElement(tag, p); for (k in kids) d.append(k, e); return e
    }
    val sumA = el("summary", open = false); val spA = el("span", open = false); val inner = el("span", open = false)
    d.append(inner, spA)
    val dA = el("details", "dcp", listOf(sumA, spA))
    val spD = el("span", open = false); val dD = el("details", "", listOf(el("summary", open = false), spD))
    val dE = el("details", "", listOf(el("summary", open = false), el("span", open = false)))
    d.setRoot(el("html", open = false, kids = listOf(el("body", open = false, kids = listOf(dA, dD, el("div", "m", listOf(dE), open = false))))))
    flush()
    val content = dA.detailsContent
    check(content != null && layoutParent(spA) === content && layoutParent(sumA) === dA && boxOwner(inner) === content) {
        "a boxed details' body is laid out in its ::details-content box: layoutParent(span) ${layoutParent(spA)?.tag}, of the summary ${layoutParent(sumA)?.tag}, " +
            "boxOwner(inline) ${boxOwner(inner)?.tag} (::details-content, details, ::details-content)"
    }
    // new text in an element of the body dirties the box's text (NNDocument.contentChanged -> textOwner), not the details'
    content?.box?.textDirty = false; dA.box?.textDirty = false
    d.append(d.createText("x"), inner)
    check(content?.box?.textDirty == true && dA.box?.textDirty == false) {
        "text appended in a ::details-content body: the box's text dirty ${content?.box?.textDirty} (true), the details' ${dA.box?.textDirty} (false)"
    }
    d.remove(inner)
    flush()
    check(dD.detailsContent == null && boxOwner(spD) === dD && dE.detailsContent != null) {
        "a tag-level `.m details::details-content` rule: box outside .m ${dD.detailsContent != null} (false), inside .m ${dE.detailsContent != null} (true)"
    }
    if (failures.isEmpty()) println("details-content owner: $checked checks pass")
    else { for (f in failures) println("FAIL $f"); println("details-content owner: ${failures.size} of $checked checks failed"); exitProcess(1) }
}

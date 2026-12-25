// An `aria-modal` dialog is the modal scope (the page out of the accessibility tree and of Tab's reach) only while it
// holds the keyboard focus, as WebKit's AXObjectCache::updateCurrentModalNode (Chrome with renderer accessibility on
// prunes once focus is inside too: juno-a11y-audit.md §3 #1). The twin
// of ios/Tests/DOM's juno-a11y-audit block (the juno port's Dialog opens without
// moving focus; MAIN pruned the page natively while both browsers read it). Usage: java … AriaModalFocusKt (libnn on
// java.library.path; yoga-fixtures/run.sh compiles it with the runtime and runs it after the Yoga dump)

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
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]],
        "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]], "button": [[3, "", {"display": "inline-block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { } // never flushed: the host JVM has no android.graphics text
    fun el(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
    }
    fun s(v: String) = NNValue.Str(v)
    val trigger = el("button", mapOf("id" to s("open")), listOf(d.createText("Delete account")))
    val ok = el("button", mapOf("id" to s("ok")), listOf(d.createText("Cancel")))
    val dialog = el("div", mapOf("role" to s("dialog"), "aria-modal" to s("true")), listOf(ok))
    d.setRoot(el("html", kids = listOf(el("body", kids = listOf(trigger, dialog)))))
    fun scope() = NNFocus.scope(d)?.let { if (it === dialog) "dialog" else it.tag } ?: "page"
    val none = scope()
    d.focusedElement = trigger; val outside = scope()
    d.focusedElement = ok; val inside = scope()
    check(none == "page" && outside == "page" && inside == "dialog") {
        "aria-modal is modal only with focus in it: no focus $none, focus on the trigger $outside, focus inside $inside (WebKit: page page dialog; MAIN: dialog dialog dialog)"
    }
    for (f in failures) println("FAIL juno-a11y-audit: $f")
    println("juno-a11y-audit: ${checked - failures.size}/$checked passed")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

// JS's el.click() through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's
// juno-gap-file-input-click block (NNDocument.click(scripted = true), forms/NNFormsBridge "click";
//). Chrome 157: the click bubbles, then the activation unless prevented (a
// checkbox toggles with input + change, a label clicks its control, a submit button submits its form); a disabled control
// gets nothing; an open auto popover stays and a text field gets no focus. (A tap, d.click(el), plays a haptic:
// android.util.Log, not on the host JVM.) Usage: java … ScriptedClickKt (yoga-fixtures/run.sh compiles and runs it)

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
        "fieldset": [[4, "", {"display": "block"}]], "button": [[5, "", {"display": "inline-block"}]],
        "input": [[6, "", {"display": "inline-block"}]], "label": [[7, "", {"display": "inline"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { } // never flushed
    val log = ArrayList<String>()
    d.delegate = object : NNDocumentDelegate {
        override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
            val id = element.props["id"]?.string ?: return 0
            if (id == "html" || id == "body" || (id == "wrap" && event != "click")) return 0
            log.add("$id:$event")
            return if (id == "pv" && event == "click") NNDocument.HANDLED or NNDocument.PREVENT_DEFAULT else NNDocument.HANDLED
        }
    }
    fun s(v: String) = NNValue.Str(v)
    fun e(tag: String, id: String, more: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val el = d.createElement(tag, more + mapOf("id" to s(id))); for (k in kids) d.append(k, el); return el
    }
    val box = mapOf("type" to s("checkbox"))
    val u = e("input", "u", box); val lc = e("input", "lc", box); val pv = e("input", "pv", box)
    val lb = e("label", "lb", mapOf("htmlFor" to s("lc")), listOf(d.createText("Lbl")))
    val sb = e("button", "sb", kids = listOf(d.createText("sb"))); val ds = e("button", "ds", kids = listOf(d.createText("ds")))
    val tx = e("input", "tx", mapOf("name" to s("tx")))
    val fi = e("input", "fi", mapOf("type" to s("file"), "hidden" to NNValue.Bool(true)))
    val pop = e("div", "pop", mapOf("popover" to s("auto")), listOf(d.createText("pop")))
    d.setRoot(e("html", "html", kids = listOf(e("body", "body", kids = listOf(e("div", "wrap", kids = listOf(
        e("form", "files", kids = listOf(fi)), u, lb, lc, pv, tx, e("form", "fm", kids = listOf(e("input", "q", mapOf("name" to s("q"), "defaultValue" to s("x"))), sb)),
        e("fieldset", "fs", mapOf("disabled" to NNValue.Bool(true)), listOf(ds)), pop)))))))
    fun on(el: NNElement) = NNForms.control(el, d)?.checked ?: false
    d.topLayer.showPopover(pop)
    // fi, a file input without a box: its picker opens from main through android.os.Handler, a stub on the host JVM that
    // throws "Stub!": each throw is one picker request. One picker at a time (Chrome 157: one chooser for
    // `f.click(); f.click()`; iOS NNFileControl.picking): the second click asks for none until the first one closes.
    fun pickers(n: Int, action: () -> Unit): Int {
        var asked = 0
        repeat(n) { try { action() } catch (e: RuntimeException) { if (e.message == "Stub!") asked++ else throw e } }
        return asked
    }
    val fc = NNForms.control(fi, d)!!
    val first = pickers(2) { d.click(fi, scripted = true) }
    check(first == 1) { "fi.click(); fi.click(): $first picker requests (Chrome, iOS: 1)" }
    val open = pickers(1) { check(!fc.openPicker()) { "showPicker() with the picker open: true (iOS: false)" } }
    check(open == 0) { "showPicker() with the picker open: $open picker requests (0)" }
    log.clear()
    fc.pickCancelled()
    check(log == listOf("fi:cancel", "files:cancel")) { "file cancel should bubble to the form once: $log" }
    val again = pickers(2) { d.click(fi, scripted = true) }
    check(again == 1) { "fi.click() twice after a cancel: $again picker requests (1)" }
    fc.filesPicked(listOf(dev.nextnative.forms.NNPickedFile("/tmp/a.png", "a.png", "image/png", 1L, 0.0)), java.io.File("/tmp/nn-host-none"))
    val picked = pickers(1) { d.click(fi, scripted = true) }
    check(picked == 1 && fc.files.size == 1) { "fi.click() after a pick: $picked picker requests (1), ${fc.files.size} files (1)" }
    val els = listOf(u, lb, pv, sb, ds, tx)
    val want = listOf("u:click wrap:click u:input u:change", "lb:click wrap:click lc:click wrap:click lc:input lc:change",
        "pv:click wrap:click", "sb:click fm:click wrap:click fm:submit", "", "tx:click wrap:click")
    for ((i, el) in els.withIndex()) {
        log.clear(); d.click(el, scripted = true)
        val got = log.joinToString(" ")
        check(got == want[i]) { "${el.props["id"]?.string}.click(): $got (want ${want[i]})" }
    }
    val state = "u=${on(u)} lc=${on(lc)} pv=${on(pv)} focus=${d.focusedElement?.props?.get("id")?.string ?: "none"} popover=${d.topLayer.isOpen(pop)}"
    check(state == "u=true lc=true pv=false focus=none popover=true") { "after the scripted clicks $state (Chrome: u, lc checked, pv not, no focus, the popover open)" }
    for (f in failures) println("FAIL juno-gap-file-input-click: $f")
    println("juno-gap-file-input-click: ${checked - failures.size}/$checked passed")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

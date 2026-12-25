// a11y-android-presented-screens fix (skeptic §3.2) through the Kotlin runtime's NNDocument on the host JVM: a toast
// shown while a modal dialog stays open is in the accessibility tree beside the dialog (NNAccessibility.tree's modal
// scope; MAIN: the dialog alone), as Chrome 157 on Android keeps sonner's region beside a shadcn Dialog; a toaster under
// an aria-hidden wrapper stays out. Android only (iOS's toast window exposes its card views to VoiceOver itself).
// Usage: java … ToastBesideModalKt (yoga-fixtures/run.sh compiles it with the runtime and runs it after the Yoga dump)

import dev.nextnative.dom.NNAccessibility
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
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]],
        "div": [[2, "", {"display": "block"}]], "button": [[3, "", {"display": "inline-block"}]]}}""".toByteArray())
    fun s(v: String) = NNValue.Str(v)
    fun dump(hiddenWrapper: Boolean): String {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        d.schedule = { } // never flushed (the host JVM has no android.graphics text): names come from the DOM
        fun el(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
            val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
        }
        fun button(name: String) = el("button", kids = listOf(d.createText(name)))
        val card = el("div", mapOf("\$nnToast" to NNValue.Obj(mapOf("id" to s("1")))), listOf(button("Retry")))
        val toaster = el("nn-toaster", kids = listOf(card))
        val save = button("Save in dialog")
        val dialog = el("div", mapOf("role" to s("dialog"), "aria-modal" to s("true"), "aria-label" to s("Save dialog")), listOf(save))
        val body = el("body", kids = listOf(button("Open dialog"), dialog, if (hiddenWrapper) el("div", mapOf("aria-hidden" to s("true")), listOf(toaster)) else toaster))
        d.setRoot(el("html", kids = listOf(body)))
        d.focusedElement = save // as shadcn's Dialog focuses its content on open (an aria-modal dialog is modal while focus is in it: juno-a11y-audit)
        return NNAccessibility.tree(d).joinToString(" | ") { n -> ArrayList<String>().also { n.dump(0, it) }.joinToString(" / ") { it.trim() } }
    }
    val open = dump(false)
    if (open != "dialog \"Save dialog\" / button \"Save in dialog\" | button \"Retry\"")
        failures.add("a toast beside an open modal dialog: $open (Chrome 157: the dialog and the toast's Retry button)")
    val hidden = dump(true)
    if (hidden != "dialog \"Save dialog\" / button \"Save in dialog\"")
        failures.add("a toaster under aria-hidden beside the dialog: $hidden (expected: the dialog alone)")
    for (f in failures) println("FAIL toast-beside-modal: $f")
    println("toast-beside-modal: ${2 - failures.size}/2 passed")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

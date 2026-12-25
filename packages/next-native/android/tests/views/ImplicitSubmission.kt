// The keyboard's default action after an uncancelled single-line Enter. Run with NN_VIEWS=ImplicitSubmission.
import android.os.Looper
import android.view.inputmethod.EditorInfo
import dev.nextnative.app.NNCore
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNFocus
import dev.nextnative.forms.NNForms
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    testControlContext()
    NNYogaNative.load(1f)
    NNCore.post {
        val table = NNStyleTable("""{"v":1,"rem":16,"tags":{"form":[[1,"",{"display":"block"}]],
            "input":[[2,"",{"display":"block"}]],"button":[[3,"",{"display":"block"}]]}}""".toByteArray())
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 400.0, height = 512.0))
        d.schedule = {}
        val form = d.createElement("form", emptyMap())
        fun child(tag: String) = d.createElement(tag, emptyMap()).also { d.append(it, form) }
        val first = child("input")
        val last = child("input")
        val save = child("button")
        val other = child("button")
        d.setRoot(form)
        d.flush()
        val log = mutableListOf<String>()
        d.delegate = object : NNDocumentDelegate {
            override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
                if (event == "click" && element === save) log.add("click")
                if (event != "submit") return 0
                log.add("submit:${payload["submitter"]}")
                return NNDocument.PREVENT_DEFAULT
            }
        }
        val want = listOf("click", "submit:${save.id.toDouble()}")
        for (field in listOf(first, last)) {
            NNForms.enter(field, d)
            check(log == want) { "Enter in field ${field.id}: $log, expected $want" }
            log.clear()
        }
        check(NNForms.returnKey(first, d) == EditorInfo.IME_ACTION_GO)
        check(NNFocus.focus(save, d, visible = true))
        check(NNFocus.key("Enter", false, d) && log == want) { "button Enter: $log" }
        log.clear()
        d.setProps(save, mapOf("disabled" to NNValue.Bool(true)))
        NNForms.enter(first, d)
        check(log.isEmpty()) { "disabled default must block the next submitter: $log" }

        // Without a button, a second text field blocks Enter but a date/time picker does not.
        d.remove(save); d.remove(other); d.remove(last)
        val pickers = listOf("date", "time", "datetime-local", "month", "week")
        val failures = mutableListOf<String>()
        for (type in pickers + listOf("text", "number", "unknown")) {
            val second = d.createElement("input", mapOf("type" to NNValue.Str(type)))
            d.append(second, form); d.flush()
            log.clear()
            NNForms.enter(first, d)
            val expected = if (type in pickers) listOf("submit:0.0") else emptyList()
            if (log != expected) failures.add("buttonless Enter with $type: $log, expected $expected")
            d.remove(second)
        }
        check(failures.isEmpty()) { failures.joinToString("\n") }
        println("implicit submission: first and last fields, Go, focused button, disabled default and buttonless forms passed")
        exitProcess(0)
    }
    Looper.loop()
}

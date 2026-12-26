// The opener leaves the virtual tree while a modal is up. A close must target its new id,
// once, and only if a later focus change hasn't superseded the return before the snapshot.
import android.os.Looper
import android.view.KeyEvent
import android.view.MotionEvent
import dev.nextnative.app.NNNavigator
import dev.nextnative.app.NNAXSnapshotBuilder
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNFocus
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

fun main() {
    Looper.prepareMainLooper()
    testControlContext()
    NNYogaNative.load(1f)
    val table = NNStyleTable("""{"v":1,"rem":16,"tags":{
        "html":[[1,"",{"display":"block"}]],"div":[[2,"",{"display":"block"}]],
        "button":[[3,"",{"display":"block","width":120,"height":40}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = {}
    d.accessibilityOn = { true }
    val root = d.createElement("html")
    val opener = d.createElement("button", mapOf("aria-label" to NNValue.Str("Open")))
    val other = d.createElement("button", mapOf("aria-label" to NNValue.Str("Other")))
    val overlay = d.createElement("nn-overlay", mapOf("kind" to NNValue.Str("dialog"), "open" to NNValue.Bool(false)))
    val popup = d.createElement("div", mapOf("\$nnPart" to NNValue.Str("popup"), "role" to NNValue.Str("dialog")))
    val close = d.createElement("button", mapOf("aria-label" to NNValue.Str("Close")))
    d.append(close, popup)
    d.append(popup, overlay)
    for (el in listOf(other, opener, overlay)) d.append(el, root)
    d.setRoot(root)
    d.flush()
    val builder = NNAXSnapshotBuilder()
    fun openerId(button: NNElement = opener) = builder.build(d).nodes.let { nodes ->
        (0 until nodes.size()).firstNotNullOfOrNull { nodes.valueAt(it).takeIf { n -> n.elementId == button.id }?.id }
    }
    check(d.focusedElement == null)
    // A native control takes the tap. No DOM element receives setPressed.
    d.inputModality = NNNavigator.inputModality
    val down = MotionEvent.obtain(0, 0, MotionEvent.ACTION_DOWN, 0f, 0f, 0)
    NNNavigator.touched(down)
    down.recycle()
    check(NNFocus.focus(opener, d, scroll = false) && !d.focusVisible) { "script focus after a native tap" }
    NNFocus.blur(d)
    NNNavigator.key(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_TAB))
    check(NNFocus.focus(other, d, scroll = false) && d.focusVisible) { "script focus after hardware Tab" }
    NNFocus.blur(d)
    repeat(3) { round ->
        val before = checkNotNull(openerId())
        d.click(opener)
        d.setProps(overlay, mapOf("open" to NNValue.Bool(true)))
        d.flush()
        check(openerId() == null)
        d.setProps(overlay, mapOf("open" to NNValue.Bool(false)))
        d.flush()
        check(d.focusedElement === opener)
        if (round == 2) check(NNFocus.focus(other, d, scroll = false))
        val snapshot = builder.build(d)
        val after = checkNotNull(openerId())
        check(after != before)
        check(snapshot.dialogReturn == (if (round == 2) null else after))
        check(builder.build(d).dialogReturn == null)
    }
    // Accessibility activation doesn't send ACTION_FOCUS first. DOM focus is still on
    // the previous button, even when a descendant of another trigger was clicked.
    for (kind in listOf("dialog", "drawer")) {
        val trigger = d.createElement("button", mapOf("\$nnTrigger" to NNValue.Str(kind), "aria-label" to NNValue.Str(kind)))
        val child = d.createElement("span")
        val modal = d.createElement("nn-overlay", mapOf("kind" to NNValue.Str(kind), "for" to NNValue.Str(kind), "open" to NNValue.Bool(false)))
        val panel = d.createElement("div", mapOf("\$nnPart" to NNValue.Str("popup"), "role" to NNValue.Str("dialog")))
        d.append(child, trigger)
        d.append(d.createElement("button"), panel)
        d.append(panel, modal)
        d.append(trigger, root)
        d.append(modal, root)
        d.flush()
        val before = checkNotNull(openerId(trigger))
        d.click(child)
        d.setProps(modal, mapOf("open" to NNValue.Bool(true)))
        d.flush()
        check(openerId(trigger) == null)
        d.setProps(modal, mapOf("open" to NNValue.Bool(false)))
        d.flush()
        val snapshot = builder.build(d)
        val after = checkNotNull(openerId(trigger))
        check(d.focusedElement === trigger && after != before && snapshot.dialogReturn == after) {
            "$kind returned to ${d.focusedElement?.id} instead of ${trigger.id}, AX ${snapshot.dialogReturn} instead of $after"
        }
        // Reopening without a new activation must not replay the previous click.
        check(NNFocus.focus(other, d, scroll = false))
        d.setProps(modal, mapOf("open" to NNValue.Bool(true)))
        d.flush()
        d.setProps(modal, mapOf("open" to NNValue.Bool(false)))
        d.flush()
        check(d.focusedElement === other)
    }
    // A menu item opens a controlled dialog in its click handler. The tap must not
    // dismiss the keyboard the handler just requested.
    val item = d.createElement("div")
    val rename = d.createElement("nn-overlay", mapOf("kind" to NNValue.Str("dialog"), "open" to NNValue.Bool(false)))
    val panel = d.createElement("div", mapOf("\$nnPart" to NNValue.Str("popup"), "tabIndex" to NNValue.Number(-1.0)))
    val title = d.createElement("input", mapOf("value" to NNValue.Str("Porto")))
    d.append(title, panel)
    d.append(panel, rename)
    d.append(rename, root)
    d.append(item, root)
    d.pointerInput = true
    d.delegate = object : NNDocumentDelegate {
        override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
            if (event == "click" && element === item) {
                d.setProps(rename, mapOf("open" to NNValue.Bool(true)))
                d.flush()
            }
            return 0
        }
    }
    for ((initial, start) in listOf("select" to 0, "first" to 5)) {
        d.setProps(panel, mapOf("\$nnInitialFocus" to NNValue.Str(initial)))
        d.click(item)
        check(d.focusedElement === title && d.focusedControl?.selectionStart == start && d.focusedControl?.selectionEnd == 5) {
            "Rename with $initial should leave the title focused with selection $start..5"
        }
        d.setProps(rename, mapOf("open" to NNValue.Bool(false)))
        d.flush()
    }
    d.dispose()
    println("Dialog focus return passed (cold, repeat, redirected, different dialog and drawer)")
}

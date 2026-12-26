// Outside presses and Escape on Base UI overlays through the Kotlin runtime's NNDocument on the host JVM: the twin of
// ios/Tests/DOM's tpcr-overlays block (NNOverlays.outsidePress / dismissTop and
// tpcr-overlays-fix2.md). Usage: java … OverlayPressesKt   (libnn on java.library.path: yoga-fixtures/hostlib.sh's build;
// yoga-fixtures/run.sh compiles it with the runtime and runs it after the Yoga dump: one host compile for both)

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
    var checked = 0
    val failures = ArrayList<String>()
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]],
        "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]], "span": [[3, "", {"display": "inline"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    val log = ArrayList<String>()
    d.delegate = object : NNDocumentDelegate {
        override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
            if (event == "dismiss") element.props["for"]?.string?.let { log.add("$it:${payload["reason"]}") }
            return NNDocument.HANDLED
        }
    }
    fun el(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
    }
    fun s(v: String) = NNValue.Str(v)
    fun b(v: Boolean) = NNValue.Bool(v)
    fun overlay(kind: String, id: String, open: Boolean, modal: Boolean = true, dismissible: Boolean = true, kids: List<NNElement> = emptyList()) =
        el("nn-overlay", mapOf("kind" to s(kind), "for" to s(id), "open" to b(open), "modal" to b(modal), "dismissible" to b(dismissible)),
            listOf(el("div", mapOf("\$nnPart" to s("positioner")), listOf(el("div", mapOf("\$nnPart" to s("popup")), kids)))))
    /** A trigger as the shims write it, with a label inside (the press lands on the label). */
    fun trigger(id: String, extra: Map<String, NNValue> = emptyMap()): Pair<NNElement, NNElement> {
        val label = el("div") // a block: the host JVM has no android.graphics text
        return el("div", mapOf("\$nnTrigger" to s(id), "\$nnPart" to s("trigger")) + extra, listOf(label)) to label
    }
    fun open(vararg o: NNElement) { for (x in o) { d.setProps(x, mapOf("open" to b(true))); flush() } } // in this order
    fun shut(vararg o: NNElement) { for (x in o) d.setProps(x, mapOf("open" to b(false))); flush() }
    fun press(target: NNElement): Pair<Boolean, List<String>> { log.clear(); val taken = d.overlays.outsidePress(target); flush(); return taken to log.toList() }

    // NAV-21: an AlertDialog and a Dialog without pointer dismissal: outside presses close neither, Escape (back) does
    val alert = overlay("alert-dialog", "alert", open = false, dismissible = false) // as the shim writes it (overlay.js)
    val pdd = overlay("dialog", "pdd", open = false, dismissible = false)
    val outside = el("div")
    val body = el("body", emptyMap(), listOf(alert, pdd, outside))
    d.setRoot(el("html", emptyMap(), listOf(body)))
    flush()
    open(alert)
    val (alertTaken, alertLog) = press(outside)
    log.clear(); d.overlays.dismissTop("escape-key"); flush()
    check(alertTaken && alertLog.isEmpty() && log == listOf("alert:escape-key")) { "NAV-21 AlertDialog: an outside press closes nothing ($alertLog, taken $alertTaken), Escape does ($log)" }
    shut(alert); open(pdd)
    val (_, pddLog) = press(outside)
    log.clear(); d.overlays.dismissTop("escape-key"); flush()
    check(pddLog.isEmpty() && log == listOf("pdd:escape-key")) { "NAV-21 Dialog with disablePointerDismissal: only Escape dismisses it ($pddLog, $log)" }
    shut(pdd)

    // NAV-22 and its trigger rule: a Menu, a Select and a non-modal Popover open inside a Dialog
    val elsewhere = el("div")
    val (menuTrigger, menuLabel) = trigger("menu")
    val (selectTrigger, _) = trigger("select")
    val (popTrigger, popLabel) = trigger("pop")
    val menu = overlay("menu", "menu", open = false, kids = listOf(el("div")))
    val select = overlay("select", "select", open = false, kids = listOf(el("div")))
    val pop = overlay("popover", "pop", open = false, modal = false, kids = listOf(el("div")))
    val dialog = overlay("dialog", "dlg", open = false, kids = listOf(elsewhere, menuTrigger, selectTrigger, popTrigger, menu, select, pop))
    val warnings = mutableListOf<String>()
    dev.nextnative.app.NNDevHooks.log = { level, msg -> if (level == "warn" && "Native Select" in msg) warnings.add(msg) }
    d.setProps(menu.children.first().children.first(), mapOf("data-native-overlay" to s("menu")))
    d.setProps(select.children.first().children.first(), mapOf("data-native-control" to s("platform")))
    d.append(dialog, body)
    flush()
    dev.nextnative.app.NNDevHooks.log = null
    check(warnings.size == 1) { "A single Native Select warning for old menu options: $warnings" }
    open(dialog, menu)
    for (nested in listOf(menu, select, pop)) {
        check(d.overlays.inModal(nested.children.first())) { "a nested positioner belongs above its dialog backdrop" }
    }
    // Shadcn centers its dialog with translate(-50%, -50%). A portal anchors at the
    // trigger's painted position even though the positioner lives in the top root.
    val popup = dialog.children.first().children.first()
    val unshifted = d.overlays.rectInViewport(menuTrigger)!!
    d.setProps(popup, mapOf("style" to NNValue.Obj(mapOf("transform" to s("translate(-30px, -20px)")))))
    flush()
    val shifted = d.overlays.rectInViewport(menuTrigger)!!
    check(shifted[0] == unshifted[0] - 30f && shifted[1] == unshifted[1] - 20f) {
        "anchor moves with dialog: ${unshifted.toList()} -> ${shifted.toList()}"
    }
    var r = press(elsewhere)
    check(r == (true to listOf("menu:outside-press"))) { "NAV-22 a press elsewhere in the Dialog closes its Menu only, taken: $r" }
    r = press(menuLabel)
    check(r == (false to emptyList<String>())) { "a press on the Menu's own trigger in the Dialog is not outside (the trigger toggles it, trigger-press): $r" }
    shut(menu); open(select)
    r = press(selectTrigger)
    check(r == (false to emptyList<String>())) { "a press on the Select's own trigger in the Dialog is not outside: $r" }
    r = press(elsewhere)
    check(r == (true to listOf("select:outside-press"))) { "NAV-22 a press elsewhere in the Dialog closes its Select, taken: $r" }
    shut(select); open(pop)
    r = press(popLabel)
    check(r == (false to emptyList<String>())) { "a press on the non-modal Popover's own trigger in the Dialog is not outside (MAIN: shut by outside-press, reopened by the click): $r" }
    r = press(elsewhere)
    check(r == (false to listOf("pop:outside-press"))) { "NAV-22 a press elsewhere in the Dialog closes its non-modal Popover, not taken: $r" }
    r = press(menuLabel)
    check(r == (false to listOf("pop:outside-press"))) { "another overlay's trigger is outside the Popover: $r" }
    shut(pop, dialog)

    // a submenu: its trigger is an item of the open menu, the submenu's overlay inside that menu's popup
    val item = el("div")
    val (subTrigger, subLabel) = trigger("sub")
    val sub = overlay("menu", "sub", open = false, kids = listOf(el("div")))
    val parent = overlay("menu", "parent", open = false, kids = listOf(item, subTrigger, sub))
    d.append(parent, body)
    flush()
    open(parent, sub)
    r = press(subLabel)
    check(r == (false to emptyList<String>())) { "a press on an open submenu's trigger is not outside (it toggles it shut; MAIN: shut and reopened): $r" }
    r = press(item)
    check(r.second == listOf("sub:outside-press")) { "a press on another item of the menu closes the submenu only: $r" }
    r = press(outside)
    check(r.second == listOf("sub:outside-press", "parent:outside-press")) { "a press outside both closes the submenu and its menu: $r" }

    shut(sub, parent)

    // persistent-glass-sheet fix: a press outside a Dialog opened from a dismissible persistent sheet (a Drawer with
    // modal={false}) closes that Dialog only (Chrome 157 / Base UI 1.8: the sheet stays; before, it heard outside-press
    // too); with nothing open in it the sheet hears it (iOS: ios/Tests/DOM's persistent-glass-sheet fix block)
    val inDialog = el("div")
    val nested = overlay("dialog", "nested", open = false, kids = listOf(inDialog))
    val sheet = overlay("drawer", "sheet", open = false, modal = false, kids = listOf(el("div"), nested))
    val page = el("div")
    d.append(page, body); d.append(sheet, body)
    flush()
    open(sheet)
    val sheetShown = d.sheets.isSheet(sheet)
    r = press(page)
    check(sheetShown && r.second == listOf("sheet:outside-press")) { "a page press with the persistent sheet alone (presented $sheetShown): $r" }
    open(nested)
    r = press(page)
    check(r.second == listOf("nested:outside-press")) { "a page press with a Dialog opened from the persistent sheet closes the Dialog only (Chrome 157): $r" }
    r = press(inDialog)
    check(r.second.isEmpty()) { "a press inside that Dialog closes nothing: $r" }
    shut(nested)
    // The sheet layer must receive both policies, even if they change while the sheet is open.
    for (swipe in listOf(true, false)) {
        d.setProps(sheet, mapOf("modal" to b(true), "dismissible" to b(!swipe), "swipeDismissible" to b(swipe)))
        flush()
        val spec = d.sheets.specs().firstOrNull { it.label == "drawer" && it.open }
        check(spec != null && spec.modal && spec.swipeDismissible == swipe && spec.dismissible == !swipe) {
            "expected swipe=$swipe, outside=${!swipe}, got ${spec?.swipeDismissible}, ${spec?.dismissible}"
        }
    }
    shut(sheet)

    for (f in failures) println("FAIL overlay presses: $f")
    println("overlay presses: ${checked - failures.size}/$checked passed")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

// android-sheet-survives-navigation: a navigation that parks the
// page's route segment for going back (app/NNScreen.swapSegment: the element stays in the document, out of the tree)
// takes the page's overlays with it, as they unmount with their page on the web and iOS dismisses them
// (NNOverlays.subtreeWillDisappear). MAIN kept an open Drawer's native sheet in NNSheets' specs: it stayed on screen
// over the next page, which has no nn-overlay for it (only a swipe took it away), and an open inline menu kept its
// place in the overlay stack (back on the next page went to it). Fix round (skeptic): JS closes a parked page's overlay
// later than the dismiss (the page's update commits after the swap, or only once it is back); the first fix sent `closed`
// only when JS had closed it inside the dismiss, so the UI SDK Drawer never heard onOpenChangeComplete(false) and its
// nn-overlay stayed mounted closed after back (NNDocument.dismissWithPage). Usage: java … SheetLeavesWithPageKt (yoga-fixtures/run.sh
// compiles and runs it)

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
    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL $what") } }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run(); d.flush() }
    fun el(tag: String, props: Map<String, NNValue>, vararg kids: NNElement): NNElement { val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e }
    fun s(v: String) = NNValue.Str(v)
    fun b(v: Boolean) = NNValue.Bool(v)
    // JS: closes an overlay it is asked to dismiss (Base UI's onOpenChange(false)) unless `keeps` names it; one `later`
    // names it closes after the dispatch (React commits a hidden page's update later: closeLater)
    val events = ArrayList<String>()
    val keeps = HashSet<String>()
    val later = HashSet<String>()
    val deferred = ArrayList<NNElement>()
    fun closeLater() { for (e in deferred) d.setProps(e, mapOf("open" to b(false))); deferred.clear(); flush() }
    d.delegate = object : NNDocumentDelegate {
        override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
            if (element.tag != "nn-overlay" || event == "opened") return 0
            val name = element.props["for"]?.string ?: "?"
            events.add("$name $event${payload["reason"]?.let { " $it" } ?: ""}")
            if (event == "dismiss" && name in later) deferred.add(element)
            else if (event == "dismiss" && name !in keeps) document.setProps(element, mapOf("open" to b(false)))
            return 0
        }
    }
    fun overlay(name: String, kind: String, modal: Boolean = true) =
        el("nn-overlay", mapOf("kind" to s(kind), "for" to s(name), "open" to b(true), "modal" to b(modal)),
            el("div", mapOf("\$nnPart" to s("positioner")), el("div", mapOf("\$nnPart" to s("popup"), "role" to s("dialog")), el("div", emptyMap()))))
    fun shown() = d.sheets.specs()

    val drawer = overlay("drawer", "drawer")
    val kept = overlay("kept", "drawer")
    val persistent = overlay("persistent", "drawer", modal = false)
    val menu = overlay("menu", "menu")
    val lateDrawer = overlay("late-drawer", "drawer") // JS closes it while the page is parked
    val lateMenu = overlay("late-menu", "menu") // JS closes it once the page is back
    val page = el("div", mapOf("data-segment" to s("/c/drawer")), drawer, kept, persistent, menu, lateDrawer, lateMenu)
    val layoutSheet = overlay("cart", "drawer") // a layout's overlay: it stays when a page below it goes
    val body = el("body", emptyMap(), layoutSheet, page)
    d.setRoot(el("html", emptyMap(), body))
    flush()
    check(listOf(drawer, kept, persistent, layoutSheet, lateDrawer).all { d.sheets.isSheet(it) }, "the drawers are sheets")
    check(shown().size == 5, "five sheets on screen at first (${shown().size})")
    check(d.overlays.openCount == 6, "the two menus and the four modal sheets are open (${d.overlays.openCount})")

    // a navigation parks the page (NNScreen.swapSegment with park): what NNScreen calls, then the swap
    keeps.add("kept")
    later.addAll(listOf("late-drawer", "late-menu"))
    d.subtreeWillDisappear(page)
    val next = el("div", mapOf("data-segment" to s("/c/field")))
    d.insert(next, body, page)
    d.detachElement(page)
    flush()
    check(d.element(drawer.id) === drawer, "the parked page's elements stay in the document")
    check(shown().size == 1, "only the layout's sheet stays on screen over the next page (${shown().size})")
    check(events.containsAll(listOf("drawer dismiss none", "drawer closed", "menu dismiss none", "menu closed", "kept dismiss none")) &&
        events.none { it.startsWith("persistent") || it.startsWith("cart") } && events.none { it == "kept closed" },
        "the page's modal overlays hear dismiss {none} (then closed once JS closed them), not the persistent or the layout's ($events)")
    check(events.containsAll(listOf("late-drawer dismiss none", "late-menu dismiss none")) && events.none { it.startsWith("late") && it.endsWith("closed") },
        "the ones JS has not closed yet hear dismiss, no closed ($events)")
    // JS commits the parked page's close of the drawer later, while the page is still parked
    deferred.removeAll { it === lateMenu }
    closeLater()
    check(events.count { it == "late-drawer closed" } == 1, "a drawer JS closes after the dismiss hears closed then, once ($events)")
    check(d.overlays.openCount == 1, "back is the layout sheet's, then the next page's: nothing of the parked page is open (${d.overlays.openCount})")
    check(d.overlays.topOrder == 0, "no inline overlay of the parked page takes outside presses")

    // back: the page is in the tree again; the drawer JS kept open comes back with it, as the persistent sheet does
    events.clear()
    d.insert(page, body, next)
    d.remove(next)
    flush()
    check(drawer.props["open"]?.bool == false && menu.props["open"]?.bool == false && lateDrawer.props["open"]?.bool == false, "the closed ones stay closed")
    check(shown().size == 3, "the kept drawer and the persistent sheet come back with their page (${shown().size})")
    check(events.isEmpty(), "no events on the way back ($events)")
    // the menu's close commits only now, with its page back (React shows the hidden page's pending update)
    d.setProps(lateMenu, mapOf("open" to b(false)))
    flush()
    check(events == listOf("late-menu closed"), "a menu JS closes once its page is back hears closed, once ($events)")
    check(d.overlays.openCount == 2, "the kept drawer and the layout's sheet are open again (${d.overlays.openCount})")
    // the kept drawer is presented again: its close is the sheet's (main takes it down: gone), closed once
    events.clear()
    d.setProps(kept, mapOf("open" to b(false)))
    flush()
    d.sheets.gone("o${kept.id}", null)
    flush()
    check(events == listOf("kept closed"), "the drawer JS kept open closes as any sheet: closed once ($events)")

    // the same navigation freeing the page (no back entry): its sheets go with their elements
    d.subtreeWillDisappear(page)
    d.remove(page)
    flush()
    check(shown().size == 1, "a freed page's sheets go too (${shown().size})")
    check(d.overlays.openCount == 1, "only the layout's sheet is open (${d.overlays.openCount})")

    if (failures > 0) exitProcess(1)
    println("sheet-leaves-with-page: ok")
}

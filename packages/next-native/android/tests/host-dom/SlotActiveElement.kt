// document.activeElement of an element shown in a server-children slot (forms/NNFormsBridge "activeElement",
// js/NNIslandScreen.slotShowing): a server element lent to the slot (an asChild trigger, a negative id JS never saw)
// is answered as the slot, which JS knows; an island's own element there (a positive id: a client component the
// server children render, as shadcn's PopoverContent inside Popover's) is its own answer. Before ui-sdk-real-core it
// was answered as the slot too, so UI SDK's popover read document.body after focusing its popup and closed it
// ("focus-out") on the tap that opened it. The twin of the DOM suite's slot-child-refs block's last checks.
// Usage: java … SlotActiveElementKt (yoga-fixtures/run.sh)

import dev.nextnative.dom.NNDocument
import dev.nextnative.js.NNIslandScreen
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"div": [[0, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    // a slot (island-made, positive id) showing a server holder (native-made, negative id) with one child
    fun slotWith(childId: Int?): Pair<dev.nextnative.dom.NNElement, dev.nextnative.dom.NNElement> {
        val slot = d.createElement("nn-slot", emptyMap(), 7000 + (childId ?: 0) % 100)
        val holder = d.createElement("div")
        val child = d.createElement("button", emptyMap(), childId)
        d.append(child, holder); d.append(holder, slot)
        return slot to child
    }
    val (serverSlot, serverChild) = slotWith(null)
    check(serverChild.id < 0 && NNIslandScreen.lentChild(serverSlot) === serverChild && NNIslandScreen.slotShowing(serverChild) === serverSlot) {
        "a server child lent to the slot is answered as the slot (id ${serverChild.id})"
    }
    val (islandSlot, islandChild) = slotWith(7342)
    check(NNIslandScreen.lentChild(islandSlot) === islandChild && NNIslandScreen.slotShowing(islandChild) == null) {
        "an island's own element shown in the slot is its own document.activeElement (slotShowing: ${NNIslandScreen.slotShowing(islandChild)?.id})"
    }
    if (failures.isEmpty()) println("SlotActiveElement: ok ($checked checks)")
    else { failures.forEach { println("SlotActiveElement: FAIL $it") }; exitProcess(1) }
}

// memory-soak: a dropped box takes its anonymous boxes (inline runs beside blocks, which no element owns) out of
// NNYogaNative's registry. They stayed registered for the session and, through their stickyParent, kept the freed parent
// box and so every page left: the Shop's views grew ~115 per category visit, 89 -> 414 MB of PSS in 210 navigations
//. The registry is read by reflection. Usage: java … BoxRegistryReleaseKt (yoga-fixtures/run.sh).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNBox
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [], "local": [], "tags": {"div": [[1, "", {"display": "block"}]]}, "classes": {}}""".toByteArray())
    val slots = NNYogaNative::class.java.getDeclaredField("slots").apply { isAccessible = true }
    fun registered() = (slots.get(NNYogaNative) as Array<*>).count { it != null }
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val el = d.createElement("div")
    val before = registered()
    // a block box holding inline runs (anonymous TEXT boxes, registered as measured leaves), as syncItems builds them
    // around text beside blocks (the host JVM lays no text out: the boxes are made directly), its element's box dropped
    repeat(20) {
        val box = NNBox(NNBox.Kind.CONTAINER, el, false, d)
        val runs = List(3) { NNBox(NNBox.Kind.TEXT, el, true, d) }
        box.setItems(runs + NNBox(NNBox.Kind.TEXT, el, false, d).also { d.releaseLater(it) })
        d.releaseLater(box) // (NNDocument.dropBox)
    }
    d.dispose() // (the released boxes' release(), as a flush does)
    val left = registered() - before
    if (left != 0) { println("FAIL Yoga registry after 20 dropped boxes with 3 anonymous runs each: +$left entries, 0 expected (MAIN 4e6ab164: +60, the runs stay)"); exitProcess(1) }

    // memory-soak fix (after MAIN 92d1855d): a laid-out holder JS's nn-slot let go (NNIslandScreen.rescueSlots: moved
    // into the detached `parking` nn-slot) drops its boxes at the next flush, so nothing live keeps its views: an Android
    // view keeps its parent, and the parked boxes' views kept the released page they were on (Shop views 438 -> ~4,800 at
    // 104 navigations, in one document: same-layout pushes). Shown again, it gets new boxes. A document that goes frees
    // what it still holds outside its tree too (a separate screen's parking), and a released box's items stop pointing
    // at it (stickyParent).
    val t2 = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [], "local": [], "tags": {"html": [[1, "", {"display": "block"}]],
 "body": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]], "svg": [[1, "", {"display": "block", "width": 24, "height": 24}]],
 "nn-slot": [[1, "", {"display": "contents"}]]}, "classes": {}}""".toByteArray())
    val base = registered()
    var fails = 0
    fun fail(m: String) { println("FAIL $m"); fails++ }
    repeat(10) { round ->
        val e = NNDocument(t2, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val pending = ArrayDeque<Runnable>()
        e.schedule = { pending.add(it) }
        fun flush() { e.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
        val body = e.createElement("body"); val html = e.createElement("html"); e.append(body, html); e.setRoot(html)
        val slot = e.createElement("nn-slot", id = 1000 + round) // JS's slot
        val holder = e.createElement("nn-slot", id = -1000 - round) // its holder (negative id: the server's children)
        val content = e.createElement("div")
        val icons = List(3) { e.createElement("svg") }
        icons.forEach { e.append(it, content) }
        val segment = e.createElement("div") // a route segment
        e.append(content, holder); e.append(holder, slot); e.append(slot, segment); e.append(segment, body)
        flush()
        val shown = registered() - base
        if (content.box == null || shown < 3) { fail("round $round: the holder's content was not laid out (registry +$shown): the check proves nothing"); return@repeat }
        val parking = e.createElement("nn-slot") // NNIslandScreen.parking: detached, never in the tree
        if (round == 2) { e.detachElement(segment); flush() } // kept for going back (NNScreen.parkedSegments), freed later:
        e.append(holder, parking) // rescueSlots: JS removed its nn-slot
        flush()
        if (content.box != null || icons.any { it.box != null }) fail("round $round: a parked holder's content keeps its boxes (and so its views, and the page they were in)${if (round == 2) ", rescued from a detached route segment" else ""}")
        if (registered() - base != 0) fail("round $round: parked, the registry is +${registered() - base}, 0 expected")
        if (round == 0) { // shown again (fill): new boxes
            e.append(holder, slot); flush()
            if (content.box == null || icons.any { it.box == null }) fail("a holder shown again has no boxes")
            e.append(holder, parking); flush()
        }
        if (round == 1) { // shown again in the same commit (React moved its slot): it keeps its boxes
            e.append(holder, slot); flush()
            val kept = content.box
            e.append(holder, parking); e.append(holder, slot); flush()
            if (kept == null || content.box !== kept) fail("a holder moved out and back before a flush lost its boxes")
            e.append(holder, parking); flush()
        }
        e.dispose()
    }
    // a document that goes frees what it holds outside its tree (a laid-out subtree taken out without a flush after)
    run {
        val e = NNDocument(t2, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val pending = ArrayDeque<Runnable>()
        e.schedule = { pending.add(it) }
        val body = e.createElement("body"); val html = e.createElement("html"); e.append(body, html); e.setRoot(html)
        val holder = e.createElement("nn-slot", id = -2000)
        val content = e.createElement("div"); repeat(3) { e.append(e.createElement("svg"), content) }
        e.append(content, holder); e.append(holder, body)
        e.flush(); while (pending.isNotEmpty()) pending.removeFirst().run()
        e.append(holder, e.createElement("nn-slot"))
        e.dispose()
        if (registered() - base != 0) fail("a disposed document with a parked holder leaves +${registered() - base} registry entries")
    }
    // a box released while its item outlives it: the item no longer points at it
    run {
        val parent = NNBox(NNBox.Kind.CONTAINER, el, false, d)
        val item = NNBox(NNBox.Kind.CONTAINER, el, false, d)
        parent.setItems(listOf(item))
        parent.release()
        if (item.stickyParent != null) fail("a box still points at its released parent box (stickyParent)")
        item.release()
    }
    if (fails > 0) exitProcess(1)
    println("BoxRegistryRelease: all checks passed (20 dropped boxes, their anonymous runs released, registry +0; parked holders drop their boxes, get new ones shown again; a disposed document frees its parked holder; stickyParent let go)")
}

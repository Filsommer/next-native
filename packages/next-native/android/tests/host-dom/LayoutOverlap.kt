// motion-layout-framerate fix round (the skeptic's overlap) through the Kotlin runtime's NNDocument on the host JVM: the
// twin of the DOM suite's "layout overlap" block. A commit starting a layout animation gives its tracks a shared
// NNLayoutClock (main pins it on the first frame drawing them) and, once pinned, moves those boxes' clocks by the lag;
// a box already moving on its own keeps its absolute start (MAIN f019d4d0: every track of such a commit took the clock
// and every box's clock moved by its lag: a closing card set back by another card opening). Main's first frame is
// stood in for by pinning the clock by hand. Usage: java … LayoutOverlapKt (yoga-fixtures/run.sh compiles and runs it)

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
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]],
        "body": [[1, "", {"display": "block", "marginTop": 0, "marginLeft": 0}]], "div": [[2, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    d.scheduleAfter = { _, _ -> } // (the complete events: none here; the host default runs them at once)
    fun n(v: Double) = NNValue.Number(v)
    val linear = NNValue.Obj(mapOf("k" to NNValue.Str("e"), "du" to n(1.0), "e" to NNValue.Arr(listOf(0.0, 0.0, 1.0, 1.0).map(::n))))
    fun lay(k: Double) = NNValue.Obj(mapOf("m" to NNValue.Str("both"), "t" to linear, "k" to n(k)))
    fun rowStyle(end: Boolean) = NNValue.Obj(mapOf("display" to NNValue.Str("flex"), "width" to n(402.0), "height" to n(60.0)) +
        (if (end) mapOf("justifyContent" to NNValue.Str("flex-end")) else emptyMap()))
    fun dot() = d.createElement("div", mapOf("style" to NNValue.Obj(mapOf("width" to n(50.0), "height" to n(50.0))), "\$layout" to lay(0.0)))
    val a = dot(); val b = dot()
    val rowA = d.createElement("div", mapOf("style" to rowStyle(false))); d.append(a, rowA)
    val rowB = d.createElement("div", mapOf("style" to rowStyle(false))); d.append(b, rowB)
    val body = d.createElement("body"); d.append(rowA, body); d.append(rowB, body)
    val html = d.createElement("html"); d.append(body, html)
    d.setRoot(html); d.flush()
    fun track(e: NNElement) = d.layoutProjection!!.played[e.id]!!
    fun tx0(e: NNElement) = track(e).samples[2].toDouble()
    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL $what") } }
    // commit 1 starts a (352 CSS px over 1 s, linear); main first draws it 100 ms after the flush
    d.setProps(rowA, mapOf("style" to rowStyle(true))); d.setProps(a, mapOf("\$layout" to lay(1.0)))
    d.flush()
    val a1 = track(a)
    val full = tx0(a)
    val shownA = a1.startNanos + 100_000_000L
    a1.clock?.shownNanos = shownA
    Thread.sleep(150)
    // commit 2 starts b; a's target is unchanged: a keeps its clock (shown at shownA), sampled from now on
    d.setProps(rowB, mapOf("style" to rowStyle(true))); d.setProps(b, mapOf("\$layout" to lay(1.0)))
    d.flush()
    val a2 = track(a); val b2 = track(b)
    val wantA2 = full * (1 - (a2.startNanos - shownA) / 1e9)
    check(a1.clock != null && b2.clock != null && a2.clock == null && Math.abs(tx0(a) - wantA2) < 1.0,
        "layout overlap: another box starting leaves a running one on its clock (a late ${a1.clock != null}, b late ${b2.clock != null}, " +
        "a absolute ${a2.clock == null}; a at ${tx0(a)}, $wantA2 expected, full $full)")
    val shownB = b2.startNanos + 50_000_000L
    b2.clock?.shownNanos = shownB
    Thread.sleep(100)
    // commit 3 starts nothing: both re-sampled on their own clocks (b moved by its lag, a not again)
    d.setProps(a, mapOf("\$layout" to lay(2.0))); d.setProps(b, mapOf("\$layout" to lay(2.0)))
    d.flush()
    val a3 = track(a); val b3 = track(b)
    val wantA3 = full * (1 - (a3.startNanos - shownA) / 1e9)
    val wantB3 = full * (1 - (b3.startNanos - shownB) / 1e9)
    check(a3.clock == null && b3.clock == null && Math.abs(tx0(a) - wantA3) < 1.0 && Math.abs(tx0(b) - wantB3) < 1.0,
        "layout settleClock: each late box's clock moved by its own commit's lag (a ${tx0(a)} vs $wantA3, b ${tx0(b)} vs $wantB3)")

    // dnd-animate-and-drop fix round: a Reorder group's `$layoutTick` (the shim's, one prop a render) measures the group's
    // items as if each re-rendered: memo'd rows a re-order moves slide although they render no more; one with a
    // layoutDependency is not measured; without the tick nothing slides (NNLayoutProjection.groupTicked; the twin of the
    // iOS DOM suite's "group tick" block)
    run {
        val g = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        g.schedule = { }
        g.scheduleAfter = { _, _ -> }
        fun row(extra: Map<String, NNValue> = emptyMap()) = g.createElement("div", mapOf("style" to NNValue.Obj(mapOf("height" to n(60.0))),
            "\$layout" to NNValue.Obj(mapOf("m" to NNValue.Str("both"), "t" to linear, "k" to n(0.0)) + extra)))
        val ra = row(); val rb = row(); val rc = row(mapOf("d" to NNValue.Str("x")))
        val list = g.createElement("div", mapOf("style" to NNValue.Obj(mapOf("display" to NNValue.Str("flex"), "flexDirection" to NNValue.Str("column"))),
            "\$layoutTick" to n(1.0)))
        for (r in listOf(ra, rb, rc)) g.append(r, list)
        val gb = g.createElement("body"); g.append(list, gb)
        val gh = g.createElement("html"); g.append(gb, gh)
        g.setRoot(gh); g.flush()
        fun ty(e: NNElement) = g.layoutProjection?.played?.get(e.id)?.samples?.get(3)?.toDouble()
        g.insert(rb, list, ra); g.flush() // b a c: no tick, no item re-rendered
        check(ty(ra) == null && ty(rb) == null, "group tick: a re-order without one measures nothing (${ty(ra)}, ${ty(rb)})")
        g.insert(rc, list, rb); g.insert(ra, list, rb) // c a b, ticked
        g.setProps(list, mapOf("\$layoutTick" to n(2.0)))
        g.flush()
        check(Math.abs((ty(rb) ?: 0.0) + 360) < 0.01 && ty(rc) == null,
            "group tick: its items slide from where they were (b 0 → 120 CSS px from -360 px: ${ty(rb)}), one with a layoutDependency does not (c 120 → 0: ${ty(rc)})")
    }
    println(if (failures == 0) "LayoutOverlap: 4/4 passed (full move $full px)" else "LayoutOverlap: $failures failed")
    if (failures > 0) exitProcess(1)
}

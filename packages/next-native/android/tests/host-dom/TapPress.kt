// edge-watchlist-latency fix (Android) through the Kotlin runtime's NNDocument on the host JVM: the twin of the DOM suite's
// "a tap's press" check. NNInput shows a press only after the tap timeout (E-277: a drag no longer presses its row); a
// tap lifted sooner shows it at the lift, where releaseTap keeps it Blink's minimum (150 ms) instead of releasing it at
// once (the merge: press and release flushes 12 ms apart, no :active look; Chrome 158 keeps it ~133 ms after the lift).
// The next press ends it at once.
// Usage: java … TapPressKt <ios/Tests/Style/fixtures> (yoga-fixtures/run.sh).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import java.io.File
import kotlin.system.exitProcess

fun main(args: Array<String>) {
    NNYogaNative.load(3f)
    val d = NNDocument(NNStyleTable(File(args[0], "route-sheets.json").readBytes()), NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val later = ArrayList<Pair<Long, Runnable>>()
    d.scheduleAfter = { ms, r -> later.add(ms to r) }
    val a = d.createElement("div"); val b = d.createElement("div")
    val body = d.createElement("body"); val html = d.createElement("html")
    d.append(a, body); d.append(b, body); d.append(body, html)
    d.setRoot(html); d.flush()
    fun active(e: dev.nextnative.dom.NNElement) = e.state.contains(NNElementState.active)
    val failures = ArrayList<String>()
    d.setPressed(a, true)
    d.releaseTap(a)
    val atLift = active(a)
    val wait = later.singleOrNull()?.first ?: -1
    later.toList().also { later.clear() }.forEach { it.second.run() }
    if (!atLift || active(a) || wait !in 100..150) failures.add("a tap's press: at the lift ${atLift}, released after $wait ms, then ${active(a)} (want true, 100-150 ms, false; the merge: released at once)")
    d.setPressed(a, true); d.releaseTap(a)
    d.setPressed(b, true) // the next press ends it at once
    later.toList().also { later.clear() }.forEach { it.second.run() } // (its timer then finds another press: nothing)
    if (active(a) || !active(b)) failures.add("the next press: the tap's still pressed ${active(a)}, the new one ${active(b)} (want false, true)")
    d.setPressed(b, false)
    // A quick lift publishes the press before the pointer-up/click handlers.
    val before = d.flushes
    d.setPressed(a, true)
    d.releaseTap(a)
    check(active(a) && d.flushes == before + 1) { "press still deferred at pointer-up" }
    d.flushForRead(send = true)
    check(d.flushes == before + 1)
    // A second touch starts a new pointer, but moves the same compatibility mouse.
    val mouse = mutableListOf<String>()
    var prevent = ""
    d.delegate = object : NNDocumentDelegate {
        override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
            if (event.startsWith("mouse") && (event.endsWith("Enter") || event.endsWith("Leave") ||
                    payload["\$nnTarget"] == element.id.toDouble())) {
                mouse.add("${element.id}:$event")
            }
            return if (event == prevent) NNDocument.PREVENT_DEFAULT else 0
        }
    }
    fun tap(el: NNElement): List<String> {
        mouse.clear()
        for (phase in listOf(NNDocument.PointerPhase.DOWN, NNDocument.PointerPhase.UP, NNDocument.PointerPhase.TAP))
            d.pointer(phase, el, emptyMap())
        return mouse
    }
    tap(a)
    check(tap(a) == listOf("${a.id}:mouseMove", "${a.id}:mouseDown", "${a.id}:mouseUp")) { mouse }
    prevent = "touchEnd"
    check(tap(b).isEmpty()) { mouse }
    prevent = "pointerDown"
    check(tap(b) == listOf("${a.id}:mouseOut", "${a.id}:mouseLeave", "${b.id}:mouseOver", "${b.id}:mouseEnter")) { mouse }
    check(tap(html) == listOf("${b.id}:mouseOut", "${b.id}:mouseLeave", "${body.id}:mouseLeave", "${html.id}:mouseOver")) { mouse }
    prevent = ""
    tap(b)
    d.remove(b)
    check(tap(a).none { it.endsWith("Out") || it.endsWith("Leave") }) { mouse }
    if (failures.isEmpty()) println("tap-press: ok") else { failures.forEach { println("FAIL tap-press: $it") }; exitProcess(1) }
}

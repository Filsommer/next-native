// Motion's drag on main (dom/NNDrag's NNDragTouches) on the host JVM, a fake view and nn-core as a queue: a release done
// at once (the finger rests before the lift, no momentum) settles with the lift, its end event before its settle
// (recheck-leftovers-anim; before: a 0 ms timer settled on main, and the settle's `instant` was missing); a `yield`
// reaching main after that settle (JS's jump(); set(), a yield at the settle: JS hears both after main settled) ends the override with
// the render of JS's value (before: the element stayed where it was dragged); one reaching it after the next finger went
// down leaves that drag its own override; a moving release settles after its timer, not `instant`, and a yield stops it;
// useDragControls' start is the lift: the drag begins there with no move (reorder-lift-visuals).
// The twin of ios/Tests/DOM's motion drag block. Usage: java … DragTouchesKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNDrag
import dev.nextnative.dom.NNDragDrawn
import dev.nextnative.dom.NNDragSpec
import dev.nextnative.dom.NNDragTouches
import dev.nextnative.dom.NNDragView
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.math.abs
import kotlin.system.exitProcess

private class FakeView : NNDragView {
    override var dragSpec: NNDragSpec? = null
    override var dragDrawn: NNDragDrawn? = null
        private set
    override fun setDragDrawn(d: NNDragDrawn?) { dragDrawn = d }
    var lifted = false
    override fun setDragLift(on: Boolean) { lifted = on }
    /** Drawn over the CSS: y, at the end of what the drag draws. */
    val y: Float? get() = dragDrawn?.let { d -> d.samples[(d.count - 1) * NNDragDrawn.STRIDE + 3] }
}

fun main() {
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { } // never flushed
    val log = ArrayList<String>()
    d.delegate = object : NNDocumentDelegate {
        override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
            if (event.startsWith("motionDrag")) log.add("${event.drop(10)}${if (payload["instant"] == true) "!" else ""} ${Math.round(payload["vy"] as Double)}")
            return 0
        }
    }
    val core = ArrayDeque<() -> Unit>()
    val timers = ArrayList<Pair<Long, () -> Unit>>()
    NNDragTouches.toCore = { core.add(it) }
    NNDragTouches.later = { ms, f -> timers.add(ms to f) }
    /** Main's own posts come before nn-core hears the lift (the 0 ms timer before 8f49a34b). */
    fun fireTimers() { while (timers.isNotEmpty()) timers.removeAt(0).second() }
    fun runCore() { while (core.isNotEmpty()) core.removeFirst()() }

    fun n(v: Double) = NNValue.Number(v)
    fun props(y: Double, momentum: Double, wait: Boolean = false) = mapOf(
        "\$drag" to NNValue.Obj(mapOf("a" to NNValue.Str("y"), "x" to n(1.0), "y" to n(2.0), "vx" to n(0.0), "vy" to n(y), "t" to NNValue.Obj(mapOf("m" to n(momentum), "tc" to n(100.0)))) +
            (if (wait) mapOf("w" to n(1.0)) else emptyMap())),
        "\$mv" to NNValue.Obj(mapOf("y" to NNValue.Arr(listOf(n(y), n(2.0), NNValue.Arr(emptyList()))))),
        "\$events" to NNValue.Arr(listOf("onMotionDragStart", "onMotionDragEnd", "onMotionDragSettle").map { NNValue.Str(it) }))
    val v = FakeView()
    /** A render of the shim's `y`, mounted (NNMount). */
    fun render(y: Double, momentum: Double = 1.0, wait: Boolean = false) {
        v.dragSpec = NNDragSpec.of(d.createElement("div", props(y, momentum, wait)), d)
        NNDragTouches.mounted(v, v.dragSpec)
    }
    var t = 1000.0
    /** A finger pulls 80 px down in 5 moves and lifts (after 1 s' rest). */
    fun pull(hold: Boolean) {
        t += 20000
        NNDragTouches.down(null, 40.0, 40.0, t)
        NNDragTouches.control(v, "start")
        for (i in 1..5) NNDragTouches.move(40.0, 40.0 + 16 * i, t + 32 * i)
        NNDragTouches.up(40.0, 120.0, t + 160 + (if (hold) 1000 else 0), true)
    }
    /** The shim's yield: nn-core counts it, then main hears it (NNFormsBridge). */
    fun yields() { NNDragTouches.control(v, "yield", ++NNDragTouches.yields) }
    /** At rest: JS's y 0 shown, no override. */
    fun reset() { yields(); render(0.0); runCore(); log.clear(); timers.clear() }

    render(0.0)
    // a release done at once: end then settle, both posted with the lift (no timer); the render of 80 ends the override
    pull(true)
    check(timers.isEmpty() && core.size == 3) { "a release done at once waits on no timer: ${timers.size} timers, ${core.size} posts (start, end, settle)" }
    runCore()
    check(log == listOf("Start 0", "End 80", "Settle! 80")) { "v 0: $log" }
    check(v.y == 80f) { "v 0: held at 80 until a render shows it: ${v.y}" }
    render(80.0)
    check(v.dragDrawn == null) { "v 0: the render of 80 ends the override: ${v.y}" }
    reset()
    // dragMomentum={false}, moving: the same
    render(0.0, momentum = 0.0); pull(false); runCore()
    check(log == listOf("Start 0", "End 80", "Settle! 80") && timers.isEmpty()) { "dragMomentum={false}: $log, ${timers.size} timers" }
    reset()
    // a re-render of the held value (whileDrag off, JS state) keeps the override; JS's yield (jump() in onDragEnd, set()
    // at the settle: main settled long before) ends it with the render of its value
    pull(true); fireTimers(); render(0.0)
    check(v.y == 80f) { "a re-render of the held value keeps what native drew: ${v.y}" }
    runCore(); yields()
    check(v.y == 80f) { "a yield keeps it drawn until JS's render: ${v.y}" }
    render(0.0)
    check(v.dragDrawn == null) { "the render of JS's value after a yield ends the override (it stayed at 80): ${v.y}" }
    reset()
    // the render mounted before main hears its yield (a transaction's message overtakes it at a frame's sync barrier)
    pull(true); runCore()
    var sent = ++NNDragTouches.yields
    render(0.0); NNDragTouches.control(v, "yield", sent)
    check(v.dragDrawn == null) { "a yield that comes after JS's render ends the override (it stayed at 80): ${v.y}" }
    reset()
    pull(false); runCore(); sent = ++NNDragTouches.yields
    render(0.0); NNDragTouches.control(v, "yield", sent)
    check(v.dragDrawn == null) { "a yield of a moving release that comes after JS's render ends the override: ${v.y}" }
    reset()
    // a render made before the yield (in flight) does not end it: JS's does
    pull(true); runCore()
    val old = NNDragSpec.of(d.createElement("div", props(0.0, 1.0)), d)
    yields(); v.dragSpec = old; NNDragTouches.mounted(v, old)
    check(v.y == 80f) { "a render made before the yield keeps what native drew: ${v.y}" }
    reset()
    // that yield after the next finger went down: the new drag's override outlives a re-render of the held value
    pull(true); fireTimers(); t += 20000
    NNDragTouches.down(null, 40.0, 40.0, t); NNDragTouches.control(v, "start")
    yields(); render(0.0)
    check(v.dragDrawn == null) { "a late yield: JS's value shown under the resting finger: ${v.y}" }
    for (i in 1..5) NNDragTouches.move(40.0, 40.0 + 16 * i, t + 32 * i)
    NNDragTouches.up(40.0, 120.0, t + 1160, true); fireTimers()
    render(0.0)
    check(v.y == 80f) { "a late yield is not the next drag's: its re-render keeps what native drew: ${v.y}" }
    reset()
    // a moving release: a timer, its settle not instant; a yield before it stops the release, no settle
    pull(false); runCore()
    check(log == listOf("Start 0", "End 80") && timers.size == 1) { "moving: $log, ${timers.size} timers" }
    timers.removeAt(0).second(); runCore()
    check(log.size == 3 && log[2].startsWith("Settle ") && log[2] != "Settle 80") { "moving: settled where its inertia ends: $log" }
    reset()
    pull(false); runCore(); yields(); render(0.0)
    val timer = timers.removeAt(0).second
    timer(); runCore()
    check(log == listOf("Start 0", "End 80") && v.dragDrawn == null) { "moving, taken back: no settle, JS's value: $log ${v.y}" }

    // sheet-release-jump: with onDragEnd (`w`) a moving release waits at the lift until JS ran the end (Motion calls
    // onDragEnd before its inertia's first frame); a yield then (onDragEnd's exit) answers the lift's value and velocity
    // and nothing plays (MAIN: the release played from the lift and the exit started where it had got to: up, at 0 px/s)
    reset(); render(0.0, wait = true)
    pull(false)
    check(v.y == 80f && v.dragDrawn?.count == 1 && timers.size == 1) { "w: held at the lift until JS ran onDragEnd: ${v.y}, ${v.dragDrawn?.count} samples, ${timers.size} timers (250 ms)" }
    val atLift = NNDragTouches.drawn(v) // (JS thread: the exit's render, then main hears the yield)
    NNDragTouches.control(v, "yield", ++NNDragTouches.yields)
    check(atLift["2"] == 80.0 && abs((atLift["v2"] ?: 0.0) - 548.57) < 0.1) { "w: the yield answers the lift, 80 px at the finger's 548.57 px/s (Motion's PanInfo velocity of the pull): $atLift" }
    runCore(); fireTimers(); runCore()
    check(log == listOf("Start 0", "End 80") && v.y == 80f && v.dragDrawn?.count == 1) { "w, taken back: never played, held at 80 until JS's render: $log ${v.y}" }
    render(0.0, wait = true)
    check(v.dragDrawn == null) { "w, taken back: JS's render ends the override: ${v.y}" }
    // onDragEnd leaves the values: the release plays once JS ran it (main hears it after), from the lift
    reset(); render(0.0, wait = true)
    pull(false); runCore()
    check(v.dragDrawn?.count == 1 && timers.size == 2) { "w: JS ran the end: the release is posted to main: ${timers.map { it.first }}" }
    timers.removeAt(1).second()
    check((v.dragDrawn?.count ?: 0) > 1 && v.dragDrawn!!.samples[3] == 80f && timers.size == 2) { "w: then it plays from the lift (80): ${v.dragDrawn?.count} samples from ${v.dragDrawn?.samples?.get(3)}, ${timers.size} timers" }
    timers.removeAt(0).second() // (the 250 ms bound: no second start)
    timers.removeAt(0).second(); runCore()
    check(log.size == 3 && log[2].startsWith("Settle ") && log[2] != "Settle 80") { "w: settled where its inertia ends: $log" }
    // JS never answers (busy): the release starts at the bound
    reset(); render(0.0, wait = true)
    pull(false)
    timers.removeAt(0).second()
    check((v.dragDrawn?.count ?: 0) > 1) { "w: JS busy: the release plays after 250 ms: ${v.dragDrawn?.count}" }
    runCore(); fireTimers(); runCore()
    check(log.size == 3 && log[2].startsWith("Settle ")) { "w: JS busy: one settle: $log" }

    // reorder-drag-fix: dragged = lifted over its later siblings (a drag is a transform), from its start until its
    // release settles (MAIN drew a Reorder row under the rows after it); a scroll under the resting finger (auto-scroll)
    // moves the drag with the content; Motion's auto-scroll speed (ios NNDrag.autoScrollAmount, the same numbers)
    reset()
    t += 20000
    NNDragTouches.down(null, 40.0, 40.0, t)
    check(!v.lifted) { "a touch down is no lift" }
    NNDragTouches.control(v, "start"); runCore()
    // reorder-lift-visuals: useDragControls' start is the lift (a long press, a grip's touch): the drag begins there,
    // lifted and its start heard with no move (MAIN: at the first 3 px move, the Redmi's lifted row stayed flat until then)
    check(v.lifted && log == listOf("Start 0") && v.dragDrawn == null) { "the lift starts the drag with no move: lifted ${v.lifted}, $log, drawn ${v.y} (none: the values move from the next move)" }
    for (i in 1..5) NNDragTouches.move(40.0, 40.0 + 16 * i, t + 32 * i)
    check(v.lifted && v.y == 80f) { "dragged: lifted over its siblings (${v.lifted}), at ${v.y}" }
    NNDragTouches.scrolledUnder(0.0, 30.0, t + 200)
    check(v.y == 110f) { "the content scrolled 30 under the resting finger: the drag follows it to ${v.y} (110)" }
    NNDragTouches.up(40.0, 120.0, t + 1200, true); runCore()
    check(log.lastOrNull() == "Settle! 110" && !v.lifted) { "settled (${log.lastOrNull()}): no longer lifted (${v.lifted})" }
    // a start after the finger lifted (Android posts it to main from nn-core: a quick tap on a grip) is no lift
    reset(); t += 20000
    NNDragTouches.down(null, 40.0, 40.0, t); NNDragTouches.up(40.0, 40.0, t + 50, true); NNDragTouches.control(v, "start"); runCore()
    check(!v.lifted && log.isEmpty()) { "a start after the lift of the finger: no drag (${v.lifted}, $log)" }
    val speeds = listOf(NNDrag.autoScrollAmount(400.0, 0.0, 422.0, 16.0), NNDrag.autoScrollAmount(10.0, 0.0, 422.0, 16.0),
        NNDrag.autoScrollAmount(200.0, 0.0, 422.0, 16.0), NNDrag.autoScrollAmount(430.0, 0.0, 422.0, 16.0))
    check(abs(speeds[0]!! - 1.5 * 0.56 * 0.56 * 16) < 1e-9 && abs(speeds[1]!! + 1.5 * 0.64 * 16) < 1e-9 && speeds[2] == null && speeds[3] == 24.0) {
        "auto-scroll speed: 22 from the end, 10 from the start, mid, past the end: $speeds" }

    if (failures.isNotEmpty()) { println("DragTouches: ${failures.size} of $checked checks failed"); failures.forEach { println("  FAIL $it") }; exitProcess(1) }
    println("DragTouches: $checked checks passed")
}

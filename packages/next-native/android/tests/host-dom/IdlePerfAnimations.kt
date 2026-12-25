// Idle/scroll animation efficiency (neon-native-perf):
// 1) A paused infinite animation (`animation-play-state: paused`) posts no frame callbacks until resumed.
// 2) An offscreen SVG content animation (whose outer <svg> is > 1 screen outside the viewport) triggers no flush/redraw.
// 3) An onscreen SVG content paint animation updates its element's style and outer <svg>'s signature without running a
//    full document flush (`d.flushes` unchanged, `layoutObserver` not woken).
// 4) A discrete `steps()` animation uses delayed timer scheduling (`postDelayed`) rather than spinning Choreographer
//    every vsync frame.
// 5) CSS end tracking only exists while subscribed and ignores animations on unrelated elements.
// Twin of ios/Tests/DOM/main.swift's neon-native-perf animation block.

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNLayoutAnimations
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    fun anim(name: String, d: Double, timing: String, state: String = "running") =
        """"animationName": ["$name"], "animationDuration": [$d], "animationTimingFunction": [$timing], "animationDelay": [0], "animationIterationCount": ["infinite"], "animationDirection": ["normal"], "animationFillMode": ["none"], "animationPlayState": ["$state"]"""
    val table = NNStyleTable("""
    {"v": 1, "rem": 16, "inherited": ["color", "fill", "stroke"],
     "tags": {"html": [[0, "", {"display": "block"}]], "body": [[0, "", {"display": "block"}]], "div": [[0, "", {"display": "block"}]], "svg": [[0, "", {"display": "block", "overflowX": "hidden", "overflowY": "hidden"}]]},
     "classes": {
       "exit": [[1, "", {"height": 20, "animationName": ["fade"], "animationDuration": [0.3]}]],
       "spacer": [[1, "", {"height": 3000}]],
       "paused-fx": [[2, "", {"height": 20, ${anim("fxk", 1.0, "\"linear\"", "paused")}}]],
       "run-fx": [[3, "", {"height": 20, ${anim("fxk", 1.0, "\"linear\"", "running")}}]],
       "svg-step": [[4, "", {${anim("wag", 1.2, "[\"steps\", 3, \"end\"]", "running")}}]],
       "svg-paused": [[5, "", {${anim("wag", 1.2, "[\"steps\", 3, \"end\"]", "paused")}}]]
     },
     "keyframes": {
       "fade": [[0, {"opacity": 1}], [1, {"opacity": 0}]],
       "fxk": [[0, {"filter": {"${'$'}css": "blur(0px)"}}], [1, {"filter": {"${'$'}css": "blur(8px)"}}]],
       "wag": [[0, {"transform": [["translate", 0, 0]]}], [1, {"transform": [["translate", 12, 0]]}]]
     }}
    """.toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    val frames = ArrayDeque<() -> Unit>()
    d.schedule = { pending.add(it) }
    d.postFrame = { frames.add(it) }
    var layoutNotifs = 0
    NNDocument.layoutObserver = { layoutNotifs++ }
    var transactions = 0
    d.onTransaction = { transactions++ }
    var clock = 1000.0
    NNLayoutAnimations.testClock = clock
    fun drain() { var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    fun flush() { d.flush(); drain() }
    fun step(dt: Double) { clock += dt; NNLayoutAnimations.testClock = clock; frames.removeFirstOrNull()?.invoke(); drain() }
    fun el(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
    }
    fun cls(c: String) = mapOf("className" to NNValue.Str(c))
    fun svg(kid: NNElement) = el("svg", mapOf("width" to NNValue.Number(0.0), "height" to NNValue.Number(0.0)), listOf(kid))
    var failures = 0
    fun check(ok: Boolean, msg: () -> String) { if (!ok) { failures++; println("FAIL ${msg()}") } }

    // 1) Paused infinite animation (both HTML box and SVG group): must not keep posting frame callbacks.
    val pausedDiv = el("div", cls("paused-fx"))
    val pausedG = el("g", cls("svg-paused"), listOf(el("path", mapOf("d" to NNValue.Str("M0 0h10v10z")))))
    d.setRoot(el("html", kids = listOf(el("body", kids = listOf(pausedDiv, svg(pausedG)))))); flush()
    // Drain at most one initial frame if posted, then no frames may remain queued while paused.
    if (frames.isNotEmpty()) step(0.016)
    check(frames.isEmpty()) { "paused infinite animations still post frames: ${frames.size}" }
    // Resuming starts frames again.
    d.setProps(pausedDiv, cls("run-fx")); flush()
    check(frames.isNotEmpty()) { "resumed animation must post a frame" }
    frames.clear()

    // 2) Offscreen SVG content animation: spacer pushes <svg> to y=3000 (viewport height 874).
    // Stepping while offscreen must cause 0 full flushes and 0 transactions (no redraw of offscreen SVG).
    val offG = el("g", cls("svg-step"), listOf(el("path", mapOf("d" to NNValue.Str("M0 0h10v10z")))))
    val offSvg = svg(offG)
    d.setRoot(el("html", kids = listOf(el("body", kids = listOf(el("div", cls("spacer")), offSvg))))); flush()
    // Stamp at clock, then advance past 2 step boundaries (400 ms each).
    d.layoutAnimations.tick(clock); drain()
    val fOff0 = d.flushes; val tOff0 = transactions; val lOff0 = layoutNotifs
    clock += 0.45; NNLayoutAnimations.testClock = clock; d.layoutAnimations.tick(clock); drain()
    clock += 0.45; NNLayoutAnimations.testClock = clock; d.layoutAnimations.tick(clock); drain()
    check(d.flushes == fOff0 && transactions == tOff0 && layoutNotifs == lOff0) {
        "offscreen SVG step animation triggered work: flushes=${d.flushes - fOff0} tx=${transactions - tOff0} layoutNotifs=${layoutNotifs - lOff0}"
    }

    // Either overflowing paint or a transformed wrapper places the path at viewport y = 100.
    for (overflow in listOf("visible", "clip visible", "hidden")) {
        val moved = overflow == "hidden"
        val y = if (moved) 100 else -2900
        val group = el("g", cls("svg-step"), listOf(el("path", mapOf("d" to NNValue.Str("M0 ${y}h10v10z")))))
        // Host android.jar stubs Path. Keep the vertical geometry and skip vector drawing.
        val art = el("svg", mapOf("width" to NNValue.Number(0.0), "height" to NNValue.Number(160.0),
            "style" to NNValue.Obj(mapOf("overflow" to NNValue.Str(overflow)))), listOf(group))
        val wrapper = if (moved) el("div", mapOf("style" to NNValue.Obj(mapOf("transform" to NNValue.Str("translateY(-3000px)")))), listOf(art)) else art
        d.setRoot(el("html", kids = listOf(el("body", kids = listOf(el("div", cls("spacer")), wrapper))))); flush()
        d.layoutAnimations.tick(clock); drain()
        val before = art.box?.svgSignature
        clock += 0.45; NNLayoutAnimations.testClock = clock; d.layoutAnimations.tick(clock); drain()
        check(before != null && art.box?.svgSignature != before) { "visible SVG froze: overflow=$overflow moved=$moved" }
    }

    // 3) Onscreen SVG content paint animation: updates <g> transform & <svg> signature + emits a mount transaction
    //    WITHOUT running a full document flush or waking layoutObserver (observers.js).
    val onG = el("g", cls("svg-step"), listOf(el("path", mapOf("d" to NNValue.Str("M0 0h10v10z")))))
    val onSvg = svg(onG)
    d.setRoot(el("html", kids = listOf(el("body", kids = listOf(onSvg))))); flush()
    d.layoutAnimations.tick(clock); drain()
    val sig0 = onSvg.box?.svgSignature
    val tr0 = "${onG.style?.get(NNProp.transform)}"
    val fOn0 = d.flushes; val lOn0 = layoutNotifs; val tOn0 = transactions
    clock += 0.45; NNLayoutAnimations.testClock = clock; d.layoutAnimations.tick(clock); drain()
    val sig1 = onSvg.box?.svgSignature
    val tr1 = "${onG.style?.get(NNProp.transform)}"
    check(tr1 != tr0 && sig1 != sig0 && transactions > tOn0) {
        "onscreen SVG step must update transform ($tr0 -> $tr1), signature (changed=${sig1 != sig0}), and emit tx (${transactions - tOn0})"
    }
    check(d.flushes == fOn0 && layoutNotifs == lOn0) {
        "onscreen SVG-only animation ran full document flush: flushes=${d.flushes - fOn0} layoutNotifs=${layoutNotifs - lOn0}"
    }

    // 4) Discrete steps(3) 1.2s animation (400ms/step) uses postDelayed instead of Choreographer postFrame!
    val d4 = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending4 = ArrayDeque<Runnable>()
    val frames4 = ArrayDeque<() -> Unit>()
    val delayed = ArrayDeque<Pair<Long, Runnable>>()
    d4.schedule = { pending4.add(it) }
    d4.postFrame = { frames4.add(it) }
    d4.postDelayed = { ms, r -> delayed.add(ms to r) }
    val stepPath = d4.createElement("path", mapOf("d" to NNValue.Str("M0 0h10v10z")))
    val stepG = d4.createElement("g", cls("svg-step")); d4.append(stepPath, stepG)
    val stepSvg = d4.createElement("svg", mapOf("width" to NNValue.Number(0.0), "height" to NNValue.Number(0.0))); d4.append(stepG, stepSvg)
    val stepBody = d4.createElement("body", emptyMap()); d4.append(stepSvg, stepBody)
    val stepHtml = d4.createElement("html", emptyMap()); d4.append(stepBody, stepHtml)
    d4.setRoot(stepHtml); d4.flush(); var n4 = 0; while (pending4.isNotEmpty() && n4++ < 100) pending4.removeFirst().run()
    // First frame stamps start=clock, then schedules delayed timer ~400ms instead of Choreographer!
    frames4.removeFirstOrNull()?.invoke(); n4 = 0; while (pending4.isNotEmpty() && n4++ < 100) pending4.removeFirst().run()
    check(frames4.isEmpty() && delayed.size == 1 && delayed.first().first in 380L..420L) {
        "steps(3) 1.2s must schedule postDelayed(~400ms), not postFrame: frames=${frames4.size} delayed=${delayed.map { it.first }}"
    }

    // 5) A sibling listener cannot turn on timers for every box in the document.
    val body = el("body")
    val parent = el("div")
    d.append(parent, body)
    d.setRoot(el("html", kids = listOf(body)))
    flush()
    val tasks = ArrayDeque<Runnable>()
    d.postDelayed = { _, task -> tasks.add(task) }
    fun exitIn(container: NNElement) { d.append(el("div", cls("exit")), container); flush() }
    exitIn(parent)
    check(d.animationEnds == null && tasks.isEmpty()) { "unobserved exit allocated a tracker or scheduled work" }
    fun events(vararg names: String) = mapOf("\$events" to NNValue.Arr(names.map { NNValue.Str(it) }))
    d.setProps(parent, events("onTransitionEnd")); flush()
    exitIn(parent)
    check(tasks.isEmpty()) { "transition listener tracked a keyframe animation" }
    val observer = el("div", events("onAnimationEnd"))
    d.append(observer, body); flush()
    exitIn(parent)
    check(tasks.isEmpty()) { "sibling listener scheduled an end" }
    exitIn(observer)
    check(tasks.size == 1) { "expected one timer for a bubbling animation, got ${tasks.size}" }
    d.setProps(parent, events("onClick"))
    d.setProps(observer, events())
    flush()
    check(d.animationEnds == null) { "last listener removal kept the tracker" }

    NNLayoutAnimations.testClock = null
    println("idle-perf-animations: ${if (failures == 0) "all passed" else "$failures failed"}")
    exitProcess(if (failures == 0) 0 else 1)
}

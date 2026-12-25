// paint-tick-flush-loop through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's
// paint-tick-flush-loop block. A per-frame paint animation (a filter keyframe, a dasharray spinner, a <g>'s dash offset,
// a registered custom property's transition) costs one flush a frame: a flush between frames (a commit's, or the frame's
// own) keeps the last frame's paint values. Before, each flush's afterLayout saw the clock moved, restyled the element
// and posted another flush (back to back for as long as one animates). On the system clock, frames posted as nn-core's
// Choreographer would (`postFrame`), run by hand. Usage: java … PaintTickFlushesKt (yoga-fixtures/run.sh compiles it
// with the runtime).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNLayoutAnimations
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    fun anim(name: String, d: Double, n: String, fill: String) =
        """"animationName": ["$name"], "animationDuration": [$d], "animationTimingFunction": ["linear"], "animationDelay": [0], "animationIterationCount": [$n], "animationDirection": ["normal"], "animationFillMode": ["$fill"], "animationPlayState": ["running"]"""
    val table = NNStyleTable("""
    {"v": 1, "rem": 16, "inherited": ["color", "fill", "strokeDasharray", "strokeDashoffset"], "tags": {"html": [[0, "", {"display": "block"}]], "body": [[0, "", {"display": "block"}]], "div": [[0, "", {"display": "block"}]], "svg": [[0, "", {"display": "block"}]]},
     "syntax": {"--my-color": "color"}, "initial": {"--my-color": "#ff0000"}, "local": ["--my-color"],
     "classes": {
       "desc-check": [[1, "", {"opacity": 0.4}, {"r": [" ", {"a": [["data-inactive"]]}]}]],
       "peer-check": [[1, "", {"opacity": 0.6}, {"r": ["+", {"a": [["data-peer"]]}]}]],
       "peer-both": [[1, "", {"opacity": 0.5}, {"r": [" ", {"a": [["data-peer"]]}]}]],
       "fx-loop": [[1, "", {"height": 10, ${anim("fxk", 1.0, "\"infinite\"", "none")}}]],
       "fx-once": [[2, "", {"height": 10, ${anim("fxe", 0.2, "1", "forwards")}}]],
       "grow": [[11, "", {"height": 10, ${anim("g", 0.2, "1", "forwards")}}]],
       "grow-from": [[11, "", {"height": 10, ${anim("grow-from", 0.2, "1", "forwards")}}]],
       "fx-before": [[10, "before", {"content": "\"\"", "display": "block", "height": 10, ${anim("fxk", 1.0, "\"infinite\"", "none")}}]],
       "move-loop": [[3, "", {"animation": {"${'$'}css": "svgmv var(--period, 1s) linear infinite"}}], [98, "", {"animationPlayState": ["paused"]}, {"r": [" ", {"a": [["data-paused"]]}]}]],
       "dash-loop": [[3, "", {${anim("svgdash", 1.0, "\"infinite\"", "none")}}]],
       "march": [[4, "", {${anim("dashmarch", 1.0, "\"infinite\"", "none")}}]],
       "c": [[5, "", {"height": 20, "backgroundColor": {"${'$'}css": "var(--my-color)"}, "transitionProperty": ["--my-color"], "transitionDuration": 1, "transitionTimingFunction": "linear"}]],
       "c-on": [[6, "", {"--my-color": "#0000ff"}]],
       "wipe": [[1, "", {"height": 20, "clipPath": "inset(0 100% 0 0)", "transitionProperty": ["clipPath"], "transitionDuration": 1, "transitionTimingFunction": "linear"}]],
       "reveal": [[2, "", {"clipPath": "inset(0)"}]],
       "other-box": [[3, "", {"clipPath": "inset(8px) padding-box"}]],
       "tr": [[12, "", {"height": 10, "filter": {"${'$'}css": "blur(0px)"}, "transitionProperty": ["filter"], "transitionDuration": 10, "transitionTimingFunction": "linear", "transitionDelay": 0}]],
       "tr-on": [[13, "", {"filter": {"${'$'}css": "blur(8px)"}}]],
       "sized": [[1, "", {"height": {"${'$'}css": "var(--size)"}, "--size": "calc-size(auto, size)", "transitionProperty": ["height"], "transitionDuration": 0.2, "transitionTimingFunction": "linear"}]],
       "collapsed": [[2, "", {"height": 0}]],
       "svgo-tc": [[7, "", {"color": "#ff0000", "fill": "#ff0000", "transitionProperty": ["color", "fill", "stroke"], "transitionDuration": 0.4, "transitionTimingFunction": "linear", "transitionDelay": 0}]],
       "svgo-tc-on": [[8, "", {"color": "#0000ff", "fill": "#0000ff"}]],
       "svgo-ring": [[9, "", {"strokeDashoffset": 100, ${anim("dashto", 1.0, "1", "forwards")}}]]},
     "keyframes": {"fxk": [[0, {"filter": {"${'$'}css": "saturate(4) blur(8px)"}}], [1, {"filter": {"${'$'}css": "none"}}]],
                   "fxe": [[1, {"filter": {"${'$'}css": "blur(2px)"}}]],
                   "grow-from": [[0, {"height": 40}], [1, {"height": 100}]],
                   "g": [[1, {"height": 100}]],
                   "svgmv": [[0, {"transform": {"${'$'}css": "translate(0px, 0px)"}}], [1, {"transform": {"${'$'}css": "translate(100px, 20px)"}}]],
                   "svgdash": [[0, {"strokeDasharray": "10 20"}], [1, {"strokeDasharray": "30"}]],
                   "dashmarch": [[1, {"strokeDashoffset": -10}]], "dashto": [[1, {"strokeDashoffset": 0}]]}}
    """.toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    val frames = ArrayDeque<() -> Unit>()
    d.schedule = { pending.add(it) }
    d.postFrame = { frames.add(it) }
    NNLayoutAnimations.testClock = null // the system clock: it moves between flushes, as on nn-core
    fun drain() { var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    fun flush() { d.flush(); drain() }
    /** One frame (a posted frame callback, as Choreographer's), its posted flushes after it; the flushes it cost. */
    fun frame(): Int { val f0 = d.flushes; frames.removeFirstOrNull()?.invoke(); drain(); Thread.sleep(4); return d.flushes - f0 }
    var failures = 0
    fun check(ok: Boolean, message: () -> String) { if (!ok) { failures++; println("FAIL ${message()}") } }
    fun el(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
    }
    fun cls(c: String) = mapOf("className" to NNValue.Str(c))
    fun show(e: NNElement) { d.setRoot(el("html", kids = listOf(el("body", kids = listOf(e))))); flush() }
    fun svg(kid: NNElement) = el("svg", mapOf("width" to NNValue.Number(0.0), "height" to NNValue.Number(0.0)), listOf(kid))
    fun circle(c: String, dash: String? = null) = el("circle", cls(c) + mapOf("r" to NNValue.Number(5.0), "stroke" to NNValue.Str("#000000")) +
        (dash?.let { mapOf("strokeDasharray" to NNValue.Str(it)) } ?: emptyMap()))

    // A scroll observer toggling a descendant selector should leave the next section alone.
    val leaf = el("div", cls("desc-check"))
    val target = el("div", kids = listOf(leaf))
    val peer = el("div", cls("peer-check"), List(32) { el("div") })
    show(el("div", kids = listOf(target, peer)))
    val visits = d.styleVisits
    val beforeAttr = d.styleComputes
    d.setProps(target, mapOf("data-inactive" to NNValue.Str(""))); flush()
    check(d.styleVisits == visits) { "isolated paint triggered a style walk: ${d.styleVisits - visits} visits" }
    println("descendant attribute: ${d.styleComputes - beforeAttr} style computations")
    check(d.styleComputes - beforeAttr <= 2 && leaf.style?.get(NNProp.opacity)?.number == 0.4) { "descendant attribute restyled unrelated siblings or missed its child" }
    // A full flush arriving after the attribute write must still find the dirty leaf and skip the peer.
    val fallbackVisits = d.styleVisits
    d.setProps(target, mapOf("data-inactive" to null))
    d.setNeedsFlush()
    flush()
    check(d.styleVisits - fallbackVisits == 5 && leaf.style?.get(NNProp.opacity)?.number == 1.0) {
        "attribute fallback: ${d.styleVisits - fallbackVisits} visits, leaf opacity ${leaf.style?.get(NNProp.opacity)}"
    }
    d.setProps(target, mapOf("data-peer" to NNValue.Str(""))); flush()
    check(peer.style?.get(NNProp.opacity)?.number == 0.6) { "sibling selector must still update" }

    // A flush between display callbacks must not advance Yoga a second time.
    val growing = el("div", cls("grow"))
    NNLayoutAnimations.testClock = 100.0
    show(growing)
    frame()
    NNLayoutAnimations.testClock = 100.1
    flush()
    check(growing.box?.layoutFrame?.get(3) == 10f) { "layout advanced between animation frames" }
    frame()
    check(growing.box?.layoutFrame?.get(3) == 55f) { "next frame must sample the animated height" }
    NNLayoutAnimations.testClock = null

    val fx = el("div", cls("fx-loop"))
    val dash = circle("dash-loop")
    val marchCircle = circle("", "5 5")
    val march = el("g", cls("march"), listOf(marchCircle))
    val c = el("div", cls("c"))
    val fxBefore = el("div", cls("fx-before"))
    val cases = listOf<Triple<String, () -> NNElement, () -> String>>(
        Triple("a ::before's filter keyframe", { fxBefore }, { "${fxBefore.pseudoBefore?.style?.get(NNProp.filter)}" }),
        Triple("a filter keyframe", { fx }, { "${fx.style?.get(NNProp.filter)}" }),
        Triple("a stroke-dasharray keyframe", { svg(dash) }, { "${dash.style?.get(NNProp.strokeDasharray)}" }),
        Triple("a <g>'s stroke-dashoffset keyframe", { svg(march) }, { "${marchCircle.style?.get(NNProp.strokeDashoffset)}" }),
        Triple("a registered custom property's transition", { c }, { "${c.style?.get(NNProp.backgroundColor)}" }))
    for ((what, root, sample) in cases) {
        show(root())
        if (what.startsWith("a registered")) { d.setProps(c, cls("c c-on")); flush() }
        repeat(2) { frame() } // (its first frames)
        var flushes = 0
        val seen = HashSet<String>()
        repeat(10) { flushes += frame(); seen.add(sample()) }
        // a commit between frames (a flush of its own): one flush, the values left to the next frame
        val f0 = d.flushes; d.setNeedsFlush(); drain(); val commit = d.flushes - f0
        println("paint-tick-flush-loop: $what: $flushes flushes for 10 frames, a commit $commit, ${seen.size} values")
        check(flushes <= 12 && commit == 1) { "$what: one flush a frame: $flushes flushes for 10 frames, a commit between frames $commit" }
        check(seen.size >= 5) { "$what still runs frame by frame: ${seen.size} values in 10 frames" }
        check(frames.isNotEmpty()) { "$what: the next frame is posted" }
    }
    fun gapHeight(h: Double) = mapOf("style" to NNValue.Obj(mapOf("height" to NNValue.Number(h))))
    // Reflow into view between display callbacks. Inspect the box before another frame.
    run {
        NNLayoutAnimations.testClock = 110.0
        val loop = el("div", cls("fx-loop"))
        val parent = el("div", mapOf("style" to NNValue.Obj(mapOf(
            "overflow" to NNValue.Str("hidden"), "height" to NNValue.Number(80.0)))), listOf(loop))
        val space = el("div", gapHeight(3200.0))
        show(el("div", kids = listOf(space, parent)))
        fun blur() = loop.box?.style?.get(NNProp.filter)?.list?.lastOrNull()?.list?.get(1)?.number
        frame()
        NNLayoutAnimations.testClock = 110.25
        frame(); flush()
        NNLayoutAnimations.testClock = 110.5
        frame()
        d.setProps(space, gapHeight(0.0)); d.flush()
        val atReveal = blur()
        frame()
        check(atReveal == 4.0 && blur() == 4.0) { "reflow blur at reveal $atReveal, next ${blur()}" }
        // Suspend again and scroll into range. Only the reveal may advance between frames.
        d.setProps(space, gapHeight(3200.0)); flush()
        frame()
        NNLayoutAnimations.testClock = 110.75
        d.setVisibleRect(3000.0, 3874.0)
        d.flush()
        check(blur() == 2.0) { "scroll blur at reveal ${blur()}" }
        NNLayoutAnimations.testClock = 110.875
        d.flush()
        check(blur() == 2.0) { "visible blur advanced between frames: ${blur()}" }
        frame()
        check(blur() == 1.0) { "resumed blur on the next frame: ${blur()}" }
        d.setVisibleRect(0.0, 874.0)
        NNLayoutAnimations.testClock = null
    }
    // A shape has no box of its own. Its outer SVG is more than a screen away.
    val gap = el("div", gapHeight(3200.0))
    // The host android.jar stubs Path. Keep the vertical geometry but skip vector drawing there.
    val width = if (System.getProperty("java.vm.name") == "Dalvik") 160.0 else 0.0
    fun artwork(shape: NNElement, overflow: String = "hidden") = el("svg", mapOf(
        "width" to NNValue.Number(width), "height" to NNValue.Number(160.0),
        "style" to NNValue.Obj(mapOf("display" to NNValue.Str("block"), "overflow" to NNValue.Str(overflow)))), listOf(shape))
    // A local, non-inherited SVG transform repaints its drawing without page layout.
    val moving = el("g", cls("move-loop"), listOf(circle("")))
    val drawing = artwork(moving)
    show(drawing)
    repeat(3) { frame() }
    val beforeMove = d.flushes
    val drawn = (1..6).map { frame(); drawing.box?.svgSignature }.toSet()
    println("SVG transform: ${drawn.size} drawings, ${d.flushes - beforeMove} flushes")
    check(drawn.size >= 3 && d.flushes == beforeMove) { "SVG transform must repaint without layout" }
    val beforePause = d.styleComputes
    d.setProps(drawing, mapOf("data-paused" to NNValue.Str("")))
    flush()
    val frozen = moving.style?.get(NNProp.transform)
    repeat(4) { frame() }
    check(d.styleComputes == beforePause && moving.style?.get(NNProp.transform) == frozen &&
        moving.style?.get(NNProp.animationPlayState)?.list?.firstOrNull()?.keyword == "paused") { "SVG attribute pause holds the sample without a full cascade" }
    d.setProps(drawing, mapOf("data-paused" to null))
    flush()
    repeat(4) { frame() }
    check(moving.style?.get(NNProp.transform) != frozen) { "SVG attribute resume moves again" }
    val inherited = moving.children.first()
    d.setProps(inherited, inherited.props + mapOf("style" to NNValue.Obj(mapOf("transform" to NNValue.Str("inherit")))))
    flush()
    repeat(3) { frame() }
    check(inherited.style?.get(NNProp.transform) == moving.style?.get(NNProp.transform)) { "an explicit transform inheritance still follows each frame" }
    val distantFilter = el("div", cls("fx-loop"))
    val clip = el("div", mapOf("style" to NNValue.Obj(mapOf("overflow" to NNValue.Str("hidden"), "height" to NNValue.Number(80.0)))), listOf(distantFilter))
    val wrapperForClip = el("div", kids = listOf(clip))
    show(el("div", kids = listOf(el("div", gapHeight(3200.0)), wrapperForClip)))
    repeat(4) { frame() }
    check(frames.isEmpty()) { "distant clipped filter still requested frames" }
    d.setProps(wrapperForClip, mapOf("style" to NNValue.Obj(mapOf("display" to NNValue.Str("none"))))); flush()
    check(!d.layoutAnimations.animates(distantFilter)) { "hiding a suspended filter must end its timeline" }
    d.setProps(wrapperForClip, mapOf("style" to NNValue.Obj(emptyMap()))); flush()
    d.setVisibleRect(3000.0, 3874.0)
    val samples = (1..6).map { frame(); distantFilter.style?.get(NNProp.filter) }.toSet()
    check(samples.size >= 3) { "clipped filter did not resume" }
    d.setVisibleRect(0.0, 874.0)
    val far = artwork(circle("dash-loop"))
    show(el("div", kids = listOf(gap, far)))
    repeat(3) { frame() }
    // A paint tick can change the drawing without flushing the page. Check both.
    fun drawings() = (1..6).map { frame(); far.box?.svgSignature }.filterNotNull().toSet().size
    val beforeFar = d.flushes
    val distant = drawings()
    check(frames.isEmpty() && distant == 1 && d.flushes == beforeFar) { "distant SVG: ${frames.size} callbacks, $distant drawings, ${d.flushes - beforeFar} flushes" }
    d.setVisibleRect(3000.0, 3874.0)
    check(drawings() >= 3) { "scrolling a distant SVG into view restarts frames" }
    d.setVisibleRect(0.0, 874.0)
    repeat(3) { frame() }
    check(frames.isEmpty()) { "scrolling back out stops frames again" }
    d.setProps(gap, gapHeight(0.0)); flush()
    val afterMove = d.flushes
    check(drawings() >= 3 && d.flushes == afterMove) { "SVG must repaint in view without a full layout each frame" }
    // A visible <use> may paint this subtree even when its own SVG is far away.
    d.setProps(gap, gapHeight(3200.0))
    d.setProps(far, far.props + mapOf("id" to NNValue.Str("animated-source"))); flush()
    check(drawings() >= 3) { "an addressable SVG can paint elsewhere" }
    // The circle paints at y = 100 despite the SVG's layout y = 3200.
    for (overflow in listOf("visible", "clip visible", "hidden")) {
        val moved = overflow == "hidden"
        val shape = el("circle", cls("dash-loop") + mapOf("cx" to NNValue.Number(80.0), "cy" to NNValue.Number(if (moved) 100.0 else -3100.0),
            "r" to NNValue.Number(36.0), "stroke" to NNValue.Str("red"), "strokeWidth" to NNValue.Number(10.0), "fill" to NNValue.Str("none")))
        val art = artwork(shape, overflow)
        val wrapper = if (moved) el("div", mapOf("style" to NNValue.Obj(mapOf("transform" to NNValue.Str("translateY(-3200px)")))), listOf(art)) else art
        show(el("div", kids = listOf(el("div", gapHeight(3200.0)), wrapper)))
        repeat(3) { frame() }
        val what = if (moved) "ancestor transform" else "overflow $overflow"
        check(wrapper.box?.layoutFrame?.get(1) == 3200f) { "SVG $what: expected a distant layout box" }
        val seen = (1..6).map { frame(); shape.style?.get(NNProp.strokeDasharray) }.toSet()
        println("SVG $what: ${seen.size} dash values in 6 frames")
        check(seen.size >= 3) { "SVG $what froze: $seen" }
    }
    // not rendered: the frames stop; shown again it runs
    val hidden = el("div", cls("fx-loop"))
    show(hidden)
    repeat(3) { frame() }
    d.setProps(hidden, cls("fx-loop") + mapOf("style" to NNValue.Obj(mapOf("display" to NNValue.Str("none"))))); flush()
    repeat(3) { frame() }
    check(frames.isEmpty() && frame() == 0) { "a filter keyframe under display: none: frames still posted ${frames.size}" }
    d.setProps(hidden, cls("fx-loop") + mapOf("style" to NNValue.Obj(emptyMap()))); flush()
    val shown = HashSet<String>()
    repeat(4) { frame(); shown.add("${hidden.style?.get(NNProp.filter)}") }
    check(shown.size >= 2) { "a filter keyframe shown again runs: $shown" }
    // a page out of sight (NNScreenView.onVisible: another tab): its next frame waits, a commit meanwhile costs its one
    // flush, and shown again it goes on (android-idle-cpu-settings)
    d.layoutAnimations.hidden = true
    repeat(3) { frame() }
    check(frames.isEmpty() && frame() == 0) { "a page out of sight: frames still posted ${frames.size}" }
    val h0 = d.flushes; d.setNeedsFlush(); drain()
    check(d.flushes - h0 == 1 && frames.isEmpty()) { "a commit on a page out of sight: ${d.flushes - h0} flushes, frames ${frames.size}" }
    d.layoutAnimations.hidden = false
    val back = HashSet<String>()
    repeat(4) { frame(); back.add("${hidden.style?.get(NNProp.filter)}") }
    check(back.size >= 2) { "a page in sight again: its filter keyframe runs: $back" }
    // a finite one ends at its end value (filling forwards), and the frames stop
    val once = el("div", cls("fx-once"))
    show(once)
    val t0 = System.nanoTime()
    while (frames.isNotEmpty() && System.nanoTime() - t0 < 2_000_000_000L) frame()
    val end = once.style?.get(NNProp.filter)?.list?.firstOrNull()?.list
    check(frames.isEmpty() && end?.firstOrNull()?.keyword == "blur" && end.getOrNull(1)?.number == 2.0) {
        "a finite filter keyframe ends at its end value: ${once.style?.get(NNProp.filter)}, frames still posted ${frames.size}"
    }
    // below an ancestor hidden mid-run (wrapper > cell > box): no frames while hidden, shown again it starts over and ends
    // at its end value (before: it ran on hidden, a flush a frame); mounted hidden it runs once shown (before: never)
    fun hide(w: NNElement, on: Boolean) {
        d.setProps(w, mapOf("style" to NNValue.Obj(if (on) mapOf("display" to NNValue.Str("none")) else emptyMap()))); flush()
    }
    // The first synchronous read after reveal must see the explicit start, not the 10 px cascade.
    NNLayoutAnimations.testClock = 100.0
    val child = el("div", cls("grow-from"))
    val ancestor = el("div", kids = listOf(el("div", kids = listOf(child))))
    show(ancestor)
    frame()
    NNLayoutAnimations.testClock = 100.1
    frame()
    check(child.box?.layoutFrame?.get(3) == 70f) { "height before hiding the ancestor" }
    hide(ancestor, true)
    NNLayoutAnimations.testClock = 100.26
    hide(ancestor, false)
    val revealed = child.box?.layoutFrame?.get(3)
    check(revealed == 40f) { "height on reveal before the next frame: $revealed, expected 40" }
    NNLayoutAnimations.testClock = null
    for (cls in listOf("fx-once", "fx-loop", "fx-before", "grow")) for (mounted in listOf(true, false)) {
        val box = el("div", cls(cls))
        fun value() = if (cls == "grow") "${box.box?.layoutFrame?.get(3)}" else "${(if (cls == "fx-before") box.pseudoBefore else box)?.style?.get(NNProp.filter)}"
        val w = el("div", kids = listOf(el("div", kids = listOf(box))))
        if (!mounted) hide(w, true)
        show(w)
        val first = value()
        if (mounted) { repeat(4) { frame() }; hide(w, true) }
        val name = "$cls below ${if (mounted) "an ancestor hidden mid-run" else "a hidden ancestor it was mounted in"}"
        repeat(3) { frame() }
        val cost = frame()
        check(cost == 0 && frames.isEmpty() && !d.layoutAnimations.animates(box)) { "$name: $cost flushes a frame, ${frames.size} frames posted" }
        hide(w, false)
        if (mounted) check(value() == first) { "$name, shown: from its start, ${value()} ($first)" }
        val seen = LinkedHashSet<String>()
        val t1 = System.nanoTime()
        while (System.nanoTime() - t1 < 1_000_000_000L && (seen.size < 5 || (cls == "fx-once" || cls == "grow") && frames.isNotEmpty())) { frame(); seen.add(value()) }
        val ended = when (cls) { "fx-once" -> box.style?.get(NNProp.filter)?.list?.firstOrNull()?.list?.getOrNull(1)?.number == 2.0; "grow" -> box.box?.layoutFrame?.get(3) == 100f; else -> true }
        check(seen.size >= 5 && ended) { "$name, shown: ${seen.size} values, ${value()}" }
    }
    // an animation or transition that arrives while the box (laid out before) is already below a hidden ancestor, or in the
    // commit that hides it: no frames while hidden, shown it plays from its start, a transition shows its end (before: it
    // ran hidden, a flush a frame, and was over or mid-run when shown)
    for (cls in listOf("fx-once", "fx-loop", "fx-before", "grow", "tr-on")) for (same in listOf(false, true)) {
        val box = el("div", cls(if (cls == "tr-on") "tr" else ""))
        fun value() = if (cls == "grow") "${box.box?.layoutFrame?.get(3)}" else "${(if (cls == "fx-before") box.pseudoBefore else box)?.style?.get(NNProp.filter)}"
        val w = el("div", kids = listOf(el("div", kids = listOf(box))))
        show(w)
        repeat(2) { frame() }
        if (!same) hide(w, true) else d.setProps(w, mapOf("style" to NNValue.Obj(mapOf("display" to NNValue.Str("none")))))
        d.setProps(box, cls(if (cls == "tr-on") "tr tr-on" else cls)); flush()
        val name = "$cls given ${if (same) "in the commit that hides its ancestor" else "below a hidden ancestor"}"
        repeat(3) { frame() }
        val f0 = d.flushes
        Thread.sleep(250) // (longer than a finite one)
        frame()
        check(d.flushes == f0 && frames.isEmpty() && !d.layoutAnimations.animates(box)) { "$name: ${d.flushes - f0} flushes, ${frames.size} frames posted" }
        hide(w, false)
        val seen = LinkedHashSet<String>()
        val t1 = System.nanoTime()
        while (System.nanoTime() - t1 < 1_000_000_000L && (seen.size < 5 || (cls == "fx-once" || cls == "grow") && frames.isNotEmpty())) { frame(); seen.add(value()) }
        val blur = box.style?.get(NNProp.filter)?.list?.firstOrNull()?.list?.getOrNull(1)?.number
        val ended = when (cls) { "fx-once" -> blur == 2.0; "grow" -> box.box?.layoutFrame?.get(3) == 100f; "tr-on" -> blur == 8.0 && seen.size == 1; else -> true }
        check(ended && (cls == "tr-on" || seen.size >= 5)) { "$name, shown: ${seen.size} values, ${value()}" }
    }
    // in an overlay presented as a sheet (its nn-overlay is display: none in the page): a filter keyframe and an svg
    // shape's run (before: the shape's did not)
    val sheetBox = el("div", cls("fx-loop"))
    val sheetDash = circle("dash-loop")
    val sheet = el("nn-overlay", mapOf("kind" to NNValue.Str("drawer"), "for" to NNValue.Str("ptfl"), "open" to NNValue.Bool(true), "modal" to NNValue.Bool(false)),
        listOf(el("div", mapOf("\$nnPart" to NNValue.Str("popup")), listOf(sheetBox, svg(sheetDash)))))
    show(sheet)
    val sheetSeen = HashSet<String>()
    val dashSeen = HashSet<String>()
    var sheetFlushes = 0
    repeat(10) { sheetFlushes += frame(); sheetSeen.add("${sheetBox.style?.get(NNProp.filter)}"); dashSeen.add("${sheetDash.style?.get(NNProp.strokeDasharray)}") }
    check(d.sheets.isSheet(sheet) && sheet.style?.display == "none" && sheetSeen.size >= 5 && dashSeen.size >= 5 && sheetFlushes <= 13) {
        "in a sheet: a filter keyframe ${sheetSeen.size} values, a spinner ${dashSeen.size}, $sheetFlushes flushes for 10 frames, sheet ${d.sheets.isSheet(sheet)}"
    }
    // a commit after a custom property's transition ended and before the frame that ends it: that frame sets the end value
    val late = el("div", cls("c"))
    show(late)
    d.setProps(late, cls("c c-on")); flush()
    repeat(3) { frame() }
    Thread.sleep(1100)
    flush()
    repeat(2) { frame() }
    val lateEnd = late.style?.get(NNProp.backgroundColor)?.color
    check(lateEnd != null && lateEnd.b > 0.99 && lateEnd.r < 0.01 && frames.isEmpty()) { "a commit past a transition's end before its frame: $lateEnd, frames ${frames.size}" }
    // the outer <svg>'s own paint animations (lost-rechecks-1127 r55, the DOM suite's block after paint-tick-flush-loop's):
    // a transition-colors icon's color / fill and a dash offset on the svg run frame by frame through its style, its
    // shapes inheriting them (before: not animated, the end at once / the start held). On the test clock.
    d.postFrame = null
    var clock = 1000.0
    NNLayoutAnimations.testClock = clock
    fun tick(dt: Double) { clock += dt; NNLayoutAnimations.testClock = clock; d.layoutAnimations.tick(clock); flush() }
    val panel = el("div", cls("sized collapsed"), listOf(el("div", cls("wipe"))))
    show(panel)
    d.setProps(panel, cls("sized")); flush()
    tick(0.0); tick(0.1)
    fun panelHeight() = panel.box!!.layoutFrame[3]
    check(panelHeight() == 10f) { "transition to calc-size via var at 100 ms: ${panelHeight()}" }
    tick(0.2)
    d.setProps(panel, cls("sized collapsed")); flush()
    tick(0.0); tick(0.1)
    check(panelHeight() == 10f) { "transition from calc-size via var at 100 ms: ${panelHeight()}" }
    tick(0.2)
    val wipe = el("div", cls("wipe"))
    show(wipe)
    tick(0.0)
    d.setProps(wipe, cls("wipe reveal")); flush()
    tick(0.0); tick(0.5)
    val mid = wipe.style?.get(NNProp.clipPath)?.keyword.orEmpty()
    check("50%" in mid || "50.0%" in mid) { "clip-path at half time: $mid" }
    d.setProps(wipe, cls("wipe other-box")); flush()
    check(wipe.style?.get(NNProp.clipPath)?.keyword == "inset(8px) padding-box") { "clip-path with a different reference box switches immediately: ${wipe.style?.get(NNProp.clipPath)?.keyword}" }
    val stroked = el("circle", mapOf("r" to NNValue.Number(5.0), "stroke" to NNValue.Str("currentColor")))
    val filled = el("circle", mapOf("r" to NNValue.Number(5.0)))
    val iconProps = mapOf("width" to NNValue.Number(0.0), "height" to NNValue.Number(0.0))
    val icon = el("svg", iconProps + cls("svgo-tc"), listOf(stroked, filled))
    val ring = circle("", "100 100")
    val ringSvg = el("svg", iconProps + cls("svgo-ring"), listOf(ring))
    d.setRoot(el("html", kids = listOf(el("body", kids = listOf(icon, ringSvg))))); flush()
    tick(0.0)
    d.setProps(icon, iconProps + cls("svgo-tc svgo-tc-on")); flush()
    tick(0.0); tick(0.1)
    fun between(v: Any?): Boolean { val c = (v as? NNStyleValue)?.color ?: return false; return c.r > 0.05 && c.r < 0.95 && c.b > 0.05 && c.b < 0.95 }
    check(between(stroked.style?.get(NNProp.color)) && between(filled.style?.get(NNProp.fill))) {
        "an outer svg's color / fill transition at 0.1 s of 0.4 s: its shapes' color ${stroked.style?.get(NNProp.color)}, fill ${filled.style?.get(NNProp.fill)}"
    }
    val ringMid = ring.style?.get(NNProp.strokeDashoffset)?.number ?: -1.0
    check(ringMid > 1 && ringMid < 99) { "an outer svg's dash offset animation mid-run, its circle inheriting: $ringMid" }
    tick(0.4); tick(0.6)
    check(icon.style?.get(NNProp.color) == stroked.style?.get(NNProp.color) && stroked.style?.get(NNProp.color)?.color?.let { it.b > 0.99 && it.r < 0.01 } == true) {
        "an outer svg's color transition ends at its end value: ${stroked.style?.get(NNProp.color)}"
    }
    check(ring.style?.get(NNProp.strokeDashoffset)?.number == 0.0) { "the outer svg's dash offset animation ends at 0: ${ring.style?.get(NNProp.strokeDashoffset)}" }
    val mark = el("circle", mapOf("stroke" to NNValue.Str("currentColor")))
    val control = el("div", cls("svgo-tc"), listOf(el("svg", iconProps, listOf(mark))))
    show(control)
    d.setProps(control, cls("svgo-tc svgo-tc-on")); flush()
    tick(0.0); tick(0.1)
    check(between(control.style?.get(NNProp.color)) && mark.style?.color == control.style?.color) {
        "a non-SVG color transition must reach inherited currentColor: ${control.style?.color}, ${mark.style?.color}"
    }
    tick(0.4)
    check(mark.style!!.color.b > 0.99) { "inherited foreground at transition end: ${mark.style?.color}" }
    NNLayoutAnimations.testClock = null
    println("paint-tick-flushes: ${if (failures == 0) "all passed" else "$failures failed"}")
    exitProcess(if (failures == 0) 0 else 1)
}

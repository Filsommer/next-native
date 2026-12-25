// CSS transitions and keyframe animations as nn-core decides and samples them (dom/NNAnimations.kt): CSS Transitions 1
// §3 (start, same end, interruption from the current value, reversal with the reversing shortening factor, cancel),
// transform values at the box size, colors in premultiplied sRGB, keyframes reading element vars (tw-animate-css),
// holding an exit's last frame, play state, decomposed matrix interpolation. Run by tests/run.sh with the overlay
// animations table (ios/Tests/Style/fixtures/overlay-animations.json).
import dev.nextnative.dom.NNAnimationSet
import dev.nextnative.dom.NNAnimations
import dev.nextnative.dom.NNBoxTransitions
import dev.nextnative.dom.NNLayoutTimeline
import dev.nextnative.dom.NNTimeline
import dev.nextnative.dom.NNTrack
import dev.nextnative.style.NNColor
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleNode
import dev.nextnative.style.NNStyleResolver
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import dev.nextnative.style.NNTimingFunction
import java.io.File
import kotlin.math.abs
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checked = 0
private fun check(ok: Boolean, message: () -> String) { checked++; if (!ok) failures.add(message()) }
private fun near(a: Float, b: Double, eps: Double = 1e-3) = abs(a - b) < eps

private class Node(val attributes: Map<String, String>) : NNStyleNode {
    override val styleTag = "div"
    override fun hasClass(name: String) = false
    override fun styleAttribute(name: String): String? = attributes[name]
    override val styleState: NNElementState get() = NNElementState.none
    override val styleParent: NNStyleNode? get() = null
    override val styleChildren: List<NNStyleNode> get() = emptyList()
}

private const val MS = 1_000_000L

/** A style with a transition of `props` over `ms` (linear unless `timing`), and the given values. */
private fun style(props: List<String>, ms: Double, opacity: Double = 1.0, translateY: NNStyleValue? = null, delay: Double = 0.0,
                  timing: NNStyleValue = NNStyleValue.Keyword("linear"), background: NNColor? = null): NNComputedStyle {
    val s = NNComputedStyle.initial.copy()
    s[NNProp.transitionProperty] = NNStyleValue.Lst(props.map { NNStyleValue.Keyword(it) })
    s[NNProp.transitionDuration] = NNStyleValue.Num(ms / 1000)
    s[NNProp.transitionDelay] = NNStyleValue.Num(delay / 1000)
    s[NNProp.transitionTimingFunction] = timing
    s[NNProp.opacity] = NNStyleValue.Num(opacity)
    translateY?.let { s[NNProp.translate] = NNStyleValue.Lst(listOf(NNStyleValue.Num(0.0), it)) }
    background?.let { s[NNProp.backgroundColor] = NNStyleValue.Color(it) }
    return s
}

private fun argb(c: NNColor?): Int {
    if (c == null) return 0
    fun b(v: Double) = Math.round(v.coerceIn(0.0, 1.0) * 255).toInt()
    return (b(c.a) shl 24) or (b(c.r) shl 16) or (b(c.g) shl 8) or b(c.b)
}

private fun snap(s: NNComputedStyle, w: Float = 300f, h: Float = 200f) = NNAnimations.Snapshot(s, w, h, 1f)

/** A track's value at `ms` after its start (linear between samples, as main plays it). */
private fun at(t: NNTrack, ms: Double, k: Int = 0): Float {
    val tl = t.timeline
    val local = ((ms - tl.delayMs) / tl.durationMs).coerceIn(0.0, 1.0)
    val x = local * t.count
    val i = Math.floor(x).toInt().coerceIn(0, t.count)
    val j = minOf(i + 1, t.count)
    val stride = NNTrack.STRIDE[t.kind]
    val u = if (t.stepped || t.held?.get(i) == true) 0f else (x - i).toFloat()
    return t.samples[i * stride + k] + (t.samples[j * stride + k] - t.samples[i * stride + k]) * u
}

fun main(args: Array<String>) {
    val opacity = listOf("opacity")
    val t0 = 1_000_000_000L
    // starts from the before-change value; nothing for a box never on screen or an unchanged value
    run {
        val state = NNBoxTransitions()
        check(NNAnimations.transitions(state, null, snap(style(opacity, 200.0, 0.0)), false, t0) == null) { "no transition on the first transaction" }
        val out = NNAnimations.transitions(state, snap(style(opacity, 200.0, 0.0)), snap(style(opacity, 200.0, 1.0)), false, t0)
        val t = out?.get(NNTrack.OPACITY)
        check(t != null && t.timeline.startNanos == t0 && t.timeline.durationMs == 200.0 && near(at(t, 0.0), 0.0) && near(at(t, 100.0), 0.5) && near(at(t, 200.0), 1.0)) {
            "0 → 1 over 200 ms: ${t?.timeline?.startNanos} ${t?.let { at(it, 100.0) }}"
        }
        check(out?.get(NNTrack.TRANSFORM) == null && out?.get(NNTrack.BACKGROUND) == null) { "only what changed transitions" }
        check(NNAnimations.transitions(state, snap(style(opacity, 200.0, 1.0)), snap(style(opacity, 200.0, 1.0)), false, t0 + 50 * MS) == null) { "unchanged: nothing" }
    }
    // reversal (CSS Transitions 1 §3.1, "reversing shortening factor"): back after 300 ms of a 1 s fade takes 300 ms, from
    // where it was; reversed again 100 ms later it takes 0.8 s
    run {
        val state = NNBoxTransitions()
        NNAnimations.transitions(state, snap(style(opacity, 1000.0, 0.0)), snap(style(opacity, 1000.0, 1.0)), false, t0)
        val back = NNAnimations.transitions(state, snap(style(opacity, 1000.0, 1.0)), snap(style(opacity, 1000.0, 0.0)), false, t0 + 300 * MS)?.get(NNTrack.OPACITY)
        check(back != null && abs(back.timeline.durationMs - 300.0) < 1e-6 && near(at(back, 0.0), 0.3) && near(at(back, 300.0), 0.0)) {
            "reversed at 30 %: ${back?.timeline?.durationMs} ms from ${back?.let { at(it, 0.0) }}"
        }
        val again = NNAnimations.transitions(state, snap(style(opacity, 1000.0, 0.0)), snap(style(opacity, 1000.0, 1.0)), false, t0 + 400 * MS)?.get(NNTrack.OPACITY)
        check(again != null && abs(again.timeline.durationMs - 800.0) < 1e-3 && near(at(again, 0.0), 0.2)) {
            "reversed again: ${again?.timeline?.durationMs} ms from ${again?.let { at(it, 0.0) }}"
        }
    }
    // another end value: from the current value, the whole duration; the current value as the end cancels
    run {
        val state = NNBoxTransitions()
        NNAnimations.transitions(state, snap(style(opacity, 1000.0, 0.0)), snap(style(opacity, 1000.0, 1.0)), false, t0)
        val mid = NNAnimations.transitions(state, snap(style(opacity, 1000.0, 1.0)), snap(style(opacity, 1000.0, 0.5)), false, t0 + 250 * MS)?.get(NNTrack.OPACITY)
        check(mid != null && mid.timeline.durationMs == 1000.0 && near(at(mid, 0.0), 0.25) && near(at(mid, 1000.0), 0.5)) {
            "interrupted toward 0.5: ${mid?.timeline?.durationMs} from ${mid?.let { at(it, 0.0) }}"
        }
        val none = NNAnimations.transitions(state, snap(style(opacity, 1000.0, 0.5)), snap(style(emptyList(), 0.0, 0.2)), false, t0 + 300 * MS)?.get(NNTrack.OPACITY)
        check(none === NNTrack.CANCEL) { "a style without the transition cancels the running one" }
        check(NNAnimations.transitions(state, snap(style(emptyList(), 0.0, 0.2)), snap(style(emptyList(), 0.0, 0.9)), false, t0 + 400 * MS) == null) {
            "no transition, nothing running: nothing"
        }
    }
    // delays: the start value during a positive delay; a negative one starts part of the way in
    run {
        val state = NNBoxTransitions()
        val t = NNAnimations.transitions(state, snap(style(opacity, 100.0, 0.0, delay = 50.0)), snap(style(opacity, 100.0, 1.0, delay = 50.0)), false, t0)?.get(NNTrack.OPACITY)
        check(t != null && t.timeline.delayMs == 50.0 && t.timeline.fillsBackwards && near(at(t, 20.0), 0.0) && near(at(t, 100.0), 0.5)) { "delay 50 ms: ${t?.let { at(it, 100.0) }}" }
        val state2 = NNBoxTransitions()
        val only = NNAnimations.transitions(state2, snap(style(opacity, 0.0, 0.0, delay = 80.0)), snap(style(opacity, 0.0, 1.0, delay = 80.0)), false, t0)?.get(NNTrack.OPACITY)
        check(only != null && only.samples[0] == 0f && only.samples.last() == 1f) { "duration 0 with a delay switches after the delay" }
    }
    // transforms: percentages at the box size, the origin, steps and linear() easings sampled
    run {
        val state = NNBoxTransitions()
        val hidden = style(listOf("translate"), 400.0, translateY = NNStyleValue.Percent(100.0), timing = NNStyleValue.Lst(listOf(NNStyleValue.Keyword("steps"), NNStyleValue.Num(4.0), NNStyleValue.Keyword("end"))))
        val shown = style(listOf("translate"), 400.0, translateY = NNStyleValue.Num(0.0), timing = hidden[NNProp.transitionTimingFunction])
        val t = NNAnimations.transitions(state, snap(hidden), snap(shown), false, t0)?.get(NNTrack.TRANSFORM)
        // Matrix values: ty is index 5
        check(t != null && near(at(t, 0.0, 5), 200.0) && near(at(t, 160.0, 5), 150.0, 1e-3) && near(at(t, 399.0, 5), 50.0, 1e-3) && near(at(t, 400.0, 5), 0.0)) {
            "translate-y-full → 0 with steps(4): ${t?.let { listOf(at(it, 0.0, 5), at(it, 160.0, 5), at(it, 399.0, 5)) }}"
        }
        val spring = NNStyleValue.Lst(listOf(NNStyleValue.Keyword("linear"), NNStyleValue.Num(0.0), NNStyleValue.Num(0.0), NNStyleValue.Num(1.2), NNStyleValue.Num(0.6), NNStyleValue.Num(1.0), NNStyleValue.Num(1.0)))
        val s2 = NNBoxTransitions()
        val o = NNAnimations.transitions(s2, snap(style(opacity, 1000.0, 0.0, timing = spring)), snap(style(opacity, 1000.0, 1.0, timing = spring)), false, t0)?.get(NNTrack.OPACITY)
        check(o != null && near(at(o, 600.0), 1.2, 1e-2)) { "linear() overshoots in samples (the view clamps): ${o?.let { at(it, 600.0) }}" }
        // resized while it runs: the same transition, sampled again at the new size (its start from the before-change
        // style too: translate-y-full of the new 400 px, as Chrome 157's /m10), on the same clock
        val again = NNAnimations.transitions(state, snap(shown), snap(shown, 300f, 400f), true, t0 + 100 * MS)?.get(NNTrack.TRANSFORM)
        check(again != null && again.timeline.startNanos == t0 && near(at(again, 0.0, 5), 400.0)) { "resized mid-transition: ${again?.timeline?.startNanos} from ${again?.let { at(it, 0.0, 5) }} (400 expected)" }
    }
    // colors: Oklab, premultiplied (transparent → red stays red, never darker; red → blue through Oklab's purple)
    run {
        val state = NNBoxTransitions()
        val clear = style(listOf("backgroundColor"), 100.0, background = NNColor(1.0, 0.0, 0.0, 0.0))
        val red = style(listOf("backgroundColor"), 100.0, background = NNColor(1.0, 0.0, 0.0, 1.0))
        val t = NNAnimations.transitions(state, snap(style(listOf("backgroundColor"), 100.0)), snap(red), false, t0)?.get(NNTrack.BACKGROUND)
        val half = t?.let { tr -> FloatArray(4) { at(tr, 50.0, it) } }
        check(half != null && near(half[0], 0.5) && near(half[1], 0.0) && near(half[3], 0.5) && (NNAnimations.argb(half, 0) ushr 16 and 0xff) == 255) {
            "transparent → red at half: ${half?.toList()} ${half?.let { Integer.toHexString(NNAnimations.argb(it, 0)) }}"
        }
        check(NNAnimations.transitions(NNBoxTransitions(), snap(clear), snap(clear), false, t0) == null) { "same color: nothing" }
        val blue = style(listOf("backgroundColor"), 100.0, background = NNColor(0.0, 0.0, 1.0, 1.0))
        val rb = NNAnimations.transitions(NNBoxTransitions(), snap(red), snap(blue), false, t0)?.get(NNTrack.BACKGROUND)
        val mid = rb?.let { tr -> NNAnimations.argb(FloatArray(4) { at(tr, 50.0, it) }, 0) }
        // Chrome: color-mix(in oklab, red, blue) = rgb(140, 83, 162)
        check(mid != null && abs((mid shr 16 and 0xff) - 140) <= 2 && abs((mid shr 8 and 0xff) - 83) <= 2 && abs((mid and 0xff) - 162) <= 2) {
            "red → blue at half in Oklab: ${mid?.let { Integer.toHexString(it) }}"
        }
    }
    // per-property timings (`transition: opacity 150ms linear, translate 300ms linear 100ms`): each kind its own entry;
    // a property listed twice takes its last entry; one easing written as a list stays one easing
    run {
        fun lists(o: Double, ty: Double): NNComputedStyle {
            val s = style(listOf("opacity", "translate", "opacity"), 0.0, opacity = o, translateY = NNStyleValue.Num(ty))
            s[NNProp.transitionDuration] = NNStyleValue.Lst(listOf(NNStyleValue.Num(0.15), NNStyleValue.Num(0.3), NNStyleValue.Num(0.2)))
            s[NNProp.transitionDelay] = NNStyleValue.Lst(listOf(NNStyleValue.Num(0.0), NNStyleValue.Num(0.1)))
            return s
        }
        val out = NNAnimations.transitions(NNBoxTransitions(), snap(lists(0.0, 0.0)), snap(lists(1.0, 100.0)), false, t0)
        val o = out?.get(NNTrack.OPACITY)
        val tf = out?.get(NNTrack.TRANSFORM)
        check(o != null && o.timeline.durationMs == 200.0 && o.timeline.delayMs == 0.0) { "opacity listed twice takes its last entry: ${o?.timeline?.durationMs}" }
        check(tf != null && tf.timeline.durationMs == 300.0 && tf.timeline.delayMs == 100.0) { "translate: 300 ms after 100 ms: ${tf?.timeline?.durationMs} ${tf?.timeline?.delayMs}" }
        val cubic = style(listOf("opacity"), 100.0, timing = NNStyleValue.Lst(listOf(0.0, 0.0, 0.58, 1.0).map { NNStyleValue.Num(it) }))
        val ease = NNAnimations.transitions(NNBoxTransitions(), snap(cubic), snap(style(listOf("opacity"), 100.0, opacity = 0.0,
            timing = NNStyleValue.Lst(listOf(0.0, 0.0, 0.58, 1.0).map { NNStyleValue.Num(it) }))), false, t0)?.get(NNTrack.OPACITY)
        check(ease != null && at(ease, 50.0) in 0.28f..0.35f) { "cubic-bezier(0, 0, .58, 1) is one easing (ease-out at half: ${ease?.let { at(it, 50.0) }})" }
    }
    // starting-style-B: a transition from a starting style (CSS Transitions 2 §3.3: `old` is the starting style of a box
    // first rendered) is timed from the frame that first shows it: its clock is unset (-1) until main stamps it, it has
    // neither started nor ended meanwhile, a transaction before that frame leaves it running, and one after it
    // reverses from where it is
    run {
        val state = NNBoxTransitions()
        val start = NNAnimations.transitions(state, snap(style(opacity, 1000.0, 0.0)), snap(style(opacity, 1000.0, 1.0)), false, t0, atFrame = true)?.get(NNTrack.OPACITY)
        check(start != null && start.timeline.startNanos == -1L && near(at(start, 0.0), 0.0) && !state.idle(t0 + 5000 * MS) && state.endNanos(t0) == t0 + 1000 * MS) {
            "from a starting style: starts with its first frame (start ${start?.timeline?.startNanos}, idle ${state.idle(t0 + 5000 * MS)})"
        }
        check(NNAnimations.transitions(state, snap(style(opacity, 1000.0, 1.0)), snap(style(opacity, 1000.0, 1.0)), false, t0 + 80 * MS) == null &&
            NNAnimations.transitionStackingUntil(state, style(opacity, 1000.0, 1.0), style(opacity, 1000.0, 1.0), t0 + 80 * MS) == t0 + 1080 * MS) {
            "from a starting style: a transaction before its first frame leaves it running"
        }
        start!!.timeline.startNanos = t0 + 100 * MS // main: the frame that first shows it
        val back = NNAnimations.transitions(state, snap(style(opacity, 1000.0, 1.0)), snap(style(opacity, 1000.0, 0.0)), false, t0 + 400 * MS)?.get(NNTrack.OPACITY)
        check(back != null && near(back.timeline.durationMs.toFloat(), 300.0) && near(at(back, 0.0), 0.3) && back.timeline.startNanos == t0 + 400 * MS) {
            "from a starting style: reversed 300 ms after its first frame, 300 ms back from 0.3: ${back?.timeline?.durationMs} from ${back?.let { at(it, 0.0) }}"
        }
    }
    // starting-style-leftovers (b): shown again after `display: none` (`fresh`: no before-change style) the running
    // transition ended when the box stopped being rendered (CSS Transitions 1 §3): with its own style as the start
    // nothing runs on (MAIN: the same end, so the old transition ran on) and a new end does not retarget from it
    run {
        val state = NNBoxTransitions()
        NNAnimations.transitions(state, snap(style(opacity, 1000.0, 1.0)), snap(style(opacity, 1000.0, 0.2)), false, t0)
        val dim = style(opacity, 1000.0, 0.2)
        val control = NNBoxTransitions()
        NNAnimations.transitions(control, snap(style(opacity, 1000.0, 1.0)), snap(dim), false, t0)
        check(NNAnimations.transitions(control, snap(dim), snap(dim), false, t0 + 300 * MS, atFrame = true) == null && !control.idle(t0 + 300 * MS)) {
            "control: not fresh, the same end runs on" }
        val out = NNAnimations.transitions(state, snap(dim), snap(dim), false, t0 + 300 * MS, atFrame = true, fresh = true)
        check(out?.get(NNTrack.OPACITY) === NNTrack.CANCEL && state.idle(t0 + 300 * MS)) {
            "shown again mid-transition with the same values: cancelled (${out?.get(NNTrack.OPACITY)}), idle ${state.idle(t0 + 300 * MS)}" }
        val other = NNBoxTransitions()
        NNAnimations.transitions(other, snap(style(opacity, 1000.0, 1.0)), snap(dim), false, t0)
        val back = NNAnimations.transitions(other, snap(style(opacity, 1000.0, 1.0)), snap(style(opacity, 1000.0, 1.0)), false, t0 + 300 * MS, atFrame = true, fresh = true)
        check(back?.get(NNTrack.OPACITY) === NNTrack.CANCEL && other.idle(t0 + 300 * MS)) {
            "shown again mid-transition with its first values: at once, no retarget (${back?.get(NNTrack.OPACITY)})" }
    }
    // a timing list starting with the keyword `linear` (`transition: height .4s linear, opacity .1s ease`) is a list
    run {
        val s = style(listOf("height", "opacity"), 0.4, timing = NNStyleValue.Lst(listOf(NNStyleValue.Keyword("linear"), NNStyleValue.Keyword("ease"))))
        val timings = NNAnimations.transitionTimings(s).map { it.timing }
        check(timings == listOf(NNStyleValue.Keyword("linear"), NNStyleValue.Keyword("ease"))) { "transition-timing-function: linear, ease: $timings" }
    }
    // layout-property keyframe clocks (NNLayoutTimeline) after their end, 1 s in: forwards holds the end; 0 s × infinite
    // is an active duration of 0 (Web Animations §4.6.3), no effect without a fill; an infinite iteration is even
    // (Chrome: alternate-reverse ends reversed); 1e20 (even) iterations end forwards; 2.5 alternate ones half-way through the third
    run {
        fun at(duration: Double, iterations: Double, direction: String, fill: String) =
            NNLayoutTimeline(duration, 0.0, iterations, direction, fill, NNTimingFunction.from(null), 0.0).progress(1.0, false)
        val got = listOf(at(0.2, 1.0, "normal", "forwards"), at(0.0, Double.POSITIVE_INFINITY, "alternate", "none"),
            at(0.0, 1e20, "alternate", "forwards"), at(0.0, Double.POSITIVE_INFINITY, "alternate-reverse", "forwards"),
            at(0.0, 2.5, "alternate", "forwards"), at(0.1, 2.0, "alternate", "both"), at(0.1, 3.0, "alternate", "forwards"))
        val want = listOf(1.0 to true, null to true, 1.0 to true, 0.0 to true, 0.5 to true, 0.0 to true, 1.0 to true)
        check(got == want) { "layout timelines after the end: $got, $want expected" }
        val inf = NNLayoutTimeline(0.0, 0.5, Double.POSITIVE_INFINITY, "normal", "none", NNTimingFunction.from(null), 0.0)
        check(inf.end(0.0) == 0.5) { "0 s × infinite ends after its delay: ${inf.end(0.0)}" }
    }
    // the Motion shim's lists (--nn-motion-epoch): a list replacing one of the shim's starts at the old one's offset
    // between the shim's clock and main's (stamped 30 ms after its epoch), so a value emitted again with a negative delay
    // goes on where it is (motion-repeat-timing); not for others, nor before the old one was shown
    run {
        fun tl(start: Long) = NNTimeline(1000.0, 0.0, Double.POSITIVE_INFINITY, "normal", "both", false, start)
        fun set(name: String, epoch: Long, start: Long) = NNAnimationSet(name, listOf(name), listOf(tl(start)), emptyList(), epoch)
        val shown = set("nnmA0", 1_000_000_000L, 1_030_000_000L)
        val next = set("nnmB1", 1_500_000_000L, -1L)
        check(next.continueShimClock(shown) && next.timelines[0].startNanos == 1_530_000_000L) { "shim list emitted again: starts at ${next.timelines[0].startNanos}, 1530000000 expected" }
        val css = set("spin", -1L, -1L)
        check(!css.continueShimClock(shown) && css.timelines[0].startNanos == -1L) { "a stylesheet list: stamped by its first frame: ${css.timelines[0].startNanos}" }
        val fresh = set("nnmC0", 2_000_000_000L, -1L)
        check(fresh.continueShimClock(set("nnmB0", 1_500_000_000L, -1L)) && fresh.timelines[0].startNanos == -1L) { "after a list never shown: stamped: ${fresh.timelines[0].startNanos}" }
    }
    // A text-clipped sweep and a plain background. As on iOS, the track holds the change from the
    // underlying position (percent and physical px separately), applied against each layer's tile size.
    run {
        val t = NNStyleTable("""{"v":1,"rem":16,"classes":{
            "band":[[1,"",{"backgroundSize":[["200%","100%"]],"backgroundClip":["text"],"textFillColor":"transparent",
                "animation":{"${'$'}css":"sweep var(--period,2s) linear infinite"}}]],
            "bar":[[2,"",{"backgroundPosition":[[25,0,0,4]],"animationName":["sweep"],"animationDuration":[2],"animationTimingFunction":["linear"]}]]},
            "keyframes":{"sweep":[[0,{"backgroundPosition":[[100,0,0,0]]}],[1,{"backgroundPosition":[[0,0,0,0]]}]]}}""".toByteArray())
        val delta = floatArrayOf(50f, 0f, 0f, 85f)
        check(NNAnimations.backgroundOffset(delta, 0, -300f, -1f) == -150f &&
            NNAnimations.backgroundOffset(delta, 0, -300f, 40f) == -30f &&
            NNAnimations.backgroundOffset(delta, 2, 0f, 40f) == -35f &&
            NNAnimations.backgroundOffset(delta, 2, 0f, 0f) == 0f) { "tile phase: no-repeat, repeat and space" }
        for (cls in listOf("band", "bar")) {
            val s = NNStyleResolver.compute(t.rules("div", cls), table = t, env = NNStyleEnv(false, 402.0, 874.0),
                node = Node(emptyMap()), parent = NNComputedStyle.initial)
            val track = NNAnimations.keyframes(s, t, 300f, 20f, 2f, false)?.tracks?.singleOrNull()
            val x = if (cls == "band") 0.0 else 25.0
            check(track != null && near(at(track, 0.0), 100 - x) && near(at(track, 1000.0), 50 - x) &&
                near(at(track, 2000.0), -x) && near(at(track, 1000.0, 3), if (cls == "band") 0.0 else -8.0)) {
                "$cls: missing or incorrect background-position track: $track"
            }
        }
    }
    // keyframes: tw-animate-css's enter reads the element's vars; an exit holds its last frame while its overlay closes;
    // play state; per-function interpolation (rotate turns), matrices decomposed for other lists
    val table = NNStyleTable(File(args[0], "overlay-animations.json").readBytes())
    val env = NNStyleEnv(false, 402.0, 874.0)
    fun css(cls: String, attrs: Map<String, String>) = NNStyleResolver.compute(table.rules("div", cls), table = table, env = env, node = Node(attrs), parent = NNComputedStyle.initial)
    val open = css("data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 duration-100", mapOf("data-open" to ""))
    val set = NNAnimations.keyframes(open, table, 300f, 200f, 1f, false)
    val fade = set?.tracks?.firstOrNull { it.kind == NNTrack.OPACITY }
    val zoom = set?.tracks?.firstOrNull { it.kind == NNTrack.TRANSFORM }
    check(set != null && set.names == listOf("enter") && set.timelines[0].durationMs == 100.0 && set.timelines[0].startNanos == -1L) { "enter 100 ms: ${set?.names}" }
    check(fade != null && fade.samples[0] == 0f && fade.samples.last() == 1f) { "fade-in-0: from opacity 0 (--tw-enter-opacity): ${fade?.samples?.firstOrNull()}" }
    check(zoom != null && near(zoom.samples[0], 0.95) && near(zoom.samples[2], 7.5)) { "zoom-in-95 around the center: ${zoom?.samples?.take(3)}" }
    val closed = css("data-closed:animate-out data-closed:fade-out-0 duration-100", mapOf("data-closed" to ""))
    val exit = NNAnimations.keyframes(closed, table, 300f, 200f, 1f, false)
    val held = NNAnimations.keyframes(closed, table, 300f, 200f, 1f, true)
    check(exit?.timelines?.get(0)?.fill == "none" && held?.timelines?.get(0)?.fill == "forwards" && held.key != exit.key && held.names == exit.names) {
        "an exit held while its overlay closes: ${exit?.timelines?.get(0)?.fill} ${held?.timelines?.get(0)?.fill}"
    }
    val paused = css("animate-spin-paused", emptyMap())
    check(NNAnimations.keyframes(paused, table, 24f, 24f, 1f, false)?.timelines?.get(0)?.let { it.paused && it.iterations.isInfinite() } == true) {
        "animation-play-state: paused"
    }
    // animated stacking (Web Animations 1 §5.4.6): an animation of opacity/transform keeps the box a stacking context while
    // current (also paused) or filled forwards; a transition of opacity while it runs (the twin of ios/Tests/DOM's checks)
    run {
        val clock = dev.nextnative.dom.NNStackingClock()
        val t0 = 1_000 * MS
        val enterEnd = NNAnimations.stackingUntil(open, table, clock, t0)
        val later = NNAnimations.stackingUntil(open, table, clock, t0 + 150 * MS)
        NNAnimations.stackingUntil(closed, table, clock, t0)
        check(NNAnimations.stackingUntil(closed, table, clock, t0 + 500 * MS, holdsEnd = true) == Long.MAX_VALUE) {
            "a held exit keeps its positioned children inside the transparent popup"
        }
        val spinning = NNAnimations.stackingUntil(paused, table, dev.nextnative.dom.NNStackingClock(), t0)
        check(enterEnd == t0 + 100 * MS && later == null && spinning == Long.MAX_VALUE) {
            "animated stacking: enter (100 ms, fill none) until ${enterEnd?.minus(t0)}, after its end $later, paused spin $spinning"
        }
        val half = style(opacity, 300.0, opacity = 0.5)
        val full = style(opacity, 300.0, opacity = 1.0)
        val starts = NNAnimations.transitionStackingUntil(null, half, full, t0)
        val none = NNAnimations.transitionStackingUntil(null, full, full, t0)
        val first = NNAnimations.transitionStackingUntil(null, null, full, t0)
        check(starts == t0 + 300 * MS && none == null && first == null) {
            "animated stacking: an opacity transition 0.5 → 1 until ${starts?.minus(t0)} (300 ms), unchanged $none, never on screen $first"
        }
    }
    val spin = NNAnimations.keyframes(paused, table, 24f, 24f, 1f, false)?.tracks?.firstOrNull()
    check(spin != null && spin.count == 60 && near(spin.samples[30 * 9 + 0], -1.0) && near(spin.samples[30 * 9 + 2], 24.0)) {
        "rotate(0) → rotate(360deg) turns: half-way ${spin?.samples?.slice(30 * 9 until 30 * 9 + 3)}"
    }
    // mismatched function lists interpolate decomposed: rotate(90deg) ↔ scale(2) at half = rotate(45deg) scale(1.5)
    val a = NNAnimations.Value.Tf(NNAnimations.Transform(functions = listOf("rotate" to floatArrayOf(90f))))
    val b = NNAnimations.Value.Tf(NNAnimations.Transform(functions = listOf("scale" to floatArrayOf(2f, 2f))))
    val m = FloatArray(9)
    NNAnimations.matrix((NNAnimations.interpolate(a, b, 0.5) as NNAnimations.Value.Tf).t, m, 0)
    val c45 = Math.cos(Math.PI / 4) * 1.5
    check(near(m[0], c45) && near(m[3], c45) && near(m[1], -c45) && near(m[4], c45)) { "decomposed rotate ↔ scale at half: ${m.toList()}" }
    // transform-origin transitions when the transition names it (`transition: transform-origin`, or all), and snaps under
    // `transition-transform` alone, as Chrome 157 (tpcr-motion-scroll MOTION-14, probe /m14 A and B; iOS the same)
    run {
        fun origin(props: List<String>, x: Double) = style(props, 1000.0).also {
            it[NNProp.scale] = NNStyleValue.Lst(listOf(NNStyleValue.Num(0.5), NNStyleValue.Num(1.0)))
            it[NNProp.transformOrigin] = NNStyleValue.Lst(listOf(NNStyleValue.Percent(x), NNStyleValue.Percent(50.0)))
        }
        val named = NNAnimations.transitions(NNBoxTransitions(), snap(origin(listOf("transformOrigin"), 0.0)), snap(origin(listOf("transformOrigin"), 100.0)), false, t0)?.get(NNTrack.TRANSFORM)
        val alone = NNAnimations.transitions(NNBoxTransitions(), snap(origin(listOf("transform"), 0.0)), snap(origin(listOf("transform"), 100.0)), false, t0)?.get(NNTrack.TRANSFORM)
        // scaleX(0.5) about x = 0 → 300 px: the matrix's tx 0 → 150, 75 half-way
        check(named != null && near(at(named, 500.0, 2), 75.0) && alone == null) {
            "origin-left → origin-right: transform-origin named ${named?.let { at(it, 500.0, 2) }} half-way (75 expected); transition-transform alone ${alone?.let { at(it, 500.0, 2) }} (no transition expected)"
        }
    }
    // steps() on one keyframe interval holds only that interval; the next (linear) one still blends between samples
    // (tpcr-motion-scroll MOTION-12: the whole track used to step; iOS: a hold key per stepped sample)
    run {
        val t = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [], "tags": {"div": [[1, "", {"display": "block"}]]},
            "classes": {"mix": [[2, "", {"animationName": ["mix"], "animationDuration": [1], "animationTimingFunction": ["linear"], "animationDelay": [0],
              "animationIterationCount": [1], "animationDirection": ["normal"], "animationFillMode": ["none"], "animationPlayState": ["running"]}]]},
            "keyframes": {"mix": [[0, {"opacity": 0, "animationTimingFunction": [["steps", 2, "end"]]}], [0.5, {"opacity": 0.5}], [1, {"opacity": 1}]]}}""".toByteArray())
        val st = NNStyleResolver.compute(t.rules("div", "mix"), table = t, env = env, node = Node(emptyMap()), parent = NNComputedStyle.initial)
        val tr = NNAnimations.keyframes(st, t, 100f, 100f, 1f, false)?.tracks?.firstOrNull { it.kind == NNTrack.OPACITY }
        val stepped = tr?.let { at(it, 1000.0 * 14.5 / 60) }; val smooth = tr?.let { at(it, 1000.0 * 45.5 / 60) }
        check(tr != null && tr.count == 60 && near(stepped!!, 0.0) && near(smooth!!, 0.5 + (45.5 / 60 - 0.5))) {
            "steps(2) on 0 → 50 % only: $stepped at 24 % (0 expected), $smooth at 75.8 % (0.758 expected)"
        }
    }
    // 3D transforms (render/NNTransform's math, style/NNMatrix4): a parent's perspective and a preserve-3d context,
    // projected to the plane; the expected values are numpy's (CSS Transforms 2 §6), the same as ios/Tests/DOM's
    run {
        fun near9(a: FloatArray, b: DoubleArray) = a.indices.all { abs(a[it] - b[it]) < 1e-4 }
        val rotY = NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf(NNStyleValue.Keyword("rotate3d"), NNStyleValue.Num(0.0), NNStyleValue.Num(1.0),
            NNStyleValue.Num(0.0), NNStyleValue.Num(45.0)))))
        val s = NNComputedStyle.initial.also { it[NNProp.transform] = rotY }
        val about = { w: Double, h: Double -> dev.nextnative.style.NNMatrix4.translate(w / 2, h / 2) }
        val pers = dev.nextnative.style.NNMatrix4.translate(100.0, 50.0) * dev.nextnative.style.NNMatrix4.perspective(200.0) *
            dev.nextnative.style.NNMatrix4.translate(-100.0, -50.0)
        val ctx = dev.nextnative.style.NNTransform3D.Context(dev.nextnative.style.NNMatrix4.identity, pers, 10.0, 20.0, false)
        val out = FloatArray(9)
        NNAnimations.matrix(NNAnimations.transform(s, 100f, 50f, 1f, ctx), out, 0)
        val flat = doubleArrayOf(1.025304833, 0.0, -1.265241636, 0.106066017, 1.0, -5.303300859, 0.003535534, 0.0, 0.823223305)
        check(near9(out, flat)) { "perspective 200px, rotateY(45deg): ${out.joinToString()} (numpy ${flat.joinToString()})" }
        // preserve-3d: the parent (rotateY(30deg), at 5,5 under a 300px perspective) keeps the child in its context
        val m4 = dev.nextnative.style.NNMatrix4
        fun ry(d: Double, w: Double, h: Double) = about(w, h) * m4.rotate(0.0, 1.0, 0.0, d) * m4.translate(-w / 2, -h / 2)
        val base = m4.translate(150.0, 100.0) * m4.perspective(300.0) * m4.translate(-150.0, -100.0) * m4.translate(5.0, 5.0) * ry(30.0, 200.0, 100.0)
        val p = dev.nextnative.style.NNTransform3D.project(ry(45.0, 100.0, 50.0), dev.nextnative.style.NNTransform3D.Context(base, m4.identity, 10.0, 20.0, false)).m
        val got = floatArrayOf(p[0].toFloat(), p[1].toFloat(), p[3].toFloat(), p[4].toFloat(), p[5].toFloat(), p[7].toFloat(), p[12].toFloat(), p[13].toFloat(), p[15].toFloat())
        val p3d = doubleArrayOf(0.654434993, 0.0, 17.278250357, 0.187855391, 1.0, -9.392769557, 0.002504739, 0.0, 0.874763073)
        check(near9(got, p3d)) { "preserve-3d child: ${got.joinToString()} (numpy ${p3d.joinToString()})" }
        // backface-visibility: hidden: a back-facing plane draws nothing (scale 0); a front-facing one draws
        val back = dev.nextnative.style.NNTransform3D.project(ry(180.0, 100.0, 50.0), dev.nextnative.style.NNTransform3D.Context(m4.identity, pers, 10.0, 20.0, true)).m
        val front = dev.nextnative.style.NNTransform3D.project(ry(30.0, 100.0, 50.0), dev.nextnative.style.NNTransform3D.Context(m4.identity, pers, 10.0, 20.0, true)).m
        check(back[0] == 0.0 && back[5] == 0.0 && front[0] != 0.0) { "backface hidden: back ${back[0]}, front ${front[0]}" }
        // a preserve-3d box hiding its back keeps its plane (its 3D-context children face their own way, Chrome shows a
        // child turned back again): only its own painting is hidden
        val p3dBack = dev.nextnative.style.NNTransform3D.Context(m4.identity, pers, 10.0, 20.0, true, preserves = true)
        val kept = dev.nextnative.style.NNTransform3D.project(ry(180.0, 100.0, 50.0), p3dBack).m
        check(kept[0] != 0.0 && dev.nextnative.style.NNTransform3D.hidesOwnPainting(ry(180.0, 100.0, 50.0), p3dBack) &&
            !dev.nextnative.style.NNTransform3D.hidesOwnPainting(ry(30.0, 100.0, 50.0), p3dBack)) { "preserve-3d back: plane ${kept[0]}, own painting hidden" }
    }
    run {
        // svg-stroke-animation: a stroke-dashoffset track as the svg's view draws it at a frame's time (NNSVGDashTrack.phase,
        // Core Animation's semantics on iOS): linear between the samples of one iteration, alternate iterations backwards,
        // the nearest value before its begin (backwards fill) and after its end (forwards fill), else the style's own (null)
        val phases = floatArrayOf(100f, 50f, 0f)
        val vals = listOf(NNStyleValue.Num(100.0), NNStyleValue.Num(50.0), NNStyleValue.Num(0.0))
        val ring = dev.nextnative.dom.NNSVGDashTrack(vals, begin = 10.0, duration = 1.0, iterations = 1.0, alternate = false, backwards = true, forwards = true)
        check(ring.phase(phases, 9.0) == 100f && ring.phase(phases, 10.25) == 75f && ring.phase(phases, 10.5) == 50f && ring.phase(phases, 12.0) == 0f) {
            "a ring's phases: ${ring.phase(phases, 9.0)} ${ring.phase(phases, 10.25)} ${ring.phase(phases, 10.5)} ${ring.phase(phases, 12.0)}" }
        val alt = ring.copy(iterations = 2.0, alternate = true, backwards = false, forwards = false)
        check(alt.phase(phases, 9.0) == null && alt.phase(phases, 11.25) == 25f && alt.phase(phases, 11.75) == 75f && alt.phase(phases, 12.5) == null) {
            "alternate, no fill: ${alt.phase(phases, 9.0)} ${alt.phase(phases, 11.25)} ${alt.phase(phases, 11.75)} ${alt.phase(phases, 12.5)}" }
        val held = alt.copy(forwards = true)
        check(held.phase(phases, 13.0) == 100f && ring.copy(iterations = Double.POSITIVE_INFINITY).phase(phases, 1e6 + 10.5) == 50f && ring.end == 11.0) {
            "an even count ends backwards (${held.phase(phases, 13.0)}); infinite repeats" }
    }
    run {
        // wpt-svg-4: animations of SVG content elements interpolate by computed value type (NNSVGAnimation): transform
        // functions of the same names (a shorter list padded at identity), dash arrays to their least common multiple
        // (SVG 2 §13.5.4: "10 20" → "30" at 50 % is "20 25"), colors in Oklab, overshoot clamped; others are discrete
        val sa = dev.nextnative.dom.NNSVGAnimation
        fun css(prop: NNProp, text: String) = dev.nextnative.style.NNCSSText.value(prop, text, NNColor.black)
        val tr = sa.interpolate(css(NNProp.transform, "translate(0px, 0px)"), css(NNProp.transform, "translate(100px, 20px) rotate(90deg)"), 0.5, NNProp.transform)
        val fns = tr?.list?.map { f -> f.list?.joinToString(" ") { it.keyword ?: dev.nextnative.model.NNSwift.description(it.number ?: -1.0) } }
        check(fns == listOf("translate 50.0 10.0", "rotate 45.0")) { "transform at 50 %: $fns" }
        check(sa.interpolate(css(NNProp.transform, "translate(10px)"), css(NNProp.transform, "rotate(90deg)"), 0.5, NNProp.transform) == null) { "other functions: discrete" }
        check(sa.interpolate(NNStyleValue.Keyword("10 20"), NNStyleValue.Keyword("30"), 0.5, NNProp.strokeDasharray) == NNStyleValue.Keyword("20.0 25.0")) {
            "dash arrays to their LCM: ${sa.interpolate(NNStyleValue.Keyword("10 20"), NNStyleValue.Keyword("30"), 0.5, NNProp.strokeDasharray)}" }
        check(sa.interpolate(NNStyleValue.Keyword("none"), NNStyleValue.Keyword("30"), 0.5, NNProp.strokeDasharray) == null) { "none ↔ dashes: discrete" }
        check(sa.interpolate(NNStyleValue.Keyword("10 20"), NNStyleValue.Num(30.0), 0.5, NNProp.strokeDasharray) == NNStyleValue.Keyword("20.0 25.0")) { "one length decoded as a number" }
        val c = sa.interpolate(NNStyleValue.Color(NNColor(1.0, 0.0, 0.0, 1.0)), NNStyleValue.Color(NNColor(0.0, 0.0, 1.0, 1.0)), 0.5, NNProp.fill)?.color
        check(c != null && abs(c.r * 255 - 140) < 2 && abs(c.b * 255 - 162) < 2) { "red → blue in Oklab: $c" }
        check(sa.interpolate(NNStyleValue.Num(4.0), NNStyleValue.Num(0.0), 1.5, NNProp.r) == NNStyleValue.Num(0.0) &&
            sa.interpolate(NNStyleValue.Num(1.0), NNStyleValue.Num(0.0), 1.5, NNProp.strokeMiterlimit) == NNStyleValue.Num(1.0)) { "overshoot clamped" }
        check(sa.interpolate(NNStyleValue.Num(10.0), NNStyleValue.Percent(50.0), 0.5, NNProp.cx) ==
            NNStyleValue.Lst(listOf(NNStyleValue.Percent(25.0), NNStyleValue.Num(5.0)))) { "px ↔ % as calc()" }
        check(sa.isContent("rect", "svg") && sa.isContent("svg", "g") && !sa.isContent("svg", "div") && !sa.isContent("div", "svg")) { "SVG content elements" }
        // transform functions of one primitive with different argument counts (translate(10px) → translate(10px, 20px))
        // and 2D ↔ 3D primitives interpolate; translate/scale/rotate from none (Tailwind 4's hover:translate-*): the
        // identity of the other side's shape (CSS Transforms 2 §9)
        fun fn(a: String, b: String, p: NNProp = NNProp.transform) = sa.interpolate(css(p, a), css(p, b), 0.5, p)
        val n = { v: Double -> NNStyleValue.Num(v) }
        val kw = { k: String -> NNStyleValue.Keyword(k) }
        check(fn("translate(10px)", "translate(10px, 20px)") == NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf(kw("translate"), n(10.0), n(10.0)))))) {
            "translate(10px) → translate(10px, 20px): ${fn("translate(10px)", "translate(10px, 20px)")}" }
        check(fn("translate(10px, 20px)", "translate3d(0px, 0px, 40px)") == NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf(kw("translate3d"), n(5.0), n(10.0), n(20.0)))))) {
            "translate → translate3d: ${fn("translate(10px, 20px)", "translate3d(0px, 0px, 40px)")}" }
        check(fn("none", "10px 20px", NNProp.translate) == NNStyleValue.Lst(listOf(n(5.0), n(10.0))) &&
            fn("none", "2", NNProp.scale) == NNStyleValue.Lst(listOf(n(1.5), n(1.5))) && fn("none", "90deg", NNProp.rotate) == n(45.0)) {
            "from none: ${fn("none", "10px 20px", NNProp.translate)} ${fn("none", "2", NNProp.scale)} ${fn("none", "90deg", NNProp.rotate)}" }
    }
    run {
        // wpt-effects fix: filter lists that do not match are a discrete pair (CSS Transitions 1: no transition with
        // transition-behavior: normal; Chrome 156 shows blur(2px) at once after grayscale(1)); `none` pads either side
        fun fx(css: String) = dev.nextnative.style.NNCSSText.value(NNProp.filter, css, NNColor.black)
        val fl = dev.nextnative.dom.NNFilterList
        check(!fl.matches(fx("grayscale(1)"), fx("blur(2px)"))) { "grayscale(1) → blur(2px) is discrete" }
        check(fl.matches(fx("grayscale(0)"), fx("grayscale(1)")) && fl.matches(fx("none"), fx("blur(2px) grayscale(1)")) &&
            fl.matches(fx("blur(2px)"), fx("blur(4px) sepia(1)"))) { "matching lists (and none) interpolate" }
        check(!fl.matches(fx("none"), fx("none")) && !fl.matches(fx("blur(1px) sepia(1)"), fx("sepia(1) blur(1px)"))) { "none ↔ none, other orders: discrete" }
        // Filter Effects 2 §3: a Backdrop Root by its computed values, identity filters and opacity 0.99 included
        fun root(prop: NNProp, v: NNStyleValue) = NNComputedStyle.initial.copy().also { it[prop] = v }.isBackdropRoot
        fun css(prop: NNProp, text: String) = dev.nextnative.style.NNCSSText.value(prop, text, NNColor.black)
        check(!NNComputedStyle.initial.isBackdropRoot) { "the initial style is no Backdrop Root" }
        for ((prop, v) in listOf(NNProp.filter to css(NNProp.filter, "grayscale(0)"), NNProp.filter to css(NNProp.filter, "blur(0px)"),
                NNProp.opacity to NNStyleValue.Num(0.99), NNProp.backdropFilter to css(NNProp.backdropFilter, "blur(0px)"),
                NNProp.mixBlendMode to NNStyleValue.Keyword("multiply")))
            check(root(prop, v)) { "$prop: $v is a Backdrop Root (identity filters, opacity 0.99 too)" }
        // wpt-paint-6: `will-change` naming such a property makes one (backdrop-filter-backdrop-root-mask), inline too
        for (k in listOf("mask", "mask-image", "filter", "opacity", "transform clip-path"))
            check(root(NNProp.willChange, NNStyleValue.Keyword(k))) { "will-change: $k is a Backdrop Root" }
        for (k in listOf("auto", "transform", "scroll-position contents")) check(!root(NNProp.willChange, NNStyleValue.Keyword(k))) { "will-change: $k is none" }
        val inl = dev.nextnative.style.NNInlineStyle.decls(mapOf("willChange" to "Mask, mask-image"))
        check(inl.any { it.prop == NNProp.willChange && it.value == NNStyleValue.Keyword("mask mask-image") } &&
            inl.any { it.prop == NNProp.isolation }) { "inline will-change: mask is kept with its stacking context: $inl" }
        check(dev.nextnative.style.NNInlineStyle.decls(mapOf("willChange" to "mask, none")).isEmpty()) { "an invalid will-change is dropped" }
    }
    // scroll-driven animations (juno-gap-scroll-driven-animations; the twin of ios/Tests/DOM's SDA block): a scroll()
    // timeline's animation carries its scroller, its range is one unit split between the iterations (no delay, the
    // duration ignored), `none` and an inactive timeline make none; the progress between the range's ends
    run {
        val sd = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [], "tags": {},
          "classes": {"bar": [[1, "", {"animationName": ["sdfade"], "animationDuration": [0], "animationTimingFunction": ["linear"], "animationFillMode": ["both"],
                        "animationIterationCount": [2], "animationTimeline": [["scroll", "root", "block"]], "animationRangeStart": [0], "animationRangeEnd": [120]}]],
                      "off": [[2, "", {"animationName": ["sdfade"], "animationDuration": [1], "animationTimeline": ["none"]}]]},
          "keyframes": {"sdfade": [[0, {"opacity": 0}], [1, {"opacity": 1}]]}}""".toByteArray())
        fun sdCss(cls: String) = NNStyleResolver.compute(sd.rules("div", cls), table = sd, env = env, node = Node(emptyMap()), parent = NNComputedStyle.initial)
        var asked: List<Any?> = emptyList()
        val bar = NNAnimations.keyframes(sdCss("bar"), sd, 300f, 40f, 1f, false, null) { tl, a, b ->
            asked = listOf(tl, a, b); dev.nextnative.dom.NNScrollTimeline(null, true, a, b)
        }
        val tl = bar?.timelines?.firstOrNull()
        check(tl?.scroll != null && tl.durationMs == 500.0 && tl.delayMs == 0.0 && tl.iterations == 2.0 && tl.startNanos == 0L && tl.scroll?.end == NNStyleValue.Num(120.0) &&
            asked[0] == NNStyleValue.Lst(listOf(NNStyleValue.Keyword("scroll"), NNStyleValue.Keyword("root"), NNStyleValue.Keyword("block")))) {
            "a scroll(root) animation: its timeline ${tl?.durationMs} ms × ${tl?.iterations}, scroll ${tl?.scroll}, asked $asked"
        }
        check(NNAnimations.keyframes(sdCss("bar"), sd, 300f, 40f, 1f, false, null) { _, _, _ -> null } == null &&
            NNAnimations.keyframes(sdCss("off"), sd, 300f, 40f, 1f, false, null) { _, _, _ -> error("asked") } == null) {
            "an inactive scroll timeline and animation-timeline: none have no effect"
        }
        val p = dev.nextnative.dom.NNScrollTimeline
        val got = listOf(p.progress(30.0, 400.0, NNStyleValue.Num(0.0), NNStyleValue.Num(120.0)), p.progress(300.0, 400.0, NNStyleValue.Percent(50.0), null),
            p.progress(50.0, 0.0, null, null), p.progress(-20.0, 200.0, null, null),
            p.progress(100.0, 200.0, NNStyleValue.Lst(listOf(NNStyleValue.Percent(50.0), NNStyleValue.Num(-50.0))), NNStyleValue.Num(150.0)))
        check(got == listOf(0.25, 0.5, null, 0.0, 0.5)) { "scroll progress: $got" }
        // a range's end is after it, but the scroller's own end is still in it (Chrome 157: fill none at 120 of 0 120px
        // shows the element's own value; a whole-range one at the scroll end its last keyframe)
        val ends = listOf(p.progress(120.0, 400.0, NNStyleValue.Num(0.0), NNStyleValue.Num(120.0)), p.progress(400.0, 400.0, null, null))
        check(ends == listOf(Math.nextUp(1.0), 1.0)) { "range end vs scroll end: $ends" }
        val inline = dev.nextnative.style.NNInlineStyle.decls(mapOf("animationTimeline" to "scroll(root x), --List", "animationRange" to "0 120px, 20%",
            "scrollTimeline" to "--Nav y"))
        check(inline.any { it.prop == NNProp.animationTimeline && it.value == NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf(NNStyleValue.Keyword("scroll"),
                NNStyleValue.Keyword("root"), NNStyleValue.Keyword("x"))), NNStyleValue.Keyword("--List"))) } &&
            inline.any { it.prop == NNProp.animationRangeEnd && it.value == NNStyleValue.Lst(listOf(NNStyleValue.Num(120.0), NNStyleValue.Keyword("normal"))) } &&
            inline.any { it.prop == NNProp.scrollTimelineName && it.value == NNStyleValue.Keyword("--Nav") }) { "inline scroll-driven declarations: $inline" }
    }
    // view progress timelines (view-timelines; the twin of ios/Tests/DOM's VTL block): the cover range and the named
    // ranges with offsets on a subject at 1000 px, 100 high, in an 800 px scrollport; insets, a subject taller than the
    // scrollport, a sticky subject's earliest / latest offsets; inline view() and named ranges (the §4.2 name lookup:
    // NNDocument.namedTimeline, on the emulator)
    run {
        val p = dev.nextnative.dom.NNScrollTimeline
        val g = dev.nextnative.dom.NNViewGeometry(1000.0, 100.0, 800.0, 0.0, 0.0)
        fun at(o: Double, g: dev.nextnative.dom.NNViewGeometry, a: NNStyleValue?, b: NNStyleValue?) = p.progress(o, 3000.0, a, b, g)?.let { Math.round(it * 1000) / 1000.0 }
        fun r(name: String, pc: Double) = NNStyleValue.Lst(listOf(NNStyleValue.Keyword(name), NNStyleValue.Percent(pc)))
        val plain = listOf(at(200.0, g, null, null), at(650.0, g, null, null), at(250.0, g, r("entry", 0.0), r("entry", 100.0)), at(1050.0, g, r("exit", 0.0), r("exit", 100.0)),
            at(650.0, g, r("contain", 0.0), r("contain", 100.0)), at(650.0, g, r("entry", 50.0), r("exit", 50.0)), at(400.0, g, NNStyleValue.Num(100.0), NNStyleValue.Percent(50.0)),
            at(250.0, g, r("entry-crossing", 0.0), r("entry-crossing", 100.0)), at(1050.0, g, r("exit-crossing", 0.0), r("exit-crossing", 100.0)))
        check(plain == listOf(0.0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.286, 0.5, 0.5)) { "view timeline ranges: $plain" }
        val inset = dev.nextnative.dom.NNViewGeometry(1000.0, 100.0, 800.0, 100.0, 200.0)
        val big = dev.nextnative.dom.NNViewGeometry(1000.0, 1000.0, 800.0, 0.0, 0.0)
        val more = listOf(at(700.0, inset, null, null), at(1100.0, big, r("contain", 0.0), r("contain", 100.0)), at(5000.0, g, null, null), at(0.0, g, null, null))
        check(more == listOf(0.5, 0.5, 3.111, -0.222)) { "view timeline insets, a tall subject, outside the cover range: $more" }
        val sticky = dev.nextnative.dom.NNViewGeometry(1000.0, 100.0, 800.0, 0.0, 0.0, true, 0.0, null, 500.0, 1500.0)
        val st = listOf(at(850.0, sticky, null, null), at(1400.0, sticky, r("exit-crossing", 0.0), r("exit-crossing", 100.0)))
        check(st == listOf(0.5, 0.0)) { "a sticky subject's cover range and exit-crossing: $st" }
        // a view timeline in a scroller that cannot scroll is active (Chrome 158: 0.8); a scroll timeline there is not
        val still = p.progress(0.0, 0.0, null, null, dev.nextnative.dom.NNViewGeometry(0.0, 50.0, 200.0, 0.0, 0.0))
        check(still == 0.8 && p.progress(0.0, 0.0, null, null) == null) { "view() without a scroll range: $still" }
        val inline = dev.nextnative.style.NNInlineStyle.decls(mapOf("animationTimeline" to "view(x 10px), view()", "animationRange" to "entry 10% exit, contain",
            "viewTimeline" to "--Card inline 5px", "timelineScope" to "--Card"))
        fun has(prop: NNProp, v: NNStyleValue) = inline.any { it.prop == prop && it.value == v }
        val k = { x: String -> NNStyleValue.Keyword(x) }
        check(has(NNProp.animationTimeline, NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf(k("view"), k("x"), NNStyleValue.Num(10.0), NNStyleValue.Num(10.0))),
                NNStyleValue.Lst(listOf(k("view"), k("block"), k("auto"), k("auto")))))) &&
            has(NNProp.animationRangeStart, NNStyleValue.Lst(listOf(r("entry", 10.0), r("contain", 0.0)))) &&
            has(NNProp.animationRangeEnd, NNStyleValue.Lst(listOf(r("exit", 100.0), r("contain", 100.0)))) &&
            has(NNProp.viewTimelineName, k("--Card")) && has(NNProp.viewTimelineAxis, k("inline")) &&
            has(NNProp.viewTimelineInset, NNStyleValue.Lst(listOf(NNStyleValue.Num(5.0), NNStyleValue.Num(5.0)))) &&
            has(NNProp.timelineScope, NNStyleValue.Lst(listOf(k("--Card"))))) { "inline view timeline declarations: $inline" }
    }
    // keyframe selectors with timeline range names (view-timelines fix round; Chrome 158's computedOffset values,
    //): a subject at 1000 px, 100 high, in a 778 px scrollport: their
    // places in the animation's range (outside 0…1 under `contain`), a scroll timeline's whole range for any name; the
    // track main samples at them (no implicit 0 % / 100 % when a stop lies past them: 0.1139 at the range start); a clock
    // ignores them. MAIN: the converter's offset was an object, the runtimes dropped those keyframes (no animation).
    run {
        val p = dev.nextnative.dom.NNScrollTimeline
        val g = dev.nextnative.dom.NNViewGeometry(1000.0, 100.0, 778.0, 0.0, 0.0)
        fun r(name: String, pc: Double) = NNStyleValue.Lst(listOf(NNStyleValue.Keyword(name), NNStyleValue.Percent(pc)))
        fun k(n: String, f: Double, a: NNStyleValue?, b: NNStyleValue?, at: dev.nextnative.dom.NNViewGeometry? = g) =
            p.keyframeOffset(n, f, 3000.0, a, b, at)?.let { Math.round(it * 100000) / 100000.0 }
        val placed = listOf(k("entry", 0.0, r("contain", 0.0), r("contain", 100.0)), k("exit", 1.0, r("contain", 0.0), r("contain", 100.0)),
            k("entry", 0.5, null, null), k("entry", 0.0, r("entry", 50.0), r("cover", 100.0)), k("cover", 0.1, null, null), k("exit", 0.0, null, null),
            k("entry", 0.5, null, null, null))
        check(placed == listOf(-0.14749, 1.14749, 0.05695, -0.06039, 0.1, 0.8861, 0.5)) { "named keyframe places: $placed" }
        val kt = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [], "tags": {},
          "classes": {"io": [[1, "", {"animationName": ["kio"], "animationDuration": [0], "animationTimingFunction": ["linear"], "animationFillMode": ["both"],
                        "animationTimeline": [["view", "block", "auto", "auto"]], "animationRangeStart": [["contain", "0%"]], "animationRangeEnd": [["contain", "100%"]]}]],
                      "clock": [[2, "", {"animationName": ["kio"], "animationDuration": [1], "animationTimingFunction": ["linear"], "animationFillMode": ["both"]}]]},
          "keyframes": {"kio": [[0.5, {"transform": {"${'$'}css": "translateX(10px)"}}], [["entry", 0], {"opacity": 0}], [["exit", 1], {"opacity": 1}]]}}""".toByteArray())
        val frames = kt.keyframes["kio"]
        check(frames?.map { it.range } == listOf(null, "entry", "exit") && frames[2].offset == 1.0) { "named keyframes decoded: $frames" }
        fun kCss(cls: String) = NNStyleResolver.compute(kt.rules("div", cls), table = kt, env = env, node = Node(emptyMap()), parent = NNComputedStyle.initial)
        val io = NNAnimations.keyframes(kCss("io"), kt, 50f, 100f, 1f, false, null) { _, a, b -> dev.nextnative.dom.NNScrollTimeline(null, true, a, b, Any()) }
        val fade = io?.tracks?.firstOrNull { it.kind == NNTrack.OPACITY }
        val st = fade?.stops
        check(st != null && st.placed == null) { "a track with named stops is left for main to sample: $st" }
        NNAnimations.resample(fade!!, st!!.places { n, f -> p.keyframeOffset(n, f, 3000.0, r("contain", 0.0), r("contain", 100.0), g) })
        check(near(fade.samples[0], 0.1139, 1e-3) && near(fade.samples[fade.count], 0.8861, 1e-3) && near(fade.samples[fade.count / 2], 0.5, 1e-3)) {
            "named stops outside 0…1 sampled (Chrome: 0.1139 / 0.8861 at the range's ends): ${fade.samples[0]} ${fade.samples[fade.count]}"
        }
        val clock = NNAnimations.keyframes(kCss("clock"), kt, 50f, 100f, 1f, false)
        check(clock?.tracks?.map { it.kind } == listOf(NNTrack.TRANSFORM) && clock.tracks[0].stops == null) { "a clock ignores named keyframes: ${clock?.tracks?.map { it.kind }}" }
    }
    println("animations: $checked checks, ${failures.size} failures")
    for (f in failures) println("FAIL: $f")
    if (failures.isNotEmpty()) exitProcess(1)
}

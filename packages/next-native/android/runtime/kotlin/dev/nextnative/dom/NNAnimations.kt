// CSS animations and transitions, decided on nn-core: the twin of ios/Runtime/DOM/NNAnimations.swift. Main only plays
// what this samples (render/NNAnimator), so no JS and no layout runs per frame.
//
// Animations: each @keyframes animation is sampled at 60 Hz per property (transform, opacity, background color and position), with
// per-keyframe easing and per-function transform interpolation as CSS defines them (rotate(0) → rotate(360deg) turns
// once); keyframe values read the element's custom properties (tw-animate-css: `opacity: var(--tw-enter-opacity,1)`
// with `fade-in-0` on the element). Iterations, direction, delay, fill mode and play state are main's (the samples
// cover one iteration). Each surviving occurrence of a name keeps its clock across list edits;
// other changes (box size, vars, the element's own transform, `animation-play-state`) rebuild it on the same clock.
// A new animation's clock starts with the frame that first shows it (main stamps it), like the web's start time at
// its first painted frame; a Motion shim list (`--nn-motion-epoch`) replacing another of the shim's starts at the old
// one's offset from the shim's clock instead (NNAnimationSet.continueShimClock). `holdsEnd` keeps a finite animation's last frame until the element goes (a closing
// overlay part waits for its exit before JS unmounts it: NNOverlays).
//
// Scroll-driven animations (Scroll-driven Animations 1): an animation whose `animation-timeline` is `scroll()`, `view()`
// or a named `scroll-timeline` / `view-timeline` carries its scroller (NNScrollTimeline: the box, resolved on nn-core
// by NNDocument.scrollTimeline; null for the page) and a view timeline's subject, and main plays it at the scroller's
// progress instead of the clock (render/NNAnimator.scrolled, from the scrollers' onScrollChanged and the window's
// layout callback), with no JS: a view timeline from its subject's layout position (no transforms; a sticky subject's
// earliest / latest qualifying offsets) against the scrollport and its insets. `animation-range` in px, % of the
// timeline or a named range (`entry 10%`); outside it the fill mode decides; a scroller that cannot scroll, `none` or an
// unknown name: no effect. iOS twin: DOM/NNAnimations.swift.
//
// Transitions (CSS Transitions 1 §3): when a flush changes a transitioned property of a box that was on screen (the
// style of its last transaction is the before-change style), a transition starts at that moment (System.nanoTime, the
// Choreographer's clock) from the before-change value, or from the running transition's current value: a reversal to
// where the running one started is shortened as browsers do (the reversing shortening factor), another end value
// starts afresh from the current value, and an end value equal to the current one, or a style without the
// transition, cancels it (the new value shows at once). Transitioned: opacity, transform (translate, rotate, scale,
// transform, transform-origin), background-color and border colors (in Oklab), the iOS set; one duration, delay and easing for
// all of them (the converter's `transition`). Layout properties (width, height, padding, inset…) are not
// transitioned, on either platform: they change at once.
//
// Pure Kotlin (no android.*): the JVM harness tests it (android/tests/kotlin/AnimationTests.kt).

package dev.nextnative.dom

import dev.nextnative.style.NNMatrix4
import dev.nextnative.style.NNStyleResolver
import dev.nextnative.style.NNTransform3D

import dev.nextnative.style.NNColor
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNCSSText
import dev.nextnative.style.NNDecl
import dev.nextnative.style.NNKeyframe
import dev.nextnative.style.NNMaterial
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import dev.nextnative.style.NNTimingFunction
import dev.nextnative.style.clippedToSRGB
import dev.nextnative.style.mixed
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.sin
import kotlin.math.tan

/** One CSS animation's or transition's clock (main plays it; immutable but for the start, which main stamps). */
class NNTimeline(
    @JvmField val durationMs: Double,
    @JvmField val delayMs: Double,
    /** Infinity for `infinite`. */
    @JvmField val iterations: Double,
    /** normal, reverse, alternate, alternate-reverse */
    @JvmField val direction: String,
    /** none, forwards, backwards, both */
    @JvmField val fill: String,
    @JvmField val paused: Boolean,
    startNanos: Long,
    /** A scroll-driven animation's scroller and range (null: the clock's). */
    @JvmField val scroll: NNScrollTimeline? = null,
) {
    /** System.nanoTime of its start (before the delay); -1 until main stamps a keyframe animation with the frame that
     *  first shows it. A transition's is its style change. Main writes it, nn-core reads it (NNOverlays' wait). */
    @Volatile @JvmField var startNanos: Long = startNanos
    /** Main: the elapsed time a paused animation holds (ms; NaN while it runs). */
    @JvmField var heldMs: Double = Double.NaN

    val fillsBackwards: Boolean get() = fill == "backwards" || fill == "both"
    val fillsForwards: Boolean get() = fill == "forwards" || fill == "both"

    /** When it ends (ns), null while not started, paused or infinite. */
    fun endNanos(): Long? {
        val s = startNanos
        if (s < 0 || paused || iterations.isInfinite()) return null
        return s + ((maxOf(delayMs, 0.0) + durationMs * iterations) * 1e6).toLong()
    }
}

/** One animated property over one iteration: `count + 1` samples of `stride` floats (transform: android.graphics.Matrix
 *  values in the view's px; opacity: one; background: premultiplied r, g, b, a; border: that per side, top first).
 *  `stepped`: a steps() easing, played sample by sample (no blending between them); `held`: per sample, the same for
 *  the stretch to the next one only (a keyframe interval with steps() among smooth ones). */
class NNTrack(@JvmField val kind: Int, @JvmField val samples: FloatArray, @JvmField val count: Int, @JvmField val timeline: NNTimeline,
              @JvmField val stepped: Boolean = false, @JvmField val held: BooleanArray? = null,
              /** Keyframes with a timeline range name (`entry 20%`): main samples them once it knows their places. */
              @JvmField val stops: NNTrackStops? = null) {
    companion object {
        const val TRANSFORM = 0
        const val OPACITY = 1
        const val BACKGROUND = 2
        const val BORDER = 3
        const val KINDS = 4
        const val BACKGROUND_POSITION = 4 // keyframes only, outside the transition KINDS
        @JvmField val STRIDE = intArrayOf(9, 1, 4, 16, 4)
        /** In an op's transitions: stop the running one (the new value shows at once). */
        @JvmField val CANCEL = NNTrack(-1, FloatArray(0), 0, NNTimeline(0.0, 0.0, 1.0, "normal", "none", false, 0))
    }
}

/** A scroll-driven track's keyframe stops when some name a timeline range (`entry 20%`, Scroll-driven Animations 1
 *  §4.4.2): their places on the view timeline depend on the subject's and its scrollport's sizes, which main reads, so
 *  main samples the track (NNAnimator.place: first, and again when they move). iOS builds its animation again instead
 *  (NNBoxAnimations.placedOffsets). */
class NNTrackStops internal constructor(internal val stops: List<NNAnimations.Stop>, internal val own: NNAnimations.Value,
                                        internal val timing: NNTimingFunction) {
    /** Main: the places the samples were made for (null: none yet). */
    @JvmField var placed: DoubleArray? = null
    /** The places of the named stops, in order, from `place(range, fraction)` (NaN: none, the stop is left out). */
    fun places(place: (String, Double) -> Double?): DoubleArray =
        stops.mapNotNull { st -> st.range?.let { place(it, st.offset) ?: Double.NaN } }.toDoubleArray()
}

/** A scroll-driven animation's timeline: the overflow box (an NNBox: main plays its view's scroll offset; null: the
 *  page) whose scroll view it follows, its axis, and the part of the timeline it plays over (`normal`, px, %, a named
 *  range); a view timeline's subject (an NNElement: main reads its box's view) and its insets (px or %; `auto`
 *  resolved to the scroller's scroll-padding). Resolved by NNDocument.scrollTimeline. */
class NNScrollTimeline(@JvmField val scroller: Any?, @JvmField val vertical: Boolean, @JvmField val start: NNStyleValue?, @JvmField val end: NNStyleValue?,
                       @JvmField val subject: Any? = null, @JvmField val insetStart: NNStyleValue? = null, @JvmField val insetEnd: NNStyleValue? = null) {
    override fun toString() = "${scroller?.let { System.identityHashCode(it) } ?: "page"} $vertical $start $end" +
        (subject?.let { " view ${System.identityHashCode(it)} $insetStart $insetEnd" } ?: "")

    companion object {
        /** The progress at `offset` of a scroll range `range` long (px) between the range start and end; null when it
         *  cannot scroll (an inactive timeline). The timeline: the scroll range, or a view timeline's cover range (`view`:
         *  its subject's geometry). Range edges: `normal` (the timeline's ends), px from the timeline's start, % of it, a
         *  named range and an offset in it (`cover`, `contain`, `entry`, `exit`, `entry-crossing`, `exit-crossing`,
         *  `scroll`: §3.1; on a scroll timeline every name is its whole range). Its end is after the animation (just over
         *  1: no effect without a fill), unless the timeline is at its own end there (Web Animations 2's progress timeline
         *  boundary, as Chrome 157: the end keyframe). iOS twin: NNBoxAnimations.progress(offset:range:view:start:end:). */
        fun progress(offset: Double, rawRange: Double, start: NNStyleValue?, end: NNStyleValue?, g: NNViewGeometry? = null): Double? {
            val t = attachment(rawRange, start, end, g) ?: return null
            val o = offset.coerceIn(0.0, t.range)
            if (t.b <= t.a) return if (o < t.a) -1.0 else 2.0
            val p = (o - t.a) / (t.b - t.a)
            return if (p >= 1 && o < t.hi) maxOf(p, Math.nextUp(1.0)) else p
        }

        /** A keyframe selector's place with a timeline range name (`entry 20%`: `range` "entry", `fraction` 0.2) in the
         *  animation's range (0…1; outside it before / after), as [progress] places the scroll offsets (Scroll-driven
         *  Animations 1 §4.4.2; on a scroll timeline a name is its whole range, as Chrome 158: data/chrome-edge3.json).
         *  null: inactive, or an empty range. iOS twin: NNBoxAnimations.keyframeOffset. */
        fun keyframeOffset(range: String, fraction: Double, rawRange: Double, start: NNStyleValue?, end: NNStyleValue?, g: NNViewGeometry? = null): Double? {
            val t = attachment(rawRange, start, end, g) ?: return null
            if (t.b <= t.a) return null
            val r = t.named(range)
            return (r[0] + (r[1] - r[0]) * fraction - t.a) / (t.b - t.a)
        }

        private class Attachment(val a: Double, val b: Double, val hi: Double, val range: Double, val named: (String) -> DoubleArray)

        /** The animation's range on its timeline in scroll offsets (`a`…`b`), the timeline's end (`hi`), the scroll
         *  range and the named ranges; null when it cannot scroll (an inactive timeline). See [progress]. */
        private fun attachment(rawRange: Double, start: NNStyleValue?, end: NNStyleValue?, g: NNViewGeometry?): Attachment? {
            // a scroll timeline whose scroller cannot scroll is inactive; a view timeline is not (Chrome 158)
            if (rawRange <= 0.5 && g == null) return null
            val range = maxOf(rawRange, 0.0)
            var named: (String) -> DoubleArray = { doubleArrayOf(0.0, range) }
            var lo = 0.0
            var hi = range
            if (g != null) {
                // where the subject's edge (`k` past its start) meets the scroll offset plus `c`: the earliest or latest
                // such offset (a sticky subject can stay there over a range of offsets)
                fun meet(k: Double, c: Double, latest: Boolean): Double {
                    val plain = g.start + k - c
                    if (!g.sticky) return plain
                    fun f(o: Double) = g.start + NNViewGeometry.shift(g.start, g.start + g.size, o, o + g.port, g.stickyLo, g.stickyHi, g.limitLo, g.limitHi) + k - o - c
                    val span = Math.abs(g.start - g.limitLo) + Math.abs(g.limitHi - g.start - g.size) + g.port + g.size + 1
                    var a = plain - span
                    var b = plain + span
                    repeat(64) { val m = (a + b) / 2; if (if (latest) f(m) >= 0 else f(m) > 0) a = m else b = m }
                    return if (latest) a else b
                }
                val ps = g.insetStart
                val pe = g.port - g.insetEnd
                val cover = doubleArrayOf(meet(0.0, pe, true), meet(g.size, ps, false))
                val first = doubleArrayOf(meet(0.0, ps, false), meet(g.size, pe, false))
                val last = doubleArrayOf(meet(0.0, ps, true), meet(g.size, pe, true))
                val contain = doubleArrayOf(minOf(first[0], first[1]), maxOf(last[0], last[1]))
                if (cover[1] <= cover[0]) return null
                lo = cover[0]
                hi = cover[1]
                named = { name ->
                    when (name) {
                        "contain" -> contain
                        "entry" -> doubleArrayOf(cover[0], contain[0])
                        "exit" -> doubleArrayOf(contain[1], cover[1])
                        "entry-crossing" -> doubleArrayOf(cover[0], first[1])
                        "exit-crossing" -> doubleArrayOf(last[0], cover[1])
                        "scroll" -> doubleArrayOf(0.0, range)
                        else -> cover
                    }
                }
            }
            fun at(v: NNStyleValue?, normal: Double, a: Double, b: Double): Double = when {
                v is NNStyleValue.Num -> a + v.value
                v is NNStyleValue.Percent -> a + (b - a) * v.value / 100
                v is NNStyleValue.Lst && v.items.size == 2 -> {
                    val k = v.items[0].keyword
                    if (k != null) { val r = named(k); at(v.items[1], r[0], r[0], r[1]) } // `entry 10%`
                    else at(v.items[0], a, a, b) + at(v.items[1], a, a, b) - a // calc(% + px)
                }
                else -> normal
            }
            return Attachment(at(start, lo, lo, hi), at(end, hi, lo, hi), hi, range, named)
        }
    }
}

/** A view progress timeline's subject in its scroller's content on the timeline's axis (CSS px): its layout position
 *  and size, the scrollport's size and the visibility range's insets (Scroll-driven Animations 1 §3.1); a sticky
 *  subject's `top` / `bottom` (or `left` / `right`) and its containing block's content edges. iOS twin: NNViewGeometry. */
class NNViewGeometry(@JvmField val start: Double, @JvmField val size: Double, @JvmField val port: Double, @JvmField val insetStart: Double,
                     @JvmField val insetEnd: Double, @JvmField val sticky: Boolean = false, @JvmField val stickyLo: Double? = null,
                     @JvmField val stickyHi: Double? = null, @JvmField val limitLo: Double = 0.0, @JvmField val limitHi: Double = 0.0) {
    companion object {
        /** A sticky box's shift on one axis (NNPositioning.stickyShift in doubles). */
        fun shift(lo: Double, hi: Double, portLo: Double, portHi: Double, insetLo: Double?, insetHi: Double?, limitLo: Double, limitHi: Double): Double {
            if (insetLo != null && lo < portLo + insetLo) return maxOf(minOf(portLo + insetLo - lo, limitHi - hi), 0.0)
            if (insetHi != null && hi > portHi - insetHi) return minOf(maxOf(portHi - insetHi - hi, limitLo - lo), 0.0)
            return 0.0
        }
    }
}

/** A box's keyframe animations: one timeline per animation name (the clocks main keeps across rebuilds). */
class NNAnimationSet(
    /** What the samples depend on: equal keys = the same animations. */
    @JvmField val key: String,
    @JvmField val names: List<String>,
    @JvmField val timelines: List<NNTimeline>,
    @JvmField val tracks: List<NNTrack>,
    /** The Motion shim's clock its delays count from (`--nn-motion-epoch`, System.nanoTime's base), -1 for others. */
    @JvmField val epochNanos: Long = -1,
) {
    /** Bit per NNTrack kind animated. */
    @JvmField val kinds: Int = tracks.fold(0) { k, t -> k or (1 shl t.kind) }
    @JvmField val hasScrollTimeline: Boolean = timelines.any { it.scroll != null }
    fun sameAs(other: NNAnimationSet?) = other != null && other.key == key
    /** A Motion shim list replacing another of the shim's (other names): its clocks start at the offset between the
     *  shim's clock and main's the old one had (NNAnimator.carryClocks); false when that does not apply. */
    fun continueShimClock(old: NNAnimationSet?): Boolean {
        if (old == null || old.names == names || old.epochNanos < 0 || epochNanos < 0) return false
        val lag = old.timelines.firstOrNull { it.startNanos >= 0 }?.let { it.startNanos - old.epochNanos } ?: return true
        for (t in timelines) t.startNanos = epochNanos + lag
        return true
    }
}

/** When each of a box's animation names was first applied (System.nanoTime of that sync), and the elapsed time a
 *  paused one holds: the clocks NNAnimations.stackingUntil reads (the Swift twin's NNStackingClock). */
class NNStackingClock {
    var names: List<String> = emptyList()
    var seen = LongArray(0)
    var held = arrayOfNulls<Long>(0)
}

/** A box's transitions (nn-core): the running one per kind. */
class NNBoxTransitions {
    internal class Running(
        val from: NNAnimations.Value, val to: NNAnimations.Value, val reversingStart: NNAnimations.Value, val shortening: Double,
        private var start: Long, val delayMs: Double, val durationMs: Double, val timing: NNTimingFunction, val track: NNTrack,
        /** The before-change style `from` came from (null: a running transition's value): a resize resolves it again. */
        val fromStyle: NNComputedStyle? = null,
    ) {
        /** Its clock's start: the style change, or, for one from a starting style, the frame that first shows it (main
         *  stamps the track's timeline; -1 until then: not started, not ended). Read through the timeline's volatile
         *  only until stamped: an ordinary transition reads its own field. */
        val startNanos: Long get() = if (start >= 0) start else track.timeline.startNanos.also { start = it }
        fun ended(now: Long) = startNanos.let { it >= 0 && now >= it + ((delayMs + durationMs) * 1e6).toLong() }
        /** Output progress (its easing applied) at `now`; before its delay ends, 0. */
        fun progress(now: Long): Double {
            val start = startNanos
            val local = (if (start < 0) -delayMs else (now - start) / 1e6 - delayMs) / durationMs
            return if (durationMs <= 0) (if (local >= 0) 1.0 else 0.0) else timing(local.coerceIn(0.0, 1.0))
        }
    }
    internal val running = arrayOfNulls<Running>(NNTrack.KINDS)

    /** Whether none runs at `now`. */
    fun idle(now: Long): Boolean = running.all { it == null || it.ended(now) }

    /** When the last running transition ends (ns), null if none runs. */
    fun endNanos(now: Long): Long? = running.filterNotNull().filter { !it.ended(now) }
        .maxOfOrNull { (it.startNanos.takeIf { s -> s >= 0 } ?: now) + ((it.delayMs + it.durationMs) * 1e6).toLong() }
}

object NNAnimations {
    // Match by name and occurrence, as in NNAnimationEnds.clock. A new copy gets its own clock.
    internal fun previousSlots(old: List<String>, names: List<String>): IntArray {
        val slots = HashMap<String, ArrayDeque<Int>>()
        for (i in old.indices) slots.getOrPut(old[i]) { ArrayDeque() }.add(i)
        return IntArray(names.size) { slots[names[it]]?.removeFirstOrNull() ?: -1 }
    }

    // MARK: - Values

    /** A transform resolved to px: the individual properties, the function list, the origin. */
    class Transform(
        val translate: FloatArray? = null,
        val rotate: Float? = null,
        val scale: FloatArray? = null,
        val functions: List<Pair<String, FloatArray>> = emptyList(),
        val ox: Float = 0f,
        val oy: Float = 0f,
        /** The parent's perspective and 3D context (NNTransform.context, in px), null for none. */
        val context: NNTransform3D.Context? = null,
        val oz: Float = 0f,
    ) {
        override fun equals(other: Any?): Boolean {
            if (other !is Transform) return false
            if (context != other.context || oz != other.oz) return false
            fun eq(a: FloatArray?, b: FloatArray?) = (a == null && b == null) || (a != null && b != null && a.size == b.size && a.indices.all { abs(a[it] - b[it]) < 1e-3f })
            return eq(translate, other.translate) && (rotate ?: 0f) == (other.rotate ?: 0f) && eq(scale, other.scale) &&
                functions.size == other.functions.size && functions.indices.all { functions[it].first == other.functions[it].first && eq(functions[it].second, other.functions[it].second) } &&
                abs(ox - other.ox) < 1e-3f && abs(oy - other.oy) < 1e-3f
        }
        override fun hashCode() = functions.size
    }

    sealed class Value {
        class Tf(val t: Transform) : Value() {
            override fun equals(other: Any?) = other is Tf && other.t == t
            override fun hashCode() = t.hashCode()
        }
        class Num(val n: Double) : Value() {
            override fun equals(other: Any?) = other is Num && abs(other.n - n) < 1e-6
            override fun hashCode() = 0
        }
        /** Change from the underlying background-position: x %, x px, y %, y px (px in the view). */
        class Shift(val p: FloatArray) : Value()
        /** Colors (one: a background; four: border sides), interpolated in Oklab with premultiplied alpha, as CSS Color 4
         *  interpolates the modern colors Tailwind 4 writes (oklch()). */
        class Colors(val c: Array<NNColor>) : Value() {
            override fun equals(other: Any?) = other is Colors && other.c.size == c.size && c.indices.all { same(c[it], other.c[it]) }
            override fun hashCode() = c.size
            private fun same(x: NNColor, y: NNColor) = (x.a == 0.0 && y.a == 0.0) ||
                (abs(x.r - y.r) < 1e-4 && abs(x.g - y.g) < 1e-4 && abs(x.b - y.b) < 1e-4 && abs(x.a - y.a) < 1e-4 && x.displayP3 == y.displayP3)
        }
    }

    /** Premultiplied sRGB components of a color (wide-gamut ones clipped to sRGB, as the views draw them). */
    private fun premultiplied(c: NNColor, out: FloatArray, at: Int) {
        val s = if (c.displayP3) c.clippedToSRGB else c
        val a = s.a.coerceIn(0.0, 1.0).toFloat()
        out[at] = s.r.coerceIn(0.0, 1.0).toFloat() * a
        out[at + 1] = s.g.coerceIn(0.0, 1.0).toFloat() * a
        out[at + 2] = s.b.coerceIn(0.0, 1.0).toFloat() * a
        out[at + 3] = a
    }

    /** Back to ARGB. */
    fun argb(c: FloatArray, at: Int): Int {
        val a = c[at + 3].coerceIn(0f, 1f)
        if (a <= 0f) return 0
        fun ch(v: Float) = Math.round((v / a).coerceIn(0f, 1f) * 255)
        return (Math.round(a * 255) shl 24) or (ch(c[at]) shl 16) or (ch(c[at + 1]) shl 8) or ch(c[at + 2])
    }

    private fun length(v: NNStyleValue, basis: Float, d: Float): Float = when (v) {
        is NNStyleValue.Num -> v.value.toFloat() * d
        is NNStyleValue.Percent -> v.value.toFloat() / 100 * basis
        is NNStyleValue.Lst -> v.items.fold(0f) { s, p -> s + length(p, basis, d) } // calc(100% + 4px), kept as a sum
        else -> 0f
    }

    /** The transform of a style at a box of `w`×`h` px (`d`: px per CSS px). */
    fun transform(s: NNComputedStyle, w: Float, h: Float, d: Float, context: NNTransform3D.Context? = null): Transform {
        val st = MutableTransform()
        for (p in TRANSFORM_PROPS) apply(p, s[p], st, w, h, d)
        val origin = s[NNProp.transformOrigin].list ?: emptyList()
        st.ox = if (origin.size >= 2) length(origin[0], w, d) else w / 2
        st.oy = if (origin.size >= 2) length(origin[1], h, d) else h / 2
        st.oz = if (origin.size > 2) length(origin[2], 0f, d) else 0f
        st.context = context?.let { NNTransform3D.contextPx(it, d.toDouble()) }
        return st.frozen()
    }

    private class MutableTransform(var translate: FloatArray? = null, var rotate: Float? = null, var scale: FloatArray? = null,
                                   var functions: List<Pair<String, FloatArray>> = emptyList(), var ox: Float = 0f, var oy: Float = 0f,
                                   var context: NNTransform3D.Context? = null, var oz: Float = 0f) {
        fun frozen() = Transform(translate, rotate, scale, functions, ox, oy, context, oz)
    }

    private val TRANSFORM_PROPS = listOf(NNProp.translate, NNProp.rotate, NNProp.scale, NNProp.transform)

    private fun apply(p: NNProp, v: NNStyleValue, st: MutableTransform, w: Float, h: Float, d: Float) {
        when (p) {
            NNProp.translate -> {
                val l = v.list
                st.translate = if (l != null && l.size == 2) floatArrayOf(length(l[0], w, d), length(l[1], h, d)) else null
            }
            NNProp.rotate -> st.rotate = v.number?.toFloat()
            NNProp.scale -> {
                val l = v.list
                st.scale = if (l != null && l.size >= 2) floatArrayOf((l[0].number ?: 1.0).toFloat(), (l[1].number ?: 1.0).toFloat()) else null // (z: the static matrix's)
            }
            NNProp.transform -> st.functions = (v.list ?: emptyList()).mapNotNull { fn ->
                val parts = fn.list ?: return@mapNotNull null
                val name = parts.firstOrNull()?.keyword ?: return@mapNotNull null
                val args = parts.drop(1).mapIndexed { i, a ->
                    if (name == "translate" || name == "translate3d") length(a, if (i == 0) w else if (i == 1) h else 0f, d)
                    else if (name == "matrix" && i >= 4 || name == "perspective") (a.number ?: 0.0).toFloat() * d
                    else if (name == "matrix3d" && i in 12..14) (a.number ?: 0.0).toFloat() * d // column-major: the translation
                    else if (name == "matrix3d" && (i == 3 || i == 7 || i == 11)) (a.number ?: 0.0).toFloat() / d // the perspective row
                    else (a.number ?: 0.0).toFloat()
                }.toFloatArray()
                name to args
            }
            else -> {}
        }
    }

    /** A 2D affine matrix as android.graphics.Matrix values: x' = a x + c y + tx, y' = b x + d y + ty. */
    private class Affine(var a: Float = 1f, var b: Float = 0f, var c: Float = 0f, var d: Float = 1f, var tx: Float = 0f, var ty: Float = 0f) {
        /** this = this · o (o applies to points first). */
        fun pre(o: Affine): Affine {
            val na = a * o.a + c * o.b
            val nb = b * o.a + d * o.b
            val nc = a * o.c + c * o.d
            val nd = b * o.c + d * o.d
            val ntx = a * o.tx + c * o.ty + tx
            val nty = b * o.tx + d * o.ty + ty
            a = na; b = nb; c = nc; d = nd; tx = ntx; ty = nty
            return this
        }
        fun into(out: FloatArray, at: Int) {
            out[at] = a; out[at + 1] = c; out[at + 2] = tx; out[at + 3] = b; out[at + 4] = d; out[at + 5] = ty
            out[at + 6] = 0f; out[at + 7] = 0f; out[at + 8] = 1f
        }
        companion object {
            fun translate(x: Float, y: Float) = Affine(tx = x, ty = y)
            fun rotate(deg: Float): Affine {
                val r = Math.toRadians(deg.toDouble())
                val cs = cos(r).toFloat()
                val sn = sin(r).toFloat()
                return Affine(cs, sn, -sn, cs)
            }
            fun scale(x: Float, y: Float) = Affine(x, 0f, 0f, y)
        }
    }

    private fun function(name: String, n: FloatArray): Affine = when {
        name == "translate" && n.size == 2 -> Affine.translate(n[0], n[1])
        name == "rotate" && n.size == 1 -> Affine.rotate(n[0])
        name == "scale" && n.size == 2 -> Affine.scale(n[0], n[1])
        name == "skew" && n.size == 2 -> Affine(1f, tan(Math.toRadians(n[1].toDouble())).toFloat(), tan(Math.toRadians(n[0].toDouble())).toFloat(), 1f)
        name == "matrix" && n.size == 6 -> Affine(n[0], n[1], n[2], n[3], n[4], n[5])
        // 3D functions' 2D part (the decomposed interpolation of mismatched lists is 2D)
        name == "translate3d" && n.size == 3 -> Affine.translate(n[0], n[1])
        name == "scale3d" && n.size == 3 -> Affine.scale(n[0], n[1])
        else -> Affine()
    }

    /** The transform's matrix around its origin, as 9 Matrix values at `out[at]`. */
    fun matrix(t: Transform, out: FloatArray, at: Int) {
        if (t.context != null || t.oz != 0f || t.functions.any { it.first in FUNCTIONS_3D }) return matrix3D(t, out, at)
        val m = Affine()
        t.translate?.let { m.pre(Affine.translate(it[0], it[1])) }
        t.rotate?.let { m.pre(Affine.rotate(it)) }
        t.scale?.let { m.pre(Affine.scale(it[0], it[1])) }
        for ((name, n) in t.functions) m.pre(function(name, n))
        Affine.translate(t.ox, t.oy).pre(m).pre(Affine.translate(-t.ox, -t.oy)).into(out, at)
    }

    private val FUNCTIONS_3D = setOf("translate3d", "scale3d", "rotate3d", "perspective", "matrix3d")

    /** A transform with 3D functions or a 3D context (NNTransform, in px): its 4×4 matrix projected to the plane. */
    private fun matrix3D(t: Transform, out: FloatArray, at: Int) {
        var m = NNMatrix4.identity
        t.translate?.let { m = m * NNMatrix4.translate(it[0].toDouble(), it[1].toDouble()) }
        t.rotate?.let { m = m * NNMatrix4.rotate(0.0, 0.0, 1.0, it.toDouble()) }
        t.scale?.let { m = m * NNMatrix4.scale(it[0].toDouble(), it[1].toDouble()) }
        for ((name, n) in t.functions) {
            val v = n.map { it.toDouble() }
            m = m * when {
                name == "translate3d" && v.size == 3 -> NNMatrix4.translate(v[0], v[1], v[2])
                name == "scale3d" && v.size == 3 -> NNMatrix4.scale(v[0], v[1], v[2])
                name == "rotate3d" && v.size == 4 -> NNMatrix4.rotate(v[0], v[1], v[2], v[3])
                name == "perspective" && v.size == 1 -> NNMatrix4.perspective(v[0])
                name == "matrix3d" && v.size == 16 -> NNMatrix4(DoubleArray(16) { v[(it % 4) * 4 + it / 4] })
                else -> function(name, n).let { a -> NNMatrix4(doubleArrayOf(a.a.toDouble(), a.c.toDouble(), 0.0, a.tx.toDouble(),
                    a.b.toDouble(), a.d.toDouble(), 0.0, a.ty.toDouble(), 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0)) }
            }
        }
        val ox = t.ox.toDouble(); val oy = t.oy.toDouble(); val oz = t.oz.toDouble()
        val local = if (m.isIdentity) m else NNMatrix4.translate(ox, oy, oz) * m * NNMatrix4.translate(-ox, -oy, -oz)
        val p = (t.context?.let { NNTransform3D.project(local, it) } ?: local.projected).m
        out[at] = p[0].toFloat(); out[at + 1] = p[1].toFloat(); out[at + 2] = p[3].toFloat()
        out[at + 3] = p[4].toFloat(); out[at + 4] = p[5].toFloat(); out[at + 5] = p[7].toFloat()
        out[at + 6] = p[12].toFloat(); out[at + 7] = p[13].toFloat(); out[at + 8] = p[15].toFloat()
    }

    private fun identity(name: String): FloatArray = when (name) {
        "scale" -> floatArrayOf(1f, 1f)
        "matrix" -> floatArrayOf(1f, 0f, 0f, 1f, 0f, 0f)
        "rotate", "perspective" -> floatArrayOf(0f)
        "translate3d" -> floatArrayOf(0f, 0f, 0f)
        "scale3d" -> floatArrayOf(1f, 1f, 1f)
        "rotate3d" -> floatArrayOf(0f, 0f, 1f, 0f)
        "matrix3d" -> floatArrayOf(1f, 0f, 0f, 0f, 0f, 1f, 0f, 0f, 0f, 0f, 1f, 0f, 0f, 0f, 0f, 1f)
        else -> floatArrayOf(0f, 0f)
    }

    fun interpolate(a: Value, b: Value, u: Double): Value {
        val k = u.toFloat()
        fun mix(x: Float, y: Float) = x + (y - x) * k
        return when {
            a is Value.Num && b is Value.Num -> Value.Num(a.n + (b.n - a.n) * u)
            a is Value.Shift && b is Value.Shift -> Value.Shift(FloatArray(4) { mix(a.p[it], b.p[it]) })
            a is Value.Colors && b is Value.Colors && a.c.size == b.c.size -> {
                val w = u.coerceIn(0.0, 1.0)
                Value.Colors(Array(a.c.size) { a.c[it].mixed(b.c[it], 1 - w, "oklab") })
            }
            a is Value.Tf && b is Value.Tf -> {
                val x = a.t
                val y = b.t
                fun pair(p: FloatArray?, q: FloatArray?, id: Float) =
                    if (p == null && q == null) null else floatArrayOf(mix(p?.get(0) ?: id, q?.get(0) ?: id), mix(p?.get(1) ?: id, q?.get(1) ?: id))
                // same function types (a missing list counts as their identities): the arguments interpolate; other
                // lists interpolate as matrices, decomposed (CSS Transforms 2 §?: translate, rotate, scale, skew)
                val n = maxOf(x.functions.size, y.functions.size)
                val names = (0 until n).map { i -> if (i < x.functions.size) x.functions[i].first else y.functions[i].first }
                val compatible = (0 until n).all { i ->
                    (i >= x.functions.size || x.functions[i].first == names[i]) && (i >= y.functions.size || y.functions[i].first == names[i])
                }
                val functions = if (compatible) (0 until n).map { i ->
                    var p = if (i < x.functions.size) x.functions[i].second else identity(names[i])
                    var q = if (i < y.functions.size) y.functions[i].second else identity(names[i])
                    // a missing rotate3d is a zero rotation about the other's axis
                    if (names[i] == "rotate3d" && i >= x.functions.size && q.size == 4) p = floatArrayOf(q[0], q[1], q[2], 0f)
                    if (names[i] == "rotate3d" && i >= y.functions.size && p.size == 4) q = floatArrayOf(p[0], p[1], p[2], 0f)
                    names[i] to FloatArray(minOf(p.size, q.size)) { m -> mix(p[m], q[m]) }
                } else listOf("matrix" to decomposedMix(x.functions, y.functions, k))
                Value.Tf(Transform(pair(x.translate, y.translate, 0f), if (x.rotate != null || y.rotate != null) mix(x.rotate ?: 0f, y.rotate ?: 0f) else null,
                    pair(x.scale, y.scale, 1f), functions, mix(x.ox, y.ox), mix(x.oy, y.oy), x.context ?: y.context, mix(x.oz, y.oz)))
            }
            else -> if (u < 0.5) a else b
        }
    }

    /** Two function lists' matrices interpolated through their 2D decompositions (CSS Transforms 1, the 2D "unmatrix":
     *  translation, scale, angle and the rest of the 2×2 part), as `matrix()` arguments. */
    private fun decomposedMix(p: List<Pair<String, FloatArray>>, q: List<Pair<String, FloatArray>>, k: Float): FloatArray {
        fun of(l: List<Pair<String, FloatArray>>): FloatArray {
            val m = Affine()
            for ((name, n) in l) m.pre(function(name, n))
            var r0x = m.a; var r0y = m.b; var r1x = m.c; var r1y = m.d
            var sx = hypot(r0x, r0y)
            var sy = hypot(r1x, r1y)
            if (r0x * r1y - r0y * r1x < 0) { if (r0x < r1y) sx = -sx else sy = -sy } // one axis flipped
            if (sx != 0f) { r0x /= sx; r0y /= sx }
            if (sy != 0f) { r1x /= sy; r1y /= sy }
            val angle = atan2(r0y.toDouble(), r0x.toDouble()).toFloat()
            if (angle != 0f) { // rotate(-angle)
                val sn = -r0y; val cs = r0x
                val m11 = r0x; val m12 = r0y; val m21 = r1x; val m22 = r1y
                r0x = cs * m11 + sn * m21; r0y = cs * m12 + sn * m22
                r1x = -sn * m11 + cs * m21; r1y = -sn * m12 + cs * m22
            }
            return floatArrayOf(m.tx, m.ty, sx, sy, Math.toDegrees(angle.toDouble()).toFloat(), r0x, r0y, r1x, r1y)
        }
        val a = of(p)
        val b = of(q)
        if ((a[2] < 0 && b[3] < 0) || (a[3] < 0 && b[2] < 0)) { a[2] = -a[2]; a[3] = -a[3]; a[4] += if (a[4] < 0) 180f else -180f }
        if (a[4] == 0f) a[4] = 360f
        if (b[4] == 0f) b[4] = 360f
        if (abs(a[4] - b[4]) > 180) { if (a[4] > b[4]) a[4] -= 360f else b[4] -= 360f } // not the long way round
        val v = FloatArray(9) { a[it] + (b[it] - a[it]) * k }
        val m = Affine.translate(v[0], v[1]).pre(Affine.rotate(v[4])).pre(Affine(v[5], v[6], v[7], v[8])).pre(Affine.scale(v[2], v[3]))
        return floatArrayOf(m.a, m.b, m.c, m.d, m.tx, m.ty)
    }

    private fun sampleInto(v: Value, out: FloatArray, at: Int) {
        when (v) {
            is Value.Tf -> matrix(v.t, out, at)
            is Value.Num -> out[at] = v.n.toFloat()
            is Value.Shift -> v.p.copyInto(out, at)
            is Value.Colors -> for (i in v.c.indices) premultiplied(v.c[i], out, at + i * 4)
        }
    }

    // MARK: - Keyframe animations

    /** Shift of one axis in px. Fold repeats into (-period, 0] so one extra tile covers the far edge.
     *  A negative period means no repeat, zero means space has enough tiles to ignore position. */
    fun backgroundOffset(shift: FloatArray?, at: Int, slack: Float, period: Float): Float {
        if (shift == null || period == 0f) return 0f
        val v = slack * shift[at] / 100 + shift[at + 1]
        return if (period < 0) v else v - ceil(v / period) * period
    }

    private class Spec(val name: String, val duration: Double, val timing: NNTimingFunction, val delay: Double, val iterations: Double,
                       val direction: String, val fill: String, val paused: Boolean,
                       /** A scroll timeline (`["scroll", scroller, axis]` or a name), null for time; its range. */
                       val timeline: NNStyleValue? = null, val rangeStart: NNStyleValue? = null, val rangeEnd: NNStyleValue? = null) {
        override fun toString() = "$name $duration $timing $delay $iterations $direction $fill $paused" + (timeline?.let { " $it $rangeStart $rangeEnd" } ?: "")
    }

    /** The animation longhands zipped by index (shorter lists repeat, as in CSS). */
    private fun specs(s: NNComputedStyle): List<Spec> {
        val names = s[NNProp.animationName].list ?: return emptyList()
        fun at(p: NNProp, i: Int): NNStyleValue? = s[p].list?.let { if (it.isEmpty()) null else it[i % it.size] }
        return names.mapIndexedNotNull { i, n ->
            val name = n.keyword ?: return@mapIndexedNotNull null
            if (name == "none") return@mapIndexedNotNull null
            // a scroll timeline ignores the duration (`auto`: its whole range); `none`: no timeline, no effect
            val tl = at(NNProp.animationTimeline, i)
            if (tl?.keyword == "none") return@mapIndexedNotNull null
            val scroll = if (tl == null || tl.keyword == "auto") null else tl
            val duration = at(NNProp.animationDuration, i)?.number ?: return@mapIndexedNotNull null
            if (duration <= 0 && scroll == null) return@mapIndexedNotNull null
            val count = at(NNProp.animationIterationCount, i)
            Spec(name, duration, NNTimingFunction.from(at(NNProp.animationTimingFunction, i)), at(NNProp.animationDelay, i)?.number ?: 0.0,
                if (count?.keyword == "infinite") Double.POSITIVE_INFINITY else count?.number ?: 1.0,
                at(NNProp.animationDirection, i)?.keyword ?: "normal", at(NNProp.animationFillMode, i)?.keyword ?: "none",
                at(NNProp.animationPlayState, i)?.keyword == "paused",
                scroll, scroll?.let { at(NNProp.animationRangeStart, i) }, scroll?.let { at(NNProp.animationRangeEnd, i) })
        }
    }

    /** A keyframe stop of one property; `range`: a timeline range name, `offset` the fraction of it (`entry 20%`). */
    internal class Stop(val offset: Double, val value: Value, val easing: NNTimingFunction, val range: String? = null)

    /** One property's stops as `count + 1` samples (`held`: the ones a steps() interval holds to the next), with implicit
     *  0 % / 100 % stops of the box's own value where no stop is at or past them (Scroll-driven Animations 1 §4.4.2:
     *  named stops can lie outside 0…1). `placed`: the named stops' places, in order (NaN or none: left out). */
    internal fun sample(list: List<Stop>, own: Value, timing: NNTimingFunction, count: Int, stride: Int, samples: FloatArray,
                        held: BooleanArray, placed: DoubleArray? = null) {
        var n = 0
        val sorted = list.mapNotNull { st ->
            if (st.range == null) st else placed?.getOrNull(n++)?.takeIf { !it.isNaN() }?.let { Stop(it, st.value, st.easing) }
        }.sortedBy { it.offset }.toMutableList()
        if (sorted.isEmpty()) sorted.add(Stop(0.0, own, timing))
        // implicit 0% / 100% stops with the element's own value
        if (sorted.first().offset > 0) sorted.add(0, Stop(0.0, own, timing))
        if (sorted.last().offset < 1) sorted.add(Stop(1.0, own, timing))
        for (k in 0..count) {
            val t = k.toDouble() / count
            val j = maxOf(sorted.indexOfLast { it.offset <= t }, 0)
            val a = sorted[minOf(j, sorted.size - 1)]
            val b = sorted[minOf(j + 1, sorted.size - 1)]
            val u = if (b.offset > a.offset) a.easing((t - a.offset) / (b.offset - a.offset)) else 0.0
            held[k] = a.easing is NNTimingFunction.Steps
            sampleInto(interpolate(a.value, b.value, u), samples, k * stride)
        }
    }

    /** Main: a track with named stops sampled for their places now (NNAnimator.place). */
    fun resample(t: NNTrack, placed: DoubleArray) {
        val st = t.stops ?: return
        sample(st.stops, st.own, st.timing, t.count, NNTrack.STRIDE[t.kind], t.samples, t.held ?: return, placed)
        st.placed = placed
    }

    /** Whether an `!important` declaration holds the property: a running animation does not override it (CSS Cascade 5
     *  §6.1: the animation origin is below the important ones). */
    fun locked(p: NNProp, s: NNComputedStyle): Boolean = s.important.isNotEmpty() && p in s.important

    /** The box's keyframe animations at its current size (px), or null when it has none. `holdsEnd`: a finite
     *  animation keeps its last frame (a closing overlay part). */
    fun keyframes(s: NNComputedStyle, table: NNStyleTable, w: Float, h: Float, d: Float, holdsEnd: Boolean, context: NNTransform3D.Context? = null,
                  scrollTimeline: ((NNStyleValue, NNStyleValue?, NNStyleValue?) -> NNScrollTimeline?)? = null): NNAnimationSet? {
        // a scroll-driven one follows its scroller (its range one unit, split between the iterations; no delay); an
        // inactive timeline has no effect
        val pairs = specs(s).mapNotNull { sp ->
            val tl = sp.timeline ?: return@mapNotNull sp to null
            val scroll = scrollTimeline?.invoke(tl, sp.rangeStart, sp.rangeEnd) ?: return@mapNotNull null
            val n = if (sp.iterations.isFinite() && sp.iterations > 0) sp.iterations else 1.0
            Spec(sp.name, 1 / n, sp.timing, 0.0, sp.iterations, sp.direction, sp.fill, false, tl, sp.rangeStart, sp.rangeEnd) to scroll
        }
        val specs = pairs.map { it.first }
        val scrolls = pairs.map { it.second }
        if (specs.isEmpty() || (w <= 0 && h <= 0)) return null
        val base = listOf(NNProp.translate, NNProp.rotate, NNProp.scale, NNProp.transform, NNProp.transformOrigin, NNProp.opacity, NNProp.backgroundColor,
            NNProp.backgroundPosition, NNProp.fontSize).joinToString("|") { s[it].toString() }
        // keyframe values read the element's custom properties: its own, then inherited ones, then @property initials
        val lookup: (String) -> String? = { s.animationVars[it] ?: s.inheritedVars[it] }
        fun value(decl: NNDecl): NNStyleValue? {
            // `revert-layer` in a keyframe rolls back to the author's value (CSS Cascade 5 §7.4): the element's own
            if (decl.value == NNStyleValue.Keyword("revert-layer")) return s[decl.prop]
            val v = decl.value as? NNStyleValue.Template ?: return NNStyleResolver.remResolved(decl.value, table.rem)
            val t = table.finish(v.text, lookup) ?: return null // invalid at computed-value time: ignored, as in CSS
            return if (decl.prop.isComposed || decl.prop.isColor) NNCSSText.value(decl.prop, t, s.color) else NNCSSText.plain(decl.prop, t)
        }
        val own = transform(s, w, h, d, context)
        fun transformAt(decls: List<NNDecl>): Value? {
            var touched = false
            val st = MutableTransform(own.translate, own.rotate, own.scale, own.functions, own.ox, own.oy, own.context, own.oz)
            for (decl in decls) {
                if (decl.prop !in TRANSFORM_PROPS || locked(decl.prop, s)) continue
                val v = value(decl) ?: continue
                touched = true
                apply(decl.prop, v, st, w, h, d)
            }
            return if (touched) Value.Tf(st.frozen()) else null
        }
        fun color(c: NNColor?): Value = Value.Colors(arrayOf(c?.let { s.colorMatrix.apply(it) } ?: NNColor.clear))
        // As on iOS, take the first position and move each layer by its own (area - tile) × % + offset.
        fun position(v: NNStyleValue?): List<Double>? = v?.list?.firstOrNull()?.list?.mapNotNull {
            it.number ?: (it as? NNStyleValue.Em)?.let { e -> e.value * (s[NNProp.fontSize].number ?: 16.0) }
        }?.takeIf { it.size == 4 }
        fun shift(v: NNStyleValue?): Value? {
            val p = position(v) ?: return null
            val basePosition = position(s[NNProp.backgroundPosition])
            return Value.Shift(FloatArray(4) {
                val delta = (p[it] - (basePosition?.get(it) ?: 0.0)).toFloat()
                if (it % 2 == 0) delta else delta * d
            })
        }
        val tracks = ArrayList<NNTrack>()
        val timelines = ArrayList<NNTimeline>()
        for ((si, spec) in specs.withIndex()) {
            // a timeline range name's keyframes play on a view (or scroll) timeline; on a clock they are ignored (Chrome 158)
            val frames = table.keyframes[spec.name]?.let { fs -> if (scrolls[si] == null && fs.any { it.range != null }) fs.filter { it.range == null } else fs }
            val fill = if (holdsEnd && spec.iterations.isFinite()) (if (spec.fill == "backwards" || spec.fill == "both") "both" else "forwards") else spec.fill
            val scroll = scrolls[si]
            val timeline = NNTimeline(spec.duration * 1000, spec.delay * 1000, spec.iterations, spec.direction, fill, spec.paused,
                if (scroll != null) 0 else -1, scroll)
            timelines.add(timeline)
            if (frames.isNullOrEmpty()) continue
            val stops = Array(4) { ArrayList<Stop>() } // transform, opacity, background color and position
            for (f in frames) {
                val easing = f.decls.firstOrNull { it.prop == NNProp.animationTimingFunction }?.let {
                    NNTimingFunction.from((it.value as? NNStyleValue.Lst)?.items?.firstOrNull() ?: it.value)
                } ?: spec.timing
                transformAt(f.decls)?.let { stops[0].add(Stop(f.offset, it, easing, f.range)) }
                for (decl in f.decls) if (!locked(decl.prop, s)) when (decl.prop) {
                    NNProp.opacity -> value(decl)?.number?.let { stops[1].add(Stop(f.offset, Value.Num(it.coerceIn(0.0, 1.0)), easing, f.range)) }
                    NNProp.backgroundPosition -> shift(value(decl))?.let { stops[3].add(Stop(f.offset, it, easing, f.range)) }
                    NNProp.backgroundColor -> value(decl)?.color?.let { stops[2].add(Stop(f.offset, color(it), easing, f.range)) }
                    else -> {}
                }
            }
            val count = minOf(maxOf((spec.duration * 60).toInt(), 2), 600)
            for ((i, list) in stops.withIndex()) {
                if (list.isEmpty()) continue
                val kind = intArrayOf(NNTrack.TRANSFORM, NNTrack.OPACITY, NNTrack.BACKGROUND, NNTrack.BACKGROUND_POSITION)[i]
                val mine: Value = when (kind) {
                    NNTrack.TRANSFORM -> Value.Tf(own)
                    NNTrack.OPACITY -> Value.Num(s[NNProp.opacity].number ?: 1.0)
                    NNTrack.BACKGROUND_POSITION -> Value.Shift(FloatArray(4))
                    else -> color(s[NNProp.backgroundColor].color)
                }
                val stride = NNTrack.STRIDE[kind]
                val samples = FloatArray((count + 1) * stride)
                // the samples in a steps() interval hold until the next one; the other intervals blend (iOS: a hold key)
                val held = BooleanArray(count + 1)
                // named stops: main samples the track at their places (NNAnimator.place)
                val live = if (list.any { it.range != null }) NNTrackStops(list, mine, spec.timing) else null
                if (live == null) sample(list, mine, spec.timing, count, stride, samples, held)
                tracks.add(NNTrack(kind, samples, count, timeline, held = if (live != null) held else held.takeIf { h -> h.any { it } }, stops = live))
            }
        }
        if (tracks.isEmpty()) return null
        val epoch = s.animationVars["--nn-motion-epoch"]?.toDoubleOrNull()?.let { (it * 1e6).toLong() } ?: -1
        return NNAnimationSet("${specs.joinToString(",")}|${scrolls.joinToString(",")}|$holdsEnd|$w×$h|$base|${s.animationVars}|${s.inheritedVars.hashCode()}", specs.map { it.name }, timelines, tracks, epoch)
    }

    // MARK: - Transitions

    /** What a box shows of the transitioned properties: its style at its size (`d`: px per CSS px). */
    class Snapshot(val style: NNComputedStyle, val w: Float, val h: Float, val d: Float, val context: NNTransform3D.Context? = null)

    /** Whether a style transitions anything (a box without running transitions needs no work otherwise). */
    fun transitions(s: NNComputedStyle): Boolean {
        val d = s[NNProp.transitionDuration].number
        if (d != null && s[NNProp.transitionDelay].number != null) return maxOf(d, 0.0) + s[NNProp.transitionDelay].number!! > 0
        return transitionTimings(s).any { it.duration + it.delay > 0 }
    }

    class Timing(val names: List<String>, val duration: Double, val delay: Double, val timing: NNStyleValue?)

    /** `transition-property` with each name's duration, delay and easing (the lists matched by index, repeated as in CSS). */
    fun transitionTimings(s: NNComputedStyle): List<Timing> {
        val names = when (val p = s[NNProp.transitionProperty]) {
            is NNStyleValue.Keyword -> listOf(p.value)
            is NNStyleValue.Lst -> p.items.mapNotNull { it.keyword }
            else -> emptyList()
        }
        fun list(p: NNProp): List<NNStyleValue> = when (val v = s[p]) {
            // one easing written as a list (`[x1, y1, x2, y2]`, `["steps", n, pos]`, `["linear", y0, x0, …]`: they
            // hold numbers) is not a list of them; a list of keywords and lists is one easing each: `["linear", "ease"]`
            is NNStyleValue.Lst -> if (v.items.isEmpty() || p == NNProp.transitionTimingFunction &&
                !v.items.all { it is NNStyleValue.Lst || it is NNStyleValue.Keyword }) listOf(v) else v.items
            else -> listOf(v)
        }
        val durations = list(NNProp.transitionDuration)
        val delays = list(NNProp.transitionDelay)
        val timings = list(NNProp.transitionTimingFunction)
        return names.mapIndexed { i, n ->
            Timing(listOf(n), maxOf(durations[i % durations.size].number ?: 0.0, 0.0), delays[i % delays.size].number ?: 0.0, timings[i % timings.size])
        }
    }

    /** The transition of a discrete property `transition-behavior: allow-discrete` lets run (CSS Transitions 2 §2.5:
     *  `display`, `overlay`; the last entry naming it, or `all`, decides): its duration and delay (s), null when it does
     *  not transition (not named, `normal`, or no time). The twin of iOS's NNLayoutAnimations.discreteTransition. */
    fun discreteTransition(name: String, s: NNComputedStyle): Pair<Double, Double>? {
        val behavior = s[NNProp.transitionBehavior]
        if (behavior is NNStyleValue.Keyword && behavior.value == "normal") return null // the initial value: almost every element
        val behaviors = (behavior as? NNStyleValue.Lst)?.items?.takeIf { it.isNotEmpty() } ?: listOf(behavior)
        var found: Pair<Double, Double>? = null
        transitionTimings(s).forEachIndexed { i, t ->
            if (t.names.contains(name) || t.names.contains("all")) {
                found = if (behaviors[i % behaviors.size].keyword == "allow-discrete") t.duration to t.delay else null
            }
        }
        return found?.takeIf { it.first + it.second > 0 }
    }

    private fun value(kind: Int, s: Snapshot): Value = when (kind) {
        NNTrack.TRANSFORM -> Value.Tf(transform(s.style, s.w, s.h, s.d, s.context))
        NNTrack.OPACITY -> Value.Num((s.style[NNProp.opacity].number ?: 1.0).coerceIn(0.0, 1.0))
        // the style's colors as painted (the filter's color matrix applied; a solid material's fill), wide-gamut ones kept:
        // Oklab mixes them as Chrome does, the samples are clipped to sRGB as the views draw them
        NNTrack.BACKGROUND -> Value.Colors(arrayOf(painted(s.style, s.style.material.takeIf { it.kind == NNMaterial.Kind.SOLID }?.color
            ?: s.style[NNProp.backgroundColor].color)))
        else -> Value.Colors(BORDER_COLORS.map { painted(s.style, s.style[it].color) }.toTypedArray())
    }

    private fun painted(s: NNComputedStyle, c: NNColor?): NNColor = c?.let { s.colorMatrix.apply(it) } ?: NNColor.clear
    private val BORDER_COLORS = listOf(NNProp.borderTopColor, NNProp.borderRightColor, NNProp.borderBottomColor, NNProp.borderLeftColor)

    // MARK: - Stacking

    /** Properties whose non-initial values make a stacking context (NNPaint.isStackingContext). */
    private val STACKING_PROPS = setOf(NNProp.opacity, NNProp.transform, NNProp.translate, NNProp.rotate, NNProp.scale, NNProp.filter,
        NNProp.backdropFilter, NNProp.clipPath, NNProp.mask, NNProp.perspective, NNProp.mixBlendMode, NNProp.isolation)
    private val TRANSITION_TRANSFORM_PROPS = listOf(NNProp.transform, NNProp.translate, NNProp.rotate, NNProp.scale, NNProp.transformOrigin)

    /** Web Animations 1 §5.4.6 (side effects of animation): while an animation of a property that makes a stacking
     *  context is current (before or active phase: also during its delay, and while paused) or in effect (filled
     *  forwards), the box is a stacking context, as if `will-change` named the property. Until when the box's
     *  @keyframes animations keep it one (System.nanoTime; Long.MAX_VALUE: as long as the style keeps them), null: they
     *  do not. The twin of iOS's
     *  NNBoxAnimations.stackingUntil. */
    fun stackingUntil(s: NNComputedStyle, table: NNStyleTable, clock: NNStackingClock, now: Long, holdsEnd: Boolean = false): Long? {
        val specs = specs(s)
        val names = specs.map { it.name }
        if (names != clock.names) {
            val previous = if (clock.names.isEmpty()) null else previousSlots(clock.names, names)
            clock.seen = LongArray(names.size) { i -> previous?.let { clock.seen.getOrNull(it[i]) } ?: now }
            clock.held = Array(names.size) { i -> previous?.let { clock.held.getOrNull(it[i]) } }
            clock.names = names
        }
        var until: Long? = null
        for ((i, spec) in specs.withIndex()) {
            val frames = table.keyframes[spec.name] ?: continue
            if (frames.none { f -> f.decls.any { it.prop in STACKING_PROPS } }) continue
            if (spec.paused) { // its clock stops; running again, it continues from the elapsed time it held
                if (clock.held[i] == null) clock.held[i] = now - clock.seen[i]
                until = Long.MAX_VALUE
                continue
            }
            clock.held[i]?.let { clock.seen[i] = now - it; clock.held[i] = null }
            // A held exit also fills forwards. Its positioned children must fade with it until unmount.
            val forever = holdsEnd || spec.iterations.isInfinite() || spec.fill == "forwards" || spec.fill == "both"
            val end = if (forever) Long.MAX_VALUE else clock.seen[i] + ((spec.delay + spec.duration * spec.iterations) * 1e9).toLong()
            if (end > now) until = maxOf(until ?: end, end)
        }
        return until
    }

    /** Until when a transition of opacity or a transform keeps the box a stacking context (as an animation: Web
     *  Animations 1 §5.4.6), null: none. The sync runs before the flush's transaction starts the transitions
     *  (`transitions`): the end of one this style change starts (from `old`, the style on screen: null, none starts),
     *  else the running one's. The twin of iOS's NNBoxAnimations.transitionStackingUntil. */
    fun transitionStackingUntil(state: NNBoxTransitions?, old: NNComputedStyle?, s: NNComputedStyle, now: Long): Long? {
        if (old == null) return null
        val timings = transitionTimings(s)
        var until: Long? = null
        for (kind in intArrayOf(NNTrack.TRANSFORM, NNTrack.OPACITY)) {
            val entry = timings.lastOrNull { covers(it.names, kind) } ?: continue
            val ms = entry.duration * 1000 + entry.delay * 1000
            if (ms <= 0) continue // not transitioned
            val props = if (kind == NNTrack.OPACITY) listOf(NNProp.opacity) else TRANSITION_TRANSFORM_PROPS
            val running = state?.running?.get(kind)?.takeIf { !it.ended(now) }
            val end = if (props.any { old[it] != s[it] }) now + (ms * 1e6).toLong()
                else running?.let { (it.startNanos.takeIf { s -> s >= 0 } ?: now) + ((it.delayMs + it.durationMs) * 1e6).toLong() } ?: continue
            if (end > now) until = maxOf(until ?: end, end)
        }
        return until
    }

    /** Whether `transition-property` covers the kind. */
    private fun covers(names: List<String>, kind: Int): Boolean = names.any { n ->
        n == "all" || when (kind) {
            NNTrack.TRANSFORM -> n == "transform" || n == "translate" || n == "rotate" || n == "scale" || n == "transformOrigin"
            NNTrack.OPACITY -> n == "opacity"
            NNTrack.BACKGROUND -> n == "backgroundColor" || n == "background"
            else -> n == "borderColor" || n == "border" || n.startsWith("border") && n.endsWith("Color")
        }
    }

    /** The transitions a flush starts, changes or cancels for a box (CSS Transitions 1 §3.1), per kind: a new track, CANCEL,
     *  or null (nothing changes for that kind); null when nothing changes at all. `old`: the box's last transaction at its
     *  size now (null: never on screen, so no transition); `resized`: the box's size changed since. `now`: System.nanoTime,
     *  the style change's time. `atFrame`: `old` is the starting style of a box first rendered by this transaction (CSS
     *  Transitions 2 §3.3): what starts is timed from the frame that first shows it (main stamps it), as the web's. */
    fun transitions(state: NNBoxTransitions, old: Snapshot?, new: Snapshot, resized: Boolean, now: Long, atFrame: Boolean = false,
                    fresh: Boolean = false): Array<NNTrack?>? {
        var out: Array<NNTrack?>? = null
        fun put(kind: Int, t: NNTrack) { (out ?: arrayOfNulls<NNTrack>(NNTrack.KINDS).also { out = it })[kind] = t }
        // `fresh`: no before-change style (first rendered, or shown again after `display: none`): what ran when it was
        // hidden ended then (CSS Transitions 1 §3: a box no longer rendered cancels its transitions; Chrome shows it at
        // its values, or from its starting style). Swift twin: NNBoxAnimations.cancelTransitions.
        if (fresh) for (kind in 0 until NNTrack.KINDS) if (state.running[kind] != null) { state.running[kind] = null; put(kind, NNTrack.CANCEL) }
        val s = new.style
        if (old != null && old.style == s) {
            // only the size changed: a running transform transition goes on to its end value at the new size (percentages)
            val r = state.running[NNTrack.TRANSFORM]
            if (resized && r != null && !r.ended(now)) {
                // the start too when it came from the before-change style (Chrome 157 moves a translate-x-full sheet by
                // its new width; iOS: NNBoxAnimations.resized); an origin the transition does not name moved at once
                val to = value(NNTrack.TRANSFORM, new)
                var from = r.fromStyle?.let { value(NNTrack.TRANSFORM, Snapshot(it, new.w, new.h, new.d, new.context)) } ?: r.from
                if (!originNamed(s)) from = withOrigin(from, to)
                val again = start(NNTrack.TRANSFORM, from, to, r.reversingStart, r.shortening, r.startNanos, r.delayMs, r.durationMs, r.timing, r.fromStyle)
                state.running[NNTrack.TRANSFORM] = again
                put(NNTrack.TRANSFORM, again.track)
            }
            return out
        }
        // per transitioned property: its duration, delay and easing (the last entry covering the kind wins)
        val timings = transitionTimings(s)
        for (kind in 0 until NNTrack.KINDS) {
            var r = state.running[kind]
            if (r != null && r.ended(now)) { state.running[kind] = null; r = null }
            if (old == null) { if (r != null) { state.running[kind] = null; put(kind, NNTrack.CANCEL) }; continue }
            val entry = timings.lastOrNull { covers(it.names, kind) }
            val duration = (entry?.duration ?: 0.0) * 1000
            val delay = (entry?.delay ?: 0.0) * 1000
            val timing = NNTimingFunction.from(entry?.timing)
            val transitioned = entry != null && duration + delay > 0
            if (!transitioned) {
                if (r != null) { state.running[kind] = null; put(kind, NNTrack.CANCEL) }
                continue
            }
            val after = value(kind, new)
            // transform-origin moves along only when the transition names it (or `all`): Chrome 157 snaps it under
            // Tailwind's `transition-transform` (iOS: NNAnimations.swift transition, lockstep)
            val origin = kind != NNTrack.TRANSFORM || originNamed(s)
            fun untimed(v: Value): Value = if (origin) v else withOrigin(v, after)
            val from: Value
            var reversingStart: Value
            var shortening = 1.0
            var fromStyle: NNComputedStyle? = null
            if (r == null) {
                val before = untimed(value(kind, old))
                if (before == after) continue
                from = before
                fromStyle = old.style
                reversingStart = before
            } else {
                if (r.to == after) continue // the same end: it runs on
                val current = untimed(interpolate(r.from, r.to, r.progress(now)))
                if (current == after) { state.running[kind] = null; put(kind, NNTrack.CANCEL); continue }
                from = current
                if (r.reversingStart == after) {
                    // back to where it started: as long as the way back, shortened (the reversing shortening factor)
                    shortening = abs(r.progress(now) * r.shortening + 1 - r.shortening).coerceIn(0.0, 1.0)
                    reversingStart = r.to
                } else reversingStart = current
            }
            val t = start(kind, from, after, reversingStart, shortening, if (atFrame) -1 else now, if (delay < 0) delay * shortening else delay, duration * shortening, timing, fromStyle)
            state.running[kind] = t
            put(kind, t.track)
        }
        return out
    }

    private fun originNamed(s: NNComputedStyle) = transitionTimings(s).any { e -> e.names.any { it == "all" || it == "transformOrigin" } && (e.duration + e.delay) > 0 }

    /** `v` with `of`'s transform-origin (a transition that does not name transform-origin: it moves at once, as Chrome). */
    private fun withOrigin(v: Value, of: Value): Value {
        val x = (v as? Value.Tf)?.t; val y = (of as? Value.Tf)?.t
        if (x == null || y == null) return v
        return Value.Tf(Transform(x.translate, x.rotate, x.scale, x.functions, y.ox, y.oy, x.context, y.oz))
    }

    private fun start(kind: Int, from: Value, to: Value, reversingStart: Value, shortening: Double, startNanos: Long, delayMs: Double,
                      durationMs: Double, timing: NNTimingFunction, fromStyle: NNComputedStyle? = null): NNBoxTransitions.Running {
        val count = minOf(maxOf((durationMs / 1000 * 60).toInt(), 2), 600)
        val stride = NNTrack.STRIDE[kind]
        val samples = FloatArray((count + 1) * stride)
        // a zero duration (only a delay) switches at the end of the delay
        for (k in 0..count) sampleInto(interpolate(from, to, if (durationMs <= 0) (if (k == 0) 0.0 else 1.0) else timing(k.toDouble() / count)), samples, k * stride)
        // fill both: the start value shows during the delay; at the end the box's own value (the end value) shows
        val track = NNTrack(kind, samples, count, NNTimeline(maxOf(durationMs, 0.001), delayMs, 1.0, "normal", "backwards", false, startNanos),
            timing is NNTimingFunction.Steps || durationMs <= 0)
        return NNBoxTransitions.Running(from, to, reversingStart, shortening, startNanos, delayMs, durationMs, timing, track, fromStyle)
    }
}

/** One CSS animation's clock for the layout properties (NNLayoutAnimations; the twin of its Swift `Timeline`): `start`
 *  (seconds, before the delay), NaN until the first frame that shows it stamps it (Chrome's start time: its first
 *  painted frame shows elapsed 0). Pure: the JVM harness tests it. */
class NNLayoutTimeline(val duration: Double, val delay: Double, val iterations: Double, val direction: String, val fill: String,
                       val timing: NNTimingFunction, var start: Double) {
    /** The elapsed time a paused animation holds. */
    var held: Double? = null

    /** The active duration (Web Animations §4.6.3: 0 when the duration or the iteration count is, so 0 s × infinite is 0). */
    val active: Double get() = if (duration == 0.0 || iterations == 0.0) 0.0 else duration * iterations

    /** The directed progress through the iteration at `now` (null: no effect), and whether it ended (Web Animations
     *  §4.8: an infinite overall progress has simple progress 0, so 1 at the end; an infinite iteration is even, as
     *  Chrome's: forwards when alternate, reversed when alternate-reverse). */
    fun progress(now: Double, holdsEnd: Boolean): Pair<Double?, Boolean> {
        val local = (held ?: (if (start.isNaN()) 0.0 else now - start)) - delay
        val active = active
        val forwards = holdsEnd || fill == "forwards" || fill == "both"
        val overall: Double
        if (local < 0) {
            if (fill != "backwards" && fill != "both") return null to false
            overall = 0.0
        } else if (local >= active) {
            if (!forwards) return null to true
            overall = iterations
        } else {
            overall = local / duration // active > 0: duration > 0
        }
        var iteration = if (overall.isFinite()) floor(overall) else overall
        var p = if (overall.isFinite()) overall - iteration else 0.0
        if (p == 0.0 && overall > 0 && local >= active) { p = 1.0; iteration -= 1 } // the end of the last iteration
        val even = !iteration.isFinite() || iteration % 2.0 == 0.0
        val reversed = when (direction) {
            "reverse" -> true
            "alternate" -> !even
            "alternate-reverse" -> even
            else -> false
        }
        return (if (reversed) 1 - p else p) to (local >= active)
    }

    /** When it ends (null: infinite or paused). */
    fun end(now: Double): Double? = if (held != null || !active.isFinite()) null else (if (start.isNaN()) now else start) + maxOf(delay, 0.0) + active
}

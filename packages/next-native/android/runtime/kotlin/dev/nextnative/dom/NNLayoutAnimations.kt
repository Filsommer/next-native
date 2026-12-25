// CSS animations and transitions of layout properties (width, height, their min/max, padding, margin, inset, gap): the
// twin of ios/Runtime/DOM/NNLayoutAnimations.swift. RenderNode properties cannot run them (they move other boxes), so
// each frame nn-core sets the animated values on the boxes' Yoga nodes and flushes (a Choreographer frame callback on
// nn-core's looper while any runs): Yoga lays out only what the change dirtied, the transaction carries the frames
// that moved.
//
// An SVG shape whose only animation (or transition) is of `stroke-dashoffset` (a progress ring's or a line chart's
// draw-in) is handed to its svg's drawing once its clock started (NNSVGDashTrack): one iteration sampled from the same
// keyframes and easing, which the svg's view draws at each frame's time (render/NNBoxView), so no frame restyles, lays
// out, rebuilds or rasterizes the drawing on nn-core; a restyle that changes it hands it over again or takes it back.
//
// Keyframes run with the element's animation longhands (duration, delay, iterations, direction, fill, play state,
// per-keyframe easing); implicit 0 % / 100 % stops take the element's own value. Transitions follow CSS Transitions 1
// §3 as the other properties' (NNAnimations): from the before-change value or the running transition's current value,
// a reversal to where it started shortened, an end equal to the current value or a style without the transition
// cancels it. An animation overrides a transition of the same property, as in CSS.
//
// Values interpolate as `calc(% + px)`. An intrinsic keyword (auto, fit-content, min-content, max-content) of width or
// height interpolates with a length when it is `calc-size(<keyword>, size)` or the element has `interpolate-size:
// allow-keywords` (CSS Values 5 §7, as Chrome): its size is the box laid out with the keyword, measured by an extra
// layout whenever the document restyles during the animation. Otherwise a keyword is discrete (an animation flips at
// half of its interval, a transition does not run), as in CSS.
//
// Registered `<color>` / `<length>` custom properties (`@property`, NNStyleTable.syntax) that transition-property names
// (Tailwind 4's `transition` / `transition-colors`: `--tw-gradient-from/via/to`) transition too, as in Chrome: each frame
// the element restyles with their animated values over its cascade's (NNStyleResolver.compute `animatedVars`), so the
// templates reading them (a gradient's stops, a `bg-(--x)` color, a `p-(--x)` padding) are finished again. Colors mix in
// sRGB when both ends are legacy colors (hex, rgb(), hsl(), named; the converter writes a non-legacy one as color()),
// else in Oklab (CSS Color 4 §12.1, as Chrome); lengths in px. `all` does not cover them (Chrome).
//
// An element waiting for its exit (the disclosure shim's closing panel, `onAnimationsEnd` among its handlers) keeps
// its animations' last frame until it goes, and gets `animationsEnd` once they and its RenderNode ones ended.
//
// Pure Kotlin (no android.*): the JVM harness tests it. Times are seconds (System.nanoTime / 1e9).

package dev.nextnative.dom

import dev.nextnative.layout.NNYoga
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNClipShape
import dev.nextnative.render.NNTransform
import dev.nextnative.style.NNColor
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNCSSText
import dev.nextnative.style.NNDecl
import dev.nextnative.style.NNEnvLength
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleResolver
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import dev.nextnative.style.NNTimingFunction
import dev.nextnative.style.mixed
import kotlin.math.abs

class NNLayoutAnimations(private val document: NNDocument) {
    companion object {
        /** Elements whose content is referenced, not rendered in place (a gradient's stops, a marker's, a pattern's, a
         *  `<use>`'s symbol or defs content): their own and their ancestors' `display` does not apply (SVG 2 §'display'). */
        private val svgReferenced = setOf("defs", "symbol", "linearGradient", "radialGradient", "pattern", "marker", "clipPath", "mask", "filter")

        /** Whether `el` is rendered: no `display: none` on it or an ancestor up to the document's root (a hidden tab or
         *  panel); null: not in the document. For SVG content, none up to the outer svg past a referenced element's (its
         *  content draws where it is referenced). A wrapper whose content is presented outside the page
         *  (`NNDocument.presentsContent`) hides nothing. `own`: the style `el` is being restyled to. Not rendered, its
         *  animations end (CSS Animations 1 §3: `display: none`) and its transitions do not start. */
        fun rendered(el: NNElement, document: NNDocument, own: NNComputedStyle? = null): Boolean? {
            var x = el
            var inside = false
            var svgContent = true
            var hidden = false
            while (true) {
                if (svgContent && !NNSVGAnimation.isContent(x.tag, x.parent?.tag)) svgContent = false // the outer svg
                if (!hidden && !(svgContent && inside) && ((if (x === el) own ?: x.style else x.style)?.display ?: "none") == "none" && !document.presentsContent(x)) hidden = true
                if (svgContent && !inside) inside = x.tag in svgReferenced
                val p = x.parent ?: return if (x === document.root) !hidden else null
                x = p
            }
        }

        /** The properties animated through layout. */
        val props: List<NNProp> = listOf(NNProp.width, NNProp.height, NNProp.minWidth, NNProp.minHeight, NNProp.maxWidth, NNProp.maxHeight,
            NNProp.paddingTop, NNProp.paddingRight, NNProp.paddingBottom, NNProp.paddingLeft, NNProp.marginTop, NNProp.marginRight,
            NNProp.marginBottom, NNProp.marginLeft, NNProp.top, NNProp.right, NNProp.bottom, NNProp.left, NNProp.rowGap, NNProp.columnGap)
        private val propSet = props.toHashSet()
        /** The paint properties animated through the style (Filter Effects 1 §'Interpolation of filters'): each frame the
         *  element restyles with the animated value (an animation origin over its cascade), so its color matrix reaches
         *  what it and its descendants paint, and its blur, drop shadow and backdrop are drawn again (`paintStyle`). */
        val paintProps: List<NNProp> = listOf(NNProp.filter, NNProp.backdropFilter, NNProp.clipPath, NNProp.color)
        private val paintSet = paintProps.toHashSet()
        /** The outer `<svg>` (a box: its transform and opacity are RenderNode's, NNAnimations) animates the SVG paint
         *  properties its shapes inherit through its style too, as `filter`: each frame it restyles and its shapes inherit them. */
        val outerSVGProps: List<NNProp> = listOf(NNProp.fill, NNProp.fillOpacity, NNProp.stroke, NNProp.strokeOpacity,
            NNProp.strokeWidth, NNProp.strokeDasharray, NNProp.strokeDashoffset, NNProp.strokeMiterlimit)
        private val outerSVGSet = outerSVGProps.toHashSet()

        /** Layout values and paint values. */
        private fun split(v: Map<NNProp, NNStyleValue>, state: State): Pair<Map<NNProp, NNStyleValue>, Map<NNProp, NNStyleValue>> {
            if (state.svg) return emptyMap<NNProp, NNStyleValue>() to v
            val paint = v.filterKeys { it in paintSet || state.outer && it in outerSVGSet }
            return (if (paint.isEmpty()) v else v.filterKeys { it !in paint }) to paint
        }
        private val intrinsic = setOf("auto", "fit-content", "min-content", "max-content")

        /** Tests (host-dom): the clock `now()` reads instead of the system's (the Swift twin's DEBUG testClock). */
        var testClock: Double? = null
        fun now(): Double = testClock ?: (System.nanoTime() / 1e9)

        /** Whether a style has anything for this file (a quick test before `restyle`). */
        fun involved(s: NNComputedStyle, svg: Boolean = false, outer: Boolean = false): Boolean {
            val names = s[NNProp.animationName].list
            if (names != null && names.any { it.keyword != null && it.keyword != "none" }) return true
            // the common case first: no transition at all (one duration of 0, no delay)
            val d = s[NNProp.transitionDuration].number
            if (d != null && d <= 0 && (s[NNProp.transitionDelay].number ?: 0.0) <= 0) return false
            if (s.transitionVars.isNotEmpty()) return true
            return NNAnimations.transitionTimings(s).any { t -> t.duration + t.delay > 0 && t.names.any { n -> n == "all" || covers(n, svg, outer) } }
        }

        private fun covers(name: String, svg: Boolean, outer: Boolean): Boolean = (NNProp.byName[name] ?: emptyList()).any { accepts(it, svg, outer) }

        /** Whether this file animates `p` of an element (an SVG content element's: NNSVGAnimation.props; `outer`: the outer svg). */
        private fun accepts(p: NNProp, svg: Boolean, outer: Boolean = false): Boolean =
            if (svg) p in NNSVGAnimation.set else p in propSet || p in paintSet || outer && p in outerSVGSet

        /** The animated properties that are paint values (restyled: `paintStyle`). */
        private fun paintProps(svg: Boolean, outer: Boolean): List<NNProp> = if (svg) NNSVGAnimation.props else if (outer) paintProps + outerSVGProps else paintProps

        /** The SVG interpolator also mixes ordinary foreground colors, inherited through paintStyle. */
        private fun svgValue(p: NNProp, state: State): Boolean = state.svg || p == NNProp.color || state.outer && p in outerSVGSet

        /** The transition timing of `prop` (the last name covering it wins), null when not transitioned. */
        private fun timing(prop: NNProp, s: NNComputedStyle): Triple<Double, Double, NNTimingFunction>? {
            var found: NNAnimations.Timing? = null
            for (t in NNAnimations.transitionTimings(s)) if (t.names.any { it == "all" || (NNProp.byName[it] ?: emptyList()).contains(prop) }) found = t
            val f = found ?: return null
            if (f.duration + f.delay <= 0) return null
            return Triple(f.duration, f.delay, NNTimingFunction.from(f.timing))
        }

        /** The timing of a custom property's transition: the last entry naming it (`all` does not: Chrome), null when none
         *  (or no time). */
        private fun varTiming(name: String, s: NNComputedStyle): Triple<Double, Double, NNTimingFunction>? {
            val f = NNAnimations.transitionTimings(s).lastOrNull { name in it.names } ?: return null
            if (f.duration + f.delay <= 0) return null
            return Triple(f.duration, f.delay, NNTimingFunction.from(f.timing))
        }

        /** A registered custom property's value as a transition interpolates it: a color (`second`: legacy, hex, rgb(),
         *  hsl(), hwb(), a named color) or a length in px; null when it cannot (a percentage, calc(): discrete, no transition). */
        fun typedVar(text: String, color: NNColor): Pair<NNStyleValue, Boolean>? {
            val t = text.trim().lowercase()
            if (t == "0") return NNStyleValue.Num(0.0) to false
            if (t.endsWith("px")) t.dropLast(2).toDoubleOrNull()?.let { return NNStyleValue.Num(it) to false } // (the converter writes lengths in px)
            val c = NNCSSText.colorValue(NNProp.color, t, color) as? NNStyleValue.Color ?: return null
            val legacy = t.startsWith("#") || t.startsWith("rgb") || t.startsWith("hsl") || t.startsWith("hwb") || t.all { it.isLetter() }
            return c to legacy
        }

        private fun sameType(a: NNStyleValue, b: NNStyleValue): Boolean =
            (a is NNStyleValue.Num && b is NNStyleValue.Num) || (a is NNStyleValue.Color && b is NNStyleValue.Color)

        /** Between two typed values at `u`. */
        fun mixVar(a: NNStyleValue, b: NNStyleValue, u: Double, srgb: Boolean): NNStyleValue = when {
            a is NNStyleValue.Num && b is NNStyleValue.Num -> NNStyleValue.Num(a.value + (b.value - a.value) * u)
            a is NNStyleValue.Color && b is NNStyleValue.Color ->
                if (u <= 0) a else if (u >= 1) b else NNStyleValue.Color(a.value.mixed(b.value, 1 - u, if (srgb) "srgb" else "oklab"))
            else -> if (u < 0.5) a else b
        }

        /** A typed value as CSS text (what the templates read). */
        fun varText(v: NNStyleValue): String {
            fun n(x: Double) = String.format(java.util.Locale.ROOT, "%.6f", x)
            return when (v) {
                is NNStyleValue.Num -> "${n(v.value)}px"
                is NNStyleValue.Color -> v.value.let { "color(${if (it.displayP3) "display-p3" else "srgb"} ${n(it.r)} ${n(it.g)} ${n(it.b)} / ${n(it.a)})" }
                else -> ""
            }
        }

        /** The basis keyword of `calc-size(<keyword>, size)` (the only form taken). */
        fun calcSize(text: String): String? {
            val t = text.trim().lowercase()
            if (!t.startsWith("calc-size(")) return null
            val inner = t.substring(10).split(",").map { it.trim() }
            if (inner.size != 2 || inner[0] !in intrinsic || inner[1] != "size)") return null
            return inner[0]
        }

        private fun nextRunningTime(r: Running, now: Double): Double {
            if (r.start.isNaN() || r.duration <= 0) return now
            val local = now - r.start - r.delay
            if (local < 0) return r.start + r.delay + 0.0005
            val steps = r.timing as? NNTimingFunction.Steps ?: return now
            val x = (local / r.duration).coerceIn(0.0, 1.0)
            val k = kotlin.math.floor(x * steps.n) + 1.0
            val nextLocal = minOf((k / steps.n) * r.duration, r.duration)
            return minOf(r.start + r.delay + nextLocal + 0.0005, r.end + 0.0005)
        }

        private fun nextKeyframeTime(k: Keyframes, now: Double): Double? {
            val tl = k.timeline
            if (tl.held != null || tl.progress(now, false).second) return null
            if (tl.start.isNaN() || tl.duration <= 0) return now
            val active = tl.active
            val local = now - tl.start - tl.delay
            if (local < 0) return tl.start + tl.delay + 0.0005
            if (local >= active) return null
            val overall = local / tl.duration
            val iteration = kotlin.math.floor(overall)
            val p = overall - iteration
            val even = !iteration.isFinite() || iteration % 2.0 == 0.0
            val reversed = when (tl.direction) {
                "reverse" -> true
                "alternate" -> !even
                "alternate-reverse" -> even
                else -> false
            }
            val t = if (reversed) 1.0 - p else p
            var minDp = 1.0 - p
            for (stops in k.tracks.values) {
                if (stops.size < 2) continue
                val a: Stop
                val b: Stop
                if (!reversed) {
                    val j = maxOf(stops.indexOfLast { it.offset <= t }, 0)
                    a = stops[minOf(j, stops.size - 1)]
                    b = stops[minOf(j + 1, stops.size - 1)]
                } else {
                    val j = stops.indexOfFirst { it.offset >= t }.let { if (it <= 0) 0 else it - 1 }
                    a = stops[minOf(j, stops.size - 2)]
                    b = stops[minOf(j + 1, stops.size - 1)]
                }
                val span = b.offset - a.offset
                if (span <= 0) continue
                val steps = a.easing as? NNTimingFunction.Steps ?: return now
                val x = ((t - a.offset) / span).coerceIn(0.0, 1.0)
                val dp = if (!reversed) {
                    val nextK = minOf(kotlin.math.floor(x * steps.n) + 1.0, steps.n.toDouble())
                    (a.offset + (nextK / steps.n) * span) - t
                } else {
                    val nextK = maxOf(kotlin.math.ceil(x * steps.n) - 1.0, 0.0)
                    t - (a.offset + (nextK / steps.n) * span)
                }
                if (dp > 1e-9) minDp = minOf(minDp, dp)
            }
            val dt = minOf(minDp * tl.duration, active - local)
            return now + maxOf(dt, 0.001) + 0.0005
        }

        private fun waits(el: NNElement): Boolean = (el.props["\$events"] as? NNValue.Arr)?.items?.any { it.string == "onAnimationsEnd" } == true
    }

    internal class Stop(val offset: Double, val value: NNStyleValue, val easing: NNTimingFunction)
    internal class Keyframes(val name: String, val timeline: NNLayoutTimeline, val tracks: Map<NNProp, List<Stop>>)

    internal class Running(val from: NNStyleValue, val to: NNStyleValue, val reversingStart: NNStyleValue, val shortening: Double,
                          var start: Double, val delay: Double, val duration: Double, val timing: NNTimingFunction) {
        /** Unstamped (NaN start): it has not shown a frame yet, so it ends no sooner than a full run from now. */
        val end: Double get() = if (start.isNaN()) Double.POSITIVE_INFINITY else start + delay + duration
        fun progress(now: Double): Double {
            val elapsed = (if (start.isNaN()) 0.0 else now - start) - delay
            return if (duration <= 0) (if (elapsed >= 0) 1.0 else 0.0) else timing((elapsed / duration).coerceIn(0.0, 1.0))
        }
    }

    class State(el: NNElement) {
        val element = java.lang.ref.WeakReference(el)
        internal var keyframes: List<Keyframes> = emptyList()
        internal val running = HashMap<NNProp, Running>()
        /** Registered custom properties' transitions (`second`: both ends legacy colors, mixed in sRGB), and their values
         *  at the last frame as CSS text (what the element is styled with: `animatedVars`). */
        internal val vars = HashMap<String, Pair<Running, Boolean>>()
        var varValues: Map<String, String> = emptyMap()
            internal set
        /** The px size of a keyword endpoint per property (the box laid out with the keyword), absent until measured. */
        internal val measured = HashMap<NNProp, Double>()
        /** The values set on the Yoga node last (empty: the style's own). */
        var current: Map<NNProp, NNStyleValue> = emptyMap()
            internal set
        /** The animated paint values the element is styled with (`paintStyle`), and its paint values without them. */
        var paint: Map<NNProp, NNStyleValue> = emptyMap()
            internal set
        internal val base = HashMap<NNProp, NNStyleValue>()
        var holdsEnd = false
        /** An SVG content element: its animated values are all paint values (NNSVGAnimation). */
        internal var svg = false
        /** The outer svg: its inherited SVG paint values are paint values too (`outerSVGProps`). */
        internal var outer = false
        /** Not rendered (`display: none` on it or an ancestor): nothing runs and it is styled with its cascade; rendered
         *  again, its animations start over (CSS Animations 1 §3). `sleep`, `wake`, `apply`. */
        internal var dormant = false
        internal var pendingWakeLayout = false
        /** A clipped, distant paint loop keeps its original timeline but requests no frames. */
        internal var distant = false
        /** Its stroke-dashoffset animation is played by the svg's drawing (`el.svgDashTrack`, `dashTrack`): no frames here. */
        internal var native = false
        /** The drawing cannot play it (a filtered svg, drawn as a picture): restyled each frame as before. */
        internal var refused = false

        val isIdle: Boolean get() = keyframes.isEmpty() && running.isEmpty() && vars.isEmpty()
        /** Whether one still changes (or holds) a value at `now`. */
        fun active(now: Double): Boolean = holdsEnd && !isIdle || running.values.any { now < it.end } || vars.values.any { now < it.first.end } ||
            keyframes.any { !it.timeline.progress(now, false).second }
        /** Whether any animation or transition is actually advancing over time (excludes paused keyframes and held ends). */
        fun advances(now: Double): Boolean = running.values.any { now < it.end } || vars.values.any { now < it.first.end } ||
            keyframes.any { it.timeline.held == null && !it.timeline.progress(now, false).second }
        /** Earliest time > now when a value on this state can change; `now` if continuous, null if nothing advances. */
        fun nextChangeTime(now: Double): Double? {
            var earliest: Double? = null
            fun note(t: Double?) {
                if (t == null) return
                earliest = if (earliest == null) t else minOf(earliest!!, t)
            }
            for (r in running.values) {
                if (now >= r.end) continue
                note(nextRunningTime(r, now))
                if (earliest != null && earliest!! <= now) return now
            }
            for (v in vars.values) {
                if (now >= v.first.end) continue
                note(nextRunningTime(v.first, now))
                if (earliest != null && earliest!! <= now) return now
            }
            for (k in keyframes) {
                note(nextKeyframeTime(k, now))
                if (earliest != null && earliest!! <= now) return now
            }
            return earliest
        }
        /** When every animation ends (null: one is infinite or paused). */
        fun end(now: Double): Double? {
            var e = now
            for (k in keyframes) e = maxOf(e, k.timeline.end(now) ?: return null)
            for (r in running.values + vars.values.map { it.first }) e = maxOf(e, if (r.start.isNaN()) now + r.delay + r.duration else r.end)
            return e
        }
    }

    private val states = LinkedHashMap<NNElement, State>()
    /** Elements waiting for `animationsEnd`, with how often they were looked at. */
    private val waiters = LinkedHashMap<NNElement, Int>()
    private var waitScheduled = false
    private var framePosted = false
    private var timerScheduled = false
    private var timerToken = 0
    /** Whether keyword endpoints wait for a measuring layout. */
    private var needsMeasure = false

    val isEmpty: Boolean get() = states.isEmpty()
    /** Whether `el` has animations or transitions here (tests). */
    fun animates(el: NNElement): Boolean = states[el]?.dormant == false

    /** Not rendered: its animations and transitions end and it is styled with its cascade (restyled by the next flush
     *  when `dirty`: dropped by a frame, not by its own restyle); kept to start them over when it is rendered again. */
    private fun sleep(state: State, dirty: Boolean): Boolean {
        val el0 = state.element.get()
        if (state.native && el0 != null) { // (restyled by the flush that hid it, or the next one)
            state.native = false
            el0.svgDashTrack = null
            if (dirty) { el0.styleDirty = true; document.setNeedsFlush() }
        }
        state.distant = false
        state.dormant = true
        state.pendingWakeLayout = false
        state.keyframes = emptyList()
        state.running.clear()
        state.vars.clear()
        state.current = emptyMap()
        state.base.clear() // its before-change values are its cascade's when it transitions next
        if (state.paint.isEmpty() && state.varValues.isEmpty()) return false
        state.paint = emptyMap()
        state.varValues = emptyMap()
        if (!dirty) return false
        restyleNext(state.element.get() ?: return false)
        return true
    }

    /** Rendered again: its animations start over (a state that slept, not an SVG content element's: `apply`). */
    private fun wake(state: State, el: NNElement) {
        val s = el.cascadeStyle ?: return
        state.dormant = false
        restyle(el, null, s, document.styles, now())
        state.pendingWakeLayout = state.current.isNotEmpty()
        state.current = emptyMap() // set on its box after the layout (`apply`)
        if (state.paint.isNotEmpty()) restyleNext(el)
    }

    /** `el` is below an element shown again after `display: none` (NNDocument.shownAgain). */
    fun shown(el: NNElement) {
        val state = states[el] ?: return
        if (state.dormant && !state.svg) wake(state, el)
    }

    /** `root` is `display: none` now: the animated boxes below it are laid out no more, so they sleep (`apply`). */
    fun hid(root: NNElement) {
        for ((el, state) in states) {
            if (state.svg || state.dormant) continue
            var x = el.parent
            while (x != null && x !== root) x = x.parent
            if (x != null) document.invalidatePlacement(el)
        }
    }

    /** The next flush restyles `el` with the values it has here now (a ::before / ::after / ::details-content with its
     *  element: NNDocument.resolvePseudos, syncDetailsContent). */
    private fun restyleNext(el: NNElement, schedule: Boolean = true) {
        (if (el.tag == "::before" || el.tag == "::after" || el.tag == DETAILS_CONTENT_TAG) el.parent ?: el else el).styleDirty = true
        if (schedule) document.setNeedsFlush()
    }
    fun state(el: NNElement): State? = states[el]
    /** The durations of the element's registered custom properties' transitions (tests: a reversal is shortened). */
    fun varDurations(el: NNElement): Map<String, Double> = states[el]?.vars?.mapValues { it.value.first.duration } ?: emptyMap()
    /** The registered custom properties' animated values the element is styled with (NNStyleResolver.compute). */
    fun animatedVars(el: NNElement): Map<String, String> = if (states.isEmpty()) emptyMap() else states[el]?.varValues ?: emptyMap()
    /** A transition of the element runs at `now` (NNDocument.shownAgain cancels it: `restyle` with no before-change style). */
    fun transitions(el: NNElement, now: Double): Boolean = states[el]?.running?.values?.any { now < it.end } == true

    // MARK: style changes

    /** A restyle of `el` from `old` (null: a new element, or one that was never laid out) to `new`, at `now`. */
    fun restyle(el: NNElement, old: NNComputedStyle?, s: NNComputedStyle, table: NNStyleTable, now: Double) {
        document.animationEnds?.restyle(el, old, s, now)
        val waits = waits(el)
        if (waits) waitFor(el)
        val existing = states[el]
        val svg = NNSVGAnimation.isContent(el.tag, el.parent?.tag)
        val outer = !svg && el.tag == "svg"
        if (existing == null && !involved(s, svg, outer)) return
        val state = existing ?: State(el)
        state.distant = false
        state.holdsEnd = waits
        state.svg = svg
        state.outer = outer
        var before = old
        val rendered = if (svg) rendered(el, document, s) else null
        if (rendered != null && (!rendered || state.dormant)) {
            if (!rendered) { // nothing runs while not rendered
                if (involved(s, true)) { sleep(state, false); states[el] = state } else states.remove(el)
                return
            }
            state.dormant = false // rendered again: its animations start over, no transition from its hidden style
            before = null
        } else if (state.dormant) { // not rendered, unless this is its own `display` (or its starting style: `old`)
            if (old == null && !(el.style?.display == "none" && s.display != "none")) {
                if (!involved(s, outer = outer)) states.remove(el)
                return
            }
            state.dormant = false
        }
        updateKeyframes(state, s, table, now)
        if (before != null) { updateTransitions(state, before, s, now); updateVarTransitions(state, before, s, now) } else { state.running.clear(); state.vars.clear() }
        document.animationEnds?.layout(el, state, now)
        state.running.entries.removeAll { now >= it.value.end }
        state.vars.entries.removeAll { now >= it.value.first.end }
        for (p in paintProps(svg, outer)) state.base[p] = s[p]
        if (state.isIdle) {
            if (existing != null) states.remove(el)
            state.current = emptyMap()
            state.paint = emptyMap()
            state.varValues = emptyMap()
            state.native = false
            el.svgDashTrack = null
            return
        }
        states[el] = state
        // given its animation or transition below an ancestor that is `display: none` (`hid` reaches only those that ran
        // when it was hidden): it sleeps too (iOS: a restyled box has no placement, so `apply` sees it is not rendered)
        if (!svg && rendered(el, document, s) == false) {
            sleep(state, false)
            document.invalidatePlacement(el)
            return
        }
        if (!svg && (state.keyframes.any { k -> k.tracks.values.any { st -> st.any { isKeywordEndpoint(it.value, s) } } } ||
            state.running.values.any { isKeywordEndpoint(it.from, s) || isKeywordEndpoint(it.to, s) })) needsMeasure = true
        val (layout, paint) = split(values(state, s, now), state)
        state.current = layout
        state.paint = paint
        state.varValues = varValues(state, now)
        // played by the drawing: the same animation (on its clock, for this style's values) or another one, which runs
        // here until a frame hands it over (a new one's clock starts with that frame)
        if (state.native || el.svgDashTrack != null) {
            val track = dashTrack(state, s)
            state.native = track != null
            if (track != null) state.paint = emptyMap()
            el.svgDashTrack = track // (read by the drawing's signature when this flush syncs the svg)
            if (track != null) return
        }
        scheduleNext(now)
    }

    /** Compare the underlying cascade too. The last painted frame can hide a new transition target. */
    fun paintTargetChanged(el: NNElement, s: NNComputedStyle): Boolean {
        val state = states[el] ?: return false
        return state.paint.keys.any { state.base[it] != s[it] }
    }

    /** The style an element is painted with: `s` (its cascade, which the animations read) with its animated paint values,
     *  and what the resolver derives from them (NNStyleResolver.derivePaint: the color matrix, the material). */
    fun paintStyle(el: NNElement, s: NNComputedStyle, parent: NNComputedStyle?, env: NNStyleEnv): NNComputedStyle {
        val state = states[el] ?: return s
        if (state.paint.isEmpty()) return s
        val m = s.copy()
        for ((p, v) in state.paint) m[p] = v
        NNStyleResolver.derivePaint(m, parent, env)
        return m
    }

    private fun updateKeyframes(state: State, s: NNComputedStyle, table: NNStyleTable, now: Double) {
        val names = s[NNProp.animationName].list ?: emptyList()
        val previous = if (state.keyframes.isEmpty()) null else NNAnimations.previousSlots(state.keyframes.map { it.name }, names.map { it.keyword ?: "" })
        fun at(p: NNProp, i: Int): NNStyleValue? = s[p].list?.let { if (it.isEmpty()) null else it[i % it.size] }
        val lookup: (String) -> String? = { s.animationVars[it] ?: s.inheritedVars[it] }
        val out = ArrayList<Keyframes>()
        for ((i, n) in names.withIndex()) {
            val name = n.keyword ?: continue
            if (name == "none") continue
            val duration = at(NNProp.animationDuration, i)?.number ?: continue
            if (duration < 0) continue
            val frames = table.keyframes[name] ?: continue
            val tracks = LinkedHashMap<NNProp, MutableList<Stop>>()
            val timing = NNTimingFunction.from(at(NNProp.animationTimingFunction, i))
            for (f in frames) {
                if (f.range != null) continue // (a named range's stop: on view timelines only)
                val easing = f.decls.firstOrNull { it.prop == NNProp.animationTimingFunction }?.let {
                    NNTimingFunction.from((it.value as? NNStyleValue.Lst)?.items?.firstOrNull() ?: it.value)
                } ?: timing
                for (d in f.decls) {
                    if (!accepts(d.prop, state.svg, state.outer) || NNAnimations.locked(d.prop, s)) continue
                    // Ordinary boxes use this interpolator for color transitions only. Keep their cascade keyframes intact.
                    if (d.prop == NNProp.color && !state.svg && !state.outer) continue
                    // invalid: ignored; `revert-layer` rolls back to the author's value (CSS Cascade 5 §7.4): the element's own
                    var v = (if (d.value == NNStyleValue.Keyword("revert-layer")) s[d.prop] else keyframeValue(d, table, lookup, s.color)) ?: continue
                    // a length the converter left for the runtime (`calc(min(50px, 30%))`, `2ch`, `5vmin`): computed for the
                    // element as its declarations are (NNStyleResolver), min()/max() of a percentage kept as an expression. Not
                    // cq* units: their container is measured after the layout and only rule-declared values restyle with it,
                    // so one stays a keyword the layout ignores (the element's own value, as before) rather than the viewport's
                    if (v is NNStyleValue.Keyword && NNEnvLength.isRuntime(v.value) && !NNEnvLength.usesContainerUnits(v)) {
                        NNEnvLength.evaluateLength(v.value, document.env, null, dev.nextnative.style.NNFontContext(s, s.fontSize, table),
                            d.prop in NNProp.percentLengths)?.let { v = it.value }
                    }
                    tracks.getOrPut(d.prop) { ArrayList() }.add(Stop(f.offset, v, easing))
                }
            }
            if (tracks.isEmpty()) continue
            val sorted = tracks.mapValues { (p, stops) -> // implicit 0 % / 100 % stops: the element's own value
                val l = stops.sortedBy { it.offset }.toMutableList()
                if (l.first().offset > 0) l.add(0, Stop(0.0, s[p], timing))
                if (l.last().offset < 1) l.add(Stop(1.0, s[p], timing))
                l.toList()
            }
            val count = at(NNProp.animationIterationCount, i)
            val timeline = NNLayoutTimeline(duration, at(NNProp.animationDelay, i)?.number ?: 0.0,
                if (count?.keyword == "infinite") Double.POSITIVE_INFINITY else maxOf(count?.number ?: 1.0, 0.0),
                at(NNProp.animationDirection, i)?.keyword ?: "normal", at(NNProp.animationFillMode, i)?.keyword ?: "none", timing, Double.NaN)
            if (previous != null) state.keyframes.getOrNull(previous[i])?.let { timeline.start = it.timeline.start; timeline.held = it.timeline.held }
            val paused = at(NNProp.animationPlayState, i)?.keyword == "paused"
            if (paused && timeline.held == null) timeline.held = if (timeline.start.isNaN()) 0.0 else now - timeline.start
            val h = timeline.held
            if (!paused && h != null) { timeline.start = now - h; timeline.held = null }
            out.add(Keyframes(name, timeline, sorted))
        }
        state.keyframes = out
    }

    /** A keyframe declaration's value: templates finished for the element; `calc-size(<keyword>, size)` kept as its
     *  interpolable keyword. */
    private fun keyframeValue(d: NNDecl, table: NNStyleTable, lookup: (String) -> String?, currentColor: NNColor): NNStyleValue? {
        val v = d.value as? NNStyleValue.Template ?: return NNStyleResolver.remResolved(d.value, table.rem)
        val t = table.finish(v.text, lookup) ?: return null
        if (d.prop.isComposed || d.prop.isColor) return NNCSSText.value(d.prop, t, currentColor)
        calcSize(t)?.let { return NNStyleValue.Keyword("calc-size($it)") }
        return NNCSSText.plain(d.prop, t)
    }

    private fun endpoint(s: NNComputedStyle, p: NNProp): NNStyleValue {
        val v = s[p]
        if ((p == NNProp.height && s.calcHeight || p == NNProp.width && s.calcWidth) && v is NNStyleValue.Keyword)
            return NNStyleValue.Keyword("calc-size(${v.value})")
        return v
    }

    private fun updateTransitions(state: State, old: NNComputedStyle, s: NNComputedStyle, now: Double) {
        for (p in if (state.svg) NNSVGAnimation.props else if (state.outer) props + paintProps + outerSVGProps else props + paintProps) {
            var r = state.running[p]
            if (r != null && now >= r.end) { state.running.remove(p); r = null }
            val t = timing(p, s)
            if (t == null) { state.running.remove(p); continue }
            val after = endpoint(s, p)
            val from: NNStyleValue
            var reversingStart: NNStyleValue
            var shortening = 1.0
            if (r != null) {
                if (r.to == after) continue // the same end: it runs on
                val current = interpolate(r.from, r.to, r.progress(now), p, state, s) ?: after
                if (current == after) { state.running.remove(p); continue }
                from = current
                if (r.reversingStart == after) {
                    shortening = abs(r.progress(now) * r.shortening + 1 - r.shortening).coerceIn(0.0, 1.0)
                    reversingStart = r.to
                } else reversingStart = current
            } else {
                // a paint value: the one without animations (the element was styled with them: paintStyle)
                val before = if (svgValue(p, state) || p in paintSet) state.base[p] ?: old[p] else endpoint(old, p)
                if (before == after) continue
                from = before
                reversingStart = before
            }
            // not interpolable (a keyword without interpolate-size, filter lists that do not match): no transition
            // (CSS Transitions 1 §2.1 with transition-behavior: normal, the only one taken)
            val pair = if (svgValue(p, state)) NNSVGAnimation.interpolate(from, after, 0.5, p) != null
                else if (p == NNProp.clipPath) NNClipShape.interpolateInset(from, after, 0.5) != null
                else if (p in paintSet) NNFilterList.matches(from, after) else interpolable(from, s, p) && interpolable(after, s, p)
            if (!pair) { state.running.remove(p); continue }
            state.running[p] = Running(from, after, reversingStart, shortening, Double.NaN,
                if (t.second < 0) t.second * shortening else t.second, t.first * shortening, t.third)
        }
    }

    /** The transitions of the registered custom properties `s` names (CSS Transitions 1 §3 as `updateTransitions`: from the
     *  before-change value, or the running transition's current one; a reversal shortened). Its before-change values are
     *  `old`'s cascade values (NNComputedStyle.transitionVars), never animated ones. */
    private fun updateVarTransitions(state: State, old: NNComputedStyle, s: NNComputedStyle, now: Double) {
        if (state.vars.isEmpty() && s.transitionVars.isEmpty()) return
        val color = (s[NNProp.color] as? NNStyleValue.Color)?.value ?: NNColor(0.0, 0.0, 0.0)
        for (name in state.vars.keys + s.transitionVars.keys) {
            var r = state.vars[name]
            if (r != null && now >= r.first.end) { state.vars.remove(name); r = null }
            val t = varTiming(name, s)
            val after = s.transitionVars[name]?.let { typedVar(it, color) }
            if (t == null || after == null) { state.vars.remove(name); continue }
            val from: NNStyleValue
            val srgb: Boolean
            var reversingStart: NNStyleValue
            var shortening = 1.0
            if (r != null) {
                val run = r.first
                if (run.to == after.first) continue // the same end: it runs on
                val current = mixVar(run.from, run.to, run.progress(now), r.second)
                if (current == after.first) { state.vars.remove(name); continue }
                from = current
                srgb = r.second && after.second
                if (run.reversingStart == after.first) {
                    shortening = abs(run.progress(now) * run.shortening + 1 - run.shortening).coerceIn(0.0, 1.0)
                    reversingStart = run.to
                } else reversingStart = current
            } else {
                val b = old.transitionVars[name]?.let { typedVar(it, (old[NNProp.color] as? NNStyleValue.Color)?.value ?: color) }
                if (b == null || b.first == after.first || !sameType(b.first, after.first)) continue
                from = b.first
                srgb = b.second && after.second
                reversingStart = b.first
            }
            state.vars[name] = Running(from, after.first, reversingStart, shortening, Double.NaN,
                if (t.second < 0) t.second * shortening else t.second, t.first * shortening, t.third) to srgb
        }
    }

    /** The registered custom properties' values at `now` as CSS text. */
    private fun varValues(state: State, now: Double): Map<String, String> {
        if (state.vars.isEmpty()) return emptyMap()
        val out = HashMap<String, String>()
        for ((name, v) in state.vars) out[name] = varText(mixVar(v.first.from, v.first.to, v.first.progress(now), v.second))
        return out
    }

    // MARK: values

    private fun isKeywordEndpoint(v: NNStyleValue, s: NNComputedStyle): Boolean {
        val k = (v as? NNStyleValue.Keyword)?.value ?: return false
        return k.startsWith("calc-size(") || (k in intrinsic && s[NNProp.interpolateSize].keyword == "allow-keywords")
    }

    private fun keyword(v: NNStyleValue): String? {
        val k = (v as? NNStyleValue.Keyword)?.value ?: return null
        return if (k.startsWith("calc-size(")) k.substring(10, k.length - 1) else k
    }

    /** A value as layout takes it (`calc-size(auto)` lays out as `auto`). */
    private fun plain(v: NNStyleValue): NNStyleValue = keyword(v)?.let { NNStyleValue.Keyword(it) } ?: v

    private fun interpolable(v: NNStyleValue, s: NNComputedStyle, p: NNProp): Boolean = when {
        p in paintSet -> true // a pair's lists: NNFilterList.matches
        isExpression(v) -> true
        else -> interpolableLength(v, s, p)
    }

    /** A length expression of the resolver (NNEnvLength: `[min | max | calc | *, operands…]`). */
    private fun isExpression(v: NNStyleValue): Boolean {
        val k = ((v as? NNStyleValue.Lst)?.items?.firstOrNull() as? NNStyleValue.Keyword)?.value ?: return false
        return k == "min" || k == "max" || k == "calc" || k == "*"
    }

    private fun interpolableLength(v: NNStyleValue, s: NNComputedStyle, p: NNProp): Boolean = when (v) {
        is NNStyleValue.Num, is NNStyleValue.Percent -> true
        is NNStyleValue.Lst -> v.items.size == 2 && v.items.all { it is NNStyleValue.Num || it is NNStyleValue.Percent }
        else -> (p == NNProp.width || p == NNProp.height) && isKeywordEndpoint(v, s)
    }

    /** `calc(% + px)` parts of a value; a keyword endpoint by its measured size. */
    private fun parts(v: NNStyleValue, p: NNProp, state: State, s: NNComputedStyle): DoubleArray? = when (v) {
        is NNStyleValue.Num -> doubleArrayOf(0.0, v.value)
        is NNStyleValue.Percent -> doubleArrayOf(v.value, 0.0)
        is NNStyleValue.Lst -> {
            val a = v.items.getOrNull(0) as? NNStyleValue.Percent
            val b = v.items.getOrNull(1) as? NNStyleValue.Num
            if (v.items.size == 2 && a != null && b != null) doubleArrayOf(a.value, b.value) else null
        }
        else -> if ((p == NNProp.width || p == NNProp.height) && isKeywordEndpoint(v, s)) state.measured[p]?.let { doubleArrayOf(0.0, it) } else null
    }

    /** The value between `a` and `b` at `u`; null when it cannot be interpolated yet (a keyword not measured). */
    private fun interpolate(a: NNStyleValue, b: NNStyleValue, u: Double, p: NNProp, state: State, s: NNComputedStyle): NNStyleValue? {
        if (svgValue(p, state)) return NNSVGAnimation.interpolate(a, b, u, p) ?: if (u < 0.5) a else b
        if (p == NNProp.clipPath) return NNClipShape.interpolateInset(a, b, u) ?: if (u < 0.5) a else b
        if (p in paintSet) return NNFilterList.interpolate(a, b, u)
        if (u == 0.0) return plain(a)
        if (u == 1.0) return plain(b)
        val x = parts(a, p, state, s)
        val y = parts(b, p, state, s)
        if (x == null || y == null) {
            // min() / max() / calc() expressions (of a percentage, NNEnvLength) with each other or with lengths: the
            // weighted sum of both, resolved by layout (CSS Values 4 §10: calc(), its comparison functions interpolate as
            // calc((1 - u) · a + u · b); WPT min-max-percentage-length-interpolation); a keyword endpoint by its measured size
            if (isExpression(a) || isExpression(b)) {
                fun operand(v: NNStyleValue, q: DoubleArray?): NNStyleValue? = if (isExpression(v)) v else q?.let {
                    if (it[0] == 0.0) NNStyleValue.Num(it[1]) else if (it[1] == 0.0) NNStyleValue.Percent(it[0])
                    else NNStyleValue.Lst(listOf(NNStyleValue.Percent(it[0]), NNStyleValue.Num(it[1])))
                }
                val ea = operand(a, x)
                val eb = operand(b, y)
                if (ea == null || eb == null) return if (interpolable(a, s, p) && interpolable(b, s, p)) null else plain(if (u < 0.5) a else b)
                val kw = NNStyleValue.Keyword("*")
                return NNStyleValue.Lst(listOf(NNStyleValue.Keyword("calc"), NNStyleValue.Lst(listOf(kw, NNStyleValue.Num(1 - u), ea)),
                    NNStyleValue.Lst(listOf(kw, NNStyleValue.Num(u), eb))))
            }
            if (interpolable(a, s, p) && interpolable(b, s, p)) return null // waits for its measure
            return plain(if (u < 0.5) a else b) // discrete
        }
        val q = x[0] + (y[0] - x[0]) * u
        val n = x[1] + (y[1] - x[1]) * u
        if (q == 0.0) return NNStyleValue.Num(n)
        return if (n == 0.0) NNStyleValue.Percent(q) else NNStyleValue.Lst(listOf(NNStyleValue.Percent(q), NNStyleValue.Num(n)))
    }

    /** The animated values of a state at `now` (absent: the style's own). */
    private fun values(state: State, s: NNComputedStyle, now: Double): Map<NNProp, NNStyleValue> {
        val out = HashMap<NNProp, NNStyleValue>()
        for ((p, r) in state.running) {
            if (!r.start.isNaN() && now < r.start) continue
            out[p] = interpolate(r.from, r.to, r.progress(now), p, state, s) ?: plain(r.from)
        }
        for (k in state.keyframes) {
            val t = k.timeline.progress(now, state.holdsEnd).first ?: continue
            for ((p, stops) in k.tracks) out[p] = sample(stops, t, p, state, s)
        }
        return out
    }

    /** A keyframe track's value at the directed progress `t` through its iteration. */
    private fun sample(stops: List<Stop>, t: Double, p: NNProp, state: State, s: NNComputedStyle): NNStyleValue {
        val j = maxOf(stops.indexOfLast { it.offset <= t }, 0)
        val a = stops[minOf(j, stops.size - 1)]
        val b = stops[minOf(j + 1, stops.size - 1)]
        val u = if (b.offset > a.offset) a.easing((t - a.offset) / (b.offset - a.offset)) else 0.0
        return interpolate(a.value, b.value, u, p, state, s) ?: plain(a.value)
    }

    /** The state's animation as a track its svg's drawing plays (null: it runs here, frame by frame): only
     *  `stroke-dashoffset` animates, by one animation or one transition whose clock started (stamped by a frame), not
     *  paused nor held for an exit. One iteration sampled at 120 per second (the direction's reversal in the samples,
     *  alternation and iterations left to the player; iOS twin: dashTrack). */
    private fun dashTrack(state: State, s: NNComputedStyle): NNSVGDashTrack? {
        if (!state.svg || state.refused || state.dormant || state.holdsEnd || state.vars.isNotEmpty()) return null
        // only a shape the drawing strokes with dashes of its own style plays one (NNSVGBuilder.shape reads the shape's
        // track): a group's (or another ancestor's) value its shapes inherit runs here, frame by frame
        val el = state.element.get() ?: return null
        if (el.tag !in NNSVGBuilder.SHAPES || s[NNProp.strokeDasharray] == NNStyleValue.Keyword("none")) return null
        val p = NNProp.strokeDashoffset
        fun count(d: Double) = Math.ceil(d * 120).toInt().coerceIn(2, 1200)
        val k = state.keyframes.singleOrNull()
        val stops = k?.tracks?.get(p)
        if (state.running.isEmpty() && k != null && k.tracks.size == 1 && stops != null) {
            val t = k.timeline
            if (t.start.isNaN() || t.held != null || t.duration <= 0 || t.iterations <= 0) return null
            val n = count(t.duration)
            val reverse = t.direction == "reverse" || t.direction == "alternate-reverse"
            return NNSVGDashTrack((0..n).map { i -> sample(stops, if (reverse) 1 - i.toDouble() / n else i.toDouble() / n, p, state, s) },
                t.start + t.delay, t.duration, t.iterations, t.direction.startsWith("alternate"),
                t.fill == "backwards" || t.fill == "both", t.fill == "forwards" || t.fill == "both")
        }
        // a transition shows its start value during its delay (its effect fills backwards), then the style's own
        val r = state.running[p]
        if (state.keyframes.isEmpty() && state.running.size == 1 && r != null && !r.start.isNaN() && r.duration > 0) {
            val n = count(r.duration)
            return NNSVGDashTrack((0..n).map { i -> interpolate(r.from, r.to, r.timing(i.toDouble() / n), p, state, s) ?: plain(r.from) },
                r.start + r.delay, r.duration, 1.0, false, true, false)
        }
        return null
    }

    /** Hands the state's animation to its svg's drawing: styled with its cascade's value while the drawing plays it.
     *  True when the element restyles. */
    private fun setNative(state: State, track: NNSVGDashTrack): Boolean {
        val el = state.element.get() ?: return false
        state.native = true
        state.paint = emptyMap()
        if (el.svgDashTrack == track) return false
        el.svgDashTrack = track // (every flush syncs each svg's signature, which covers it, whatever its style: NNInlineSVG.sync)
        el.styleDirty = true
        document.setNeedsFlush()
        return true
    }

    /** Whether the outer svg of `el` was last drawn with a filter (a picture, which plays no dash track). */
    private fun filteredSVG(el: NNElement): Boolean {
        var x = el
        while (NNSVGAnimation.isContent(x.tag, x.parent?.tag)) x = x.parent ?: break
        return x.box?.vector?.root?.hasFilters == true
    }

    /** The svg's drawing cannot play `el`'s track (a filtered svg, drawn as a picture: NNInlineSVG.drawing): it runs here
     *  again, frame by frame. nn-core. */
    fun refuseDashTrack(el: NNElement) {
        if (el.svgDashTrack == null) return
        el.svgDashTrack = null
        val state = states[el] ?: return
        state.refused = true
        state.native = false
        el.styleDirty = true
        document.setNeedsFlush()
        start()
    }

    /** The style a box lays out with: `s` with its animated values (an `aspect-ratio: auto <ratio>` element's: over its
     *  cascade's style, resolved again: dom/NNAutoRatio). */
    fun layoutStyle(el: NNElement, s: NNComputedStyle): NNComputedStyle {
        val state = states[el] ?: return s
        if (state.current.isEmpty()) return s
        val m = (el.autoRatioCascade?.first ?: s).copy()
        for ((p, v) in state.current) m[p] = v
        el.autoRatioCascade?.second?.let { NNAutoRatio.resolve(m, it) }
        return m
    }

    // MARK: frames

    private fun nextTickTime(now: Double): Double? {
        var earliest: Double? = null
        for (state in states.values) {
            if (state.native || state.dormant || state.distant) continue
            val t = state.nextChangeTime(now) ?: continue
            if (t <= now) return now
            earliest = if (earliest == null) t else minOf(earliest, t)
        }
        return earliest
    }

    private fun scheduleNext(now: Double) {
        val next = nextTickTime(now)
        if (next == null) {
            timerScheduled = false
            timerToken++
            held = false
            return
        }
        if (hidden && states.keys.none { inSight(it) }) {
            timerScheduled = false
            timerToken++
            held = true
            return
        }
        held = false
        val wait = next - now
        val delayed = document.postDelayed
        if (wait > 0.001 && delayed != null) {
            if (framePosted) return
            timerScheduled = true
            val token = ++timerToken
            val ms = maxOf(Math.ceil(wait * 1000.0).toLong(), 1L)
            delayed(ms, Runnable {
                if (token != timerToken) return@Runnable
                timerScheduled = false
                if (hidden && states.keys.none { inSight(it) }) { held = true; return@Runnable }
                tick(now())
            })
            return
        }
        timerScheduled = false
        timerToken++
        start()
    }

    private fun start() {
        if (framePosted && !held) return
        held = false
        val post = document.postFrame ?: return // the JVM harness ticks by hand
        framePosted = true
        post { if (hidden && states.keys.none { inSight(it) }) { framePosted = false; held = true } else { framePosted = false; tick(now()) } }
    }

    /** The page is out of sight (NNScreenView: another tab, a covered page, the app left), and so is every animated box (a
     *  toast stays above the next page): its next frame waits until it shows again, still counted as posted (`apply`'s
     *  `between`); the clocks run on. iOS twin: outOfSight, the display link pauses. */
    var hidden = false
        set(value) {
            field = value
            if (!value && held) scheduleNext(now())
        }
    private var held = false

    /** The outer box element representing `el` (an SVG content element's: its outer `<svg>`). */
    private fun visualElement(el: NNElement): NNElement {
        var e = el
        while (e.box == null && e.parent != null) e = e.parent!!
        return e
    }

    /** Whether the element's view (an SVG shape's: its svg's) is drawn, from nn-core: a late answer costs a frame. */
    private fun inSight(el: NNElement): Boolean {
        val e = visualElement(el)
        return e.box?.view?.let { dev.nextnative.render.NNAnimator.inSight(it) } == true
    }

    /** Elements whose animated values changed while offscreen and have not been flushed yet. */
    private val unflushedFull = LinkedHashSet<NNElement>()
    private val unflushedSVG = LinkedHashSet<NNElement>()

    private var hasDistant = false

    /** Reflow can reveal a loop after style resolution. Sample only returning paint loops on
     *  their original clocks. A changed sample needs a style pass before this flush returns. */
    fun resumeVisibleLoops(scrolling: Boolean = false): Boolean {
        if (!hasDistant) return false
        hasDistant = false
        val now = now()
        var resume = false
        var changed = false
        for ((el, state) in states) {
            if (!state.distant) continue
            val s = el.cascadeStyle ?: continue
            if (distantPaint(el, state)) { hasDistant = true; continue }
            state.distant = false
            resume = true
            val paint = values(state, s, now)
            if (paint != state.paint) {
                state.paint = paint
                restyleNext(el, schedule = false)
                if (scrolling && state.svg) unflushedSVG.add(el) else changed = true
            }
        }
        if (resume) start()
        return changed
    }

    /** Called when the viewport scrolls: flushes any offscreen animated elements that just entered the viewport band. */
    fun viewportMoved() {
        if (resumeVisibleLoops(scrolling = true)) document.setNeedsFlush()
        if (unflushedFull.isEmpty() && unflushedSVG.isEmpty()) return
        if (unflushedFull.any { nearViewport(it) }) {
            unflushedFull.clear()
            unflushedSVG.clear()
            document.setNeedsFlush()
            return
        }
        if (unflushedSVG.isNotEmpty()) {
            val ready = unflushedSVG.filter { nearViewport(it) }
            if (ready.isNotEmpty()) {
                unflushedSVG.removeAll(ready.toSet())
                if (!document.flushSVG(ready)) { unflushedSVG.clear(); document.setNeedsFlush() }
            }
        }
    }

    /** One frame: the values for `now` laid out (a flush, whose transaction carries the frames that moved). Boxes all
     *  more than a screen away from the viewport show nothing while they move, so their frames lay nothing out until one
     *  comes near or they end: each layout is the whole document's (iOS twin: NNLayoutAnimations.swift tick). SVG content
     *  paint-only changes restyle and redraw only their outer `<svg>` without a full document flush. */
    fun tick(now: Double) {
        ticking = true
        try {
            apply(now, stamp = true)
            val advancing = nextTickTime(now) != null
            if (unflushedFull.isNotEmpty() && (!advancing || unflushedFull.any { nearViewport(it) })) {
                unflushedFull.clear()
                unflushedSVG.clear()
                document.flush()
            } else if (unflushedSVG.isNotEmpty()) {
                val ready = unflushedSVG.filter { el ->
                    val st = states[el]
                    st == null || !st.advances(now) || nearViewport(el)
                }
                if (ready.isNotEmpty()) {
                    unflushedSVG.removeAll(ready.toSet())
                    if (!document.flushSVG(ready)) {
                        unflushedSVG.clear()
                        document.flush()
                    }
                }
            }
            scheduleNext(now)
        } finally { ticking = false }
    }

    /** In a frame (its own flush included): with a frame posted, the frames run (`apply`'s `between`). */
    private var ticking = false

    /** Whether `el`'s box (or an SVG content element's outer `<svg>`) is within a screen's height of the viewport. */
    private fun nearViewport(el: NNElement): Boolean {
        val outer = visualElement(el)
        val r = document.overlays.rectInViewport(outer) ?: return true
        val h = document.env.height.toFloat()
        if (r[1] + r[3] > -h && r[1] < 2 * h) return true
        if (outer.tag != "svg") return false
        // A distant SVG can still paint here through a reference or visible overflow.
        var node = el
        while (true) {
            if (node.props["id"] != null || node.tag in svgReferenced) return true
            if (node === outer) break
            node = node.parent ?: break
        }
        val style = outer.style ?: return true
        if (style[NNProp.overflowX].keyword == "visible" || style[NNProp.overflowY].keyword == "visible") return true
        // rectInViewport omits draw-time transforms, including on ancestors.
        var box = outer.box
        while (box != null) {
            if (box.animatesStacking || box.style?.let { !NNTransform.isIdentity(it) } == true) return true
            box = box.parentBox
        }
        return false
    }

    // A looping filter or clip can extend beyond its own box. Use a clipping parent's
    // bounds, and never suspend a track that can move layout or has an end to deliver.
    private fun distantPaint(el: NNElement, state: State): Boolean {
        if (state.svg) return distantSVG(el)
        val clip = el.box?.parentBox ?: return false
        val parent = clip.owner ?: return false
        val s = parent.style ?: return false
        if (state.outer || el.isPseudo || parent.box !== clip ||
            s[NNProp.overflowX].keyword !in listOf("hidden", "clip") ||
            s[NNProp.overflowY].keyword !in listOf("hidden", "clip") ||
            !state.keyframes.all { it.tracks.keys.all(paintSet::contains) } || nearViewport(parent)) return false
        var ancestor: NNBox? = clip
        while (ancestor != null) {
            val style = ancestor.owner?.style ?: return false
            if (ancestor.animatesStacking || !NNTransform.isIdentity(style) ||
                style[NNProp.position].keyword in listOf("sticky", "fixed")) return false
            ancestor = ancestor.parentBox
        }
        return true
    }

    /** Inner SVG shapes have no box. Skip only looping paint, keeping the clock running so the first
     * frame back in range samples the current time. Referenced artwork may draw elsewhere. */
    private fun distantSVG(el: NNElement): Boolean {
        var x = el
        while (NNSVGAnimation.isContent(x.tag, x.parent?.tag)) {
            if (x.props["id"] != null || x.tag in svgReferenced) return false
            x = x.parent ?: return false
        }
        // The layout box bounds the artwork only if both axes clip.
        val s = x.style ?: return false
        if (x.tag != "svg" || x.props["id"] != null || s[NNProp.overflowX].keyword == "visible" ||
            s[NNProp.overflowY].keyword == "visible" || nearViewport(x)) return false
        // rectInViewport follows layout and scrolling, not the matrices applied at draw time.
        // A running transform can also differ from the computed style on nn-core.
        var box = x.box
        while (box != null) {
            if (box.animatesStacking || box.style?.let { !NNTransform.isIdentity(it) } == true) return false
            box = box.parentBox
        }
        return true
    }

    /** Sets every animated box's values for `now` on its Yoga node; true when one changed (the document lays out). */
    fun apply(now: Double, stamp: Boolean = false): Boolean {
        var changed = false
        // between frames (a flush while frames run: a commit's, or a frame's own) the paint values stay the last
        // frame's: a value moved with the clock would restyle the element and post another flush, whose apply sees the
        // clock moved again (flushes back to back, not one a frame, for as long as one animates). The next frame sets
        // them; an element's restyle sets a new animation's or transition's first values (iOS twin: apply).
        val between = !stamp && (framePosted || timerScheduled || held || ticking)
        val it = states.entries.iterator()
        while (it.hasNext()) {
            val (el, state) = it.next()
            if (stamp && state.distant) continue
            var woke = false
            if (stamp) { // the first frame showing them: their clocks start (elapsed 0 was laid out by the flush before)
                for (k in state.keyframes) if (k.timeline.start.isNaN()) k.timeline.start = now
                for (r in state.running.values) if (r.start.isNaN()) r.start = now
                for (v in state.vars.values) if (v.first.start.isNaN()) v.first.start = now
            }
            val s = el.cascadeStyle // (the cascade's: dom/NNAutoRatio)
            val box = el.box
            if (state.element.get() == null || s == null) { it.remove(); continue }
            if (state.svg) {
                val rendered = rendered(el, document)
                if (rendered == null) { it.remove(); continue }
                if (!rendered) { // ends while not rendered (no display link restyling a hidden spinner)
                    if (!state.dormant && sleep(state, true)) { unflushedFull.add(el); changed = true }
                    continue
                }
                if (state.dormant) { // shown again: its animations start over
                    state.dormant = false
                    updateKeyframes(state, s, document.styles, now)
                    if (state.isIdle) { it.remove(); continue }
                    for (p in NNSVGAnimation.props) state.base[p] = s[p]
                    scheduleNext(now)
                    woke = true
                }
                if (state.native || state.distant) continue // played by the drawing or waiting for the viewport
                val track = dashTrack(state, s)
                if (track != null) {
                    // (the svg's last drawing, built by the flush that showed the first frame: a filtered one is a picture, which
                    // cannot play it; one that becomes filtered later refuses it: NNInlineSVG.drawing)
                    if (!filteredSVG(el)) { if (setNative(state, track)) { unflushedFull.add(el); changed = true }; continue }
                    state.refused = true
                }
            } else if (state.dormant || box == null || box.placement == null || box.isReleased || s.display == "none") { // (iOS: a restyled box's placement)
                // not laid out: ends under `display: none` (shown again it starts over: `wake`); one without a box (a
                // virtual list's row away) is dropped
                val rendered = rendered(el, document)
                if (rendered == false) {
                    if (!state.dormant && sleep(state, true)) { unflushedFull.add(el); changed = true }
                    document.invalidatePlacement(el)
                } else if (rendered == null || (box == null || box.isReleased) && !state.dormant) it.remove()
                continue
            }
            // Layout still has to observe removal and display:none above a suspended loop.
            if (state.distant) continue
            // Do this before restyleNext, which posts its own flush even if tick skips layout.
            if (stamp && !woke && !state.holdsEnd && state.running.isEmpty() && state.vars.isEmpty() && state.keyframes.isNotEmpty() &&
                state.keyframes.all { it.timeline.iterations.isInfinite() } && distantPaint(el, state)) {
                state.distant = true
                hasDistant = true
                continue
            }
            val hold = between && !woke
            // Hold the last frame unless wake cleared the first sample or Yoga measured an intrinsic endpoint.
            if (state.pendingWakeLayout) state.pendingWakeLayout = false
            else if (hold && state.measured.isEmpty()) continue
            if (!hold && !state.active(now)) { // (held: ended by the next frame, with its end value)
                state.running.clear()
                state.vars.clear()
                // finished keyframes stay (not replayed by a restyle); one styled with paint values stays until the
                // restyle that drops them: without it, that restyle would take the last animated value for the
                // before-change value and start a transition to the end again (one per frame, never reaching it)
                if (state.keyframes.isEmpty() && state.paint.isEmpty()) it.remove()
            }
            val (v, paint) = split(values(state, s, now), state) // a finished animation filling forwards (or both) holds its end
            if (!hold && paint != state.paint) { // restyled with them (paintStyle) by the next flush
                state.paint = paint
                restyleNext(el, schedule = !stamp)
                if (state.svg && state.vars.isEmpty() && state.current.isEmpty() && !woke) unflushedSVG.add(el) else unflushedFull.add(el)
                changed = true
            }
            val vars = if (hold) state.varValues else varValues(state, now)
            if (vars != state.varValues) { // restyled with them (NNStyleResolver.compute animatedVars) by the next flush
                state.varValues = vars
                restyleNext(el, schedule = !stamp)
                unflushedFull.add(el)
                changed = true
            }
            if (v == state.current || box == null || box.placement == null) continue
            state.current = v
            val m = layoutStyle(el, box.tablePart.adjust(el.style ?: s)) // (layout's resolved style: dom/NNAutoRatio)
            document.applyLayoutStyle(box, m)
            document.markNeedsSync(el) // including the last sample, when states may now be empty
            box.animatedStyle = if (v.isEmpty()) null else m // what its container measures of it (a flex item's min-content)
            unflushedFull.add(el)
            changed = true
        }
        return changed
    }

    /** After the document's layout: keyword endpoints measured (the boxes laid out with the keyword once), then the
     *  values for `now`; true when the document lays out again. */
    fun afterLayout(layout: () -> Unit): Boolean {
        if (waiters.isNotEmpty()) scheduleWait() // after the flush that starts what they wait for
        if (states.isEmpty()) return false
        for ((el, state) in states.entries.map { it.key to it.value }) { // laid out again
            if (state.dormant && !state.svg && el.box?.placement != null && el.box?.isReleased == false && rendered(el, document) == true) wake(state, el)
        }
        if (needsMeasure) {
            needsMeasure = false
            val measuring = ArrayList<Triple<State, NNBox, Map<NNProp, String>>>()
            for ((el, state) in states) {
                val s = el.cascadeStyle ?: continue
                val box = el.box ?: continue
                if (box.placement == null) continue
                val keywords = HashMap<NNProp, String>()
                for (p in listOf(NNProp.width, NNProp.height)) {
                    val endpoints = state.keyframes.flatMap { k -> k.tracks[p]?.map { it.value } ?: emptyList() } +
                        (state.running[p]?.let { listOf(it.from, it.to) } ?: emptyList())
                    endpoints.firstOrNull { isKeywordEndpoint(it, s) }?.let(::keyword)?.let { keywords[p] = it }
                }
                if (keywords.isEmpty()) continue
                val m = layoutStyle(el, box.tablePart.adjust(el.style ?: s)).copy()
                for ((p, k) in keywords) m[p] = NNStyleValue.Keyword(k)
                document.applyLayoutStyle(box, m)
                measuring.add(Triple(state, box, keywords))
            }
            if (measuring.isNotEmpty()) {
                layout()
                for ((state, box, keywords) in measuring) {
                    val content = box.owner?.style?.get(NNProp.boxSizing)?.keyword == "content-box"
                    for (p in keywords.keys) {
                        val horizontal = p == NNProp.width
                        var size = (if (horizontal) box.layoutFrame[2] else box.layoutFrame[3]).toDouble()
                        if (content) size -= if (horizontal) (box.insets[0] + box.insets[2]).toDouble() else (box.insets[1] + box.insets[3]).toDouble()
                        state.measured[p] = maxOf(size, 0.0)
                    }
                    state.current = emptyMap() // set again below
                }
            }
        }
        return apply(now())
    }

    /** The document restyled: keyword endpoints are measured again after its layout (their content may have changed). */
    fun contentChanged() { if (states.values.any { it.measured.isNotEmpty() }) needsMeasure = true }

    // MARK: animationsEnd

    /** The element's handlers changed: it waits for `animationsEnd` now (and holds its animations' last frames), or no more. */
    fun eventsChanged(el: NNElement) {
        val waits = waits(el)
        states[el]?.holdsEnd = waits
        el.holdsAnimationEnd = waits // its RenderNode exit holds its last frame too
        if (waits) waitFor(el) else waiters.remove(el)
        document.setNeedsFlush()
    }

    private fun waitFor(el: NNElement) { if (!waiters.containsKey(el)) waiters[el] = 0 }

    private fun scheduleWait() {
        if (waitScheduled) return
        waitScheduled = true
        document.scheduleAfter(0, Runnable { checkWaiters() })
    }

    /** Dispatches `animationsEnd` to the waiting elements whose animations (layout and RenderNode) ended; looks again
     *  when the next one ends (main stamps a keyframe animation's start with the frame that shows it: a frame later). */
    private fun checkWaiters() {
        waitScheduled = false
        val now = now()
        val nanos = System.nanoTime()
        var next: Double? = null
        val it = waiters.entries.iterator()
        while (it.hasNext()) {
            val (el, polls) = it.next()
            if (!waits(el) || document.element(el.id) !== el) { it.remove(); continue }
            var end: Double? = states[el]?.end(now) ?: now
            val box = el.box
            if (box != null) {
                box.transitions?.endNanos(nanos)?.let { e -> end = end?.let { maxOf(it, now + (e - nanos) / 1e9) } }
                for (tl in box.animations?.timelines ?: emptyList()) {
                    if (tl.iterations.isInfinite() || tl.paused) continue
                    if (tl.startNanos < 0) { if (polls < 30) end = end?.let { maxOf(it, now + 1.0 / 60) }; continue }
                    tl.endNanos()?.let { e -> end = end?.let { maxOf(it, now + (e - nanos) / 1e9) } }
                }
            }
            val e = end ?: continue // infinite: never
            if (e > now + 0.001) {
                waiters[el] = polls + 1
                next = minOf(next ?: e, e)
                continue
            }
            it.remove()
            document.schedule(Runnable { if (document.element(el.id) === el) document.dispatch("animationsEnd", el, emptyMap(), bubbles = false) })
        }
        val n = next ?: return
        waitScheduled = true
        document.scheduleAfter(maxOf(Math.ceil((n - now) * 1000).toLong(), 1L), Runnable { checkWaiters() })
    }
}

package dev.nextnative.dom

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/** One reading of the scroll specs for both twins (iOS: DOM/NNScrollMath.swift, lockstep; the same vectors run in
 *  ios/Tests/DOM and android/tests ScrollMathTests.kt): CSSOM View's scroll-into-view position (Element.scrollIntoView,
 *  element.focus(), a fragment's scroll) and CSS Scroll Snap 1's snap positions and their choice where a drag or a
 *  fling lets go (render/NNSnapScroller; iOS's NNScrollSnap). One axis at a time, in CSS px. No Android imports (the JVM
 *  suite compiles it). */
object NNScrollMath {
    /** A scroll offset in device px laid out at density `from`, at density `to` (the display's changed while the app runs:
     *  NNScreen.apply): the same offset in CSS px, which the document keeps. Android only (an iPhone's scale is fixed). */
    fun rescaled(px: Int, from: Float, to: Float): Int = if (from <= 0f || from == to) px else Math.round(px / from * to)

    /** CSSOM View §3.2 "determine the scroll-into-view position", one axis: how far the scroll position moves for the
     *  element's edges a…b (its border box outset by its scroll-margin) to take `align` (start | center | end |
     *  nearest; Chrome's center-if-needed) in the scrollport p…q (its padding box inset by its scroll-padding), both in
     *  the same coordinates. `flip`: the axis starts at its high edge (the inline axis of a `direction: rtl` scroll container). */
    fun delta(a: Double, b: Double, p: Double, q: Double, align: String, flip: Boolean = false): Double {
        if (flip) return -delta(-b, -a, -q, -p, align)
        val size = b - a; val port = q - p
        return when (align) {
            "start" -> a - p
            "end" -> b - q
            "center" -> (a + b) / 2 - (p + q) / 2
            // Chrome's scrollIntoViewIfNeeded(true): in view as it is, out of view centred, partly: nearest
            "center-if-needed" -> if (a >= p && b <= q) 0.0 else if (b <= p || a >= q) (a + b) / 2 - (p + q) / 2 else delta(a, b, p, q, "nearest")
            else -> when { // nearest: edge A / B are the start / end edges
                a < p && b > q -> 0.0 // the element covers the scrollport: as it is
                a < p && size <= port || b > q && size > port -> a - p
                a < p && size > port || b > q && size <= port -> b - q
                else -> 0.0 // in view
            }
        }
    }

    /** Next 16.4's scroll after a navigation (layout-router `InnerScrollHandler`): `top` is the new segment's top in the
     *  viewport (the smallest top of its first-level boxes) at the page offset `offset`, `padding` the root's
     *  scroll-padding-top, `viewport` the viewport's height. 0: it stays (that top is in padding…viewport); 1: the page
     *  goes to its top, which shows it so; 2: to its top, then the segment's first element scrolls into view. */
    fun segmentScroll(top: Double, offset: Double, padding: Double, viewport: Double): Int {
        fun shown(t: Double) = t >= padding && t <= viewport
        if (shown(top)) return 0
        return if (shown(top + offset)) 1 else 2
    }

    /** CSS Scroll Snap 1 §6.2, one axis: the scroll offset that aligns a snap area spanning lo…hi (its border box outset
     *  by its scroll-margin, in the scroll content's coordinates; offset 0 = the content's start) at `align` in the
     *  snapport: the `viewport` long scrollport inset by `padLo`/`padHi` scroll-padding (physical: left/right, top/bottom).
     *  `flip`: right-to-left (start is the right edge). null for `none`. */
    fun snapPosition(lo: Double, hi: Double, align: String, viewport: Double, padLo: Double, padHi: Double, flip: Boolean = false): Double? =
        when (if (flip) (if (align == "start") "end" else if (align == "end") "start" else align) else align) {
            "start" -> lo - padLo
            "end" -> hi - (viewport - padHi)
            "center" -> (lo + hi) / 2 - (padLo + (viewport - padLo - padHi) / 2)
            else -> null
        }

    /** Where a scroll that lets go at `current` (heading for `target`, the fling's natural end; `velocity` signed, in the
     *  offset's direction, 0 after a drag) comes to rest: `mandatory` the snap position nearest the target, a fling going
     *  at least to the next one in its direction; `proximity` only one within a third of the snapport, else the target.
     *  A position with `scroll-snap-stop: always` (`stops`) is not passed over (§6.2.1). Offsets clamp to lo…hi (the
     *  scroll range; RTL: negative lo). */
    fun choose(positions: List<Double>, stops: List<Boolean>, current: Double, target: Double, velocity: Double,
               lo: Double = 0.0, hi: Double, viewport: Double, mandatory: Boolean): Double {
        val at = ArrayList<Double>(); val stop = ArrayList<Boolean>()
        for ((i, p) in positions.withIndex()) {
            val c = min(max(p, lo), hi); val s = i < stops.size && stops[i]
            val j = at.indexOfFirst { abs(it - c) < 0.5 }
            if (j >= 0) stop[j] = stop[j] || s else { at.add(c); stop.add(s) }
        }
        if (at.isEmpty()) return target
        fun nearest(list: List<Double>) = list.minByOrNull { abs(it - target) }
        var pick = nearest(at)!!
        if (mandatory && abs(velocity) >= 0.05) {
            // every fling the platform reports goes on (Chrome 157 from 0.04 CSS px/ms with exact event timestamps; Chrome on
            // Android and Android's own minimum fling velocity: 0.05 = 50 dp/s; a drag that rests before the lift is 0: tpcr-motion-scroll-skeptic)
            // a fling goes at least to the next position in its direction (as paging does)
            val ahead = at.filter { if (velocity > 0) it > current + 0.5 else it < current - 0.5 }
            val a = nearest(ahead)
            if (a != null && (if (velocity > 0) pick <= current + 0.5 else pick >= current - 0.5)) pick = a
        }
        // scroll-snap-stop: always: the first such position between where it let go and the pick holds it
        val forward = pick > current
        val passed = at.indices.filter { stop[it] && (if (forward) at[it] > current + 0.5 && at[it] < pick - 0.5 else at[it] < current - 0.5 && at[it] > pick + 0.5) }
        passed.minByOrNull { abs(at[it] - current) }?.let { pick = at[it] }
        if (!mandatory && abs(pick - target) > viewport / 3) return target
        return pick
    }

    /** Whether a container at rest at `current` rests on the snap position `position` (the one nearest it): a `mandatory`
     *  one always does; a `proximity` one only within the range `choose` snaps in (a third of the snapport). Beyond it
     *  the container rests free, between positions: a relayout (a resize) keeps its offset instead of following an area. */
    fun restsOn(position: Double, current: Double, viewport: Double, mandatory: Boolean): Boolean =
        mandatory || abs(position - current) <= viewport / 3

    /** CSS Scroll Anchoring 1 §2.3 in an overflow box: its offset after a layout that moved its anchor by `moved`, within
     *  0…`range`. From `before`, its offset before the layout: a virtual list inside it that scrolled it during the
     *  layout (`now`) for rows above the anchor moved the anchor by as much, so it is not anchored twice. When the
     *  anchor is that list (`anchorIsList`: it spans the box's top), its correction for its own rows stays. */
    fun anchoredOffset(before: Double, now: Double, moved: Double, anchorIsList: Boolean, range: Double, previousRange: Double): Double {
        // ScrollView may temporarily pass an edge during a fling. When the geometry and position
        // are unchanged, leave that overshoot to Android's spring.
        if (moved == 0.0 && before == now && previousRange == range) return now
        return min(max((if (anchorIsList) now else before) + moved, 0.0), max(range, 0.0))
    }
}

package dev.nextnative.render

import android.view.MotionEvent
import android.view.ViewGroup
import android.widget.OverScroller
import dev.nextnative.dom.NNScrollMath
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import kotlin.math.abs
import kotlin.math.roundToInt

/** CSS scroll snap on a scroll container (`scroll-snap-type`, `scroll-padding`), as nn-core resolves it (NNBox.paint):
 *  `x`/`y` the axes it snaps, `padding` CSS px (top, right, bottom, left), `rtl` its direction. */
class NNSnapSpec(@JvmField val x: Boolean, @JvmField val y: Boolean, @JvmField val mandatory: Boolean, @JvmField val padding: FloatArray,
                 @JvmField val rtl: Boolean) {
    companion object {
        fun of(s: NNComputedStyle): NNSnapSpec? {
            val type = s[NNProp.scrollSnapType].keyword ?: return null
            if (type == "none") return null
            val parts = type.split(" ")
            val axis = parts[0]
            fun px(p: NNProp) = (s[p].number ?: 0.0).toFloat()
            return NNSnapSpec(axis == "x" || axis == "both" || axis == "inline", axis == "y" || axis == "both" || axis == "block",
                parts.getOrNull(1) == "mandatory",
                floatArrayOf(px(NNProp.scrollPaddingTop), px(NNProp.scrollPaddingRight), px(NNProp.scrollPaddingBottom), px(NNProp.scrollPaddingLeft)), s.isRTL)
        }
    }
}

/** A snap area (`scroll-snap-align` other than none on a box inside a snapping one): its block (y) and inline (x) alignment,
 *  `scroll-snap-stop: always`, `scroll-margin` CSS px (top, right, bottom, left). */
class NNSnapArea(@JvmField val alignY: String, @JvmField val alignX: String, @JvmField val stop: Boolean, @JvmField val margin: FloatArray) {
    companion object {
        fun of(s: NNComputedStyle): NNSnapArea? {
            val a = s[NNProp.scrollSnapAlign].keyword ?: return null
            if (a == "none") return null
            val parts = a.split(" ")
            fun px(p: NNProp) = (s[p].number ?: 0.0).toFloat()
            return NNSnapArea(parts[0], parts.getOrElse(1) { parts[0] }, s[NNProp.scrollSnapStop].keyword == "always",
                floatArrayOf(px(NNProp.scrollMarginTop), px(NNProp.scrollMarginRight), px(NNProp.scrollMarginBottom), px(NNProp.scrollMarginLeft)))
        }
    }
}

/**
 * CSS scroll snap for an overflow box's framework scroll view (NNHScroll / NNVScroll; no AndroidX): where a fling or a
 * drag lets go, the box comes to rest on a snap position, as Chrome on Android does. The positions and their choice are
 * dom/NNScrollMath's (the reading iOS's NNScrollSnap shares): mandatory picks the position nearest the fling's natural
 * end (the ScrollView's own OverScroller physics, run on a twin), never behind its direction; proximity only within a
 * third of the snapport; `scroll-snap-stop: always` is not passed over. Snap areas are the boxes with an alignment whose
 * nearest scroll container it is, at any depth (CSS Scroll Snap 1, as on iOS); the move there is its own OverScroller,
 * stepped from the host's computeScroll. `page`: the page's scroll view (NNPageScrollView), `source` the root's box view
 * (the root element's `scroll-snap-type` is the viewport's), its snapport inside the padding (the system bars).
 */
internal class NNSnapScroller(private val host: ViewGroup, private val vertical: Boolean, private val page: Boolean = false,
                              private val source: () -> NNBoxView?) {
    private val probe = OverScroller(host.context)
    private val mover = OverScroller(host.context)
    private var flung = false

    private val spec: NNSnapSpec? get() = source()?.paint?.snap?.takeIf { if (vertical) it.y else it.x }

    /** Where a programmatic scroll to `to` px comes to rest (CSS Scroll Snap 1: the snap position nearest it, as
     *  Chrome; also a re-snap after a layout change); `to` when the box does not snap on this axis. A scroll to a place
     *  passes over `scroll-snap-stop: always` (§6.2: an intended end position; Chrome 158), scrollBy and an arrow or page key (`by`: it has a
     *  direction) does not. */
    fun snapped(to: Int, by: Boolean = false): Int {
        val s = spec ?: return to
        return target(s, if (!by) to else if (vertical) host.scrollY else host.scrollX, to, 0.0)
    }

    /** The move to a snap position is running (computeScroll steps it). */
    val moving: Boolean get() = !mover.isFinished

    /** ScrollView.fling: snaps instead (true) when the box snaps on this axis. */
    fun fling(velocity: Int): Boolean {
        val s = spec ?: return false
        flung = true
        val at = if (vertical) host.scrollY else host.scrollX
        val max = range()
        probe.fling(if (vertical) 0 else at, if (vertical) at else 0, if (vertical) 0 else velocity, if (vertical) velocity else 0,
            0, if (vertical) 0 else max, 0, if (vertical) max else 0)
        val natural = if (vertical) probe.finalY else probe.finalX
        probe.forceFinished(true)
        moveTo(target(s, at, natural, velocity.toDouble()))
        return true
    }

    /** A drag let go without a fling (ACTION_UP / CANCEL after the host's own handling): snap from where it is. */
    fun touch(ev: MotionEvent) {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> { mover.forceFinished(true); flung = false }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                val s = spec
                if (!flung && s != null) { val at = if (vertical) host.scrollY else host.scrollX; moveTo(target(s, at, at, 0.0)) }
                flung = false
            }
        }
    }

    /** The host's computeScroll: steps the move (true while it runs). */
    fun step(): Boolean {
        if (!mover.computeScrollOffset()) return false
        if (vertical) host.scrollTo(host.scrollX, mover.currY) else host.scrollTo(mover.currX, host.scrollY)
        host.postInvalidateOnAnimation()
        return true
    }

    private fun range(): Int {
        val c = host.getChildAt(0) ?: return 0
        if (page) return maxOf(0, c.height + host.paddingTop + host.paddingBottom - host.height)
        return if (vertical) maxOf(0, c.height - host.height) else maxOf(0, c.width - host.width)
    }

    private fun moveTo(to: Int) {
        val at = if (vertical) host.scrollY else host.scrollX
        if (to == at) return
        // 250 ms, longer with the distance (0.4 ms a dp), 600 ms at most
        val ms = (250 + abs(to - at) / host.resources.displayMetrics.density * 0.4f).roundToInt().coerceAtMost(600)
        mover.startScroll(if (vertical) host.scrollX else at, if (vertical) at else host.scrollY, if (vertical) 0 else to - at, if (vertical) to - at else 0, ms)
        host.postInvalidateOnAnimation()
    }

    /** The snap area the box rests on (the one whose snap position is nearest its offset), or null: a resize re-snaps
     *  to it (CSS Scroll Snap 1 re-snaps to the same target after a layout change, as Chrome keeps a gallery's photo
     *  across a fold; the nearest position of the new layout would be another photo). A proximity box resting between
     *  positions (out of its snap range) rests on none: it keeps its offset, as Chrome (NNScrollMath.restsOn). */
    fun resting(): android.view.View? {
        val s = spec ?: return null
        val at = (if (vertical) host.scrollY else host.scrollX).toDouble()
        val viewport = (if (vertical) host.height else host.width).toDouble() - snapport(s)
        return areas(s).minByOrNull { abs(it.first - at) }?.takeIf { NNScrollMath.restsOn(it.first, at, viewport, s.mandatory) }?.third
    }

    /** Rests the box on `area`'s snap position in the present layout (no animation). */
    fun restOn(area: android.view.View) {
        val s = spec ?: return
        val to = areas(s).firstOrNull { it.third === area }?.first?.roundToInt()?.coerceIn(0, range()) ?: return
        if (vertical) host.scrollTo(host.scrollX, to) else host.scrollTo(to, host.scrollY)
    }

    /** The resting offset (px) for a scroll that lets go at `at`, heading for `natural`. */
    private fun target(s: NNSnapSpec, at: Int, natural: Int, velocity: Double): Int {
        val a = areas(s)
        if (a.isEmpty()) return natural
        val viewport = (if (vertical) host.height else host.width).toDouble() - snapport(s)
        // choose() takes CSS px/ms (iOS: UIKit's pt/ms); `velocity` is the OverScroller's device px/s
        val d = source()?.density?.toDouble() ?: 1.0
        val pick = NNScrollMath.choose(a.map { it.first }, a.map { it.second }, at.toDouble(), natural.toDouble(), velocity / 1000 / d, 0.0, range().toDouble(), viewport, s.mandatory)
        return pick.roundToInt()
    }

    /** The borders and padding outside the snapport on this axis (px). */
    private fun snapport(s: NNSnapSpec): Double {
        val owner = source() ?: return 0.0
        val d = owner.density.toDouble()
        val bw = owner.paint.borderWidths
        return if (page) (host.paddingTop + host.paddingBottom).toDouble() else ((if (vertical) bw[0] + bw[2] else bw[3] + bw[1]) * d)
    }

    /** The snap positions (px), their `scroll-snap-stop: always` and their areas' views. */
    private fun areas(s: NNSnapSpec): List<Triple<Double, Boolean, android.view.View>> {
        val content = host.getChildAt(0) as? ViewGroup ?: return emptyList()
        val owner = source() ?: return emptyList()
        val d = owner.density.toDouble()
        // the snapport: an overflow box's padding box (the areas' offsets and the scroll view's size count the borders);
        // the page's viewport inside its padding (its content starts there)
        val bw = owner.paint.borderWidths
        val b0 = if (page) 0.0 else (if (vertical) bw[0] else bw[3]) * d
        val viewport = (if (vertical) host.height else host.width).toDouble() - snapport(s)
        val out = ArrayList<Triple<Double, Boolean, android.view.View>>()
        fun walk(g: ViewGroup, ox: Int, oy: Int) {
            for (i in 0 until g.childCount) {
                val v = g.getChildAt(i)
                if (v.visibility != android.view.View.VISIBLE) continue
                val x = ox + v.left; val y = oy + v.top
                if (v !is NNBoxView) { if (v is ViewGroup && v !is android.widget.ScrollView && v !is android.widget.HorizontalScrollView) walk(v, x - v.scrollX, y - v.scrollY); continue }
                val a = v.paint.snapArea
                if (a != null) {
                    val m = a.margin
                    // the area is its transformed border box's bounds (CSS Scroll Snap 1 §5.1; iOS converts its bounds)
                    val r = android.graphics.RectF(0f, 0f, v.width.toFloat(), v.height.toFloat())
                    v.baseMatrix?.mapRect(r)
                    val lo = (if (vertical) y + r.top - m[0] * d else x + r.left - m[3] * d) - b0
                    val hi = (if (vertical) y + r.bottom + m[2] * d else x + r.right + m[1] * d) - b0
                    NNScrollMath.snapPosition(lo, hi, if (vertical) a.alignY else a.alignX, viewport,
                        (if (vertical) s.padding[0] else s.padding[3]) * d, (if (vertical) s.padding[2] else s.padding[1]) * d, flip = !vertical && s.rtl)?.let {
                        out.add(Triple(it, a.stop, v))
                    }
                }
                if (v.scrollHost == null && !v.paint.clipPort) walk(v, x, y) // a scroll container's areas are its own
            }
        }
        walk(content, 0, 0)
        return out
    }
}

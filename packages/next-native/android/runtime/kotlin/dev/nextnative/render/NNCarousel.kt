// A carousel's viewport: an overflow box whose element has `$nnCarousel` (the Embla shim, src/runtime/shims/embla.js)
// {axis "x"|"y", snaps (scroll offsets, CSS px), loop (the period: Embla's content size; 0: none), skip, drag,
// threshold, duration, drift}, the twin of ios/Runtime/DOM/NNCarousel.swift. The framework's scroll view drags it
// (NNHScroll / NNVScroll: HorizontalScrollView / ScrollView, as every overflow box's); this decides where a drag comes
// to rest and moves it otherwise, on main:
//   * a release rests on a snap as Embla's DragHandler picks it: its force (the finger's velocity in CSS px/ms × 400, a
//     flick above 0.1 px/ms) under `threshold` goes to the snap nearest the offset plus the force, a stronger one to
//     the snap after the selected one (the one it rested on, or headed for when the finger caught it; skipSnaps, once
//     the drag passed another snap: the nearest half way to the force's): model/NNCarouselSnaps; no snaps (dragFree):
//     where the framework's fling ends. It glides there on an ease-out that starts at the finger's velocity. A finger
//     that lifts without dragging it (a tap, or the page took the touch) leaves it on the snap nearest the offset, with
//     Embla's scroll body (Embla's up()).
//   * the scroll content reaches the slides' end: they overflow the container (shadcn's `-ml-4` one is the viewport's
//     width), which the extent of the viewport's children does not count.
//   * scrollTo (forms.js → NNFormsBridge "scrollTo" {x|y, duration} → NNScreen) animates with Embla's scroll body (per
//     1/60 s: velocity += distance / duration, × 0.68) from Choreographer frames on Embla's clock (model/NNFrameSteps:
//     whole 1/60 s steps as the frames' time adds up, rendered between the last two; a 120 Hz display steps every
//     second frame); a touch stops it.
//   * a loop never ends: the content is 2·span+1 periods long, logical offset 0 at `base`, and each slide view (the
//     container's children) is translated by whole periods to the copy whose centre is nearest the viewport's; at rest
//     the offset comes back into the first period (the same picture). nn-core reads logical offsets.
//   * drift (auto-scroll): `drift` CSS px per 1/60 s (of that clock's time) while untouched, from a float position (the
//     scroll offset is whole px), a loop's within its first period; a touch pauses it until the next config. `drag`
//     false (watchDrag): touches do nothing, as Embla's.
// `target` (CSS px, logical) while a release or scrollTo heads somewhere, `held` while a finger is down: geometry's
// scrollTarget / scrollHeld (forms/NNFormsBridge, read on nn-core).
package dev.nextnative.render

import android.content.Context
import android.view.Choreographer
import android.view.MotionEvent
import android.view.View
import android.widget.HorizontalScrollView
import android.widget.OverScroller
import android.widget.ScrollView
import dev.nextnative.model.NNCarouselSnaps
import dev.nextnative.model.NNFrameSteps
import dev.nextnative.model.NNValue
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** `$nnCarousel` as the paint record carries it to main (NNBox.paint), CSS px. */
data class NNCarouselSpec(val vertical: Boolean, val snaps: List<Float>, val period: Float, val skip: Boolean, val drag: Boolean,
                          val threshold: Float, val duration: Float, val drift: Float, val start: Float? = null) {
    companion object {
        fun of(o: Map<String, NNValue>?): NNCarouselSpec? = o?.let {
            NNCarouselSpec(it["axis"]?.string == "y", it["snaps"]?.array?.mapNotNull { v -> v.number?.toFloat() } ?: emptyList(),
                max(0f, it["loop"]?.number?.toFloat() ?: 0f), it["skip"]?.bool == true, it["drag"]?.bool != false,
                it["threshold"]?.number?.toFloat() ?: 50f, max(1f, it["duration"]?.number?.toFloat() ?: 25f), it["drift"]?.number?.toFloat() ?: 0f,
                it["start"]?.number?.toFloat())
        }
    }
}

class NNCarousel(private val box: NNBoxView, private var d: Float) : Choreographer.FrameCallback {
    var spec = NNCarouselSpec(false, emptyList(), 0f, false, true, 50f, 25f, 0f)
        private set
    /** A loop's raw offset (px) of logical 0. */
    private var base = 0f
    @Volatile var target: Float? = null
        private set
    @Volatile var held = false
    /** The snap a release goes on from (Embla's selected index, px): where a caught release or scrollTo was heading,
     *  else the one nearest the drag's start. */
    private var dragFrom = 0f
    private var downRaw = 0
    private var flung = false
    // Embla's scroll body (to, at, velocity px per 1/60 s, duration, the location before the last step), or a release's
    // glide (from, to, start ns, duration ns)
    private var body: FloatArray? = null
    private var glide: DoubleArray? = null
    private var driftPaused = false
    /** JS's last jump (px, logical) that the content was too short to take: applied again when it grows (a startIndex's
     *  jump comes before the slides' frames, which make the content long enough: checkExtent), until it lands. */
    private var jump: Float? = null
    private var ticking = false
    private var clock = NNFrameSteps()
    /** Drift's position (px, logical): the scroll offset drops its fraction. */
    private var driftAt: Float? = null
    private var snaps = NNCarouselSnaps(emptyList(), 0f)

    private val host: View? get() = box.scrollHost
    private val raw: Int get() = host.let { if (it is HorizontalScrollView) it.scrollX else if (it is ScrollView) it.scrollY else 0 }
    private val viewSize: Int get() = host?.let { if (spec.vertical) it.height else it.width } ?: 0
    private val maxRaw: Int get() = box.scrollContent?.let { c -> max(0, if (spec.vertical) c.height - viewSize else c.width - viewSize) } ?: 0
    /** The logical offset (px). */
    private val offset: Float get() = raw - base
    /** A raw scroll offset (the view's scroll listener) as nn-core sees it: logical px. */
    fun logical(rawPx: Int): Int = (rawPx - base).roundToInt()

    /** `fresh`: the carousel attaches (a new one, or a new scroll view): at `start` (startIndex's snap), else where it is. */
    fun configure(s: NNCarouselSpec, fresh: Boolean) {
        val logical = if (fresh && s.start != null) s.start * d else offset
        spec = s
        snaps = NNCarouselSnaps(s.snaps.map { it * d }, s.period * d)
        if (fresh && s.start != null) jump = logical // again once the slides' frames make the content long enough
        driftPaused = false
        base = if (s.period > 0) s.period * d * SPAN else 0f
        box.refreshExtent() // a loop's content length before the offset moves into it
        setOffset(clamp(logical))
        tile()
        updateTicking()
        if (fresh) box.post { checkExtent() }
    }

    /** The display's density changed while the app runs (NNBoxView.densityChanged, before the ops at the new one): the
     *  same logical place once the content has its new length. */
    fun densityChanged(to: Float) {
        val at = offset / d * to
        d = to
        configure(spec, fresh = false)
        jump = at
        box.post { checkExtent() }
    }

    /** The scroll content's length along the axis for the layout's (px). */
    fun extent(layout: Int): Int {
        if (spec.period > 0) return max(layout, (spec.period * d * (2 * SPAN + 1)).roundToInt())
        val container = container() ?: return layout
        var end = 0
        val slides = container.contentView
        for (i in 0 until slides.childCount) { val s = slides.getChildAt(i) as? NNBoxView ?: continue; end = max(end, if (spec.vertical) s.bottom else s.right) }
        return max(layout, end + if (spec.vertical) container.top else container.left)
    }

    /** The slides' extent changed since the viewport was framed: its content again. */
    fun checkExtent() {
        if (extent(box.layoutLength(spec.vertical)) != box.scrollLength(spec.vertical)) box.refreshExtent()
        jump?.let { j -> val c = clamp(j); if (abs(offset - c) > 0.5f) setOffset(c); if (c == j) jump = null }
    }

    private fun container(): NNBoxView? {
        val content = box.contentView // (after the scroll view went: detach's tile)
        return (0 until content.childCount).map { content.getChildAt(it) }.firstOrNull { it is NNBoxView } as? NNBoxView
    }

    private fun setOffset(v: Float) {
        val to = (base + v).roundToInt()
        when (val h = host) { is HorizontalScrollView -> if (h.scrollX != to) h.scrollTo(to, 0); is ScrollView -> if (h.scrollY != to) h.scrollTo(0, to) }
    }
    private fun clamp(v: Float): Float = if (spec.period > 0) v else min(max(v, 0f), maxRaw.toFloat())

    /** Each slide view at the copy of the loop whose centre is nearest the viewport's (no loop: where layout put it). */
    fun tile() {
        val container = container() ?: return
        val p = spec.period * d
        val centre = offset + viewSize / 2f
        val slides = container.contentView
        for (i in 0 until slides.childCount) {
            val slide = slides.getChildAt(i) as? NNBoxView ?: continue
            val lo = if (spec.vertical) container.top + slide.top else container.left + slide.left
            val size = if (spec.vertical) slide.height else slide.width
            val shift = if (p > 0) base + p * Math.round((centre - lo - size / 2f) / p).toFloat() else 0f
            if (spec.vertical) { if (slide.translationY != shift) slide.translationY = shift } else if (slide.translationX != shift) slide.translationX = shift
        }
    }

    /** The element is no carousel any more: slides where layout puts them. */
    fun detach() {
        spec = spec.copy(period = 0f, drift = 0f)
        base = 0f; body = null; glide = null; target = null
        tile()
        updateTicking()
    }

    // MARK: touches (NNHScroll / NNVScroll)

    fun before(ev: MotionEvent) {
        if (ev.actionMasked != MotionEvent.ACTION_DOWN || !spec.drag) return
        flung = false
        held = true
        jump = null
        dragFrom = target?.let { it * d } ?: snaps.nearest(offset) // (the snap a caught release or scrollTo heads for)
        if (body != null || glide != null) { body = null; glide = null; target = null } // a finger catches it, as Embla's pointerDown
        driftPaused = true
        downRaw = raw
        updateTicking()
    }

    fun after(ev: MotionEvent) {
        val a = ev.actionMasked
        if (a != MotionEvent.ACTION_UP && a != MotionEvent.ACTION_CANCEL || !held) return
        held = false
        if (!flung && raw != downRaw) release(0f) // let go without a fling: the nearest snap
        else if (!flung) { // a tap, or the page took the touch: to the snap nearest the offset (Embla's up(), duration 25)
            val to = if (spec.snaps.isEmpty()) offset else clamp(snaps.nearest(offset))
            if (abs(to - offset) > 0.5f) scrollTo(to / d, 25f) else rested()
        }
    }

    /** A release at `velocity` px/s along the axis (the framework's fling, or 0). */
    fun release(velocity: Float) {
        flung = true
        val now = offset
        var pick = if (velocity == 0f) now else now + flingDistance(velocity)
        if (spec.snaps.isNotEmpty()) {
            val v = velocity / 1000f / d // CSS px per ms
            val force = if (abs(v) > 0.1f) v * 400f * d else 0f // Embla's DragTracker × snapForceBoost.touch (px)
            pick = snaps.release(now, force, dragFrom, spec.threshold * d, spec.skip)
        }
        pick = clamp(pick)
        target = pick / d
        val dist = pick - now
        if (abs(dist) < 0.5f) { setOffset(pick); rested(); return }
        // an ease-out (1 − (1 − t)²) whose start speed is the finger's when it heads that way
        val v0 = if (velocity * dist > 0) abs(velocity) else 0f
        val seconds = if (v0 > 0) (2 * abs(dist) / v0).coerceIn(0.18f, 0.8f) else (0.25f + abs(dist) / d / 4000f).coerceIn(0.25f, 0.5f)
        glide = doubleArrayOf(now.toDouble(), pick.toDouble(), System.nanoTime().toDouble(), seconds * 1e9)
        updateTicking()
    }

    private val scratch by lazy { OverScroller(box.context) }
    /** How far the framework's fling at `velocity` would go (px). */
    private fun flingDistance(velocity: Float): Float {
        scratch.fling(0, 0, velocity.roundToInt(), 0, Int.MIN_VALUE / 2, Int.MAX_VALUE / 2, 0, 0)
        val distance = scratch.finalX.toFloat()
        scratch.abortAnimation()
        return distance
    }

    private fun rested() {
        target = null
        recentre()
    }

    /** At rest: a loop's offset back in its first period (the same picture). */
    private fun recentre() {
        val p = spec.period * d
        if (p <= 0 || held || body != null || glide != null) return
        val v = offset
        val inside = v - p * floor(v / p)
        if (abs(inside - v) > 0.5f) setOffset(inside)
    }

    // MARK: scrollTo and drift

    /** JS's scrollTo (CSS px, logical): at once (`duration` 0) or with Embla's scroll body. */
    fun scrollTo(v: Float, duration: Float) {
        val to = clamp(v * d)
        glide = null
        jump = if (duration <= 0 && to != v * d) v * d else null // clamped: the slides may not be framed yet in this transaction
        if (duration <= 0) {
            body = null
            setOffset(to)
            rested()
            if (jump != null) box.post { checkExtent() }
        } else {
            body = floatArrayOf(to, offset, body?.get(2) ?: 0f, duration, offset)
            target = to / d
        }
        updateTicking()
    }

    private val drifting: Boolean get() = spec.drift != 0f && !driftPaused

    internal fun updateTicking() {
        val want = body != null || glide != null || drifting
        if (want && !ticking) { ticking = true; clock = NNFrameSteps(); Choreographer.getInstance().postFrameCallback(this) }
        else if (!want && ticking) { ticking = false; Choreographer.getInstance().removeFrameCallback(this) }
    }

    override fun doFrame(frameTimeNanos: Long) {
        if (!ticking) return
        if (!box.isAttachedToWindow) { ticking = false; return }
        val alpha0 = clock.alpha
        val steps = clock.frame(frameTimeNanos)
        val b = body
        val gl = glide
        if (b != null) {
            repeat(steps) { b[4] = b[1]; b[2] = (b[2] + (b[0] - b[1]) / b[3]) * 0.68f; b[1] += b[2] }
            if (abs(b[0] - b[1]) < 0.5f * d && abs(b[2]) < 0.5f * d) { body = null; setOffset(b[0]); rested() }
            else setOffset(b[4] + (b[1] - b[4]) * clock.alpha.toFloat())
        } else if (gl != null) {
            val t = ((System.nanoTime() - gl[2]) / gl[3]).coerceIn(0.0, 1.0)
            val e = 1 - (1 - t) * (1 - t)
            setOffset((gl[0] + (gl[1] - gl[0]) * e).toFloat())
            if (t >= 1) { glide = null; rested() }
        } else if (drifting && !held) {
            val from = driftAt?.takeIf { abs(it - offset) < 1f } ?: offset // moved otherwise (JS, a recentre): from there
            val v = from + spec.drift * d * (steps + clock.alpha - alpha0).toFloat()
            val p = spec.period * d
            val to = if (p > 0) v - p * floor(v / p) else clamp(v) // a loop's within its first period (the same picture)
            setOffset(to)
            driftAt = to
            if (p <= 0 && to != v) driftPaused = true // the end of a carousel without a loop
        }
        ticking = false
        updateTicking()
    }

    companion object { const val SPAN = 20 }
}

/** An overflow box's horizontal scroll view (NNBoxView.updateContentHost): the framework's, with its box's carousel
 *  deciding releases, locking drags (`watchDrag: false`) and re-tiling a loop as it scrolls, and CSS scroll snap
 *  (NNSnapScroller) where a fling or a drag lets go otherwise. Which scroller takes a drag (this one, a box around it,
 *  the page) is NNScrollLatch's: a box scrolling both axes (inside its NNVScroll) takes vertical drags only while it
 *  can scroll that way, else the page does (a code block, a Base UI ScrollArea viewport scrolling x only). */
/** A scroller whose fling (or snap move) is running: a touch that stops it is no tap (app/NNInput). */
interface NNFlinger { val flinging: Boolean }

/** Whether a twin OverScroller (read, never stepped by frames) still runs: `computeScrollOffset()` is true on the call
 *  that finds the fling over (it finishes the scroller there), so `isFinished` is read after it. */
fun android.widget.OverScroller.running(): Boolean = computeScrollOffset() && !isFinished

/** Some Android scrollers carry momentum across forceFinished(true) on consecutive flings.
 *  Mirror ScrollView's zero fling in the destination predictor before resuming after a row correction.
 *  Otherwise the predicted velocity accelerates the actual scroll on the next correction. */
internal fun android.widget.OverScroller.resetForCorrection(view: ScrollView) {
    val child = view.getChildAt(0) ?: return
    val range = maxOf(0, child.height + view.paddingTop + view.paddingBottom - view.height)
    fling(view.scrollX, view.scrollY, 0, 0, 0, 0, 0, range)
}

/** A scroll container's content clipped to its padding box (CSS Overflow 3 §3.2): what overflows or scrolls does not
 *  paint over its borders (an rtl `overflow: scroll` box's overflowing child covered its left border; WPT
 *  css-flexbox/overflow-area-002). The clip stays on the box while the content scrolls (the canvas comes translated by
 *  the scroll offset). Only the box's own scroll view (a both-axes box's inner row scrolls inside it). iOS: the mask
 *  NNBoxView.layoutSubviews gives an NNOverflowScrollView. */
internal fun android.view.ViewGroup.drawInPaddingBox(owner: NNBoxView, clip: android.graphics.Path, canvas: android.graphics.Canvas, draw: () -> Unit) {
    if (owner.contentHost !== this || !owner.bordered) return draw()
    canvas.save()
    val sx = scrollX.toFloat(); val sy = scrollY.toFloat()
    canvas.translate(sx, sy)
    owner.clipToPaddingBox(canvas, clip, width.toFloat(), height.toFloat())
    canvas.translate(-sx, -sy)
    draw()
    canvas.restore()
}

internal class NNHScroll(context: Context, internal val owner: NNBoxView) : HorizontalScrollView(context), NNFlinger {
    val snap = NNSnapScroller(this, vertical = false) { owner }
    private val probe = android.widget.OverScroller(context)
    override val flinging: Boolean get() = owner.carousel == null && (snap.moving || probe.running())
    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (NNScrollLatch.declines(this, owner, ev)) return false
        NNScrollLatch.saw(this, ev)
        // a touch stops a running fling (NNInput.observe read `flinging` before: that touch is no tap)
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) probe.forceFinished(true)
        val c = owner.carousel ?: return super.dispatchTouchEvent(ev).also { snap.touch(ev) }
        c.before(ev)
        return super.dispatchTouchEvent(ev).also { c.after(ev) }
    }
    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean =
        owner.carousel?.spec?.drag != false && NNScrollLatch.mayIntercept(this, false, ev) && super.onInterceptTouchEvent(ev)
    override fun onTouchEvent(ev: MotionEvent): Boolean = owner.carousel?.spec?.drag != false && (NNScrollLatch.holds(false, ev) || super.onTouchEvent(ev))
    override fun fling(velocityX: Int) {
        owner.carousel?.release(velocityX.toFloat()) ?: run {
            if (snap.fling(velocityX)) return
            super.fling(velocityX)
            probe.fling(scrollX, 0, velocityX, 0, 0, maxOf(0, (getChildAt(0)?.width ?: 0) - width), 0, 0)
        }
    }
    override fun computeScroll() { if (!snap.step()) super.computeScroll() }
    override fun onScrollChanged(l: Int, t: Int, oldl: Int, oldt: Int) { owner.carousel?.tile(); super.onScrollChanged(l, t, oldl, oldt); NNAnimator.scrolled() }
    private val clip = android.graphics.Path()
    override fun dispatchDraw(canvas: android.graphics.Canvas) = drawInPaddingBox(owner, clip, canvas) { super.dispatchDraw(canvas) }
}

/** The vertical twin of NNHScroll. */
internal class NNVScroll(context: Context, internal val owner: NNBoxView) : ScrollView(context), NNFlinger {
    val snap = NNSnapScroller(this, vertical = true) { owner }
    private val clip = android.graphics.Path()
    override fun dispatchDraw(canvas: android.graphics.Canvas) = drawInPaddingBox(owner, clip, canvas) { super.dispatchDraw(canvas) }
    override val flinging: Boolean get() = owner.carousel == null && (snap.moving || probe.running())
    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        when (ev.actionMasked) { // its scroll anchoring waits for the lift (NNDocument.anchorBoxesBeforeLayout)
            MotionEvent.ACTION_DOWN -> (owner.tag as? dev.nextnative.dom.NNBox)?.touched = true
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> (owner.tag as? dev.nextnative.dom.NNBox)?.touched = false
        }
        if (NNScrollLatch.declines(this, owner, ev)) { (owner.tag as? dev.nextnative.dom.NNBox)?.touched = false; return false }
        NNScrollLatch.saw(this, ev)
        if (ev.actionMasked == MotionEvent.ACTION_DOWN && probe.computeScrollOffset()) { // a touch stops a running fling: no destination
            probe.forceFinished(true)
            owner.onInnerScroll?.invoke(scrollY, scrollY)
        }
        val c = owner.carousel ?: return super.dispatchTouchEvent(ev).also { snap.touch(ev) }
        c.before(ev)
        return super.dispatchTouchEvent(ev).also { c.after(ev) }
    }
    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean =
        owner.carousel?.spec?.drag != false && NNScrollLatch.mayIntercept(this, true, ev) && (pull?.track(ev, this) == true || super.onInterceptTouchEvent(ev))
    override fun onTouchEvent(ev: MotionEvent): Boolean = owner.carousel?.spec?.drag != false &&
        (NNScrollLatch.holds(true, ev) || pull?.track(ev, this) == true || super.onTouchEvent(ev))
    /** Its pull-to-refresh while an owner gives this box one (NNScreen.apply, NNMountTransaction.pullBoxes). */
    internal var pull: dev.nextnative.app.NNPullRefresh? = null
    override fun fling(velocityY: Int) {
        owner.carousel?.release(velocityY.toFloat()) ?: run {
            if (snap.fling(velocityY)) return
            super.fling(velocityY)
            // where it comes to rest (a twin of the ScrollView's private scroller, as NNPageScrollView): the virtual lists
            // inside build that screen while the fling runs, and the rows ahead of it in its direction
            val child = getChildAt(0) ?: return
            probe.fling(scrollX, scrollY, 0, velocityY, 0, 0, 0, maxOf(0, child.height + paddingTop + paddingBottom - height))
            owner.onInnerScroll?.invoke(scrollY, probe.finalY)
        }
    }
    private val probe = android.widget.OverScroller(context)
    /** Scroll anchoring moves the content by `dy` px (NNBoxView.shiftContentBy): a running fling would put its own
     *  position back on the next frame, so it continues from the new position at its current speed (the page's
     *  NNPageScrollView.shiftBy). */
    fun shiftBy(dy: Int) {
        val flinging = probe.running()
        val velocity = if (flinging) probe.currVelocity.toInt() * (if (probe.finalY >= probe.currY) 1 else -1) else 0
        scrollBy(0, dy)
        probe.forceFinished(true)
        if (!flinging) return
        // A correction resumes the existing velocity. Both OverScrollers would add it a second time
        // through their flywheels. ScrollView's scroller is private, so clear its momentum with a zero fling.
        super.fling(0)
        if (Math.abs(velocity) > 50 && canScrollVertically(velocity)) {
            probe.resetForCorrection(this)
            fling(velocity)
        }
    }
    override fun computeScroll() { if (!snap.step()) super.computeScroll() }
    override fun onScrollChanged(l: Int, t: Int, oldl: Int, oldt: Int) { owner.carousel?.tile(); super.onScrollChanged(l, t, oldl, oldt); NNAnimator.scrolled() }
}

// CSS animations and transitions on main: the player of what nn-core decided and sampled (dom/NNAnimations), the twin of
// Core Animation's part on iOS (animations run on main, so nn-core work never stalls
// them). One Choreographer frame callback runs every view with something to play: per track it finds the sample for
// the frame time (start, delay, iterations, direction, fill mode, play state) and sets a RenderNode property, the view's
// alpha or animation matrix (no re-record, no layout; keyframe animations override transitions, as in CSS), or, for
// background and border colors, an override its next draw paints. A view fading with content of its own is drawn into
// a hardware layer while it fades, so a frame only composites it (as View.animate().withLayer() does), unless it paints
// outside its bounds (NNBoxView draws that group with room for its overflow); one that paints
// a single background needs no layer at all (hasOverlappingRendering). Views off the window stop asking for frames
// (their clocks keep running) until they are attached again, and views clipped wholly out of it (scrolled away) are
// not stepped, so they cause no redraw; a page out of sight (behind another tab, under a push, the app left) asks for
// no frames at all. Scroll-driven animations (NNScrollTimeline) are stepped when their window
// scrolls or lays out (ViewTreeObserver), at their scroller's progress, not per frame.

package dev.nextnative.render

import android.graphics.Matrix
import android.graphics.RectF
import android.view.Choreographer
import android.view.View
import android.view.ViewGroup
import dev.nextnative.dom.NNAnimationSet
import dev.nextnative.dom.NNAnimations
import dev.nextnative.dom.NNTimeline
import dev.nextnative.dom.NNTrack
import java.util.IdentityHashMap

object NNAnimator : Choreographer.FrameCallback {
    private val running = IdentityHashMap<NNBoxView, Boolean>()
    private var posted = false
    private val matrix = Matrix()
    private val drawn = FloatArray(9)
    private val values = FloatArray(9)
    private val colors = FloatArray(16)
    /** Frames run (the B.5 probe counts them). */
    @Volatile var frames = 0L
        private set
    /** Probe (`--ez NNAnimTrace true`): called with every view's values after each frame. */
    @JvmField var trace: ((Long, NNBoxView) -> Unit)? = null

    /** The probe's logcat lines (tag NNAnim): per frame and animated view with an id, data-slot or data-testid, the
     *  frame time (ms), its alpha, matrix (a b c d tx ty, px), animated background and the start times (ms, same clock)
     *  of its transitions (by kind) and animations. */
    fun traceToLog() {
        val keys = java.util.WeakHashMap<NNBoxView, String>()
        trace = { now, v ->
            val key = keys.getOrPut(v) {
                val owner = (v.tag as? dev.nextnative.dom.NNBox)?.owner
                val backdrop = owner?.tag == "::backdrop" // a top-layer element's: `<its key>::backdrop`
                val p = (if (backdrop) owner?.parent else owner)?.props
                ((p?.get("id") ?: p?.get("data-testid") ?: p?.get("data-slot"))?.string ?: "").let { if (backdrop && it.isNotEmpty()) "$it::backdrop" else it }
            }
            if (key.isNotEmpty()) {
                val m = FloatArray(9).also { (v.animationMatrix ?: Matrix()).getValues(it) }
                val starts = v.transitions.mapIndexedNotNull { kind, t -> t?.let { "t$kind:${it.timeline.startNanos / 1_000_000.0}" } } +
                    (v.animations?.timelines?.mapIndexed { i, tl -> "a$i:${tl.startNanos / 1_000_000.0}" } ?: emptyList())
                android.util.Log.i("NNAnim", "t=${now / 1_000_000.0} k=$key o=${v.alpha} m=${m[0]},${m[3]},${m[1]},${m[4]},${m[2]},${m[5]} " +
                    "bg=${Integer.toHexString(v.animatedBackgroundColor ?: 0)} st=${starts.joinToString(",")} r=${visualRect(v).joinToString(",")}" +
                    (v.layoutRadii?.let { " rad=${it[0]},${it[1]}" } ?: "") + (v.layoutTrack?.let { " ls=${(it.clock?.shownNanos?.takeIf { s -> s != 0L } ?: it.startNanos) / 1_000_000.0}" +
                    (if (it.clock != null) " lf=${it.startNanos / 1_000_000.0}" else "") } ?: ""))
            }
        }
    }

    /** Probe: where a view is drawn in the window (px: through its and its ancestors' animation matrices, their
     *  properties' matrices, positions and scroll offsets): x, y, width, height of its transformed corners' bounds. */
    private fun visualRect(v: View): List<Float> {
        val pts = floatArrayOf(0f, 0f, v.width.toFloat(), 0f, 0f, v.height.toFloat(), v.width.toFloat(), v.height.toFloat())
        var cur: View? = v
        while (cur != null) {
            cur.animationMatrix?.mapPoints(pts)
            if (!cur.matrix.isIdentity) cur.matrix.mapPoints(pts)
            val parent = cur.parent as? View
            for (i in 0 until 4) { pts[i * 2] += cur.left - (parent?.scrollX ?: 0); pts[i * 2 + 1] += cur.top - (parent?.scrollY ?: 0) }
            cur = parent
        }
        val xs = floatArrayOf(pts[0], pts[2], pts[4], pts[6]); val ys = floatArrayOf(pts[1], pts[3], pts[5], pts[7])
        return listOf(xs.min(), ys.min(), xs.max() - xs.min(), ys.max() - ys.min())
    }

    /** Probe (`--ez NNLayoutTrace true`): log the frames main applies (traceFrame). */
    @JvmField var layoutTrace = false

    /** The probe's layout lines (tag NNLayout): a frame main applies to a box with an id or data-slot,
     *  its time (ms) and rect relative to its parent (left, top, right, bottom in px). */
    fun traceFrame(box: dev.nextnative.dom.NNBox, f: IntArray) {
        if (box.isAnonymous) return // an anonymous run or spacer: not the element's box
        val p = box.owner?.props ?: return
        val key = (p["data-slot"] ?: p["id"])?.string ?: return
        android.util.Log.i("NNLayout", "t=${System.nanoTime() / 1_000_000.0} k=$key r=${f[0]},${f[1]},${f[2]},${f[3]}")
    }

    /** The view has something to play: its values for now at once (the transaction's own frame never shows the end
     *  value first), then every frame. */
    fun watch(view: NNBoxView) {
        if (!view.isAttachedToWindow) return
        view.cancelBackgroundWake()
        if (view.animations?.hasScrollTimeline == true) {
            scrollDriven[view] = true
            val o = view.viewTreeObserver
            if (o.isAlive && observed.put(o, true) == null) o.addOnGlobalLayoutListener(onLayout)
        }
        running[view] = true
        step(view, System.nanoTime(), stamp = false)
        schedule()
    }

    // MARK: scroll-driven animations

    private val scrollDriven = java.util.WeakHashMap<NNBoxView, Boolean>()
    private val observed = java.util.WeakHashMap<android.view.ViewTreeObserver, Boolean>()
    private val onLayout = android.view.ViewTreeObserver.OnGlobalLayoutListener { scrolled() } // (a scroll range changed)

    /** Steps the views with scroll-driven animations at their scrollers' offsets: a layout in their window, and the
     *  scrollers' own onScrollChanged (NNPageScrollView, NNVScroll, NNHScroll), in the frame that scrolled. Not
     *  ViewTreeObserver's scroll listener: it runs at the start of a draw, and a fling, a smooth scroll and a snap
     *  scroll inside computeScroll, during the draw, so each frame showed the previous frame's offset. */
    fun scrolled() {
        dev.nextnative.dom.NNMotionScroll.scrolled() // Motion's useScroll values (dom/NNMotionScroll)
        if (scrollDriven.isEmpty()) return
        val now = System.nanoTime()
        for (view in scrollDriven.keys.toList()) {
            if (!view.isAttachedToWindow || view.animations?.hasScrollTimeline != true) { scrollDriven.remove(view); continue }
            step(view, now, stamp = false)
        }
    }

    /** Where a scroll-driven animation is in its range (0…1, outside it before / after), null while inactive: the
     *  page's NNPageScrollView or the scroller box's scroll view (a view timeline: its subject's nearest); the offset
     *  clamped to the scroll range. */
    private fun scrollProgress(view: NNBoxView, sc: dev.nextnative.dom.NNScrollTimeline): Double? =
        scrollState(view, sc)?.let { dev.nextnative.dom.NNScrollTimeline.progress(it.offset, it.range, sc.start, sc.end, it.g) }

    /** A track whose keyframes name timeline ranges (`entry 20%`): sampled at their places on its timeline, again when
     *  they move (the subject or its scrollport resized). Inactive: left as it is (it has no effect then). */
    private fun place(view: NNBoxView, t: dev.nextnative.dom.NNTrack, st: dev.nextnative.dom.NNTrackStops) {
        val sc = t.timeline.scroll ?: return
        val at = scrollState(view, sc) ?: return
        val placed = st.places { r, f -> dev.nextnative.dom.NNScrollTimeline.keyframeOffset(r, f, at.range, sc.start, sc.end, at.g) }
        if (st.placed?.contentEquals(placed) != true) dev.nextnative.dom.NNAnimations.resample(t, placed)
    }

    private class ScrollState(val offset: Double, val range: Double, val g: dev.nextnative.dom.NNViewGeometry?)

    /** A scroll-driven animation's scroller offset, its scroll range (CSS px) and a view timeline's subject geometry;
     *  null while inactive. A scroller box that scrolls only on the other axis is the scrollport with no range (as
     *  iOS's scroll view: Chrome 158 holds a view() subject there at its constant cover progress). */
    private fun scrollState(view: NNBoxView, sc: dev.nextnative.dom.NNScrollTimeline): ScrollState? {
        val box = sc.scroller as? dev.nextnative.dom.NNBox
        val sv = (if (sc.scroller == null) pageScroller(view) else scrollerOf(box, sc.vertical) ?: scrollerOf(box, !sc.vertical)) ?: return null
        val at = position(sv, sc.vertical, view.density) ?: return null
        val g = if (sc.subject != null) geometry(sc, sv, view.density.toDouble()) ?: return null else null
        return ScrollState(at[0], at[1], g)
    }

    // MARK: scrollers (shared with Motion's useScroll: dom/NNMotionScroll)

    /** The page's NNPageScrollView: an ancestor of the view, or beside one of its ancestors (the fixed layer). */
    fun pageScroller(view: View): ViewGroup? {
        var v: android.view.ViewParent? = view.parent
        while (v is ViewGroup) {
            if (v is dev.nextnative.app.NNPageScrollView) return v
            for (i in 0 until v.childCount) { val c = v.getChildAt(i); if (c is dev.nextnative.app.NNPageScrollView) return c }
            v = v.parent
        }
        return null
    }

    /** An overflow box's scroll view on the axis. */
    fun scrollerOf(box: dev.nextnative.dom.NNBox?, vertical: Boolean): ViewGroup? {
        val bv = box?.view ?: return null
        return if (vertical) bv.contentHost as? NNVScroll else (bv.scrollRow ?: bv.contentHost) as? NNHScroll
    }

    /** A scroll view's offset on the axis (not clamped), its scroll range and its viewport's length, CSS px. */
    fun position(sv: ViewGroup, vertical: Boolean, density: Float): DoubleArray? {
        val child = sv.getChildAt(0) ?: return null
        val d = density.toDouble()
        return if (vertical) doubleArrayOf(sv.scrollY / d, (child.height + sv.paddingTop + sv.paddingBottom - sv.height) / d, (sv.height - sv.paddingTop - sv.paddingBottom) / d)
        else doubleArrayOf(sv.scrollX / d, (child.width + sv.paddingLeft + sv.paddingRight - sv.width) / d, (sv.width - sv.paddingLeft - sv.paddingRight) / d)
    }

    /** Lays out `view`'s window again → scrolled() (a scroll range or a target's place changed). */
    fun observeLayout(view: View) {
        val o = view.viewTreeObserver
        if (o.isAlive && observed.put(o, true) == null) o.addOnGlobalLayoutListener(onLayout)
    }

    /** A view timeline subject's geometry in the scroll view's content on the axis (CSS px): its layout position (its
     *  container's, translations and matrices left out, plus its own left / top: a sticky box unshifted, with its insets
     *  and containing block), the scrollport (the scroll view less its padding bars) and the insets (% of it). null: no
     *  view, or not in that scroll view. iOS twin: NNBoxAnimations.geometry. */
    private fun geometry(sc: dev.nextnative.dom.NNScrollTimeline, sv: ViewGroup, d: Double): dev.nextnative.dom.NNViewGeometry? {
        val box = (sc.subject as? dev.nextnative.dom.NNElement)?.box ?: return null
        val v = box.view ?: return null
        val container = v.parent as? View ?: return null
        var q = 0.0
        var c: View = container
        while (c !== sv) { // the container's origin in the scroll view's content, as laid out
            q += (if (sc.vertical) c.top - c.scrollY else c.left - c.scrollX).toDouble()
            c = c.parent as? View ?: return null
        }
        val pad = if (sc.vertical) sv.paddingTop else sv.paddingLeft
        val port = (if (sc.vertical) sv.height - sv.paddingTop - sv.paddingBottom else sv.width - sv.paddingLeft - sv.paddingRight) / d
        fun inset(x: dev.nextnative.style.NNStyleValue?) = when (x) {
            is dev.nextnative.style.NNStyleValue.Num -> x.value
            is dev.nextnative.style.NNStyleValue.Percent -> port * x.value / 100
            else -> 0.0
        }
        val o = (q - pad) / d
        val start = o + (if (sc.vertical) v.top else v.left) / d
        val size = (if (sc.vertical) v.height else v.width) / d
        val st = box.stickySpec
        if (st == null || st.raised) return dev.nextnative.dom.NNViewGeometry(start, size, port, inset(sc.insetStart), inset(sc.insetEnd))
        val extent = (if (sc.vertical) container.height else container.width) / d
        return dev.nextnative.dom.NNViewGeometry(start, size, port, inset(sc.insetStart), inset(sc.insetEnd), true,
            (if (sc.vertical) st.top else st.left)?.toDouble(), (if (sc.vertical) st.bottom else st.right)?.toDouble(),
            o + (if (sc.vertical) st.limitTop else st.limitLeft), o + extent - (if (sc.vertical) st.limitBottomInset else st.limitRightInset))
    }

    fun unwatch(view: NNBoxView) {
        running.remove(view)
        view.cancelBackgroundWake()
    }

    private fun schedule() {
        if (posted || running.isEmpty()) return
        posted = true
        Choreographer.getInstance().postFrameCallback(this)
    }

    override fun doFrame(frameTimeNanos: Long) {
        posted = false
        frames++
        val it = running.keys.iterator()
        while (it.hasNext()) {
            val view = it.next()
            if (!view.isAttachedToWindow) { it.remove(); continue }
            // on a page out of sight (INVISIBLE: another tab, a covered page) or in a stopped activity: no frame until it
            // shows again (NNBoxView.onVisibilityAggregated), or Halo's floating halo ran main and the RenderThread every
            // vsync behind its still Settings; its clock runs on. Motion's
            // layout tracks and drags end by themselves: they run on
            if (!inSight(view) && clocksStarted(view) && view.layoutTrack == null &&
                view.dragDrawn == null && view.scrollDrawn == null) { it.remove(); continue }
            // wholly clipped away (scrolled off the page's viewport): no new values, so no frame is drawn for it, as
            // Chrome paints nothing for an animation off screen (a spinner further down a long page would redraw the
            // window every vsync); its clock runs on and it shows the right frame once it is visible again. Only a box
            // whose content stays inside it can tell by its own rect (no children, or it clips them): children draw
            // outside a box that does not clip (every view keeps clipChildren off), and a box of zero width or height
            // is never "visible" (launch-ui's Glow: a 0 px high `animate-appear-zoom` wrapper of absolute glows stayed at
            // its opacity 0)
            // An animated background stays inside its painting area even if the children overflow.
            // When it alone runs forever, wait for a visible draw instead of polling on every vsync.
            val backgroundOnly = view.animations?.tracks?.singleOrNull()?.let { t ->
                t.kind == NNTrack.BACKGROUND_POSITION && t.timeline.iterations.isInfinite() &&
                    view.layoutTrack == null && view.dragDrawn == null && view.scrollDrawn == null && view.transitions.all { it == null }
            } == true
            val clipped = if (backgroundOnly) !backgroundVisible(view)
                else (view.childCount == 0 || view.clipsContent) && !view.getGlobalVisibleRect(visible)
            if (clipped && clocksStarted(view) && !over(view, frameTimeNanos)) {
                if (backgroundOnly) {
                    it.remove()
                    view.wakeBackgroundWhenVisible()
                }
                continue
            }
            if (!step(view, frameTimeNanos, stamp = true)) it.remove()
        }
        schedule()
    }

    /** Whether the view is drawn: shown in a visible window, or below an element a running view transition draws in its
     *  overlay while the element itself is INVISIBLE (NNViewTransition.mirrored: the new state stays live). Any thread. */
    fun inSight(view: View): Boolean {
        if (view.windowVisibility != View.VISIBLE) return false
        if (view.isShown) return true
        val mirrored = NNViewTransition.mirrored
        if (mirrored.isEmpty()) return false
        var v: View? = view
        while (v != null) {
            if (mirrored.any { it === v }) return true
            if (v.visibility != View.VISIBLE) return false // (hidden in the mirrored element too)
            v = v.parent as? View
        }
        return false
    }

    /** Whether nothing of the view plays any more at `now`: scrolled away too, it gets its last step (the end value) and
     *  leaves the loop. Skipped for good, a finished entrance below the fold (the goals' `pf-grow` bars on Halo's Holdings)
     *  kept a frame callback posted every vsync. */
    private fun over(view: NNBoxView, now: Long): Boolean {
        fun ended(tl: NNTimeline) = tl.scroll != null || tl.paused || tl.endNanos()?.let { it <= now } == true
        return view.animations?.timelines?.all { ended(it) } != false && view.transitions.all { it == null || ended(it.timeline) } &&
            view.layoutTrack == null && view.dragDrawn?.moving(now) != true && view.scrollDrawn?.moving(now) != true
    }

    private val visible = android.graphics.Rect()
    private val ink = RectF()

    /** The framework knows the window and scroll ports, but not NNClipView's canvas clip or transparent
     *  ancestors. Intersect in each clip's own coordinates, conservatively bounding curved corners. */
    internal fun backgroundVisible(view: NNBoxView): Boolean {
        if (!view.getGlobalVisibleRect(visible)) return false
        ink.set(0f, 0f, view.width.toFloat(), view.height.toFloat())
        var child: View = view
        while (true) {
            if (child.alpha == 0f) return false
            val parent = child.parent as? View ?: return true
            if (!child.matrix.isIdentity) child.matrix.mapRect(ink)
            (child as? NNBoxView)?.shownMatrix?.mapRect(ink)
            ink.offset((child.left - parent.scrollX).toFloat(), (child.top - parent.scrollY).toFloat())
            if (parent is NNClipView && !parent.intersectClip(ink)) return false
            child = parent
        }
    }

    /** Whether the view's animations have shown a frame (their clocks started): a keyframe animation starts with the
     *  first frame that steps it, so one added off screen still gets that first step. */
    private fun clocksStarted(view: NNBoxView): Boolean =
        view.animations?.timelines?.all { it.startNanos >= 0 } != false && view.transitions.all { it == null || it.timeline.startNanos >= 0 }

    // MARK: per view

    private var finished = false

    /** Where a timeline is at `now`: the fractional sample index of a `count`-sample track, -1 for no effect (the
     *  view's own value shows). Sets `finished` when it will never change again. `stamp`: a keyframe animation not
     *  started yet starts now (else it shows its start). */
    private fun position(tl: NNTimeline, count: Int, now: Long, stamp: Boolean, view: NNBoxView? = null): Double {
        finished = false
        var elapsed: Double
        val sc = tl.scroll
        // a scroll-driven one at its range's end: its end value (the active interval's end, or filled past it)
        var atEnd = false
        if (sc != null) { // at its scroller's progress: its range is the active interval (no delay); held until the next scroll
            finished = true
            val p = view?.let { scrollProgress(it, sc) } ?: return -1.0
            if ((p < 0 && !tl.fillsBackwards) || (p > 1 && !tl.fillsForwards)) return -1.0 // only a fill shows it outside its range
            atEnd = p >= 1
            elapsed = p.coerceIn(0.0, 1.0) * tl.durationMs * tl.iterations.let { if (it.isFinite() && it > 0) it else 1.0 }
        } else if (tl.startNanos < 0) {
            if (stamp) { tl.startNanos = now; if (tl.paused) tl.heldMs = 0.0 }
            elapsed = 0.0
        } else {
            if (tl.paused && tl.heldMs.isNaN()) tl.heldMs = maxOf((now - tl.startNanos) / 1e6, 0.0)
            elapsed = if (tl.paused) tl.heldMs else (now - tl.startNanos) / 1e6
        }
        val local = if (atEnd && tl.iterations.isFinite()) tl.iterations else (elapsed - tl.delayMs) / tl.durationMs
        val iteration: Long
        var progress: Double
        when {
            local < 0 -> {
                if (!tl.fillsBackwards) return -1.0
                iteration = 0
                progress = 0.0
            }
            local >= tl.iterations -> {
                finished = !tl.paused
                if (!tl.fillsForwards && !atEnd) return -1.0
                val whole = Math.floor(tl.iterations)
                iteration = if (tl.iterations == whole) (whole.toLong() - 1).coerceAtLeast(0) else whole.toLong()
                progress = if (tl.iterations == whole) 1.0 else tl.iterations - whole
            }
            else -> {
                iteration = Math.floor(local).toLong()
                progress = local - iteration
            }
        }
        val reverse = when (tl.direction) {
            "reverse" -> true
            "alternate" -> iteration % 2 == 1L
            "alternate-reverse" -> iteration % 2 == 0L
            else -> false
        }
        if (reverse) progress = 1 - progress
        if (tl.paused || sc != null) finished = true // applied once: it holds until a new set arrives (or a scroll)
        return progress * count
    }

    /** Applies the view's animations and transitions at `now`; false when nothing runs any more. */
    private fun step(view: NNBoxView, now: Long, stamp: Boolean): Boolean {
        var alive = false
        var alpha = Float.NaN
        var transformed = false
        var background = false
        var borders = false
        var shifted = false
        var fading = false
        fun take(t: NNTrack, x: Double) {
            val i = Math.floor(x).toInt().coerceIn(0, t.count)
            val j = (i + 1).coerceAtMost(t.count)
            val u = if (t.stepped || t.held?.get(i) == true) 0f else (x - i).toFloat()
            val stride = NNTrack.STRIDE[t.kind]
            val s = t.samples
            val out = if (t.kind == NNTrack.TRANSFORM) values else colors
            if (t.kind == NNTrack.OPACITY) { alpha = (s[i] + (s[j] - s[i]) * u).coerceIn(0f, 1f); fading = true; return }
            for (k in 0 until stride) out[k] = s[i * stride + k] + (s[j * stride + k] - s[i * stride + k]) * u
            when (t.kind) {
                NNTrack.TRANSFORM -> { matrix.setValues(values); transformed = true }
                NNTrack.BACKGROUND -> { view.setAnimatedBackground(NNAnimations.argb(colors, 0)); background = true }
                NNTrack.BACKGROUND_POSITION -> { view.setBackgroundShift(out); shifted = true }
                NNTrack.BORDER -> { view.setAnimatedBorders(IntArray(4) { NNAnimations.argb(colors, it * 4) }); borders = true }
            }
        }
        val transitions = view.transitions
        for (kind in 0 until NNTrack.KINDS) {
            val t = transitions[kind] ?: continue
            val x = position(t.timeline, t.count, now, stamp)
            if (finished) { transitions[kind] = null; continue }
            alive = true
            if (x >= 0) take(t, x)
        }
        view.animations?.let { set ->
            for (t in set.tracks) {
                t.stops?.let { place(view, t, it) }
                val x = position(t.timeline, t.count, now, stamp, view)
                // Stamp the clock even for a stationary track. A geometry change calls watch again.
                if (t.kind == NNTrack.BACKGROUND_POSITION && !view.backgroundMoves(t.samples)) {
                    if (x >= 0) shifted = false
                    continue
                }
                if (!finished) alive = true
                if (x >= 0) take(t, x)
            }
        }
        // Motion's drag (dom/NNDrag) and useScroll values (dom/NNMotionScroll): its rotation and scale around the
        // transform-origin where the box's own matrix (or its CSS animation's: a plain translation, a rotation) puts it,
        // and translation, over that matrix (inside the CSS rotate / scale properties); its opacity difference over its
        // alpha; held at its last sample. A layoutId follower drawn in its lead's box (its track hides it after) shows none
        // of its drag: Motion projects it onto the lead's box (iOS: NNDrag.undraw)
        val follower = view.layoutTrack?.hideAfter == true
        for (dd in arrayOf(if (follower) null else view.dragDrawn, view.scrollDrawn)) {
            if (dd == null) continue
            val sp = view.dragSpec
            val d = view.density
            if (!transformed) { val b = view.baseMatrix; if (b != null) matrix.set(b) else matrix.reset() }
            matrix.getValues(drawn)
            dev.nextnative.dom.NNDrag.over(drawn, dd.at(now, 5), dd.at(now, 0), dd.at(now, 1), dd.at(now, 2) * d, dd.at(now, 3) * d, (sp?.originX ?: 0f) * d, (sp?.originY ?: 0f) * d, sp?.around, d)
            matrix.setValues(drawn)
            transformed = true
            val o = dd.at(now, 4)
            if (o != 0f) { alpha = ((if (alpha.isNaN()) view.baseOpacity else alpha) + o).coerceIn(0f, 1f); fading = true }
            if (dd.moving(now)) alive = true
        }
        // Motion's layout animation (dom/NNLayoutProjection): its scale and translation over the box's own matrix (or
        // its CSS animation's), its opacity factor over its alpha, its corrected corner radii
        val lt = view.layoutTrack
        if (lt != null) {
            val x = (now - lt.start(now, stamp)) / 1e9 * dev.nextnative.dom.NNLayoutProjection.FPS
            if (x >= lt.count) {
                view.layoutTrack = null
                view.layoutHidden = lt.hideAfter
                view.drawLayoutRadii(null)
            } else {
                alive = true
                val f = x.coerceAtLeast(0.0)
                val i = Math.floor(f).toInt().coerceIn(0, lt.count)
                val j = (i + 1).coerceAtMost(lt.count)
                val u = (f - i).toFloat()
                val s = lt.samples
                val S = dev.nextnative.dom.NNLayoutTrack.STRIDE
                fun at(k: Int) = s[i * S + k] + (s[j * S + k] - s[i * S + k]) * u
                if (!transformed) { val b = view.baseMatrix; if (b != null) matrix.set(b) else matrix.reset() }
                matrix.postScale(at(0), at(1))
                matrix.postTranslate(at(2), at(3))
                transformed = true
                if (lt.fades) { alpha = ((if (alpha.isNaN()) view.baseOpacity else alpha) * at(4)).coerceIn(0f, 1f); fading = true }
                if (lt.rounds) view.drawLayoutRadii(floatArrayOf(at(5), at(6)))
            }
        }
        // what no longer animates shows the view's own values again
        val last = view.steppedKinds
        if (!alpha.isNaN()) view.alpha = alpha else if (last and (1 shl NNTrack.OPACITY) != 0) view.alpha = view.baseOpacity
        if (transformed) view.animationMatrix = matrix else if (last and (1 shl NNTrack.TRANSFORM) != 0) view.animationMatrix = view.baseMatrix
        if (!background) view.setAnimatedBackground(null)
        if (!borders) view.setAnimatedBorders(null)
        if (!shifted) view.setBackgroundShift(null)
        view.steppedKinds = (if (!alpha.isNaN()) 1 shl NNTrack.OPACITY else 0) or (if (transformed) 1 shl NNTrack.TRANSFORM else 0)
        // A hardware layer clips to the view. NNBoxView groups escaping ink itself.
        val layer = fading && alive && view.overlapping && !view.needsOverflowLayer
        if (layer != (view.layerType == View.LAYER_TYPE_HARDWARE)) view.setLayerType(if (layer) View.LAYER_TYPE_HARDWARE else View.LAYER_TYPE_NONE, null)
        // (a scroll-driven view's steps come from its scroller, not a frame: traced too)
        if (dev.nextnative.app.NNDiagnostics.ON && (stamp || scrollDriven.containsKey(view))) trace?.invoke(now, view)
        return alive
    }

    /** Each surviving occurrence keeps its clock, including pauses. The Motion shim's lists count their
     *  delays from its clock: one replacing another of the shim's starts at the offset between the two clocks the old one
     *  had, so a running value emitted again (a negative delay) goes on where it is (runtime/shims/motion.js; iOS twin:
     *  NNBoxAnimations.layout). */
    fun carryClocks(old: NNAnimationSet?, new: NNAnimationSet) {
        if (new.continueShimClock(old)) return
        if (old == null) return
        val previous = if (old.names == new.names) null else NNAnimations.previousSlots(old.names, new.names)
        val now = System.nanoTime()
        for (i in new.timelines.indices) {
            val a = old.timelines.getOrNull(previous?.get(i) ?: i) ?: continue
            val b = new.timelines[i]
            if (a.startNanos < 0) continue
            b.startNanos = a.startNanos
            b.heldMs = a.heldMs
            if (b.paused && b.heldMs.isNaN()) b.heldMs = maxOf((now - a.startNanos) / 1e6, 0.0)
            else if (!b.paused && !b.heldMs.isNaN()) { b.startNanos = now - (b.heldMs * 1e6).toLong(); b.heldMs = Double.NaN }
        }
    }
}

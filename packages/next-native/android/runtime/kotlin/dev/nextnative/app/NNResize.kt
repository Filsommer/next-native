// Live resizes: a rotation, a fold or an unfold, a split-screen divider or a freeform window. The activity is never
// recreated for them (the manifest's configChanges), so the documents, their forms, scroll positions, open sheets and
// islands stay; every screen restyles and lays out for the new viewport in place (NNNavigator.updateViewport, the top
// screen first). NNResize holds the window's frames from the resize until the top screen's new layout is applied (at most
// HOLD_MS), so the first frame drawn at the new size is the new layout: Chromium waits for the renderer's frame at the
// new size the same way (surface synchronization), and the system's rotation and fold transitions wait for that frame.
// It also measures the resize: logcat `NNResize` "<w>x<h> -> <w>x<h> css: layout <ms> (nn-core), applied +<ms>,
// drawn +<ms>" (ms since the configuration or size change reached the activity).

package dev.nextnative.app

import android.app.Activity
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import android.view.View
import android.view.ViewTreeObserver

object NNResize {
    private const val HOLD_MS = 250L
    private const val AWAIT_MS = 3000L
    private const val SETTLE_FRAMES = 3
    private var started = 0L
    private var target: NNViewport? = null
    private var from: String = ""
    private var held: View? = null
    private var hold: ViewTreeObserver.OnPreDrawListener? = null
    private val release = Runnable { done(null, Double.NaN) }
    /** A resize is settling from the size change until the top screen applied its layout for it (at most AWAIT_MS: a
     *  screen that never answers), then for SETTLE_FRAMES frames and 150 ms: a focused field asking to be scrolled
     *  into view at its new width (TextView does, before and after the new layout) must not undo the scroll
     *  anchoring. From the layout and in frames, not only in time: on a starved main thread the layout arrives, and
     *  its first pass ends, later than any fixed time (the page then jumped back to the field). */
    private var settleUntil = 0L
    private var settleFrames = 0
    private var wanted: NNViewport? = null
    private val settleTick = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) { if (--settleFrames > 0) Choreographer.getInstance().postFrameCallback(this) }
    }
    private var scrollBefore = 0
    /** The snap containers of the top screen (the page, overflow boxes) and the area each rests on: re-snapped to it
     *  after the new layout (CSS Scroll Snap 1: the same target, as Chrome; not the nearest position of the new layout).
     *  Noted when a resize begins and kept until a re-snap ran with the last size's layout applied (null: none
     *  noted): an unfold is several viewport changes, and one that begins before the last one's re-snap (its pre-draw)
     *  would note the new layout at the old offset, another photo; and a layout that lands after the hold timed out (a
     *  long page) is re-snapped when it lands. */
    private var resting: List<Pair<View, View>>? = null
    val settling: Boolean get() = settleFrames > 0 || SystemClock.uptimeMillis() < settleUntil

    /** The last resize's numbers (automation, the report's measurements): layout (nn-core), applied and drawn (ms). */
    @Volatile var last: DoubleArray? = null
        private set

    /** Main: the window got viewport `v` (from `old`); frames are held until the top screen shows its layout for it. */
    fun begin(activity: Activity, old: NNViewport?, v: NNViewport) {
        val decor = activity.window?.decorView ?: return
        started = SystemClock.uptimeMillis()
        settleUntil = started + AWAIT_MS
        wanted = v
        scrollBefore = NNNavigator.topView?.page?.scrollY ?: 0
        if (resting == null) resting = snapAreas(NNNavigator.topView)
        target = v
        val d = activity.resources.displayMetrics.density
        from = old?.let { "${css(it.width, d)}x${css(it.height, d)}" } ?: "?"
        if (hold == null) {
            val l = ViewTreeObserver.OnPreDrawListener { target == null }
            decor.viewTreeObserver.addOnPreDrawListener(l)
            hold = l
            held = decor
        }
        decor.removeCallbacks(release)
        decor.postDelayed(release, HOLD_MS)
    }

    /** Main: `screen` applied its transaction for `v`, laid out in `layoutMs` on nn-core. */
    fun applied(screen: NNScreen, v: NNViewport, layoutMs: Double) {
        if (v == wanted && screen === NNNavigator.top) { // also after the hold timed out
            wanted = null
            settleUntil = SystemClock.uptimeMillis() + 150
            if (settleFrames <= 0) Choreographer.getInstance().postFrameCallback(settleTick)
            settleFrames = SETTLE_FRAMES
            if (target == null) resnap(NNNavigator.topView) // the hold timed out before this layout: done() re-snapped the old one
        }
        if (target != v || screen !== NNNavigator.top) return
        done(screen, layoutMs)
    }

    /** Re-snaps the noted containers after the framework's layout pass of the new frames (the scroll ranges), before
     *  that frame is drawn. */
    private fun resnap(view: View?) {
        val again = resting
        if (again.isNullOrEmpty() || view == null) { resting = null; return }
        view.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
            override fun onPreDraw(): Boolean {
                view.viewTreeObserver.removeOnPreDrawListener(this)
                if (resting === again && wanted == null) resting = null // else the layout still to come re-snaps to them again
                for ((host, area) in again) snap(host)?.restOn(area)
                return true
            }
        })
        view.invalidate()
    }

    private fun done(screen: NNScreen?, layoutMs: Double) {
        val v = target ?: return
        target = null
        val view = held
        hold?.let { l -> view?.viewTreeObserver?.takeIf { it.isAlive }?.removeOnPreDrawListener(l) }
        hold = null
        held = null
        view?.removeCallbacks(release)
        resnap(view)
        view?.invalidate()
        val applied = (SystemClock.uptimeMillis() - started).toDouble()
        val d = view?.resources?.displayMetrics?.density ?: 1f
        val size = "${css(v.width, d)}x${css(v.height, d)}"
        Choreographer.getInstance().postFrameCallback {
            val drawn = (SystemClock.uptimeMillis() - started).toDouble()
            last = doubleArrayOf(layoutMs, applied, drawn)
            Log.i("NNResize", "$from -> $size css: layout ${fmt(layoutMs)} (nn-core), applied +${fmt(applied)}, drawn +${fmt(drawn)}, " +
                "scrollY $scrollBefore -> ${NNNavigator.topView?.page?.scrollY} px" +
                (if (screen == null) " (hold timed out)" else ""))
        }
    }

    /** MainActivity.onDestroy: a hold or snap areas still noted for `a`'s window would keep its views (and `a`) for
     *  the process: the hold's release and the re-snap's pre-draw never come in a window that is gone. */
    fun activityDestroyed(a: Activity) {
        val decor = a.window?.peekDecorView()
        if (decor != null && held === decor) {
            hold?.let { l -> decor.viewTreeObserver.takeIf { it.isAlive }?.removeOnPreDrawListener(l) }
            decor.removeCallbacks(release)
            hold = null; held = null; target = null
        }
        if (resting?.any { it.first.context === a } == true) resting = null
    }

    private fun snap(v: View): dev.nextnative.render.NNSnapScroller? = when (v) {
        is NNPageScrollView -> v.snap
        is dev.nextnative.render.NNHScroll -> v.snap
        is dev.nextnative.render.NNVScroll -> v.snap
        else -> null
    }

    private fun snapAreas(root: View?): List<Pair<View, View>> {
        val out = ArrayList<Pair<View, View>>()
        fun walk(v: View) {
            snap(v)?.resting()?.let { out.add(v to it) }
            if (v is android.view.ViewGroup) for (i in 0 until v.childCount) walk(v.getChildAt(i))
        }
        root?.let(::walk)
        return out
    }

    private fun css(px: Int, d: Float) = Math.round(px / d)
    private fun fmt(ms: Double) = if (ms.isNaN()) "-" else "%.1f ms".format(ms)
}

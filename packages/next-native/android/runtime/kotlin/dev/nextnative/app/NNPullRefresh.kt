package dev.nextnative.app

import android.graphics.drawable.GradientDrawable
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.widget.ProgressBar

/** Pull-to-refresh on the page or on a scroll box (SPEC §10.10), the twin of iOS's UIRefreshControl without AndroidX
 *  (no SwipeRefreshLayout): a drag down from the scroller's top (NNPageScrollView / NNVScroll, before its own
 *  scrolling) moves Material's indicator, the framework's indeterminate ProgressBar on a raised disc, down with the
 *  finger at half its speed; released past [TRIGGER] dp it settles and spins and [onPull] runs, until [end]. In the
 *  screen's overlay: no layout, no touches. A box's ([box]) comes out from under the box's top edge (clipped there: a
 *  fixed header above stays clear), the page's from under the status bar. [owner]: the element id a box's pull runs. */
internal class NNPullRefresh(private val screen: NNScreenView, private val box: android.view.View? = null, var owner: Int = 0, private val onPull: () -> Unit) {
    private val density = screen.resources.displayMetrics.density
    private val size = (40 * density).toInt()
    private val slop = ViewConfiguration.get(screen.context).scaledTouchSlop
    private val spinner = ProgressBar(screen.context).apply {
        isIndeterminate = true
        val pad = (8 * density).toInt()
        setPadding(pad, pad, pad, pad)
        val dark = (screen.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
        background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(if (dark) 0xFF2B2930.toInt() else 0xFFFFFFFF.toInt()) }
        elevation = 3 * density
    }
    private var startY = Float.NaN
    private var pulling = false
    private var dist = 0f
    var refreshing = false
        private set

    /** The spinner's colour (`--native-refresh-tint`, ARGB; null: the theme's); a transparent one hides the indicator,
     *  disc too (an app drawing its own row, as React Native's transparent colours + progressBackgroundColor). */
    fun tint(argb: Int?) {
        if (argb == tinted) return
        tinted = argb
        spinner.indeterminateTintList = argb?.let { android.content.res.ColorStateList.valueOf(it) }
        spinner.visibility = if (argb != null && argb ushr 24 == 0) android.view.View.INVISIBLE else android.view.View.VISIBLE
    }
    private var tinted: Int? = null

    /** From the scroller's onInterceptTouchEvent and onTouchEvent: true while the pull has the touch stream. */
    fun track(ev: MotionEvent, page: android.view.View): Boolean {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> { startY = if (page.scrollY <= 0 && !refreshing) ev.y else Float.NaN; pulling = false; dist = 0f }
            MotionEvent.ACTION_MOVE -> {
                if (startY.isNaN()) return false
                if (!pulling) {
                    val dy = ev.y - startY
                    if (dy < -slop || page.scrollY > 0) startY = Float.NaN
                    if (dy <= slop || startY.isNaN()) return false
                    pulling = true
                    startY = ev.y
                    spinner.animate().cancel(); spinner.scaleX = 1f; spinner.scaleY = 1f
                }
                dist = maxOf(0f, ev.y - startY) / 2
                place(minOf(dist, 2 * TRIGGER * density), dist / (TRIGGER * density))
                return true
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                startY = Float.NaN
                if (!pulling) return false
                pulling = false
                if (ev.actionMasked == MotionEvent.ACTION_UP && dist >= TRIGGER * density) {
                    refreshing = true
                    spinner.clipBounds = null
                    spinner.animate().translationY(top() + REST * density).rotation(0f).alpha(1f).setDuration(200).start()
                    onPull()
                } else leave()
                return true
            }
        }
        return false
    }

    /** The refresh is done (main): the indicator shrinks away. */
    fun end() {
        if (!refreshing) return
        refreshing = false
        leave()
    }

    fun detach() { spinner.animate().cancel(); screen.overlay.remove(spinner) }

    /** The box's place in the screen (x, y px), or null for the page. */
    private fun boxAt(): IntArray? {
        val b = box ?: return null
        val at = IntArray(2); val screenAt = IntArray(2)
        b.getLocationInWindow(at); screen.getLocationInWindow(screenAt)
        return intArrayOf(at[0] - screenAt[0], at[1] - screenAt[1])
    }

    private fun top(): Float = (boxAt()?.get(1) ?: screen.insetTop).toFloat() - size

    private fun place(offset: Float, progress: Float) {
        if (spinner.parent == null) screen.overlay.add(spinner)
        val at = boxAt()
        val cx = if (at != null) at[0] + box!!.width / 2 else screen.width / 2
        spinner.layout(cx - size / 2, 0, cx + size / 2, size)
        spinner.translationY = top() + offset
        // a box's: only what is below its top edge shows
        spinner.clipBounds = if (at != null && offset < size) android.graphics.Rect(-size, (size - offset).toInt(), 2 * size, 2 * size) else null
        spinner.alpha = minOf(1f, progress)
        spinner.rotation = offset / density * 2
    }

    private fun leave() {
        spinner.animate().scaleX(0f).scaleY(0f).alpha(0f).setDuration(150).withEndAction { if (!refreshing && !pulling) screen.overlay.remove(spinner) }.start()
    }

    companion object {
        /** How far (dp, after the half-speed drag) a pull goes before it refreshes, and where the indicator spins. */
        const val TRIGGER = 64f
        const val REST = 64f
    }
}

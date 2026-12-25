// Scroll chaining and latching for the framework scroll views (CSS Overscroll Behavior 1, as Chrome latches a gesture),
// the twin of iOS's NNOverflowScrollView.gestureRecognizerShouldBegin. Nested ScrollViews (nested scrolling off, no
// AndroidX) give a drag to the outermost one that sees it move past the slop: the page took vertical drags from an
// `overflow-y: auto` box, and a scroller never handed the page what it could not take. Here the drag's first move past
// the slop picks one scroller for the whole gesture, from the finger's innermost scroller outwards, on that axis:
//   * the first that can scroll that way (it has overflow on the axis and is not at that edge) takes it;
//   * one at that edge passes it on when its `overscroll-behavior` on the axis is `auto`, keeps it otherwise (`contain`:
//     its glow, `none`: nothing; NNBoxView.showScrollbars turns the glow off); a carousel (Embla) keeps it;
//   * a box with a pull-to-refresh keeps a downward drag at its top, also without overflow (its pull), when every
//     scroller around it (the page too) is at its top as well;
//   * a scroller without overflow on the axis is skipped under `auto` (Chrome's scroll chain leaves out boxes that cannot
//     scroll); under `contain` / `none` it still ends the chain (Chrome: nothing moves);
//   * past the last box: the page, at its edge too (vertical only; a locked page takes nothing), also from the fixed layer
//     (NNScreenView hands such a drag to the page) and from inside a bottom sheet (its content's scroll view).
// Each scroll view on the way intercepts only when it is the one (`mayIntercept`, in its onInterceptTouchEvent); the
// framework's own ScrollView then asks its parents to leave the rest of the gesture to it, so a gesture stays with its
// scroller (latched) and its fling ends there, as in Chrome. What intercepts above the page is unchanged: the sheet
// layer's drag-to-dismiss (it sees the move first; it takes a downward drag only when nothing under the finger can
// scroll up). A touch's `touch-action` (NNTouchAction below) can leave an axis, or the whole gesture, to no scroller.
// Main thread only.
package dev.nextnative.render

import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.widget.HorizontalScrollView
import android.widget.ScrollView
import dev.nextnative.app.NNPageScrollView
import dev.nextnative.app.NNScreenView
import dev.nextnative.app.NNSheetLayer
import java.lang.ref.WeakReference
import kotlin.math.abs

object NNScrollLatch {
    /** The innermost scroll view the last touch-down reached (each one's dispatchTouchEvent records itself, outer first). */
    private var innermost: WeakReference<View>? = null
    private var downX = 0f
    private var downY = 0f
    private var slop = -1
    // per axis: not decided yet (UNSET), the scroller that takes the gesture, or null (none: nothing scrolls)
    private val UNSET = Any()
    private var latchX: Any? = UNSET
    private var latchY: Any? = UNSET

    /** A new touch stream (NNScreenView, before NNInput and any scroll view see it). */
    fun reset() { innermost = null; latchX = UNSET; latchY = UNSET; pans = NNTouchAction.ALL; pansDecided = false; waiting = false; covered = false }

    /** NNInput.ask: the touch's first touchmove is with the page, which may cancel it: no scroller takes the touch until
     *  it answers (nothing is latched meanwhile). */
    @JvmField var waiting = false

    /** NNInput.ask: the page cancelled that touchmove: no scroller takes the rest of the touch. */
    fun keep() { pans = 0; pansDecided = true; blockX = true; blockY = true }

    // the touch's touch-action (NNInput.observe, at its down): the pans it may start, and once it moved past the slop
    // whether each axis is left to no scroller
    private var pans = NNTouchAction.ALL
    private var pansDecided = false
    private var blockX = false
    private var blockY = false

    /** NNInput, at a touch-down on a box: the pans its touch-action lets the touch start (NNTouchAction.pans(View)). */
    fun touchDown(pans: Int, ev: MotionEvent, slop: Int) {
        this.pans = pans; pansDecided = false; downX = ev.rawX; downY = ev.rawY; this.slop = slop
    }

    /** Whether the touch's touch-action leaves the axis to no scroller: decided at its first move past the slop, by that
     *  move's larger axis and direction (Chrome's touch-action filter): one it may not start in leaves the whole gesture to
     *  the page (its pointer events: NNInput), one it may leaves the other axis only when that has no pan of its own. */
    fun blocks(vertical: Boolean, ev: MotionEvent): Boolean {
        if (waiting) return true
        if (pans == NNTouchAction.ALL) return false
        if (!pansDecided) {
            val dx = ev.rawX - downX
            val dy = ev.rawY - downY
            if (dx * dx + dy * dy <= slop.toFloat() * slop) return false
            pansDecided = true
            val v = abs(dy) >= abs(dx)
            val ok = NNTouchAction.starts(pans, v, if (v) dy else dx)
            blockX = !ok || pans and 3 == 0
            blockY = !ok || pans and 12 == 0
        }
        return if (vertical) blockY else blockX
    }

    /** In a scroll view's onTouchEvent (a stream it took at its down, no child having taken it): a move on an axis the
     *  touch-action leaves to no scroller is swallowed, so it never starts dragging. */
    fun holds(vertical: Boolean, ev: MotionEvent): Boolean = ev.actionMasked == MotionEvent.ACTION_MOVE && blocks(vertical, ev)

    /** A web island implements its enclosing horizontal scroll port in the
     *  WebView. Leave vertical drags available to the native page. */
    fun webScrollPort() { latchX = null }

    /** A scroll view's dispatchTouchEvent: the deepest one under a touch-down is the gesture's innermost. */
    fun saw(v: View, ev: MotionEvent) {
        if (ev.actionMasked != MotionEvent.ACTION_DOWN) return
        innermost = WeakReference(v); downX = ev.rawX; downY = ev.rawY; latchX = UNSET; latchY = UNSET
        if (slop < 0) slop = ViewConfiguration.get(v.context).scaledTouchSlop
    }

    /** A `visibility: hidden` box's scroller (its NNBoxView stays VISIBLE for its children: NNPaint.ownHidden), or one a
     *  transform draws elsewhere (below), takes a
     *  touch-down only on a visible box inside it: Chrome's hit test passes the hidden box's own area, so the drag is
     *  what is under it (the page) and the hidden scroller is in no scroll chain unless the touch hit its visible child.
     *  Declined, the down goes on to what is below (the framework tries the next view); the scroller is never this
     *  gesture's innermost nor on its chain. */
    fun declines(v: android.view.ViewGroup, owner: NNBoxView, ev: MotionEvent): Boolean {
        if (ev.actionMasked != MotionEvent.ACTION_DOWN) return false
        var p: View? = v
        var moved = false // a CSS transform on the way: the box's animationMatrix, which the framework's dispatch ignores
        while (p != null && p !is NNScreenView) { if (p.animationMatrix?.isIdentity == false) moved = true; p = p.parent as? View }
        val screen = p as? NNScreenView
        if (owner.ownHidden) {
            val content = v.getChildAt(0) ?: return true
            val input = screen?.input ?: return true
            return input.hitIn(v, content, ev.x, ev.y) == null
        }
        // A scroller a transform draws elsewhere (a closed sheet parked at translateY(100%), an off-screen drawer): the
        // framework hands it the touches at its untransformed place, where the page or another box shows. It takes a
        // touch-down only where it is drawn (NNInput's hit test applies the matrices), as Chrome's hit test (phone-
        // feedback-scroll-loading: the probe's closed sheet took every drag on the lower 60 % of the page).
        if (!moved || screen == null) return false
        val input = screen.input ?: return false
        val at = IntArray(2).also { screen.getLocationOnScreen(it) }
        var h: View? = input.hitTest(screen, ev.rawX - at[0], ev.rawY - at[1])?.view ?: return true
        if (h === owner) return false // the scroller fills the box, including gaps between its children
        while (h != null && h !== v && h !== screen) h = h.parent as? View
        return h !== v
    }

    /** In `v`'s onInterceptTouchEvent (`vertical`: a ScrollView, else a HorizontalScrollView): false while the move is
     *  another scroller's (it must not take it). Other actions and moves within the slop: true (the framework decides). */
    fun mayIntercept(v: View, vertical: Boolean, ev: MotionEvent): Boolean {
        if (ev.actionMasked != MotionEvent.ACTION_MOVE || innermost == null) return true
        return taker(vertical, ev).let { it === UNSET || it === v }
    }

    /** The scroller that takes this gesture on the axis (UNSET within the slop; null: none). */
    fun taker(vertical: Boolean, ev: MotionEvent): Any? {
        val known = if (vertical) latchY else latchX
        if (known !== UNSET) return known
        val d = if (vertical) ev.rawY - downY else ev.rawX - downX
        if (abs(d) <= slop) return UNSET
        if (waiting) return null // not latched: the page answers first (NNInput.ask)
        val t = if (blocks(vertical, ev)) null else walk(vertical, if (d < 0) 1 else -1) // the finger moving up scrolls the content down
        if (vertical) latchY = t else latchX = t
        return t
    }

    /** NNScreenView handed a fixed scroller's drag to `page` (its replayed down picked again inside it): the page's. */
    fun handTo(page: View) { innermost = WeakReference(page); latchY = page }

    /** The touch went down inside a fixed box that covers the whole viewport (`fixed inset-0`: an app-drawn modal sheet's
     *  backdrop and panel, a full-screen overlay; NNInput at its down, [inViewportCover]): the page never takes it (it
     *  falls through to the page's ScrollView under a box that is no scroller: NNPageScrollView swallows its moves),
     *  as nothing a native modal covers moves; Chrome scrolls the document unless the app locks it. Scrollers inside
     *  still take it. iOS NNPageScrollView.inViewportCover. */
    @JvmField var covered = false

    /** Whether `hit` (a touched box's view) is in a fixed box of `screen` that keeps the page under it still: one that
     *  takes hits itself and covers the viewport (`fixed inset-0`: an app-drawn modal sheet's backdrop, a full-screen
     *  overlay) is in the fixed box the touch is in, the hit or under it (a cover above would have taken the touch). A
     *  `pointer-events: none` (or `visibility: hidden`) layer is no cover: Tailwind UI's notification region
     *  (`pointer-events-none fixed inset-0` around a `pointer-events-auto` card, no scrim) hands the card's drags to the
     *  page, as a fixed header, tab bar or button does. iOS twin. */
    fun inViewportCover(screen: NNScreenView, hit: View?): Boolean {
        val fixed = screen.fixed
        var top: View? = hit // the fixed box (a child of a fixed root: the document's or the top layer's)
        while (top != null) {
            val p = top.parent as? View ?: return false
            if (p === fixed) return false
            if (p.parent === fixed) break
            top = p
        }
        if (top == null) return false
        val f = IntArray(2).also { fixed.getLocationInWindow(it) }
        val at = IntArray(2)
        fun covers(v: View): Boolean {
            if (v is NNBoxView && (v.tag as? dev.nextnative.dom.NNBox)?.owner != null && !v.pointerEventsNone && !v.ownHidden) {
                v.getLocationInWindow(at)
                if (at[0] <= f[0] + 1 && at[1] <= f[1] + 1 && at[0] + v.width >= f[0] + fixed.width - 1 && at[1] + v.height >= f[1] + fixed.height - 1) return true
            }
            if (v !is android.view.ViewGroup) return false
            for (k in 0 until v.childCount) { val c = v.getChildAt(k); if (c.visibility == View.VISIBLE && covers(c)) return true }
            return false
        }
        return covers(top)
    }

    /** The innermost touched view is not inside the page (the fixed layer): a vertical gesture to hand to it. */
    fun innermostOutside(page: View): Boolean {
        var v: View? = innermost?.get() ?: return false
        while (v != null) { if (v === page) return false; v = v.parent as? View }
        return true
    }

    private fun walk(vertical: Boolean, dir: Int): View? {
        var v: View? = innermost?.get()
        while (v != null) {
            val axis = if (vertical) v is ScrollView else v is HorizontalScrollView
            if (axis && v.isEnabled) {
                // the page is the last scroller: it takes the rest, at its edge too (its glow: Chrome's viewport
                // overscroll; left to the touched view, a drag on a text field ended as a tap that focused it)
                if (v is NNPageScrollView) return v.takeIf { !it.userLocked && !covered }
                val can = if (vertical) v.canScrollVertically(1) || v.canScrollVertically(-1) else v.canScrollHorizontally(1) || v.canScrollHorizontally(-1)
                if (can && if (vertical) v.canScrollVertically(dir) else v.canScrollHorizontally(dir)) return v
                // its pull-to-refresh, at its top (SPEC §10.10), while nothing around it can scroll back up first: a
                // box as tall as its content (no height limit: the page scrolls) is always at its top (iOS outerAtTop)
                if (vertical && dir < 0 && v is NNVScroll && v.pull != null && outerAtTop(v)) return v
                // contain / none: it keeps the gesture at its edge, also without overflow (Chrome: nothing moves);
                // a carousel only when it has overflow
                if (behaviour(v, vertical, can) != 0) return v
            }
            if (v is NNSheetLayer) return null // a bottom sheet's content: not the page under it
            if (vertical && v is NNScreenView) return v.page.takeIf { !it.userLocked && !covered } // from the fixed layer: the page
            v = v.parent as? View
        }
        return null
    }

    /** No vertical scroller around `v` (other boxes, the page, a sheet's) is scrolled down from its top. */
    private fun outerAtTop(v: View): Boolean {
        var p = v.parent as? View
        while (p != null) { if (p is ScrollView && p.isEnabled && p.scrollY > 0) return false; p = p.parent as? View }
        return true
    }

    /** 0 auto, 1 contain, 2 none on the axis (a carousel with overflow: contain). */
    private fun behaviour(v: View, vertical: Boolean, can: Boolean): Int {
        val bits = when (v) {
            is NNVScroll -> if (can && v.owner.carousel != null) return 1 else v.owner.scrollBits
            is NNHScroll -> if (can && v.owner.carousel != null) return 1 else v.owner.scrollBits
            else -> 0
        }
        val b = (if (vertical) bits shr 5 else bits shr 3) and 3
        return if (b and 2 != 0) 2 else b
    }
}

/** `touch-action` for pans (Pointer Events 3 §11, as Chrome applies it), the twin of iOS's DOM/NNScrollLatch.swift
 *  NNTouchAction: a touch may start a pan only in a direction every box from the one it went down on up to the nearest
 *  scroll container allows (Chrome re-allows pans at each scroller; the page's root is the last): `none` none, `pan-x` /
 *  `pan-y` one axis, `pan-left`… one direction to start with, `auto` / `manipulation` all (no page zoom natively). */
object NNTouchAction {
    /** Finger directions: 1 right (`pan-left`), 2 left, 4 down (`pan-up`), 8 up. */
    const val ALL = 15

    /** The pans of a computed `touch-action` (style/NNTouchPans.kt: JVM-tested). */
    fun pans(v: dev.nextnative.style.NNStyleValue?): Int = dev.nextnative.style.NNTouchPans.of(v)

    /** The pans a touch that went down on `hit` may start: the boxes' up to and including the nearest scroll container's.
     *  A carousel's scroll view stands for the page's JS drag (Embla), which pointer events drive whatever the boxes
     *  declare: its own axis may begin (Embla's setup puts `touch-action: pan-y pinch-zoom` on its container); the other
     *  keeps following the boxes. */
    fun pans(hit: View?): Int {
        var bits = ALL
        var v: View? = hit
        while (v != null) {
            if (v is NNBoxView) bits = bits and v.touchPans
            if (v is ScrollView || v is HorizontalScrollView) { // a box's scroll view: its box still counts; the page ends it
                ((v as? NNVScroll)?.owner ?: (v as? NNHScroll)?.owner)?.let { box ->
                    bits = bits and box.touchPans
                    box.carousel?.spec?.let { if (it.drag) bits = bits or (if (it.vertical) 12 else 3) }
                }
                break
            }
            v = v.parent as? View
        }
        return bits
    }

    /** Whether a pan whose first move is along `vertical`, the finger moving by `d` (down / right positive), may start. */
    fun starts(bits: Int, vertical: Boolean, d: Float): Boolean =
        bits and (if (vertical) (if (d > 0) 4 else 8) else (if (d > 0) 1 else 2)) != 0
}

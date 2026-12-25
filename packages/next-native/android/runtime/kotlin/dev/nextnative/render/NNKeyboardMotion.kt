// The layout of a keyboard animation with `interactive-widget=resizes-content` (NNScreen.resizesContent), moved with
// the IME frame by frame: nn-core lays the page out once for the keyboard's end height; the frames that layout changed
// are drawn between where they were and where it put them at the IME animation's progress (WindowInsetsAnimation,
// NNNavigator.keyboardProgress), as iOS animates them inside the keyboard's animation block (Core Animation
// interpolates the frames with the keyboard's curve). A vertical scroller showing its end keeps it (a chat list's
// newest message stays right above the composer): its offset moves with its frame. Frames changed later in the
// animation (a streamed token) move from there over what is left of it. Main thread.

package dev.nextnative.render

import android.view.View
import android.widget.ScrollView

class NNKeyboardMotion {
    private class Frame(val v: NNBoxView, val from: IntArray, val to: IntArray, val extent: IntArray?, val start: Float)
    private class Scroll(val v: View, val from: Int, val to: Int, val start: Float)
    private val frames = LinkedHashMap<NNBoxView, Frame>()
    private val scrolls = LinkedHashMap<View, Scroll>()
    /** No IME animation runs (before API 30, a hardware keyboard): the layout for keyboard height `target` is set at
     *  once, ends kept; NNScreen drops the motion once that layout is applied. */
    var instant = false
    var target = -1
    /** The IME animation's progress from the old keyboard height (0) to the new one (1). */
    var fraction = 0f
        private set

    /** The keyboard's whole move over the viewport (px, < 0: closing) and how much of env(safe-area-inset-bottom) it takes
     *  or gives back on the way (NNStyleEnv.covered): NNNavigator. */
    var total = 0
    var slack = 0
    /** The page pans with the keyboard (no resizes-content): the strip's change to the layout goes first
     *  (closing: last), so that what stood above it stays still until the keyboard is there. */
    var panned = false
    /** What the keyboard covers of the viewport on the frame drawn (px; -1: not yet drawn): where the page's sticky boxes stick. */
    var cut = -1

    /** The fraction of an edge's own travel `d` (px) at `f` of the keyboard's: what stood above the safe area travels up
     *  to `slack` less than the keyboard, so it waits until the keyboard has used the difference up (closing: rests that
     *  much earlier) and keeps its final gap to it in between. iOS: NNKeyboardGlue.own (lockstep). */
    fun own(f: Float, d: Int): Float {
        val all = Math.abs(total)
        val own = Math.abs(d)
        if (panned && own <= slack + 1) return if (own == 0) f else (if (total > 0) f * all / own else 1 - (1 - f) * all / own).coerceIn(0f, 1f)
        val short = all - own
        if (own == 0 || short <= 0 || short > slack + 1) return f
        return (if (total > 0) (f * all - short) / own else f * all / own).coerceIn(0f, 1f)
    }

    /** NNMounter: `v` was at `from` and is laid out at `to` now (already set); `atEnd`: its vertical scroller showed
     *  its end before. */
    fun moved(v: NNBoxView, from: IntArray, to: IntArray, extent: IntArray?, atEnd: Boolean, scrollFrom: Int) {
        val f = frames[v]
        // (moved again in the same animation: from where it is drawn now)
        val start = if (f != null) lerp(f, fraction) else from
        frames[v] = Frame(v, start, to, extent, fraction)
        val host = v.scrollHost as? ScrollView ?: return
        if (atEnd) scrolls[host] = Scroll(host, scrollFrom, maxOf(0, v.contentScrollRange), fraction)
    }

    /** The page keeps its end (NNScreenView): its offset goes from `from` to `to` with the keyboard. */
    fun scroll(v: View, from: Int, to: Int) { scrolls[v] = Scroll(v, from, to, fraction) }

    /** Draws everything at `f` (0…1) of the keyboard's movement. */
    fun progress(f: Float) {
        fraction = f.coerceIn(0f, 1f)
        reapply()
    }

    /** Puts the frames back where the IME is now (after a transaction set them to their end). */
    fun reapply() {
        for (e in frames.values) {
            val r = lerp(e, fraction)
            if (e.v.left != r[0] || e.v.top != r[1] || e.v.right != r[2] || e.v.bottom != r[3]) e.v.setFrame(r[0], r[1], r[2], r[3], e.extent)
        }
        for (s in scrolls.values) {
            val g = if (s.start == 0f) own(fraction, s.to - s.from) else part(s.start)
            s.v.scrollTo(0, Math.round(s.from + (s.to - s.from) * g))
        }
    }

    /** The end: everything at its laid-out place. */
    fun finish() = progress(1f)

    private fun part(start: Float): Float = if (start >= 1f) 1f else ((fraction - start) / (1f - start)).coerceIn(0f, 1f)

    private fun lerp(e: Frame, at: Float): IntArray {
        val g = if (e.start >= 1f) 1f else ((at - e.start) / (1f - e.start)).coerceIn(0f, 1f)
        return IntArray(4) {
            val d = e.to[it] - e.from[it]
            Math.round(e.from[it] + d * (if (it % 2 == 1 && e.start == 0f) own(g, d) else g)) // (top, bottom)
        }
    }
}

// A tab switch's motion on Android (`--native-tabbar-transition`; nn-core's half:
// dom/NNTabRail.transition). `fade`, the default, is Material 3's fade-through (MDC's MaterialFadeThrough with the M3
// tokens: 450 ms, the emphasized easing; with e the eased time, the old content's alpha 1 - e / 0.35, the new one's
// (e - 0.35) / 0.65, its scale 0.92 + 0.08 e about the content's centre); `slide` a pager's (both contents move by the
// content's width, by the tabs' order in the bar, on a critically damped spring of stiffness 400 from rest); `none`:
// at once, as with the system's animations off (NNMotion.reduced). The animator duration scale stretches both.
// Only the content moves: the new page's view (NNScreenView.page), its sheets (a persistent one over the bar) and its
// fixed boxes but the bar's (held: drawn here moved, NNBoxView.heldBy), and a picture of the old page (its page, fixed
// boxes and sheets, never its bar), drawn in the new
// screen view between its page and its fixed layer, as NNSegmentSlide draws a segment's. So the bar (the new page's
// markup, already showing the new tab; the rail beside the screens; the app's own bar views, NNTabBarSlot) stays still
// and live; no layout or scroll position changes. A tap on another tab meanwhile starts the next switch from a picture
// of what shows; back to the tab just left, a slide turns round from where it is. Every end puts the page's view back
// as it was. Main.

package dev.nextnative.app

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.view.View
import android.view.ViewGroup
import dev.nextnative.render.NNBoxView

class NNTabSwitch private constructor(
    context: android.content.Context,
    private val slide: Boolean,
    /** +1: the new tab is after the old one in the bar (the contents move left), -1: before. */
    private val d: Int,
    /** The tab (href) it leaves: a slide back to it turns round. */
    private val from: String?,
    /** The picture of what goes, and whether it is a page as it showed (not what a switch it stopped showed). */
    private var old: Bitmap?,
    private val clean: Boolean,
    /** Where a slide starts (0; a slide turned round: where the one it replaces was). */
    private val start: Float,
) : View(context) {
    /** The screen view it runs in (the new page's), from [enter]. */
    var host: NNScreenView? = null
        private set
    /** The fade's eased time, the slide's progress: 0 at the start, 1 at the end. */
    private var progress = 0f
    private var done = false
    private var bar: View? = null
    private val held = ArrayList<NNBoxView>()
    private var layer: ViewGroup? = null
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val animator = ValueAnimator.ofFloat(0f, 1f)
    private val joins = object : ViewGroup.OnHierarchyChangeListener {
        override fun onChildViewAdded(parent: View?, child: View?) { hold(child) }
        override fun onChildViewRemoved(parent: View?, child: View?) {}
    }

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS }

    /** Runs in `view`, the new page's screen view, just shown (`screen`: its screen, whose bar stays still). */
    fun enter(view: NNScreenView, screen: NNScreen) {
        if (done) return
        host = view
        bar = barChild(view, screen.tabTransition?.bar)
        // its fixed boxes, and the ones that join while it runs (a first visit's streamed composer), come with the page
        view.fixedBoxes?.let { f -> for (i in 0 until f.childCount) hold(f.getChildAt(i)); f.setOnHierarchyChangeListener(joins); layer = f }
        view.showSegmentSlide(this)
        animator.duration = if (slide) SPRING_MS else FADE_MS
        animator.interpolator = if (slide) android.view.animation.LinearInterpolator() else emphasized
        animator.addUpdateListener { if (!done) step(it.animatedValue as Float) }
        animator.addListener(object : AnimatorListenerAdapter() { override fun onAnimationEnd(a: Animator) { finish() } })
        step(0f)
        animator.start()
    }

    private fun hold(v: View?) {
        val b = v as? NNBoxView ?: return
        if (b === bar || b.heldBy != null) return
        b.heldBy = this
        held.add(b)
        invalidate()
    }

    /** `f`: the animator's value (the fade: already eased; the slide: the time fraction of [SPRING_MS]). */
    private fun step(f: Float) {
        val h = host ?: return
        progress = if (!slide || f >= 1f) f else {
            val t = f * SPRING_MS / 1000f // (critically damped from rest: x(t) = x0 (1 + ωt) e^-ωt)
            1f - (1f - start) * (1f + OMEGA * t) * Math.exp(-OMEGA * t.toDouble()).toFloat()
        }
        for (v in arrayOf(h.page, h.sheets)) { // (laid out over the whole screen view: their pivot is its centre)
            if (slide) v.translationX = d * h.width * (1 - progress)
            else {
                v.alpha = incomingAlpha
                v.scaleX = scale
                v.scaleY = scale
            }
        }
        invalidate()
    }

    private val incomingAlpha: Float get() = ((progress - FADE_OUT) / (1 - FADE_OUT)).coerceIn(0f, 1f)
    private val scale: Float get() = 0.92f + 0.08f * progress

    override fun onDraw(canvas: Canvas) {
        val h = host ?: return
        canvas.save()
        canvas.clipRect(0, 0, width, height)
        drawMoving(canvas, h)
        canvas.restore()
    }

    /** The picture going and the held fixed boxes coming, where they are now. */
    private fun drawMoving(canvas: Canvas, h: NNScreenView) {
        val w = h.width.toFloat()
        old?.let { b ->
            if (slide) canvas.drawBitmap(b, -d * w * progress, 0f, null)
            else {
                paint.alpha = Math.round(255 * (1 - (progress / FADE_OUT).coerceIn(0f, 1f)))
                if (paint.alpha > 0) canvas.drawBitmap(b, 0f, 0f, paint)
            }
        }
        if (held.isEmpty() || !slide && incomingAlpha <= 0f) return
        val n = canvas.save()
        if (slide) canvas.translate(d * w * (1 - progress), 0f)
        else {
            canvas.scale(scale, scale, w / 2, h.height / 2f)
            canvas.saveLayerAlpha(null, Math.round(255 * incomingAlpha))
        }
        for (v in held) if (v.heldBy === this) NNSegmentSlide.drawInPlace(canvas, h, v)
        canvas.restoreToCount(n)
    }

    /** Ends it now: the page's view as it was, the fixed boxes in their places, the picture gone. */
    fun finish() {
        if (done) return
        done = true
        animator.cancel()
        host?.let { h ->
            for (v in arrayOf(h.page, h.sheets)) { v.alpha = 1f; v.scaleX = 1f; v.scaleY = 1f; v.translationX = 0f }
            h.hideSegmentSlide(this)
        }
        layer?.setOnHierarchyChangeListener(null)
        layer = null
        for (b in held) if (b.heldBy === this) b.heldBy = null
        held.clear()
        old?.recycle()
        old = null
    }

    companion object {
        /** Material 3's motionDurationLong1. */
        const val FADE_MS = 450L
        /** The fade-through's split: the old content is gone at e = 0.35, the new one starts then. */
        private const val FADE_OUT = 0.35f
        /** The spring's run: within 0.01 % of its end (x(0.6 s) = 13 e^-12). */
        const val SPRING_MS = 600L
        /** √(stiffness 400 / mass 1) rad/s; damping 40: ζ = 1 (Compose's Spring.StiffnessMediumLow). */
        private const val OMEGA = 20f

        /** A switch from the page shown (its screen `out`, view `view`) to the tab `to`, from `from` (`d`: +1 when `to` is
         *  after it in the bar), its picture taken now; a switch running there (`running`) stops, what it shows being the
         *  picture (a slide back to the tab it came from turns round). Null: no motion (`none`, the system's animations
         *  off, no picture). */
        fun leave(out: NNScreen, view: NNScreenView, running: NNTabSwitch?, from: String?, to: String, d: Int): NNTabSwitch? {
            val r = running?.takeIf { !it.done && it.host === view }
            val style = out.tabTransition?.style
            if (style == null || style == "none" || NNMotion.reduced) { r?.finish(); return null }
            val slide = style == "slide"
            val background = if (slide) out.canvasColor or (0xFF shl 24) else null // (a page slides opaque; one fades over the window)
            val turn = slide && r != null && r.slide && r.clean && r.from == to
            val start = if (turn) 1 - r!!.progress else 0f
            val picture = if (r != null && !turn) r.shown(background)
            else { r?.finish(); picture(view, background) { c -> drawShown(c, view, view.page); drawFixed(c, view, barChild(view, out.tabTransition?.bar)); drawShown(c, view, view.sheets) } }
            r?.finish()
            return NNTabSwitch(view.context, slide, d, from, picture ?: return null, r == null || turn, start)
        }

        /** `v`, a child of `view` (its page, its sheets), as it shows: its scroll, its transform and opacity. */
        private fun drawShown(c: Canvas, view: NNScreenView, v: View) {
            if (v.alpha <= 0f || v.visibility != VISIBLE || v.parent !== view) return
            val n = c.save()
            c.translate(v.left.toFloat(), v.top.toFloat())
            if (!v.matrix.isIdentity) c.concat(v.matrix)
            if (v.alpha < 1f) c.saveLayerAlpha(null, Math.round(255 * v.alpha))
            c.translate(-v.scrollX.toFloat(), -v.scrollY.toFloat())
            v.draw(c)
            c.restoreToCount(n)
        }

        /** The fixed boxes but the bar, where they are. */
        private fun drawFixed(c: Canvas, view: NNScreenView, bar: View?) {
            val f = view.fixedBoxes ?: return
            for (i in 0 until f.childCount) f.getChildAt(i).takeIf { it !== bar && it !is dev.nextnative.web.NNWebOverlayHost }?.let { NNSegmentSlide.drawInPlace(c, view, it) }
        }

        /** The fixed layer's box that holds the bar's (the TabBar.Root's box, or a fixed box around it). */
        private fun barChild(view: NNScreenView, bar: dev.nextnative.dom.NNBox?): View? {
            val f = view.fixedBoxes ?: return null
            var v: View? = bar?.view
            while (v != null && v.parent !== f) v = v.parent as? View
            return v
        }

        /** What `draw` draws on `background` (opaque ARGB, null: none) in `view`'s size, drawn on the GPU now (a recording
         *  of the views' display lists: the screen's pixels; NNViewSnapshot). */
        private fun picture(view: View, background: Int?, draw: (Canvas) -> Unit): Bitmap? {
            val w = view.width
            val h = view.height
            if (w <= 0 || h <= 0) return null
            val n = android.graphics.RenderNode("nn-tab-switch")
            return try {
                n.setPosition(0, 0, w, h)
                val c = n.beginRecording()
                background?.let { c.drawColor(it) }
                draw(c)
                n.endRecording()
                dev.nextnative.render.NNViewSnapshot.render(n, w, h)
            } catch (e: Exception) {
                android.util.Log.i("next-native", "tab switch: no picture ($e)")
                null
            } finally {
                n.discardDisplayList()
            }
        }
    }

    /** What shows now (the page and its sheets as they move, the picture going, the held boxes) as one picture: the next
     *  switch's start. */
    private fun shown(background: Int?): Bitmap? {
        val h = host ?: return null
        return picture(h, background) { c -> drawShown(c, h, h.page); drawMoving(c, h); drawShown(c, h, h.sheets) }
    }
}

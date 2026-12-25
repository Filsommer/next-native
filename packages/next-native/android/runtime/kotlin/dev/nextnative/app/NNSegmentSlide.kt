// The slide of a route segment swapped inside one document (NNNavigator.pushSegment, SPEC §10.4): a picture of the page
// just before the swap and a recording of it just after (its live views' display lists), drawn over the page's own views (below its fixed layer, so a tab bar or a fixed
// header stays still and live) inside the band the swapped segment covers; outside it the layouts show as they are.
// A push brings the new content in from the right over the old one, which moves 30 % left (the twin of a pushed
// screen's slide); back moves the content left the other way. Only while it runs: then the live views show. What goes
// is a picture of the page, its recording drawn on the GPU while nn-core renders the swap (its views are gone once the
// swap applies; the GPU draws what the screen does: hardware bitmaps, shadows, filters, backdrops; a software draw
// only if that fails); what comes is a RenderNode recording of the page (no pixels drawn: its views stay). Main.
// The fixed boxes that come with the swap (in the fixed layer, not the page: the re-entered group's tab pill and
// floating button on back) move with what comes: the boxes that join the fixed layer after the picture are held
// (NNBoxView.heldBy: their place in the layer draws nothing) and drawn here, under the outgoing picture on back, as iOS
// lowers them under the outgoing page; the layouts' fixed chrome (there before and after) stays live and still above.
// The fixed boxes that go with the swap (the old content's: a chat's `fixed bottom-0` composer, gone from the layer once
// the swap applies) move with the old picture, outside the band too (recordings taken with it; a push's go under the new
// content's edge), as iOS moves pictures of them in its outgoing page.
// A layout whose segments fade (`--native-segment-transition: fade`, `motion`; iOS NNSegmentTransition.crossFade): the
// same pictures in the same band, the new content in place and the old one fading out over it (`fade`, FADE_MS); one
// with `none` has no slide (NNNavigator.startSlide: the swap shows at once).

package dev.nextnative.app

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Rect
import android.view.View

class NNSegmentSlide(private val host: NNScreenView, val forward: Boolean, background: Int) : View(host.context) {
    private val background = background or (0xFF shl 24)
    private var old: Bitmap? = null
    private var new: android.graphics.RenderNode? = null
    private val clip = Rect()
    /** The content column's left and right (px) beside a layout's sidebar: the pages move by its width, inside it (an
     *  UISplitViewController's column; iOS NNSegmentTransition.column); null: by the screen's. */
    private var column: IntArray? = null
    /** A cross-fade instead of the slide (`--native-segment-transition: fade`): set before `captureNew`. */
    var fade = false
    /** How far the content coming in (a push: the new one; back: the one that leaves) has come in: 0 out, 1 in place. */
    var progress = if (forward) 0f else 1f
        set(value) { field = value; invalidate() }

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS }

    /** The fixed layer's boxes when the picture was taken (the layouts' and the leaving content's), and the ones that
     *  joined it since (the content that comes in: drawn here while the slide runs). */
    private var before: Set<View>? = null
    /** The fixed layer's boxes when the picture was taken (in its paint order), each pictured where it showed (pixels: the
     *  swap detaches the old content's views, whose recordings then lose their children); `leftFixed`: the ones the swap
     *  took away (the old content's), drawn with it (`leaving`: until the swap applies the live ones show, above the slide;
     *  pictured too, a translucent layout header showed twice). */
    private class Pic(@JvmField val bitmap: Bitmap, @JvmField val x: Float, @JvmField val y: Float, @JvmField val sticky: Boolean)
    private var oldFixed: List<Pair<View, Pic>> = emptyList()
    private var leftFixed: List<Pair<Pic, List<Pic>>> = emptyList()
    private var layer: android.view.ViewGroup? = null
    private val held = ArrayList<View>()
    private val joins = object : android.view.ViewGroup.OnHierarchyChangeListener {
        override fun onChildViewAdded(parent: View?, child: View?) { hold(child) }
        override fun onChildViewRemoved(parent: View?, child: View?) {}
    }

    private fun hold(v: View?) {
        val b = v as? dev.nextnative.render.NNBoxView ?: return
        // (only while it shows: an early picture still waiting for its swap draws nothing, and a swap that fell back to a
        // whole render never shows it: a held box would draw nothing for good, racketshop C-193's navbar)
        if (parent == null || before?.contains(b) != false || b.heldBy != null) return
        // (a sticky box raised into the layer over a fixed one that came, a layout's footer over the new page's composer,
        // stays where it is)
        if ((b.tag as? dev.nextnative.dom.NNBox)?.style?.get(dev.nextnative.style.NNProp.position)?.keyword == "sticky") return
        b.heldBy = this
        held.add(b)
        invalidate()
    }

    /** The app's own tab bar views come with the swap (NNScreenView.takeSlot): they move with the bar they belong to. */
    fun hold(s: NNTabBarSlot) {
        if (before == null || s.heldBy != null) return
        s.heldBy = this
        held.add(s)
        invalidate()
    }

    private fun holder(v: View): View? = (v as? dev.nextnative.render.NNBoxView)?.heldBy ?: (v as? NNTabBarSlot)?.heldBy

    /** Pictures what shows now (before the swap) and covers the page with it (`show` false: later, `show()`, right
     *  before the swap applies: the picture is taken while nn-core renders the swap). False when it cannot be pictured. */
    fun captureOld(show: Boolean = true): Boolean {
        old = capture() ?: return false
        clip.set(0, 0, host.width, host.height)
        host.fixedBoxes?.let { f ->
            before = (0 until f.childCount).mapTo(HashSet()) { f.getChildAt(it) }; f.setOnHierarchyChangeListener(joins); layer = f
            oldFixed = (0 until f.childCount).mapNotNull { i -> f.getChildAt(i).takeUnless { it is dev.nextnative.web.NNWebOverlayHost }?.let { v -> pictureInPlace(v)?.let { v to it } } }
        }
        if (show) show()
        return true
    }

    fun show() { if (old != null && parent == null) host.showSegmentSlide(this) }

    /** The swap is applied: what shows now comes in (recorded again each frame: a scroll or a streamed row after the
     *  swap shows in it); only `rect` (px in the screen view: the contents' band) moves. */
    fun captureNew(rect: Rect?, column: IntArray? = null): Boolean {
        new = record() ?: return false
        if (rect != null && !rect.isEmpty) clip.set(rect)
        leftFixed = leaving()
        this.column = column
        if (column != null) { clip.left = column[0]; clip.right = column[1] }
        started = true
        NNDevHooks.keyboardTrace?.invoke("segment slides in", -1) // (test hooks: the keyboard's timing vs the push)
        invalidate()
        return true
    }

    /** `captureNew` ran: the slide is under way. */
    var started = false
        private set

    internal var onFinish: (() -> Unit)? = null

    fun finish() {
        onFinish?.let { onFinish = null; it() }
        host.hideSegmentSlide(this)
        layer?.setOnHierarchyChangeListener(null)
        layer = null
        for (b in held) if (holder(b) === this) { if (b is NNTabBarSlot) b.heldBy = null else (b as dev.nextnative.render.NNBoxView).heldBy = null }
        held.clear()
        before = null
        old?.recycle(); new?.discardDisplayList()
        old = null; new = null
        oldFixed.forEach { it.second.bitmap.recycle() }
        oldFixed = emptyList(); leftFixed = emptyList()
    }

    private fun capture(): Bitmap? {
        val t0 = System.nanoTime()
        try { return record()?.let { n -> dev.nextnative.render.NNViewSnapshot.render(n, host.width, host.height).also { n.discardDisplayList() } } ?: draw() } finally { if (NNTapProbe.enabled) android.util.Log.i("NNSeg", "picture ${(System.nanoTime() - t0) / 100_000 / 10.0} ms") }
    }

    private fun draw(): Bitmap? {
        val page = host.page
        val w = host.width
        val h = host.height
        if (w <= 0 || h <= 0) return null
        var b: Bitmap? = null
        return try {
            b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            val c = Canvas(b)
            c.drawColor(background)
            c.translate((page.left - page.scrollX).toFloat(), (page.top - page.scrollY).toFloat())
            page.draw(c)
            b
        } catch (e: Exception) {
            android.util.Log.i("next-native", "segment slide: no picture ($e)")
            b?.recycle()
            null
        }
    }

    /** The old content's fixed boxes the swap took off the screen (a layout's sticky box raised into the layer while over
     *  a fixed one went back to the page: not gone), each with the layouts' sticky boxes the positioning painted over it at
     *  rest (raised into the layer after it, there still: a footer after the chat's composer in the document), which stay
     *  over it while it moves (iOS NNSegmentTransition.chrome's `over`). */
    private fun leaving(): List<Pair<Pic, List<Pic>>> = oldFixed.mapIndexedNotNull { i, (v, p) ->
        if (v.parent === layer || v.isAttachedToWindow) null
        else p to oldFixed.subList(i + 1, oldFixed.size).filter { (o, q) -> q.sticky && o.isAttachedToWindow }.map { it.second }
    }

    /** `v` (a fixed box) as it shows now: a picture of its box (px in the screen view: where it is). */
    private fun pictureInPlace(v: View): Pic? {
        if (v.visibility != VISIBLE || v.width <= 0 || v.height <= 0) return null
        val at = IntArray(2).also { v.getLocationInWindow(it) }
        val o = IntArray(2).also { host.getLocationInWindow(it) }
        val x = (at[0] - o[0]).toFloat()
        val y = (at[1] - o[1]).toFloat()
        val n = android.graphics.RenderNode("nn-segment-fixed")
        return try {
            n.setPosition(0, 0, v.width, v.height)
            n.beginRecording().let { c -> c.translate(-x, -y); drawInPlace(c, host, v) }
            n.endRecording()
            val sticky = (v.tag as? dev.nextnative.dom.NNBox)?.style?.get(dev.nextnative.style.NNProp.position)?.keyword == "sticky"
            dev.nextnative.render.NNViewSnapshot.render(n, v.width, v.height)?.let { Pic(it, x, y, sticky) }
        } catch (e: Exception) { null } finally { n.discardDisplayList() }
    }

    /** The page as it shows now, as a recording of its views' display lists (the same pixels as their own drawing). */
    private fun record(): android.graphics.RenderNode? {
        val page = host.page
        if (host.width <= 0 || host.height <= 0) return null
        return try {
            android.graphics.RenderNode("nn-segment-slide").also { n ->
                n.setPosition(0, 0, host.width, host.height)
                val c = n.beginRecording()
                c.drawColor(background)
                c.translate((page.left - page.scrollX).toFloat(), (page.top - page.scrollY).toFloat())
                page.draw(c)
                n.endRecording()
            }
        } catch (e: Exception) {
            android.util.Log.i("next-native", "segment slide: no recording ($e)")
            null
        }
    }

    override fun onDraw(canvas: Canvas) {
        if (fade) return drawFade(canvas)
        val c = column
        val w = (if (c == null) width else c[1] - c[0]).toFloat()
        val ox = if (forward) -w * PARALLAX * progress else w * (1 - progress) // the old content's offset
        val nx = if (forward) w * (1 - progress) else -w * PARALLAX * progress // the new one's
        canvas.save()
        canvas.clipRect(clip)
        canvas.drawColor(background)
        // (beside a sidebar each page is its part in the column: what it draws left of it would cover the other page)
        val inColumn = { dx: Float, draw: () -> Unit ->
            val n = canvas.save()
            canvas.translate(dx, 0f)
            if (c != null) canvas.clipRect(c[0], 0, c[1], height)
            draw()
            canvas.restoreToCount(n)
        }
        val drawOld = { old?.let { b -> inColumn(ox) { canvas.drawBitmap(b, 0f, 0f, null) } } }
        if (new != null) new = record() ?: new // (the live views as they are this frame)
        val drawNew = { new?.let { n -> inColumn(nx) { canvas.drawRenderNode(n) } } }
        // (what comes in from the right is on top; the old content's fixed boxes with it, wherever they are: under the
        // new content's edge on a push)
        val drawOldFixed = { edge: Float? ->
            val left = if (started) leftFixed else leaving() // (before the swap applies: the ones gone already, in place)
            if (left.isNotEmpty()) {
                val n = canvas.save()
                canvas.clipRect((c?.get(0) ?: 0).toFloat(), 0f, edge ?: (c?.get(1) ?: width).toFloat(), height.toFloat())
                for ((p, over) in left) {
                    val m = canvas.save()
                    for (o in over) canvas.clipOutRect(o.x, o.y, o.x + o.bitmap.width, o.y + o.bitmap.height)
                    if (started) canvas.translate(ox, 0f)
                    canvas.drawBitmap(p.bitmap, p.x, p.y, null)
                    canvas.restoreToCount(m)
                }
                canvas.restoreToCount(n)
            }
        }
        if (forward) {
            drawOld()
            canvas.restore()
            drawOldFixed((c?.get(0) ?: 0) + nx)
            canvas.save()
            canvas.clipRect(clip)
            drawNew()
        } else drawNew()
        canvas.restore()
        if (new != null) { // (its fixed boxes, wherever they are on screen: not only in the band; in the column, if any)
            val n = canvas.save()
            if (c != null) { canvas.clipRect(c[0], 0, c[1], height); canvas.clipRect(c[0] + nx, 0f, c[1] + nx, height.toFloat()) }
            drawHeld(canvas, nx)
            canvas.restoreToCount(n)
        }
        if (!forward) { canvas.save(); canvas.clipRect(clip); drawOld(); canvas.restore(); drawOldFixed(null) }
    }

    /** The cross-fade: the new content in place (its held fixed boxes over it), the old one over both, fading out. */
    private fun drawFade(canvas: Canvas) {
        val t = if (forward) progress else 1 - progress // (how far it is: the old content's opacity is 1 - t)
        canvas.save()
        canvas.clipRect(clip)
        canvas.drawColor(background)
        if (new != null) new = record() ?: new
        new?.let { canvas.drawRenderNode(it) }
        canvas.restore()
        if (new != null) drawHeld(canvas, 0f)
        val b = old ?: return
        val n = canvas.saveLayerAlpha(android.graphics.RectF(clip), Math.round((1 - t).coerceIn(0f, 1f) * 255))
        canvas.clipRect(clip)
        canvas.drawBitmap(b, 0f, 0f, null)
        canvas.restoreToCount(n)
        if (leftFixed.isNotEmpty()) { // (the old content's fixed boxes fade with it)
            val m = canvas.saveLayerAlpha(null, Math.round((1 - t).coerceIn(0f, 1f) * 255))
            for ((p, _) in leftFixed) canvas.drawBitmap(p.bitmap, p.x, p.y, null)
            canvas.restoreToCount(m)
        }
    }

    /** The held fixed boxes offset by `dx`, each where it is on screen: its ancestors' places, scrolls, transforms and
     *  opacity up to the screen view (as NNBackdrop draws a view outside its parent). */
    private fun drawHeld(canvas: Canvas, dx: Float) {
        if (held.isEmpty()) return
        val saved = canvas.save()
        canvas.translate(dx, 0f)
        for (v in held) if (holder(v) === this) drawInPlace(canvas, host, v)
        canvas.restoreToCount(saved)
    }

    companion object {
        /** How far the content below moves left (a pushed screen's parallax, NNNavigator). */
        const val PARALLAX = 0.3f
        /** A segment's cross-fade: the framework's short animation (`config_shortAnimTime`; iOS crossFadeDuration). */
        const val FADE_MS = 200L

        /** The slide's band from the segment's top and bottom (px in the screen view): reaching the page's top or bottom
         *  edge it takes the status bar's or the navigation bar's band too, where the page draws its edge (NNBandPainter),
         *  so the leaving page's band moves with it (iOS NNSegmentTransition: copies of NNPageBand); before, the incoming
         *  page's band showed under the leaving page from the first frame. */
        fun edges(top: Int, bottom: Int, padTop: Int, padBottom: Int, height: Int): IntArray =
            intArrayOf(if (top <= padTop + 1) 0 else top, if (bottom >= height - padBottom - 1) height else bottom)

        /** `--native-segment-transition` of `segment`'s swaps ("slide", "fade", "none"; iOS NNSegmentTransition.motion):
         *  the declared value its wrapper has (inherited: one on `html` or a layout above counts), else the nearest
         *  `native-segment-transition-*` class `styles` has no rule for (no Tailwind utilities).
         *  The segment band and column can fill the viewport after scrolling past shared content. nn-core. */
        fun motion(segment: dev.nextnative.dom.NNElement?, styles: dev.nextnative.style.NNStyleTable,
                   layout: dev.nextnative.forms.NNFormsBridge.SegmentLayout?, height: Float): String {
            val m = declaredMotion(segment, styles)
            if (m == "auto") {
                return if (wholeScreen(layout, height)) "slide" else "swap"
            }
            return if (m == "fade" && NNMotion.reduced) "none" else m
        }

        /** Capture the departing layout's option. System Back itself is always available. */
        fun backSwipe(segment: dev.nextnative.dom.NNElement?, motion: String,
                      layout: dev.nextnative.forms.NNFormsBridge.SegmentLayout?, height: Float): Boolean {
            val attr = "data-native-back-swipe"
            return when (segment?.parent?.closest { it.props[attr] != null }?.props?.get(attr)?.string) {
                "on" -> true
                "off" -> false
                "auto" -> wholeScreen(layout, height)
                else -> previewsBack(motion) // compatibility for unmigrated layouts
            }
        }

        private fun wholeScreen(layout: dev.nextnative.forms.NNFormsBridge.SegmentLayout?, height: Float): Boolean {
            val rect = layout?.rect ?: return true
            return !layout.sharedFlow && rect.size != 6 && rect[1] <= 0f && rect[3] >= height
        }

        // Old bundles inferred preview eligibility from the transition.
        fun previewsBack(motion: String?) = motion == "slide"
        fun animatesTraversal(motion: String?) = previewsBack(motion) || motion == "fade"

        fun declaredMotion(segment: dev.nextnative.dom.NNElement?, styles: dev.nextnative.style.NNStyleTable): String {
            var e = segment?.parent
            while (e != null) {
                // its own declaration (a value its parent does not have): an inherited one is read where it is declared,
                // so a class of a nearer element (no utilities) wins over it; a class with a rule (the utilities) already
                // spoke through the cascade, which another rule may have won (`fade md:native-segment-transition-none`)
                val v = e.style?.native?.get("--native-segment-transition")
                if (v != null && v != e.parent?.style?.native?.get("--native-segment-transition")) return v.trim().takeIf { it == "fade" || it == "none" || it == "slide" } ?: "auto"
                val classes = e.classList
                for (m in arrayOf("none", "fade", "slide")) {
                    val c = "native-segment-transition-$m"
                    if (c in classes && !styles.hasClassRule(c)) return m
                }
                e = e.parent
            }
            return "auto"
        }

        /** `v` (a view inside `host`, held or not) drawn where it is on screen: its ancestors' places, scrolls,
         *  transforms and opacity up to `host` (as NNBackdrop draws a view outside its parent). Also NNTabSwitch. */
        internal fun drawInPlace(canvas: Canvas, host: View, v: View) {
            if (v.visibility != VISIBLE) return
            val chain = ArrayList<View>()
            var a: View? = v
            while (a != null && a !== host) { chain.add(a); a = a.parent as? View }
            if (a == null) return // (left the screen)
            val saved = canvas.save()
            for (i in chain.indices.reversed()) {
                val n = chain[i]
                val p = n.parent as View
                canvas.translate((n.left - p.scrollX).toFloat(), (n.top - p.scrollY).toFloat())
                (n as? dev.nextnative.render.NNBoxView)?.shownMatrix?.let { canvas.concat(it) }
                if (!n.matrix.isIdentity) canvas.concat(n.matrix)
                if (n.alpha < 1f) canvas.saveLayerAlpha(null, (n.alpha * 255).toInt())
            }
            dev.nextnative.render.NNBoxView.drawingHeld = true
            try { v.draw(canvas) } finally { dev.nextnative.render.NNBoxView.drawingHeld = false }
            canvas.restoreToCount(saved)
        }
    }
}

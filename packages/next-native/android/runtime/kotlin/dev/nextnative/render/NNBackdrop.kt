// CSS `backdrop-filter` (Tailwind `backdrop-blur-*`, `backdrop-saturate-*`, …) on API 31+, the twin of
// ios/Runtime/DOM/NNBackdropView.swift: what lies behind a box is filtered and drawn below its CSS background, clipped
// to its rounded border box, as the web draws it.
//
// "What lies behind" is everything painted before the box: a RenderNode records it in a drawn frame (pre-draw)
// by walking from the window's root view down to the box: at each ancestor its own painting (a box's paintSelf, a
// view's background drawable: the window background is the canvas color), then its children in drawing order up to
// the one leading to the box; what comes after paints above the box and is left out, as is the box itself. Children
// are drawn as references to their own RenderNodes (ViewGroup.drawChild), so a recording costs a few calls per level
// and never draws the page again. Only children that reach the box are referenced (one that misses it and does not
// clip its children is looked into instead, as iOS's hideOutside does, unless all of its descendants miss it too: NNGroup
// caches where they are until a change inside it, so a walk past a long list looks at each row once): a reference to
// everything before would nest, each earlier backdrop holding what was before it in turn (30 blurred cards: 2^30
// visits per frame). The node is drawn
// in the box's coordinates (the inverse of the box's place in the
// window), so it shows what scrolled under a fixed or sticky box in the frame it scrolled (a fling's step is taken
// first: ScrollView.computeScroll is idempotent within a frame). Since a backdrop only holds what was painted before
// its box, two backdrops never reference each other's nodes in a cycle.
//
// A recording is made again only when what is behind may have changed: every
// invalidation in the app passes the activity's root (onDescendantInvalidated → `invalidated`) and marks the
// backdrops it may change (not those of a box it lies in, nor those of a box inside the scroll view that scrolled);
// what moves relative to the box without one (the page scrolling under a sticky header) changes the walk's `key`: the
// views it draws with their place relative to the box, and what of the box each clip leaves. Otherwise the node keeps
// its display list, and HWUI renders and filters its layer only when that changes.
//
// The node's RenderEffect is the filter: `blur(r)` a Gaussian of σ = r CSS px with mirrored edges (Chrome's backdrop
// edge mode), the color functions (saturate, brightness, contrast, grayscale, sepia, hue-rotate, invert, opacity) one
// color matrix applied after the blur (they commute with it up to clamping). HWUI renders the node into a layer and
// filters it on the GPU; the layer has 4 px of blur per pixel at most and at least 1/16 of the box's resolution per axis
// (`scale`, Skia's own rule): the blur hides it, and a large blur renders and filters a fraction of the pixels (SwiftShader
// emulator, the lab's scroll page at ¼: the RenderThread's extra time per frame 11 → 7 ms; the Redmi's Shop scroll, ¼ →
// 1/16: p50 / p95 −1 / −1 ms). Boxes off screen keep their last recording; a box
// that never draws a backdrop (no `backdrop-filter`, or below API 31, where the CSS background shows alone as in a
// browser without the feature) has no node and no listener.

package dev.nextnative.render

import android.graphics.Canvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Matrix
import android.graphics.Outline
import android.graphics.Path
import android.graphics.RectF
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.Shader
import android.graphics.drawable.ColorDrawable
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.widget.HorizontalScrollView
import android.widget.ScrollView
import kotlin.math.ceil

/** A parent that draws a child as its own RenderNode for a backdrop (ViewGroup.drawChild is protected). */
interface NNBackdropParent {
    fun drawChildForBackdrop(canvas: Canvas, child: View, drawingTime: Long)
}

/** API 31+ only (NNBoxView creates it there). */
internal class NNBackdrop(private val box: NNBoxView) : ViewTreeObserver.OnPreDrawListener {
    companion object {
        /** The layer's smallest resolution: 4 px of blur per layer pixel down to 1/16, Skia's own rule (its GPU blur
         *  downsamples until σ ≤ 4 px). A ¼ floor cost ~1 ms p50/p95 on the Redmi's scroll;
         *  `--ef NNBackdropMinScale` overrides it for measurements. */
        @JvmField var minScale = 0.0625f
        /** The attached backdrops: an invalidation marks those whose backdrop it may change (`invalidated`). */
        private val active = ArrayList<NNBackdrop>()
        /** Every invalidation in the activity's content passes here (its root's onDescendantInvalidated). */
        @JvmStatic fun invalidated(target: View) {
            for (i in active.indices) { val b = active[i]; if (!b.dirty && !b.unaffectedBy(target)) b.dirty = true }
        }
    }
    /** Something behind the box may have changed since the last recording (an invalidation outside it). */
    private var dirty = true
    // Reuse the recording walk's bounds test, including transforms, overflow and stacking.
    // True records a whole subtree, false only that ancestor's own painting. The pre-draw
    // geometry key still detects views entering or leaving the recorded region.
    private val recorded = java.util.IdentityHashMap<View, Boolean>()
    /** The last recording's geometry relative to the box (`note`): what the walk drew, where, and its clips. */
    private var key = 0L
    private var k = 0L
    private val node = RenderNode("nn-backdrop")
    private var blur = 0f
    private var matrix: FloatArray? = null
    private var observer: ViewTreeObserver? = null
    private val path = ArrayList<View>()
    private val toWindow = Matrix()
    private val inverse = Matrix()
    private val bounds = RectF()
    private val outline = Outline()
    private val clip = Path()

    /** The layer's resolution (a fraction of the box's pixels): 4 px of blur per pixel at most, at least `minScale`, as
     *  the iOS snapshot path does (a blur hides it; a fraction of the pixels to render and filter for a large blur). */
    private var scale = 1f

    /** `blurPx`: σ in px; `colors`: the color functions as a 4×5 matrix (null: none). */
    fun configure(blurPx: Float, colors: FloatArray?) {
        if (blurPx == blur && (colors?.contentEquals(matrix) ?: (matrix == null))) return
        dirty = true
        blur = blurPx
        matrix = colors
        scale = if (blurPx > 0) (4f / blurPx).coerceIn(minScale, 1f) else 1f
        val b = if (blurPx > 0) NNColors.skiaRadius(blurPx * scale * 2).let { RenderEffect.createBlurEffect(it, it, Shader.TileMode.MIRROR) } else null
        val c = colors?.let { RenderEffect.createColorFilterEffect(ColorMatrixColorFilter(ColorMatrix(it))) }
        node.setRenderEffect(if (b != null && c != null) RenderEffect.createChainEffect(c, b) else b ?: c)
    }

    fun attach() {
        if (observer != null) return
        observer = box.viewTreeObserver.also { it.addOnPreDrawListener(this) }
        active.add(this)
        dirty = true
    }

    fun detach() {
        observer?.let { if (it.isAlive) it.removeOnPreDrawListener(this) }
        observer = null
        active.remove(this)
        recorded.clear()
    }

    /** A change of `t` leaves the backdrop as it is: the box and what is inside it paint above it; a scroll view the box
     *  is in moves it with what scrolls along (what moves relative to the box changes the recording's `key`). */
    private fun unaffectedBy(t: View): Boolean {
        var v: View? = t
        while (v != null) {
            if (v === box) return true
            val subtree = recorded[v]
            if (subtree == true) return false
            if (v === t && subtree == false && t !is ScrollView && t !is HorizontalScrollView) return false
            v = v.parent as? View
        }
        return true
    }

    override fun onPreDraw(): Boolean {
        record()
        return true
    }

    /** The uniform corner radius the node's outline clips to (box px; 0: none, or mixed radii clipped by a path). */
    private var radius = 0f

    /** Draws the filtered backdrop in the box's coordinates (`r`: its fitted corner radii, px). */
    fun draw(canvas: Canvas, w: Float, h: Float, r: FloatArray) {
        // drawn even before its first recording (a box that comes into view records in the frame it shows; the box's
        // display list references the node, so the node's later size and outline apply without redrawing the box)
        if (!canvas.isHardwareAccelerated) return
        val rounded = r.any { it > 0 }
        val uniform = box.paint.cornerShapes == null && r.all { it == r[0] } // one circular radius
        radius = if (rounded && uniform) r[0] else 0f
        clipNode()
        if (!rounded || uniform) {
            canvas.drawRenderNode(node)
            return
        }
        if (!box.contour(clip, w, h)) box.roundRect(clip, 0f, 0f, w, h, r) // shaped corners (NNCornerShape), mixed radii: an outline clips only (round) rects before API 33
        canvas.save()
        canvas.clipPath(clip)
        canvas.drawRenderNode(node)
        canvas.restore()
    }

    /** The outline at the node's current size, in the layer's pixels (the node is scaled up to the box): set by each
     *  recording too, as the node's size is (a box drawn before its first recording has a 0 × 0 node). */
    private fun clipNode() {
        if (radius > 0) {
            outline.setRoundRect(0, 0, node.width, node.height, radius / node.scaleX)
            node.setOutline(outline)
        }
        node.setClipToOutline(radius > 0)
    }

    private fun record() {
        val w = box.width
        val h = box.height
        if (w <= 0 || h <= 0 || !box.isShown) return
        path.clear()
        var v: View = box
        while (true) {
            // HWUI can still traverse and filter a layer under a transparent drawer.
            // Stop referencing the moving content behind it. The first visible
            // pre-draw records the current content, even if the geometry is unchanged.
            if (v is NNBoxView && v.transparentForBackdrop) {
                if (node.hasDisplayList()) node.discardDisplayList()
                recorded.clear()
                dirty = true
                return
            }
            path.add(v)
            v = v.parent as? View ?: break
        }
        if (path.size < 2) return
        // a running fling takes this frame's step now (ScrollView.computeScroll runs again in the draw, to no effect)
        for (i in 1 until path.size) { val a = path[i]; if (a is ScrollView || a is HorizontalScrollView) a.computeScroll() }
        // where the box is in the window: translate(left − parent's scroll, top − …) · animationMatrix · transform
        toWindow.reset()
        for (c in path) {
            if (!c.matrix.isIdentity) toWindow.postConcat(c.matrix)
            shown(c)?.let { if (!it.isIdentity) toWindow.postConcat(it) }
            val p = c.parent as? View
            toWindow.postTranslate((c.left - (p?.scrollX ?: 0)).toFloat(), (c.top - (p?.scrollY ?: 0)).toFloat())
        }
        val bleed = ceil(box.bleedTop).toInt()
        bounds.set(0f, -bleed.toFloat(), w.toFloat(), h.toFloat())
        toWindow.mapRect(bounds)
        val root = path[path.size - 1]
        if (bounds.right <= 0 || bounds.bottom <= 0 || bounds.left >= root.width || bounds.top >= root.height) return
        if (!toWindow.invert(inverse)) return
        val lw = ceil(w * scale).toInt()
        val lh = ceil((h + bleed) * scale).toInt()
        node.setPosition(0, -bleed, lw, -bleed + lh)
        node.setPivotX(0f)
        node.setPivotY(0f)
        node.setScaleX(w.toFloat() / lw)
        node.setScaleY((h + bleed).toFloat() / lh)
        // Filter Effects 2 §3: only what the nearest Backdrop Root holds (transparent around it)
        top = path.size - 1
        for (i in 1 until path.size - 1) if ((path[i] as? NNBoxView)?.isBackdropRoot == true) { top = i; break }
        // the same as the last recording (nothing behind the box changed, nothing moved relative to it: a badge on a card
        // of a scrolling page): HWUI keeps the layer and its filtered image, so neither is rendered again
        val seed = (((w * 31L + h) * 31 + bleed) * 31 + lw * 961L + lh) * 31 + top
        if (!dirty) {
            k = seed
            matrix(0).reset()
            walk(null, path.size - 1, 0) // the key only
            if (k == key) return
        }
        k = seed
        clipNode()
        recorded.clear()
        val canvas = node.beginRecording(lw, lh)
        try {
            canvas.scale(lw.toFloat() / w, lh.toFloat() / (h + bleed))
            canvas.translate(0f, bleed.toFloat())
            canvas.concat(inverse)
            matrix(0).reset() // the root's coordinates are the window's
            walk(canvas, path.size - 1, 0)
        } finally {
            node.endRecording()
        }
        key = k
        dirty = false
    }

    /** The index in `path` of the Backdrop Root (the window's root view without one). */
    private var top = 0

    /** Per depth of the walk: the canvas's coordinates → the window's (the recording's culling, `misses`). */
    private val levels = ArrayList<Matrix>()
    private fun matrix(depth: Int): Matrix {
        while (levels.size <= depth) levels.add(Matrix())
        return levels[depth]
    }
    private val probe = RectF()

    /** Moves the canvas and level `d + 1` (from level `d`) into `child`'s coordinates: translate(left, top) ·
     *  animationMatrix · transform properties (its parent's scroll is already applied). */
    private fun place(c: Canvas?, child: View, d: Int) {
        val m = matrix(d + 1)
        m.set(matrix(d))
        c?.translate(child.left.toFloat(), child.top.toFloat())
        m.preTranslate(child.left.toFloat(), child.top.toFloat())
        shown(child)?.let { c?.concat(it); m.preConcat(it) }
        if (!child.matrix.isIdentity) { c?.concat(child.matrix); m.preConcat(child.matrix) }
    }

    /** Scrolls level `d` with the canvas (a parent's children are drawn at its scroll). */
    private fun scroll(c: Canvas?, v: View, d: Int) {
        c?.translate(-v.scrollX.toFloat(), -v.scrollY.toFloat())
        matrix(d).preTranslate(-v.scrollX.toFloat(), -v.scrollY.toFloat())
    }

    /** `child` (of the parent whose scrolled coordinates are level `d`) lies outside the box (window `bounds`). */
    private fun misses(child: View, d: Int): Boolean {
        val m = tmp
        m.set(matrix(d))
        m.preTranslate(child.left.toFloat(), child.top.toFloat())
        shown(child)?.let { m.preConcat(it) }
        if (!child.matrix.isIdentity) m.preConcat(child.matrix)
        probe.set(0f, 0f, child.width.toFloat(), child.height.toFloat())
        m.mapRect(probe)
        return !RectF.intersects(probe, bounds)
    }
    private val tmp = Matrix()

    /** Draws ancestor `path[i]`'s own painting and its children painted before `path[i - 1]`, then descends into it.
     *  The canvas is in `path[i]`'s coordinates, level `d`. */
    private fun walk(c: Canvas?, i: Int, d: Int) {
        val a = path[i] as? ViewGroup ?: return
        val target = path[i - 1]
        val own = a as? NNBoxView
        val above = i > top // above the Backdrop Root: placed, not painted
        var late = !above && own != null && own.paintsOverNegativeChildren() // negative z-index children paint below it
        if (!late && !above) paintOwn(c, a, d)
        c?.save()
        if (a.clipChildren || a is NNClipView) clip(c, a, d)
        scroll(c, a, d)
        val time = a.drawingTime
        for (k in order(a)) {
            val child = a.getChildAt(k) ?: continue
            if (late && ((child as? NNBoxView)?.zOrder ?: 0f) >= 0f) { paintOwn(c, a, d); late = false }
            if (child === target) {
                if (i > 1) {
                    c?.save()
                    place(c, child, d)
                    walk(c, i - 1, d + 1)
                    c?.restore()
                }
                break // what follows paints above the box
            }
            if (!above) drawBefore(c, a, child, time, d)
        }
        c?.restore()
    }

    /** `v`'s own painting (a box's paintSelf, another view's background) at level `d`; the key notes it (a plain color
     *  background that covers the box looks the same wherever it is). */
    private fun paintOwn(c: Canvas?, v: View, d: Int) {
        if (c != null) {
            recorded[v] = false
            if (v is NNBoxView) v.paintOwn(c) else v.background?.draw(c)
        }
        if (v !is NNBoxView) {
            val bg = v.background ?: return
            if (bg is ColorDrawable) {
                probe.set(0f, 0f, v.width.toFloat(), v.height.toFloat())
                matrix(d).mapRect(probe)
                if (probe.contains(bounds)) { k = mix(k, bg.color.toLong()); return }
            }
        }
        note(v, matrix(d))
    }

    /** Clips to `v`'s box (level `d`); the key notes what of the box the clip leaves (it changes as a box crosses the
     *  window's edge). */
    private fun clip(c: Canvas?, v: View, d: Int) {
        c?.clipRect(0, 0, v.width, v.height)
        probe.set(0f, 0f, v.width.toFloat(), v.height.toFloat())
        matrix(d).mapRect(probe)
        if (!probe.intersect(bounds)) probe.setEmpty()
        k = mix(mix(mix(mix(k, q(probe.left - bounds.left)), q(probe.top - bounds.top)), q(probe.right - bounds.left)), q(probe.bottom - bounds.top))
    }

    /** The key: `v` drawn with `m` (its coordinates → the window's), relative to the box. */
    private fun note(v: View, m: Matrix) {
        rel.set(m)
        rel.postConcat(inverse)
        rel.getValues(values)
        var x = mix(k, System.identityHashCode(v).toLong())
        for (j in 0 until 9) x = mix(x, if (j == 2 || j == 5) q(values[j]) else Math.round(values[j] * 4096.0))
        k = x
    }
    private val rel = Matrix()
    private val values = FloatArray(9)
    private fun q(v: Float): Long = Math.round(v * 16.0) // 1/16 px
    private fun mix(h: Long, x: Long): Long = (h xor x) * -0x61c8864680b583ebL + 0x632be59bd9b4e019L

    /** Draws `child`, painted before the box, if it reaches the box: as its RenderNode; one that misses the box is left
     *  out, or, when it does not clip its children (CSS overflow: visible), they are looked at instead. A reference to
     *  everything before would nest: each earlier backdrop holds what was before it in turn. */
    private fun drawBefore(c: Canvas?, a: ViewGroup, child: View, time: Long, d: Int) {
        if (child.visibility != View.VISIBLE) return
        if (child === box.heldBy) return // the slide that draws the box (a reference to it would hold this backdrop)
        if (misses(child, d)) {
            val g = child as? ViewGroup ?: return
            if (g.childCount == 0 || clips(g)) return
            probe.set(extent(g)) // all of its descendants miss the box too (misses() left its matrix in tmp)
            probe.offset(-g.scrollX.toFloat(), -g.scrollY.toFloat())
            tmp.mapRect(probe)
            if (!RectF.intersects(probe, bounds)) return
            c?.save()
            place(c, g, d)
            scroll(c, g, d + 1)
            val t = g.drawingTime
            for (k in order(g)) g.getChildAt(k)?.let { drawBefore(c, g, it, t, d + 1) }
            c?.restore()
            return
        }
        // a plain group much larger than the box (a page's content under a sticky bar) is drawn as its own painting and
        // its children that reach the box: a reference to it makes HWUI walk and draw all of its nodes for the backdrop,
        // every frame (the Shop's category list on the Redmi: the RenderThread 7× busier, frames p50 5 → 13 ms, perf-drift §4)
        val g = child as? ViewGroup
        if (g != null && g.childCount > 0 && plain(g) && probe.width() * probe.height() > 4 * bounds.width() * bounds.height()) {
            c?.save()
            place(c, g, d)
            paintOwn(c, g, d + 1)
            if (g.clipChildren) clip(c, g, d + 1)
            scroll(c, g, d + 1)
            val t = g.drawingTime
            for (k in order(g)) g.getChildAt(k)?.let { drawBefore(c, g, it, t, d + 1) }
            c?.restore()
            return
        }
        note(child, tmp) // misses() left the child's matrix in tmp
        if (c == null) return
        recorded[child] = true
        when (a) {
            is NNGroup -> a.drawChildForBackdrop(c, child, time)
            is NNBackdropParent -> a.drawChildForBackdrop(c, child, time)
            else -> {
                // another parent: the child draws its own painting here (its children as their RenderNodes)
                val saved = c.save()
                c.translate(child.left.toFloat(), child.top.toFloat())
                shown(child)?.let { c.concat(it) }
                if (!child.matrix.isIdentity) c.concat(child.matrix)
                if (child.alpha < 1f && (child !is NNBoxView || !child.drawsOwnAlpha)) c.saveLayerAlpha(null, (child.alpha * 255).toInt())
                c.translate(-child.scrollX.toFloat(), -child.scrollY.toFloat())
                child.draw(c)
                c.restoreToCount(saved)
            }
        }
    }

    private fun clips(g: ViewGroup) = g.clipChildren || g is NNClipView || (g as? NNBoxView)?.clipsContent == true

    /** Where `g`'s descendants are (the union of their boxes, in its unscrolled coordinates; a group that clips its
     *  children holds them in its box): cached by NNGroup until a change inside it, so a walk past a long list's rows
     *  looks at each row once, not at every view in it. */
    private fun extent(g: ViewGroup): RectF {
        (g as? NNGroup)?.extent?.let { return it }
        val r = RectF()
        val one = RectF()
        val m = Matrix()
        for (i in 0 until g.childCount) {
            val ch = g.getChildAt(i)
            if (ch.visibility != View.VISIBLE) continue
            one.set(0f, 0f, ch.width.toFloat(), ch.height.toFloat())
            if (ch is ViewGroup && ch.childCount > 0 && !clips(ch)) {
                val e = extent(ch)
                one.union(e.left - ch.scrollX, e.top - ch.scrollY, e.right - ch.scrollX, e.bottom - ch.scrollY)
            }
            m.setTranslate(ch.left.toFloat(), ch.top.toFloat())
            shown(ch)?.let { m.preConcat(it) }
            if (!ch.matrix.isIdentity) m.preConcat(ch.matrix)
            m.mapRect(one)
            r.union(one)
        }
        (g as? NNGroup)?.extent = r
        return r
    }

    /** A group whose drawing is its own painting then its children's nodes (`probe`: its window rect, from `misses`):
     *  no alpha, Z, outline clip or foreground; a box without its special paths (NNBoxView.drawsPlain), a plain NNGroup, the
     *  screen and its page scroll view (NNBackdropParent: the page scrolls by the group's scroll, `scroll`). */
    private fun plain(g: ViewGroup): Boolean = g.alpha >= 1f && g.z == 0f && !g.clipToOutline && g.foreground == null &&
        ((g as? NNBoxView)?.drawsPlain ?: (g.javaClass == NNGroup::class.java || g is NNBackdropParent)) // not NNClipView (its clip)

    private fun order(a: ViewGroup): IntArray = (a as? NNGroup)?.childOrder() ?: zOrder(a)

    /** Only boxes have an animation matrix (their CSS transforms); View.getAnimationMatrix copies it per call. */
    private fun shown(v: View): Matrix? = (v as? NNBoxView)?.shownMatrix

    /** A framework parent's drawing order: by index, children with a Z (elevation) after the others. */
    private fun zOrder(a: ViewGroup): IntArray {
        val n = a.childCount
        var anyZ = false
        for (k in 0 until n) if (a.getChildAt(k).z != 0f) { anyZ = true; break }
        if (!anyZ) return IntArray(n) { it }
        return (0 until n).sortedBy { a.getChildAt(it).z }.toIntArray()
    }
}

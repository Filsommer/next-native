// Framework Views for layout boxes, the twin of ios/Runtime/DOM/NNBoxView.swift and
// NNBoxView+Effects: one ViewGroup per CSS box, painted from an NNPaint record in CSS painting order: outer box-shadows,
// background, gradient, inset shadows, borders, then its content (text, a vector, an image), its children, and the
// outline on top. Children live in `contentView`: the view itself, or an inner view that clips (overflow other than
// visible) or scrolls (overflow auto/scroll: the framework's ScrollView / HorizontalScrollView physics), so that the
// box's own shadows and outline are never clipped with them.
//
// As in React Native, `requestLayout()` does nothing: frames come from mount transactions (`setFrame` → `layout()`), and
// every view keeps `clipChildren = false` so shadows and overflowing content draw outside their parent's bounds as in
// CSS. Siblings draw in CSS painting order (positioned boxes, then z-index) through getChildDrawingOrder, never
// translationZ (which casts elevation shadows). Main thread only.

package dev.nextnative.render

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BlurMaskFilter
import android.graphics.Canvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.DashPathEffect
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RadialGradient
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.RenderEffect
import android.graphics.Shader
import android.graphics.SweepGradient
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.ViewTreeObserver
import android.widget.HorizontalScrollView
import android.widget.ScrollView
import dev.nextnative.dom.NNAnimations.backgroundOffset
import dev.nextnative.style.NNEnvLength
import dev.nextnative.text.NNTextLayout
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/** A ViewGroup laid out by mount transactions: no measure/layout passes of its own, children in CSS painting order. */
/** A detach clears View.isLaidOut, and the attach does not give it back: a framework parent's next layout pass would, but
 *  where the parent is an NNGroup there is none (its requestLayout is a no-op: frames come from mount transactions). So
 *  every placed view class (NNGroup: the boxes, NNClipView; NNControlView; NNEditText) lays itself out again at its
 *  frame on attach. Code that reads isLaidOut sees a placed view as placed: posthog-android's session replay discards
 *  every frame while a view it masks is "not laid out" (instrumentation-browser-globals-fix). (In the view's own
 *  onAttachedToWindow: laid out by its parent before its attach, it lost the flag again.) */
internal fun View.relayoutOnAttach() {
    if (!isLaidOut && (width > 0 || height > 0)) layout(left, top, right, bottom)
}

open class NNGroup(context: Context) : ViewGroup(context) {
    /** Measured size when a framework parent measures it (the page's ScrollView, an overflow box's scroll view). */
    @JvmField var extentW = 0
    @JvmField var extentH = 0
    private var order: IntArray? = null
    /** A child has a negative z-order (NNBoxView paints its own painting above it unless it is a stacking context). */
    protected var negativeChildren = false
        private set

    init {
        clipChildren = false
        clipToPadding = false
    }

    @SuppressLint("MissingSuperCall")
    override fun requestLayout() {} // frames come from mount transactions

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {}

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        relayoutOnAttach()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) = setMeasuredDimension(extentW, extentH)

    /** Children changed, or a child's z-order: recompute the drawing order on the next draw. */
    fun orderChanged() {
        order = null
        isChildrenDrawingOrderEnabled = (0 until childCount).any { customOrder(getChildAt(it)) }
        invalidate()
    }

    private fun customOrder(child: View?) = child is dev.nextnative.web.NNWebOverlayHost ||
        child is NNBoxView && child.zOrder != 0f

    override fun onViewAdded(child: View?) {
        super.onViewAdded(child)
        order = null
        extent = null
        if (customOrder(child)) isChildrenDrawingOrderEnabled = true
    }

    override fun onViewRemoved(child: View?) {
        super.onViewRemoved(child)
        order = null
        extent = null
        if (customOrder(child)) orderChanged()
    }

    /** Where its descendants are, in its coordinates (render/NNBackdrop: a group outside a backdrop's box whose
     *  descendants are too is left out at once); null: not known since the last change inside it. */
    @JvmField internal var extent: android.graphics.RectF? = null
    override fun onDescendantInvalidated(child: View, target: View) {
        extent = null
        super.onDescendantInvalidated(child, target)
    }

    /** The children's drawing order (indexes, bottom first), recomputed after a change. */
    protected fun drawingOrder(): IntArray {
        var o = order
        if (o == null || o.size != childCount) {
            val n = childCount
            var positions: Map<dev.nextnative.dom.NNBox, Int>? = null
            var depths: IntArray? = null
            val z = FloatArray(n) {
                when (val child = getChildAt(it)) {
                    is NNBoxView -> {
                        if (child.paint.modalDepth > 0) {
                            if (depths == null) depths = IntArray(n)
                            depths[it] = child.paint.modalDepth
                        }
                        child.zOrder
                    }
                    is dev.nextnative.web.NNWebOverlayHost -> {
                        positions = child.screen.fixedSourceOrder
                        child.fixedZ?.let { z -> z.toFloat() + if (z < 0) 0f else 0.5f } ?: 0f
                    }
                    else -> 0f
                }
            }
            // Only a group containing promoted controls needs a tiebreaker
            // other than native child order. Use the mounted tree's snapshot.
            val source = positions?.let { ranks -> IntArray(n) { i ->
                val v = getChildAt(i)
                val box = if (v is dev.nextnative.web.NNWebOverlayHost) v.sourceBox else v.tag as? dev.nextnative.dom.NNBox
                ranks[box] ?: Int.MAX_VALUE
            } }
            val depth = depths
            o = if (depth == null && z.all { it == 0f }) IntArray(n) { it }
                else (0 until n).sortedWith { a, b ->
                    if (depth != null && depth[a] != depth[b]) depth[a].compareTo(depth[b])
                    else if (z[a] != z[b]) z[a].compareTo(z[b])
                    else if (source != null) source[a].compareTo(source[b]) else a.compareTo(b)
                }.toIntArray()
            negativeChildren = z.any { it < 0f }
            order = o
        }
        return o
    }

    /** The drawing order for a backdrop's recording (render/NNBackdrop). */
    internal fun childOrder(): IntArray = drawingOrder()

    /** Draws `child` as its RenderNode into a backdrop's recording (ViewGroup's own drawChild: a box's override skips
     *  negative z-index children outside its dispatchDraw). */
    internal fun drawChildForBackdrop(canvas: Canvas, child: View, drawingTime: Long) { super.drawChild(canvas, child, drawingTime) }

    override fun getChildDrawingOrder(childCount: Int, drawingPosition: Int): Int {
        val o = drawingOrder()
        return if (drawingPosition < o.size) o[drawingPosition] else drawingPosition
    }
}

/** The view whose window position is the viewport's origin (app/NNScreenView: its fixed layer): fixed background
 *  layers are laid against it (NNBoxView.drawFixedLayer). */
interface NNViewportParent {
    val viewport: View
}

/** Boxes that drew a `background-attachment: fixed` layer (weak; dropped when they have none any more). */
object NNFixedBackgrounds {
    internal val boxes: MutableSet<NNBoxView> = java.util.Collections.newSetFromMap(java.util.WeakHashMap<NNBoxView, Boolean>())

    /** The page or a box scrolled (app/NNScreenView.updateSticky): the fixed background layers follow (CSS Backgrounds
     *  3 §3.5) by their recordings' translations, in this frame. */
    @JvmStatic fun shift() {
        if (boxes.isEmpty()) return
        val it = boxes.iterator()
        while (it.hasNext()) if (!it.next().shiftFixedBackground()) it.remove()
    }
}

class NNBoxView(context: Context, private val isText: Boolean, density: Float) : NNGroup(context), dev.nextnative.dom.NNDragView {
    /** Device pixels per CSS px: the display's, changed with the transaction that lays the page out for a new one
     *  ([densityChanged]). */
    internal var density: Float = density
        private set

    /** The display's density changed while the app runs (NNMounter.apply, before this view's ops at the new density, which
     *  every box gets: NNDocument.densityChanged): what holds the old one follows. */
    internal fun densityChanged(d: Float) {
        density = d
        controlView?.density = d
        carousel?.densityChanged(d)
        if (p.blur > 0) updateBlur()
        decodedFor = 0 // the picture again for its new size in px (it kept the old decode, smaller or scaled down)
    }

    companion object {
        /** A view holding the focus is being moved to another parent (setBoxChildren): its focus loss is no blur. */
        @JvmStatic internal var movingFocus = false
        /** A segment slide draws the boxes it holds (`heldBy`) now. */
        @JvmStatic internal var drawingHeld = false

        // Main thread. At most 64 layers of 192 × 128 px (6 MiB of RGBA pixels before driver overhead).
        private var isolatedLayers = 0
    }

    /** The segment slide that draws this box (a fixed box of the content it moves: app/NNSegmentSlide) while it runs;
     *  its own place in the fixed layer draws nothing meanwhile. */
    internal var heldBy: View? = null
        set(value) { if (field !== value) { field = value; invalidate() } }

    private var p: NNPaint = NNPaint.NONE
    /** The paint last applied (NNClipView reads its borders and clip axes). */
    internal val paint: NNPaint get() = p
    val zOrder: Float get() = if ((stickyLift || dragLifted) && p.zOrder == 0f) 0.5f else p.zOrder
    /** Dragged (dom/NNDrag): a drag is a transform, so the box draws as a stacking context, with the positioned boxes
     *  (z-order 0.5 where its style gives 0), over later in-flow siblings, until its release settles (ios dragLift). */
    var dragLifted = false
        private set(v) { if (field != v) { field = v; (parent as? NNGroup)?.orderChanged(); invalidate() } }
    override fun setDragLift(on: Boolean) { dragLifted = on }
    /** A row or row group holding a sticky table part that the sticky pass shifted (app/NNScreen.updateSticky): it draws
     *  as a positioned box (z-order 0.5 where its style gives 0), so later rows stay under the stuck cell, as in CSS. */
    var stickyLift = false
        set(v) { if (field != v) { field = v; (parent as? NNGroup)?.orderChanged() } }
    /** The background-image and mask-image layers at the box's size (ImageLayers). */
    private var backgrounds: ImageLayers? = null
    private var masks: ImageLayers? = null
    private var hasMatrix = false
    private var laid: NNTextLayout.Laid? = null
    private var textLeft = 0f
    private var textTop = 0f
    private var vector: NNVector? = null
    private var vectorBitmap: Bitmap? = null
    private var imageSource: String? = null
    private var bitmap: Bitmap? = null
    private var decodedFor = 0
    private var contentInsets: FloatArray? = null
    /** Form controls: the widget filling the box (NNControlView). */
    private var controlView: NNControlView? = null
    /** `--native-look: platform`'s framework widget over the box (render/NNPlatformLook; its paint record's `look`). */
    internal var platformView: View? = null
    /** Web islands: the page filling the box (web/NNWebIslandView; it belongs to the island and moves with it). */
    private var webIsland: dev.nextnative.web.NNWebIslandView? = null
    /** Overrides: the app's view filling the box (render/NNOverride; it belongs to the element and moves with it). */
    private var overrideHost: NNOverrideHost? = null
    /** The real view assistive technologies read inside the box: a text field, a web island's page (the rest of the
     *  page is virtual nodes, app/NNAccessibilityProvider). */
    internal val accessibilityView: View? get() = controlView?.editText ?: webIsland ?: overrideHost?.override?.view
    /** CSS keyframe animations and transitions of this view (NNAnimator plays them). */
    internal var animations: dev.nextnative.dom.NNAnimationSet? = null
        private set
    internal val transitions = arrayOfNulls<dev.nextnative.dom.NNTrack>(dev.nextnative.dom.NNTrack.KINDS)
    private val animating: Boolean get() = animations != null || transitions.any { it != null } || layoutTrack != null || dragDrawn != null || scrollDrawn != null
    // A scroll timeline can change alpha during drawing, after the backdrop's pre-draw.
    internal val transparentForBackdrop: Boolean
        get() = alpha == 0f && baseOpacity == 0f && !animating && heldBy == null && animation == null
    /** Motion's layout animation (dom/NNLayoutProjection): NNAnimator plays it over the box's matrix and alpha. */
    internal var layoutTrack: dev.nextnative.dom.NNLayoutTrack? = null
    /** A follower of a settled layoutId lead: hidden (alpha 0). */
    internal var layoutHidden = false
    /** The corner radii (rx, ry px) a layout animation draws the box with (Motion's corrected borderRadius); null: its own. */
    internal var layoutRadii: FloatArray? = null

    /** Motion's drag of its element (dom/NNDrag): its spec, and what the drag draws over its matrix and alpha now. */
    override var dragSpec: dev.nextnative.dom.NNDragSpec? = null
        private set
    override var dragDrawn: dev.nextnative.dom.NNDragDrawn? = null
        private set
    fun setDragSpec(spec: dev.nextnative.dom.NNDragSpec?) {
        dragSpec = spec
        dev.nextnative.dom.NNMotionScroll.mounted(this, spec)
        dev.nextnative.dom.NNDragTouches.mounted(this, spec)
    }
    override fun setDragDrawn(d: dev.nextnative.dom.NNDragDrawn?) {
        dragDrawn = d
        (tag as? dev.nextnative.dom.NNBox)?.dragDrawn = d
        animationsChanged()
    }
    /** What Motion's useScroll values draw over its matrix and alpha now (dom/NNMotionScroll; as a drag's). */
    internal var scrollDrawn: dev.nextnative.dom.NNDragDrawn? = null
        private set
    fun setScrollDrawn(d: dev.nextnative.dom.NNDragDrawn?) {
        if (d == null && scrollDrawn == null) return
        scrollDrawn = d
        animationsChanged()
    }

    /** A transaction's layout animation track (null: none; no samples: it only hides or shows the box). */
    fun setLayoutTrack(t: dev.nextnative.dom.NNLayoutTrack?) {
        layoutTrack = t?.takeIf { it.count > 0 }
        val wasHidden = layoutHidden
        layoutHidden = t != null && t.count == 0 && t.hideAfter
        if (wasHidden != layoutHidden) alpha = baseOpacity // a follower that leads again shows (NNAnimator steps no alpha it does not fade)
        if (layoutTrack == null) drawLayoutRadii(null)
        animationsChanged()
    }

    internal fun drawLayoutRadii(r: FloatArray?) {
        if (r == null && layoutRadii == null || r != null && layoutRadii?.contentEquals(r) == true) return
        layoutRadii = r
        invalidate()
        invalidateOutline()
        (parent as? View)?.invalidateOutline()
    }
    /** The kinds (bits of NNTrack kinds) the last animation frame set: a kind that stops shows the view's own value. */
    internal var steppedKinds = 0
    /** The background and border colors a transition or animation shows instead of the paint's (null: the paint's). */
    private var animatedBackground: Int? = null
    internal val animatedBackgroundColor: Int? get() = animatedBackground
    private var animatedBorders: IntArray? = null
    /** An inner view holding the children when they are clipped or scrolled. */
    internal var contentHost: ViewGroup? = null
    internal var scrollContent: NNGroup? = null
        private set
    /** Its scroll view (overflow auto/scroll), if any. */
    internal val scrollHost: View? get() = contentHost.takeIf { it is HorizontalScrollView || it is ScrollView }
    /** The element is a carousel's viewport (`$nnCarousel`, NNCarousel): its scroll view's snaps, loop and drift. */
    var carousel: NNCarousel? = null
        private set
    /** A carousel scrollTo that came before the carousel (nn-core's transaction behind it): applied when it attaches. */
    private var pendingCarouselScroll: Float? = null
    private var carouselHost: View? = null
    /** The content extent of the last mount (px). */
    private var lastExtent: IntArray? = null
    private var hostKind = 0 // 0 none, 1 clip, 2 horizontal scroll, 3 vertical scroll, 4 both (3 holding a 2: scrollRow)
    /** A box that scrolls both axes: the horizontal scroll view inside its vertical one (one axis per framework scroll
     *  view; a drag scrolls the axis it moves along first, as iOS's directional lock). */
    internal var scrollRow: NNHScroll? = null
    /** A right-to-left horizontal scroll container: where CSS scrollLeft 0 is in its scroll view (px; the overflow left of
     *  the box, nn-core's NNBox.contentLeft): the scroll view's scrollX = scrollLeft + this. */
    private var scrollOrigin = 0

    // made on first use (nullable fields, not `by lazy`: a delegate is an object per view too, ios-heap-per-box): most
    // boxes (a table's cells, a list's rows, a box that paints nothing) never draw a fill, a stroke, a shadow, an image
    // or a raster, and a Paint, Path or Matrix is costly to make (a native object and its Cleaner each): views are made
    // by the hundred when a long table opens, by the ten thousand on a page that is not a list
    private var fill0: Paint? = null
    private val fill: Paint get() = fill0 ?: Paint(Paint.ANTI_ALIAS_FLAG).also { fill0 = it }
    private var stroke0: Paint? = null
    private val stroke: Paint get() = stroke0 ?: Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }.also { stroke0 = it }
    private var shadowPaint0: Paint? = null
    private val shadowPaint: Paint get() = shadowPaint0 ?: Paint(Paint.ANTI_ALIAS_FLAG).also { shadowPaint0 = it }
    private var imagePaint0: Paint? = null
    private val imagePaint: Paint get() = imagePaint0 ?: Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).also { imagePaint0 = it }
    private var rasterPaint0: Paint? = null
    private val rasterPaint: Paint get() = rasterPaint0 ?: Paint(Paint.FILTER_BITMAP_FLAG).also { rasterPaint0 = it }
    private var path0: Path? = null
    private val path: Path get() = path0 ?: Path().also { path0 = it }
    private var path20: Path? = null
    private val path2: Path get() = path20 ?: Path().also { path20 = it }
    private var rect0: RectF? = null
    private val rect: RectF get() = rect0 ?: RectF().also { rect0 = it }
    private val radii = FloatArray(8)
    private var blurs0: HashMap<Int, BlurMaskFilter>? = null
    private val blurs: HashMap<Int, BlurMaskFilter> get() = blurs0 ?: HashMap<Int, BlurMaskFilter>().also { blurs0 = it }

    init {
        setWillNotDraw(false)
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    /** Its vertical scroll view (overflow-y auto) scrolled to `y` px (NNMounter: virtual lists inside it). */
    /** An overflow box's scroll view scrolled to `y` px; `flingTo`: a fling started that comes to rest there (else null). */
    var onInnerScroll: ((y: Int, flingTo: Int?) -> Unit)? = null
    /** Its horizontal scroll view (overflow-x auto) scrolled to `x` px (NNMounter: the screen's links in view, NNScreen). */
    var onHorizontalScroll: ((Int) -> Unit)? = null

    /** px of background drawn above the box (a sticky `top: 0` bar stuck under the translucent status bar extends its
     *  background into it, as a navigation bar does: iOS's stickyBleed). */
    /** A fieldset's rendered legend (NNBox.legendCut, CSS px): the background and border start `[0]` below the border
     *  box's top, and the block-start border is not drawn from `[1]` to `[2]` (the legend's border box), as Blink paints
     *  it (HTML §15.3.13). iOS: NNBoxView.legendCut. */
    var legendCut: FloatArray? = null
        set(v) { if (!(field contentEquals v)) { field = v; invalidate() } }
    var bleedTop = 0f
        set(v) { if (field != v) { field = v; invalidate() } }

    /** Its children are clipped or scrolled in a content host (they never paint outside the box). */
    internal val clipsContent: Boolean get() = contentHost != null

    /** Scrolls its overflow scroll view to (x, y) px (null: that axis stays), as islands ask (NNScreen.scroll);
     *  `smooth`: animated (scroll-behavior: smooth, behavior: "smooth"); `by`: a scrollBy (NNSnapScroller.snapped). */
    fun scrollContentTo(x: Int?, y: Int?, smooth: Boolean = false, by: Boolean = false) {
        when (val h = contentHost) {
            // a snap container comes to rest on the snap position nearest (CSS Scroll Snap 1, as Chrome)
            is NNHScroll -> if (x != null) { val to = h.snap.snapped(x + scrollOrigin, by); if (smooth) h.smoothScrollTo(to, 0) else h.scrollTo(to, 0) }
            is NNVScroll -> {
                if (y != null) { val to = h.snap.snapped(y, by); if (smooth) h.smoothScrollTo(0, to) else h.scrollTo(0, to) }
                val row = scrollRow
                if (x != null && row != null) { val to = row.snap.snapped(x + scrollOrigin, by); if (smooth) row.smoothScrollTo(to, 0) else row.scrollTo(to, 0) }
            }
            is NNClipView -> { // overflow: hidden, scrolled by a script (nn-core clamped the offsets)
                val tx = x ?: h.scrollX; val ty = y ?: h.scrollY
                if (smooth) android.animation.ObjectAnimator.ofPropertyValuesHolder(h, android.animation.PropertyValuesHolder.ofInt("scrollX", tx),
                    android.animation.PropertyValuesHolder.ofInt("scrollY", ty)).setDuration(300).start()
                else h.scrollTo(tx, ty)
            }
        }
    }

    /** How far its vertical scroll view scrolls (px; 0 without one). */
    val contentScrollRange: Int get() = (contentHost as? NNVScroll)?.let { h ->
        maxOf(0, (h.getChildAt(0)?.height ?: 0) - (h.height - h.paddingTop - h.paddingBottom))
    } ?: 0

    /** The content host's vertical offset (px; 0 without a vertical host). */
    val contentScrollY: Int get() = (contentHost as? NNVScroll ?: contentHost as? NNClipView)?.scrollY ?: 0

    /** Scroll anchoring (nn-core's anchor moved in this overflow box, NNDocument.anchorAfterLayout): its content moves by
     *  `dy` px; a running fling continues from there. iOS: NNDocument.setScrollTop. */
    fun shiftContentBy(dy: Int) {
        when (val h = contentHost) {
            is NNVScroll -> h.shiftBy(dy)
            is NNClipView -> h.scrollTo(h.scrollX, h.scrollY + dy)
            else -> {}
        }
    }

    /** Where child box views go. */
    val contentView: ViewGroup get() = scrollContent ?: contentHost ?: this

    override fun onViewAdded(child: View?) { super.onViewAdded(child); if (p.blur > 0) updateBlur() }
    override fun onViewRemoved(child: View?) { super.onViewRemoved(child); if (p.blur > 0) updateBlur() }

    /** `filter: blur()`: drawFiltered blurs the box's painting in a node padded by 3σ (the ink overflows the box, Filter
     *  Effects 1 §5); a box that paints only itself (no children, text or picture: a glow's empty `::after`) blurs its
     *  own painting instead (`selfBlur`, a mask filter on the background), no node needed. */
    private fun updateBlur() {
        selfBlur = if (blursSelf) blurFilter(p.blur * 2 * density) else null
        invalidate()
    }
    private val blursSelf: Boolean get() = p.blur > 0 && childCount == 0 && laid == null && bitmap == null && vector == null && imageSource == null
    private var selfBlur: BlurMaskFilter? = null

    fun applyPaint(paint: NNPaint) {
        val old = p
        p = paint
        updateIsolation()
        (if (layoutHidden) 0f else paint.opacity).let { if (alpha != it) alpha = it } // (setAlpha makes a TransformationInfo and its native Matrix even for 1)
        if (animating) NNAnimator.watch(this) // what it animates shows the animation's value
        visibility = if (paint.ownHidden || paint.visible && (tag as? dev.nextnative.dom.NNBox)?.let { it.clampDiscarded || it.anchorHidden } != true) VISIBLE else INVISIBLE // (after a line-clamp: NNDocument.resolveLineClamps; position-visibility: dom/NNAnchors)
        if (old.ownHidden != paint.ownHidden || old.showsRuns != paint.showsRuns) invalidate()
        if (old.zOrder != paint.zOrder || old.modalDepth != paint.modalDepth) (parent as? NNGroup)?.orderChanged()
        if (old.blur != paint.blur) updateBlur()
        if (imagePaint0 != null || paint.imageColorMatrix != null || paint.pixelated) { // (else the new Paint's defaults)
            imagePaint.colorFilter = paint.imageColorMatrix?.let { ColorMatrixColorFilter(ColorMatrix(it)) }
            imagePaint.isFilterBitmap = !paint.pixelated // image-rendering: <img> and border images
        }
        if (Build.VERSION.SDK_INT >= 31 && paint.hasBackdrop) {
            val b = backdrop ?: NNBackdrop(this).also { backdrop = it; if (isAttachedToWindow) it.attach() }
            b.configure(paint.backdropBlur * density, paint.backdropMatrix)
        } else backdrop?.let { it.detach(); backdrop = null }
        updateContentHost()
        carouselChanged(paint.carousel)
        if (paint.look != null || platformView != null) NNPlatformLook.apply(this, paint.look)
        invalidate()
    }

    /** `$nnCarousel` came, changed or went (its paint record; the content host changed). */
    private fun carouselChanged(spec: NNCarouselSpec?) {
        val host = scrollHost
        if (spec == null || host == null) { carousel?.detach(); carousel = null; carouselHost = null; return }
        val c = carousel ?: NNCarousel(this, density).also { carousel = it }
        if (c.spec != spec || carouselHost !== host) { val fresh = carouselHost !== host; carouselHost = host; c.configure(spec, fresh) }
        pendingCarouselScroll?.let { pendingCarouselScroll = null; c.scrollTo(it, 0f) }
    }

    /** JS's scrollTo on a carousel (NNScreen.scrollCarousel; CSS px, logical). */
    fun scrollCarousel(to: Float, duration: Float) {
        val c = carousel
        if (c == null) pendingCarouselScroll = to else c.scrollTo(to, duration)
    }

    /** The scroll content laid out again at the last mount's extent (a carousel's loop changed its length). */
    internal fun refreshExtent() { if (width > 0) lastExtent?.let { setFrame(left, top, right, bottom, it) } }
    /** The scroll content's length along the axis now (px). */
    internal fun scrollLength(vertical: Boolean): Int = scrollContent?.let { if (vertical) it.extentH else it.extentW } ?: 0
    /** The last mount's extent along the axis, at least the box (px). */
    internal fun layoutLength(vertical: Boolean): Int = lastExtent?.let { if (vertical) max(it[1], height) else max(it[0], width) } ?: 0

    fun applyGeometry(matrix: FloatArray?, gradient: NNBackgroundDraw?, mask: NNBackgroundDraw? = null, hidesOwn: Boolean = false) {
        backHidden = hidesOwn
        baseMatrix = matrix?.let { Matrix().apply { setValues(it) } }
        if (matrix != null || hasMatrix) animationMatrix = baseMatrix
        hasMatrix = matrix != null
        if (gradient !== backgrounds?.draw) backgrounds = gradient?.let { ImageLayers(it) }
        if (animating) NNAnimator.watch(this)
        if (mask !== masks?.draw) masks = mask?.let { ImageLayers(it) }
        invalidate()
    }

    /** One set of image layers (NNBackgroundDraw: the background's or the mask's, bottom first): a shader per layer,
     *  drawn tile by tile; an image layer's (`url()`) once its picture is decoded, null until then. */
    /** A gradient's shader (linear, radial, conic). */
    private fun gradientShader(it: NNGradientDraw): Shader = it.shader()

    private var borderImageShader: Pair<NNGradientDraw, Shader>? = null

    /** `border-image` (NNBorderImage): each piece's tiles, the image's region `source` scaled onto each tile, clipped
     *  to the piece's region; a raster picture once decoded (the view draws again when it arrives). */
    private var borderImageSubs: Triple<Bitmap, NNBorderImageDraw, List<Bitmap>>? = null
    private fun drawBorderImage(canvas: Canvas, bi: NNBorderImageDraw) {
        if (bi.pieces.isEmpty()) return
        var bitmap = bi.bitmap
        val g = bi.gradient
        if (bitmap == null && g == null) {
            val src = bi.source ?: return
            val iw = Math.round(bi.naturalW).coerceAtLeast(1)
            val ih = Math.round(bi.naturalH).coerceAtLeast(1)
            bitmap = NNImages.cached(src.source, iw, ih)
            if (bitmap == null) {
                NNImages.decode(src.source, iw, ih) { if (backgrounds?.draw?.borderImage === bi) invalidate() }
                return
            }
        }
        val shader = g?.let { d -> borderImageShader?.takeIf { it.first === d }?.second ?: gradientShader(d).also { borderImageShader = Pair(d, it) } }
        // each piece's region as a bitmap of its own (once per picture): scaled with filtering, a region of the whole
        // picture samples its neighbours' pixels at its edges (a seam at every tile, the corner's colour along an edge)
        val subs = if (bitmap == null) null else borderImageSubs?.takeIf { it.first === bitmap && it.second === bi }?.third ?: run {
            val kx = bitmap.width / bi.naturalW
            val ky = bitmap.height / bi.naturalH
            val list = bi.pieces.map { p ->
                val l = Math.round(p.source[0] * kx).coerceIn(0, bitmap.width - 1); val t = Math.round(p.source[1] * ky).coerceIn(0, bitmap.height - 1)
                val r = Math.round(p.source[2] * kx).coerceIn(l + 1, bitmap.width); val b = Math.round(p.source[3] * ky).coerceIn(t + 1, bitmap.height)
                Bitmap.createBitmap(bitmap, l, t, r - l, b - t)
            }
            borderImageSubs = Triple(bitmap, bi, list)
            list
        }
        for ((index, piece) in bi.pieces.withIndex()) {
            val s = piece.source
            canvas.save()
            // tiles and the region's clip on whole pixels: adjacent tiles and pieces meet without a seam (NNBorderImage.swift)
            canvas.clipRect(Math.round(piece.clip[0]).toFloat(), Math.round(piece.clip[1]).toFloat(), Math.round(piece.clip[2]).toFloat(), Math.round(piece.clip[3]).toFloat())
            var k = 0
            while (k < piece.tiles.size) {
                tileRect.set(Math.round(piece.tiles[k]).toFloat(), Math.round(piece.tiles[k + 1]).toFloat(),
                    Math.round(piece.tiles[k + 2]).toFloat(), Math.round(piece.tiles[k + 3]).toFloat())
                k += 4
                if (subs != null) {
                    canvas.drawBitmap(subs[index], null, tileRect, imagePaint)
                } else if (shader != null) { // the gradient over the natural size, its region mapped onto the tile
                    val sx = tileRect.width() / (s[2] - s[0])
                    val sy = tileRect.height() / (s[3] - s[1])
                    canvas.save()
                    canvas.clipRect(tileRect)
                    canvas.translate(tileRect.left - s[0] * sx, tileRect.top - s[1] * sy)
                    canvas.scale(sx, sy)
                    fill.color = -0x1000000 // opaque: the shader's colors alone
                    fill.shader = shader
                    canvas.drawRect(0f, 0f, bi.naturalW, bi.naturalH, fill)
                    fill.shader = null
                    canvas.restore()
                }
            }
            canvas.restore()
        }
    }

    private inner class ImageLayers(val draw: NNBackgroundDraw) {
        /** Image layers: the picture's scale to the tile (x, y per layer). */
        val scales = FloatArray(draw.layers.size * 2)
        val shaders: Array<Shader?> = arrayOfNulls(draw.layers.size)

        init {
            for ((i, l) in draw.layers.withIndex()) {
                val it = l.gradient
                shaders[i] = if (it == null) imageShader(i, l) else gradientShader(it)
            }
        }

        /** A `url()` layer's shader: its picture (a raster decoded at the tile's size, an SVG rasterized at it) scaled to
         *  the tile; null while the picture is decoded (the view draws again when it arrives). */
        private fun imageShader(i: Int, l: NNBackgroundDraw.Layer): Shader? {
            val img = l.image ?: return null
            // image-rendering: pixelated: decoded whole, the shader samples it without smoothing (requestDecode)
            val tw = if (p.pixelated) 0 else Math.round(l.w).coerceAtLeast(1)
            val th = if (p.pixelated) 0 else Math.round(l.h).coerceAtLeast(1)
            fun shader(b: Bitmap): Shader {
                scales[i * 2] = l.w / b.width; scales[i * 2 + 1] = l.h / b.height
                return android.graphics.BitmapShader(b, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
            }
            l.bitmap?.let { return shader(it) } // an SVG, rasterized on nn-core
            if (img.svg != null) return null
            NNImages.cached(img.source, tw, th)?.let { return shader(it) }
            NNImages.decode(img.source, tw, th) { b ->
                if (backgrounds === this || masks === this || markerLayers === this) { shaders[i] = shader(b); invalidate() }
            }
            return null
        }

        /** The layers, bottom first: each tile of a layer drawn with its shader, clipped to the layer's painting area and
         *  to the shape `shape` draws (the box's rounded shape; a mask's: everything). */
        fun draw(canvas: Canvas, modes: Array<android.graphics.BlendMode?>? = null, borderArea: () -> Path? = { null }, box: RectF? = null, shape: () -> Unit) {
            for ((i, l) in draw.layers.withIndex()) {
                val layerShader = shaders[i] ?: continue
                fill.blendMode = modes?.getOrNull(l.index) // background-blend-mode, with the layers and the color below
                val ring = if (l.borderArea) borderArea() else null
                if (ring != null) { canvas.save(); canvas.clipPath(ring) }
                drawLayer(canvas, i, l, layerShader, shape, if (ring != null) null else box)
                if (ring != null) canvas.restore()
                fill.blendMode = null
            }
        }

        /** The mask's layers (`mask-mode` and `mask-composite`, CSS Masking 1 §6.2, §6.7; the twin of iOS's
         *  NNMaskComposite): each layer drawn apart and composited with the layers below it (add: source-over, subtract:
         *  source-out, intersect: source-in, exclude: xor); a luminance layer over black, its luminance made its alpha
         *  (premultiplied: luminance × alpha). Alpha layers composited with `add` draw as `draw` does. */
        fun drawMask(canvas: Canvas, modes: List<String?>, composites: List<String?>, shape: () -> Unit) {
            if (modes.none { it == "luminance" } && composites.all { it == null || it == "add" }) return draw(canvas, null, shape = shape)
            fun item(l: List<String?>, i: Int) = if (l.isEmpty()) null else l[i % l.size]
            var first = true
            for ((i, l) in draw.layers.withIndex()) {
                val layerShader = shaders[i] ?: continue
                val composite = if (first) "add" else item(composites, l.index) ?: "add"
                first = false
                val save = canvas.saveLayer(null, compositePaints[composite] ?: compositePaints.getValue("add"))
                if (item(modes, l.index) == "luminance") {
                    canvas.saveLayer(null, luminancePaint)
                    canvas.drawColor(android.graphics.Color.BLACK)
                }
                drawLayer(canvas, i, l, layerShader, shape)
                canvas.restoreToCount(save)
            }
        }

        private val curvePath = Path()

        /** The painting area's curve (Backgrounds 3 §5.3): a padding- or content-box layer of a rounded box is clipped
         *  to that edge's radii (per axis; corner-shape contours too), not a square (the twin of iOS's tile loop). */
        private fun curve(l: NNBackgroundDraw.Layer): Path? {
            val w = width.toFloat(); val h = height.toFloat()
            if (!p.hasRadii || l.borderArea || l.clip[2] - l.clip[0] > 1e5f) return null
            val inset = floatArrayOf(l.clip[1], w - l.clip[2], h - l.clip[3], l.clip[0])
            if (inset.all { abs(it) < 0.01f }) return null
            if (!contour(curvePath, w, h, inset)) roundRect(curvePath, l.clip[0], l.clip[1], l.clip[2], l.clip[3], NNRadii.inner(fittedRadii(w, h), inset))
            return curvePath
        }

        /** `box`: the shape is this plain rect (no radii): each tile is drawn as its own rect in its own coordinates, so a
         *  large box under a perspective matrix keeps its shader exact (full-calendar G11's 600vw grid: drawn as the box,
         *  its 1 px lines came out as bands as wide as the precision lost). */
        private fun drawLayer(canvas: Canvas, i: Int, l: NNBackgroundDraw.Layer, layerShader: Shader, shape: () -> Unit, box: RectF? = null) {
            if (l.fixed || (this === backgrounds && backgroundShift != null)) return drawMovingLayer(canvas, i, l, layerShader)
            run {
                canvas.save()
                canvas.clipRect(l.clip[0], l.clip[1], l.clip[2], l.clip[3])
                curve(l)?.let { canvas.clipPath(it) }
                fill.color = -0x1000000
                fill.shader = layerShader
                fill.isFilterBitmap = !p.pixelated // image-rendering: a picture's shader samples without smoothing
                for (j in 0 until l.countY) for (k in 0 until l.countX) {
                    val x = l.x + k * l.stepX
                    val y = l.y + j * l.stepY
                    if (x + l.w < l.clip[0] || x > l.clip[2] || y + l.h < l.clip[1] || y > l.clip[3]) continue
                    if (box != null) {
                        canvas.save()
                        canvas.translate(x, y)
                        layerShader.setLocalMatrix(baseLocal(i, l))
                        canvas.drawRect(maxOf(box.left, l.clip[0], x) - x, maxOf(box.top, l.clip[1], y) - y, minOf(box.right, l.clip[2], x + l.w) - x,
                            minOf(box.bottom, l.clip[3], y + l.h) - y, fill)
                        canvas.restore()
                        continue
                    }
                    canvas.save()
                    canvas.clipRect(x, y, x + l.w, y + l.h)
                    // the shape in box coordinates, the shader (laid out for the tile) moved to it
                    tileMatrix.setTranslate(x, y)
                    tileMatrix.preConcat(baseLocal(i, l))
                    layerShader.setLocalMatrix(tileMatrix)
                    shape()
                    canvas.restore()
                }
                fill.shader = null
                fill.isFilterBitmap = true
                canvas.restore()
            }
        }

        /** Fixed and animated backgrounds move the recorded tiles under the stationary clips and glyph mask. */
        private val nodes = arrayOfNulls<android.graphics.RenderNode>(draw.layers.size)

        private fun dx(l: NNBackgroundDraw.Layer, offset: FloatArray?) =
            backgroundOffset(backgroundShift, 0, l.slackX, l.periodX) - (offset?.get(0) ?: 0f)

        private fun dy(l: NNBackgroundDraw.Layer, offset: FloatArray?) =
            backgroundOffset(backgroundShift, 2, l.slackY, l.periodY) - (offset?.get(1) ?: 0f)

        private fun drawMovingLayer(canvas: Canvas, i: Int, l: NNBackgroundDraw.Layer, layerShader: Shader) {
            val offset = if (l.fixed) viewportOffset() else null
            if (l.fixed) NNFixedBackgrounds.boxes.add(this@NNBoxView)
            val nx = l.countX + if (backgroundShift != null && l.periodX > 0) 1 else 0
            val ny = l.countY + if (backgroundShift != null && l.periodY > 0) 1 else 0
            val dx = dx(l, offset)
            val dy = dy(l, offset)
            canvas.save()
            canvas.clipRect(l.clip[0], l.clip[1], l.clip[2], l.clip[3])
            if (!draw.canvas) { // (the canvas's layers: over the canvas, not clipped to the root's box)
                curve(l)?.let { canvas.clipPath(it) }
                boxShape()?.let { canvas.clipPath(it) }
            }
            fill.color = -0x1000000
            fill.shader = layerShader
            fill.isFilterBitmap = !p.pixelated
            fun tiles(c: Canvas) {
                for (j in 0 until ny) for (k in 0 until nx) {
                    c.save()
                    c.translate(l.x + k * l.stepX, l.y + j * l.stepY)
                    layerShader.setLocalMatrix(baseLocal(i, l))
                    c.drawRect(0f, 0f, l.w, l.h, fill)
                    c.restore()
                }
            }
            if (canvas.isHardwareAccelerated && Build.VERSION.SDK_INT >= 29) {
                val node = nodes[i] ?: android.graphics.RenderNode("nn-moving-background").also { nodes[i] = it }
                val left = floor(l.x).toInt(); val top = floor(l.y).toInt()
                node.setPosition(left, top, ceil(l.x + nx * l.stepX).toInt().coerceAtLeast(left + 1), ceil(l.y + ny * l.stepY).toInt().coerceAtLeast(top + 1))
                val rc = node.beginRecording()
                rc.translate(-left.toFloat(), -top.toFloat())
                tiles(rc)
                node.endRecording()
                node.translationX = dx
                node.translationY = dy
                canvas.drawRenderNode(node)
            } else {
                canvas.translate(dx, dy)
                tiles(canvas)
            }
            fill.shader = null
            fill.isFilterBitmap = true
            canvas.restore()
        }

        /** A scroll supplies the viewport offset. A position animation moves every layer by its own slack. */
        fun translate(offset: FloatArray?) {
            for (i in nodes.indices) {
                val node = nodes[i] ?: continue
                val l = draw.layers[i]
                val v = if (l.fixed) offset else null
                node.translationX = dx(l, v)
                node.translationY = dy(l, v)
            }
        }
        val hasFixed: Boolean get() = draw.layers.any { it.fixed }

        /** A layer shader's own local matrix (the radial gradient's y scale, the conic gradient's start angle). */
        private fun baseLocal(i: Int, l: NNBackgroundDraw.Layer): Matrix {
            localMatrix.reset()
            val it = l.gradient ?: return localMatrix.apply { setScale(scales[i * 2], scales[i * 2 + 1]) }
            if (it.conic) localMatrix.setRotate(it.x1, it.x0, it.y0)
            else if (it.radial && it.y1 != 1f) localMatrix.setScale(1f, it.y1, it.x0, it.y0)
            return localMatrix
        }
    }

    /** The box's border-box shape as a clip (rounded or shaped corners), null for a plain rect (a fixed layer's clip). */
    private fun boxShape(): Path? {
        val w = width.toFloat(); val h = height.toFloat()
        val shapePath = fixedShape0 ?: Path().also { fixedShape0 = it }
        if (contour(shapePath, w, h)) return shapePath
        val r = fittedRadii(w, h)
        if (r.none { it > 0 }) return null
        roundRect(shapePath, 0f, 0f, w, h, r)
        return shapePath
    }
    private var fixedShape0: Path? = null

    /** The box's place in the viewport (px): its window position less the viewport's (NNViewportParent's view). */
    private fun viewportOffset(): FloatArray {
        val out = fixedOffset0 ?: FloatArray(2).also { fixedOffset0 = it }
        var v = parent
        while (v != null && v !is NNViewportParent) v = v.parent
        val viewport = (v as? NNViewportParent)?.viewport
        if (viewport == null) { out[0] = 0f; out[1] = 0f; return out }
        val a = IntArray(2); val b = IntArray(2)
        getLocationInWindow(a); viewport.getLocationInWindow(b)
        out[0] = (a[0] - b[0]).toFloat(); out[1] = (a[1] - b[1]).toFloat()
        return out
    }
    private var fixedOffset0: FloatArray? = null

    /** A scroll moved the page or a box: the fixed background layers on screen are moved to their boxes' new places. */
    fun shiftFixedBackground(): Boolean {
        val l = backgrounds?.takeIf { it.hasFixed } ?: return false
        if (!isAttachedToWindow) return true
        l.translate(viewportOffset())
        return true
    }

    private var tileMatrix0: Matrix? = null
    private val tileMatrix: Matrix get() = tileMatrix0 ?: Matrix().also { tileMatrix0 = it }
    private var boxRect0: RectF? = null
    private val boxRect: RectF get() = boxRect0 ?: RectF().also { boxRect0 = it }
    private var localMatrix0: Matrix? = null
    private val localMatrix: Matrix get() = localMatrix0 ?: Matrix().also { localMatrix0 = it }

    /** A list item's outside marker (dom/NNListMarker), drawn left of the border box with the item's inline content
     *  (CSS 2.1 Appendix E, as Chrome): before the item's own text (paintSelf), else after its block-level children and
     *  before its inline-level and stacked ones and its content host (drawChild; the twin of iOS's NNBox.stackMarker). */
    private var marker: dev.nextnative.dom.NNMarkerDraw? = null
    /** A `list-style-image` marker's image, drawn like a background layer at the marker's place. */
    private var markerLayers: ImageLayers? = null
    internal fun setMarker(m: dev.nextnative.dom.NNMarkerDraw?) {
        marker = m
        val img = m?.image
        if (img !== markerLayers?.draw) markerLayers = img?.let { ImageLayers(it) }
        invalidate()
    }

    private fun drawMarker(canvas: Canvas) {
        val m = marker ?: return
        val layers = markerLayers
        if (layers == null || m.baseline.isNaN()) { m.draw(canvas); return }
        canvas.save()
        canvas.translate(m.inlineStart, m.baseline - m.side)
        layers.draw(canvas) { canvas.drawRect(0f, 0f, m.width, m.side, fill) }
        canvas.restore()
    }

    fun setText(laid: NNTextLayout.Laid?, left: Float, top: Float) {
        val had = this.laid != null
        this.laid = laid
        if (p.blur > 0 && had != (laid != null)) updateBlur()
        textLeft = left
        textTop = top
        invalidate()
        // a box above whose background is clipped to its descendants' text draws their glyphs: it repaints too
        var v = parent
        while (v is View) { if (v is NNBoxView && v.p.clipText) { v.invalidate(); break }; v = v.parent }
    }

    /** `background-clip: text` (Backgrounds 4 §2.1): the glyphs of the box's own text and of its in-flow and floated
     *  descendants' (a block child's line, a transformed, floated, table or stacking child's: Chrome's; not an absolutely
     *  or fixed positioned one's), in this box's coordinates; the twin of iOS's NNTextMaskLayer. */
    private fun drawTextMask(canvas: Canvas, owner: NNBoxView = this) {
        laid?.drawGlyphMask(canvas, textLeft, textTop)
        drawDescendantsTextMask(canvas, this, owner)
        // children re-hosted into a stacking context outside the owner (a z-index flex item, a mix-blend-mode box:
        // dom/NNStacking) are its descendants still: their text is in the mask too (WPT clip-text-stacking-context-child-002)
        for (item in (tag as? dev.nextnative.dom.NNBox)?.items ?: emptyList()) {
            val v = item.view ?: continue
            if (item.paintHost == null || v.visibility != View.VISIBLE || v.isInside(owner) || v.positionedOut) continue
            canvas.save()
            canvas.concat(Matrix().also { owner.toWindow().invert(it); it.preConcat(v.toWindow()) })
            v.drawTextMask(canvas, owner)
            canvas.restore()
        }
    }

    private fun drawDescendantsTextMask(canvas: Canvas, g: android.view.ViewGroup, owner: NNBoxView) {
        for (i in 0 until g.childCount) {
            val c = g.getChildAt(i)
            if (c.visibility != View.VISIBLE || c.positionedOut) continue
            canvas.save()
            canvas.translate(c.left.toFloat() - g.scrollX, c.top.toFloat() - g.scrollY)
            if (!c.matrix.isIdentity) canvas.concat(c.matrix)
            if (c is NNBoxView) c.drawTextMask(canvas, owner) else if (c is android.view.ViewGroup) drawDescendantsTextMask(canvas, c, owner)
            canvas.restore()
        }
    }

    /** An absolutely or fixed positioned box: it and its subtree are not in a text mask (in-flow and floated only). */
    private val View.positionedOut: Boolean
        get() = (tag as? dev.nextnative.dom.NNBox)?.let { it.isOutOfFlow && it.floatSide == null } == true

    private fun View.isInside(g: View): Boolean {
        var p: Any? = this
        while (p is View) { if (p === g) return true; p = p.parent }
        return false
    }

    /** This view's coordinates to the window's (offsets, scrolls and transforms of it and its ancestors). */
    private fun View.toWindow(): Matrix {
        val m = Matrix()
        var v: View = this
        while (true) {
            if (!v.matrix.isIdentity) m.postConcat(v.matrix)
            val parent = v.parent as? View ?: break
            m.postTranslate(v.left.toFloat() - parent.scrollX, v.top.toFloat() - parent.scrollY)
            v = parent
        }
        return m
    }

    fun setReplaced(vector: NNVector?, raster: Bitmap?, image: String?, insets: FloatArray?) {
        this.vector = vector
        vectorBitmap = raster
        contentInsets = insets
        if (image != imageSource) {
            imageSource = image
            bitmap = null
            decodedFor = 0
            requestDecode()
        }
        invalidate()
    }

    /** A `<video>`/`<audio>`'s frames and controls (render/NNMedia), over the poster in the content box. */
    private var mediaView: NNMediaView? = null
    private var posterHidden = false

    fun setMedia(media: NNMedia?) {
        if (media == null) { mediaView?.let { removeView(it); mediaView = null }; return }
        val v = mediaView?.takeIf { it.media === media } ?: NNMediaView(context, media).also {
            mediaView?.let { old -> removeView(old) }
            mediaView = it
            addView(it)
            if (width > 0) layoutMedia(width, height)
        }
        v.bind()
    }

    internal fun setPosterHidden(hidden: Boolean) { if (hidden != posterHidden) { posterHidden = hidden; invalidate() } }

    private fun layoutMedia(w: Int, h: Int) {
        val v = mediaView ?: return
        val ins = contentInsets
        val l = (ins?.get(0) ?: 0f).toInt(); val t = (ins?.get(1) ?: 0f).toInt()
        v.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
        v.layout(l, t, w - (ins?.get(2) ?: 0f).toInt(), h - (ins?.get(3) ?: 0f).toInt())
    }

    /** A form control's widget: created on its first spec, then updated. */
    fun setControl(spec: dev.nextnative.forms.NNControlSpec) {
        val v = controlView ?: NNControlView(context, density).also {
            controlView = it
            addView(it)
            if (width > 0) it.layoutTo(width, height)
        }
        v.apply(spec)
    }

    fun setWeb(spec: dev.nextnative.web.NNWebSpec) {
        val island = spec.island
        if (island.isReleased) return // the element left the document after this transaction was made
        val v = island.view ?: dev.nextnative.web.NNWebIslandView(context, island).also { island.view = it }
        if (v.parent !== this) {
            webIsland?.let { if (it !== v) removeView(it) } // a reused box showed another island
            (v.parent as? ViewGroup)?.removeView(v)
            addView(v)
            if (width > 0) v.layoutTo(width, height)
        }
        webIsland = v
        v.apply(spec)
    }

    fun setOverride(spec: NNOverrideSpec) {
        val o = spec.override
        if (o.isReleased) return
        val v = o.host ?: NNOverrideHost(context, o).also { o.host = it }
        // A Lottie load can arrive after this box was framed. Lay out the host with its child attached.
        v.apply(spec)
        if (v.parent !== this) {
            overrideHost?.let { if (it !== v) removeView(it) } // a reused box showed another override
            (v.parent as? NNBoxView)?.let { if (it.overrideHost === v) it.overrideHost = null } // a re-render's new box (NNOverride.reuse)
            (v.parent as? ViewGroup)?.removeView(v)
            addView(v)
            if (width > 0) v.layoutTo(width, height)
        }
        overrideHost = v
    }

    /** The box's keyframe animations (null: none): a set with the same animation names keeps their clocks, other ones
     *  start with the next frame (NNAnimator). */
    fun setAnimations(set: dev.nextnative.dom.NNAnimationSet?) {
        if (set === animations || (set != null && set.sameAs(animations))) return
        if (set != null) NNAnimator.carryClocks(animations, set)
        animations = set
        animationsChanged()
    }

    /** A transaction's transitions, per kind: a new track (replacing the running one), CANCEL (the new value shows at
     *  once) or null (unchanged). */
    fun setTransitions(t: Array<dev.nextnative.dom.NNTrack?>?) {
        if (t == null) return
        for (kind in t.indices) {
            val track = t[kind] ?: continue
            transitions[kind] = if (track === dev.nextnative.dom.NNTrack.CANCEL) null else track
        }
        animationsChanged()
    }

    private fun animationsChanged() {
        isolation?.release() // NNAnimator owns the layer while fading.
        if (animating) { NNAnimator.watch(this); return }
        NNAnimator.unwatch(this)
        steppedKinds = 0
        alpha = baseOpacity
        animationMatrix = if (hasMatrix) baseMatrix else null
        setAnimatedBackground(null)
        setAnimatedBorders(null)
        setBackgroundShift(null)
        if (layerType != LAYER_TYPE_NONE) setLayerType(LAYER_TYPE_NONE, null)
    }

    private var backgroundWake: ViewTreeObserver.OnPreDrawListener? = null

    internal fun wakeBackgroundWhenVisible() {
        backgroundWake = ViewTreeObserver.OnPreDrawListener {
            if (backgroundWake != null && NNAnimator.inSight(this) && NNAnimator.backgroundVisible(this)) NNAnimator.watch(this)
            true
        }.also { viewTreeObserver.addOnPreDrawListener(it) }
    }

    internal fun cancelBackgroundWake() {
        val listener = backgroundWake ?: return
        viewTreeObserver.removeOnPreDrawListener(listener)
        backgroundWake = null
    }

    /** Test every sample before wrapping repeats: a whole-period translation still moves between samples.
     *  A zero period means space ignores position. A full-size tile can still move by a length. */
    internal fun backgroundMoves(samples: FloatArray): Boolean {
        if (hidesOwnPainting) return false
        val layers = backgrounds?.draw?.layers ?: return false
        for (index in layers.indices) {
            val layer = layers[index]
            for (i in samples.indices step 4) {
                if (layer.periodX != 0f && layer.slackX * samples[i] / 100 + samples[i + 1] != 0f ||
                    layer.periodY != 0f && layer.slackY * samples[i + 2] / 100 + samples[i + 3] != 0f) return true
            }
        }
        return false
    }

    private var backgroundShift: FloatArray? = null

    internal fun setBackgroundShift(p: FloatArray?) {
        val old = backgroundShift
        if (p == null && old == null) return
        if (p == null || old == null) {
            backgroundShift = p?.copyOf(4)
            invalidate() // enter or leave the moving layer path
            return
        }
        if ((0..3).all { p[it] == old[it] }) return
        p.copyInto(old, endIndex = 4)
        val layers = backgrounds ?: return
        if (isHardwareAccelerated && Build.VERSION.SDK_INT >= 29) {
            layers.translate(if (layers.hasFixed) viewportOffset() else null)
            parent?.onDescendantInvalidated(this, this)
        } else invalidate()
    }

    internal fun setAnimatedBackground(c: Int?) {
        if (c == animatedBackground) return
        animatedBackground = c
        invalidate()
    }

    internal fun setAnimatedBorders(c: IntArray?) {
        if (c == null && animatedBorders == null || c != null && animatedBorders?.contentEquals(c) == true) return
        animatedBorders = c
        invalidate()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow() // (NNGroup: laid out again at its frame)
        if (framed && !isLaidOut) layout(left, top, right, bottom) // (a placed box of no size too)
        if (animating) NNAnimator.watch(this) // clocks ran on while it was off the window
        updateIsolation()
        backdrop?.attach()
        carousel?.updateTicking() // a parked page back: its drift goes on (frames stop off the window)
    }

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        if (isVisible && animating) NNAnimator.watch(this) // its page shows again (NNAnimator dropped it meanwhile)
    }

    override fun onDetachedFromWindow() {
        cancelBackgroundWake()
        isolation?.detach()
        backdrop?.detach()
        super.onDetachedFromWindow()
    }

    /** The animation matrix last set (its CSS transform; View.getAnimationMatrix allocates a copy per call). */
    internal var shownMatrix: Matrix? = null
        private set

    override fun setAnimationMatrix(matrix: Matrix?) {
        super.setAnimationMatrix(matrix)
        // View snapshots the matrix. Match it for backdrop recording even when NNAnimator
        // reuses its scratch matrix for the next view before pre-draw.
        shownMatrix = matrix?.let { (shownMatrix ?: Matrix()).apply { set(it) } }
    }


    /** CSS `backdrop-filter` drawn below the background (API 31+, render/NNBackdrop); null without one. */
    private var backdrop: NNBackdrop? = null

    /** Draws more than one background: its opacity needs a group (an offscreen layer, which HWUI bounds to the view). */
    internal val overlapping: Boolean get() = childCount > 0 || laid != null || vector != null || vectorBitmap != null ||
        bitmap != null || backgrounds != null || p.hasBorder || p.shadows.isNotEmpty() || p.insetShadows.isNotEmpty() || p.outlineWidth > 0

    /** Paints outside its bounds (outer shadows, rings, an outline), which a layer of the view's size would cut off. */
    internal val paintsOutside: Boolean get() = p.shadows.isNotEmpty() || otherOutsets
    private val otherOutsets: Boolean get() = p.outlineWidth > 0 || backgrounds?.draw?.borderImage != null || marker != null
        || backgrounds?.draw?.canvas == true

    /** HWUI's implicit opacity layer and an animator's hardware layer are both view-sized.
     *  Use the CSS group's overflow bounds if a child can escape or our own decoration extends past the box. */
    internal val needsOverflowLayer: Boolean get() = paintsOutside || childCount > 0 &&
        (!clipsContent || p.clipAxes != 3 || p.overflowClipInsets?.any { it < 0 } == true)

    override fun hasOverlappingRendering(): Boolean = overlapping

    /** CSS `pointer-events: none`: touches go to what is under the box (NNInput). */
    val pointerEventsNone: Boolean get() = p.pointerEventsNone
    val touchPans: Int get() = p.touchPans

    /** The box's own opacity (animations return to it). */
    val baseOpacity: Float get() = if (layoutHidden) 0f else p.opacity

    /** The static transform the animations start from and return to (the box's own matrix). */
    internal var baseMatrix: android.graphics.Matrix? = null
        private set

    /** Sets the children (in document order), moving existing views rather than re-adding them. */
    fun setBoxChildren(all: Array<View>, transaction: NNMountTransaction? = null) {
        // a Splash.Root lifted over the first frame (app/NNSplash) stays where it went
        val lifted = dev.nextnative.app.NNSplash.lifted
        val views = if (lifted != null && all.any { it === lifted }) all.filter { it !== lifted }.toTypedArray() else all
        val target = contentView
        for (i in views.indices) {
            val v = views[i]
            if (i < target.childCount && target.getChildAt(i) === v) continue
            // a view that holds the focus (a field whose `:focus` z-index re-hosts it, NNStacking) loses it when removed:
            // that is no blur, and the field takes the focus back once moved (UIKit keeps the first responder)
            val focused = if (v.parent != null) v.findFocus() else null
            if (focused != null) movingFocus = true
            try {
                (v.parent as? ViewGroup)?.removeView(v)
                target.addView(v, i)
            } finally {
                if (focused != null) movingFocus = false
            }
            if (focused != null) generateSequence(focused.parent) { it.parent }.filterIsInstance<NNControlView>().firstOrNull()?.refocus() ?: focused.requestFocus()
        }
        // Promoted WebViews are attached separately from the native mount list.
        for (i in target.childCount - 1 downTo views.size) {
            val child = target.getChildAt(i)
            if (child is dev.nextnative.web.NNWebOverlayHost) continue
            // The old parent can be visited before the new stacking host. Leave a
            // focused subtree attached until the move above can preserve focus.
            // A real removal (no new parent in this transaction) still blurs.
            if (child.hasFocus() && transaction?.ops?.any { op -> op.children?.any { it.view === child } == true } == true) continue
            target.removeViewAt(i)
        }
        controlView?.let { if (it.parent == null) addView(it) }
        platformView?.let { if (it.parent == null) addView(it) }
        mediaView?.let { if (it.parent == null) addView(it) }
        webIsland?.let { if (it.parent == null && !it.island.isReleased) addView(it) }
        overrideHost?.let { if (it.parent == null && !it.override.isReleased) addView(it) }
        (target as? NNGroup)?.orderChanged()
    }

    /** A virtual list's rows: views that left go, new ones are appended (rows never overlap, so their order among the
     *  views does not matter, and a scroll step moves no view). */
    fun setRowChildren(views: Array<View>) {
        val target = contentView
        val wanted = java.util.Collections.newSetFromMap(java.util.IdentityHashMap<View, Boolean>(views.size * 2))
        for (v in views) wanted.add(v)
        for (i in target.childCount - 1 downTo 0) {
            val c = target.getChildAt(i)
            if (c is NNBoxView && !wanted.remove(c)) target.removeViewAt(i)
        }
        for (v in views) if (wanted.contains(v)) {
            (v.parent as? ViewGroup)?.removeView(v)
            target.addView(v)
        }
    }

    /** A transaction has placed it (setFrame): kept across a detach, unlike isLaidOut, which a re-attached view (the
     *  first mount re-parents the tree) loses until its frame changes again (NNMounter's keyboard motion). */
    var framed = false
        private set

    /** The paint host's offset in the frame (NNMountOp.hostShift). */
    private var hostShiftX = 0
    private var hostShiftY = 0

    /** `hostShift`: a transaction's (NNMount: [0, 0] when not re-hosted); null: the same host (a refresh). */
    fun setFrame(l: Int, t: Int, r: Int, b: Int, extent: IntArray?, hostShift: IntArray? = null) {
        val sx = hostShift?.get(0) ?: hostShiftX
        val sy = hostShift?.get(1) ?: hostShiftY
        // a held drag stays under the finger when layout moves it (Reorder), not when it is re-hosted (its z-index at the
        // lift paints it in an ancestor's view, at the same place on screen: it drew the list's top above the finger)
        if (framed && dragSpec?.hasDrag == true && (l - sx != left - hostShiftX || t - sy != top - hostShiftY)) {
            val d = resources.displayMetrics.density.toDouble()
            dev.nextnative.dom.NNDragTouches.relaid(this, (l - sx - left + hostShiftX) / d, (t - sy - top + hostShiftY) / d)
        }
        hostShiftX = sx
        hostShiftY = sy
        layout(l, t, r, b)
        framed = true
        val w = r - l
        val h = b - t
        controlView?.let { if (it.width != w || it.height != h) it.layoutTo(w, h) }
        if (platformView != null) NNPlatformLook.layout(this)
        if (mediaView != null) layoutMedia(w, h)
        webIsland?.let { if (it.parent === this && (it.width != w || it.height != h)) it.layoutTo(w, h) }
        overrideHost?.let { if (it.parent === this && (it.width != w || it.height != h)) it.layoutTo(w, h) }
        extentW = w
        extentH = h
        if (extent != null) lastExtent = lastExtent?.takeIf { extent.size < 3 && it.size >= 3 }?.let { intArrayOf(extent[0], extent[1], it[2]) } ?: extent
        val ext = lastExtent // (a re-layout without the right-to-left overflow keeps the last one's)
        val host = contentHost
        var resized = false
        if (host != null) {
            val sc = scrollContent
            if (sc != null && extent != null) {
                val left = if ((hostKind == 2 || hostKind == 4) && carousel == null) ext?.getOrNull(2) ?: 0 else 0
                sc.extentW = if (hostKind == 2) carousel?.extent(max(extent[0], w)) ?: (max(extent[0], w) + left) else if (hostKind == 4) max(extent[0], w) + left else w
                sc.extentH = if (hostKind == 3) carousel?.extent(max(extent[1], h)) ?: max(extent[1], h) else if (hostKind == 4) max(extent[1], h) else h
                // the content's new size: the framework measures and lays it out again only when forced (requestLayout
                // is a no-op on NNGroup)
                resized = sc.width != sc.extentW || sc.height != sc.extentH
                if (resized) { host.forceLayout(); scrollRow?.forceLayout(); sc.forceLayout() }
            }
            host.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
            host.layout(0, 0, w, h)
            // CSSOM View: the scroll position stays within the scrollable overflow; when the content shrinks (rows
            // measured smaller than their estimate) the offset comes back to the new end, as Chrome's. scrollTo with the
            // present values clamps them (ScrollView's own onLayout does so, but layout() skips it when the host's size
            // is unchanged); the scroll listener tells nn-core. iOS: NNBoxView.layoutSubviews.
            // (a right-to-left one keeps its CSS scrollLeft when the overflow left of it changes)
            val origin = if ((hostKind == 2 || hostKind == 4) && carousel == null) ext?.getOrNull(2) ?: 0 else 0
            if (host is HorizontalScrollView) { val x = host.scrollX - scrollOrigin + origin; scrollOrigin = origin; host.scrollTo(x, host.scrollY) }
            else if (host is ScrollView) { host.scrollTo(host.scrollX, host.scrollY); scrollRow?.let { val x = it.scrollX - scrollOrigin + origin; scrollOrigin = origin; it.scrollTo(x, 0) } }
            // a snap container re-snaps after its content changed (CSS Scroll Snap 1; the nearest position)
            if (resized && carousel == null) {
                if (host is NNHScroll && !host.snap.moving) host.snap.snapped(host.scrollX).let { if (it != host.scrollX) host.scrollTo(it, 0) }
                if (host is NNVScroll && !host.snap.moving) host.snap.snapped(host.scrollY).let { if (it != host.scrollY) host.scrollTo(0, it) }
            }
            else if (host is NNClipView && (host.scrollX != 0 || host.scrollY != 0) && ext != null) // overflow: hidden: within its new overflow
                host.scrollTo(host.scrollX.coerceIn(0, max(ext[0] - w, 0)), host.scrollY.coerceIn(0, max(ext[1] - h, 0)))
            host.invalidateOutline()
            carousel?.let { c -> c.tile(); post { c.checkExtent() } } // its slides get their frames after it in this pass
        }
        requestDecode()
    }

    // MARK: content host (overflow)

    private fun updateContentHost() {
        if (isText) return
        val wanted = when {
            p.scroll and 3 == 3 && p.carousel == null -> 4 // (a carousel scrolls its own axis)
            p.scroll and 1 != 0 && p.scroll and 2 == 0 -> 2
            p.scroll and 2 != 0 -> 3
            p.clips -> 1
            else -> 0
        }
        if (wanted == hostKind) { contentHost?.invalidateOutline(); showScrollbars(); return }
        val old = contentView
        val children = (0 until old.childCount).map { old.getChildAt(it) }.filter { it is NNBoxView }
        for (c in children) old.removeView(c)
        contentHost?.let { removeView(it) }
        contentHost = null
        scrollContent = null
        scrollRow = null
        hostKind = wanted
        scrollOrigin = 0 // a new scroll view starts at 0
        when (wanted) {
            1 -> {
                // the clip is the padding box's, in dispatchDraw; not clipChildren, which would also cut each child to its
                // own bounds (launch-ui's glow: an `after:-top-[128px] after:blur-[72px]` box above an overflow-hidden card
                // bleeds into it; children's shadows and blend groups likewise)
                val clip = NNClipView(context, this)
                clip.clipChildren = false
                clip.setOnScrollChangeListener { _, x, y, ox, oy -> // a script scrolled it (overflow: hidden): nn-core's offsets, events
                    if (x != ox) onHorizontalScroll?.invoke(x)
                    if (y != oy) onInnerScroll?.invoke(y, null)
                }
                contentHost = clip
            }
            2, 3, 4 -> {
                val inner = NNGroup(context)
                // a carousel's offsets are logical (a loop's run from `base`: NNCarousel)
                val scroll: ViewGroup = if (wanted == 2) NNHScroll(context, this).apply {
                    isFillViewport = false
                    setOnScrollChangeListener { _, x, _, _, _ -> onHorizontalScroll?.invoke(carousel?.logical(x) ?: (x - scrollOrigin)) }
                } else NNVScroll(context, this).apply {
                    setOnScrollChangeListener { _, _, y, _, _ -> onInnerScroll?.invoke(carousel?.logical(y) ?: y, null) } // virtual lists inside it
                }
                if (wanted == 4) { // both axes: the vertical one holds a horizontal one (its width, the content's height)
                    val row = NNHScroll(context, this).apply {
                        isFillViewport = false
                        setOnScrollChangeListener { _, x, _, _, _ -> onHorizontalScroll?.invoke(x - scrollOrigin) } // rtl: CSS scrollLeft
                    }
                    row.addView(inner, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
                    scroll.addView(row, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
                    scrollRow = row
                } else scroll.addView(inner, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
                scroll.clipToOutline = true
                scroll.outlineProvider = cornersOutline
                contentHost = scroll
                scrollContent = inner
            }
        }
        contentHost?.let { addView(it, 0) }
        showScrollbars()
        val target = contentView
        for (c in children) target.addView(c)
        if (width > 0) setFrame(left, top, right, bottom, intArrayOf(extentW, extentH))
    }

    /** A scroll container's scrollbars fade in while it scrolls, as Chrome's overlay scrollbars on a phone; hidden as
     *  Chrome hides them (NNComputedStyle.hidesScrollbars, NNPaint.scroll bit 4; the twin of iOS's
     *  NNBoxView.showIndicators). */
    private fun showScrollbars() {
        val shown = p.scroll and 4 == 0
        // `overscroll-behavior: none` on an axis: no glow at that edge (NNScrollLatch)
        fun glow(v: View, none: Boolean) { val m = if (none) View.OVER_SCROLL_NEVER else View.OVER_SCROLL_IF_CONTENT_SCROLLS; if (v.overScrollMode != m) v.overScrollMode = m }
        when (val scroll = contentHost) {
            is ScrollView -> {
                scroll.isVerticalScrollBarEnabled = shown; glow(scroll, p.scroll and 64 != 0)
                scrollRow?.let { it.isHorizontalScrollBarEnabled = shown; glow(it, p.scroll and 16 != 0) }
            }
            is HorizontalScrollView -> { scroll.isHorizontalScrollBarEnabled = shown; glow(scroll, p.scroll and 16 != 0) }
        }
    }

    /** NNPaint.scroll (overflow axes, `overscroll-behavior` bits): NNScrollLatch. */
    internal val scrollBits: Int get() = p.scroll

    /** The box's rounded border box as the outline that clips its scroll host (an overflow-hidden box clips in
     *  NNClipView.dispatchDraw): one radius for all four corners as a round rect, else (some corners square, elliptical
     *  or percentage radii, corner shapes) the path, which clips from API 33 (the twin of iOS's NNCorners.round mask).
     *  The outline stays on the view while its content scrolls. */
    private var cornersOutline0: ViewOutlineProvider? = null
    private val cornersOutline: ViewOutlineProvider get() = cornersOutline0 ?: object : ViewOutlineProvider() {
        private val path = Path()
        override fun getOutline(view: View, outline: Outline) {
            val w = view.width.toFloat(); val h = view.height.toFloat()
            val r = fittedRadii(w, h)
            if (r.all { it == 0f }) outline.setRect(0, 0, view.width, view.height)
            else if (p.cornerShapes == null && r.all { it == r[0] }) outline.setRoundRect(0, 0, view.width, view.height, r[0])
            else if (Build.VERSION.SDK_INT >= 33) {
                if (!contour(path, w, h)) roundRect(path, 0f, 0f, w, h, r)
                outline.setPath(path)
            } else outline.setRect(0, 0, view.width, view.height)
        }
    }.also { cornersOutline0 = it }

    /** Each corner's horizontal and vertical radius in px (tl x, y, tr, br, bl) for a border box `w` × `h` (percentages
     *  of its width and height; a corner with a 0 radius is square), scaled down by one factor until adjacent corners
     *  no longer overlap (CSS Backgrounds 3 §5.1, §5.5). */
    internal fun fittedRadii(w: Float, h: Float): FloatArray {
        if (p.radiusValues == null && p.radii.none { it > 0f }) return squareRadii
        layoutRadii?.let { lr -> return FloatArray(8) { i -> minOf(lr[i % 2], (if (i % 2 == 0) w else h) / 2) } }
        val v = p.radiusValues
        val r = FloatArray(8) { i ->
            if (v == null) p.radii[i] * density
            else ((NNEnvLength.resolve(v[i], ((if (i % 2 == 0) w else h) / density).toDouble()) ?: 0.0).toFloat() * density).coerceAtLeast(0f)
        }
        for (i in 0 until 4) if (r[i * 2] <= 0 || r[i * 2 + 1] <= 0) { r[i * 2] = 0f; r[i * 2 + 1] = 0f }
        var f = 1f
        val horizontal = max(r[0] + r[2], r[4] + r[6])
        val vertical = max(r[3] + r[5], r[7] + r[1])
        if (horizontal > 0f) f = min(f, w / horizontal)
        if (vertical > 0f) f = min(f, h / vertical)
        if (f < 1) for (i in 0 until 8) r[i] *= f
        return r
    }

    /** With shaped corners (NNPaint.cornerShapes), the box's edge `inset` px (top, right, bottom, left; negative: outside)
     *  from its border box `w` × `h` into `out`, offset by (`dx`, `dy`) (render/NNCornerShape); false when every corner is
     *  round (the callers' radius paths). `spread`: false for an outline (its curves offset without the spread shadow's
     *  radius growth). */
    internal fun contour(out: Path, w: Float, h: Float, inset: FloatArray = NO_INSET, dx: Float = 0f, dy: Float = 0f, spread: Boolean = true): Boolean {
        val k = p.cornerShapes ?: return false
        NNCornerShape.path(out, w, h, fittedRadii(w, h), k, inset, dx, dy, spread)
        return true
    }

    private var ringPath0: Path? = null
    private val ringPath: Path get() = ringPath0 ?: Path().also { ringPath0 = it }
    private var ringInner0: Path? = null
    private val ringInner: Path get() = ringInner0 ?: Path().also { ringInner0 = it }

    /** The area the borders paint (Backgrounds 4 §2.1, `background-clip: border-area`), px: the border box less the
     *  padding box, with their curves, even-odd. `bw`: the border widths (top, right, bottom, left), px. */
    internal fun borderArea(w: Float, h: Float, r: FloatArray, bw: FloatArray): Path {
        if (!contour(ringPath, w, h)) roundRect(ringPath, 0f, 0f, w, h, r)
        if (!contour(ringInner, w, h, bw)) roundRect(ringInner, bw[3], bw[0], w - bw[1], h - bw[2], NNRadii.inner(r, bw))
        ringPath.addPath(ringInner)
        ringPath.fillType = Path.FillType.EVEN_ODD
        return ringPath
    }

    /** A rounded rectangle with per-corner radii (tl x, y, tr, br, bl). */
    internal fun roundRect(out: Path, l: Float, t: Float, r: Float, b: Float, rr: FloatArray) {
        out.reset()
        for (i in 0 until 8) radii[i] = max(rr[i], 0f)
        if (NNRadii.overflows(radii, r - l, b - t)) { NNRadii.clipped(out, l, t, r, b, radii); return }
        rect.set(l, t, r, b)
        out.addRoundRect(rect, radii, Path.Direction.CW)
    }

    // MARK: drawing

    /** Not a stacking context, with a child of negative z-index (`after:absolute after:-z-10` on a `relative` button): CSS
     *  paints that child in the enclosing stacking context, below this box's background, borders and shadows. The box
     *  then paints itself between those children and the others (dispatchDraw), the twin of iOS's
     *  NNBoxView.decorationsOverNegative (children clipped or scrolled in a content host stay above it). */
    private fun paintsOverNegative(): Boolean {
        if (p.stackingContext || !isChildrenDrawingOrderEnabled) return false
        drawingOrder()
        return negativeChildren
    }
    private var drawingNegative = false
    /** The outside marker is still to draw in this dispatchDraw (drawChild). */
    private var markerPending = false

    /** For a backdrop's recording (render/NNBackdrop): whether its negative z-index children paint below its own
     *  painting, and that painting. */
    internal fun paintsOverNegativeChildren(): Boolean = paintsOverNegative()
    internal fun paintOwn(canvas: Canvas) { paintSelf(canvas); if (laid == null && !hidesOwnPainting) drawMarker(canvas) }

    /** For a backdrop's recording: whether the box draws as its own painting then its children and nothing else (no
     *  blend, clip-path, mask, outline, filter, layer or negative z-index children), so a recording may draw it that way. */
    internal val drawsPlain: Boolean get() = p.blendMode == null && !p.isolatesBlending && p.clipPath == null && p.legacyClip == null && masks == null &&
        p.outlineWidth <= 0 && p.blur <= 0 && layerType == LAYER_TYPE_NONE && contentHost == null && !paintsOverNegative()

    override fun onDraw(canvas: Canvas) {
        if (!paintsOverNegative()) paintSelf(canvas)
    }

    /** `clip-path` with a basic shape or a geometry box (NNClipShape), device px, for the current size and paint; the
     *  legacy `clip` of an absolutely positioned box (CSS Masking 1 §8: a rect(); with a clip-path both apply). */
    private fun clipShape(): Path? {
        val text = p.clipPath
        val legacy = p.legacyClip
        if (text == null && legacy == null) return null
        val key = Triple((text ?: "") + "|" + (legacy ?: ""), width, height)
        if (clipKey == key && clipPaint === p) return clipCache
        val ins = p.clipInsets ?: FloatArray(8)
        val box = NNClipShape.Box(width / density, height / density, p.borderWidths, ins.copyOfRange(0, 4), ins.copyOfRange(4, 8),
            fittedRadii(width.toFloat(), height.toFloat()).let { r -> FloatArray(8) { r[it] / density } })
        val shape = text?.let { NNClipShape.path(it, box) }
        val rect = legacy?.let { NNClipShape.path(it, box) }
        clipCache = (if (shape != null && rect != null) shape.also { it.op(rect, Path.Op.INTERSECT) } else shape ?: rect)
            ?.also { it.transform(android.graphics.Matrix().apply { setScale(density, density) }) }
        clipKey = key
        clipPaint = p
        return clipCache
    }
    private var clipCache: Path? = null
    private var clipKey: Triple<String, Int, Int>? = null
    private var clipPaint: NNPaint? = null

    private var vectorAsync: NNVectorAsync? = null
    /** url() references of SVG resources: filter, clip-path, mask (render/NNSVGBoxEffects); null without. */
    private var svg: NNSVGBoxDrawer? = null
    fun setSVGEffects(e: NNSVGBoxEffects?) {
        if (e == null && svg == null) return
        val d = svg ?: NNSVGBoxDrawer(this).also { svg = it }
        d.effects = e
        if (e == null) { svg = null; invalidate() }
    }
    override fun invalidate() {
        isolation?.release() // Re-establish containment before caching a new drawing.
        svg?.invalidated()
        super.invalidate()
    }
    override fun onDescendantInvalidated(child: View, target: View) {
        super.onDescendantInvalidated(child, target)
        svg?.contentChanged() // a filtered box records its drawing again
        // A RenderNode may replay the parent's saveLayer with the child's *new* drawing or transform.
        // Record its bounds again when they depended on a contained subtree.
        if (boundedGroup || bands?.records(target) == true) invalidate()
    }
    private fun drawReferenced(canvas: Canvas) {
        val s = svg
        if (s == null) drawClipped(canvas) else s.draw(canvas, density) { drawClipped(it) }
    }

    /** Whether a point (device px, the view's coordinates) is inside its clip-path (true without one). */
    internal fun inClipPath(x: Float, y: Float): Boolean {
        if (svg?.contains(x, y, density) == false) return false
        val clip = clipShape() ?: return true
        val region = android.graphics.Region()
        region.setPath(clip, android.graphics.Region(-100000, -100000, 100000, 100000))
        return region.contains(x.toInt(), y.toInt())
    }

    /** Reuse the result of a small, isolated blend during scrolling. The hardware layer is exactly
     *  view-sized, unlike the bounded saveLayer which can include overflow. Keep the inner saveLayer
     *  for the CSS isolation semantics, and require the ink to fit before adding a hardware layer. */
    private var isolation: Isolation? = null

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (p.isolatesBlending) { isolation?.release(); updateIsolation() }
    }

    private val smallIsolation: Boolean
        get() = p.isolatesBlending && p.blendMode == null && width in 1..192 && height in 1..128

    private fun updateIsolation() {
        if (smallIsolation && isAttachedToWindow && isHardwareAccelerated) {
            if (isolation == null) isolation = Isolation().also { viewTreeObserver.addOnPreDrawListener(it) }
        } else isolation?.detach()
    }

    private inner class Isolation : ViewTreeObserver.OnPreDrawListener {
        private var owned = false
        private val visible = Rect()

        fun detach() {
            viewTreeObserver.removeOnPreDrawListener(this)
            isolation = null
            release()
        }

        fun release() {
            if (!owned) return
            owned = false
            isolatedLayers--
            if (layerType == LAYER_TYPE_HARDWARE) setLayerType(LAYER_TYPE_NONE, null)
        }

        override fun onPreDraw(): Boolean {
            // A parent transform can move without invalidating the child's display list. A cached
            // raster resampled at a different scale or a fractional offset can change its colors.
            if (isolation !== this || (!owned && (isolatedLayers >= 64 || layerType != LAYER_TYPE_NONE)) ||
                !getLocalVisibleRect(visible) || !canCacheIsolation()) {
                release()
            } else if (!owned) {
                setLayerType(LAYER_TYPE_HARDWARE, null)
                owned = true
                isolatedLayers++
            }
            return true
        }
    }

    private fun canCacheIsolation(): Boolean {
        if (!smallIsolation) return false
        // Finished CSS animations can retain a fill value. Check the actual ancestor transforms
        // on this frame. The group itself and its drawing children must pass includeGroupInk.
        var v: View? = this
        while (v != null) {
            if (v.visibility != VISIBLE || v.alpha != 1f || !v.matrix.isIdentity || v.animation != null ||
                v.animationMatrix != null) return false
            // computeScroll can activate an ancestor's transform during drawing, after pre-draw
            // saw an identity matrix. Keep the group live across that first transformed frame.
            if (v is NNBoxView && (v.heldBy != null || v.animations?.hasScrollTimeline == true)) return false
            v = v.parent as? View
        }
        return groupInkFits()
    }

    private fun groupInkFits(): Boolean {
        val ink = groupBounds
        ink.setEmpty()
        return includeGroupInk(0f, 0f, ink, 24, resources.displayMetrics.densityDpi) >= 0 && ink.left >= 0 && ink.top >= 0 &&
            ink.right <= width && ink.bottom <= height
    }

    private var boundedGroup = false

    /** Bound simple groups by the union of their mounted boxes (including visible overflow and
     *  re-hosted stacking contexts). Return the remaining visit budget, or -1 for uncertain ink.
     *  Never walk a whole page to bound a large stacking context. */
    private fun includeGroupInk(x: Float, y: Float, bounds: RectF, budget: Int, targetDpi: Int): Int {
        if (budget <= childCount || width <= 0 || height <= 0 ||
            otherOutsets || bleedTop > 0 || bands != null || p.clipText || p.blur > 0 || p.dropShadows != null ||
            p.hasBackdrop || svg != null || masks != null ||
            scrollX != 0 || scrollY != 0 || animating || hasMatrix || heldBy != null || foreground != null ||
            background != null || !matrix.isIdentity || animationMatrix != null || animation != null || z != 0f) return -1
        // A raster takes precedence over the live SVG on its first draw too. drawBitmap uses
        // the content origin and can scale to the canvas density. Only admit a contained 1:1 copy.
        val raster = vectorBitmap
        if (raster != null) {
            val left = contentInsets?.get(0) ?: 0f
            val top = contentInsets?.get(1) ?: 0f
            if (raster.isRecycled || (raster.density != Bitmap.DENSITY_NONE && targetDpi != Bitmap.DENSITY_NONE &&
                    raster.density != targetDpi) ||
                !(left >= 0 && top >= 0 && left + raster.width <= width && top + raster.height <= height)) return -1
        } else if (vector != null) return -1
        bounds.union(x, y, x + width, y + height)
        // A centered, unblurred ring has an exact outer rect (drawOuterShadows). Accept it only
        // when already inside the group. Keep the wide layer for offset, blurred or escaping shadows.
        for (s in p.shadows) {
            val r = s.spread * density
            if (s.blur != 0f || s.x != 0f || s.y != 0f || r < 0 ||
                !bounds.contains(x - r, y - r, x + width + r, y + height + r)) return -1
        }
        if (!p.clips && laid?.plainInkInside(x + textLeft, y + textTop, bounds) == false) return -1
        var left = budget - 1
        for (i in 0 until childCount) {
            val v = getChildAt(i)
            // A two-axis padding-box clip contains even transformed or shadowed descendants.
            if (v is NNClipView && v.owner === this && p.clipAxes == 3 && p.overflowClipInsets?.any { it < 0 } != true &&
                v.left == 0 && v.top == 0 && v.width == width && v.height == height && v.matrix.isIdentity &&
                v.animationMatrix == null && v.animation == null && v.z == 0f) continue
            if (v !is NNBoxView || v.p.isolatesBlending) return -1
            left = v.includeGroupInk(x + v.left, y + v.top, bounds, left, targetDpi)
            if (left < 0) return -1
        }
        return left
    }

    /** Include decorations in local pixels, then apply filters to the whole subtree.
     *  CSS shadow blur is twice sigma. As in drawFiltered, allow three sigma. */
    internal fun includeFadeInk(ink: RectF, dpi: Int) {
        val w = width.toFloat()
        val h = height.toFloat()
        val d = density
        if (bleedTop > 0) ink.union(0f, -bleedTop, w, h)
        if (p.outlineWidth > 0) {
            val r = (p.outlineWidth + max(0f, p.outlineOffset)) * d
            ink.union(-r, -r, w + r, h + r)
        }
        for (s in p.shadows) {
            val r = (s.spread + 1.5f * s.blur) * d
            ink.union(s.x * d - r, s.y * d - r, w + s.x * d + r, h + s.y * d + r)
        }
        backgrounds?.draw?.borderImage?.pieces?.forEach { piece ->
            val c = piece.clip
            ink.union(c[0], c[1], c[2], c[3])
        }
        marker?.let { m ->
            if (!m.baseline.isNaN()) ink.union(m.inlineStart, m.baseline - m.ascent,
                m.inlineStart + m.width, m.baseline + m.descent)
        }
        if (!p.clips) laid?.includeInk(textLeft, textTop, ink)
        if (vectorBitmap != null || vector != null) {
            val ins = contentInsets
            val x = ins?.get(0) ?: 0f
            val y = ins?.get(1) ?: 0f
            val raster = vectorBitmap
            if (raster != null) ink.union(x, y, x + raster.getScaledWidth(dpi), y + raster.getScaledHeight(dpi))
            else if (imageSource == null && (!p.clips || p.clipAxes != 3)) {
                val v = vector!!
                val bounds = RectF()
                val m = v.transform((w - x - (ins?.get(2) ?: 0f)) / d, (h - y - (ins?.get(3) ?: 0f)) / d)
                v.root.includeInk(m, bounds)
                ink.union(x + bounds.left * d, y + bounds.top * d, x + bounds.right * d, y + bounds.bottom * d)
            }
        }
        svg?.effects?.node?.filters?.forEach { it.region.run { ink.union(left * d, top * d, right * d, bottom * d) } }
        p.dropShadows?.forEach {
            val r = 1.5f * it.blur * d
            ink.union(ink.left + it.x * d - r, ink.top + it.y * d - r, ink.right + it.x * d + r, ink.bottom + it.y * d + r)
        }
        if (p.blur > 0) ink.inset(-3 * p.blur * d, -3 * p.blur * d)
    }

    /** Two device pixels of room for antialiasing and fractional glyph origins. Preserve the existing
     *  one-screen overflow limit, including when a descendant lies far outside its group. */
    private fun setGroupBounds(targetDpi: Int): Boolean {
        val m = resources.displayMetrics.let { maxOf(it.widthPixels, it.heightPixels).toFloat() }
        val bounds = groupBounds
        bounds.setEmpty()
        if (p.blendMode == null && includeGroupInk(0f, 0f, bounds, 24, targetDpi) >= 0) {
            bounds.inset(-2f, -2f)
            bounds.intersect(-m, -m, width + m, height + m)
            return true
        }
        bounds.set(-m, -m, width + m, height + m)
        return false
    }

    override fun draw(canvas: Canvas) {
        if (heldBy != null && !drawingHeld) return // (drawn by its segment slide)
        // mix-blend-mode: the box drawn apart, then composited by its blend mode (Compositing 1 §5); an isolated group
        // (§3.2) drawn apart so its blending boxes blend with its content only. A null rect here would
        // cut overflowing children and shadows off at the recording clip (the view's own bounds).
        val blend = p.blendMode
        if (boundedGroup && canvas.isHardwareAccelerated) {
            boundedGroup = false
            if (alpha >= 1f || alpha <= 0f || !animating) groupBounds0?.layer = null
        }
        val fade = alpha < 1f && needsOverflowLayer && !filtersInNode
        if (fade && alpha <= 0f) return
        // Let HWUI composite a contained group. Recheck on descendant invalidation just as for
        // a compact saveLayer: a child's next drawing or transform can escape the box.
        if (fade && canUseViewAlpha) {
            if (canvas.isHardwareAccelerated) boundedGroup = true
            return drawFiltered(canvas)
        }
        if (blend != null || p.isolatesBlending || fade) {
            val compact = if (fade) {
                fadeBounds(groupBounds, canvas.density)
                true
            } else setGroupBounds(canvas.density)
            if (canvas.isHardwareAccelerated) boundedGroup = compact
            // As with NNAnimator's view-sized hardware layer, reuse one surface through
            // the scale/opacity animation. A saveLayer under a changing scale can allocate
            // a new buffer each frame, even when its local bounds never change.
            if (fade && animating && canvas.isHardwareAccelerated && blend == null && !p.isolatesBlending) {
                val b = groupBounds
                val x = floor(b.left).toInt()
                val y = floor(b.top).toInt()
                val right = ceil(b.right).toInt()
                val bottom = ceil(b.bottom).toInt()
                // HWUI can back the entire node, even for a list many screens tall.
                // Budget one display of pixels. For larger groups let saveLayer use
                // the playback clip without cropping overflow in the display list.
                val w = right.toLong() - x
                val h = bottom.toLong() - y
                val screen = resources.displayMetrics
                if (w in 1L..canvas.maximumBitmapWidth.toLong() && h in 1L..canvas.maximumBitmapHeight.toLong() &&
                    w * h <= screen.widthPixels.toLong() * screen.heightPixels) {
                    val node = b.layer ?: android.graphics.RenderNode("nn-fade").also {
                        it.setUseCompositingLayer(true, null)
                        b.layer = it
                    }
                    node.setPosition(x, y, right, bottom)
                    val rc = node.beginRecording()
                    rc.translate(-x.toFloat(), -y.toFloat())
                    drawFiltered(rc)
                    node.endRecording()
                    node.alpha = alpha
                    return canvas.drawRenderNode(node)
                }
                b.layer = null
            }
            val paint = if (blend != null || fade) blendPaint.also {
                it.blendMode = blend
                it.alpha = if (fade) Math.round(alpha * 255) else 255
            } else null
            val save = canvas.saveLayer(groupBounds, paint)
            drawFiltered(canvas)
            canvas.restoreToCount(save)
        } else drawFiltered(canvas)
    }

    /** `filter` (Filter Effects 1): its `drop-shadow()`s (§12.2: per shadow, in list order, what the earlier ones made
     *  over its shadow: that picture's alpha in the shadow's colour, blurred with σ = half the radius as box-shadow's,
     *  offset), then its `blur()` (σ = the radius), over the box's painting recorded once, unclipped; the clip-path and
     *  mask cut the filtered picture (Masking 1 §1: filter, then clipping and masking: no shadow outside the clip, a
     *  sharp clipped edge). The effect's node reaches the effects' extent around the box (HWUI cuts an effect to its
     *  node); children stay live nodes in it. API 31+ (below: unfiltered). */
    private fun drawFiltered(canvas: Canvas) {
        val drops = p.dropShadows
        // its picture or text came since the blur was chosen (a blurred <img>): blurred as a node now
        if (p.blur > 0 && blursSelf != (selfBlur != null)) selfBlur = if (blursSelf) blurFilter(p.blur * 2 * density) else null
        val blur = if (selfBlur == null) p.blur else 0f
        if ((drops == null && blur <= 0f) || Build.VERSION.SDK_INT < 31 || !canvas.isHardwareAccelerated) {
            if (alpha >= 1f || !filtersInNode) return drawReferenced(canvas)
            val save = canvas.saveLayerAlpha(null, (alpha * 255).toInt()) // (a software drawing of it: onSetAlpha took the alpha)
            drawReferenced(canvas)
            return canvas.restoreToCount(save)
        }
        val d = density
        val content = dropContent ?: android.graphics.RenderNode("nn-drop").also { dropContent = it }
        content.setPosition(0, 0, width, height)
        content.clipToBounds = false
        val rc0 = content.beginRecording()
        svg?.draw(rc0, d) { superDraw(it) } ?: superDraw(rc0)
        content.endRecording()
        var effect: RenderEffect? = null // null: the source
        var pad = 0f
        for (sh in drops ?: emptyList()) {
            val source = effect ?: RenderEffect.createOffsetEffect(0f, 0f)
            val tint = android.graphics.PorterDuffColorFilter(sh.color, PorterDuff.Mode.SRC_IN)
            var shadow = if (effect == null) RenderEffect.createColorFilterEffect(tint) else RenderEffect.createColorFilterEffect(tint, effect)
            if (sh.blur > 0) NNColors.skiaRadius(sh.blur * d).let { shadow = RenderEffect.createBlurEffect(it, it, shadow, Shader.TileMode.DECAL) }
            shadow = RenderEffect.createOffsetEffect(sh.x * d, sh.y * d, shadow)
            effect = RenderEffect.createBlendModeEffect(shadow, source, android.graphics.BlendMode.SRC_OVER)
            pad += sh.blur * 1.5f * d + max(abs(sh.x), abs(sh.y)) * d
        }
        if (blur > 0f) {
            val r = NNColors.skiaRadius(blur * 2 * d) // CSS blur(r): σ = r
            effect = effect?.let { RenderEffect.createBlurEffect(r, r, it, Shader.TileMode.DECAL) } ?: RenderEffect.createBlurEffect(r, r, Shader.TileMode.DECAL)
            pad += blur * 3 * d
        }
        // the node reaches the children too (a zero-size wrapper's content; a screen's worth around the box at most)
        var l = 0f; var t = 0f; var r = width.toFloat(); var b = height.toFloat()
        for (i in 0 until childCount) {
            val c = getChildAt(i)
            if (c.visibility != VISIBLE) continue
            l = min(l, c.left + c.translationX); t = min(t, c.top + c.translationY)
            r = max(r, c.right + c.translationX); b = max(b, c.bottom + c.translationY)
        }
        val m = resources.displayMetrics.let { maxOf(it.widthPixels, it.heightPixels).toFloat() }
        val e = ceil(pad).toInt()
        val x0 = floor(max(l, -m)).toInt() - e; val y0 = floor(max(t, -m)).toInt() - e
        val node = dropNode ?: android.graphics.RenderNode("nn-drop-shadow").also { dropNode = it }
        node.setPosition(x0, y0, ceil(min(r, width + m)).toInt() + e, ceil(min(b, height + m)).toInt() + e)
        val rc = node.beginRecording()
        rc.translate(-x0.toFloat(), -y0.toFloat())
        rc.drawRenderNode(content)
        node.endRecording()
        node.setRenderEffect(effect)
        node.setAlpha(alpha) // the view's opacity (onSetAlpha), over the filtered picture, in a layer of the node's size
        drawClipped(canvas) { it.drawRenderNode(node) }
    }
    private fun superDraw(canvas: Canvas) = super.draw(canvas)

    // View.setDisplayListProperties asks again after recording. Only check ink for translucent
    // groups. Filters, blends and isolation still apply opacity in their own layers.
    private val canUseViewAlpha: Boolean get() = p.blendMode == null && !p.isolatesBlending && groupInkFits()
    internal val drawsOwnAlpha: Boolean get() = filtersInNode || needsOverflowLayer && (alpha <= 0f || alpha >= 1f || !canUseViewAlpha)
    override fun onSetAlpha(alpha: Int): Boolean = drawsOwnAlpha
    private val filtersInNode: Boolean get() = Build.VERSION.SDK_INT >= 31 && isHardwareAccelerated && (p.dropShadows != null || p.blur > 0 && !blursSelf)
    private var dropContent: android.graphics.RenderNode? = null

    /** Filter Effects 2 §3 (Backdrop Root, from the computed values: NNPaint.backdropRoot): a backdrop inside it shows
     *  only what it holds (render/NNBackdrop). */
    internal val isBackdropRoot: Boolean get() = p.backdropRoot
    private var dropNode: android.graphics.RenderNode? = null
    private var blendPaint0: Paint? = null
    private val blendPaint: Paint get() = blendPaint0 ?: Paint().also { blendPaint0 = it }
    private class GroupBounds : RectF() { var layer: android.graphics.RenderNode? = null }
    private var groupBounds0: GroupBounds? = null
    private val groupBounds: GroupBounds get() = groupBounds0 ?: GroupBounds().also { groupBounds0 = it }

    /** The clip-path and mask over `paint` (the box's painting, or drawFiltered's filtered picture of it). */
    private fun drawClipped(canvas: Canvas, paint: (Canvas) -> Unit = ::superDraw) {
        val clip = clipShape()
        val m = masks
        if (clip == null && m == null) return paint(canvas)
        val save = canvas.save()
        if (clip != null) canvas.clipPath(clip)
        if (m == null) paint(canvas) else {
            canvas.saveLayer(null, null)
            paint(canvas)
            canvas.saveLayer(null, maskPaint)
            m.drawMask(canvas, p.maskModes, p.maskComposites) { canvas.drawPaint(fill) }
        }
        canvas.restoreToCount(save)
    }
    private var maskPaint0: Paint? = null
    private val maskPaint: Paint get() = maskPaint0 ?: Paint().apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN) }.also { maskPaint0 = it }
    private var compositePaints0: Map<String, Paint>? = null
    private val compositePaints: Map<String, Paint> get() = compositePaints0 ?: mapOf("add" to PorterDuff.Mode.SRC_OVER, "subtract" to PorterDuff.Mode.SRC_OUT,
        "intersect" to PorterDuff.Mode.SRC_IN, "exclude" to PorterDuff.Mode.XOR).mapValues { Paint().apply { xfermode = PorterDuffXfermode(it.value) } }.also { compositePaints0 = it }
    /** A luminance mask layer drawn over black: its luminance as its alpha (sRGB coefficients, CSS Masking 1 §6.2). */
    private var luminancePaint0: Paint? = null
    private val luminancePaint: Paint get() = luminancePaint0 ?: Paint().apply {
        colorFilter = android.graphics.ColorMatrixColorFilter(floatArrayOf(0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f,
            0.2125f, 0.7154f, 0.0721f, 0f, 0f))
    }.also { luminancePaint0 = it }


    override fun drawChild(canvas: Canvas, child: View, drawingTime: Long): Boolean {
        // drawn below this box's painting already (dispatchDraw)
        if (!drawingNegative && ((child as? NNBoxView)?.zOrder ?: 0f) < 0f && paintsOverNegative()) return false
        if (markerPending && !drawingNegative && (child !is NNBoxView || child.zOrder > 0f || child.p.inlineLevel)) {
            markerPending = false
            drawMarker(canvas)
        }
        return super.drawChild(canvas, child, drawingTime)
    }

    /** A preserve-3d box showing its hidden back (NNTransform.hidesOwnPainting): its children draw, its own painting not. */
    private var backHidden = false
    /** Its own painting is not drawn, its children are: a preserve-3d box's hidden back, or a `visibility: hidden`
     *  container whose child boxes hide themselves (NNPaint.ownHidden). */
    private val hidesOwnPainting: Boolean get() = backHidden || p.ownHidden
    /** `visibility: hidden` (NNPaint.ownHidden): its own area takes no touches (NNInput), its children's may. */
    val ownHidden: Boolean get() = p.ownHidden

    /** A text box that clips (overflow other than visible): it has no clip view, its own text and atomics are clipped as
     *  it draws (app/NNAccessibilityProvider: explore by touch skips what it cuts off). */
    val clipsText: Boolean get() = isText && p.clips

    /** A hidden text box's visible runs (NNPaint.showsRuns): its text only, each run with its own visibility. */
    private fun drawRuns(canvas: Canvas) {
        val text = laid ?: return
        if (p.clips) { canvas.save(); canvas.clipRect(0f, 0f, width.toFloat(), height.toFloat()) }
        text.draw(canvas, textLeft, textTop)
        if (p.clips) canvas.restore()
    }

    /** A hidden text box showing its visible runs (NNPaint.showsRuns): whether the innermost inline element under
     *  (`x`, `y`) px is visible and takes touches (NNInput; NNBoxView.swift hitsVisibleRun). */
    fun hitsVisibleRun(x: Float, y: Float): Boolean {
        if (!p.showsRuns) return false
        val box = tag as? dev.nextnative.dom.NNBox ?: return false
        val e = box.documentRef.elementAt(box, x, y)?.takeIf { it !== box.owner } ?: return false
        val s = e.style ?: return false
        return s[dev.nextnative.style.NNProp.visibility].keyword == "visible" && s[dev.nextnative.style.NNProp.pointerEvents].keyword != "none"
    }

    private fun paintSelf(canvas: Canvas) {
        if (hidesOwnPainting) { if (p.showsRuns && !backHidden) drawRuns(canvas); return }
        // the canvas colour under the root's clip-path (NNDocument.rootClipsCanvas): the whole clip (drawClipped)
        backgrounds?.draw?.canvasColor?.let { if (it != 0) canvas.drawColor(it) }
        val w = width.toFloat()
        // a fieldset's background and border from its rendered legend's middle down (legendCut)
        val cut = legendCut
        val shift = if (cut != null) min(cut[0] * density, height.toFloat()) else 0f
        val h = height.toFloat() - shift
        if (w <= 0 || h <= 0) {
            // its outer shadows: the (empty) border box grown by the spread (`h-0 shadow-[0_0_0_2px]`: a bar, as Chrome)
            if (p.shadows.isNotEmpty() && w >= 0 && h >= 0) drawOuterShadows(canvas, w, h, fittedRadii(w, h))
            // the canvas's layers of an empty (0 px) root: tiled from its origin over the whole canvas (Backgrounds 3 §2.11.2)
            backgrounds?.takeIf { it.draw.canvas }?.draw(canvas, p.backgroundBlendModes, box = boxRect.apply { set(-1e7f, -1e7f, 1e7f, 1e7f) }) { }
            if (laid != null) drawMarker(canvas)
            // no background or border area, but its text overflows visibly (a width: 0 list item's word and inside marker,
            // as the Swift twin's ink outsets draw it)
            if (!p.clips) laid?.draw(canvas, textLeft, textTop)
            return
        }
        val r = fittedRadii(w, h)
        val rounded = r.any { it > 0 }
        val bw = if (!p.hasBorder) p.borderWidths else {
            val widths = borderPixels ?: FloatArray(4).also { borderPixels = it }
            for (i in 0..3) widths[i] = p.borderWidths[i] * density
            widths
        }
        val shifted = if (shift > 0f) canvas.save().also { canvas.translate(0f, shift) } else -1
        val background = animatedBackground ?: p.background
        val opaqueBorderBox = (background ushr 24) == 0xff && !p.clipText && !p.colorBorderArea &&
            p.backgroundInset == null && selfBlur == null && cut == null && p.backgroundBlendModes == null && backdrop == null
        if (p.shadows.isNotEmpty()) drawOuterShadows(canvas, w, h, r, opaqueBorderBox)
        backdrop?.draw(canvas, w, h, r) // CSS backdrop-filter: below the background, clipped to the border box
        val shader = backgrounds?.shaders?.lastOrNull { it != null }
        if (bleedTop > 0 && (background != 0 || shader != null)) {
            fill.shader = null
            fill.color = if (background != 0) background else -0x1000000
            if (background == 0) fill.shader = shader
            canvas.drawRect(0f, -bleedTop, w, 0.5f, fill)
            fill.shader = null
        }
        val clipText = p.clipText
        if (background != 0 || shader != null) {
            // background-clip: text: the background composited into the glyphs' alpha (its descendants' too)
            val layer = if (clipText) canvas.saveLayer(null, null) else -1
            if (clipText) { drawTextMask(canvas); canvas.saveLayer(null, srcIn) }
            val shaped = contour(path, w, h)
            // one radius pair at every corner: the round-rect fast path (an ellipse per corner too)
            val uniform = !shaped && rounded && r[0] == r[2] && r[2] == r[4] && r[4] == r[6] && r[1] == r[3] && r[3] == r[5] && r[5] == r[7]
            if (rounded && !uniform && !shaped) roundRect(path, 0f, 0f, w, h, r)
            fun shape() = when {
                shaped -> canvas.drawPath(path, fill)
                !rounded -> canvas.drawRect(0f, 0f, w, h, fill)
                uniform -> canvas.drawRoundRect(0f, 0f, w, h, r[0], r[1], fill) // the round-rect fast path
                else -> canvas.drawPath(path, fill)
            }
            // background-blend-mode (Compositing 1 §9): the color and the layers blend in a group of their own
            val blendGroup = if (p.backgroundBlendModes != null) canvas.saveLayer(null, null) else -1
            if (background != 0) {
                fill.shader = null
                fill.maskFilter = selfBlur
                fill.color = background
                val inset = p.backgroundInset
                if (p.colorBorderArea) canvas.drawPath(borderArea(w, h, r, bw), fill)
                else if (inset == null) shape()
                else if (shaped) { // the shaped edge at the padding (content) edge
                    contour(path2, w, h, FloatArray(4) { inset[it] * density })
                    canvas.drawPath(path2, fill)
                } else if (!rounded) {
                    // background-clip: padding-box / content-box: the color stops at the borders (or the padding)
                    canvas.drawRect(inset[3] * density, inset[0] * density, w - inset[1] * density, h - inset[2] * density, fill)
                } else { // with the inner edge's radii (CSS Backgrounds 3 §5.2)
                    val d = FloatArray(4) { inset[it] * density }
                    val ir = NNRadii.inner(r, d)
                    // one radius pair at every corner (a uniform card under its bleed inset): the round-rect fast path
                    if (ir[0] > 0 && ir[1] > 0 && ir[2] == ir[0] && ir[4] == ir[0] && ir[6] == ir[0] && ir[3] == ir[1] && ir[5] == ir[1] && ir[7] == ir[1]) canvas.drawRoundRect(d[3], d[0], w - d[1], h - d[2], ir[0], ir[1], fill)
                    else { roundRect(path2, d[3], d[0], w - d[1], h - d[2], ir); canvas.drawPath(path2, fill) }
                }
            }
            fill.maskFilter = selfBlur // a self-blurred box's background (updateBlur)
            val onCanvas = backgrounds?.draw?.canvas == true // the canvas's layers: over the canvas, not clipped to the box
            backgrounds?.draw(canvas, p.backgroundBlendModes, { borderArea(w, h, r, bw) },
                if (onCanvas) boxRect.apply { set(-1e7f, -1e7f, 1e7f, 1e7f) }
                else if (!rounded && !shaped && selfBlur == null) boxRect.apply { set(0f, 0f, w, h) } else null) { shape() }
            fill.maskFilter = null
            if (blendGroup >= 0) canvas.restoreToCount(blendGroup)
            if (layer >= 0) canvas.restoreToCount(layer)
        }
        if (p.insetShadows.isNotEmpty()) drawInsetShadows(canvas, w, h, r, bw)
        val borderImage = backgrounds?.draw?.borderImage
        if (borderImage != null) drawBorderImage(canvas, borderImage) // in place of the border styles
        else if (p.hasBorder) {
            val clipped = if (cut != null) canvas.save().also { canvas.clipOutRect(cut[1] * density, -1f, cut[2] * density, bw[0] + 1f) } else -1
            drawBorders(canvas, w, h, if (p.squareBorders) squareRadii else r, bw)
            if (clipped >= 0) canvas.restoreToCount(clipped) // (the border under the legend left out)
        }
        if (shifted >= 0) canvas.restoreToCount(shifted)
        if (laid != null) drawMarker(canvas)
        laid?.let { text ->
            // overflow other than visible clips the box's own text too (a text box has no clip view): `sr-only`'s 1 px box
            // shows nothing, as in Chrome
            if (p.clips) { canvas.save(); canvas.clipRect(0f, 0f, w, h) }
            text.draw(canvas, textLeft, textTop)
            if (p.clips) canvas.restore()
        }
        val ins = contentInsets
        val cl = ins?.get(0) ?: 0f
        val ct = ins?.get(1) ?: 0f
        val cw = w - cl - (ins?.get(2) ?: 0f)
        val ch = h - ct - (ins?.get(3) ?: 0f)
        if (vectorBitmap != null || vector != null) {
            // an SVG picture is clipped to the box's rounded corners as a raster is (drawBitmap); not an inline svg whose
            // overflow shows on an axis (drawn live: vectorOp), which is cut only on the axes its overflow clips. An SVG
            // <img> (imageSource) has no UA clip but is replaced content: always cut to its box and the curve (Backgrounds 3 §5.3)
            val axes = if (imageSource != null) 3 else if (!p.clips) 0 else p.clipAxes
            val clip = rounded && axes == 3
            if (clip) {
                canvas.save()
                contentCurve(path2, w, h, r)
                canvas.clipPath(path2)
            }
            val vb = vectorBitmap
            if (vb != null) canvas.drawBitmap(vb, cl, ct, rasterPaint)
            else vector?.let { v -> // in CSS px (the drawing's user units without a viewBox)
                if (v.root.hasFilters) { // a large filtered drawing (above NNVectorRaster's limit): rasterised off main
                    (vectorAsync ?: NNVectorAsync(this).also { vectorAsync = it }).draw(canvas, v, cl, ct, cw, ch, density)
                    return@let
                }
                canvas.save()
                canvas.translate(cl, ct)
                canvas.scale(density, density)
                // dash tracks (dom/NNSVGDashTrack) at the frame's time (its vsync, ms of uptime: the animation clock's
                // System.nanoTime), drawn again each frame until they end: only this view's display list is recorded again
                val end = v.dashEnd
                val time = if (end == null) Double.NaN else drawingTime / 1000.0
                v.draw(canvas, 0f, 0f, cw / density, ch / density, axes, time)
                canvas.restore()
                if (end != null && time < end) postInvalidateOnAnimation()
            }
            if (clip) canvas.restore()
        }
        // a software canvas (the debug page dump) cannot draw the hardware bitmaps decoded for the screen; a url() filter's
        // Picture can (NNSVGBoxDrawer.recording)
        if (!posterHidden) bitmap?.let { if (canvas.isHardwareAccelerated || it.config != Bitmap.Config.HARDWARE || NNSVGBoxDrawer.recording) drawBitmap(canvas, it, cl, ct, cw, ch, r, rounded) }
    }

    /** Clips to the padding box (CSS Overflow 3 §3.2: children that overflow do not paint over the borders), with the
     *  border's inner curve; an axis that does not clip (`NNPaint.clipAxes`) is unbounded (the twin of iOS's
     *  NNBoxView.clipRect). `width` × `height`: the box's size, px. NNClipView's, and a text box's for its atomics. */
    /** The box has a border (its scroll view clips its content to the padding box: NNCarousel.drawInPaddingBox). */
    internal val bordered: Boolean get() = p.borderWidths.any { it > 0f }

    internal fun clipToPaddingBox(canvas: Canvas, clip: Path, width: Float, height: Float) {
        val far = 1e6f
        val w = FloatArray(4) { (p.overflowClipInsets ?: p.borderWidths)[it] * density } // top, right, bottom, left
        val x = p.clipAxes and 1 != 0
        val y = p.clipAxes and 2 != 0
        val l = if (x) w[3] else -far
        val t = if (y) w[0] else -far
        val r = if (x) width - w[1] else far
        val b = if (y) height - w[2] else far
        val outer = fittedRadii(width, height)
        // the border radii less the clip edge's distance from the border box (none on an unbounded axis): the border's
        // inner curve at the padding box, smaller at the content box, larger past the border box (`overflow-clip-margin`,
        // CSS Overflow 4 §3.3: shaped as a box-shadow spread)
        val inner = if (x && y) NNRadii.clipEdge(outer, w, FloatArray(4) { p.borderWidths[it] * density }) else FloatArray(8)
        if (x && y && contour(clip, width, height, w)) { // the inner edge of shaped corners
            canvas.clipPath(clip)
        } else if (inner.any { it > 0 }) {
            roundRect(clip, l, t, r, b, inner)
            canvas.clipPath(clip)
        } else {
            canvas.clipRect(l, t, r, b)
        }
    }

    /** The bars' bands in the page's edge (the root box's view: NNScreenView.setBands), behind its children. */
    internal var bands: NNBandPainter? = null
        set(v) { field = v; invalidate() }

    /** A band's row of this box's own background (NNBandPainter): its colour, gradient and pictures, no border or shadow. */
    internal fun paintBand(canvas: Canvas) {
        val w = width.toFloat(); val h = height.toFloat()
        if (w <= 0f || h <= 0f || hidesOwnPainting) return
        val c = animatedBackground ?: p.background
        if (c != 0) { fill.shader = null; fill.color = c; canvas.drawRect(0f, 0f, w, h, fill) }
        backgrounds?.takeIf { !it.draw.canvas }?.draw(canvas) { canvas.drawRect(0f, 0f, w, h, fill) }
    }

    override fun dispatchDraw(canvas: Canvas) {
        bands?.draw(canvas, this) // (outside the box: nothing it paints itself covers them)
        if (paintsOverNegative()) {
            drawingNegative = true
            val time = drawingTime
            for (i in drawingOrder()) {
                val c = getChildAt(i) ?: continue
                if (((c as? NNBoxView)?.zOrder ?: 0f) < 0f) drawChild(canvas, c, time)
            }
            drawingNegative = false
            paintSelf(canvas)
        }
        markerPending = marker != null && laid == null && !hidesOwnPainting
        // a text box has no clip view (updateContentHost): when it clips, its atomics (pictures, inline-blocks) are
        // clipped here, as its own text is (iOS: the view's own clip, rounded; WPT contain-paint-clip-015)
        val clipsAtomics = isText && p.clips && childCount > 0
        if (clipsAtomics) { canvas.save(); clipToPaddingBox(canvas, atomicsClip, width.toFloat(), height.toFloat()) }
        super.dispatchDraw(canvas)
        if (clipsAtomics) canvas.restore()
        if (markerPending) { markerPending = false; drawMarker(canvas) }
        if (p.outlineWidth > 0 && !hidesOwnPainting) drawOutline(canvas)
    }

    private var atomicsClip0: Path? = null
    private val atomicsClip: Path get() = atomicsClip0 ?: Path().also { atomicsClip0 = it }

    /** A blur mask filter for a CSS blur radius in px (σ = radius / 2), cached per radius. */
    private fun blurFilter(blur: Float): BlurMaskFilter? {
        if (blur <= 0.01f) return null
        val key = (blur * 100).toInt()
        return blurs.getOrPut(key) { BlurMaskFilter(NNColors.skiaRadius(blur), BlurMaskFilter.Blur.NORMAL) }
    }

    private fun drawOuterShadows(canvas: Canvas, w: Float, h: Float, r: FloatArray, opaqueBorderBox: Boolean = false) {
        // CSS clips outer shadows to outside the border box; when the box's own opaque border-box background covers the
        // entire interior with the exact same shape right after this call, skipping clipOutPath lets Skia stay on its
        // analytical/9-patch RRect blur fast path instead of rasterizing a full-screen alpha mask per rotation frame.
        val shapedBox = contour(path2, w, h)
        val clipInterior = !opaqueBorderBox || shapedBox || w <= 0f || h <= 0f
        if (clipInterior) {
            canvas.save()
            if (!shapedBox) roundRect(path2, 0f, 0f, w, h, r)
            canvas.clipOutPath(path2)
        }
        for (s in p.shadows.reversed()) { // the first shadow is painted on top
            val spread = s.spread * density
            val x = s.x * density
            val y = s.y * density
            if (w + 2 * spread <= 0 || h + 2 * spread <= 0) continue // shrunk to nothing: no shadow (Backgrounds 3 §7.1)
            val rr = NNRadii.spread(r, spread)
            shadowPaint.maskFilter = blurFilter(s.blur * density)
            shadowPaint.color = s.color
            val shaped = contour(path, w, h, FloatArray(4) { -spread }, x, y)
            val uniform = !shaped && rr[0] == rr[2] && rr[2] == rr[4] && rr[4] == rr[6] &&
                rr[1] == rr[3] && rr[3] == rr[5] && rr[5] == rr[7]
            if (uniform) {
                val l = x - spread; val t = y - spread; val ri = x + w + spread; val b = y + h + spread
                if (rr[0] <= 0f && rr[1] <= 0f) canvas.drawRect(l, t, ri, b, shadowPaint)
                else canvas.drawRoundRect(l, t, ri, b, rr[0], rr[1], shadowPaint)
            } else {
                if (!shaped) roundRect(path, x - spread, y - spread, x + w + spread, y + h + spread, rr)
                canvas.drawPath(path, shadowPaint)
            }
        }
        shadowPaint.maskFilter = null
        if (clipInterior) canvas.restore()
    }

    private fun drawInsetShadows(canvas: Canvas, w: Float, h: Float, r: FloatArray, bw: FloatArray) {
        // inside the padding edge: a frame around a hole (the padding box shrunk by the spread, offset) casts the
        // shadow into the hole
        val pl = bw[3]
        val pt = bw[0]
        val pr = w - bw[1]
        val pb = h - bw[2]
        val pr4 = NNRadii.inner(r, bw)
        canvas.save()
        if (!contour(path2, w, h, bw)) roundRect(path2, pl, pt, pr, pb, pr4)
        canvas.clipPath(path2)
        for (s in p.insetShadows.reversed()) {
            val spread = s.spread * density
            val blur = s.blur * density
            val margin = blur * 2 + abs(spread) + 50
            val x = s.x * density
            val y = s.y * density
            val hole = Path()
            if (pr - pl - 2 * spread <= 0 || pb - pt - 2 * spread <= 0) Unit // no hole left: the whole padding box tinted
            else if (!contour(hole, w, h, FloatArray(4) { bw[it] + spread }, x, y))
                roundRect(hole, pl + spread + x, pt + spread + y, pr - spread + x, pb - spread + y, NNRadii.spread(pr4, -spread))
            path.reset()
            path.addRect(pl - margin, pt - margin, pr + margin, pb + margin, Path.Direction.CW)
            path.op(hole, Path.Op.DIFFERENCE)
            shadowPaint.maskFilter = blurFilter(blur)
            shadowPaint.color = s.color
            canvas.drawPath(path, shadowPaint)
        }
        shadowPaint.maskFilter = null
        canvas.restore()
    }

    /** A collapsed table border's corners (NNPaint.squareBorders). */
    private val squareRadii = FloatArray(8)
    private var borderPixels: FloatArray? = null

    /** drawBorders' sides composited over the background (bleedOver): no array per draw. */
    private val overColors = IntArray(4)

    private fun drawBorders(canvas: Canvas, w: Float, h: Float, r: FloatArray, bw: FloatArray) {
        // translucent sides over a background shrunk for bleed (NNPaint.bleedOver): composited over it, opaque
        val under = animatedBackground ?: p.background
        val colors = (animatedBorders ?: p.borderColors).let { c ->
            if (p.bleedOver && under ushr 24 == 255) overColors.also { for (i in 0 until 4) it[i] = NNPaint.over(c[i], under) } else c
        }
        val uniformWidth = bw[0] == bw[1] && bw[1] == bw[2] && bw[2] == bw[3]
        val uniformColor = colors[0] == colors[1] && colors[1] == colors[2] && colors[2] == colors[3]
        val styles = p.borderStyles
        val style = styles[0]
        val shapes = p.cornerShapes.takeUnless { p.squareBorders }
        // A single straight divider has no corner joins. Avoid building four regions,
        // edge paths and opacity groups for it on every recording.
        if (shapes == null && r.none { it > 0f }) {
            val side = bw.indexOfFirst { it > 0f }
            if (side >= 0 && styles[side] == "solid" && bw.count { it > 0f } == 1) {
                val thickness = bw[side]
                fill.shader = null
                fill.color = colors[side]
                when (side) {
                    0 -> canvas.drawRect(0f, 0f, w, min(h, thickness), fill)
                    1 -> canvas.drawRect(max(0f, w - thickness), 0f, w, h, fill)
                    2 -> canvas.drawRect(0f, max(0f, h - thickness), w, h, fill)
                    3 -> canvas.drawRect(0f, 0f, min(w, thickness), h, fill)
                }
                return
            }
        }
        if (uniformWidth && uniformColor && styles.all { it == style } && style == "solid" && shapes == null) {
            if (colors[0] == 0) return
            // stroke the border's middle line; a corner of radius at most half the width would come out square (the middle
            // line's corner is sharp): the ring between the outer and inner edges, filled
            val half = bw[0] / 2
            if (r.any { it > 0f && it <= half }) {
                roundRect(path, 0f, 0f, w, h, r)
                roundRect(path2, bw[0], bw[0], w - bw[0], h - bw[0], NNRadii.inner(r, bw))
                path.op(path2, Path.Op.DIFFERENCE)
                fill.shader = null
                fill.maskFilter = null
                fill.color = colors[0]
                canvas.drawPath(path, fill)
                return
            }
            roundRect(path, half, half, w - half, h - half, NNRadii.inner(r, bw, 0.5f))
            stroke.color = colors[0]
            stroke.strokeWidth = bw[0]
            stroke.pathEffect = null
            stroke.strokeCap = Paint.Cap.BUTT
            canvas.drawPath(path, stroke)
            return
        }
        // per-side widths, colors or styles, dashes and dots, the styles drawn in bands (NNBorders)
        val shaped = if (shapes == null) null else { f: Float, out: Path -> contour(out, w, h, FloatArray(4) { bw[it] * f }); Unit }
        // (shaded from the computed colours unless they changed here: an animation's, or composited over the background)
        NNBorders.draw(canvas, RectF(0f, 0f, w, h), bw, r, styles, colors, fill, stroke, shaped, p.dashScale, p.borderShade.takeIf { colors === p.borderColors })
    }

    private fun drawOutline(canvas: Canvas) {
        val w = width.toFloat()
        val h = height.toFloat()
        val width = p.outlineWidth * density
        // a negative offset shrinks the outline no further than to a shape twice its width, per axis (CSS UI 4 §5.4, Blink)
        val offset = p.outlineOffset * density
        val dx = max(offset, -w / 2) + width / 2
        val dy = max(offset, -h / 2) + width / 2
        val r = fittedRadii(w, h)
        val style = p.outlineStyle
        if (style == "dashed" || style == "dotted" || style == "double" || style == "groove" || style == "ridge" || style == "inset" || style == "outset") {
            val ox = dx + width / 2 // like a border's (NNBorders), from the outline's outer edge
            val oy = dy + width / 2
            val shaped = if (p.cornerShapes == null) null else { f: Float, out: Path ->
                contour(out, w, h, floatArrayOf(width * f - oy, width * f - ox, width * f - oy, width * f - ox), spread = false); Unit }
            NNBorders.draw(canvas, RectF(-ox, -oy, w + ox, h + oy), FloatArray(4) { width }, NNRadii.outer(r, ox, oy),
                Array(4) { style }, IntArray(4) { p.outlineColor }, fill, stroke, shaped)
            return
        }
        if (style == "auto") { // Chrome's focus ring: centred on the edge, corners at least 3 px
            val ax = dx - width / 2
            val ay = dy - width / 2
            if (!contour(path, w, h, floatArrayOf(-ay, -ax, -ay, -ax), spread = false)) {
                val rr = NNRadii.outer(r, ax, ay)
                roundRect(path, -ax, -ay, w + ax, h + ay, FloatArray(rr.size) { max(rr[it], 3f * density) })
            }
        } else if (p.cornerShapes != null) {
            // shaped corners: the area between the outline's outer and inner contours (each the box's curves offset, as
            // Chrome fills it), not a stroke of the middle one (the curves are not parallel)
            val ix = dx - width / 2
            val iy = dy - width / 2
            contour(path, w, h, floatArrayOf(-dy - width / 2, -dx - width / 2, -dy - width / 2, -dx - width / 2), spread = false)
            contour(path2, w, h, floatArrayOf(-iy, -ix, -iy, -ix), spread = false)
            path.addPath(path2)
            path.fillType = Path.FillType.EVEN_ODD
            fill.color = p.outlineColor
            fill.shader = null
            canvas.drawPath(path, fill)
            path.fillType = Path.FillType.WINDING
            return
        } else if (!contour(path, w, h, floatArrayOf(-dy, -dx, -dy, -dx), spread = false)) roundRect(path, -dx, -dy, w + dx, h + dy, NNRadii.outer(r, dx, dy))
        stroke.color = p.outlineColor
        stroke.strokeWidth = width
        stroke.pathEffect = when (p.outlineStyle) {
            "dashed" -> DashPathEffect(floatArrayOf(width * 3, width * 3), 0f)
            "dotted" -> DashPathEffect(floatArrayOf(0f, width * 2), 0f)
            else -> null
        }
        canvas.drawPath(path, stroke)
    }

    private var src0: Rect? = null
    private val src: Rect get() = src0 ?: Rect().also { src0 = it }
    private var dst0: RectF? = null
    private val dst: RectF get() = dst0 ?: RectF().also { dst0 = it }

    /** object-fit inside the content box, clipped to the box's rounded corners (CSS replaced content). */
    /** The content edge's curve of a replaced element (CSS Backgrounds 3 §5.3: its content is clipped to it): the
     *  radii less the border and padding (`contentInsets`), the box's own curve without them (as iOS's NNImageView). */
    private fun contentCurve(path: Path, w: Float, h: Float, r: FloatArray) {
        val ins = contentInsets
        if (ins == null || ins.all { it == 0f }) { if (!contour(path, w, h)) roundRect(path, 0f, 0f, w, h, r); return }
        val inset = floatArrayOf(ins[1], ins[2], ins[3], ins[0]) // top, right, bottom, left
        if (!contour(path, w, h, inset)) roundRect(path, ins[0], ins[1], w - ins[2], h - ins[3], NNRadii.inner(r, inset))
    }

    private fun drawBitmap(canvas: Canvas, b: Bitmap, x: Float, y: Float, w: Float, h: Float, r: FloatArray, rounded: Boolean) {
        val bw = b.width.toFloat()
        val bh = b.height.toFloat()
        if (bw <= 0 || bh <= 0 || w <= 0 || h <= 0) return
        src.set(0, 0, b.width, b.height)
        // the concrete object size by object-fit, placed by object-position in the content box ((box - object) × x% + x px,
        // CSS Images 3 §5.5; centred by default) and clipped to it below
        // the natural size in device px (the file's pixels as CSS px, as iOS's naturalSize): the bitmap may be decoded
        // smaller, for the box, so `none` and `scale-down` take the file's size, not the bitmap's
        val n = imageSource?.let { NNImages.naturalOf(it) }
        val nw = if (n != null) (n shr 32).toInt() * density else bw
        val nh = if (n != null) n.toInt() * density else bh
        var dw = w
        var dh = h
        when (p.objectFit) {
            "cover", "contain", "scale-down" -> {
                var s = if (p.objectFit == "cover") max(w / nw, h / nh) else min(w / nw, h / nh)
                if (p.objectFit == "scale-down") s = min(s, 1f)
                dw = nw * s
                dh = nh * s
            }
            "none" -> { dw = nw; dh = nh }
        }
        val pos = p.objectPosition
        val dx = if (pos == null) (w - dw) / 2 else (w - dw) * pos[0] / 100 + pos[1] * density
        val dy = if (pos == null) (h - dh) / 2 else (h - dh) * pos[2] / 100 + pos[3] * density
        dst.set(x + dx, y + dy, x + dx + dw, y + dy + dh)
        if (rounded) {
            canvas.save()
            contentCurve(path2, width.toFloat(), height.toFloat(), r)
            canvas.clipPath(path2)
            canvas.drawBitmap(b, src, dst, imagePaint)
            canvas.restore()
        } else {
            canvas.save()
            canvas.clipRect(x, y, x + w, y + h)
            canvas.drawBitmap(b, src, dst, imagePaint)
            canvas.restore()
        }
    }

    /** False while the view's screen is covered or gone (NNImages.release): no picture is kept or decoded. */
    private var imagesActive = true

    fun setImagesActive(active: Boolean) {
        if (active == imagesActive) return
        imagesActive = active
        if (active) requestDecode() else if (bitmap != null) { bitmap = null; decodedFor = 0; invalidate() } else decodedFor = 0
    }

    /** An image's view decoded its raster: its pixel size, once per source (render/NNMount: to the document, which gives
     *  an `<img>` sized by its attributes the file's ratio). */
    var onNatural: ((String, Int, Int) -> Unit)? = null
    private var naturalReported: String? = null

    private fun reportNatural(source: String) {
        if (naturalReported == source) return
        val n = NNImages.naturalOf(source) ?: return
        naturalReported = source
        onNatural?.invoke(source, (n shr 32).toInt(), n.toInt())
    }

    private fun requestDecode() {
        val source = imageSource ?: return
        if (!imagesActive || NNImages.isSvg(source)) return
        val w = width
        val h = height
        if (w <= 0 || h <= 0) return
        val need = max(w, h)
        if (need <= decodedFor) return
        decodedFor = need
        // image-rendering: pixelated / crisp-edges: decoded whole and scaled without smoothing as Chrome samples the
        // picture itself (a decode at the box's size smooths it first; iOS: NNImageView.decodesWhole)
        val dw = if (p.pixelated) 0 else w
        val dh = if (p.pixelated) 0 else h
        NNImages.cached(source, dw, dh)?.let { bitmap = it; reportNatural(source); invalidate(); return } // a row scrolled back, a screen shown again
        // a failed file: its size reported as 0 × 0 (NNDocument.imageNatural: the broken <img>'s fallback)
        NNImages.decode(source, dw, dh, { if (imageSource == source) onNatural?.invoke(source, 0, 0) }) { bmp ->
            // only the decode for the size it wants now: a box that grew while its smaller decode was in flight (Base UI's
            // Avatar: a 1 px loading <img>) took the late 3 px bitmap and kept it blurred (radix-base-shim-gaps-skeptic;
            // iOS: NNImageView's decodedPixels check)
            if (imageSource == source && imagesActive && decodedFor == need) { bitmap = bmp; reportNatural(source); invalidate() }
        }
    }
}

/** Bounds for one opacity layer, in its own display list. A transform belongs to the
 *  parent. Recompute on descendant invalidation, including when a child leaves the box. */
internal fun ViewGroup.fadeBounds(out: RectF, dpi: Int) {
    localInk(out, dpi)
    out.inset(-2f, -2f) // antialiasing and fractional glyph origins
}

private fun View.localInk(out: RectF, dpi: Int) {
    out.set(0f, 0f, width.toFloat(), height.toFloat())
    // Clipped native hosts (including video and web content) draw into their viewport.
    if (this is NNClipView && owner.paint.clipAxes == 3) {
        val inset = owner.paint.overflowClipInsets ?: owner.paint.borderWidths
        val d = owner.density
        out.set(inset[3] * d, inset[0] * d, width - inset[1] * d, height - inset[2] * d)
        return
    }
    if (this is ViewGroup && !clipChildren && childCount > 0) {
        val child = RectF()
        for (i in 0 until childCount) {
            val v = getChildAt(i)
            if (v.visibility != View.VISIBLE) continue
            v.localInk(child, dpi)
            if (!v.matrix.isIdentity) v.matrix.mapRect(child)
            (if (v is NNBoxView) v.shownMatrix else v.animationMatrix)?.mapRect(child)
            child.offset((v.left - scrollX).toFloat(), (v.top - scrollY).toFloat())
            out.union(child)
        }
    }
    if (this is NNClipView && !intersectClip(out)) out.setEmpty()
    if (this is NNBoxView) includeFadeInk(out, dpi)
}

/** Live inline SVG with visible overflow. Enclose curves by their control points and
 *  corners by the stroke's miter limit. Filtered nodes paint into their filter regions. */
private fun NNSVGNode.includeInk(parent: Matrix, ink: RectF) {
    val m = transform?.let { Matrix(parent).apply { preConcat(it) } } ?: parent
    val r = RectF()
    var viewportPad = 0f
    if (filters.isNotEmpty()) {
        for (f in filters) r.union(f.region)
    } else {
        pictureRect?.let { r.set(it) }
        shape?.let { s ->
            s.path.computeBounds(r, true)
            val pad = if (s.stroke == null) 0f else s.lineWidth / 2 *
                (if (s.join == Paint.Join.MITER) max(1.5f, s.miterLimit) else if (s.cap == Paint.Cap.SQUARE) 1.5f else 1f)
            if (s.nonScalingStroke) viewportPad = pad else r.inset(-pad, -pad)
            if (shadows.isNotEmpty()) {
                val source = RectF(r)
                for (sh in shadows) {
                    val blur = 1.5f * sh.blur
                    r.union(source.left + sh.dx - blur, source.top + sh.dy - blur,
                        source.right + sh.dx + blur, source.bottom + sh.dy + blur)
                }
            }
            for (marker in s.markers) marker.includeInk(m, ink)
        }
        for (child in children) child.includeInk(m, ink)
    }
    m.mapRect(r)
    r.inset(-viewportPad, -viewportPad)
    ink.union(r)
}

private val NO_INSET = FloatArray(4)
// shared by every box (main thread): background-clip: text's compositing, border-image tiles
private val srcIn by lazy { Paint().apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_IN) } }
private val tileRect = RectF()

/** The content view of a box that clips (overflow hidden): its children are clipped to the box's rounded border box. */
class NNClipView(context: Context, internal val owner: NNBoxView) : NNGroup(context) {
    private val clip = Path()

    /** Rectangular bounds of clipToPaddingBox, including one-axis clips and overflow-clip-margin. */
    internal fun intersectClip(ink: RectF): Boolean {
        val p = owner.paint
        val inset = p.overflowClipInsets ?: p.borderWidths
        val d = owner.density
        val x = p.clipAxes and 1 != 0
        val y = p.clipAxes and 2 != 0
        return ink.intersect(if (x) inset[3] * d else ink.left, if (y) inset[0] * d else ink.top,
            if (x) width - inset[1] * d else ink.right, if (y) height - inset[2] * d else ink.bottom) && !ink.isEmpty
    }

    /** Clips to the box's padding box (CSS Overflow 3 §3.2: children that overflow do not paint over the borders), with
     *  the border's inner curve; an axis that does not clip (`NNPaint.clipAxes`) is unbounded (the twin of iOS's
     *  NNBoxView.clipRect). */
    override fun dispatchDraw(canvas: Canvas) {
        canvas.save()
        // the clip stays on the box while a script scrolls its content (scrollX/scrollY: overflow hidden; the canvas comes
        // translated by them)
        val sx = scrollX.toFloat(); val sy = scrollY.toFloat()
        canvas.translate(sx, sy)
        owner.clipToPaddingBox(canvas, clip, width.toFloat(), height.toFloat())
        canvas.translate(-sx, -sy)
        super.dispatchDraw(canvas)
        canvas.restore()
    }
}

/** Corner radii as x/y pairs per corner (top-left x, y, top-right, bottom-right, bottom-left), px: the edges inside and
 *  outside the border box (the twin of iOS's NNCorners.inner / outer). */
internal object NNRadii {
    /** Whether adjacent radii (tl x, y, tr, br, bl) overlap along a side of a `w` × `h` box: an inner curve (the border
     *  radius less wider borders and padding, Backgrounds 3 §5.2) is not scaled down as the border box's are (§5.5), so
     *  it may reach past its box (Skia's addRoundRect would scale it down). */
    fun overflows(r: FloatArray, w: Float, h: Float): Boolean {
        val e = 1e-3f
        return r[0] + r[2] > w + e || r[6] + r[4] > w + e || r[1] + r[7] > h + e || r[3] + r[5] > h + e
    }

    /** The rectangle less, at each rounded corner, the part of its radii's box outside the corner's ellipse: a curve
     *  larger than the box cut by the box (NNCorners.clipped, iOS). */
    fun clipped(out: Path, l: Float, t: Float, r: Float, b: Float, rr: FloatArray) {
        out.reset()
        out.addRect(l, t, r, b, Path.Direction.CW)
        val cut = Path(); val ellipse = Path()
        for (i in 0 until 4) {
            val w = rr[i * 2]; val h = rr[i * 2 + 1]
            if (w <= 0f || h <= 0f) continue
            val right = i == 1 || i == 2; val bottom = i >= 2
            val cx = if (right) r else l; val cy = if (bottom) b else t
            cut.reset(); ellipse.reset()
            cut.addRect(if (right) cx - w else cx, if (bottom) cy - h else cy, if (right) cx else cx + w, if (bottom) cy else cy + h, Path.Direction.CW)
            val ex = if (right) cx - w else cx + w; val ey = if (bottom) cy - h else cy + h
            ellipse.addOval(ex - w, ey - h, ex + w, ey + h, Path.Direction.CW)
            cut.op(ellipse, Path.Op.DIFFERENCE)
            out.op(cut, Path.Op.DIFFERENCE)
        }
    }

    /** The radii of an edge inside the border box by `w` (top, right, bottom, left), `f` of the way: each horizontal
     *  radius less the left or right width, each vertical one less the top or bottom (CSS Backgrounds 3 §5.2); a corner
     *  whose radius reaches 0 on an axis is square. */
    fun inner(r: FloatArray, w: FloatArray, f: Float = 1f): FloatArray {
        val out = FloatArray(8)
        for (i in 0 until 4) {
            val sx = if (i == 0 || i == 3) w[3] else w[1]
            val sy = if (i < 2) w[0] else w[2]
            val a = r[i * 2] - sx * f
            val b = r[i * 2 + 1] - sy * f
            if (r[i * 2] > 0 && r[i * 2 + 1] > 0 && a > 0 && b > 0) { out[i * 2] = a; out[i * 2 + 1] = b }
        }
        return out
    }

    /** The radii of an `overflow: clip` edge `w` inside the border box (top, right, bottom, left; negative: outside it)
     *  with border widths `borders`: inside the padding box the border's inner curve less the rest ([inner]); outside it
     *  the padding box's curve grown as a box-shadow spread by the distance (CSS Overflow 4 §3.3; the Swift twin's
     *  NNCorners.clipEdge). */
    fun clipEdge(r: FloatArray, w: FloatArray, borders: FloatArray): FloatArray {
        val out = FloatArray(8)
        for (i in 0 until 4) {
            if (r[i * 2] <= 0f || r[i * 2 + 1] <= 0f) continue
            fun edge(v: Float, k: Int): Float {
                val d = borders[k] - w[k]
                if (d <= 0f) return v - w[k]
                val pad = max(v - borders[k], 0f)
                return if (pad >= d) pad + d else pad + d * (1 + (pad / d - 1).let { it * it * it })
            }
            val a = edge(r[i * 2], if (i == 0 || i == 3) 3 else 1)
            val b = edge(r[i * 2 + 1], if (i < 2) 0 else 2)
            if (a > 0 && b > 0) { out[i * 2] = a; out[i * 2 + 1] = b }
        }
        return out
    }

    /** The radii of a shadow's shape spread by `d` (outer shadows: the spread; inset ones: less the spread): rounded
     *  corners grow, each radius r below d by d · (1 + (r/d − 1)³) only (Backgrounds 3 §7.1.1, the spread radius
     *  adjustment: small radii stay sharp), and shrink by |d| when d is negative; square ones stay square. */
    fun spread(r: FloatArray, d: Float): FloatArray {
        if (d <= 0f) return outer(r, d, d)
        val out = FloatArray(8)
        for (i in 0 until 4) if (r[i * 2] > 0 && r[i * 2 + 1] > 0) for (k in 0..1) {
            val v = r[i * 2 + k]
            out[i * 2 + k] = if (v >= d) v + d else v + d * (1 + (v / d - 1).let { it * it * it })
        }
        return out
    }

    /** The radii of an edge outside the border box by `dx` / `dy` (outlines, shadow spreads; negative: inside): rounded
     *  corners grow with it, square ones stay square. */
    fun outer(r: FloatArray, dx: Float, dy: Float): FloatArray {
        val out = FloatArray(8)
        for (i in 0 until 4) if (r[i * 2] > 0 && r[i * 2 + 1] > 0) { out[i * 2] = max(r[i * 2] + dx, 0f); out[i * 2 + 1] = max(r[i * 2 + 1] + dy, 0f) }
        return out
    }
}

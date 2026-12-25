// SVG drawings (the port of ios/Runtime/DOM/NNSVG.swift's model and NNSVGRender.swift): what dom/NNSVG.kt builds from
// an svg element tree on nn-core — groups (transform, opacity, clip paths, masks) and shapes with resolved paints
// (ARGB colors with the element's filter color matrix applied, gradients, patterns), in user units — and the Canvas
// renderer that draws them: group opacity through layers, clip paths, luminance masks (a DST_IN layer whose color filter
// turns luminance into alpha), gradients (pad, reflect, repeat; focal radial gradients from API 31), patterns (a bitmap
// shader of the tile drawn at the canvas's scale), strokes with dashes, non-scaling strokes, paint order and markers.
// Also SVG path data → Path (NNSVGPath, with the vertices markers sit on) and the raster cache of small drawings.
// Paths are built off main and never changed afterwards; drawing allocates its own paints (nn-core rasterizes while main
// may draw the same drawing).

package dev.nextnative.render

import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.DashPathEffect
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/** A node of a drawing: a group (children) or a shape, with what applies to it as a whole. */
/** One `text-shadow` of an SVG text run: its offset and blur radius (user units) and its color (NNSVGShadow.swift). */
class NNSVGShadow(@JvmField val dx: Float, @JvmField val dy: Float, @JvmField val blur: Float, @JvmField val argb: Int)

class NNSVGNode(@JvmField var shape: NNSVGShape? = null) {
    /** Last filter grid requested. The cache key never points back to the node or its document. */
    @Volatile internal var filterLayer: NNSVGFilterLayer? = null
    /** A text run's `text-shadow` (CSS Text Decoration 3 §4, which Chrome applies to SVG text): drawn under its fill and
     *  stroke, the first on top (NNSVGRenderer.shadows). */
    @JvmField var shadows: List<NNSVGShadow> = emptyList()
    /** To the parent's user space; null: identity. */
    @JvmField var transform: Matrix? = null
    /** A marker scaled by a non-scaling stroke's width (markerUnits strokeWidth): its vertex, about which the renderer
     *  takes out the user space's scale (the stroke width is in the viewport's units). */
    @JvmField var markerAnchor: android.graphics.PointF? = null
    @JvmField var opacity = 1f
    /** Intersected, in this node's user space (after `transform`). */
    @JvmField var clips: List<Path> = emptyList()
    @JvmField var mask: NNSVGMask? = null
    /** `filter`, applied in order to the node's content (NNSVGFilter.kt), before its clips, mask and opacity. */
    @JvmField var filters: List<NNSVGFilter> = emptyList()
    @JvmField val children = ArrayList<NNSVGNode>()
    /** A bitmap drawn into `pictureRect` (user space) before the children: an HTML box's own painting under
     *  `filter: url()` (render/NNSVGBoxEffects). */
    @JvmField var picture: Bitmap? = null
    @JvmField var pictureRect: RectF? = null
    /** The picture is scaled without smoothing (an `<image>`'s `image-rendering: pixelated` / `crisp-edges`). */
    @JvmField var nearest = false
    /** The element it was built from, in drawings built for hit testing (NNSVGBuilder.recordsElements): null inside a
     *  `<use>` instance, whose events target the use element. */
    @JvmField var element: dev.nextnative.dom.NNElement? = null

    /** A filter anywhere in the subtree (markers and pattern tiles aside): a large drawing is rasterised off main
     *  (NNVectorAsync). */
    val hasFilters: Boolean get() = filters.isNotEmpty() || mask?.content?.hasFilters == true || children.any { it.hasFilters }

    /** The latest end of its shapes' dash tracks (null: none; infinite: one repeats forever). Markers and pattern tiles
     *  aside, as `hasFilters`. */
    val dashEnd: Double? get() {
        var e = shape?.dashTrack?.end
        for (c in children) c.dashEnd?.let { e = maxOf(e ?: it, it) }
        mask?.content?.dashEnd?.let { e = maxOf(e ?: it, it) }
        return e
    }
}

class NNSVGShape(@JvmField val path: Path) {
    @JvmField var fill: NNSVGPaint? = null
    @JvmField var stroke: NNSVGPaint? = null
    @JvmField var lineWidth = 1f
    @JvmField var cap: Paint.Cap = Paint.Cap.BUTT
    @JvmField var join: Paint.Join = Paint.Join.MITER
    @JvmField var miterLimit = 4f
    @JvmField var dashes: FloatArray? = null
    @JvmField var dashPhase = 0f
    /** Its `stroke-dashoffset` animation (dom/NNSVGDashTrack) and the track's values as dash phases in user units: the
     *  phase drawn is the one of the frame's time (NNSVGRenderer.time). */
    @JvmField var dashTrack: dev.nextnative.dom.NNSVGDashTrack? = null
    @JvmField var dashPhases: FloatArray? = null
    /** `vector-effect: non-scaling-stroke`: the width and dashes are in the outer viewport's units. */
    @JvmField var nonScalingStroke = false
    /** `paint-order`: the stroke is painted before the fill. */
    /** `paint-order` (SVG 2 §13.6): the fill (0), stroke (1) and markers (2) in painting order. */
    @JvmField var order = intArrayOf(0, 1, 2)
    /** Marker instances (their transforms place them), painted after the fill and stroke. */
    @JvmField var markers: List<NNSVGNode> = emptyList()
    /** Hit testing (`pointer-events: visiblePainted`): a visible fill or stroke that is not `none`, even transparent;
     *  text by its glyphs' box. */
    @JvmField var hitFill = false
    @JvmField var hitStroke = false
    @JvmField var hitBox = false
    /** `context-fill` / `context-stroke` that is a context element's gradient or pattern (SVG 2 §13.3): `fill`/`stroke`
     *  are set once the context's content is built, the server mapped from the context element's user space into the
     *  shape's (NNSVGBuilder.resolve). */
    @JvmField var fillContext: NNSVGContextRef? = null
    @JvmField var strokeContext: NNSVGContextRef? = null
}

/** A context element's paint servers, in its user space and for its bounding box (a marker's shape, a `<use>`). */
class NNSVGContextFrame { @JvmField var fill: NNSVGPaint? = null; @JvmField var stroke: NNSVGPaint? = null }
/** The fill (`fill`) or stroke of a context frame. */
class NNSVGContextRef(@JvmField val frame: NNSVGContextFrame, @JvmField val fill: Boolean)

/** A fill or stroke: an ARGB color (opacity folded in), a gradient or a pattern. */
sealed class NNSVGPaint {
    class Solid(@JvmField val argb: Int) : NNSVGPaint()
    class Gradient(@JvmField val g: NNSVGGradient) : NNSVGPaint()
    class Pattern(@JvmField val p: NNSVGPattern) : NNSVGPaint()

    /** The paint in a user space `m` maps into the paint's (a context element's paint server drawn in a shape inside it). */
    fun mapped(m: Matrix): NNSVGPaint = when (this) {
        is Solid -> this
        is Gradient -> Gradient(NNSVGGradient().also { c ->
            c.radial = g.radial; c.x1 = g.x1; c.y1 = g.y1; c.x2 = g.x2; c.y2 = g.y2
            c.cx = g.cx; c.cy = g.cy; c.r = g.r; c.fx = g.fx; c.fy = g.fy; c.fr = g.fr
            c.offsets = g.offsets; c.colors = g.colors; c.spread = g.spread; c.transform = Matrix(g.transform).apply { postConcat(m) }
        })
        is Pattern -> Pattern(NNSVGPattern().also { c ->
            c.width = p.width; c.height = p.height; c.content = p.content; c.opacity = p.opacity
            c.transform = Matrix(p.transform).apply { postConcat(m) }
        })
    }
}

class NNSVGGradient {
    @JvmField var radial = false
    @JvmField var x1 = 0f; @JvmField var y1 = 0f; @JvmField var x2 = 1f; @JvmField var y2 = 0f
    @JvmField var cx = 0.5f; @JvmField var cy = 0.5f; @JvmField var r = 0.5f
    @JvmField var fx = 0.5f; @JvmField var fy = 0.5f; @JvmField var fr = 0f
    /** Offsets 0…1, non-decreasing; ARGB colors with stop-opacity and the paint's opacity folded in. */
    @JvmField var offsets = FloatArray(0)
    @JvmField var colors = IntArray(0)
    /** `pad`, `reflect`, `repeat`. */
    @JvmField var spread = "pad"
    /** Gradient space → user space (gradientTransform, then the bounding box for objectBoundingBox units). */
    @JvmField var transform = Matrix()
}

class NNSVGPattern {
    /** One tile's size, in tile space (origin at its corner). */
    @JvmField var width = 0f
    @JvmField var height = 0f
    /** Tile space → user space (the tile's x/y, then patternTransform). */
    @JvmField var transform = Matrix()
    @JvmField var content = NNSVGNode()
    /** fill-/stroke-opacity. */
    @JvmField var opacity = 1f
}

class NNSVGMask {
    /** The mask region, in the masked node's user space. */
    @JvmField var rect = RectF()
    /** `mask-type: alpha`: the content's alpha masks (else its luminance). */
    @JvmField var alpha = false
    @JvmField var content = NNSVGNode()
}

/** A built drawing: the root node in the outer svg's user space, how it maps into the viewport, and `key` (what it was
 *  built from, compared by value: the element signature or the file, and the colors) for the raster cache. `size`: the
 *  viewport it was built for when its percentages depend on it (no viewBox), else null. */
class NNVector(@JvmField val root: NNSVGNode, @JvmField val viewBox: RectF?, @JvmField val preserveAspectRatio: String?,
               @JvmField val key: Any? = null, @JvmField val size: FloatArray? = null,
               /** An SVG image's (`<img>`, a CSS background) outer svg background color (ARGB, 0: none), painted over its
                *  whole viewport as the root element's background covers the canvas (CSS Backgrounds 3 §2.11.2); an
                *  inline svg's box paints its own. */
               @JvmField val background: Int = 0) {
    /** Outer user space → a viewport of `width` × `height` CSS px. */
    fun transform(width: Float, height: Float): Matrix =
        viewBox?.let { NNSVGGeometry.viewBoxTransform(it, preserveAspectRatio, RectF(0f, 0f, width, height)) } ?: Matrix()

    /** The element painted at (`x`, `y`) of a viewport of `width` × `height` CSS px, in a drawing built with
     *  `recordsElements`: the topmost shape whose fill (inside its outline, by its fill rule) or stroke (within its width)
     *  is there, inside its clip paths (masks and opacity do not change hit testing), text by its glyphs' box; null over
     *  nothing. The target is the nearest node with an element: a `<use>` for the shapes of its instance. Tested in
     *  device-sized units (`scale` px per CSS px): Region is integral. */
    fun elementAt(x: Float, y: Float, width: Float, height: Float, scale: Float): dev.nextnative.dom.NNElement? {
        val px = Math.round(x * scale)
        val py = Math.round(y * scale)
        val all = android.graphics.Region(px - 1, py - 1, px + 2, py + 2)
        fun contains(path: Path, m: Matrix): Boolean {
            val p = Path(path).apply { transform(m) }
            return android.graphics.Region().apply { setPath(p, all) }.contains(px, py)
        }
        var found: dev.nextnative.dom.NNElement? = null
        fun hit(n: NNSVGNode, outer: Matrix): Boolean {
            val m = Matrix(outer)
            n.transform?.let { m.preConcat(it) } // the node's user space → device units
            for (c in n.clips) if (!contains(c, m)) return false
            for (i in n.children.indices.reversed()) {
                if (hit(n.children[i], m)) { if (found == null) found = n.element; return true }
            }
            val s = n.shape ?: return false
            val inside = when {
                s.hitBox -> (s.hitFill || s.hitStroke) && RectF().also { b -> Path(s.path).apply { transform(m) }.computeBounds(b, true) }
                    .contains(px.toFloat(), py.toFloat())
                s.hitFill && contains(s.path, m) -> true
                s.hitStroke && s.lineWidth > 0f -> {
                    val outline = Path()
                    Paint().apply { style = Paint.Style.STROKE; strokeWidth = s.lineWidth; strokeCap = s.cap; strokeJoin = s.join
                        strokeMiter = s.miterLimit }.getFillPath(s.path, outline)
                    contains(outline, m)
                }
                else -> false
            }
            if (inside) found = n.element
            return inside
        }
        val m = transform(width, height).apply { postScale(scale, scale) }
        return if (hit(root, m)) found else null
    }

    /** The resolution (of `density`) a bitmap of the drawing takes: at most 16 M pixels, and σ 16 pixels of it when the
     *  drawing is one blurred layer and nothing else (NNSVGFilterEngine.softScale) whose filter region covers the viewport
     *  (its edge cuts the blur sharply: such a bitmap would smear it). iOS: NNSVGRenderer.image, softScale. */
    fun rasterScale(width: Float, height: Float, density: Float): Float {
        val px = width * height * density * density
        val scale = if (px > 16_000_000f) sqrt(16_000_000f / px) else 1f
        if (background != 0) return scale
        val t = transform(width, height)
        var n = root
        while (true) {
            n.transform?.let { t.preConcat(it) }
            if (n.shape != null && n.filters.isEmpty() || n.picture != null || n.clips.isNotEmpty() || n.mask != null) return scale
            if (n.filters.isNotEmpty()) {
                val v = FloatArray(9).also { t.getValues(it) }
                val d = density * scale
                val soft = 2 * NNSVGFilterEngine.softScale(n.filters,
                    kotlin.math.hypot(v[Matrix.MSCALE_X], v[Matrix.MSKEW_Y]) * d, kotlin.math.hypot(v[Matrix.MSKEW_X], v[Matrix.MSCALE_Y]) * d)
                val user = Matrix()
                if (soft >= 1f || !t.invert(user)) return scale
                val r = n.filters[0].region
                val c = floatArrayOf(0f, 0f, width, 0f, 0f, height, width, height).also { user.mapPoints(it) } // the viewport's corners in the node's user space
                val covers = (0 until 4).all { c[it * 2] in r.left - 0.01f..r.right + 0.01f && c[it * 2 + 1] in r.top - 0.01f..r.bottom + 0.01f }
                return if (covers) scale * soft else scale
            }
            n = n.children.singleOrNull() ?: return scale
        }
    }

    /** Draws into the rectangle at `left`, `top` of `width` × `height` (CSS px scaled by the canvas). Main or nn-core.
     *  `clip`: the axes cut at the rectangle (1 x, 2 y): an inline svg's `overflow` (UA hidden: both; `visible` none;
     *  `visible` with `clip` on the other axis: that one, CSS Overflow 3 §3.1). iOS: NNInlineSVGView.openAxis. */
    /** The latest end of its dash tracks (null: none): drawn live, at each frame's time, until then (render/NNBoxView). */
    val dashEnd: Double? by lazy { root.dashEnd }

    /** `time`: the frame's on the animation clock (dom/NNLayoutAnimations.now), for the dash tracks (NaN: their styles'). */
    fun draw(canvas: Canvas, left: Float, top: Float, width: Float, height: Float, clip: Int = 3, time: Double = Double.NaN) {
        if (width <= 0 || height <= 0) return
        canvas.save()
        canvas.translate(left, top)
        val far = 1e6f
        if (clip != 0) canvas.clipRect(if (clip and 1 != 0) 0f else -far, if (clip and 2 != 0) 0f else -far,
            if (clip and 1 != 0) width else far, if (clip and 2 != 0) height else far)
        if (background != 0) canvas.drawColor(background)
        val renderer = NNSVGRenderer(canvas) // the viewport's matrix: before the viewBox's
        renderer.time = time
        canvas.concat(transform(width, height))
        renderer.node(root)
        canvas.restore()
    }
}

/** Identity key per immutable node and resolution. A concurrent draw may replace the hint on the
 *  node, but cannot change another draw's key. Evicted images can still be in HWUI display lists. */
internal class NNSVGFilterLayer(val w: Int, val h: Int, val viewport: Matrix) {
    companion object {
        const val MAX_BYTES = 8 shl 20
        val cache = object : android.util.LruCache<NNSVGFilterLayer, Bitmap>(MAX_BYTES) {
            override fun sizeOf(key: NNSVGFilterLayer, value: Bitmap) = max(4096, value.allocationByteCount)
        }
    }
}

/** Draws nodes into one canvas (one per draw: its paints are its own). */
class NNSVGRenderer(private val canvas: Canvas, private val inTile: Boolean = false, viewportMatrix: Matrix? = null) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    /** The frame's time on the animation clock, for the shapes' dash tracks (NaN: their styles' phases). */
    @JvmField var time = Double.NaN
    /** A shape's dash phase at `time`. */
    private fun phase(s: NNSVGShape): Float {
        val t = s.dashTrack ?: return s.dashPhase
        val p = s.dashPhases ?: return s.dashPhase
        return if (time.isNaN()) s.dashPhase else t.phase(p, time) ?: s.dashPhase
    }
    /** Device ← outer viewport, for non-scaling strokes. */
    @Suppress("DEPRECATION")
    private val viewport: Matrix = viewportMatrix ?: Matrix().also { canvas.getMatrix(it) }

    fun node(n: NNSVGNode) {
        if (n.opacity <= 0f) return
        val save = canvas.save()
        n.transform?.let { canvas.concat(it) }
        for (c in n.clips) canvas.clipPath(c)
        val shape = n.shape
        val filtered = n.filters.isNotEmpty()
        val single = filtered || n.children.isEmpty() && shape != null && (shape.fill == null || shape.stroke == null) && shape.markers.isEmpty()
        val layered = n.opacity < 1f && !single
        val mask = n.mask
        if (mask != null) canvas.saveLayer(null, null)
        if (layered) canvas.saveLayerAlpha(null, (n.opacity * 255).toInt().coerceIn(0, 255))
        if (filtered) filtered(n)
        else {
            if (shape != null && n.picture == null) {
                if (n.shadows.isNotEmpty()) shadows(shape, n.shadows, if (layered) 1f else n.opacity)
                shape(shape, if (layered) 1f else n.opacity)
            }
            picture(n, if (layered) 1f else n.opacity)
            for (c in n.children) node(c)
        }
        if (layered) canvas.restore()
        if (mask != null) {
            // the mask's luminance (over black, so its alpha counts) as the alpha that keeps the content (DST_IN)
            // (an alpha mask: the content's alpha as it is)
            val p = Paint().apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN); if (!mask.alpha) colorFilter = LUMINANCE_TO_ALPHA }
            canvas.saveLayer(null, p)
            canvas.clipRect(mask.rect)
            if (!mask.alpha) canvas.drawColor(android.graphics.Color.BLACK)
            node(mask.content)
            canvas.restore()
            canvas.restore()
        }
        canvas.restoreToCount(save)
    }

    /** A filtered node (its transform and clips applied): its content drawn into a bitmap over the filters' regions at
     *  the canvas's resolution, the graphs run on it (NNSVGFilterEngine), the result drawn back with the node's opacity. */
    private fun filtered(n: NNSVGNode) {
        val grid = RectF()
        for (f in n.filters) { if (f.region.isEmpty) return; grid.union(f.region) }
        if (grid.isEmpty || !grid.width().isFinite() || !grid.height().isFinite() || grid.width() <= 0f || grid.height() <= 0f) return
        @Suppress("DEPRECATION")
        val ctm = Matrix().also { canvas.getMatrix(it) }
        val v = FloatArray(9).also { ctm.getValues(it) }
        var sx = max(kotlin.math.hypot(v[Matrix.MSCALE_X], v[Matrix.MSKEW_Y]), 0.01f)
        var sy = max(kotlin.math.hypot(v[Matrix.MSKEW_X], v[Matrix.MSCALE_Y]), 0.01f)
        val limit = 4_000_000f // pixels: larger regions run at a lower resolution
        val maxDim = 4096f
        if (grid.width() * sx > maxDim) sx = maxDim / grid.width()
        if (grid.height() * sy > maxDim) sy = maxDim / grid.height()
        val px = grid.width() * sx * grid.height() * sy
        if (px > limit) { val k = sqrt(limit / px); sx *= k; sy *= k }
        val soft = NNSVGFilterEngine.softScale(n.filters, sx, sy)
        sx *= soft; sy *= soft
        var w = ceil(min(grid.width() * sx, maxDim)).toInt().coerceAtMost(maxDim.toInt())
        var h = ceil(min(grid.height() * sy, maxDim)).toInt().coerceAtMost(maxDim.toInt())
        if (w <= 0 || h <= 0) return
        if (w.toLong() * h.toLong() > 4_000_000L) {
            val k = sqrt(4_000_000.0 / (w.toLong() * h.toLong()).toDouble())
            w = max(1, (w * k).toInt())
            h = max(1, (h * k).toInt())
        }
        sx = w / grid.width(); sy = h / grid.height()
        val base = Matrix().apply { setTranslate(-grid.left, -grid.top); postScale(sx, sy) }
        val inverse = Matrix().also { ctm.invert(it) }
        val innerViewport = Matrix(viewport).apply { postConcat(inverse); postConcat(base) }
        val p = Paint(Paint.FILTER_BITMAP_FLAG).apply { alpha = (n.opacity * 255).toInt().coerceIn(0, 255) }
        // Most drawings already have a whole-vector bitmap (NNVectorRaster or NNVectorAsync).
        // Admit a layer only on its second use, so a one-shot raster doesn't retain two images.
        // The viewport matters for non-scaling strokes even when the pixel dimensions match.
        var layer: NNSVGFilterLayer? = null
        if (!inTile && n.picture == null && time.isNaN() && w * h <= NNSVGFilterLayer.MAX_BYTES / 4 && n.dashEnd == null) {
            val last = n.filterLayer
            if (last != null && last.w == w && last.h == h && last.viewport == innerViewport) {
                NNSVGFilterLayer.cache.get(last)?.let {
                    canvas.drawBitmap(it, null, grid, p)
                    return
                }
                layer = last
            } else n.filterLayer = NNSVGFilterLayer(w, h, innerViewport)
        }
        fun render(draw: (NNSVGRenderer) -> Unit): NNSVGFilterImage {
            val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            val c = Canvas(bmp)
            c.concat(base)
            draw(NNSVGRenderer(c, inTile, innerViewport))
            val argb = IntArray(w * h)
            bmp.getPixels(argb, 0, w, 0, 0, w, h) // unpremultiplied
            bmp.recycle()
            val img = NNSVGFilterImage(w, h)
            for (i in argb.indices) {
                val p = argb[i]
                val a = (p ushr 24) / 255f
                img.px[i * 4] = ((p shr 16) and 0xFF) / 255f * a; img.px[i * 4 + 1] = ((p shr 8) and 0xFF) / 255f * a
                img.px[i * 4 + 2] = (p and 0xFF) / 255f * a; img.px[i * 4 + 3] = a
            }
            return img
        }
        var img = render { r -> if (n.picture == null) n.shape?.let { r.shape(it, 1f) }; r.picture(n, 1f); for (c in n.children) r.node(c) }
        val engine = NNSVGFilterEngine(grid, sx, sy, w, h) { node -> render { r -> r.node(node) } }
        for (f in n.filters) img = engine.run(f, img)
        val argb = IntArray(w * h)
        for (i in argb.indices) {
            val a = img.px[i * 4 + 3]
            if (a <= 0f) continue
            fun ch(k: Int) = (img.px[i * 4 + k] / a * 255 + 0.5f).toInt().coerceIn(0, 255)
            argb[i] = ((a * 255 + 0.5f).toInt().coerceIn(0, 255) shl 24) or (ch(0) shl 16) or (ch(1) shl 8) or ch(2)
        }
        val out = Bitmap.createBitmap(argb, w, h, Bitmap.Config.ARGB_8888)
        if (layer != null) NNSVGFilterLayer.cache.put(layer, out)
        canvas.drawBitmap(out, null, grid, p)
        if (layer == null) out.recycle()
    }

    /** A text run's text-shadows (NNSVGNode.shadows), the last at the bottom: per shadow, the run's fill and stroke
     *  geometry (dashes included) moved by the offset and drawn in the shadow's color whatever the paints' (as the HTML
     *  text's ShadowPaint passes), blurred by a mask filter (CSS blurs with σ = radius / 2: NNColors.skiaRadius; in
     *  user units, which the canvas's transform scales). NNSVGRender.swift shadows. */
    private fun shadows(s: NNSVGShape, list: List<NNSVGShadow>, alpha: Float) {
        for (i in list.indices.reversed()) {
            val sh = list[i]
            val color = if (alpha < 1f) (sh.argb and 0xFFFFFF) or (((sh.argb ushr 24) * alpha).toInt().coerceIn(0, 255) shl 24) else sh.argb
            val blur = if (sh.blur > 0f) android.graphics.BlurMaskFilter(NNColors.skiaRadius(sh.blur), android.graphics.BlurMaskFilter.Blur.NORMAL) else null
            val save = canvas.save()
            canvas.translate(sh.dx, sh.dy)
            if (s.fill != null) {
                paint.reset(); paint.isAntiAlias = true; paint.style = Paint.Style.FILL; paint.color = color; paint.maskFilter = blur
                canvas.drawPath(s.path, paint)
            }
            if (s.stroke != null && s.lineWidth > 0f) {
                paint.reset(); paint.isAntiAlias = true; paint.style = Paint.Style.STROKE; paint.strokeWidth = s.lineWidth
                paint.strokeCap = s.cap; paint.strokeJoin = s.join; paint.strokeMiter = s.miterLimit
                s.dashes?.let { paint.pathEffect = DashPathEffect(it, phase(s)) }
                paint.color = color; paint.maskFilter = blur
                canvas.drawPath(s.path, paint)
            }
            canvas.restoreToCount(save)
        }
    }

    /** A node's bitmap in its rect (user space). */
    private fun picture(n: NNSVGNode, alpha: Float) {
        val b = n.picture ?: return
        val r = n.pictureRect ?: return
        // (isFilterBitmap set, not left out of the flags: Paint(flags) adds FILTER_BITMAP_FLAG to any flags since API 28)
        canvas.drawBitmap(b, null, r, Paint().apply { isFilterBitmap = !n.nearest; this.alpha = (alpha * 255).toInt().coerceIn(0, 255) })
    }

    private fun shape(s: NNSVGShape, alpha: Float) {
        for (k in s.order) when (k) {
            0 -> fill(s, alpha)
            1 -> stroke(s, alpha)
            else -> {
                // markers of a non-scaling stroke: the user space's scale taken out about each vertex
                var k = 1f
                if (s.nonScalingStroke && !inTile) {
                    @Suppress("DEPRECATION")
                    val u = Matrix().also { canvas.getMatrix(it) }
                    u.postConcat(Matrix().also { viewport.invert(it) })
                    val v = FloatArray(9).also { u.getValues(it) }
                    k = sqrt(abs(v[Matrix.MSCALE_X] * v[Matrix.MSCALE_Y] - v[Matrix.MSKEW_X] * v[Matrix.MSKEW_Y]))
                }
                for (m in s.markers) {
                    val a = m.markerAnchor
                    if (a == null || k <= 0f || k == 1f) { node(m); continue }
                    val save = canvas.save()
                    canvas.scale(1 / k, 1 / k, a.x, a.y)
                    node(m)
                    canvas.restoreToCount(save)
                }
            }
        }
    }

    private fun fill(s: NNSVGShape, alpha: Float) {
        val f = s.fill ?: return
        paint.reset()
        paint.isAntiAlias = true
        paint.style = Paint.Style.FILL
        if (!setPaint(f, alpha, s.path)) return
        canvas.drawPath(s.path, paint)
    }

    private fun stroke(s: NNSVGShape, alpha: Float) {
        val f = s.stroke ?: return
        if (s.lineWidth <= 0f) return
        paint.reset()
        paint.isAntiAlias = true
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = s.lineWidth
        paint.strokeCap = s.cap
        paint.strokeJoin = s.join
        paint.strokeMiter = s.miterLimit
        s.dashes?.let { paint.pathEffect = DashPathEffect(it, phase(s)) }
        var path = s.path
        val save = canvas.save()
        var toViewport: Matrix? = null
        if (s.nonScalingStroke && !inTile) { // the outline in the viewport's units, stroked there
            @Suppress("DEPRECATION")
            val ctm = Matrix().also { canvas.getMatrix(it) }
            val inverse = Matrix().also { viewport.invert(it) }
            toViewport = Matrix(ctm).apply { postConcat(inverse) }
            path = Path(s.path).apply { transform(toViewport) }
        }
        if (setPaint(f, alpha, path)) { // (in the user space: a pattern's tile resolution)
            toViewport?.let { tv ->
                canvas.concat(Matrix().also { tv.invert(it) })
                // (a non-scaling stroke's gradient or pattern stays in the user space, its units: Chrome)
                paint.shader?.let { sh -> sh.setLocalMatrix(Matrix().also { sh.getLocalMatrix(it); it.postConcat(tv) }) }
            }
            canvas.drawPath(path, paint)
        }
        canvas.restoreToCount(save)
    }

    /** Sets the paint's color or shader; false when it paints nothing. */
    private fun setPaint(p: NNSVGPaint, alpha: Float, path: Path): Boolean {
        when (p) {
            is NNSVGPaint.Solid -> {
                paint.color = p.argb
                if (alpha < 1f) paint.alpha = (paint.alpha * alpha).toInt()
            }
            is NNSVGPaint.Gradient -> {
                paint.shader = gradient(p.g) ?: return false
                if (alpha < 1f) paint.alpha = (255 * alpha).toInt()
            }
            is NNSVGPaint.Pattern -> {
                paint.shader = pattern(p.p) ?: return false
                val a = alpha * p.p.opacity
                if (a < 1f) paint.alpha = (255 * a).toInt()
            }
        }
        return true
    }

    private fun gradient(g: NNSVGGradient): Shader? {
        val mode = when (g.spread) { "reflect" -> Shader.TileMode.MIRROR; "repeat" -> Shader.TileMode.REPEAT; else -> Shader.TileMode.CLAMP }
        val shader: Shader = if (g.radial) {
            if (android.os.Build.VERSION.SDK_INT >= 31 && (g.fx != g.cx || g.fy != g.cy || g.fr > 0f)) {
                RadialGradient(g.fx, g.fy, g.fr, g.cx, g.cy, g.r, toLongColors(g.colors), g.offsets, mode)
            } else {
                RadialGradient(g.cx, g.cy, g.r, g.colors, g.offsets, mode)
            }
        } else {
            LinearGradient(g.x1, g.y1, g.x2, g.y2, g.colors, g.offsets, mode)
        }
        shader.setLocalMatrix(g.transform)
        return shader
    }

    private fun toLongColors(c: IntArray): LongArray = LongArray(c.size) { android.graphics.Color.pack(c[it]) }

    /** A repeating shader of the tile drawn at the canvas's current scale (crisp on screen). */
    private fun pattern(p: NNSVGPattern): Shader? {
        @Suppress("DEPRECATION")
        val ctm = Matrix().also { canvas.getMatrix(it) }.apply { preConcat(p.transform) }
        val v = FloatArray(9).also { ctm.getValues(it) }
        val scale = sqrt(abs(v[0] * v[4] - v[1] * v[3])).coerceIn(0.01f, 8f)
        val w = ceil(p.width * scale).toInt()
        val h = ceil(p.height * scale).toInt()
        if (w <= 0 || h <= 0 || w.toLong() * h > 4_000_000) return null
        val tile = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val c = Canvas(tile)
        c.scale(w / p.width, h / p.height)
        NNSVGRenderer(c, inTile = true).node(p.content)
        val shader = BitmapShader(tile, Shader.TileMode.REPEAT, Shader.TileMode.REPEAT)
        shader.setLocalMatrix(Matrix().apply { setScale(p.width / w, p.height / h); postConcat(p.transform) })
        return shader
    }

    companion object {
        /** Alpha = luminance (sRGB coefficients, as browsers mask), color black. */
        internal val LUMINANCE_TO_ALPHA = ColorMatrixColorFilter(ColorMatrix(floatArrayOf(
            0f, 0f, 0f, 0f, 0f,
            0f, 0f, 0f, 0f, 0f,
            0f, 0f, 0f, 0f, 0f,
            0.2125f, 0.7154f, 0.0721f, 0f, 0f)))
    }
}

/** Vector drawings rasterized once per (drawing, pixel size) on nn-core: static icons and SVG images cost a bitmap
 *  draw per frame instead of path rendering (the Next.js wordmark's paths took 16 ms of the first frame's GPU commands
 *  on the emulator), as browsers keep rasterized SVG images. Repeated icons (a list's "+" in every row) share one
 *  bitmap. Not for large drawings (they keep their paths). The cache keeps at most MAX_BYTES of bitmaps, least recently
 *  used first out (130 distinct gradient cards of 380 × 260 once held ~460 MB with a count bound); bitmaps on screen
 *  stay alive through their views. */
object NNVectorRaster {
    private const val MAX_PIXELS = 1_000_000
    private const val MAX_BYTES = 24L shl 20
    private data class Key(val drawing: Any, val w: Int, val h: Int)
    private val cache = LinkedHashMap<Key, Bitmap>(32, 0.75f, true)
    private var bytes = 0L

    // A changed inline drawing is usually transient, but toggles and loops can reuse the
    // same pictures. Admit a revision on its second sighting without retaining its DOM
    // signature while we wait. A collision only changes admission, never cache identity.
    private val recent = IntArray(4096)
    fun repeated(drawing: Any, w: Int, h: Int): Boolean {
        val hash = Key(drawing, w, h).hashCode()
        val slot = (hash xor (hash ushr 16)) and (recent.size - 1)
        if (recent[slot] == hash) return true
        recent[slot] = hash
        return false
    }

    /** The bitmap of the drawing with `key` at `w` × `h` px, if it was rasterized: then it need not be built. */
    fun cached(key: Any, w: Int, h: Int): Bitmap? = cache[Key(key, w, h)]

    /** `w` × `h` px at `density` px per CSS px. */
    fun raster(v: NNVector, w: Int, h: Int, density: Float): Bitmap? {
        val drawing = v.key ?: return null
        if (w <= 0 || h <= 0 || w.toLong() * h > MAX_PIXELS) return null
        val key = Key(drawing, w, h)
        cache[key]?.let { return it }
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val c = Canvas(b)
        c.scale(density, density)
        v.draw(c, 0f, 0f, w / density, h / density)
        // (a HARDWARE copy made here, to upload off the first frame, slowed the launch on the emulator: kept software)
        b.prepareToDraw()
        cache[key] = b
        bytes += b.allocationByteCount
        val entries = cache.entries.iterator()
        while (bytes > MAX_BYTES && entries.hasNext()) {
            val e = entries.next()
            if (e.value === b) continue
            bytes -= e.value.allocationByteCount
            entries.remove()
        }
        return b
    }
}

/** Geometry shared by the builder and the drawing. */
object NNSVGGeometry {
    /** `viewBox` + `preserveAspectRatio` (`xMidYMid meet` by default, `none`, `xMinYMax slice`…) into a viewport. */
    fun viewBoxTransform(vb: RectF, par: String?, vp: RectF): Matrix {
        val m = Matrix()
        if (vb.width() <= 0 || vb.height() <= 0) return m
        val words = (par ?: "").split(' ').filter { it.isNotEmpty() }.map { it.lowercase() }.filter { it != "defer" }
        val align = words.firstOrNull() ?: "xmidymid"
        var sx = vp.width() / vb.width()
        var sy = vp.height() / vb.height()
        var tx = vp.left - vb.left * sx
        var ty = vp.top - vb.top * sy
        if (align != "none") {
            val s = if (words.size > 1 && words[1] == "slice") max(sx, sy) else min(sx, sy)
            sx = s; sy = s
            tx = vp.left - vb.left * s
            ty = vp.top - vb.top * s
            if (align.startsWith("xmid")) tx += (vp.width() - vb.width() * s) / 2 else if (align.startsWith("xmax")) tx += vp.width() - vb.width() * s
            if (align.endsWith("ymid")) ty += (vp.height() - vb.height() * s) / 2 else if (align.endsWith("ymax")) ty += vp.height() - vb.height() * s
        }
        m.setValues(floatArrayOf(sx, 0f, tx, 0f, sy, ty, 0f, 0f, 1f))
        return m
    }
}

/** A path flattened into line pieces with their lengths: the point and direction at a distance along it (textPath), the
 *  twin of NNSVGPathMeasure in ios/Runtime/DOM/NNSVG.swift. Each contour (android.graphics.PathMeasure) is sampled every
 *  ≤ 1/32 of its length; moves between contours add no length. */
class NNSVGPathMeasure(path: Path) {
    private val xs = ArrayList<Float>()
    private val ys = ArrayList<Float>()
    private val starts = ArrayList<Float>() // per piece i: from point i to i + 1, its start distance; NaN: a move
    var length = 0f
        private set

    init {
        val pm = android.graphics.PathMeasure(path, false)
        val pos = FloatArray(2)
        do {
            val l = pm.length
            if (l <= 0f) continue
            val n = maxOf(32, kotlin.math.ceil(l / 2f).toInt().coerceAtMost(4096))
            if (xs.isNotEmpty()) starts.add(Float.NaN)
            for (i in 0..n) {
                pm.getPosTan(l * i / n, pos, null)
                if (i > 0) starts.add(length + l * (i - 1) / n)
                xs.add(pos[0]); ys.add(pos[1])
            }
            length += l
        } while (pm.nextContour())
    }

    /** The point at `distance` (0…length) and the path's direction there (radians): out[0], out[1], out[2]. */
    fun position(distance: Float, out: FloatArray): Boolean {
        if (starts.isEmpty() || distance < 0 || distance > length) return false
        var best = -1
        for (i in starts.indices) { val st = starts[i]; if (!st.isNaN() && st <= distance) best = i }
        if (best < 0) return false
        val ax = xs[best]; val ay = ys[best]; val bx = xs[best + 1]; val by = ys[best + 1]
        val l = kotlin.math.hypot(bx - ax, by - ay)
        val t = if (l > 0) ((distance - starts[best]) / l).coerceIn(0f, 1f) else 0f
        out[0] = ax + t * (bx - ax); out[1] = ay + t * (by - ay); out[2] = kotlin.math.atan2(by - ay, bx - ax)
        return true
    }
}

/** SVG path data → Path: M L H V C S Q T A Z (absolute and relative), implicit repeats, compact numbers; with
 *  [parseWithVertices], also the vertices markers sit on (the port of NNSVGPath in ios/Runtime/DOM/NNSVG.swift). */
object NNSVGPath {
    /** A vertex for markers: where it is and the direction of the path there (radians, bisecting at corners). */
    class Vertex(@JvmField val x: Float, @JvmField val y: Float, @JvmField val angle: Float)

    /** A drawn segment: its ends and its directions there; `move`: it starts a subpath; `close`: it is a closepath. */
    class Segment(val sx: Float, val sy: Float, val ex: Float, val ey: Float, val d0x: Float, val d0y: Float, val d1x: Float, val d1y: Float,
                  val move: Boolean, val close: Boolean)

    fun parse(d: String): Path = parse(d, null)

    fun parseWithVertices(d: String): Pair<Path, List<Vertex>> {
        val segments = ArrayList<Segment>()
        val p = parse(d, segments)
        return Pair(p, vertices(segments))
    }

    private fun parse(d: String, segments: ArrayList<Segment>?): Path {
        val p = Path()
        val sc = Scanner(d)
        var curX = 0f
        var curY = 0f
        var startX = 0f
        var startY = 0f
        var lastCubic: FloatArray? = null
        var lastQuad: FloatArray? = null
        var cmd = 'M'
        fun record(fx: Float, fy: Float, tx: Float, ty: Float, c1x: Float, c1y: Float, c2x: Float, c2y: Float, close: Boolean = false) {
            if (segments == null) return
            val starts = floatArrayOf(c1x - fx, c1y - fy, c2x - fx, c2y - fy, tx - fx, ty - fy)
            val ends = floatArrayOf(tx - c2x, ty - c2y, tx - c1x, ty - c1y, tx - fx, ty - fy)
            var d0x = 0f; var d0y = 0f; var d1x = 0f; var d1y = 0f
            for (i in 0 until 3) if (starts[2 * i] != 0f || starts[2 * i + 1] != 0f) { d0x = starts[2 * i]; d0y = starts[2 * i + 1]; break }
            for (i in 0 until 3) if (ends[2 * i] != 0f || ends[2 * i + 1] != 0f) { d1x = ends[2 * i]; d1y = ends[2 * i + 1]; break }
            segments.add(Segment(fx, fy, tx, ty, d0x, d0y, d1x, d1y, false, close))
        }
        loop@ while (true) {
            sc.skipSeparators()
            val c = sc.peek() ?: break
            if ((c in 'A'..'Z') || (c in 'a'..'z')) { cmd = c; sc.advance() }
            val rel = cmd.isLowerCase()
            fun pt(): FloatArray? {
                val x = sc.number() ?: return null
                val y = sc.number() ?: return null
                return if (rel) floatArrayOf(curX + x, curY + y) else floatArrayOf(x, y)
            }
            var cubic: FloatArray? = null
            var quad: FloatArray? = null
            when (cmd.lowercaseChar()) {
                'm' -> {
                    val q = pt() ?: break@loop
                    p.moveTo(q[0], q[1]); curX = q[0]; curY = q[1]; startX = curX; startY = curY
                    segments?.add(Segment(curX, curY, curX, curY, 0f, 0f, 0f, 0f, true, false))
                    cmd = if (rel) 'l' else 'L' // further pairs are implicit lineto
                }
                'l' -> { val q = pt() ?: break@loop; p.lineTo(q[0], q[1]); record(curX, curY, q[0], q[1], q[0], q[1], q[0], q[1]); curX = q[0]; curY = q[1] }
                'h' -> {
                    val x = sc.number() ?: break@loop
                    val nx = if (rel) curX + x else x
                    p.lineTo(nx, curY); record(curX, curY, nx, curY, nx, curY, nx, curY); curX = nx
                }
                'v' -> {
                    val y = sc.number() ?: break@loop
                    val ny = if (rel) curY + y else y
                    p.lineTo(curX, ny); record(curX, curY, curX, ny, curX, ny, curX, ny); curY = ny
                }
                'c' -> {
                    val c1 = pt() ?: break@loop
                    val c2 = pt() ?: break@loop
                    val e = pt() ?: break@loop
                    p.cubicTo(c1[0], c1[1], c2[0], c2[1], e[0], e[1]); record(curX, curY, e[0], e[1], c1[0], c1[1], c2[0], c2[1])
                    curX = e[0]; curY = e[1]; cubic = c2
                }
                's' -> {
                    val c1 = lastCubic?.let { floatArrayOf(2 * curX - it[0], 2 * curY - it[1]) } ?: floatArrayOf(curX, curY)
                    val c2 = pt() ?: break@loop
                    val e = pt() ?: break@loop
                    p.cubicTo(c1[0], c1[1], c2[0], c2[1], e[0], e[1]); record(curX, curY, e[0], e[1], c1[0], c1[1], c2[0], c2[1])
                    curX = e[0]; curY = e[1]; cubic = c2
                }
                'q' -> {
                    val c1 = pt() ?: break@loop
                    val e = pt() ?: break@loop
                    p.quadTo(c1[0], c1[1], e[0], e[1]); record(curX, curY, e[0], e[1], c1[0], c1[1], c1[0], c1[1])
                    curX = e[0]; curY = e[1]; quad = c1
                }
                't' -> {
                    val c1 = lastQuad?.let { floatArrayOf(2 * curX - it[0], 2 * curY - it[1]) } ?: floatArrayOf(curX, curY)
                    val e = pt() ?: break@loop
                    p.quadTo(c1[0], c1[1], e[0], e[1]); record(curX, curY, e[0], e[1], c1[0], c1[1], c1[0], c1[1])
                    curX = e[0]; curY = e[1]; quad = c1
                }
                'a' -> {
                    val rx = sc.number() ?: break@loop
                    val ry = sc.number() ?: break@loop
                    val rot = sc.number() ?: break@loop
                    val large = sc.flag() ?: break@loop
                    val sweep = sc.flag() ?: break@loop
                    val e = pt() ?: break@loop
                    val ends = arc(p, curX, curY, e[0], e[1], rx, ry, Math.toRadians(rot.toDouble()).toFloat(), large, sweep)
                    if (ends == null) record(curX, curY, e[0], e[1], e[0], e[1], curX, curY)
                    else record(curX, curY, e[0], e[1], ends[0], ends[1], ends[2], ends[3])
                    curX = e[0]; curY = e[1]
                }
                'z' -> { p.close(); record(curX, curY, startX, startY, startX, startY, curX, curY, close = true); curX = startX; curY = startY }
                else -> sc.advance()
            }
            lastCubic = cubic
            lastQuad = quad
        }
        return p
    }

    /** Marker vertices of the segments (SVG 2 §11.6.2): each subpath's start and every segment's end, oriented along the
     *  path, bisecting the incoming and outgoing directions at inner vertices and where a closed subpath meets itself. */
    fun vertices(segments: List<Segment>): List<Vertex> {
        val out = ArrayList<Vertex>()
        fun angle(x: Float, y: Float) = atan2(y, x)
        fun bisect(ax: Float, ay: Float, bx: Float, by: Float): Float {
            // the turn in [-π, π): a reversal (a 180° turn) bisects to the in direction turned -90° (Chrome); in
            // doubles, as Swift's CGFloat (a float π is above Math.PI)
            val a1 = kotlin.math.atan2(ay.toDouble(), ax.toDouble())
            var diff = kotlin.math.atan2(by.toDouble(), bx.toDouble()) - a1
            while (diff >= Math.PI) diff -= 2 * Math.PI
            while (diff < -Math.PI) diff += 2 * Math.PI
            return (a1 + diff / 2).toFloat()
        }
        var i = 0
        while (i < segments.size) {
            if (!segments[i].move) { i++; continue }
            val origin = segments[i]
            var j = i + 1
            val run = ArrayList<Segment>()
            while (j < segments.size && !segments[j].move) { run.add(segments[j]); j++ }
            if (run.isEmpty()) {
                out.add(Vertex(origin.sx, origin.sy, 0f))
            } else {
                val closed = run.last().close
                val first = run[0]
                val last = run[run.size - 1]
                out.add(Vertex(origin.sx, origin.sy, if (closed) bisect(last.d1x, last.d1y, first.d0x, first.d0y) else angle(first.d0x, first.d0y)))
                for (k in run.indices) {
                    val s = run[k]
                    if (k + 1 < run.size) out.add(Vertex(s.ex, s.ey, bisect(s.d1x, s.d1y, run[k + 1].d0x, run[k + 1].d0y)))
                    else out.add(Vertex(s.ex, s.ey, if (closed) bisect(s.d1x, s.d1y, first.d0x, first.d0y) else angle(s.d1x, s.d1y)))
                }
            }
            i = j
        }
        return out
    }

    /** Vertices of a polyline (polygon when `closed`); `points`: x, y pairs. */
    fun vertices(points: FloatArray, closed: Boolean): List<Vertex> {
        if (points.size < 2) return emptyList()
        val segments = ArrayList<Segment>()
        segments.add(Segment(points[0], points[1], points[0], points[1], 0f, 0f, 0f, 0f, true, false))
        var k = 2
        while (k + 1 < points.size) {
            val dx = points[k] - points[k - 2]
            val dy = points[k + 1] - points[k - 1]
            segments.add(Segment(points[k - 2], points[k - 1], points[k], points[k + 1], dx, dy, dx, dy, false, false))
            k += 2
        }
        if (closed) {
            val lx = points[k - 2]
            val ly = points[k - 1]
            val dx = points[0] - lx
            val dy = points[1] - ly
            segments.add(Segment(lx, ly, points[0], points[1], dx, dy, dx, dy, false, true))
        }
        return vertices(segments)
    }

    /** Elliptical arc (endpoint parameterization) → cubic béziers (SVG spec F.6.5/F.6.6); returns the first bézier's
     *  first control point and the last one's second (the arc's directions at its ends), null for a straight line. */
    fun arc(p: Path, x0: Float, y0: Float, x1: Float, y1: Float, rxIn: Float, ryIn: Float, phi: Float, large: Boolean, sweep: Boolean): FloatArray? {
        var rx = abs(rxIn)
        var ry = abs(ryIn)
        if (rx == 0f || ry == 0f || (x0 == x1 && y0 == y1)) { p.lineTo(x1, y1); return null }
        val cosP = cos(phi)
        val sinP = sin(phi)
        val dx = (x0 - x1) / 2
        val dy = (y0 - y1) / 2
        val px = cosP * dx + sinP * dy
        val py = -sinP * dx + cosP * dy
        val lambda = (px * px) / (rx * rx) + (py * py) / (ry * ry)
        if (lambda > 1) { rx *= sqrt(lambda); ry *= sqrt(lambda) }
        val num = rx * rx * ry * ry - rx * rx * py * py - ry * ry * px * px
        val den = rx * rx * py * py + ry * ry * px * px
        var coef = sqrt(maxOf(0f, num / den))
        if (large == sweep) coef = -coef
        val cx1 = coef * rx * py / ry
        val cy1 = -coef * ry * px / rx
        val cx = cosP * cx1 - sinP * cy1 + (x0 + x1) / 2
        val cy = sinP * cx1 + cosP * cy1 + (y0 + y1) / 2
        fun angle(ux: Float, uy: Float, vx: Float, vy: Float) = atan2(ux * vy - uy * vx, ux * vx + uy * vy)
        val t1 = angle(1f, 0f, (px - cx1) / rx, (py - cy1) / ry)
        var dt = angle((px - cx1) / rx, (py - cy1) / ry, (-px - cx1) / rx, (-py - cy1) / ry)
        if (!sweep && dt > 0) dt -= (2 * Math.PI).toFloat() else if (sweep && dt < 0) dt += (2 * Math.PI).toFloat()
        val segments = ceil(abs(dt) / (Math.PI / 2)).toInt().coerceAtLeast(1)
        val delta = dt / segments
        val k = 4f / 3f * tan(delta / 4)
        fun mapX(x: Float, y: Float) = cx + rx * x * cosP - ry * y * sinP
        fun mapY(x: Float, y: Float) = cy + rx * x * sinP + ry * y * cosP
        var t = t1
        val ends = FloatArray(4)
        for (i in 0 until segments) {
            val c1 = cos(t)
            val s1 = sin(t)
            val c2 = cos(t + delta)
            val s2 = sin(t + delta)
            val ax = mapX(c1 - k * s1, s1 + k * c1)
            val ay = mapY(c1 - k * s1, s1 + k * c1)
            val bx = mapX(c2 + k * s2, s2 - k * c2)
            val by = mapY(c2 + k * s2, s2 - k * c2)
            if (i == 0) { ends[0] = ax; ends[1] = ay }
            ends[2] = bx; ends[3] = by
            p.cubicTo(ax, ay, bx, by, mapX(c2, s2), mapY(c2, s2))
            t += delta
        }
        return ends
    }

    class Scanner(str: String) {
        val s = str
        var i = 0
        fun peek(): Char? = if (i < s.length) s[i] else null
        fun advance() { i++ }
        fun skipSeparators() { while (i < s.length && (s[i] == ' ' || s[i] == ',' || s[i] == '\n' || s[i] == '\t' || s[i] == '\r')) i++ }
        fun flag(): Boolean? {
            skipSeparators()
            if (i >= s.length || (s[i] != '0' && s[i] != '1')) return null
            return s[i++] == '1'
        }
        fun number(): Float? {
            skipSeparators()
            val st = i
            if (i < s.length && (s[i] == '-' || s[i] == '+')) i++
            var dot = false
            var digits = false
            while (i < s.length) {
                val c = s[i]
                if (c in '0'..'9') { digits = true; i++ }
                else if (c == '.' && !dot) { dot = true; i++ }
                else if ((c == 'e' || c == 'E') && digits && i + 1 < s.length && (s[i + 1] == '-' || s[i + 1] == '+' || s[i + 1] in '0'..'9')) {
                    i++
                    if (s[i] == '-' || s[i] == '+') i++
                    while (i < s.length && s[i] in '0'..'9') i++
                    break
                }
                else break
            }
            val v = if (digits) s.substring(st, i).toFloatOrNull() else null
            if (v == null) { i = st; return null }
            return v
        }
    }
}


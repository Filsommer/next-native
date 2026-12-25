// HTML boxes that reference SVG resources by url(#id), the twin of ios/Runtime/DOM/NNBoxView+SVGReferences.swift:
// `filter: url(#f)` (Filter Effects 1 §5), `clip-path: url(#c)` (CSS Masking 1 §3.1) and `mask: url(#m)` (§7.1). The
// references resolve through the SVG engine (NNSVGBuilder.box on nn-core at mount: the border box is the referencing
// element's bounding box, its user space CSS px from its corner), so a <filter>, <clipPath> or <mask> draws on a div as on
// SVG content.
//
// clip-path and mask: their coverage drawn once per size into a bitmap (main, at the view's density), composited over the
// box's drawing with DST_IN, so the content stays live; clip paths also bound hit testing. filter: the box's drawing is
// recorded into a Picture on main whenever the view draws for another reason than a new result (its own invalidation, a
// descendant's: onDescendantInvalidated; one in the same frame as a result too), played into a bitmap and run through the filter graphs on a worker thread (NNSVGFilterEngine), and the
// picture is drawn in place of the box's drawing. Until the first result the box draws nothing (never the unfiltered
// painting); later results replace the previous one when they are ready (no flicker).

package dev.nextnative.render

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Picture
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import android.graphics.Region
import android.os.Handler
import android.os.Looper
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNInlineSVG
import dev.nextnative.dom.NNSVG
import dev.nextnative.style.NNColorMatrix
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.sqrt

/** What an HTML box's url() references depend on: the style values that name them and the referenced elements'
 *  drawings (NNInlineSVG signatures; a missing element too). Compared by value. */
data class NNSVGRefKey(val values: List<NNStyleValue?>, val targets: List<NNInlineSVG.Signature?>, val ids: List<String>) {
    val filters: Boolean get() = values[0] != null

    companion object {
        /** The key of a style's references; null when it names none (nn-core). */
        fun of(s: NNComputedStyle, filesLoaded: Int, lookup: (String) -> NNElement?): NNSVGRefKey? {
            val ids = ArrayList<String>()
            val filter = s[NNProp.filter]
            var filterValue: NNStyleValue? = null
            val list = filter.list
            // a list of url()s alone: mixed with CSS filter functions it stays as before (the functions drawn by the box,
            // the url()s not: their order and Chrome's tainting by a currentColor drop-shadow are not modelled)
            if (list != null && list.isNotEmpty() && list.all { (it.list?.firstOrNull() as? NNStyleValue.Keyword)?.value == "url" }) {
                filterValue = filter
                for (f in list) {
                    val p = f.list ?: continue
                    if ((p.firstOrNull() as? NNStyleValue.Keyword)?.value != "url") continue
                    (p.getOrNull(1) as? NNStyleValue.Keyword)?.value?.let { NNSVG.referencedID(it) }?.let { ids.add(it) }
                }
            }
            val clip = s[NNProp.clipPath]
            val mask = s[NNProp.mask]
            for (v in arrayOf(clip, mask)) if (v is NNStyleValue.Keyword && v.value.startsWith("url(")) NNSVG.referencedID(v.value)?.let { ids.add(it) }
            // SVG <mask>es among the mask layers (`mask-image: url(#a), url(b.png)`: NNBox.maskGeometry)
            var layers: NNStyleValue? = null
            for (v in s[NNProp.maskImage].list.orEmpty()) {
                val u = ((v as? NNStyleValue.Obj)?.members?.takeIf { it["type"]?.keyword == "url" }?.get("url"))?.keyword ?: continue
                if (u.startsWith("#")) { ids.add(u.substring(1)); layers = s[NNProp.maskImage] }
            }
            if (ids.isEmpty()) return null
            // a reference to another file (`url(f.svg#a)`): the files read so far count (mounted again when one arrives)
            val external = (list.orEmpty().mapNotNull { (it.list?.getOrNull(1) as? NNStyleValue.Keyword)?.value } + listOf(clip, mask).mapNotNull { (it as? NNStyleValue.Keyword)?.value })
                .any { NNSVG.reference(it)?.first != null }
            val targets = ids.map { id -> lookup(id)?.let { NNInlineSVG.signature(it, NNColorMatrix.identity, filesLoaded, lookup) } }
            return NNSVGRefKey(listOf(filterValue, clip, mask, if (external) NNStyleValue.Num(filesLoaded.toDouble()) else null, layers), targets, ids)
        }
    }
}

/** The references of a box built for its size (nn-core, mount): the node NNSVGBuilder.box gives, immutable after. */
class NNSVGBoxEffects(@JvmField val node: NNSVGNode?, @JvmField val width: Float, @JvmField val height: Float, @JvmField val key: NNSVGRefKey) {
    companion object {
        fun build(doc: NNDocument, key: NNSVGRefKey, s: NNComputedStyle, width: Float, height: Float): NNSVGBoxEffects {
            // the builder's root only holds ids: the first element referenced, else an empty one (references to other files)
            val root = key.ids.firstNotNullOfOrNull { doc.svgElement(it) } ?: NNElement(0, "g", emptyMap(), null)
            val node = NNInlineSVG.builder(root, doc, NNColorMatrix.identity).box(s, width, height)
            return NNSVGBoxEffects(node, width, height, key)
        }
    }
}

/** A box view's drawing under its url() references (main). */
class NNSVGBoxDrawer(private val view: android.view.View) {
    var effects: NNSVGBoxEffects? = null
        set(v) {
            if (v === field) return
            if (v?.key == field?.key && v?.width == field?.width && v?.height == field?.height) return // a move: the same drawing
            field = v
            coverage = null
            view.invalidate()
        }
    private var coverage: Bitmap? = null
    private var coverageRect: RectF? = null
    private var coverageDensity = 0f
    private val dstIn = Paint(Paint.FILTER_BITMAP_FLAG).apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_IN) }
    private val bitmapPaint = Paint(Paint.FILTER_BITMAP_FLAG)
    /** The filtered picture (device px) and where it goes (CSS px, box coordinates), and whether the drawing changed since. */
    private var result: Bitmap? = null
    private var resultRect: RectF? = null
    /** The view draws because a result arrived and nothing changed since the drawing was recorded (`dirty`: invalidated
     *  since, by the box itself or a descendant): a change in the same frame as a result, before or after it, is recorded. */
    private var showingResult = false
    private var dirty = false
    private var arriving = false
    @Volatile private var generation = 0

    /** The box's drawing was invalidated (NNBoxView.invalidate, a descendant's through contentChanged): recorded again. */
    fun invalidated() { if (!arriving) { showingResult = false; dirty = true } }

    /** A descendant's drawing changed: the box draws (and the filter runs) again. */
    fun contentChanged() {
        if (effects?.node?.filters?.isNotEmpty() == true) view.invalidate()
    }

    /** Inside the url() clip paths (`x`, `y`: device px, the view's coordinates); masks do not change hit testing. */
    fun contains(x: Float, y: Float, density: Float): Boolean {
        val clips = effects?.node?.clips ?: return true
        val px = Math.round(x / density * 4)
        val py = Math.round(y / density * 4)
        val all = Region(px - 1, py - 1, px + 2, py + 2)
        val m = android.graphics.Matrix().apply { setScale(4f, 4f) } // Region is integral: quarter CSS px
        return clips.all { c -> Region().apply { setPath(Path(c).apply { transform(m) }, all) }.contains(px, py) }
    }

    /** Draws the box (`content`: its own drawing) filtered, clipped and masked; `density`: px per CSS px. */
    fun draw(canvas: Canvas, density: Float, content: (Canvas) -> Unit) {
        val e = effects
        val n = e?.node
        if (n == null) { content(canvas); return }
        val masked = n.clips.isNotEmpty() || n.mask != null
        val save = if (masked) canvas.saveLayer(null, null) else -1
        if (n.filters.isNotEmpty()) drawFiltered(canvas, e, n, density, content) else content(canvas)
        if (masked) {
            coverage(e, n, density)?.let { b -> canvas.drawBitmap(b, null, RectF(coverageRect).apply { scale(density) }, dstIn) }
                ?: canvas.drawColor(0, PorterDuff.Mode.CLEAR)
            canvas.restoreToCount(save)
        }
    }

    private fun RectF.scale(k: Float) { left *= k; top *= k; right *= k; bottom *= k }

    /** How much the view's ancestors (and it) scale it on screen: the larger axis of a unit square mapped there, 1…8. */
    private fun onScreenScale(): Float {
        val m = android.graphics.Matrix()
        var v: android.view.View? = view
        while (v != null) { if (!v.matrix.isIdentity) m.postConcat(v.matrix); v = v.parent as? android.view.View }
        if (m.isIdentity) return 1f
        val r = RectF(0f, 0f, 1f, 1f).also { m.mapRect(it) }
        return max(r.width(), r.height()).coerceIn(1f, 8f)
    }

    /** The clip/mask coverage over everything the box may paint (the mask region within the clip paths' box), once per size. */
    private fun coverage(e: NNSVGBoxEffects, n: NNSVGNode, density: Float): Bitmap? {
        if (coverage != null && coverageDensity == density) return coverage
        coverageDensity = density
        var extent: RectF? = n.mask?.rect?.let { RectF(it) }
        if (n.clips.isNotEmpty()) {
            val b = RectF()
            var any = false
            for (c in n.clips) { val r = RectF(); c.computeBounds(r, true); if (any) b.union(r) else { b.set(r); any = true } }
            extent = if (extent == null) b else if (extent.intersect(b)) extent else RectF()
        }
        val x = extent ?: RectF(0f, 0f, e.width, e.height)
        coverageRect = x
        // at most 16 M px (64 MB; iOS's limit too): a taller coverage is drawn at a lower scale, stretched when composited
        val area = x.width() * x.height()
        val k = if (area * density * density > 16_000_000f) sqrt(16_000_000f / area) else density
        val w = Math.ceil((x.width() * k).toDouble()).toInt()
        val h = Math.ceil((x.height() * k).toDouble()).toInt()
        if (w <= 0 || h <= 0 || w.toLong() * h > 16_100_000L) { coverage = null; return null }
        val node = NNSVGNode(NNSVGShape(Path().apply { addRect(x, Path.Direction.CW) }).apply { fill = NNSVGPaint.Solid(-1) })
        node.clips = n.clips; node.mask = n.mask
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val c = Canvas(b)
        c.scale(k, k)
        c.translate(-x.left, -x.top)
        NNSVGRenderer(c).node(node)
        coverage = b
        return b
    }

    private fun drawFiltered(canvas: Canvas, e: NNSVGBoxEffects, n: NNSVGNode, density: Float, content: (Canvas) -> Unit) {
        val grid = RectF()
        var any = false
        for (f in n.filters) { if (f.region.isEmpty) return; if (any) grid.union(f.region) else { grid.set(f.region); any = true } } // an empty region: not drawn
        if (!any || grid.isEmpty) return
        if (!showingResult) {
            // at the box's scale on screen (a scaled ancestor magnifies the picture: WPT filter-scaling-001), at most 8×
            var scale = density * onScreenScale()
            val limit = 4_000_000f
            if (grid.width() * grid.height() * scale * scale > limit) {
                // a region far larger than the box (`width="999999"`): only the box and the window's visible part of it
                // (Filter Effects 1 §5 lets the region be clipped to the visible area), not a picture too coarse to show
                val at = IntArray(2).also { view.getLocationInWindow(it) }
                val root = view.rootView
                val shown = RectF(-at[0] / density, -at[1] / density, (root.width - at[0]) / density, (root.height - at[1]) / density)
                shown.union(0f, 0f, view.width / density, view.height / density)
                if (shown.intersect(grid)) {
                    grid.set(shown)
                    for (f in n.filters) f.region.intersect(shown) // (the filter engine's buffer)
                }
            }
            if (grid.width() * grid.height() * scale * scale > limit) scale = sqrt(limit / (grid.width() * grid.height()))
            val w = Math.ceil((grid.width() * scale).toDouble()).toInt()
            val h = Math.ceil((grid.height() * scale).toDouble()).toInt()
            if (w > 0 && h > 0) {
                // the box's drawing recorded over the grid (device px of the grid at `scale`)
                val picture = Picture()
                val pc = picture.beginRecording(w, h)
                pc.scale(scale / density, scale / density)
                pc.translate(-grid.left * density, -grid.top * density)
                dirty = false
                recording = true // a Picture takes the hardware bitmaps of images (NNBoxView.paintSelf)
                try { content(pc) } finally { recording = false }
                picture.endRecording()
                val gen = ++generation
                val g = RectF(grid)
                worker.execute {
                    if (gen != generation) return@execute // a newer drawing is queued
                    val image = run(picture, n, g, w, h, scale)
                    main.post {
                        if (gen != generation || effects !== e) { image?.recycle(); return@post }
                        result = image // (the previous one may still be in a display list: not recycled)
                        resultRect = g
                        showingResult = !dirty
                        arriving = true
                        try { view.invalidate() } finally { arriving = false }
                    }
                }
            }
        }
        showingResult = false
        val r = result ?: return
        val rect = resultRect ?: return
        canvas.drawBitmap(r, null, RectF(rect).apply { scale(density) }, bitmapPaint)
    }

    companion object {
        internal val main = Handler(Looper.getMainLooper())
        internal val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "nn-svg-filter").apply { isDaemon = true } }
        /** A box's drawing is being recorded into a filter's Picture (main): its canvas is not hardware accelerated but
         *  takes hardware bitmaps (the picture is played on the GPU: run). */
        @JvmField var recording = false

        /** `run` for an inline box's url() filter (text/NNTextLayout.kt Laid.drawSvgFiltered), on the caller's thread. */
        internal fun filtered(picture: Picture, n: NNSVGNode, grid: RectF, w: Int, h: Int, scale: Float): Bitmap? = run(picture, n, grid, w, h, scale)

        /** The recorded drawing played into a bitmap (hardware bitmaps in it need the GPU: Bitmap.createBitmap(Picture)),
         *  as the picture of the node, whose graphs run over the grid (worker thread). */
        private fun run(picture: Picture, n: NNSVGNode, grid: RectF, w: Int, h: Int, scale: Float): Bitmap? = try {
            val played = try {
                Bitmap.createBitmap(picture, w, h, Bitmap.Config.ARGB_8888).let { b -> if (b.config == Bitmap.Config.HARDWARE) b.copy(Bitmap.Config.ARGB_8888, false).also { b.recycle() } else b }
            } catch (_: Throwable) {
                Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).also { Canvas(it).drawPicture(picture) }
            }
            val node = NNSVGNode().also { c ->
                c.filters = n.filters
                c.picture = played
                c.pictureRect = RectF(grid)
            }
            val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            val c = Canvas(out)
            c.scale(w / grid.width(), h / grid.height())
            c.translate(-grid.left, -grid.top)
            NNSVGRenderer(c).node(node)
            played.recycle()
            out
        } catch (_: Throwable) { null }
    }
}

/** A filtered inline svg too large for NNVectorRaster (> 1 M px, drawn by its view): rasterised on the filter worker once
 *  per drawing and size, the previous picture drawn until the new one is ready (the first appears when it is). */
class NNVectorAsync(private val view: android.view.View) {
    private var key: Triple<NNVector, Int, Int>? = null
    private var bitmap: Bitmap? = null
    @Volatile private var pending: Triple<NNVector, Int, Int>? = null
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)

    /** `left`, `top`, `w`, `h`: device px of the content box; `density`: px per CSS px. */
    fun draw(canvas: Canvas, v: NNVector, left: Float, top: Float, w: Float, h: Float, density: Float) {
        val pw = Math.round(w)
        val ph = Math.round(h)
        val want = Triple(v, pw, ph)
        if (key != want && pending != want && pw > 0 && ph > 0) {
            pending = want
            NNSVGBoxDrawer.worker.execute {
                if (pending != want) return@execute
                val b = try {
                    val k = v.rasterScale(pw / density, ph / density, density) // (a soft or very large one: smaller, stretched)
                    val bw = kotlin.math.ceil(pw * k).toInt(); val bh = kotlin.math.ceil(ph * k).toInt()
                    Bitmap.createBitmap(bw, bh, Bitmap.Config.ARGB_8888).also { b ->
                        val c = Canvas(b)
                        c.scale(density * bw / pw, density * bh / ph)
                        v.draw(c, 0f, 0f, pw / density, ph / density)
                    }
                } catch (_: Throwable) { null }
                NNSVGBoxDrawer.main.post {
                    if (pending != want) { b?.recycle(); return@post }
                    pending = null
                    bitmap = b // (the previous one may still be in a display list: not recycled)
                    key = want
                    view.invalidate()
                }
            }
        }
        val b = bitmap ?: return
        canvas.drawBitmap(b, null, RectF(left, top, left + w, top + h), paint)
    }
}

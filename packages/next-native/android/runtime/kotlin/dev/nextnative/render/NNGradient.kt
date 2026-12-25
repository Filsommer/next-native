// CSS linear/radial gradients (`background-image`), the port of NNGradient in ios/Runtime/DOM/NNBoxView+Effects.swift.
// Computed on nn-core at layout (positions depend on the box's size) into a shader description main turns into a
// LinearGradient or RadialGradient. OKLab interpolation (Tailwind's `in oklab`) is approximated with 8 stops per
// segment, which the shader interpolates linearly; color filters apply to the interpolated colors, like to pixels.

package dev.nextnative.render

import dev.nextnative.style.NNColor
import dev.nextnative.style.NNColorMatrix
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import dev.nextnative.style.mixed
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/** A gradient at one tile size, in px. Linear: (x0, y0) → (x1, y1). Radial: center (x0, y0), radius x1, y scale y1.
 *  Conic (`conic`): center (x0, y0), the turn starting `x1` degrees clockwise from the positive x axis. */
class NNGradientDraw(
    @JvmField val radial: Boolean,
    @JvmField val x0: Float,
    @JvmField val y0: Float,
    @JvmField val x1: Float,
    @JvmField val y1: Float,
    @JvmField val colors: IntArray,
    @JvmField val positions: FloatArray,
    @JvmField val conic: Boolean = false,
) {
    /** The gradient's shader (linear, radial, conic), in the tile's px. */
    fun shader(): android.graphics.Shader = when {
        conic -> android.graphics.SweepGradient(x0, y0, colors, positions).apply {
            setLocalMatrix(android.graphics.Matrix().apply { setRotate(x1, x0, y0) })
        }
        radial -> android.graphics.RadialGradient(x0, y0, kotlin.math.max(x1, 0.01f), colors, positions, android.graphics.Shader.TileMode.CLAMP).apply {
            if (y1 != 1f) setLocalMatrix(android.graphics.Matrix().apply { setScale(1f, y1, x0, y0) })
        }
        else -> android.graphics.LinearGradient(x0, y0, x1, y1, colors, positions, android.graphics.Shader.TileMode.CLAMP)
    }
}

/** A picture's natural dimensions (CSS Images 3 §4.1): any of a width, a height and a ratio (ratioW : ratioH, one side
 *  may be 0: a degenerate ratio, which draws nothing). A raster has all three, an SVG what its root gives (SVG 2 §8.2),
 *  a gradient none. Port of NNNaturalSize (ios/Runtime/DOM/NNBackgroundImage.swift). */
class NNNaturalSize(@JvmField val width: Float? = null, @JvmField val height: Float? = null,
                    @JvmField val ratioW: Float? = null, @JvmField val ratioH: Float? = null) {
    constructor(w: Float, h: Float) : this(w, h, w, h)

    private val hasRatio: Boolean get() = ratioW != null && ratioH != null && (ratioW > 0f || ratioH > 0f)

    /** Both dimensions. */
    val isSized: Boolean get() = width != null && height != null
    val isComplete: Boolean get() = isSized && ratioW != null && ratioH != null

    /** The largest (`cover`: smallest) size of the ratio that fits in (covers) `aw` × `ah`; the area without a ratio
     *  (Backgrounds 3 §3.9). */
    fun fitted(aw: Float, ah: Float, cover: Boolean = false): FloatArray {
        if (!hasRatio) return floatArrayOf(aw, ah)
        val rw = ratioW!!
        val rh = ratioH!!
        val wider = rw * ah > rh * aw
        return if (wider != cover) floatArrayOf(aw, if (rw > 0f) aw * rh / rw else 0f)
        else floatArrayOf(if (rh > 0f) ah * rw / rh else 0f, ah)
    }

    /** The default sizing algorithm (CSS Images 3 §5.3.1): a specified width and/or height (null: auto) against the
     *  default object size `aw` × `ah`. A missing side comes from the ratio, else the natural one, else the area's; with
     *  neither specified, the natural size (a missing side from the ratio, else the area's), else the ratio contained in
     *  the area, else the area. */
    fun concrete(w: Float?, h: Float?, aw: Float, ah: Float): FloatArray {
        val r = hasRatio
        fun heightFor(x: Float): Float? = if (!r) null else if (ratioW!! > 0f) x * ratioH!! / ratioW else 0f
        fun widthFor(y: Float): Float? = if (!r) null else if (ratioH!! > 0f) y * ratioW!! / ratioH else 0f
        return when {
            w != null && h != null -> floatArrayOf(w, h)
            w != null -> floatArrayOf(w, heightFor(w) ?: height ?: ah)
            h != null -> floatArrayOf(widthFor(h) ?: width ?: aw, h)
            width != null && height != null -> floatArrayOf(width, height)
            width != null -> floatArrayOf(width, heightFor(width) ?: ah)
            height != null -> floatArrayOf(widthFor(height) ?: aw, height)
            else -> fitted(aw, ah)
        }
    }
}

/** A `url()` background image read (NNDocument.backgroundImage): its source, natural dimensions in CSS px (NNNaturalSize:
 *  none, the positioning area like a gradient) and, for an SVG, the file the SVG engine draws (dom/NNSVG, on nn-core). */
class NNBackgroundSource(@JvmField val source: String, @JvmField val natural: NNNaturalSize, @JvmField val svg: dev.nextnative.dom.NNSVGFile?)

/** `background-image` at one box size (px), bottom layer first: per layer its gradient at the tile's size or its image
 *  (`url()`), the painting area it is clipped to (`clip`: l, t, r, b), the first tile's origin, the step between tiles
 *  and how many tiles per axis (NNBackgroundTile, the port of the iOS struct); NNBoxView draws each tile with the layer's
 *  shader. */
/** The properties of a set of image layers: the background's, or the mask's (Masking 1 §6: the same model, its
 *  positioning area the border box by default). Port of NNBackgroundImages.Props (iOS). */
class NNLayerProps(val image: NNProp, val size: NNProp, val position: NNProp, val repeat: NNProp, val origin: NNProp, val clip: NNProp,
                   val origin0: String) {
    companion object {
        val BACKGROUND = NNLayerProps(NNProp.backgroundImage, NNProp.backgroundSize, NNProp.backgroundPosition, NNProp.backgroundRepeat,
            NNProp.backgroundOrigin, NNProp.backgroundClip, "padding-box")
        val MASK = NNLayerProps(NNProp.maskImage, NNProp.maskSize, NNProp.maskPosition, NNProp.maskRepeat, NNProp.maskOrigin, NNProp.maskClip,
            "border-box")
        /** `list-style-image` (a list item's marker: dom/NNListMarker, laid out at the marker's size). */
        val LIST_STYLE_IMAGE = NNLayerProps(NNProp.listStyleImage, NNProp.backgroundSize, NNProp.backgroundPosition, NNProp.backgroundRepeat,
            NNProp.backgroundOrigin, NNProp.backgroundClip, "padding-box")
    }
}

class NNBackgroundDraw(@JvmField val layers: List<Layer>, /** `border-image` (render/NNBorderImage), null without one. */
                       @JvmField val borderImage: NNBorderImageDraw? = null,
                       /** The canvas's layers (NNBox.geometry): painted over the canvas, not clipped to the box. */
                       @JvmField val canvas: Boolean = false,
                       /** The canvas colour under the root's clip-path (NNDocument.rootClipsCanvas), ARGB; 0 without. */
                       @JvmField val canvasColor: Int = 0) {
    class Layer(@JvmField val gradient: NNGradientDraw?, @JvmField val clip: FloatArray, @JvmField val x: Float, @JvmField val y: Float,
                @JvmField val w: Float, @JvmField val h: Float, @JvmField val stepX: Float, @JvmField val stepY: Float,
                @JvmField val countX: Int, @JvmField val countY: Int, @JvmField val image: NNBackgroundSource? = null,
                /** An SVG image's tile, rasterized on nn-core (a raster file is decoded on main). */
                @JvmField val bitmap: android.graphics.Bitmap? = null,
                /** The layer's index in the CSS list (`background-blend-mode` and the mask's lists are by index). */
                @JvmField val index: Int = 0,
                /** `background-clip: border-area`: clipped to the borders' area too (NNBoxView.borderArea). */
                @JvmField val borderArea: Boolean = false,
                /** `background-attachment: fixed`: x, y and the tiles in the viewport's coordinates (NNBoxView.drawMovingLayer). */
                @JvmField val fixed: Boolean = false,
                /** Positioning area minus tile, and repeat periods (negative: no repeat, zero: space ignores position). */
                val slackX: Float = 0f, val slackY: Float = 0f, val periodX: Float = -1f, val periodY: Float = -1f)

    companion object {
        /** `w`, `h`: the box in px; `density`: px per CSS px. `image(url)`: a `url()` layer's image once it is read (null:
         *  not yet; the layer is left out until it is); `svg(image, w, h)`: an SVG image's tile of w × h px. */
        /** The background properties the canvas takes from the element it propagates from. */
        val CANVAS_PROPS = arrayOf(NNProp.backgroundImage, NNProp.backgroundSize, NNProp.backgroundPosition, NNProp.backgroundRepeat,
            NNProp.backgroundOrigin, NNProp.backgroundClip, NNProp.backgroundBlendMode, NNProp.backgroundAttachment)

        /** Whether some background layer is drawn. */
        fun paints(s: NNComputedStyle): Boolean = s[NNProp.backgroundImage].list?.any { it is NNStyleValue.Obj } == true

        /** Whether some background layer is `background-attachment: fixed`. */
        fun anyFixed(s: NNComputedStyle): Boolean = when (val a = s[NNProp.backgroundAttachment]) {
            is NNStyleValue.Lst -> a.items.any { it.keyword == "fixed" }
            is NNStyleValue.Keyword -> a.value == "fixed"
            else -> false
        }

        /** Whether background layer `i` is `background-attachment: fixed` (the converter's list, or an inline keyword). */
        fun isFixed(s: NNComputedStyle, i: Int): Boolean = when (val a = s[NNProp.backgroundAttachment]) {
            is NNStyleValue.Lst -> a.items.isNotEmpty() && a.items[i % a.items.size].keyword == "fixed"
            is NNStyleValue.Keyword -> a.value == "fixed"
            else -> false
        }

        /** Layer `i`'s `background-attachment` as CSSOM reads it (getComputedStyle: one value per image layer, the list
         *  repeated, as Chrome); `local` is held as `scroll`. */
        fun attachment(s: NNComputedStyle, i: Int): String = if (isFixed(s, i)) "fixed" else "scroll"

        private val transformWords = setOf("transform", "translate", "rotate", "scale")

        /** A transform on `el` or an ancestor (not the root: it moves its own fixed background along), or a `will-change`
         *  naming one: its fixed background layers are `scroll` (CSS Transforms 1 §6, as Chrome 157: a translateX(0) or a
         *  will-change: transform ancestor; a filter, perspective, opacity or paint containment keep them fixed). Port of
         *  NNBackgroundImages.transformed (iOS). */
        fun transformed(el: dev.nextnative.dom.NNElement?): Boolean {
            var e = el
            while (e != null && e.parent != null) {
                val s = e.style ?: break
                if (!NNTransform.isIdentity(s)) return true
                val w = s[NNProp.willChange].keyword
                if (w != null && w != "auto" && w.split(' ').any { it in transformWords }) return true
                e = e.parent
            }
            return false
        }

        /** `canvas`: the canvas's layers, painted over this rect (CSS px, the box's coordinates; NNBox.geometry).
         *  `viewport`: the viewport's size (CSS px), what a fixed background layer is laid against. */
        fun of(s: NNComputedStyle, w: Float, h: Float, density: Float, image: (String) -> NNBackgroundSource? = { null },
               props: NNLayerProps = NNLayerProps.BACKGROUND, canvas: FloatArray? = null, viewport: FloatArray? = null,
               svg: (NNBackgroundSource, Int, Int) -> android.graphics.Bitmap? = { _, _, _ -> null }): NNBackgroundDraw? {
            val images = s[props.image].list ?: return null
            // (the canvas's layers tile from an empty root box too: images of natural size, Backgrounds 3 §2.11.2)
            if ((w <= 0 || h <= 0) && canvas == null) return null
            val layers = ArrayList<Layer>()
            for (i in images.indices.reversed()) {
                val o = (images[i] as? NNStyleValue.Obj)?.members ?: continue
                val src = if (o["type"]?.keyword == "url") (o["url"]?.keyword?.let(image) ?: continue) else null
                // (the canvas's own fixed layers too: `body { background: … fixed }`, the root's background, §2.11.2)
                val fixed = if (viewport != null && props === NNLayerProps.BACKGROUND && isFixed(s, i)) viewport else null
                val t = NNBackgroundTile(i, s, w / density, h / density, src?.natural ?: NNNaturalSize(), props, canvas, fixed)
                if (t.w <= 0 || t.h <= 0 || t.paint[2] <= t.paint[0] || t.paint[3] <= t.paint[1]) continue
                // a mask's gradients are not filtered (the filter colours the painting, Masking 1 §1; iOS: the identity)
                val g = if (src != null) null else NNGradient.draw(images[i], t.w * density, t.h * density,
                    if (props !== NNLayerProps.MASK) s.colorMatrix else NNColorMatrix.identity, density) ?: continue
                val bitmap = if (src?.svg != null || src?.source?.startsWith("#") == true) svg(src, Math.round(t.w * density), Math.round(t.h * density)) ?: continue else null
                layers.add(Layer(g, FloatArray(4) { t.paint[it] * density }, t.x * density, t.y * density, t.w * density, t.h * density,
                    t.stepX * density, t.stepY * density, t.countX, t.countY, src, bitmap, i, props === NNLayerProps.BACKGROUND && t.clipsToBorderArea,
                    fixed != null, t.slackX * density, t.slackY * density, t.periodX * density, t.periodY * density))
            }
            return if (layers.isEmpty()) null else NNBackgroundDraw(layers, canvas = canvas != null)
        }
    }
}

/** Where layer `index` of a box's background images paints (CSS Backgrounds 3 §3.6–§3.9), in CSS px: the painting area
 *  (`background-clip`), the tile's size (`background-size` against the positioning area, `background-origin`), the first
 *  tile's origin (`background-position`), and how many tiles `background-repeat` lays at which steps to cover the painting
 *  area. Gradients have no intrinsic size: `auto` and `cover`/`contain` are the positioning area's; an image's natural
 *  dimensions decide them (§3.9, CSS Images 3 §5.3.1: NNNaturalSize.concrete / fitted). Lists shorter than the layers repeat (CSS); an empty list is the initial
 *  value. Port of NNBackgroundTile (ios/Runtime/DOM/NNBoxView+Effects.swift). */
class NNBackgroundTile(i: Int, s: NNComputedStyle, boxW: Float, boxH: Float, natural: NNNaturalSize = NNNaturalSize(),
                       props: NNLayerProps = NNLayerProps.BACKGROUND, canvas: FloatArray? = null,
                       /** The viewport's size (w, h) when the layer is `background-attachment: fixed`: its positioning area,
                        *  the tiles laid over it in its coordinates (Backgrounds 3 §3.5). */
                       viewport: FloatArray? = null) {
    val paint: FloatArray
    /** `background-clip: border-area`: painted in the border box, clipped to the borders' area (NNBoxView.borderArea). */
    var clipsToBorderArea = false
    var w = 0f
    var h = 0f
    var x = 0f
    var y = 0f
    var stepX = 0f
    var stepY = 0f
    var countX = 1
    var countY = 1
    val slackX: Float
    val slackY: Float
    val periodX: Float
    val periodY: Float

    init {
        fun item(p: NNProp): NNStyleValue? = s[p].list?.let { if (it.isEmpty()) null else it[i % it.size] }
        fun px(p: NNProp, basis: Float): Float = when (val v = s[p]) {
            is NNStyleValue.Num -> v.value.toFloat()
            is NNStyleValue.Percent -> v.value.toFloat() / 100 * basis
            else -> 0f
        }
        val border = floatArrayOf(px(NNProp.borderLeftWidth, 0f), px(NNProp.borderTopWidth, 0f), px(NNProp.borderRightWidth, 0f), px(NNProp.borderBottomWidth, 0f))
        val padding = floatArrayOf(px(NNProp.paddingLeft, boxW), px(NNProp.paddingTop, boxW), px(NNProp.paddingRight, boxW), px(NNProp.paddingBottom, boxW))
        fun area(keyword: String?, fallback: String): FloatArray = when (keyword ?: fallback) {
            "padding-box" -> floatArrayOf(border[0], border[1], boxW - border[2], boxH - border[3])
            // a CSS box has no SVG boxes (Masking 1 §6.4, §6.5): fill-box is its content box, stroke-box and view-box its
            // border box (SVG content takes them as they are: NNSVGBuilder.layerMask)
            "content-box", "fill-box" -> floatArrayOf(border[0] + padding[0], border[1] + padding[1], boxW - border[2] - padding[2], boxH - border[3] - padding[3])
            else -> floatArrayOf(0f, 0f, boxW, boxH) // border-box, stroke-box, view-box, text
        }
        // a fixed layer's positioning area is the viewport (§3.5: background-origin does not apply)
        val pos = if (viewport != null) floatArrayOf(0f, 0f, viewport[0], viewport[1]) else area(item(props.origin)?.keyword, props.origin0)
        paint = area(item(props.clip)?.keyword, "border-box")
        clipsToBorderArea = item(props.clip)?.keyword == "border-area"
        if (item(props.clip)?.keyword == "no-clip") { paint[0] -= 1e5f; paint[1] -= 1e5f; paint[2] += 1e5f; paint[3] += 1e5f } // a mask layer painted unclipped
        if (canvas != null) { canvas.copyInto(paint); clipsToBorderArea = false } // the root's background covers the canvas (Backgrounds 3 §2.11.2)
        val areaW = pos[2] - pos[0]
        val areaH = pos[3] - pos[1]
        fun length(v: NNStyleValue, basis: Float): Float? = when (v) {
            is NNStyleValue.Num -> v.value.toFloat()
            is NNStyleValue.Em -> (v.value * (s[NNProp.fontSize].number ?: 16.0)).toFloat()
            is NNStyleValue.Percent -> v.value.toFloat() / 100 * basis
            is NNStyleValue.Lst -> v.items.fold(0f) { a, x -> a + (length(x, basis) ?: 0f) }
            else -> null // auto
        }
        // the positioning area is the default object size (CSS Images 3 §5.3.1; gradients have no natural dimensions)
        val size = item(props.size)
        val sk = size?.keyword
        val tile = when {
            sk == "cover" || sk == "contain" -> natural.fitted(areaW, areaH, sk == "cover")
            size is NNStyleValue.Lst && size.items.size == 2 -> natural.concrete(length(size.items[0], areaW), length(size.items[1], areaH), areaW, areaH)
            else -> natural.concrete(null, null, areaW, areaH) // auto
        }
        var tw = tile[0]
        var th = tile[1]
        val rep = item(props.repeat)?.list?.mapNotNull { it.keyword } ?: listOf("repeat", "repeat")
        val repeatX = rep.firstOrNull() ?: "repeat"
        val repeatY = if (rep.size > 1) rep[1] else repeatX
        // round: as many whole tiles as fit (at least one), stretched to fill
        val uw = tw
        val uh = th
        if (repeatX == "round" && tw > 0) tw = areaW / maxOf(1f, Math.round(areaW / tw).toFloat())
        if (repeatY == "round" && th > 0) th = areaH / maxOf(1f, Math.round(areaH / th).toFloat())
        // round on one axis with an auto size on the other: that one keeps the image's ratio (§3.9)
        fun autoSize(i: Int): Boolean = if (size is NNStyleValue.Lst && size.items.size == 2) size.items[i] == NNStyleValue.Keyword("auto")
            else size == null || size == NNStyleValue.Keyword("auto")
        if (repeatX == "round" && repeatY != "round" && autoSize(1) && uw > 0) th = uh * tw / uw
        if (repeatY == "round" && repeatX != "round" && autoSize(0) && uh > 0) tw = uw * th / uh
        w = tw
        h = th
        // [x%, x px, y%, y px]; an offset in em is the element's font size's
        val p = item(props.position)?.list?.mapNotNull { it.number ?: (it as? NNStyleValue.Em)?.let { e -> e.value * (s[NNProp.fontSize].number ?: 16.0) } }
            ?.takeIf { it.size == 4 } ?: listOf(0.0, 0.0, 0.0, 0.0)
        slackX = areaW - tw
        slackY = areaH - th
        fun period(mode: String, tile: Float, area: Float) = when (mode) {
            "no-repeat" -> -1f
            "space" -> if (area >= 2 * tile) 0f else -1f
            else -> tile
        }
        periodX = period(repeatX, tw, areaW)
        periodY = period(repeatY, th, areaH)
        var ox = pos[0] + slackX * p[0].toFloat() / 100 + p[1].toFloat()
        var oy = pos[1] + slackY * p[2].toFloat() / 100 + p[3].toFloat()
        stepX = tw
        stepY = th
        fun lay(mode: String, origin: Float, tile: Float, step: Float, areaLen: Float, start: Float, paintMin: Float, paintMax: Float): Triple<Int, Float, Float> {
            if (tile <= 0 || mode == "no-repeat") return Triple(1, origin, step)
            var o = origin
            var st = step
            if (mode == "space") { // whole tiles only, the first and last at the area's edges, the space shared between them
                val n = Math.floor((areaLen / tile).toDouble()).toInt()
                if (n < 2) return Triple(1, origin, step)
                st = tile + (areaLen - n * tile) / (n - 1)
                o = start
            }
            // repeat, round: from the positioned tile in both directions until the painting area is covered
            val back = Math.ceil(((o - paintMin) / st).toDouble()).toFloat()
            o -= back * st
            return Triple(minOf(4096, maxOf(1, Math.ceil(((paintMax - o) / st).toDouble()).toInt())), o, st)
        }
        // a fixed layer's tiles cover the viewport (the box's painting area moves under them as the page scrolls)
        val cover = if (viewport != null) pos else paint
        val lx = lay(repeatX, ox, tw, stepX, areaW, pos[0], cover[0], cover[2])
        val ly = lay(repeatY, oy, th, stepY, areaH, pos[1], cover[1], cover[3])
        countX = lx.first; ox = lx.second; stepX = lx.third
        countY = ly.first; oy = ly.second; stepY = ly.third
        x = ox
        y = oy
    }
}

object NNGradient {
    /** `w`, `h`: the tile in px; `density`: px per CSS px (lengths in the value are CSS px). */
    fun draw(value: NNStyleValue, w: Float, h: Float, matrix: NNColorMatrix, density: Float = 1f): NNGradientDraw? {
        val o = (value as? NNStyleValue.Obj)?.members ?: return null
        val rawStops = o["stops"]?.list ?: return null
        if (w <= 0 || h <= 0) return null
        val radial = o["type"]?.keyword == "radial"
        val conic = o["type"]?.keyword == "conic"
        val repeating = o["repeating"] != null
        var reach = 1f // how far a repeating gradient must repeat, in lengths of its line (radial: to the farthest corner)
        val length: Float
        val x0: Float
        val y0: Float
        var x1: Float
        val y1: Float
        if (conic) {
            // the center, and the direction the turn starts in (`from <angle>`, clockwise from up); positions are degrees
            val at = o["at"]?.list ?: emptyList()
            x0 = if (at.size == 2) resolve(at[0], w, density) else w / 2
            y0 = if (at.size == 2) resolve(at[1], h, density) else h / 2
            x1 = (o["angle"]?.number ?: 0.0).toFloat() - 90f // SweepGradient starts at 3 o'clock
            y1 = 0f
            length = 360f * density // stop positions in degrees (resolve multiplies numbers by the density)
        } else if (radial) {
            val r = radial(o, w, h, density) // center x, y, radii x, y
            x0 = r[0]; y0 = r[1]
            if (repeating) {
                reach = maxOf(1f, listOf(0f to 0f, w to 0f, 0f to h, w to h).maxOf { (cx, cy) -> Math.hypot(((cx - r[0]) / r[2]).toDouble(), ((cy - r[1]) / r[3]).toDouble()).toFloat() })
            }
            length = r[2] // the gradient ray runs to the right (CSS Images 3 §3.2)
            x1 = r[2] * reach; y1 = r[3] / r[2]
        } else {
            val a = Math.toRadians(angle(o, w, h).toDouble())
            val dx = sin(a).toFloat()
            val dy = -cos(a).toFloat()
            length = abs(w * dx) + abs(h * dy)
            x0 = w / 2 - dx * length / 2; y0 = h / 2 - dy * length / 2
            x1 = w / 2 + dx * length / 2; y1 = h / 2 + dy * length / 2
        }
        // stop positions: lengths along the gradient line, auto ones spread evenly, never decreasing (CSS Images 3 §3.5)
        val colors = ArrayList<NNColor>()
        val pos = ArrayList<Float?>()
        for (s in rawStops) {
            val p = s.list ?: continue
            if (p.size != 2) continue
            val c = p[0].color ?: continue
            colors.add(c)
            pos.add(when (val v = p[1]) {
                is NNStyleValue.Keyword -> null
                else -> if (length > 0) resolve(v, length, density) / length else 0f
            })
        }
        if (colors.isEmpty()) return null
        if (pos[0] == null) pos[0] = 0f
        if (pos[pos.size - 1] == null) pos[pos.size - 1] = 1f
        var last = pos[0]!! // (a first stop before 0 stays there: the line is lengthened below)
        var i = 0
        while (i < pos.size) {
            val p = pos[i]
            if (p != null) { last = max(p, last); pos[i] = last; i++; continue }
            var j = i
            while (pos[j] == null) j++
            val end = max(pos[j]!!, last)
            val n = (j - i + 1).toFloat()
            for (k in i until j) pos[k] = last + (end - last) * (k - i + 1) / n
            i = j
        }
        // repeating-*: the first-to-last stop interval repeats along the whole line (CSS Images 3 §3.6), unrolled
        if (repeating) {
            val unrolled = repeated(colors.indices.map { colors[it] to pos[it]!! }, reach)
            colors.clear(); pos.clear()
            for ((c, p) in unrolled) { colors.add(c); pos.add(p) }
        }
        // stops past the line's ends (`blue 200%`): the line lengthened to reach them, as the colours run on beyond the box
        // (Skia pins positions to 0…1); a radial gradient's ray from its centre only. Port of NNGradient.configure (iOS).
        var sx = x0; var sy = y0; var ex = x1; var ey = y1
        // the interpolation space (`in oklab`, Tailwind's default; `in hsl` / `in oklch longer hue`: CSS Images 4 §3.5,
        // Color 4 §12); premultiplied alpha
        val space = o["space"]?.keyword ?: "srgb"
        val hue = o["hue"]?.keyword ?: "shorter"
        // (a hue arc bends more than a straight line through Oklab: twice the pieces; NNBoxView+Effects.swift)
        val pieces = if (space in setOf("hsl", "hwb", "lch", "oklch")) 16 else 8
        // a ray from a centre (radial, conic) starts at 0: stops before it give way to the colour at 0 (Images 3 §3.5.1)
        if (!repeating && (radial || conic) && pos[0]!! < 0f) {
            val k = pos.indexOfFirst { it!! >= 0f }
            if (k > 0) {
                val p0 = pos[k - 1]!!; val p1 = pos[k]!!
                val at0 = colors[k - 1].mixed(colors[k], 1.0 + p0 / (p1 - p0), space, hue)
                repeat(k) { colors.removeAt(0); pos.removeAt(0) }
                colors.add(0, at0); pos.add(0, 0f)
            } else { val c = colors.last(); colors.clear(); pos.clear(); colors.add(c); pos.add(0f); colors.add(c); pos.add(1f) }
        }
        if (!repeating && !conic && (pos[0]!! < 0f || pos[pos.size - 1]!! > 1f)) {
            val lo = if (radial) 0f else min(pos[0]!!, 0f)
            val hi = max(pos[pos.size - 1]!!, 1f)
            if (radial) ex = x1 * hi // the radius (y1: the vertical scale)
            else { sx = x0 + (x1 - x0) * lo; sy = y0 + (y1 - y0) * lo; ex = x0 + (x1 - x0) * hi; ey = y0 + (y1 - y0) * hi }
            for (n in pos.indices) pos[n] = (pos[n]!! - lo) / (hi - lo)
        }
        val outColors = ArrayList<Int>()
        val outPos = ArrayList<Float>()
        for (k in colors.indices) {
            val c = colors[k]
            val p = pos[k]!!
            if (k > 0) {
                val c0 = colors[k - 1]
                val p0 = pos[k - 1]!!
                val steps = if (p - p0 > 0.001f && c0 != c) pieces else 0
                for (st in 1 until steps) {
                    val t = st.toDouble() / steps
                    outColors.add(NNColors.argb(matrix.apply(c0.mixed(c, 1 - t, space, hue))))
                    outPos.add(p0 + (p - p0) * t.toFloat())
                }
            }
            outColors.add(NNColors.argb(matrix.apply(c)))
            outPos.add(p)
        }
        if (outColors.size == 1) { outColors.add(outColors[0]); outPos.add(1f) }
        return NNGradientDraw(radial, sx, sy, ex, ey, outColors.toIntArray(), outPos.toFloatArray(), conic)
    }

    /** Stops of a repeating gradient (positions in lengths of the line, never decreasing) unrolled over 0…`reach`, then
     *  scaled to 0…1 and cut there: the period is last − first; a zero period paints the stops' average color (CSS
     *  Images 3 §3.6). 4096 stops at most. Port of NNGradient.repeated (iOS). */
    fun repeated(stops: List<Pair<NNColor, Float>>, reach: Float = 1f): List<Pair<NNColor, Float>> {
        if (stops.isEmpty()) return stops
        val first = stops.first().second
        val last = stops.last().second
        val period = last - first
        if (period <= 1e-6f) {
            val n = stops.size.toDouble()
            var avg = NNColor(0.0, 0.0, 0.0, 0.0)
            for ((c, _) in stops) avg = NNColor(avg.r + c.r / n, avg.g + c.g / n, avg.b + c.b / n, avg.a + c.a / n)
            return listOf(avg to 0f, avg to 1f)
        }
        val out = ArrayList<Pair<NNColor, Float>>()
        var k = Math.ceil((first / period).toDouble()).toFloat() // shift so that one copy starts at or before 0
        while (out.size < 4096) {
            for ((c, p) in stops) out.add(c to (p - k * period) / reach)
            if (last - k * period >= reach) break
            k -= 1
        }
        return cut(out)
    }

    /** Stops cut to 0…1: the colors at 0 and 1 interpolated (sRGB) between their neighbours. */
    private fun cut(stops: List<Pair<NNColor, Float>>): List<Pair<NNColor, Float>> {
        if (stops.size < 2) return stops
        fun at(x: Float): NNColor {
            val j = stops.indexOfFirst { it.second >= x }
            if (j < 0) return stops.last().first
            if (j == 0 || stops[j].second <= stops[j - 1].second) return stops[j].first
            val a = stops[j - 1]
            val b = stops[j]
            return a.first.mixed(b.first, ((b.second - x) / (b.second - a.second)).toDouble(), "srgb")
        }
        return listOf(at(0f) to 0f) + stops.filter { it.second > 0 && it.second < 1 } + listOf(at(1f) to 1f)
    }

    /** A CSS px, % or %+px length (NNCSSText) against `basis` px. */
    private fun resolve(v: NNStyleValue, basis: Float, density: Float): Float = when (v) {
        is NNStyleValue.Num -> v.value.toFloat() * density
        is NNStyleValue.Percent -> v.value.toFloat() / 100 * basis
        is NNStyleValue.Lst -> v.items.fold(0f) { a, x -> a + resolve(x, basis, density) }
        else -> 0f
    }

    /** A radial gradient's center and radii in px, [cx, cy, rx, ry] (CSS Images 3 §3.2.2): the position (`at`, default
     *  center), then an explicit size, or the extent keyword (default farthest-corner) measured from the center to the
     *  box's sides or corners; a corner ellipse keeps the aspect ratio of the matching side ellipse (√2 × its radii). */
    fun radial(o: Map<String, NNStyleValue>, w: Float, h: Float, density: Float): FloatArray {
        val at = o["at"]?.list ?: emptyList()
        val cx = if (at.size == 2) resolve(at[0], w, density) else w / 2
        val cy = if (at.size == 2) resolve(at[1], h, density) else h / 2
        val circle = o["shape"]?.keyword == "circle"
        val size = o["size"]?.list
        if (!size.isNullOrEmpty()) {
            val rx = resolve(size[0], w, density)
            return floatArrayOf(cx, cy, max(rx, 0.01f), max(if (circle || size.size < 2) rx else resolve(size[1], h, density), 0.01f))
        }
        val extent = o["extent"]?.keyword ?: "farthest-corner"
        val far = extent.startsWith("farthest")
        fun pick(a: Float, b: Float) = if (far) max(a, b) else min(a, b)
        val sx = pick(abs(cx), abs(w - cx))
        val sy = pick(abs(cy), abs(h - cy))
        val corner = extent.endsWith("corner")
        if (circle) {
            val r = max(if (corner) hypot(sx, sy) else pick(sx, sy), 0.01f)
            return floatArrayOf(cx, cy, r, r)
        }
        val k = if (corner) sqrt(2f) else 1f
        return floatArrayOf(cx, cy, max(sx * k, 0.01f), max(sy * k, 0.01f))
    }

    /** Gradient line angle in CSS degrees (0 = to top, clockwise); `to <corner>` depends on the box's aspect ratio. */
    private fun angle(o: Map<String, NNStyleValue>, w: Float, h: Float): Float {
        o["angle"]?.number?.let { return it.toFloat() }
        val to = o["to"]?.keyword ?: "bottom"
        val v = if (to.contains("top")) -1.0 else if (to.contains("bottom")) 1.0 else 0.0
        val hz = if (to.contains("left")) -1.0 else if (to.contains("right")) 1.0 else 0.0
        if (v == 0.0) return if (hz > 0) 90f else 270f
        if (hz == 0.0) return if (v > 0) 180f else 0f
        // toward a corner: perpendicular to the diagonal joining the two neighbouring corners
        val dx = hz * h
        val dy = v * w
        return Math.toDegrees(atan2(dx, -dy)).toFloat()
    }
}

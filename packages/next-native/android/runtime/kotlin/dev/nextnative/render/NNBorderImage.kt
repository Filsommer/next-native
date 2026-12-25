// CSS `border-image` (Backgrounds 3 §6): the image (`border-image-source`, a `url()` or a gradient) is cut into nine
// regions by `border-image-slice`, drawn into the border image area (the border box grown by `border-image-outset`)
// divided by `border-image-width`: corners scaled into the corners, edges and the middle (`fill`) scaled and tiled per
// `border-image-repeat` (stretch, repeat centred, round, space). It replaces the border styles' drawing. Laid out on
// nn-core with the box's geometry (NNBox.geometry), drawn by NNBoxView.drawBorderImage. Swift twin:
// ios/Runtime/DOM/NNBorderImage.swift.
package dev.nextnative.render

import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/** A border image at one box size: the pieces (device px) and what they cut: a `url()` image (`source`, null while it
 *  is read: nothing is drawn, nor the border styles), an SVG's raster (`bitmap`) or a gradient over the natural size. */
class NNBorderImageDraw(@JvmField val pieces: List<Piece>, @JvmField val naturalW: Float, @JvmField val naturalH: Float,
                        @JvmField val source: NNBackgroundSource?, @JvmField val gradient: NNGradientDraw?,
                        @JvmField val bitmap: android.graphics.Bitmap?) {
    /** One region: where it comes from in the image (l, t, r, b in natural units), its tiles (l, t, r, b, …) and clip. */
    class Piece(@JvmField val source: FloatArray, @JvmField val tiles: FloatArray, @JvmField val clip: FloatArray)
}

object NNBorderImage {
    /** The source value when the box draws a border image (`border-image-source` other than none). */
    fun source(s: NNComputedStyle): Map<String, NNStyleValue>? = (s[NNProp.borderImageSource].list?.firstOrNull() as? NNStyleValue.Obj)?.members

    /** Four values in CSS side order from a list of 1–4 (top, right, bottom, left). */
    private fun sides(v: List<NNStyleValue>): List<NNStyleValue> = when (v.size) {
        0 -> emptyList()
        1 -> listOf(v[0], v[0], v[0], v[0])
        2 -> listOf(v[0], v[1], v[0], v[1])
        3 -> listOf(v[0], v[1], v[2], v[1])
        else -> v.subList(0, 4)
    }

    /** A `<number>` factor written as `"<n>x"` by the converter (a multiple of the border width). */
    private fun factor(v: NNStyleValue): Float? = (v as? NNStyleValue.Keyword)?.value?.takeIf { it.endsWith("x") }?.dropLast(1)?.toFloatOrNull()

    /** The border image area (l, t, r, b, CSS px, in the box's coordinates) of a box `w` × `h` with `borders` (t r b l). */
    fun area(s: NNComputedStyle, w: Float, h: Float, borders: FloatArray): FloatArray {
        val raw = sides(s[NNProp.borderImageOutset].list ?: emptyList())
        val o = FloatArray(4) { i -> if (i < raw.size) max(factor(raw[i])?.let { it * borders[i] } ?: (raw[i].number ?: 0.0).toFloat(), 0f) else 0f }
        return floatArrayOf(-o[3], -o[0], w + o[1], h + o[2])
    }

    /** The pieces (CSS px) of an image `iw` × `ih` (natural units) in the border image area `a` (l, t, r, b). */
    fun pieces(s: NNComputedStyle, a: FloatArray, borders: FloatArray, iw: Float, ih: Float): List<NNBorderImageDraw.Piece> {
        val aw = a[2] - a[0]
        val ah = a[3] - a[1]
        if (aw <= 0 || ah <= 0 || iw <= 0 || ih <= 0) return emptyList()
        // border-image-slice: numbers are image px, percentages of the image's size; clamped to it (initial 100%)
        val sliceList = s[NNProp.borderImageSlice].list ?: emptyList()
        val fill = sliceList.any { it == NNStyleValue.Keyword("fill") }
        val rawSlice = sides(sliceList.filter { it != NNStyleValue.Keyword("fill") })
        val slice = FloatArray(4) { i ->
            val basis = if (i % 2 == 0) ih else iw
            if (i >= rawSlice.size) basis
            else (rawSlice[i] as? NNStyleValue.Percent)?.let { (it.value.toFloat() / 100 * basis).coerceIn(0f, basis) }
                ?: (rawSlice[i].number?.toFloat() ?: basis).coerceIn(0f, basis)
        }
        // border-image-width: a factor of the border width, a length, a percentage of the area, auto (the slice); scaled
        // down together when opposite sides overlap
        val rawWidth = sides(s[NNProp.borderImageWidth].list ?: emptyList())
        val width = FloatArray(4) { i ->
            if (i >= rawWidth.size) borders[i] else {
                val v = rawWidth[i]
                factor(v)?.let { it * borders[i] }
                    ?: (v as? NNStyleValue.Percent)?.let { it.value.toFloat() / 100 * (if (i % 2 == 0) ah else aw) }
                    ?: if (v == NNStyleValue.Keyword("auto")) slice[i] else max((v.number ?: 0.0).toFloat(), 0f)
            }
        }
        val f = min(1f, min(if (width[1] + width[3] > 0) aw / (width[1] + width[3]) else 1f, if (width[0] + width[2] > 0) ah / (width[0] + width[2]) else 1f))
        for (i in 0 until 4) width[i] *= f
        val rep = s[NNProp.borderImageRepeat].list?.mapNotNull { it.keyword } ?: emptyList()
        val rh = rep.firstOrNull() ?: "stretch"
        val rv = if (rep.size > 1) rep[1] else rh
        val xs = floatArrayOf(a[0], a[0] + width[3], a[2] - width[1], a[2])
        val ys = floatArrayOf(a[1], a[1] + width[0], a[3] - width[2], a[3])
        val sx = floatArrayOf(0f, slice[3], iw - slice[1], iw)
        val sy = floatArrayOf(0f, slice[0], ih - slice[2], ih)
        // the scale of each edge's image: its width over its slice
        fun scale(dst: Float, src: Float): Float? = if (src > 0 && dst > 0) dst / src else null
        val top = scale(width[0], slice[0])
        val bottom = scale(width[2], slice[2])
        val left = scale(width[3], slice[3])
        val right = scale(width[1], slice[1])
        val out = ArrayList<NNBorderImageDraw.Piece>()
        for (j in 0 until 3) for (i in 0 until 3) {
            if (i == 1 && j == 1 && !fill) continue
            val srcW = sx[i + 1] - sx[i]
            val srcH = sy[j + 1] - sy[j]
            val dstW = xs[i + 1] - xs[i]
            val dstH = ys[j + 1] - ys[j]
            if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) continue
            // the tile size per axis: corners fill their region; an edge keeps its image's ratio at the side's width
            // along its length; the middle takes the top's (bottom's) horizontal scale and the left's (right's) vertical
            var tw = dstW
            var th = dstH
            if (i == 1) tw = srcW * ((if (j == 0) top else if (j == 2) bottom else top ?: bottom) ?: 1f)
            if (j == 1) th = srcH * ((if (i == 0) left else if (i == 2) right else left ?: right) ?: 1f)
            val cols = if (i == 1) tiles(xs[i], dstW, tw, rh, AXIS_TILES) else listOf(Pair(xs[i], dstW))
            val rows = if (j == 1) tiles(ys[j], dstH, th, rv, min(AXIS_TILES, max(1, PIECE_TILES / cols.size))) else listOf(Pair(ys[j], dstH))
            val t = FloatArray(cols.size * rows.size * 4)
            var k = 0
            for (r in rows) for (c in cols) { t[k++] = c.first; t[k++] = r.first; t[k++] = c.first + c.second; t[k++] = r.first + r.second }
            out.add(NNBorderImageDraw.Piece(floatArrayOf(sx[i], sy[j], sx[i + 1], sy[j + 1]), t, floatArrayOf(xs[i], ys[j], xs[i + 1], ys[j + 1])))
        }
        return out
    }

    /** At most this many tiles along an axis, and in a piece (the middle one tiles both ways): a tiny tile asked for
     *  billions (an OutOfMemoryError). A 3 px tile along a 20 000 px box is 6 667 (Chrome draws them all). iOS: the twin. */
    const val AXIS_TILES = 65536
    const val PIECE_TILES = 1 shl 20

    /** The tiles (start, length) along one axis of a region at `start`, `length` long, for tiles `tile` long, at most `cap`. */
    private fun tiles(start: Float, length: Float, tile: Float, mode: String, cap: Int): List<Pair<Float, Float>> {
        if (tile <= 0 || !tile.isFinite() || !length.isFinite() || mode == "stretch") return listOf(Pair(start, length))
        return when (mode) {
            "round" -> { // whole tiles, rescaled to fit
                val n = min(cap, max(1, Math.round(length / tile)))
                val t = length / n
                List(n) { Pair(start + it * t, t) }
            }
            "space" -> { // whole tiles, the extra space around them
                val n = min(cap, floor(length / tile + 1e-6f).toInt())
                if (n <= 0) emptyList() else {
                    val gap = (length - n * tile) / (n + 1)
                    List(n) { Pair(start + gap + it * (tile + gap), tile) }
                }
            }
            else -> { // repeat: centred
                val first = start + length / 2 - tile / 2 - ceil((length / 2 - tile / 2) / tile) * tile
                val n = min(cap, ceil((start + length - first) / tile).toInt())
                List(max(n, 1)) { Pair(first + it * tile, tile) }
            }
        }
    }

    /** The border image of a box `w` × `h` px (null: none), its pieces in px. `image(url)`: a `url()` source once its
     *  header is read; `svg(source, w, h)`: an SVG source rasterized at w × h px. nn-core. */
    fun of(s: NNComputedStyle, w: Float, h: Float, density: Float, image: (String) -> NNBackgroundSource?,
           svg: (NNBackgroundSource, Int, Int) -> android.graphics.Bitmap?): NNBorderImageDraw? {
        val o = source(s) ?: return null
        val borders = floatArrayOf(px(s, NNProp.borderTopWidth), px(s, NNProp.borderRightWidth), px(s, NNProp.borderBottomWidth), px(s, NNProp.borderLeftWidth))
        val a = area(s, w / density, h / density, borders)
        val aw = a[2] - a[0]
        val ah = a[3] - a[1]
        var src: NNBackgroundSource? = null
        var gradient: NNGradientDraw? = null
        var bitmap: android.graphics.Bitmap? = null
        var iw = aw
        var ih = ah
        if (o["type"]?.keyword == "url") {
            src = o["url"]?.keyword?.let(image) ?: return NNBorderImageDraw(emptyList(), 0f, 0f, null, null, null) // being read
            src.natural.concrete(null, null, aw, ah).let { iw = it[0]; ih = it[1] } // the border image area is the default object size
            if (src.svg != null) bitmap = svg(src, Math.round(iw * density).coerceAtLeast(1), Math.round(ih * density).coerceAtLeast(1))
        } else {
            gradient = NNGradient.draw(NNStyleValue.Obj(o), aw * density, ah * density, s.colorMatrix, density) ?: return null
        }
        val pieces = pieces(s, a, borders, iw, ih).map { p ->
            NNBorderImageDraw.Piece(p.source, FloatArray(p.tiles.size) { p.tiles[it] * density }, FloatArray(4) { p.clip[it] * density })
        }
        // a gradient's natural units are its px (it is drawn at the area's size in px)
        return if (gradient != null) NNBorderImageDraw(pieces.map { p -> NNBorderImageDraw.Piece(FloatArray(4) { p.source[it] * density }, p.tiles, p.clip) },
            aw * density, ah * density, null, gradient, null)
        else NNBorderImageDraw(pieces, iw, ih, src, null, bitmap)
    }

    private fun px(s: NNComputedStyle, p: NNProp): Float = (s[p].number ?: 0.0).toFloat()
}

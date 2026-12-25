// SVG filter effects (Filter Effects 1 §9–15), the Kotlin twin of ios/Runtime/DOM/NNSVGFilter.swift: a node's `filter`
// (url(#id) references to <filter> elements, and CSS filter functions as their equivalent primitives, §12) as filter
// graphs, run on premultiplied RGBA float pixels over the user-space region they cover. dom/NNSVG.kt builds them,
// NNSVGRenderer (NNVector.kt) draws a filtered node into a bitmap and runs them.
//
// Primitives: feFlood, feOffset, feGaussianBlur (a true Gaussian below σ = 2 px, the three box blurs of §15.17 above),
// feColorMatrix, feComponentTransfer, feComposite, feBlend (the separable modes), feMerge, feDropShadow, feImage (an
// element of the document, an image), feTurbulence (§15.20's reference code), feMorphology, feConvolveMatrix,
// feDisplacementMap, feTile, feDiffuseLighting and feSpecularLighting (distant, point and spot lights); inputs
// SourceGraphic, SourceAlpha, named results, the previous result; filterUnits, primitiveUnits, the filter region and
// primitive subregions; color-interpolation-filters (linearRGB by default). Any other primitive passes its input through.
// Kernels and lights work in the grid's pixels (Chrome's device pixels), feConvolveMatrix's kernel one user unit apart.

package dev.nextnative.render

import android.graphics.RectF
import dev.nextnative.style.NNColor
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/** One filter graph, in the filtered node's user space. */
class NNSVGFilter {
    /** The filter region: nothing outside it is drawn (empty: the element is not drawn). */
    @JvmField var region = RectF()
    @JvmField val primitives = ArrayList<NNSVGFilterPrimitive>()
}

class NNSVGFilterPrimitive(@JvmField val kind: String) {
    /** `in`, `in2` (feMergeNode's: `inputs`); null: the previous result (SourceGraphic for the first). */
    @JvmField var input: String? = null
    @JvmField var input2: String? = null
    @JvmField var inputs: List<String?> = emptyList()
    @JvmField var result: String? = null
    @JvmField var subregion = RectF()
    /** color-interpolation-filters: linearRGB (true) or sRGB. */
    @JvmField var linear = true
    /** The mode: feColorMatrix's type, feComposite's operator, feBlend's mode. */
    @JvmField var mode = ""
    /** Numbers in user units: feOffset dx dy; feGaussianBlur σx σy; feDropShadow dx dy σx σy; feColorMatrix's values;
     *  feComposite k1…k4. */
    @JvmField var values = FloatArray(0)
    /** feFlood's and feDropShadow's color (flood-opacity folded in). */
    @JvmField var color = NNColor.black
    /** feComponentTransfer: R, G, B, A functions (type, values: tableValues or slope intercept amplitude exponent offset). */
    @JvmField var functions: List<Pair<String, FloatArray>> = emptyList()
    /** feImage: the element drawn, in the filtered node's user space. */
    @JvmField var image: NNSVGNode? = null
    /** feConvolveMatrix: orderX, orderY, targetX, targetY, divisor, bias, preserveAlpha (0/1); its kernel in `values`.
     *  feTurbulence: baseFrequencyX, Y, numOctaves, seed, stitchTiles (0/1) in `values`, its type in `mode`. */
    @JvmField var params = FloatArray(0)
    /** The lighting filters' light source (feDistantLight: azimuth, elevation in degrees; fePointLight: x, y, z;
     *  feSpotLight: x, y, z, pointsAtX, Y, Z, specularExponent, limitingConeAngle or NaN), in user space. */
    @JvmField var light: Pair<String, FloatArray>? = null
    /** Its own color comes from currentcolor (Filter Effects 1 §6): its result is tainted. */
    @JvmField var tainted = false
}

/** Premultiplied RGBA floats, row 0 at the top of the grid; `linear`: in linearRGB. */
class NNSVGFilterImage(@JvmField val w: Int, @JvmField val h: Int, @JvmField var linear: Boolean = false,
                       @JvmField val px: FloatArray = FloatArray(w * h * 4)) {
    fun copy(): NNSVGFilterImage = NNSVGFilterImage(w, h, linear, px.copyOf())

    /** Converted to the other color space (on unpremultiplied components). */
    fun converted(linear: Boolean): NNSVGFilterImage {
        if (linear == this.linear) return this
        val out = NNSVGFilterImage(w, h, linear, px.copyOf())
        val table = if (linear) linearTable else sRGBTable
        val o = out.px
        var i = 0
        while (i < o.size) {
            val a = o[i + 3]
            if (a > 0) for (k in i until i + 3) o[k] = lookup(table, (o[k] / a).coerceIn(0f, 1f)) * a
            i += 4
        }
        return out
    }

    companion object {
        fun toLinear(c: Float): Float = if (c <= 0.04045f) c / 12.92f else ((c + 0.055f) / 1.055f).pow(2.4f)
        fun toSRGB(c: Float): Float = if (c <= 0.0031308f) c * 12.92f else 1.055f * c.pow(1 / 2.4f) - 0.055f
        /** The transfer functions at 4,096 steps of 0…1, read with linear interpolation (off by < 1e-4: a pow per channel
         *  was most of a linearRGB graph's time). */
        private val linearTable = FloatArray(4097) { toLinear(it / 4096f) }
        private val sRGBTable = FloatArray(4097) { toSRGB(it / 4096f) }
        private fun lookup(t: FloatArray, c: Float): Float {
            val x = c * 4096
            val i = min(x.toInt(), 4095)
            return t[i] + (x - i) * (t[i + 1] - t[i])
        }
    }
}

/** Runs filter graphs over a pixel grid: `grid` (user space) at `sx`×`sy` pixels per user unit. */
class NNSVGFilterEngine(
    private val grid: RectF, private val sx: Float, private val sy: Float, private val w: Int, private val h: Int,
    /** Draws a node (feImage) into an image of the grid. */
    private val draw: (NNSVGNode) -> NNSVGFilterImage,
) {
    companion object {
        private val SOFT = setOf("feFlood", "feBlend", "feMerge", "feComposite", "feColorMatrix", "feGaussianBlur")

        /** The resolution (of `sx`×`sy`) a graph needs whose result is one large blur: σ 8 pixels of the grid, stretched back,
         *  is the same picture to within 2-3 of 255 levels (the Swift twin's comment says which graphs; lockstep). */
        fun softScale(filters: List<NNSVGFilter>, sx: Float, sy: Float): Float {
            val f = filters.singleOrNull() ?: return 1f
            val last = f.primitives.lastOrNull() ?: return 1f
            val s = last.subregion
            val r = f.region
            if (last.kind != "feGaussianBlur" || last.values.size < 2 || s.left > r.left + 0.01f || s.top > r.top + 0.01f ||
                s.right < r.right - 0.01f || s.bottom < r.bottom - 0.01f || f.primitives.any { it.kind !in SOFT }) return 1f
            val sigma = kotlin.math.min(last.values[0] * sx, last.values[1] * sy)
            return if (sigma > 16f) 8f / sigma else 1f
        }
    }

    /** A user-space rect as pixel bounds of the grid (clamped): x0, y0, x1, y1. */
    private fun pixels(r: RectF): IntArray {
        fun c(v: Float, n: Int) = swiftRound(v).coerceIn(0, n)
        return intArrayOf(c((r.left - grid.left) * sx, w), c((r.top - grid.top) * sy, h), c((r.right - grid.left) * sx, w), c((r.bottom - grid.top) * sy, h))
    }

    fun run(f: NNSVGFilter, source: NNSVGFilterImage): NNSVGFilterImage {
        // the inputs by name ("" for the previous result), each converted at most once per color space
        val results = HashMap<String, NNSVGFilterImage>()
        val other = HashMap<String, NNSVGFilterImage>()
        results["SourceGraphic"] = source.converted(false)
        fun input(name: String?, linear: Boolean): NNSVGFilterImage {
            var key = name ?: ""
            when (key) {
                "SourceAlpha" -> if (results[key] == null) {
                    val src = results["SourceGraphic"]!!.px
                    results[key] = NNSVGFilterImage(w, h).also { var i = 3; while (i < it.px.size) { it.px[i] = src[i]; i += 4 } }
                }
                "BackgroundImage", "BackgroundAlpha", "FillPaint", "StrokePaint" -> return NNSVGFilterImage(w, h, linear)
                else -> if (results[key] == null) key = if (results[""] == null) "SourceGraphic" else ""
            }
            val img = results[key]!!
            if (img.linear == linear) return img
            return other.getOrPut(key) { img.converted(linear) }
        }
        val regions = HashMap<String, RectF>() // the results' subregions (feTile repeats its input's)
        val tainted = HashSet<String>() // tainted results (§6): a displacement map from one is not applied
        // an unknown name is the previous result, as input() reads it
        fun isTainted(name: String?): Boolean {
            val key = name ?: ""
            if (key == "SourceGraphic" || key == "SourceAlpha") return false
            return tainted.contains(if (key != "" && results[key] != null) key else "")
        }
        for (p in f.primitives) {
            val sub = RectF(p.subregion)
            if (!sub.intersect(f.region)) sub.setEmpty()
            val ins: List<String?> = when (p.kind) {
                "feFlood", "feTurbulence", "feImage" -> emptyList()
                "feMerge" -> p.inputs
                "feComposite", "feBlend" -> listOf(p.input, p.input2)
                "feDisplacementMap" -> if (isTainted(p.input2)) listOf(p.input) else listOf(p.input, p.input2)
                else -> listOf(p.input)
            }
            val taint = p.tainted || ins.any { isTainted(it) }
            var out = when {
                p.kind == "feTile" -> tile(input(p.input, p.linear), regions[p.input ?: ""] ?: f.region, sub)
                p.kind == "feDisplacementMap" && isTainted(p.input2) -> input(p.input, p.linear) // §15.13: a tainted map is not applied
                else -> apply(p, ::input, sub)
            }
            val b = clipBounds(sub)
            if (b != null) {
                if (results.containsValue(out) || other.containsValue(out)) out = out.copy() // a shared input
                clip(out, b)
            }
            results[""] = out
            other.remove("")
            regions[""] = sub
            if (taint) tainted.add("") else tainted.remove("")
            p.result?.let { if (it.isNotEmpty() && it != "SourceGraphic" && it != "SourceAlpha") {
                results[it] = out; other.remove(it); regions[it] = sub
                if (taint) tainted.add(it) else tainted.remove(it)
            } }
        }
        val previous = results[""]
        var out = (previous ?: NNSVGFilterImage(w, h)).converted(false)
        val b = clipBounds(f.region)
        if (b != null) {
            if (out === previous || out === results["SourceGraphic"]) out = out.copy()
            clip(out, b)
        }
        return out
    }

    /** The pixel bounds of `r`, or null when it covers the grid (nothing to clear). */
    private fun clipBounds(r: RectF): IntArray? {
        val b = if (r.isEmpty) intArrayOf(0, 0, 0, 0) else pixels(r)
        return if (b[0] > 0 || b[1] > 0 || b[2] < w || b[3] < h) b else null
    }

    /** Clears the pixels outside the pixel bounds `b`. */
    private fun clip(img: NNSVGFilterImage, b: IntArray) {
        for (y in 0 until h) {
            val row = y * w * 4
            if (y < b[1] || y >= b[3] || b[2] <= b[0]) { img.px.fill(0f, row, row + w * 4); continue }
            img.px.fill(0f, row, row + b[0] * 4)
            img.px.fill(0f, row + b[2] * 4, row + w * 4)
        }
    }

    private fun apply(p: NNSVGFilterPrimitive, input: (String?, Boolean) -> NNSVGFilterImage, area: RectF): NNSVGFilterImage {
        val v = p.values
        fun at(i: Int) = if (v.size > i) v[i] else 0f
        return when (p.kind) {
            "feFlood" -> flood(p.color, p.linear)
            "feOffset" -> offset(input(p.input, p.linear), at(0), at(1))
            "feGaussianBlur" -> blur(input(p.input, p.linear), at(0), at(1))
            "feColorMatrix" -> colorMatrix(input(p.input, p.linear), p.mode, v)
            "feComponentTransfer" -> componentTransfer(input(p.input, p.linear), p.functions)
            "feComposite" -> composite(input(p.input, p.linear), input(p.input2, p.linear), p.mode, v)
            "feBlend" -> blend(input(p.input, p.linear), input(p.input2, p.linear), p.mode)
            "feMerge" -> {
                if (p.inputs.isEmpty()) return NNSVGFilterImage(w, h, p.linear)
                var out = input(p.inputs[0], p.linear) // the first node over transparent black: itself
                for (n in p.inputs.drop(1)) out = composite(input(n, p.linear), out, "over", FloatArray(0))
                out
            }
            "feDropShadow" -> {
                val src = input(p.input, p.linear)
                val shadow = offset(blur(src, v[2], v[3]), v[0], v[1])
                composite(src, composite(flood(p.color, p.linear), shadow, "in", FloatArray(0)), "over", FloatArray(0))
            }
            "feImage" -> p.image?.let { draw(it).converted(p.linear) } ?: NNSVGFilterImage(w, h, p.linear)
            "feTurbulence" -> turbulence(p, area)
            "feMorphology" -> morphology(input(p.input, p.linear), p.mode == "dilate", at(0), at(1))
            "feConvolveMatrix" -> convolve(input(p.input, p.linear), p, area)
            "feDisplacementMap" -> displace(input(p.input, p.linear), input(p.input2, p.linear), at(0), p.mode)
            "feDiffuseLighting", "feSpecularLighting" -> lighting(input(p.input, p.linear), p, area)
            else -> input(p.input, p.linear) // not drawn: its input
        }
    }

    // MARK: Primitives

    private fun flood(c: NNColor, linear: Boolean): NNSVGFilterImage {
        val img = NNSVGFilterImage(w, h, linear)
        val a = c.a.toFloat()
        if (a == 0f) return img
        val rgb = floatArrayOf(c.r.toFloat(), c.g.toFloat(), c.b.toFloat()).map { it.coerceIn(0f, 1f) }.map { if (linear) NNSVGFilterImage.toLinear(it) else it }
        var i = 0
        while (i < img.px.size) { img.px[i] = rgb[0] * a; img.px[i + 1] = rgb[1] * a; img.px[i + 2] = rgb[2] * a; img.px[i + 3] = a; i += 4 }
        return img
    }

    private fun offset(src: NNSVGFilterImage, dx: Float, dy: Float): NNSVGFilterImage {
        val ox = swiftRound(dx * sx)
        val oy = swiftRound(dy * sy)
        if (ox == 0 && oy == 0) return src
        val out = NNSVGFilterImage(w, h, src.linear)
        val x0 = max(ox, 0)
        val x1 = min(w + ox, w)
        if (x0 >= x1) return out
        for (y in max(oy, 0) until min(h + oy, h)) System.arraycopy(src.px, ((y - oy) * w + x0 - ox) * 4, out.px, (y * w + x0) * 4, (x1 - x0) * 4)
        return out
    }

    /** Filter Effects 1 §15.17: σ in user units (negative: 0; both 0: the input). */
    private fun blur(src: NNSVGFilterImage, stdX: Float, stdY: Float): NNSVGFilterImage {
        val ax = max(stdX, 0f) * sx
        val ay = max(stdY, 0f) * sy
        if (ax <= 0 && ay <= 0) return src
        val img = src.copy()
        if (ax > 0) pass(img, ax, true)
        if (ay > 0) pass(img, ay, false)
        return img
    }

    private fun pass(img: NNSVGFilterImage, sigma: Float, horizontal: Boolean) {
        val n = if (horizontal) w else h
        val lines = if (horizontal) h else w
        val step = if (horizontal) 4 else w * 4
        // two line buffers swapped through `pair` (no captured var: the JIT reads plain locals in the inner loops)
        val pair = arrayOf(FloatArray(n * 4), FloatArray(n * 4))
        val px = img.px
        val next = if (horizontal) w * 4 else 4
        fun load(l: Int, line: FloatArray) {
            var j = l * next
            if (horizontal) return System.arraycopy(px, j, line, 0, line.size)
            for (k in 0 until n) { line[k * 4] = px[j]; line[k * 4 + 1] = px[j + 1]; line[k * 4 + 2] = px[j + 2]; line[k * 4 + 3] = px[j + 3]; j += step }
        }
        fun store(l: Int, line: FloatArray) {
            var j = l * next
            if (horizontal) return System.arraycopy(line, 0, px, j, line.size)
            for (k in 0 until n) { px[j] = line[k * 4]; px[j + 1] = line[k * 4 + 1]; px[j + 2] = line[k * 4 + 2]; px[j + 3] = line[k * 4 + 3]; j += step }
        }
        if (sigma < 2) { // a true Gaussian
            val r = ceil(sigma * 3).toInt()
            val kernel = FloatArray(2 * r + 1) { exp(-((it - r) * (it - r)).toFloat() / (2 * sigma * sigma)) }
            val sum = kernel.sum()
            for (i in kernel.indices) kernel[i] /= sum
            val line = pair[0]
            val tmp = pair[1]
            for (l in 0 until lines) {
                load(l, line)
                for (k in 0 until n) {
                    var a0 = 0f; var a1 = 0f; var a2 = 0f; var a3 = 0f
                    for (t in -r..r) {
                        if (k + t < 0 || k + t >= n) continue
                        val q = kernel[t + r]
                        val j = (k + t) * 4
                        a0 += line[j] * q; a1 += line[j + 1] * q; a2 += line[j + 2] * q; a3 += line[j + 3] * q
                    }
                    tmp[k * 4] = a0; tmp[k * 4 + 1] = a1; tmp[k * 4 + 2] = a2; tmp[k * 4 + 3] = a3
                }
                store(l, tmp)
            }
            return
        }
        if (!sigma.isFinite() || sigma <= 0f) return
        val cappedSigma = min(sigma, max(n, 1) * 4f)
        val d = max(1, floor(cappedSigma * 3 * sqrt(2 * Math.PI.toFloat()) / 4 + 0.5f).toInt())
        // three box blurs: d odd, centered; d even, two of size d off-center (left, then right) and one of d + 1
        val boxes = if (d % 2 == 1) List(3) { Pair((d - 1) / 2, (d - 1) / 2) } else listOf(Pair(d / 2, d / 2 - 1), Pair(d / 2 - 1, d / 2), Pair(d / 2, d / 2))
        // Straight edges and transparent margins often give identical adjacent scanlines. Three passes
        // leave the previous result in pair[1]. Compare the entire input, including premultiplied RGB.
        val previous = FloatArray(n * 4)
        for (l in 0 until lines) {
            load(l, pair[0])
            if (pair[0].contentEquals(previous)) {
                store(l, pair[1])
                continue
            }
            pair[0].copyInto(previous)
            var from = 0
            for ((left, right) in boxes) {
                val line = pair[from]
                val tmp = pair[1 - from]
                val size = (left + right + 1).toFloat()
                var a0 = 0f; var a1 = 0f; var a2 = 0f; var a3 = 0f
                for (t in -left..right) {
                    if (t < 0 || t >= n) continue
                    a0 += line[t * 4]; a1 += line[t * 4 + 1]; a2 += line[t * 4 + 2]; a3 += line[t * 4 + 3]
                }
                for (k in 0 until n) {
                    tmp[k * 4] = a0 / size; tmp[k * 4 + 1] = a1 / size; tmp[k * 4 + 2] = a2 / size; tmp[k * 4 + 3] = a3 / size
                    val add = k + right + 1
                    val sub = k - left
                    if (add < n) { a0 += line[add * 4]; a1 += line[add * 4 + 1]; a2 += line[add * 4 + 2]; a3 += line[add * 4 + 3] }
                    if (sub >= 0) { a0 -= line[sub * 4]; a1 -= line[sub * 4 + 1]; a2 -= line[sub * 4 + 2]; a3 -= line[sub * 4 + 3] }
                }
                from = 1 - from
            }
            store(l, pair[from])
        }
    }

    /** On unpremultiplied components; `values`: the type's (matrix: 20, saturate: 1, hueRotate: 1 in degrees). */
    private fun colorMatrix(src: NNSVGFilterImage, type: String, values: FloatArray): NNSVGFilterImage {
        val m: FloatArray = when (type) {
            "saturate" -> {
                val s = values.firstOrNull() ?: 1f
                floatArrayOf(0.213f + 0.787f * s, 0.715f - 0.715f * s, 0.072f - 0.072f * s, 0f, 0f,
                    0.213f - 0.213f * s, 0.715f + 0.285f * s, 0.072f - 0.072f * s, 0f, 0f,
                    0.213f - 0.213f * s, 0.715f - 0.715f * s, 0.072f + 0.928f * s, 0f, 0f, 0f, 0f, 0f, 1f, 0f)
            }
            "hueRotate" -> {
                val a = (values.firstOrNull() ?: 0f) * Math.PI.toFloat() / 180
                val c = cos(a)
                val s = sin(a)
                floatArrayOf(0.213f + c * 0.787f - s * 0.213f, 0.715f - c * 0.715f - s * 0.715f, 0.072f - c * 0.072f + s * 0.928f, 0f, 0f,
                    0.213f - c * 0.213f + s * 0.143f, 0.715f + c * 0.285f + s * 0.140f, 0.072f - c * 0.072f - s * 0.283f, 0f, 0f,
                    0.213f - c * 0.213f - s * 0.787f, 0.715f - c * 0.715f + s * 0.715f, 0.072f + c * 0.928f + s * 0.072f, 0f, 0f, 0f, 0f, 0f, 1f, 0f)
            }
            "luminanceToAlpha" -> floatArrayOf(0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0.2125f, 0.7154f, 0.0721f, 0f, 0f)
            else -> if (values.size == 20) values else return src
        }
        // An alpha-only matrix (e.g. creating a shadow mask) needs neither RGB nor unpremultiplication.
        if ((0 until 18).all { m[it] == 0f }) {
            val out = NNSVGFilterImage(w, h, src.linear)
            var i = 3
            while (i < src.px.size) {
                val a = src.px[i]
                out.px[i] = (m[18] * (if (a > 0) a else 0f) + m[19]).coerceIn(0f, 1f)
                i += 4
            }
            return out
        }
        val out = src.copy()
        val c = FloatArray(4)
        val r = FloatArray(4)
        var i = 0
        while (i < src.px.size) {
            val a = src.px[i + 3]
            if (a > 0) { c[0] = src.px[i] / a; c[1] = src.px[i + 1] / a; c[2] = src.px[i + 2] / a; c[3] = a } else c.fill(0f)
            for (row in 0 until 4) r[row] = (m[row * 5] * c[0] + m[row * 5 + 1] * c[1] + m[row * 5 + 2] * c[2] + m[row * 5 + 3] * c[3] + m[row * 5 + 4]).coerceIn(0f, 1f)
            out.px[i] = r[0] * r[3]; out.px[i + 1] = r[1] * r[3]; out.px[i + 2] = r[2] * r[3]; out.px[i + 3] = r[3]
            i += 4
        }
        return out
    }

    private fun componentTransfer(src: NNSVGFilterImage, fns: List<Pair<String, FloatArray>>): NNSVGFilterImage {
        val types = IntArray(fns.size) { listOf("table", "discrete", "linear", "gamma").indexOf(fns[it].first) }
        fun f(k: Int, rawC: Float): Float {
            if (k >= fns.size) return rawC
            val c = if (rawC.isFinite()) rawC.coerceIn(0f, 1f) else 0f
            val v = fns[k].second
            return when (types[k]) {
                0 -> {
                    if (v.size <= 1) return v.firstOrNull() ?: c
                    val n = (v.size - 1).toFloat()
                    val i = (c * n).toInt().coerceIn(0, v.size - 2)
                    v[i] + (c - i / n) * n * (v[i + 1] - v[i])
                }
                1 -> if (v.isEmpty()) c else v[(c * v.size).toInt().coerceIn(0, v.size - 1)]
                2 -> if (v.size >= 2) v[0] * c + v[1] else c
                3 -> if (v.size >= 5) v[2] * c.pow(v[3]) + v[4] else c
                else -> c
            }
        }
        val out = src.copy()
        var i = 0
        while (i < src.px.size) {
            val a0 = src.px[i + 3]
            val a = f(3, a0).coerceIn(0f, 1f)
            for (k in 0 until 3) out.px[i + k] = f(k, if (a0 > 0) src.px[i + k] / a0 else 0f).coerceIn(0f, 1f) * a
            out.px[i + 3] = a
            i += 4
        }
        return out
    }

    /** Porter-Duff of `a` (in) onto `b` (in2), or arithmetic (k1…k4), premultiplied. */
    private fun composite(a: NNSVGFilterImage, b: NNSVGFilterImage, op: String, k: FloatArray): NNSVGFilterImage {
        if (op == "over") return over(a, b)
        val out = NNSVGFilterImage(w, h, a.linear)
        fun kk(i: Int) = if (k.size > i) k[i] else 0f
        val k1 = kk(0); val k2 = kk(1); val k3 = kk(2); val k4 = kk(3)
        val code = listOf("over", "in", "out", "atop", "xor", "lighter", "arithmetic").indexOf(op).coerceAtLeast(0)
        val ap = a.px
        val bp = b.px
        val o = out.px
        var i = 0
        while (i < ap.size) {
            val aa = ap[i + 3]
            val ab = bp[i + 3]
            for (c in i until i + 4) {
                val x = ap[c]
                val y = bp[c]
                o[c] = when (code) {
                    1 -> x * ab
                    2 -> x * (1 - ab)
                    3 -> x * ab + y * (1 - aa)
                    4 -> x * (1 - ab) + y * (1 - aa)
                    5 -> min(x + y, 1f)
                    6 -> (k1 * x * y + k2 * x + k3 * y + k4).coerceIn(0f, 1f)
                    else -> x + y * (1 - aa) // over
                }
            }
            if (code == 6) for (c in i until i + 3) o[c] = min(o[c], o[i + 3])
            i += 4
        }
        return out
    }

    /** Premultiplied source-over for feComposite, feMerge and feDropShadow. */
    private fun over(a: NNSVGFilterImage, b: NNSVGFilterImage): NNSVGFilterImage {
        val out = NNSVGFilterImage(w, h, a.linear)
        val x = a.px
        val y = b.px
        val o = out.px
        var i = 0
        while (i < o.size) {
            val t = 1f - x[i + 3]
            o[i] = x[i] + y[i] * t
            o[i + 1] = x[i + 1] + y[i + 1] * t
            o[i + 2] = x[i + 2] + y[i + 2] * t
            o[i + 3] = x[i + 3] + y[i + 3] * t
            i += 4
        }
        return out
    }

    /** Compositing 1 §10: `a` (in, the source) blended onto `b` (in2, the backdrop). */
    private fun blend(a: NNSVGFilterImage, b: NNSVGFilterImage, mode: String): NNSVGFilterImage {
        val code = listOf("normal", "multiply", "screen", "darken", "lighten", "overlay", "hard-light", "color-dodge", "color-burn",
            "soft-light", "difference", "exclusion").indexOf(mode).coerceAtLeast(0)
        // Keep Swift's operation order even for normal. Using over() can round 0.5 below a discrete transfer cutoff.
        fun mix(cb: Float, cs: Float): Float = when (code) {
            1 -> cb * cs
            2 -> cb + cs - cb * cs
            3 -> min(cb, cs)
            4 -> max(cb, cs)
            5 -> if (cb <= 0.5f) 2 * cb * cs else 1 - 2 * (1 - cb) * (1 - cs)
            6 -> if (cs <= 0.5f) 2 * cb * cs else 1 - 2 * (1 - cb) * (1 - cs)
            7 -> if (cb == 0f) 0f else if (cs >= 1) 1f else min(1f, cb / (1 - cs))
            8 -> if (cb >= 1) 1f else if (cs <= 0) 0f else 1 - min(1f, (1 - cb) / cs)
            9 -> if (cs <= 0.5f) cb - (1 - 2 * cs) * cb * (1 - cb) else {
                val d = if (cb <= 0.25f) ((16 * cb - 12) * cb + 4) * cb else sqrt(cb)
                cb + (2 * cs - 1) * (d - cb)
            }
            10 -> abs(cb - cs)
            11 -> cb + cs - 2 * cb * cs
            else -> cs // normal
        }
        val out = NNSVGFilterImage(w, h, a.linear)
        val ap = a.px
        val bp = b.px
        val o = out.px
        var i = 0
        while (i < ap.size) {
            val asrc = ap[i + 3]
            val ab = bp[i + 3]
            for (c in i until i + 3) {
                val cs = if (asrc > 0) ap[c] / asrc else 0f
                val cb = if (ab > 0) bp[c] / ab else 0f
                o[c] = ap[c] * (1 - ab) + bp[c] * (1 - asrc) + asrc * ab * mix(cb, cs)
            }
            o[i + 3] = asrc + ab * (1 - asrc)
            i += 4
        }
        return out
    }

    // MARK: Generators and kernels

    /** The pixel bounds of a user-space rect within the grid. */
    private fun bounds(r: RectF): IntArray = if (r.isEmpty) intArrayOf(0, 0, 0, 0) else pixels(r)

    /** §15.20: Perlin turbulence at each pixel's center in user space, per channel, over the subregion (the stitching
     *  tile); fractalNoise maps the sum from −1…1 to 0…1, turbulence takes it as it is. Unpremultiplied, then premultiplied. */
    private fun turbulence(p: NNSVGFilterPrimitive, area: RectF): NNSVGFilterImage {
        val out = NNSVGFilterImage(w, h, p.linear)
        val v = p.values
        if (v.size < 5) return out
        val noise = NNSVGTurbulence(v[3].toInt())
        val fractal = p.mode == "fractalNoise"
        val octaves = v[2].toInt()
        val stitch = v[4] != 0f
        val b = bounds(area)
        val px = out.px
        val c = FloatArray(4)
        for (y in b[1] until max(b[3], b[1])) for (x in b[0] until max(b[2], b[0])) {
            val ux = grid.left.toDouble() + (x + 0.5) / sx
            val uy = grid.top.toDouble() + (y + 0.5) / sy
            for (ch in 0 until 4) {
                val t = noise.turbulence(ch, ux, uy, v[0].toDouble(), v[1].toDouble(), octaves, fractal, stitch, p.subregion)
                c[ch] = (if (fractal) (t + 1) / 2 else t).coerceIn(0.0, 1.0).toFloat()
            }
            val i = (y * w + x) * 4
            px[i] = c[0] * c[3]; px[i + 1] = c[1] * c[3]; px[i + 2] = c[2] * c[3]; px[i + 3] = c[3]
        }
        return out
    }

    /** §15.16: the per-channel minimum (erode) or maximum (dilate) over a (2rx+1)×(2ry+1) window (user units; transparent
     *  black outside the grid), as two passes; a radius ≤ 0 disables it (its input). */
    private fun morphology(src: NNSVGFilterImage, dilate: Boolean, rx: Float, ry: Float): NNSVGFilterImage {
        if (rx <= 0f || ry <= 0f) return src
        val img = src.copy()
        fun pass(r: Int, horizontal: Boolean) {
            if (r <= 0) return
            val n = if (horizontal) w else h
            val lines = if (horizontal) h else w
            val step = if (horizontal) 4 else w * 4
            val next = if (horizontal) w * 4 else 4
            val line = FloatArray(n * 4)
            val px = img.px
            for (l in 0 until lines) {
                var j = l * next
                for (k in 0 until n) { for (c in 0 until 4) line[k * 4 + c] = px[j + c]; j += step }
                j = l * next
                for (k in 0 until n) {
                    val lo = k - r
                    val hi = k + r
                    for (c in 0 until 4) {
                        var m = if ((lo < 0 || hi >= n) && !dilate) 0f else line[max(lo, 0) * 4 + c]
                        var t = max(lo, 0)
                        while (t <= min(hi, n - 1)) { val q = line[t * 4 + c]; m = if (dilate) max(m, q) else min(m, q); t++ }
                        px[j + c] = m
                    }
                    j += step
                }
            }
        }
        pass(swiftRound(rx * sx), true)
        pass(swiftRound(ry * sy), false)
        return img
    }

    /** §15.12: the kernel (its taps one user unit apart, centred at target) over the input, divided, plus the bias (on
     *  every channel, as Chrome and Firefox: a transparent area takes it too), the edges by edgeMode within the subregion;
     *  preserveAlpha: on unpremultiplied color, the alpha kept. An invalid kernel passes the input through. */
    private fun convolve(src: NNSVGFilterImage, p: NNSVGFilterPrimitive, area: RectF): NNSVGFilterImage {
        val q = p.params
        if (q.size < 7) return src
        val ox = q[0].toInt(); val oy = q[1].toInt(); val tx = q[2].toInt(); val ty = q[3].toInt()
        val kernel = p.values
        if (ox <= 0 || oy <= 0 || kernel.size != ox * oy || tx < 0 || tx >= ox || ty < 0 || ty >= oy) return src
        val divisor = if (q[4] == 0f) 1f else q[4]
        val bias = q[5]
        val keepAlpha = q[6] != 0f
        val b = bounds(area)
        if (b[2] <= b[0] || b[3] <= b[1]) return NNSVGFilterImage(w, h, src.linear)
        val dx = IntArray(ox) { swiftRound((it - tx) * sx) }
        val dy = IntArray(oy) { swiftRound((it - ty) * sy) }
        val edge = if (p.mode == "wrap") 2 else if (p.mode == "none") 0 else 1
        val out = NNSVGFilterImage(w, h, src.linear)
        val s = src.px
        val o = out.px
        val bw = b[2] - b[0]
        val bh = b[3] - b[1]
        for (y in b[1] until b[3]) for (x in b[0] until b[2]) {
            var a0 = 0f; var a1 = 0f; var a2 = 0f; var a3 = 0f
            for (i in 0 until oy) {
                var yy = y + dy[i]
                if (yy < b[1] || yy >= b[3]) {
                    if (edge == 0) continue
                    yy = if (edge == 1) yy.coerceIn(b[1], b[3] - 1) else b[1] + ((yy - b[1]) % bh + bh) % bh
                }
                for (j in 0 until ox) {
                    var xx = x + dx[j]
                    if (xx < b[0] || xx >= b[2]) {
                        if (edge == 0) continue
                        xx = if (edge == 1) xx.coerceIn(b[0], b[2] - 1) else b[0] + ((xx - b[0]) % bw + bw) % bw
                    }
                    val k = kernel[(oy - 1 - i) * ox + (ox - 1 - j)]
                    val t = (yy * w + xx) * 4
                    if (keepAlpha) {
                        val a = s[t + 3]
                        if (a > 0) { a0 += s[t] / a * k; a1 += s[t + 1] / a * k; a2 += s[t + 2] / a * k }
                    } else { a0 += s[t] * k; a1 += s[t + 1] * k; a2 += s[t + 2] * k; a3 += s[t + 3] * k }
                }
            }
            val i = (y * w + x) * 4
            if (keepAlpha) {
                val a = s[i + 3]
                o[i] = (a0 / divisor + bias).coerceIn(0f, 1f) * a; o[i + 1] = (a1 / divisor + bias).coerceIn(0f, 1f) * a
                o[i + 2] = (a2 / divisor + bias).coerceIn(0f, 1f) * a; o[i + 3] = a
            } else {
                val a = (a3 / divisor + bias).coerceIn(0f, 1f)
                o[i] = (a0 / divisor + bias).coerceIn(0f, a); o[i + 1] = (a1 / divisor + bias).coerceIn(0f, a)
                o[i + 2] = (a2 / divisor + bias).coerceIn(0f, a); o[i + 3] = a
            }
        }
        return out
    }

    /** §15.13: each pixel taken from `src` at an offset of scale × (channel − 0.5) of the map (in2, unpremultiplied), per
     *  axis; transparent black outside the grid. `channels`: the x and y selectors' letters. */
    private fun displace(src: NNSVGFilterImage, map: NNSVGFilterImage, scale: Float, channels: String): NNSVGFilterImage {
        fun index(c: Char?) = when (c) { 'R' -> 0; 'G' -> 1; 'B' -> 2; else -> 3 }
        val cx = index(channels.getOrNull(0))
        val cy = index(channels.getOrNull(1))
        val out = NNSVGFilterImage(w, h, src.linear)
        val kx = scale * sx
        val ky = scale * sy
        val s = src.px
        val m = map.px
        val o = out.px
        for (y in 0 until h) for (x in 0 until w) {
            val i = (y * w + x) * 4
            val a = m[i + 3]
            val vx = if (cx == 3) a else if (a > 0) m[i + cx] / a else 0f
            val vy = if (cy == 3) a else if (a > 0) m[i + cy] / a else 0f
            val px = x + floor(kx * (vx - 0.5f)).toInt()
            val py = y + floor(ky * (vy - 0.5f)).toInt()
            if (px < 0 || px >= w || py < 0 || py >= h) continue
            val j = (py * w + px) * 4
            o[i] = s[j]; o[i + 1] = s[j + 1]; o[i + 2] = s[j + 2]; o[i + 3] = s[j + 3]
        }
        return out
    }

    /** §15.22: the input's subregion repeated over the primitive's. */
    private fun tile(src: NNSVGFilterImage, r: RectF, area: RectF): NNSVGFilterImage {
        val ri = RectF(r)
        if (!ri.intersect(grid)) ri.setEmpty()
        val t = bounds(ri)
        val b = bounds(area)
        val tw = t[2] - t[0]
        val th = t[3] - t[1]
        val out = NNSVGFilterImage(w, h, src.linear)
        if (tw <= 0 || th <= 0) return out
        val s = src.px
        val o = out.px
        for (y in b[1] until max(b[3], b[1])) {
            val sy = t[1] + ((y - t[1]) % th + th) % th
            for (x in b[0] until max(b[2], b[0])) {
                val sx = t[0] + ((x - t[0]) % tw + tw) % tw
                val i = (y * w + x) * 4
                val j = (sy * w + sx) * 4
                o[i] = s[j]; o[i + 1] = s[j + 1]; o[i + 2] = s[j + 2]; o[i + 3] = s[j + 3]
            }
        }
        return out
    }

    /** §15.14 and §15.21: the input's alpha as a height map (surfaceScale; Sobel normals over grid pixels, the edges
     *  duplicated), lit by the light source in lighting-color. Diffuse: kd · N·L, opaque. Specular: ks · (N·H)^exponent,
     *  its alpha the largest channel (stored as premultiplied, as Chrome). Lights are placed in grid pixels. */
    private fun lighting(src: NNSVGFilterImage, p: NNSVGFilterPrimitive, area: RectF): NNSVGFilterImage {
        val out = NNSVGFilterImage(w, h, p.linear)
        val light = p.light ?: return out
        if (p.values.size < 3) return out
        val specular = p.kind == "feSpecularLighting"
        val surface = p.values[0]
        val k = p.values[1]
        val exponent = p.values[2].coerceIn(1f, 128f)
        val rgb = floatArrayOf(p.color.r.toFloat(), p.color.g.toFloat(), p.color.b.toFloat()).map { it.coerceIn(0f, 1f) }
            .map { if (p.linear) NNSVGFilterImage.toLinear(it) else it }.toFloatArray()
        val lv = light.second
        val kind = light.first
        val zs = sqrt(sx * sy)
        fun at(x: Float, y: Float, z: Float) = floatArrayOf((x - grid.left) * sx, (y - grid.top) * sy, z * zs)
        val pos = if (kind == "distant") floatArrayOf(0f, 0f, 0f) else at(lv[0], lv[1], lv[2])
        val target = if (kind == "spot" && lv.size >= 8) at(lv[3], lv[4], lv[5]) else floatArrayOf(0f, 0f, 0f)
        val sd = floatArrayOf(target[0] - pos[0], target[1] - pos[1], target[2] - pos[2])
        val sl = sqrt(sd[0] * sd[0] + sd[1] * sd[1] + sd[2] * sd[2])
        if (sl > 0) for (i in 0 until 3) sd[i] /= sl
        val spotExp = if (lv.size >= 8) lv[6] else 1f
        val cone = if (lv.size >= 8 && !lv[7].isNaN()) cos(abs(lv[7]) * Math.PI.toFloat() / 180) else -2f
        val az = (lv.getOrNull(0) ?: 0f) * Math.PI.toFloat() / 180
        val el = (lv.getOrNull(1) ?: 0f) * Math.PI.toFloat() / 180
        val distant = floatArrayOf(cos(az) * cos(el), sin(az) * cos(el), sin(el))
        val b = bounds(area)
        val s = src.px
        val o = out.px
        fun a(x: Int, y: Int) = s[(y.coerceIn(0, h - 1) * w + x.coerceIn(0, w - 1)) * 4 + 3]
        val color = FloatArray(3)
        val l = FloatArray(3)
        for (y in b[1] until max(b[3], b[1])) for (x in b[0] until max(b[2], b[0])) {
            val nx = -surface / 4 * ((a(x + 1, y - 1) + 2 * a(x + 1, y) + a(x + 1, y + 1)) - (a(x - 1, y - 1) + 2 * a(x - 1, y) + a(x - 1, y + 1)))
            val ny = -surface / 4 * ((a(x - 1, y + 1) + 2 * a(x, y + 1) + a(x + 1, y + 1)) - (a(x - 1, y - 1) + 2 * a(x, y - 1) + a(x + 1, y - 1)))
            val nl = sqrt(nx * nx + ny * ny + 1)
            val n0 = nx / nl; val n1 = ny / nl; val n2 = 1 / nl
            l[0] = distant[0]; l[1] = distant[1]; l[2] = distant[2]
            color[0] = rgb[0]; color[1] = rgb[1]; color[2] = rgb[2]
            if (kind != "distant") {
                val z = surface * a(x, y)
                l[0] = pos[0] - (x + 0.5f); l[1] = pos[1] - (y + 0.5f); l[2] = pos[2] - z
                val dl = sqrt(l[0] * l[0] + l[1] * l[1] + l[2] * l[2])
                if (dl > 0) for (i in 0 until 3) l[i] /= dl
                if (kind == "spot") {
                    val minus = -(l[0] * sd[0] + l[1] * sd[1] + l[2] * sd[2])
                    val f = if (minus <= 0 || minus < cone) 0f else minus.pow(spotExp)
                    for (i in 0 until 3) color[i] *= f
                }
            }
            val i = (y * w + x) * 4
            if (specular) {
                var h0 = l[0]; var h1 = l[1]; var h2 = l[2] + 1
                val hl = sqrt(h0 * h0 + h1 * h1 + h2 * h2)
                if (hl > 0) { h0 /= hl; h1 /= hl; h2 /= hl }
                val f = k * max(n0 * h0 + n1 * h1 + n2 * h2, 0f).pow(exponent)
                val r = min(color[0] * f, 1f); val g = min(color[1] * f, 1f); val bl = min(color[2] * f, 1f)
                o[i] = r; o[i + 1] = g; o[i + 2] = bl; o[i + 3] = max(r, max(g, bl))
            } else {
                val f = k * max(n0 * l[0] + n1 * l[1] + n2 * l[2], 0f)
                o[i] = min(color[0] * f, 1f); o[i + 1] = min(color[1] * f, 1f); o[i + 2] = min(color[2] * f, 1f); o[i + 3] = 1f
            }
        }
        return out
    }

}

/** Swift's `.rounded()` (halves away from zero) as an Int, as the twin rounds pixel offsets. */
private fun swiftRound(v: Float): Int = dev.nextnative.model.NNSwift.rounded(v.toDouble()).toInt()

/** The Perlin noise of Filter Effects 1 §15.20, as its reference code (lattice and gradients from the seed). */
class NNSVGTurbulence(seed: Int) {
    private val lattice = IntArray(0x100 + 0x100 + 2)
    private val gx = Array(4) { DoubleArray(0x100 + 0x100 + 2) }
    private val gy = Array(4) { DoubleArray(0x100 + 0x100 + 2) }

    init {
        val m = 2147483647L; val a = 16807L; val q = 127773L; val r = 2836L
        var s = seed.toLong()
        if (s <= 0) s = -(s % (m - 1)) + 1
        if (s > m - 1) s = m - 1
        fun random(): Long { var v = a * (s % q) - r * (s / q); if (v <= 0) v += m; s = v; return v }
        for (k in 0 until 4) for (i in 0 until 0x100) {
            lattice[i] = i
            var x = (random() % 0x200 - 0x100).toDouble() / 0x100
            var y = (random() % 0x200 - 0x100).toDouble() / 0x100
            val len = sqrt(x * x + y * y)
            if (len > 0) { x /= len; y /= len }
            gx[k][i] = x; gy[k][i] = y
        }
        var i = 0xff
        while (i > 0) {
            val k = lattice[i]
            val j = (random() % 0x100).toInt()
            lattice[i] = lattice[j]; lattice[j] = k
            i--
        }
        for (n in 0 until 0x100 + 2) {
            lattice[0x100 + n] = lattice[n]
            for (k in 0 until 4) { gx[k][0x100 + n] = gx[k][n]; gy[k][0x100 + n] = gy[k][n] }
        }
    }

    private fun noise2(ch: Int, vx: Double, vy: Double, st: IntArray?): Double {
        val perlin = 4096.0
        var t = vx + perlin
        var bx0 = t.toInt() and 0xff
        var bx1 = (bx0 + 1) and 0xff
        val rx0 = t - t.toInt()
        val rx1 = rx0 - 1
        t = vy + perlin
        var by0 = t.toInt() and 0xff
        var by1 = (by0 + 1) and 0xff
        val ry0 = t - t.toInt()
        val ry1 = ry0 - 1
        if (st != null) {
            if (bx0 >= st[2]) bx0 -= st[0]
            if (bx1 >= st[2]) bx1 -= st[0]
            if (by0 >= st[3]) by0 -= st[1]
            if (by1 >= st[3]) by1 -= st[1]
        }
        bx0 = bx0 and 0xff; bx1 = bx1 and 0xff; by0 = by0 and 0xff; by1 = by1 and 0xff
        val i = lattice[bx0]
        val j = lattice[bx1]
        val b00 = lattice[i + by0]; val b10 = lattice[j + by0]; val b01 = lattice[i + by1]; val b11 = lattice[j + by1]
        val sx = rx0 * rx0 * (3 - 2 * rx0)
        val sy = ry0 * ry0 * (3 - 2 * ry0)
        val x = gx[ch]; val y = gy[ch]
        var u = rx0 * x[b00] + ry0 * y[b00]
        var v = rx1 * x[b10] + ry0 * y[b10]
        val a = u + sx * (v - u)
        u = rx0 * x[b01] + ry1 * y[b01]; v = rx1 * x[b11] + ry1 * y[b11]
        val b = u + sx * (v - u)
        return a + sy * (b - a)
    }

    /** The sum of the octaves at (`px`, `py`) (user space); `tile`: the stitching tile (the primitive subregion). */
    fun turbulence(ch: Int, px: Double, py: Double, fx0: Double, fy0: Double, octaves: Int, fractal: Boolean, stitching: Boolean, tile: RectF): Double {
        var fx = fx0
        var fy = fy0
        var st: IntArray? = null // width, height, wrapX, wrapY
        if (stitching) {
            val tw = tile.width().toDouble()
            val th = tile.height().toDouble()
            if (fx != 0.0) { val lo = floor(tw * fx) / tw; val hi = ceil(tw * fx) / tw; fx = if (fx / lo < hi / fx) lo else hi }
            if (fy != 0.0) { val lo = floor(th * fy) / th; val hi = ceil(th * fy) / th; fy = if (fy / lo < hi / fy) lo else hi }
            val sw = (tw * fx + 0.5).toInt()
            val sh = (th * fy + 0.5).toInt()
            st = intArrayOf(sw, sh, (tile.left * fx + 4096 + sw).toInt(), (tile.top * fy + 4096 + sh).toInt())
        }
        var sum = 0.0
        var vx = px * fx
        var vy = py * fy
        var ratio = 1.0
        for (o in 0 until max(octaves, 0)) {
            val n = noise2(ch, vx, vy, st)
            sum += (if (fractal) n else abs(n)) / ratio
            vx *= 2; vy *= 2; ratio *= 2
            if (st != null) { st[0] *= 2; st[2] = 2 * st[2] - 4096; st[1] *= 2; st[3] = 2 * st[3] - 4096 }
        }
        return sum
    }
}

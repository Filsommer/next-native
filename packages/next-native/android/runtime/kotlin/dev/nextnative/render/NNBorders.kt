// Border and outline styles side by side (CSS Backgrounds 3 §4.3, CSS UI 4 §5.3): each side is drawn in its own
// region (the trapezoid from the outer corners towards the middle, so the corners join diagonally) as bands across its
// width: `solid` one band, `double` the outer and inner thirds, `groove`/`ridge` two halves shaded like `inset`/
// `outset`, which darken the top and left sides (or the bottom and right ones) and lighten the others as Chrome does
// (Blink's CalculateBorderStyleColor, Color::Dark/Light), `dashed`/`dotted` a dashed stroke along the side's middle line.
// Shared by NNBoxView's borders and outline. Port of iOS DOM/NNBorders.swift.
package dev.nextnative.render

import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

internal object NNBorders {
    /** A band of one side: from `from` to `to` (fractions of the side's width, 0 = the outer edge), filled, or stroked
     *  along its middle with a dash pattern (`dashed`, `dotted`). */
    class Band(val from: Float, val to: Float, val color: Int, val dash: String?)

    /** The styles drawn shaded (`shade`). */
    val shaded = setOf("groove", "ridge", "inset", "outset")

    /** `shade`: a shading style's colour of the side (NNPaint.borderShade: the computed colour shaded, then filtered). */
    fun bands(style: String, side: Int, width: Float, color: Int, shade: (String) -> Int = { shade(color, side, it) }): List<Band> = when (style) {
        "double" -> if (width >= 3) { // whole-pixel stripes as Chrome's: an 8 px border is 3 + 2 + 3
            val t = Math.round(width / 3).toFloat() / width
            listOf(Band(0f, t, color, null), Band(1 - t, 1f, color, null))
        } else listOf(Band(0f, 1f, color, null))
        "groove", "ridge" -> {
            val outer = if (style == "groove") "inset" else "outset"
            val inner = if (style == "groove") "outset" else "inset"
            listOf(Band(0f, 0.5f, shade(outer), null), Band(0.5f, 1f, shade(inner), null))
        }
        "inset", "outset" -> listOf(Band(0f, 1f, shade(style), null))
        "dashed", "dotted" -> listOf(Band(0f, 1f, color, style))
        else -> listOf(Band(0f, 1f, color, null)) // solid
    }

    /** `inset`/`outset` shading of a packed ARGB colour: the top and left sides of an inset border are darker, the others
     *  lighter (reversed for outset); the NNColor overload below. */
    fun shade(c: Int, side: Int, style: String): Int {
        val o = shade(dev.nextnative.style.NNColor(((c shr 16) and 0xff) / 255.0, ((c shr 8) and 0xff) / 255.0, (c and 0xff) / 255.0), side, style)
        fun byte(x: Double) = (x * 255 + 0.5).toInt().coerceIn(0, 255)
        return (c and 0xff000000.toInt()) or (byte(o.r) shl 16) or (byte(o.g) shl 8) or byte(o.b)
    }

    /** As Blink's CalculateBorderStyleColor (Chrome 158, measured: cases/dark-outset.html of wpt-ext3-paint-tables): a
     *  colour too dark to darken (relative luminance at most #202020's) is lightened first, that is the dark side and it
     *  lightened again the light one (black: 84 / 168, #400000: 148 / 233); a colour near white keeps its value on the light
     *  side. iOS: NNBorders.shade. */
    fun shade(c: dev.nextnative.style.NNColor, side: Int, style: String): dev.nextnative.style.NNColor {
        val darken = (side == 0 || side == 3) == (style == "inset")
        if (luminance(c) <= 0.014443844) { // (each step truncated to 8 bits, as Blink's Color: #400000 148 then 233)
            fun q(x: dev.nextnative.style.NNColor) = dev.nextnative.style.NNColor(Math.floor(x.r * 255.999) / 255, Math.floor(x.g * 255.999) / 255, Math.floor(x.b * 255.999) / 255, x.a, x.displayP3)
            val base = q(light(c)); return if (darken) base else q(light(base))
        }
        if (darken) {
            if (c.r == 1.0 && c.g == 1.0 && c.b == 1.0) return dev.nextnative.style.NNColor(171 / 255.0, 171 / 255.0, 171 / 255.0, c.a, c.displayP3)
            val v = maxOf(c.r, c.g, c.b)
            val k = if (v == 0.0) 0.0 else max(0.0, (v - 0.33) / v)
            return dev.nextnative.style.NNColor(c.r * k, c.g * k, c.b * k, c.a, c.displayP3)
        }
        if (listOf(c.r, c.g, c.b).sumOf { ((it - 1) * 255) * ((it - 1) * 255) } <= 3.0 * 20 * 20) return c
        return light(c)
    }

    /** Blink's Color::Light: each channel scaled so the largest gains 0.33 (black: 84 gray). */
    private fun light(c: dev.nextnative.style.NNColor): dev.nextnative.style.NNColor {
        val v = maxOf(c.r, c.g, c.b)
        if (v == 0.0) return dev.nextnative.style.NNColor(84 / 255.0, 84 / 255.0, 84 / 255.0, c.a, c.displayP3)
        val k = min(1.0, v + 0.33) / v
        return dev.nextnative.style.NNColor(c.r * k, c.g * k, c.b * k, c.a, c.displayP3)
    }

    /** Relative luminance (sRGB channels linearized; Blink's Color::GetLuminance). */
    private fun luminance(c: dev.nextnative.style.NNColor): Double {
        fun lin(x: Double) = if (x <= 0.04045) x / 12.92 else Math.pow((x + 0.055) / 1.055, 2.4)
        return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
    }

    /** Blink's dash and gap for a dashed border `w` wide (StyledStrokeData's DashLengthRatio / DashGapRatio). */
    fun dash(w: Float): FloatArray = floatArrayOf(w * (if (w >= 3) 2 else 3), w * (if (w >= 3) 1 else 2))

    /** Blink's dash pattern for a straight dashed side `length` long (StyledStrokeData's DashEffectFromStrokeStyle, an
     *  open path): solid when two dashes do not fit, two dashes scaled to fit, else the dash count whose gap is
     *  closest to the nominal one (SelectBestDashGap), full dashes at both ends. */
    fun dashPattern(length: Float, width: Float): FloatArray? {
        val d = dash(width)
        if (length <= d[0] * 2) return null
        val two = 2 * d[0] + d[1]
        if (length <= two) return floatArrayOf(d[0] * length / two, d[1] * length / two)
        val fewer = kotlin.math.floor((length + d[1]) / (d[0] + d[1]))
        val more = fewer + 1
        val fewerGap = (length - fewer * d[0]) / (fewer - 1)
        val moreGap = (length - more * d[0]) / (more - 1)
        return floatArrayOf(d[0], if (moreGap <= 0 || abs(fewerGap - d[1]) < abs(moreGap - d[1])) fewerGap else moreGap)
    }

    /** Whether the four sides are drawn as one ring: same color and an unshaded style, and the same width unless solid
     *  (a solid ring takes each side's width; double thirds and dashes are per width). */
    fun alike(w: FloatArray, styles: Array<String>, colors: IntArray): Boolean =
        styles.all { it == styles[0] } && colors.all { it == colors[0] } && styles[0] in setOf("solid", "double", "dashed", "dotted") &&
            (styles[0] == "solid" || w.all { it == w[0] })

    /** Whether a side of `style` paints all of its region (bands across its whole width; Blink's
     *  BorderStyleFillsBorderArea, double drawn solid under 3 px): a side drawn before it runs into their shared corner
     *  unmitered and only this side's antialiased diagonal is drawn there, over it (Blink's BoxBorderPainter:
     *  WillOverdraw → kNoMiter). Two mitered sides each cover a joint pixel in part and let the background show through
     *  (up to a quarter of it: hairline seams along the diagonal). */
    fun fillsRegion(style: String, width: Float): Boolean =
        style in setOf("solid", "inset", "outset", "groove", "ridge") || (style == "double" && width < 3)

    /** Draws the sides over `rect` (the border box, or the outline's outer edge) with the side widths, styles, colors
     *  (ARGB, 0: not drawn) and the outer corner radii (x, y of top-left, top-right, bottom-right, bottom-left), device px. Each side
     *  in its region of the border area, in Blink's order (by alpha, then top, right, bottom, left; translucent groups in
     *  layers) and running unmitered into a corner whose later side `fillsRegion`, or all four at once when they are `alike` (no joints); dashes and dots fitted to each straight
     *  side as Blink's (full ones at both corners); `dashScale`: dashes of a border that many times as wide (a collapsed
     *  table border's half: the whole border's dashes). */
    fun draw(canvas: Canvas, rect: RectF, w: FloatArray, radii: FloatArray, styles: Array<String>, colors: IntArray, fill: Paint, stroke: Paint,
             contour: ((Float, Path) -> Unit)? = null, dashScale: Float = 1f, shade: ((Int, String) -> Int)? = null) {
        val edges = HashMap<Float, Path>()
        // the edge `f` of the way across every side (0 outer, 1 inner) with its corner radii (`contour`: shaped corners,
        // render/NNCornerShape)
        fun edge(f: Float): Path = edges.getOrPut(f) {
            if (contour != null) return@getOrPut Path().also { contour(f, it) }
            val l = rect.left + w[3] * f
            val t = rect.top + w[0] * f
            val r = max(rect.right - w[1] * f, l)
            val b = max(rect.bottom - w[2] * f, t)
            val ir = NNRadii.inner(radii, w, f)
            Path().apply { if (NNRadii.overflows(ir, r - l, b - t)) NNRadii.clipped(this, l, t, r, b, ir) else addRoundRect(RectF(l, t, r, b), ir, Path.Direction.CW) }
        }
        fun ring(a: Float, b: Float): Path = Path(edge(a)).apply { op(edge(b), Path.Op.DIFFERENCE) }
        val rounded = radii.any { it > 0 } || contour != null
        // side regions: bounded by the lines from each outer corner through the inner corner (Chrome's joins). They stop
        // at the inner corner, or on a rounded corner just past its inner curve (the ring there lies beyond the inner
        // corner), and never past the box's middle (borders that do not fit, large curves): a thick left border beside
        // a thick top one keeps its full width below the join (WPT border-radius-greater-than-width; a 50 px top border
        // on an empty 50 px block reaches its bottom: margin-collapse-110)
        val hw = rect.width() / 2
        val hh = rect.height() / 2
        val fits = w[0] + w[2] <= rect.height() && w[1] + w[3] <= rect.width()
        val ir = if (rounded) NNRadii.inner(radii, w) else null
        fun toward(cx: Float, cy: Float, dx: Float, dy: Float, corner: Int): FloatArray {
            val middle = min(if (dx == 0f) Float.POSITIVE_INFINITY else hw / abs(dx), if (dy == 0f) Float.POSITIVE_INFINITY else hh / abs(dy))
            var t = middle
            if (fits && contour == null) { // the inner corner, or just past the inner curve's box but not past the middle
                t = 1f
                if (ir != null) {
                    if (dx != 0f) t = max(t, (abs(dx) + ir[corner * 2]) / abs(dx))
                    if (dy != 0f) t = max(t, (abs(dy) + ir[corner * 2 + 1]) / abs(dy))
                    t = max(1f, min(t, middle))
                }
            }
            return if (t.isFinite()) floatArrayOf(cx + dx * t, cy + dy * t) else floatArrayOf(rect.centerX(), rect.centerY())
        }
        val (x0, y0, x1, y1) = listOf(rect.left, rect.top, rect.right, rect.bottom)
        val ptl = toward(x0, y0, w[3], w[0], 0)
        val ptr = toward(x1, y0, -w[1], w[0], 1)
        val pbr = toward(x1, y1, -w[1], -w[2], 2)
        val pbl = toward(x0, y1, w[3], -w[2], 3)
        val regions = arrayOf(
            floatArrayOf(x0, y0, x1, y0, ptr[0], ptr[1], ptl[0], ptl[1]),
            floatArrayOf(x1, y0, x1, y1, pbr[0], pbr[1], ptr[0], ptr[1]),
            floatArrayOf(x1, y1, x0, y1, pbl[0], pbl[1], pbr[0], pbr[1]),
            floatArrayOf(x0, y1, x0, y0, ptl[0], ptl[1], pbl[0], pbl[1]),
        )
        // a side's middle line from corner to corner (straight sides)
        val lines = arrayOf(floatArrayOf(x0, y0 + w[0] / 2, x1, y0 + w[0] / 2), floatArrayOf(x1 - w[1] / 2, y0, x1 - w[1] / 2, y1),
            floatArrayOf(x1, y1 - w[2] / 2, x0, y1 - w[2] / 2), floatArrayOf(x0 + w[3] / 2, y1, x0 + w[3] / 2, y0))
        val alike = alike(w, styles, colors)
        fun stroked(band: Band, s: Int) {
            val width = w[s]
            stroke.color = band.color
            stroke.strokeWidth = width
            stroke.strokeCap = if (band.dash == "dotted") Paint.Cap.ROUND else Paint.Cap.BUTT
            if (rounded) { // along the rounded middle line
                val d = dash(width * dashScale)
                stroke.pathEffect = DashPathEffect(if (band.dash == "dotted") floatArrayOf(0f, width * 2) else d, 0f)
                canvas.drawPath(edge((band.from + band.to) / 2), stroke)
                return
            }
            val g = lines[s]
            var ax = g[0]; var ay = g[1]; var bx = g[2]; var by = g[3]
            val length = kotlin.math.hypot(bx - ax, by - ay)
            if (band.dash == "dotted") {
                val n = max(1, Math.round((length - width) / (2 * width)) + 1)
                val ux = (bx - ax) / max(length, 1f)
                val uy = (by - ay) / max(length, 1f)
                // (the line ends a hair past its last dot: float error in the n - 1 gaps dropped that dot; iOS's twin)
                ax += ux * width / 2; ay += uy * width / 2; bx -= ux * (width / 2 - 0.01f); by -= uy * (width / 2 - 0.01f)
                stroke.pathEffect = DashPathEffect(floatArrayOf(0f, if (n > 1) (length - width) / (n - 1) else length * 2), 0f)
            } else {
                stroke.pathEffect = dashPattern(length, width * dashScale)?.let { DashPathEffect(it, 0f) }
            }
            canvas.drawLine(ax, ay, bx, by, stroke)
        }
        val region = Path()
        val n = FloatArray(2)
        fill.shader = null
        // a side drawn with `alpha` (its colour's, or opaque in its group's layer), unmitered at its first corner (shared
        // with side + 3) and its second (side + 1) when their other side is drawn later and fills its region
        fun side(side: Int, alpha: Int, first: Boolean, second: Boolean) {
            canvas.save()
            if (!alike) { // the side's region (a dashed stroke never reaches past it): not intersected with the ring, as
                // the bands are rings already (iOS's NNBorders: CGPath's boolean ops drop corners where edges coincide)
                // unmitered at its first corner (shared with side + 3) and its second (side + 1): the region takes in
                // that side's part of the corner, out to the point on its outer edge level with the join point
                // At a rounded corner only a sliver past the join line (the later side's antialiased diagonal lies over
                // it, no seam), a device px wide at the outer corner and half of one at the join point: the whole part
                // would show under the later side's antialiased outer curve, where Chrome has none of this side (iOS's
                // NNBorders.layout `corners`).
                val g = regions[side]
                val even = side % 2 == 0
                val round1 = first && (radii[side * 2] > 0 || radii[side * 2 + 1] > 0)
                val round2 = second && (radii[(side + 1) % 4 * 2] > 0 || radii[(side + 1) % 4 * 2 + 1] > 0)
                // the unit normal of the join line c → p pointing away from the region's other corner o (into n)
                fun normal(cx: Float, cy: Float, px: Float, py: Float, ox: Float, oy: Float) {
                    val len = max(kotlin.math.hypot(px - cx, py - cy), 0.001f)
                    n[0] = -(py - cy) / len; n[1] = (px - cx) / len
                    if (n[0] * (ox - cx) + n[1] * (oy - cy) > 0) { n[0] = -n[0]; n[1] = -n[1] }
                }
                region.reset()
                if (round1) {
                    normal(g[0], g[1], g[6], g[7], g[2], g[3])
                    region.moveTo(g[0] + n[0], g[1] + n[1]); region.lineTo(g[0], g[1])
                } else if (first) {
                    region.moveTo(if (even) g[0] else g[6], if (even) g[7] else g[1]); region.lineTo(g[0], g[1])
                } else region.moveTo(g[0], g[1])
                region.lineTo(g[2], g[3])
                if (round2) {
                    normal(g[2], g[3], g[4], g[5], g[0], g[1])
                    region.lineTo(g[2] + n[0], g[3] + n[1]); region.lineTo(g[4] + n[0] / 2, g[5] + n[1] / 2)
                } else if (second) region.lineTo(if (even) g[2] else g[4], if (even) g[5] else g[3])
                region.lineTo(g[4], g[5]); region.lineTo(g[6], g[7])
                if (round1) { normal(g[0], g[1], g[6], g[7], g[2], g[3]); region.lineTo(g[6] + n[0] / 2, g[7] + n[1] / 2) }
                region.close()
                canvas.clipPath(region)
            }
            for (band0 in if (shade == null) bands(styles[side], side, w[side], colors[side]) else bands(styles[side], side, w[side], colors[side]) { shade(side, it) }) {
                val band = if (alpha == band0.color ushr 24) band0 else Band(band0.from, band0.to, (band0.color and 0xFFFFFF) or (alpha shl 24), band0.dash)
                if (band.dash != null) {
                    // four alike straight sides stroke corner to corner, so each corner square is painted twice: a
                    // translucent colour is drawn opaque in one group at its alpha (Chrome paints each corner once)
                    val a = band.color ushr 24
                    val group = if (alike && !rounded && a < 255) canvas.saveLayerAlpha(null, a) else -1
                    val b = if (group >= 0) Band(band.from, band.to, band.color or (0xFF shl 24), band.dash) else band
                    if (rounded) stroked(b, side) else for (s in if (alike) 0 until 4 else side..side) stroked(b, s)
                    if (group >= 0) canvas.restoreToCount(group)
                } else {
                    fill.color = band.color
                    canvas.drawPath(ring(band.from, band.to), fill)
                }
            }
            canvas.restore()
        }
        if (alike) { // one ring: drawn if any side has a width (WPT contain-inline-size-grid's 0 50px)
            val i = (0 until 4).firstOrNull { w[it] > 0 } ?: 0
            if (w[i] > 0 && colors[i] ushr 24 != 0) side(i, colors[i] ushr 24, false, false)
        } else if ((0 until 4).none { w[it] > 0 && (colors[it] ushr 24) in 1..254 }) {
            // opaque sides (the common case, no allocation per draw): top, right, bottom, left, each unmitered into a
            // corner whose later side fills its region (Blink's order below with one group)
            fun later(j: Int, s: Int) = j > s && w[j] > 0 && colors[j] ushr 24 != 0 && fillsRegion(styles[j], w[j])
            for (s in 0 until 4) if (w[s] > 0 && colors[s] ushr 24 != 0) side(s, 255, later((s + 3) % 4, s), later((s + 1) % 4, s))
        } else {
            // Blink's paint order (BoxBorderPainter's ComplexBorderInfo / PaintOpacityGroup): the visible sides by alpha,
            // then top, right, bottom, left; sides of one alpha form a group, drawn opaque in a transparency layer at
            // that alpha when the group has adjacent sides or a less opaque group under it (nested: each layer's alpha
            // relative to the one around it), so translucent sides overlap at their joints within one layer instead of
            // seaming (wpt-paint-svg-12 §7); opaque borders keep the order and take no layer. A side runs unmitered into
            // a corner whose other side is drawn later and fills its region (WillOverdraw → kNoMiter).
            val visible = (0 until 4).filter { w[it] > 0 && colors[it] ushr 24 != 0 }
            val order = visible.sortedWith(compareBy({ colors[it] ushr 24 }, { it }))
            val done = BooleanArray(4)
            fun fills(j: Int) = j in visible && !done[j] && fillsRegion(styles[j], w[j])
            val groups = ArrayList<List<Int>>()
            for (s in order) if (groups.isNotEmpty() && colors[groups.last()[0]] ushr 24 == colors[s] ushr 24) groups[groups.size - 1] = groups.last() + s else groups.add(listOf(s))
            fun group(k: Int, effective: Int) { // k: from the most opaque group down
                if (k < 0) return
                val g = groups[k]
                val a = colors[g[0]] ushr 24
                val adjacent = g.any { s -> (s + 1) % 4 in g || (s + 3) % 4 in g }
                val layer = a != 255 && (adjacent || k > 0)
                var paint = Math.round(a * 255f / effective).coerceIn(0, 255)
                var inner = effective
                val saved = if (layer) canvas.saveLayerAlpha(null, paint).also { inner = a; paint = 255 } else -1
                group(k - 1, inner)
                for (s in g) { side(s, paint, fills((s + 3) % 4), fills((s + 1) % 4)); done[s] = true }
                if (saved >= 0) canvas.restoreToCount(saved)
            }
            group(groups.size - 1, 255)
        }
        stroke.pathEffect = null
        stroke.strokeCap = Paint.Cap.BUTT
    }
}

package dev.nextnative.text

import kotlin.math.max
import kotlin.math.min

/** Horizontal extent of a glyph in a decoration stripe. For a closed contour the extrema of the clipped
 *  area are on its edges. Scan them once: a boolean Path.op on a detailed font can take seconds per glyph.
 *  Path.approximate triples are (fraction of path length, x, y). Equal fractions between contours are
 *  moves, not edges. Coordinates and dilation are in device pixels. */
internal fun inkBand(points: FloatArray, top: Float, bottom: Float, dilation: Float): FloatArray? {
    var left = Float.POSITIVE_INFINITY
    var right = Float.NEGATIVE_INFINITY
    for (i in 3 until points.size step 3) {
        if (points[i] == points[i - 3]) continue
        val x0 = points[i - 2]
        val y0 = points[i - 1]
        val x1 = points[i + 1]
        val y1 = points[i + 2]
        if (max(y0, y1) < top || min(y0, y1) > bottom) continue
        // Clip each endpoint outside the band. Horizontal edges in it need no division.
        val a = if (y0 in top..bottom) x0 else x0 + (x1 - x0) * ((y0.coerceIn(top, bottom) - y0) / (y1 - y0))
        val b = if (y1 in top..bottom) x1 else x0 + (x1 - x0) * ((y1.coerceIn(top, bottom) - y0) / (y1 - y0))
        left = min(left, min(a, b))
        right = max(right, max(a, b))
    }
    return if (right > left) floatArrayOf(left - dilation, right + dilation) else null
}

// NNColor (sRGB or Display P3 components, 0…1) → Android ARGB ints, and CSS blur radii → Skia shadow radii.
// Display P3 colors are converted to sRGB and clamped, as Chrome draws them into an sRGB surface on this device (once:
// a color outside P3 keeps its unclipped components until here).

package dev.nextnative.render

import android.graphics.ColorSpace
import dev.nextnative.style.NNColor
import dev.nextnative.style.clippedToSRGB
import kotlin.math.max
import kotlin.math.roundToInt

object NNColors {
    private val p3ToSrgb: ColorSpace.Connector by lazy {
        ColorSpace.connect(ColorSpace.get(ColorSpace.Named.DISPLAY_P3), ColorSpace.get(ColorSpace.Named.SRGB))
    }

    /** ARGB with `alpha` multiplied in. */
    fun argb(c: NNColor, alpha: Float = 1f): Int {
        var r = c.r
        var g = c.g
        var b = c.b
        if (c.displayP3 && (r < 0 || r > 1 || g < 0 || g > 1 || b < 0 || b > 1)) {
            // outside Display P3 (unclipped components): clipped once, to sRGB, as Chrome draws it here (the framework's
            // connector clamps its input to P3 first)
            val s = c.clippedToSRGB
            r = s.r; g = s.g; b = s.b
        } else if (c.displayP3) {
            val v = p3ToSrgb.transform(r.toFloat(), g.toFloat(), b.toFloat())
            r = v[0].toDouble(); g = v[1].toDouble(); b = v[2].toDouble()
        }
        fun byte(v: Double) = (v.coerceIn(0.0, 1.0) * 255).roundToInt()
        val a = byte(c.a * alpha)
        return (a shl 24) or (byte(r) shl 16) or (byte(g) shl 8) or byte(b)
    }

    fun alpha(argb: Int): Int = argb ushr 24

    /** Paint.setShadowLayer's radius for a CSS blur radius (both px): CSS blurs with σ = radius / 2, and HWUI turns a
     *  shadow radius r into σ = 0.57735·r + 0.5 (hwui/utils/Blur.cpp). Never 0 (that removes the shadow layer). */
    fun skiaRadius(cssBlur: Float): Float = max((cssBlur / 2 - 0.5f) / 0.57735f, 0.01f)
}

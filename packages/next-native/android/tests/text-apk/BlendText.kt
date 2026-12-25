// Small isolation layers use Laid.plainInkInside to decide whether to bound the layer.
// Sample real glyphs around each edge, using their rasterized extent rather than assuming
// any one font's metrics. See views/BlendGroup.kt for the separate View containment tests.
package dev.nextnative.tests.text

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.RectF
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import dev.nextnative.text.NNFonts
import dev.nextnative.text.NNInlineContent

fun blendText(log: (String) -> Unit): Int {
    val fonts = NNFonts(emptyMap(), null, "", 1f)
    val area = RectF(60f, 50f, 180f, 110f)
    val image = Bitmap.createBitmap(240, 160, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(image)
    val pixels = IntArray(image.width * image.height)
    var checked = 0
    var accepted = 0
    var escaping = 0
    var failures = 0
    val labels = listOf("42.70", "AV", "ffi", "j", "É", "g\u0323", "A\u0301\u0302", "תא", "निफ्टी", "水", "☀️", "📈")
    for (label in labels) for (variant in 0..3) {
        val style = NNComputedStyle.initial.apply {
            this[NNProp.fontSize] = NNStyleValue.Num(18.0)
            when (variant) {
                1 -> this[NNProp.fontStyle] = NNStyleValue.Keyword("italic")
                2 -> this[NNProp.letterSpacing] = NNStyleValue.Num(-1.5)
                3 -> this[NNProp.letterSpacing] = NNStyleValue.Num(2.0)
            }
        }
        val text = NNInlineContent(style, fonts).apply { appendText(label, style) }
        val run = checkNotNull(text.finish()).laidOut(180f)
        fun ink(x: Float, y: Float): RectF {
            image.eraseColor(0)
            run.draw(canvas, x, y)
            image.getPixels(pixels, 0, image.width, 0, 0, image.width, image.height)
            val bounds = RectF()
            for (i in pixels.indices) if (pixels[i] ushr 24 != 0) {
                val u = (i % image.width).toFloat()
                val v = (i / image.width).toFloat()
                bounds.union(u, v, u + 1, v + 1)
            }
            check(!bounds.isEmpty) { "no ink for $label" }
            return bounds
        }
        val x = area.left + 12.25f
        val y = area.top + 10.5f
        val origin = ink(x, y)
        val layer = RectF(area).apply { inset(-2f, -2f) } // same antialias allowance as NNBoxView
        fun probe(left: Float, top: Float) {
            val compact = run.plainInkInside(left, top, area)
            val spills = !layer.contains(ink(left, top))
            checked++
            if (compact) accepted++
            if (spills) escaping++
            if (compact && spills) {
                if (failures < 5) log("FAIL blend label $label variant $variant at $left $top escaped the layer")
                failures++
            }
        }
        probe(x, y)
        for (inset in listOf(-3.75f, -0.5f, 0.25f, 3.75f)) {
            probe(x + area.left - origin.left + inset, y)
            probe(x + area.right - origin.right - inset, y)
            probe(x, y + area.top - origin.top + inset)
            probe(x, y + area.bottom - origin.bottom - inset)
        }
    }
    image.recycle()
    check(accepted > 0 && escaping > 0) { "missing contained or overflowing labels" }
    log("blend text $checked checked, $accepted contained, $escaping beyond padding, $failures failed")
    return failures
}

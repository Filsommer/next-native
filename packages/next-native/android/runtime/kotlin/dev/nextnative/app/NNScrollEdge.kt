package dev.nextnative.app

import android.content.Context
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.view.View

/**
 * `--native-scroll-edge` under the status bar (SPEC §10.5; iOS 26's scroll edge effect: NNScreenController.updateScrollEdge).
 * `soft`: a scrim in the page's colour, nearly opaque behind the status bar's icons and fading out just below it
 * (iOS blurs and fades; a progressive blur here cost frames on the Redmi for little:).
 * `hard`: an opaque strip of that colour. Laid out by NNScreenView over the status bar (`statusBar` px) and a soft
 * fade's extra; its alpha follows how far content scrolled under the status bar (NNScreenView.updateScrollEdge).
 */
internal class NNScrollEdge(context: Context) : View(context) {
    /** 0 none, 1 soft, 2 hard. */
    var mode = 0
        private set
    private var color = 0
    var statusBar = 0
    private val paint = Paint()
    private var shaded = 0L // the height and colour the gradient was made for

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO; visibility = GONE }

    /** The CSS value (`soft` / `hard`; else none) and the page's colour (opaque ARGB). */
    fun set(value: String?, argb: Int): Boolean {
        val m = when (value) { "soft" -> 1; "hard" -> 2; else -> 0 }
        if (m == mode && argb == color) return false
        mode = m; color = argb; shaded = 0L
        invalidate()
        return true
    }

    /** The view's height for a status bar of `bar` px: a soft edge fades out over half the bar's height below it. */
    fun heightFor(bar: Int): Int = if (mode == 1) bar + bar / 2 else bar

    override fun onDraw(canvas: Canvas) {
        val h = height.toFloat()
        if (mode == 2) { // (a rect: the screen does not clip its children, drawColor would fill it all)
            paint.shader = null; paint.color = color; shaded = 0L
            canvas.drawRect(0f, 0f, width.toFloat(), h, paint); return
        }
        val key = (height.toLong() shl 32) or (color.toLong() and 0xFFFFFFFFL)
        if (key != shaded) {
            shaded = key
            val rgb = color and 0xFFFFFF
            val stop = if (h > 0) statusBar / h else 1f
            paint.shader = LinearGradient(0f, 0f, 0f, h, intArrayOf(rgb or (0xF2 shl 24), rgb or (0xD9 shl 24), rgb),
                floatArrayOf(0f, stop, 1f), Shader.TileMode.CLAMP)
        }
        canvas.drawRect(0f, 0f, width.toFloat(), h, paint)
    }
}

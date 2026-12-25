// The dev inspector's overlay on Android (SPEC §13), the part of ios/Runtime/Inspector/NNInspectorView.swift agents and
// Chrome DevTools use: the box-model highlight (margin, border, padding, content as DevTools colours them, with a
// `tag.class  w × h` label) and inspect mode (the next taps select what a finger there would touch instead of reaching
// the app; DevTools' element picker). The taps come from NNInspectorPanel.Touches (drags still scroll the page); the
// panel that shows the record is dev/NNInspectorPanel. Debug builds only (dev/ is left out of release builds). Main thread.

package dev.nextnative.dev

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.view.View
import android.view.ViewGroup

@SuppressLint("ViewConstructor")
class NNInspectorOverlay private constructor(activity: Activity) : View(activity) {
    companion object {
        private var current: NNInspectorOverlay? = null

        /** Inspect mode is on: taps select elements (`onTap(x, y)` in window CSS px). */
        val picking: Boolean get() = current?.onTap != null

        /** Shows a box model (window CSS px: margin, border, padding, content as [x, y, w, h], 16 values), or hides it (null). */
        fun show(activity: Activity, rects: DoubleArray?, label: String?) {
            if (rects == null && current?.onTap == null) return remove()
            val o = install(activity)
            o.rects = rects
            o.label = label
            o.invalidate()
        }

        /** The overlay, if it is there (a picture of the element leaves it out). */
        val shown: View? get() = current

        /** A tap in inspect mode (window CSS px; NNInspectorPanel.Touches). */
        fun tap(x: Double, y: Double) { current?.onTap?.invoke(x, y) }

        /** Inspect mode on (`onTap`) or off (null). */
        fun pick(activity: Activity, onTap: ((Double, Double) -> Unit)?) {
            if (onTap == null) { current?.onTap = null; if (current?.rects == null) remove() } else install(activity).onTap = onTap
            onPicking?.invoke()
        }
        /** Inspect mode went on or off (the dev button shows it). */
        var onPicking: (() -> Unit)? = null

        private fun install(activity: Activity): NNInspectorOverlay {
            val root = activity.findViewById<ViewGroup>(android.R.id.content)
            current?.let { if (it.parent === root) return it else remove() }
            val o = NNInspectorOverlay(activity)
            root.addView(o, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            o.elevation = 7 * activity.resources.displayMetrics.density // over the app, under the dev button and its menu (NNDevOverlay.stage: 8 dp)
            current = o
            return o
        }

        private fun remove() {
            current?.let { (it.parent as? ViewGroup)?.removeView(it) }
            current = null
        }
    }

    private val d = resources.displayMetrics.density
    private val origin = IntArray(2)
    private var rects: DoubleArray? = null
    private var label: String? = null
    private var onTap: ((Double, Double) -> Unit)? = null
    // DevTools' box-model colours: margin, border, padding, content
    private val fills = listOf(0xA8F6B26B, 0xA8FFE599, 0x8C93C47D, 0xA86FA8DC).map { c ->
        Paint().apply { color = c.toInt(); style = Paint.Style.FILL }
    }
    private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; textSize = 11 * d; typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD) }
    private val tag = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xE61A1A1A.toInt() }
    private val path = Path().apply { fillType = Path.FillType.EVEN_ODD }

    private fun rect(i: Int): RectF {
        val r = rects!!
        return RectF((r[i * 4] * d).toFloat(), (r[i * 4 + 1] * d).toFloat(), ((r[i * 4] + r[i * 4 + 2]) * d).toFloat(), ((r[i * 4 + 1] + r[i * 4 + 3]) * d).toFloat())
    }

    override fun onDraw(canvas: Canvas) {
        if (rects == null) return
        getLocationInWindow(origin)
        canvas.translate(-origin[0].toFloat(), -origin[1].toFloat())
        for (i in 0 until 4) { // each ring: this rect minus the next one in
            path.reset()
            path.addRect(rect(i), Path.Direction.CW)
            if (i < 3) path.addRect(rect(i + 1), Path.Direction.CW)
            canvas.drawPath(path, fills[i])
        }
        val l = label ?: return
        val border = rect(1)
        val w = text.measureText(l) + 16 * d
        val h = 20 * d
        val x = border.left.coerceIn(4 * d, maxOf(4 * d, width - w - 4 * d))
        val statusBar = if (android.os.Build.VERSION.SDK_INT >= 30) rootWindowInsets?.getInsets(android.view.WindowInsets.Type.statusBars())?.top ?: 0 else 0
        val y = if (border.top - h - 4 * d > statusBar) border.top - h - 4 * d else minOf(border.bottom + 4 * d, height - h)
        canvas.drawRoundRect(RectF(x, y, x + w, y + h), 5 * d, 5 * d, tag)
        canvas.drawText(l, x + 8 * d, y + h / 2 - (text.ascent() + text.descent()) / 2, text)
    }
}

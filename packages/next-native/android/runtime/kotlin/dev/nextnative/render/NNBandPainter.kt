// The status bar's and the navigation bar's bands in the page's edge (dom/NNPageBands; iOS: Render/NNPageBands.swift,
// lockstep): the page's first and last pixel row stretched over the band, drawn by the root box's view behind its
// children, so a band scrolls with the page. The boxes' own drawing is replayed (no bitmap): an `all` layer's by its display
// list, a box's background recorded into the root's, which records again when the box is invalidated (`records`).

package dev.nextnative.render

import android.graphics.Canvas
import android.view.View
import dev.nextnative.dom.NNBandLayer
import dev.nextnative.dom.NNPageBands

class NNBandPainter(private val bands: NNPageBands, private val topPx: Int, private val bottomPx: Int, private val pageBottom: Int) {
    fun same(o: NNBandPainter?) = o != null && o.topPx == topPx && o.bottomPx == bottomPx && o.pageBottom == pageBottom && o.bands === bands

    /** `v`'s background is in the root's display list. */
    fun records(v: View): Boolean = bands.top.any { !it.all && it.box.view === v } || bands.bottom.any { !it.all && it.box.view === v }

    fun draw(canvas: Canvas, root: NNBoxView) {
        val w = (root.parent as? View)?.width?.toFloat() ?: root.width.toFloat()
        canvas.save()
        canvas.translate(-root.left.toFloat(), -root.top.toFloat()) // the page's coordinates
        if (topPx > 0) band(canvas, root, bands.top, w, 0f, -topPx.toFloat(), 0f)
        if (bottomPx > 0) band(canvas, root, bands.bottom, w, pageBottom - 1f, pageBottom.toFloat(), (pageBottom + bottomPx).toFloat())
        canvas.restore()
    }

    /** The row of the page at `row` (1 px) over `from` to `to`. */
    private fun band(canvas: Canvas, root: NNBoxView, layers: List<NNBandLayer>, w: Float, row: Float, from: Float, to: Float) {
        if (layers.isEmpty()) return
        canvas.save()
        canvas.clipRect(0f, from, w, to)
        canvas.translate(0f, from)
        canvas.scale(1f, to - from)
        canvas.translate(0f, -row)
        for (l in layers) {
            val v = l.box.view ?: continue
            val parent = v.parent as? View ?: continue
            var x = 0f; var y = 0f
            var c: View = if (l.all) parent else v
            while (c !== root.parent) { x += c.left; y += c.top; c = c.parent as? View ?: break }
            if (c !== root.parent) continue
            canvas.save()
            canvas.translate(x, y)
            if (l.all) (parent as? NNGroup)?.drawChildForBackdrop(canvas, v, v.drawingTime)
            else v.paintBand(canvas)
            canvas.restore()
        }
        canvas.restore()
    }
}

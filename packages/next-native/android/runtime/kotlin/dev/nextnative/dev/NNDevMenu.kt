// Where the dev button is and what it grows into (debug builds only), the twin of ios/Runtime/Dev/NNDevMenu.swift: the
// button in its corner, the compiling pill that grows from it, and its menu: the button's surface grows out of its corner
// into the menu and shrinks back; the mark stays under the finger.

package dev.nextnative.dev

import android.content.res.ColorStateList
import android.graphics.PointF
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.graphics.drawable.RippleDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import kotlin.math.max
import kotlin.math.min

class NNDevMenu(val o: NNDevOverlay) {
    private val activity = o.activity
    private val d = o.density
    private fun dp(v: Float) = v * d
    val issues = NNDevIssues(activity).apply { onError = { o.onTap?.invoke() } }
    /** The open menu's view. */
    val panel = NNDevGroup(activity).apply { tag = "nn-dev-panel"; alpha = 0f; visibility = View.GONE; clipChildren = false }
    private var panelW = 0f
    private var panelH = 0f
    private val title = text(15f, true).apply { text = "Next Native" }
    private val note = text(12f)
    private val close = View(activity).apply {
        contentDescription = "Close the dev tools"
        isFocusable = true
        setOnClickListener { o.setOpen(false) }
    }
    private val tiles = ArrayList<NNDevToolView>()

    init { for (v in listOf(issues, title, note, close)) panel.addView(v) }

    private fun text(size: Float, medium: Boolean = false) = TextView(activity).apply {
        textSize = size
        isSingleLine = true
        ellipsize = TextUtils.TruncateAt.MIDDLE
        includeFontPadding = false
        gravity = Gravity.CENTER_VERTICAL
        if (medium) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    }

    /** The issues, the tools' states, the colours or the status changed. */
    fun render() {
        val c = NNDevColors(activity)
        title.setTextColor(c.ink)
        note.text = o.status
        note.setTextColor(if (o.hasErrors && !o.isPill) c.red else c.muted)
        val base = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(c.fill) }
        close.background = LayerDrawable(arrayOf(RippleDrawable(ColorStateList.valueOf(NNDevColors.alpha(c.ink, 0.2f)), base, base), NNDevIcon("close", dp(16f).toInt(), c.muted)))
            .apply { val i = dp(9f).toInt(); setLayerInset(1, i, i, i, i) }
        val tools = o.tools
        if (tiles.map { it.tool.id } != tools.map { it.id }) { // (kept while the tools stay the same ones)
            tiles.forEach { (it.parent as? ViewGroup)?.removeView(it) }
            tiles.clear()
            for (t in tools) tiles.add(NNDevToolView(activity, t).also { v -> v.onTap = { o.run(t.id) }; panel.addView(v) })
        }
        for ((v, t) in tiles.zip(tools)) v.update(t)
        if (o.isOpen) issues.show(o)
    }

    fun willOpen(on: Boolean) { if (on) panel.visibility = View.VISIBLE }
    /** Beside the surface's spring: the tiles scale and fade in one after the other. */
    fun animateOpen(on: Boolean) {
        if (!on) return
        val lead = o.corner.leading
        val dx = dp(if (lead) -18f else 18f); val dy = dp(if (o.corner.top) -14f else 14f)
        for ((i, v) in (if (lead) tiles else tiles.reversed()).withIndex()) {
            v.animate().cancel()
            v.alpha = 0f; v.scaleX = 0.7f; v.scaleY = 0.7f; v.translationX = dx; v.translationY = dy
            v.animate().alpha(1f).scaleX(1f).scaleY(1f).translationX(0f).translationY(0f).setStartDelay(50L + 35L * i).setDuration(380).setInterpolator(NNDevSpring(0.28f)).start()
        }
    }
    fun didOpen(on: Boolean) { panel.alpha = if (on) 1f else 0f; panel.visibility = if (on) View.VISIBLE else View.GONE }

    // ---- geometry (px in the stage)

    val size = dp(48f)
    private val inset get() = size / 2

    /** The button, shut, where its corner (and a drag) puts it. */
    val rest: RectF get() {
        val a = o.area
        val l = (if (o.corner.leading) a.left else a.right - size) + o.dragX
        val t = (if (o.corner.top) a.top else a.bottom - size) + o.dragY
        return RectF(l, t, l + size, t + size)
    }

    private fun labelWidth(room: Float): Float {
        o.label.measure(View.MeasureSpec.UNSPECIFIED, View.MeasureSpec.UNSPECIFIED)
        return min(o.label.measuredWidth.toFloat(), max(room, dp(60f)))
    }

    /** The compiling pill: as wide as its text, within the area (a long route is cut in its middle); it grows towards the
     *  screen's middle. */
    val pill: RectF get() {
        val r = rest
        val w = size - dp(4f) + labelWidth(o.area.width() - size - dp(14f)) + dp(18f)
        return if (o.corner.leading) RectF(r.left, r.top, r.left + w, r.bottom) else RectF(r.right - w, r.top, r.right, r.bottom)
    }

    /** The mark centred at (`x`, `y`) in the button; its touch area around it. */
    private fun mark(x: Float, y: Float, width: Float = dp(25f)) {
        val h = width * NNDevMark.ASPECT
        o.mark.put(x - width / 2, y - h / 2, width, h)
        o.markAt = PointF(x, y)
    }

    private fun badge(x: Float, y: Float, shown: Boolean) {
        val w = o.badge.wanted()
        o.badge.put(x - w / 2, y - dp(8.5f), w, dp(17f))
        o.badge.alpha = if (shown) 1f else 0f
    }

    fun layout() {
        if (o.isOpen) return layoutOpen()
        val f = if (o.isPill) pill else rest
        if (o.fps.visibility == View.VISIBLE) {
            val width = min(o.area.width(), dp(NNDevFPS.WIDTH_DP))
            if (o.corner.leading) f.right = f.left + width else f.left = f.right - width
        }
        o.button.place(f, f.height() / 2)
        // (the button's content, shut or a pill)
        val w = f.width(); val h = f.height(); val lead = o.corner.leading
        mark(if (lead) inset else w - inset, h / 2)
        if (o.fps.visibility == View.VISIBLE) o.fps.put(0f, 0f, w, h)
        val lw = labelWidth(o.area.width() - size - dp(14f))
        o.label.put(if (lead) size - dp(4f) else w - size + dp(4f) - lw, 0f, lw, h)
        o.label.alpha = if (o.showsLabel) 1f else 0f
        badge(w - dp(6f), dp(6f), true)
        if (panel.visibility == View.VISIBLE) { pin(panelW, panelH); panel.alpha = 0f }
    }

    /** The open menu: the mark's row at the button's corner, the tools next to it, the issues beyond. */
    private fun layoutOpen() {
        val a = o.area
        val w = min(a.width(), dp(328f)); val pad = dp(12f); val inner = w - pad * 2; val head = dp(52f); val tile = dp(68f)
        val listed = o.count > 0 || o.entries.isNotEmpty()
        val rows = if (listed) min(issues.wanted(inner), a.height() * 0.5f - head - tile) else 0f
        val h = head + dp(6f) + tile + (if (rows > 0) rows + dp(10f) else 0f) + pad
        val top = o.corner.top; val lead = o.corner.leading
        val l = if (lead) a.left else a.right - w; val t = if (top) a.top else a.bottom - h
        o.button.place(RectF(l, t, l + w, t + h), dp(28f))
        pin(w, h)
        panel.alpha = 1f
        val y = if (top) dp(2f) else h - head - dp(2f)
        mark(if (lead) dp(32f) else w - dp(32f), y + head / 2)
        val tx = if (lead) dp(60f) else dp(58f); val tw = w - dp(118f)
        title.put(tx, y + dp(8f), tw, dp(19f))
        note.put(tx, y + dp(28f), tw, dp(16f))
        for (v in listOf(title, note)) v.gravity = Gravity.CENTER_VERTICAL or if (lead) Gravity.START else Gravity.END
        close.put(if (lead) w - dp(48f) else dp(12f), y + head / 2 - dp(18f), dp(36f), dp(36f))
        val ty = if (top) head + dp(6f) else h - head - dp(6f) - tile
        val gap = dp(8f)
        val each = (inner - gap * max(tiles.size - 1, 0)) / max(tiles.size, 1)
        for ((i, v) in tiles.withIndex()) v.put(pad + i * (each + gap), ty, each, tile)
        issues.visibility = if (rows > 0) View.VISIBLE else View.GONE
        issues.put(pad, if (top) ty + tile + dp(10f) else pad, inner, rows)
        o.label.alpha = 0f
        badge(w - dp(6f), dp(6f), false)
    }

    /** The open panel in the button's surface (also while it grows or shrinks): the corner the button is in. */
    private fun pin(w: Float, h: Float) {
        panelW = w
        panelH = h
        panel.put(if (o.corner.leading) 0f else o.button.width - w, if (o.corner.top) 0f else o.button.height - h, w, h)
    }
}

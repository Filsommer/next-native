// Slider.Control of the Base UI shim (src/runtime/shims/base-ui/slider.js) on Android, the twin of
// ios/Runtime/Presentation/NNSlider.swift: an element with `$nnSlider` {min, max, step, values, orientation, disabled,
// thumbAlignment, minSteps}. After each layout its thumbs ($nnPart "slider-thumb", in document order) and indicator
// ("slider-indicator", from the first thumb or the track's start to the last thumb) are placed where the values put them
// (native declarations: `left`/`top`, the indicator's `width`/`height`, laid out once more like an anchored Positioner).
// A finger put down on the control (app/NNInput: the page does not scroll from there, as the control's `touch-none`
// says in Chrome) moves the nearest thumb with it; changes go to JS as `valueChange {value, index}` while it moves and
// `valueCommitted {value}` when it lifts, so React state follows without the drag waiting for it.

package dev.nextnative.dom

import dev.nextnative.style.NNDecl
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import java.util.IdentityHashMap
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong

class NNSliders(private val document: NNDocument) {
    /** `rtl`: a horizontal slider in right-to-left text runs from the right (Base UI under a DirectionProvider, the
     *  control's computed `direction` natively). */
    private class Config(val min: Double, val max: Double, val step: Double, val values: List<Double>, val vertical: Boolean,
                         val disabled: Boolean, val edge: Boolean, val minSteps: Double, val rtl: Boolean)

    /** Controls seen by the last style resolutions. */
    private val controls = IdentityHashMap<NNElement, Boolean>()
    /** Placed parts: the declarations' key they were laid out with. */
    private val placed = IdentityHashMap<NNElement, String>()
    /** The control a finger moves, its values while it does (JS's arrive a moment later) and the thumb it moves. */
    private var dragged: NNElement? = null
    private var dragging: MutableList<Double>? = null
    private var active = 0

    /** While styles resolve: an element with `$nnSlider`. */
    fun saw(el: NNElement) { controls[el] = true }

    private fun config(el: NNElement): Config? {
        val o = el.props["\$nnSlider"]?.obj ?: return null
        val lo = o["min"]?.number ?: 0.0
        val values = o["values"]?.array?.mapNotNull { it.number }.orEmpty().ifEmpty { listOf(lo) }
        return Config(lo, max(o["max"]?.number ?: 100.0, lo), max(o["step"]?.number ?: 1.0, 1e-9), values,
            o["orientation"]?.string == "vertical", o["disabled"]?.bool == true, o["thumbAlignment"]?.string == "edge",
            o["minSteps"]?.number ?: 0.0, o["orientation"]?.string != "vertical" && el.style?.get(NNProp.direction)?.keyword == "rtl")
    }

    /** After a layout: thumbs and indicators where the values put them. True when a declaration changed (lay out again). */
    fun update(): Boolean {
        controls.keys.filter { document.element(it.id) !== it }.forEach { controls.remove(it); if (dragged === it) dragged = null }
        placed.keys.filter { document.element(it.id) !== it }.forEach { placed.remove(it) }
        shown.keys.filter { document.element(it.id) !== it }.forEach { shown.remove(it) }
        var moved = false
        for (el in controls.keys) if (place(el)) moved = true
        return moved
    }

    /** The slider control `el` is in (a finger put down there moves it), if any and not disabled. */
    fun controlOf(el: NNElement): NNElement? =
        el.closest { controls.containsKey(it) }?.takeIf { c -> config(c)?.disabled == false }

    /** `--native-look: platform` (render/NNPlatformLook): the SeekBar's fraction, the first value's. */
    fun platformFraction(el: NNElement): Float {
        val c = config(el) ?: return 0f
        val v = (if (dragged === el) dragging ?: c.values else c.values).firstOrNull() ?: c.min
        val f = if (c.max > c.min) ((v - c.min) / (c.max - c.min)).coerceIn(0.0, 1.0).toFloat() else 0f
        return if (c.rtl) 1 - f else f
    }

    /** The fraction each platform slider's SeekBar shows (repainted when it changes). */
    private val shown = IdentityHashMap<NNElement, Float>()

    private fun place(el: NNElement): Boolean {
        val c = config(el) ?: return false
        val box = el.box ?: return false
        val w = box.layoutFrame[2]
        val h = box.layoutFrame[3]
        if (w <= 0f) return false
        if (el.platformLook == dev.nextnative.style.NNNativeLook.Control.SLIDER) {
            val f = platformFraction(el)
            if (shown.put(el, f) != f) { box.mark(NNBox.MOUNT_PAINT); document.setNeedsFlush() }
        } else shown.remove(el)
        val values = if (dragged === el) dragging ?: c.values else c.values
        val thumbs = parts(el, "slider-thumb")
        var changed = false
        // UI SDK and Radix with an explicit origin fill by track percentage, even with inset thumbs.
        val indicator = parts(el, "slider-indicator").firstOrNull()
        val from = indicator?.props?.get("\$nnOrigin")?.number
        val length = if (c.vertical) h else w
        val centers = ArrayList<Float>()
        for ((i, thumb) in thumbs.withIndex()) {
            val tb = thumb.box ?: continue
            val tw = tb.layoutFrame[2]
            val th = tb.layoutFrame[3]
            val value = values[min(i, values.size - 1)]
            val along = center(c, value, if (c.vertical) th else tw, length)
            centers.add(if (from == null) along else center(c, value, 0f, length))
            // in the thumb's containing block: the control (Base UI's `relative` Control) or a box inside it (UI SDK's
            // `relative` Track), as iOS converts; across the axis it is centred on the control
            var ox = 0f
            var oy = 0f
            var b: NNBox? = tb.parentBox
            while (b != null && b !== box) { ox += b.layoutFrame[0]; oy += b.layoutFrame[1]; b = b.parentBox }
            val decls = if (c.vertical) listOf(px(NNProp.top, along - th / 2 - oy), px(NNProp.left, (w - tw) / 2 - ox))
                else listOf(px(NNProp.left, along - tw / 2 - ox), px(NNProp.top, (h - th) / 2 - oy))
            if (set(thumb, decls)) changed = true
        }
        val host = indicator?.box?.parentBox
        if (indicator != null && host != null && centers.isNotEmpty()) {
            // in the indicator's containing block (the track): from the first thumb (or the start) to the last one
            val start = if (centers.size > 1) centers.first() else center(c, from ?: c.min, 0f, length)
            val end = centers.last()
            var origin = 0f
            var b: NNBox? = host
            while (b != null && b !== box) { origin += if (c.vertical) b.layoutFrame[1] else b.layoutFrame[0]; b = b.parentBox }
            val decls = if (c.vertical) listOf(px(NNProp.top, min(start, end) - origin), px(NNProp.height, abs(end - start)), AUTO_BOTTOM)
                else listOf(px(NNProp.left, min(start, end) - origin), px(NNProp.width, abs(end - start)), AUTO_RIGHT)
            if (set(indicator, decls)) changed = true
        }
        return changed
    }

    /** A thumb's centre along the axis from the control's start (`edge`: the thumb stays inside the control). */
    private fun center(c: Config, v: Double, thumb: Float, length: Float): Float {
        val size = if (c.edge) thumb else 0f
        val f = if (c.max > c.min) ((v - c.min) / (c.max - c.min)).coerceIn(0.0, 1.0).toFloat() else 0f
        val along = size / 2 + f * (length - size)
        return if (c.vertical || c.rtl) length - along else along
    }

    private fun set(el: NNElement, decls: List<NNDecl>): Boolean {
        val key = decls.joinToString(",") { "${it.prop}=${(it.value as? NNStyleValue.Num)?.value ?: it.value}" }
        if (placed[el] == key) return false
        placed[el] = key
        el.nativeDecls = decls
        document.markSubtreeDirty(el)
        return true
    }

    private fun parts(el: NNElement, name: String): List<NNElement> {
        val out = ArrayList<NNElement>()
        fun walk(e: NNElement) {
            for (c in e.children) {
                if (c.isText) continue
                if (c.props["\$nnPart"]?.string == name) out.add(c) else walk(c)
            }
        }
        walk(el)
        return out
    }

    // MARK: a finger (app/NNInput; viewport CSS px, as `clientX`/`clientY`)

    private fun value(el: NNElement, c: Config, x: Float, y: Float): Double? {
        val r = document.overlays.rectInViewport(el) ?: return null
        val thumb = parts(el, "slider-thumb").firstOrNull()?.box
        // a platform slider: the SeekBar's thumb travel (its padding at each end)
        val size = if (el.platformLook == dev.nextnative.style.NNNativeLook.Control.SLIDER) 2 * dev.nextnative.style.NNNativeLook.sliderInset
            else if (!c.edge || thumb == null) 0f else if (c.vertical) thumb.layoutFrame[3] else thumb.layoutFrame[2]
        val length = if (c.vertical) r[3] else r[2]
        val pos = if (c.vertical) r[1] + r[3] - y else if (c.rtl) r[0] + r[2] - x else x - r[0]
        val f = ((pos - size / 2) / max(1f, length - size)).coerceIn(0f, 1f).toDouble()
        val raw = c.min + f * (c.max - c.min)
        val stepped = c.min + Math.round((raw - c.min) / c.step) * c.step
        return (stepped.coerceIn(c.min, c.max) * 1e6).roundToLong() / 1e6
    }

    fun begin(el: NNElement, x: Float, y: Float) {
        val c = config(el) ?: return
        val values = c.values.toMutableList()
        dragged = el
        dragging = values
        val target = value(el, c, x, y) ?: return
        active = values.indices.minByOrNull { abs(values[it] - target) } ?: 0
        // two thumbs on the same value: move the one the finger goes towards
        if (values.size > 1 && active + 1 < values.size && values[active + 1] == values[active] && target > values[active]) active++
        move(x, y)
    }

    fun move(x: Float, y: Float) {
        val el = dragged ?: return
        val values = dragging ?: return
        val c = config(el) ?: return
        if (active !in values.indices) return
        val gap = c.minSteps * c.step
        val lo = if (active > 0) values[active - 1] + gap else c.min
        val hi = if (active < values.size - 1) values[active + 1] - gap else c.max
        val v = (value(el, c, x, y) ?: return).coerceIn(lo, min(hi, c.max).coerceAtLeast(lo))
        if (v == values[active]) return
        values[active] = v
        if (place(el)) document.setNeedsFlush()
        send(el, "valueChange", mapOf("value" to values.toList(), "index" to active.toDouble()))
    }

    /** Automation (`slide`, iOS NNSlider.simulate): a finger put down and lifted at `fraction` of the slider's length. */
    fun simulate(el: NNElement, fraction: Float) {
        val c = config(el) ?: return
        val r = document.overlays.rectInViewport(el) ?: return
        val f = fraction.coerceIn(0f, 1f)
        val x = if (c.vertical) r[0] + r[2] / 2 else r[0] + r[2] * f
        val y = if (c.vertical) r[1] + r[3] * (1 - f) else r[1] + r[3] / 2
        begin(el, x, y)
        commit()
    }

    fun commit() {
        val el = dragged ?: return
        val values = dragging
        dragged = null
        dragging = null
        if (values != null) send(el, "valueCommitted", mapOf("value" to values.toList()))
        if (place(el)) document.setNeedsFlush()
    }

    private fun send(el: NNElement, event: String, payload: Map<String, Any?>) {
        document.schedule(Runnable { if (document.element(el.id) === el) document.dispatch(event, el, payload, bubbles = false) })
    }

    private companion object {
        fun px(prop: NNProp, v: Float) = NNDecl(prop, NNStyleValue.Num(((v * 100).roundToLong() / 100.0)))
        val AUTO_RIGHT = NNDecl(NNProp.right, NNStyleValue.Keyword("auto"))
        val AUTO_BOTTOM = NNDecl(NNProp.bottom, NNStyleValue.Keyword("auto"))
    }
}

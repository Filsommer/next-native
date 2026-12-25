// The platform widgets of `--native-look: platform` (SPEC §10.12; style/NNNativeLook) over boxes that are not form
// controls, the twin of ios/Runtime/Forms/NNPlatformLook.swift and NNSlider's UISlider: a framework Switch in a
// `role="switch"` element's box (Radix / Base UI / UI SDK Switch.Root), a SeekBar in a single-thumb `$nnSlider`
// control's box. The box keeps its element, children (not drawn: opacity 0), accessibility and touches: the widget
// takes none, so a tap is the element's click and the library toggles it, and a finger on a slider is still
// dom/NNSliders' (mapped on the SeekBar's thumb travel); the widget follows `aria-checked` / the slider's value (the
// paint record's NNLookSpec, nn-core) with the framework's own animation. Form controls draw theirs in
// render/NNControlView.

package dev.nextnative.render

import android.content.res.ColorStateList
import android.util.Log
import android.view.MotionEvent
import android.view.View
import android.widget.SeekBar
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.style.NNNativeLook
import dev.nextnative.style.NNProp

/** What the platform widget shows (immutable, made on nn-core by NNBox.paint). */
data class NNLookSpec(val kind: NNNativeLook.Control, val on: Boolean, val fraction: Float, val disabled: Boolean, val accent: Int) {
    companion object {
        fun of(el: NNElement, control: NNNativeLook.Control, document: NNDocument): NNLookSpec? {
            val accent = el.style?.get(NNProp.accentColor)?.color?.let { NNColors.argb(it) } ?: 0
            return when (control) {
                NNNativeLook.Control.SWITCH -> {
                    val v = el.props["aria-checked"]
                    val d = el.props["aria-disabled"]
                    val disabled = el.props["disabled"]?.bool == true || d?.bool == true || d?.string == "true" ||
                        el.props["data-disabled"].let { it != null && it.bool != false && it != dev.nextnative.model.NNValue.Null }
                    NNLookSpec(control, v?.bool == true || v?.string == "true", 0f, disabled, accent)
                }
                NNNativeLook.Control.SLIDER -> NNLookSpec(control, false, document.sliders.platformFraction(el),
                    el.props["\$nnSlider"]?.obj?.get("disabled")?.bool == true, accent)
                NNNativeLook.Control.FIELD -> null
            }
        }
    }
}

object NNPlatformLook {
    private var measured = false

    /** Main: the box's widget made, updated or removed (NNBoxView.applyPaint). */
    fun apply(box: NNBoxView, spec: NNLookSpec?) {
        val old = box.platformView
        val fits = when (spec?.kind) {
            NNNativeLook.Control.SWITCH -> old is android.widget.Switch
            NNNativeLook.Control.SLIDER -> old is SeekBar
            else -> false
        }
        if (!fits && old != null) { box.removeView(old); box.platformView = null }
        if (spec == null) return
        val v = box.platformView ?: make(box, spec.kind).also { box.platformView = it; box.addView(it); layout(box) }
        v.isEnabled = !spec.disabled
        when (v) {
            is android.widget.Switch -> if (v.isChecked != spec.on) {
                if (v.isAttachedToWindow && v.width > 0) v.isChecked = spec.on else { v.isChecked = spec.on; v.jumpDrawablesToCurrentState() }
            }
            is SeekBar -> {
                v.progress = Math.round(spec.fraction * 1000)
                if (spec.accent != 0) { // `accent-color`; else the theme's (a null tint list would drop it)
                    v.progressTintList = ColorStateList.valueOf(spec.accent)
                    v.thumbTintList = ColorStateList.valueOf(spec.accent)
                }
            }
        }
    }

    private fun make(box: NNBoxView, kind: NNNativeLook.Control): View {
        val c = box.context
        // they take no touch (a Switch would drag its thumb): the element's click and dom/NNSliders decide the value
        val v: View = if (kind == NNNativeLook.Control.SWITCH) object : android.widget.Switch(c) {
            override fun dispatchTouchEvent(event: MotionEvent?) = false
        } else object : SeekBar(c) {
            override fun dispatchTouchEvent(event: MotionEvent?) = false
        }.apply { max = 1000 }
        v.isClickable = false
        v.isFocusable = false
        v.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS // the element is the node
        if (!measured && c.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0) { // the sizes style/NNNativeLook assumes
            measured = true
            val d = c.resources.displayMetrics.density
            val sw = android.widget.Switch(c).apply { measure(0, 0) }
            val sb = SeekBar(c).apply { measure(0, 0) }
            Log.d("next-native", "native look: Switch ${sw.measuredWidth / d}x${sw.measuredHeight / d} dp, SeekBar h ${sb.measuredHeight / d} dp inset ${sb.paddingLeft / d} dp")
        }
        return v
    }

    /** Main: the widget fills the box (a switch centred at its own size). */
    fun layout(box: NNBoxView) {
        val v = box.platformView ?: return
        val w = box.width
        val h = box.height
        if (v is android.widget.Switch) {
            v.measure(0, 0)
            val sw = v.measuredWidth
            val sh = v.measuredHeight
            v.layout((w - sw) / 2, (h - sh) / 2, (w - sw) / 2 + sw, (h - sh) / 2 + sh)
        } else {
            v.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY))
            v.layout(0, 0, w, h)
        }
    }
}

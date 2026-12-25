// `native-ripple` (SPEC §17.6): an opt-in Material ripple on a pressed link, button,
// `role="button"` or clickable element, as an Android Button's touch feedback. Off by default: browsers do not ripple,
// and the page's own `:active` styles stay its feedback. `--native-ripple: auto` (the utility) ripples in the element's
// `color` (currentColor) at Material's pressed-state opacity, a color value in that color, `none` turns it off; it
// inherits, so `native-ripple` on <body> opts every button in. Android only (iOS has no ripple; the utility is inert
// there). A RippleDrawable foreground on the element's box view, masked by its border radii.

package dev.nextnative.render

import android.content.res.ColorStateList
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.view.View
import dev.nextnative.dom.NNElement
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue

object NNRipple {
    class Target(@JvmField val view: View, @JvmField val color: Int, @JvmField val radii: FloatArray)

    /** nn-core: the pressed element's ripple, if it (or its pressable ancestor) asks for one. */
    fun target(el: NNElement, density: Float): Target? {
        val p = el.closest { pressable(it) } ?: return null
        val s = p.style ?: return null
        val v = s.native["--native-ripple"]?.trim() ?: return null
        if (v == "none") return null
        val view = p.box?.view ?: return null
        val current = s[NNProp.color].color ?: return null
        val color = if (v == "auto" || v.equals("currentcolor", ignoreCase = true)) NNColors.argb(current, 0.12f)
            else (NNStyleValue.parse(v, NNProp.color).color ?: return null).let { if (it.a >= 1.0) NNColors.argb(it, 0.12f) else NNColors.argb(it) }
        val r = listOf(NNProp.borderTopLeftRadius, NNProp.borderTopRightRadius, NNProp.borderBottomRightRadius, NNProp.borderBottomLeftRadius)
            .map { ((s[it].number ?: 0.0) * density).toFloat() }
        return Target(view, color, floatArrayOf(r[0], r[0], r[1], r[1], r[2], r[2], r[3], r[3]))
    }

    private fun pressable(el: NNElement): Boolean =
        (el.tag == "a" && el.href != null) || el.tag == "button" || el.props["role"]?.string == "button" ||
            el.props["\$events"]?.array?.any { it.string == "onClick" } == true

    /** Main: the ripple grows from (`x`, `y`) (px in the view). */
    fun press(t: Target, x: Float, y: Float) {
        val mask = GradientDrawable().apply { setColor(-0x1000000); cornerRadii = t.radii }
        val d = RippleDrawable(ColorStateList.valueOf(t.color), null, mask)
        t.view.foreground = d
        d.setHotspot(x, y)
        d.state = intArrayOf(android.R.attr.state_pressed, android.R.attr.state_enabled)
    }

    /** Main: the finger lifted or left: the ripple fades. */
    fun release(view: View?) {
        (view?.foreground as? RippleDrawable)?.state = intArrayOf(android.R.attr.state_enabled)
    }
}

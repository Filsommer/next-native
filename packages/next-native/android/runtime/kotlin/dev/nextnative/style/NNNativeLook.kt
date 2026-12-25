// `--native-look: web | platform` (SPEC §10.12), the twin of ios/Runtime/Style/NNNativeLook.swift: which look built-in
// controls and the UI libraries' controls take. `web` (the default): the web's look. `platform`: ONLY the controls
// with a clean equivalent on iOS and Android become the platform's (framework widgets only: android.widget.Switch,
// SeekBar, the DatePicker / TimePicker dialogs); everything else keeps the web look. Only the look changes:
// the element keeps its box, events, values, form entries and accessibility; the platform view draws over it and takes
// no touches (the element's own handlers and the native slider mechanics decide every value). Phase 1:
//   switch   a `role="switch"` element (render/NNPlatformLook: a Switch drawn in its box), and `<input type=checkbox
//            switch>` / `role=switch` (render/NNControlView)
//   slider   a single-thumb horizontal `$nnSlider` control (render/NNPlatformLook: a SeekBar) and `<input type=range>`
//   select   `<select>`: a dropdown under the field instead of Chrome's dialog
//   date     `<input type=date|time|datetime-local>`: `--native-picker-style: wheels` opens the spinner pickers
//            (compact and inline: the calendar / clock dialogs, as the web does)

package dev.nextnative.style

import dev.nextnative.model.NNValue

object NNNativeLook {
    const val property = "--native-look"
    const val pickerStyleProperty = "--native-picker-style"

    enum class Control { SWITCH, SLIDER, FIELD }

    /** The framework widgets' sizes (dp = CSS px) under Theme.DeviceDefault, measured on Android 37 (render/NNPlatformLook
     *  logs a different measurement in debug builds): a Switch, a SeekBar's height and its thumb inset (its padding:
     *  the thumb's centre at 0 and at 1). */
    @JvmField var switchWidth = 52f
    @JvmField var switchHeight = 32f
    @JvmField var sliderHeight = 32f
    @JvmField var sliderInset = 16f

    /** The element asked for the platform look (its computed `--native-look`). */
    fun isPlatform(s: NNComputedStyle?): Boolean {
        if (s == null || s.native.isEmpty()) return false
        return s.native[property]?.trim() == "platform"
    }

    /** `--native-picker-style` of a date control: compact (default) | inline | wheels. */
    fun pickerStyle(s: NNComputedStyle?): String = when ((s?.native?.get("data-native-picker-style") ?: s?.native?.get(pickerStyleProperty))?.trim()) {
        "inline" -> "inline"
        "wheels" -> "wheels"
        else -> "compact"
    }

    private val WIDGETS = setOf("date", "time", "datetime-local")

    private fun on(v: NNValue?): Boolean = v != null && v != NNValue.Null && v != NNValue.Undefined && v.bool != false

    /** The control an element is drawn as, with the reason; null when it keeps the web look. */
    fun control(tag: String, props: Map<String, NNValue>, s: NNComputedStyle): Pair<Control?, String> {
        val widget = tag == "select" || (tag == "input" && props["type"]?.string?.lowercase() in WIDGETS)
        val option = if (widget) s.native["data-native-control"] else null
        if (!(option?.let { it == "platform" } ?: isPlatform(s))) return null to ""
        props["\$nnSlider"]?.obj?.let { o ->
            if (o["orientation"]?.string == "vertical") return null to "$property: platform; a vertical slider keeps the web look (no platform vertical slider)"
            if ((o["values"]?.array?.size ?: 1) > 1) return null to "$property: platform; a range of two thumbs keeps the web look (platform sliders have one)"
            return Control.SLIDER to "$property: platform"
        }
        if (props["role"]?.string == "switch" && tag != "input") return Control.SWITCH to "$property: platform"
        return when (tag) {
            "select" -> if (on(props["multiple"])) null to "$property: platform; a multiple select keeps the web look" else Control.FIELD to "$property: platform"
            "input" -> when ((props["type"]?.string ?: "text").lowercase()) {
                "range", "date", "time", "datetime-local" -> Control.FIELD to "$property: platform"
                "month", "week" -> null to "$property: platform; month and week inputs keep the web look (no platform picker)"
                "checkbox" -> if (on(props["switch"]) || props["role"]?.string == "switch") Control.FIELD to "$property: platform"
                    else null to "$property: platform; a checkbox keeps the web look"
                else -> null to ""
            }
            else -> null to ""
        }
    }

    /** The platform control replaces the element's look (iOS NNNativeLook.adjust): its size (`width` × `height`, CSS
     *  px; a slider keeps its CSS width, a field its own measurement), none of its own paint. */
    fun adjust(s: NNComputedStyle, control: Control, width: Float, height: Float, autoWidth: Boolean = false) {
        val zero = NNStyleValue.Num(0.0)
        when (control) {
            Control.FIELD -> {
                if (s[NNProp.appearance].keyword == "none") s[NNProp.appearance] = NNStyleValue.Keyword("auto")
                if (autoWidth) { s[NNProp.width] = AUTO; s[NNProp.minWidth] = zero; s[NNProp.maxWidth] = NONE }
                s[NNProp.height] = AUTO; s[NNProp.minHeight] = zero; s[NNProp.maxHeight] = NONE
            }
            else -> {
                if (control == Control.SWITCH) {
                    s[NNProp.width] = NNStyleValue.Num(width.toDouble()); s[NNProp.minWidth] = zero; s[NNProp.maxWidth] = NONE
                    s[NNProp.flexShrink] = zero
                }
                s[NNProp.height] = NNStyleValue.Num(height.toDouble()); s[NNProp.minHeight] = zero; s[NNProp.maxHeight] = NONE
            }
        }
        s[NNProp.boxSizing] = NNStyleValue.Keyword("border-box")
        for (p in EDGES) s[p] = zero
        s[NNProp.backgroundColor] = NNStyleValue.Color(NNColor.clear)
        s[NNProp.backgroundImage] = NONE
        s[NNProp.boxShadow] = NNStyleValue.Lst(emptyList())
        s[NNProp.aspectRatio] = NNProp.initial[NNProp.aspectRatio.ordinal]
    }

    /** A child of such a control: kept in the page (accessibility, a thumb's role and value) but not drawn. */
    fun adjustChild(s: NNComputedStyle) { s[NNProp.opacity] = NNStyleValue.Num(0.0) }

    private val AUTO = NNStyleValue.Keyword("auto")
    private val NONE = NNStyleValue.Keyword("none")
    private val EDGES = arrayOf(NNProp.paddingTop, NNProp.paddingRight, NNProp.paddingBottom, NNProp.paddingLeft,
        NNProp.borderTopWidth, NNProp.borderRightWidth, NNProp.borderBottomWidth, NNProp.borderLeftWidth)
}

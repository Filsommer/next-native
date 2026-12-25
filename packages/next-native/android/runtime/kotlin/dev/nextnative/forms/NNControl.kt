// The live state of a form control (input, textarea, select), the nn-core half of ios/Runtime/Forms/NNFormControl
// + NNTextControl/NNCheckControl/NNSelectControl. Created with its element and kept as long as it (the field's value
// survives the element losing its box). The native widget lives on main (render/NNControlView: an EditText, a drawn
// checkbox or radio, a label): main is the source of truth while the user types, nn-core holds the mirror JS reads
// (`input.value`, forms.js `formOp("state")`), and the two meet through an **event counter** (React Native's
// `mostRecentEventCount`):
//   * every user edit on main increments main's counter and posts (text, selection, count) here; the mirror takes it,
//     then `input` and `change` are dispatched to JS (React's onChange fires per keystroke);
//   * a value from nn-core (a controlled `value` prop, `input.value = …`, a reset, the controlled-state restore after an
//     edit JS did not accept) travels to main in the next mount transaction stamped with the count nn-core has seen;
//     main applies it only if no newer keystroke happened since, so no keystroke is ever lost to a stale render.
// nn-core only, except the spec, which is an immutable snapshot for main.

package dev.nextnative.forms

import android.graphics.Typeface
import android.text.InputType
import android.text.StaticLayout
import android.view.inputmethod.EditorInfo
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNColors
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import dev.nextnative.text.NNFonts
import kotlin.math.ceil

class NNControl(val element: NNElement, val document: NNDocument, val kind: Int) {
    class Option(val label: String, val value: String, val disabled: Boolean, val selected: Boolean)

    /** What the field submits: the text, the selected option's value (checkboxes: the `value` prop, see [submitValue]). */
    var value: String = ""
        private set
    var checked = false
        private set
    /** The field has an entry when its form submits: a select's selected option is not disabled (HTML's entry list). */
    val submits: Boolean get() = kind != SELECT || multiple || (selected in options.indices && !options[selected].disabled)
    /** `<select multiple>` (html-elements-2): Blink's menu list text ("N selected", the one option's text when one is
     *  picked; Chrome for Android 156 draws a list box instead) and a dialog of checkboxes, each tap applied with input and
     *  change as Chrome's list box taps; one entry per picked option. */
    val multiple: Boolean get() = kind == SELECT && flag("multiple")
    /** A multiple select's picked options (indices into `options`). */
    private val picked = java.util.TreeSet<Int>()
    /** Several entries (a multiple select's picked enabled options, in order); null: one, `value`. iOS: entryValues. */
    val entryValues: List<String>? get() = if (multiple) picked.filter { !options[it].disabled }.map { options[it].value } else null
    /** The selected options' indices (forms.js selectedOptions, option.selected, selectedIndex). */
    val selectedIndices: List<Int> get() = if (multiple) picked.toList() else if (selected in options.indices) listOf(selected) else emptyList()
    var selectionStart = 0
        private set
    var selectionEnd = 0
        private set
    /** The last count of a user edit main reported. */
    var eventCount = 0
        private set
    /** Edited by the user since the last reset (a changed `defaultValue` no longer applies, as in the DOM). */
    private var dirty = false
    var focused = false
        private set
    private var valueVersion = 0
    /** Main thread only. Recycling a row replaces the widget, but it is still the same field. */
    internal var didAutoFocus = false
    private var focusRequests = 0
    /** Focus requests up to this one ended in a blur or another field taking focus. */
    private var focusCancelled = 0
    private var blurRequests = 0
    private var selectRequests = 0
    private var pickerRequests = 0
    private var filePicking = false // a file input's picker is open (nn-core: openPicker, then filesPicked / pickCancelled)
    private var configured: Map<String, NNValue>? = null
    private var options: List<Option> = emptyList()
    private var selected = -1
    /** Date and time inputs: the type (forms/NNDateValue.kt). */
    val dateKind: NNDateValue.Kind? = if (kind == DATE) NNDateValue.Kind.of(inputType(element)) else null
    /** File inputs: the picked files (copies in cache/nn-files/<id>, forms/NNPickers.kt). */
    var files: List<NNPickedFile> = emptyList()
        private set
    private var filesDir: java.io.File? = null

    /** Checked by default (`:default`): `defaultChecked`, else the first `checked` (React's defaultChecked, the attribute). */
    var defaultOn = false
        private set

    init {
        when (kind) {
            CHECK, RADIO -> {
                setChecked(element.props["checked"]?.bool ?: element.props["defaultChecked"]?.bool ?: false)
                defaultOn = element.props["defaultChecked"]?.bool ?: checked
            }
            SELECT, PROGRESS, METER, FILE -> {}
            RANGE -> value = rangeString(sanitize(number("value") ?: number("defaultValue") ?: Double.NaN))
            DATE -> value = NNDateValue.sanitize(dateKind!!, string("value") ?: string("defaultValue") ?: "")
            COLOR -> value = NNTextValue.color(string("value") ?: string("defaultValue"))
            else -> value = sanitized(string("value") ?: string("defaultValue") ?: "")
        }
        selectionStart = value.length
        selectionEnd = value.length
        configured = element.props
    }

    val isText: Boolean get() = kind == TEXT || kind == AREA

    /** Controlled by React: the element was rendered by JS with a `value` (or `checked`) prop. */
    val isControlled: Boolean get() = element.id > 0 && element.props[if (kind == CHECK || kind == RADIO) "checked" else "value"] != null

    /** The value a checked checkbox or radio submits. */
    val submitValue: String get() = when (kind) {
        CHECK, RADIO -> string("value") ?: "on"
        BUTTON -> string("value") ?: ""
        else -> value
    }

    // MARK: from JS and the document (nn-core)

    fun setValue(v: String) {
        if (multiple) { pick(listOf(v)); return }
        if (kind == SELECT) { select(v, none = true); return }
        if (kind == RANGE) { setRange(sanitize(v.toDoubleOrNull() ?: Double.NaN)); return }
        if (kind == DATE) { setPlain(NNDateValue.sanitize(dateKind!!, v)); return }
        if (kind == FILE) { if (v.isEmpty()) setFiles(emptyList(), null); return } // HTML: only "" can be set
        if (kind == COLOR) { setPlain(NNTextValue.color(v)); return }
        val new = sanitized(v)
        if (!isText || new == value) return
        value = new
        selectionStart = new.length
        selectionEnd = new.length
        valueVersion++
        changed()
    }

    /** A single-line text input's value as HTML sanitizes it (sanitize); a textarea's as given. */
    private fun sanitized(v: String) = if (kind == TEXT) NNTextValue.sanitize(v, inputType(element), flag("multiple")) else v

    fun setChecked(on: Boolean) {
        if (kind != CHECK && kind != RADIO) return
        if (on == checked) return
        checked = on
        document.setState(NNElementState.checked, on, element)
        changed()
    }

    /** Script focus() / blur() (and a label's click, Enter / Next): the view follows at the next transaction, the focus /
     *  blur events fire now, inside the call, as Chrome (the view's own report of it is then no change:
     *  `viewFocusChanged`). The focused text field blurs first (the web's order: blur, then focus); a blur handler that
     *  moves the focus elsewhere wins (Chrome: this focus() is dropped). */
    fun focus(): Boolean {
        if (NNForms.isDisabled(element) || !(isText || kind == SELECT)) return false
        if (kind == SELECT) return false // the list opens on tap; there is no keyboard focus
        val old = document.focusedControl
        if (old != null && old !== this) {
            old.focusCancelled = old.focusRequests // (script a.focus(); b.focus(): a's view must not take the focus later)
            old.changed()
            old.focusChanged(false)
            if (document.focusedControl != null) return false
        }
        focusRequests++
        changed()
        focusChanged(true)
        return true
    }

    fun blur() {
        focusCancelled = focusRequests
        blurRequests++
        changed()
        focusChanged(false)
    }

    fun select() {
        if (!isText) return
        focus()
        selectionStart = 0
        selectionEnd = value.length
        selectRequests++
        changed()
    }

    /** HTML setSelectionRange (forms.js "setSelection"): the caret / selection an input mask places, clamped to the text;
     *  the view applies it as select()'s (NNControlView: `selection` on a new selectRequest). */
    fun setSelection(start: Int, end: Int) {
        if (!isText) return
        selectionStart = start.coerceIn(0, value.length)
        selectionEnd = end.coerceIn(selectionStart, value.length)
        selectRequests++
        changed()
    }

    /** Back to the default value (form reset). */
    fun reset() {
        dirty = false
        val serverRendered = element.id < 0 // its `value` is the default, as in HTML
        when (kind) {
            CHECK, RADIO -> if (!isControlled) setChecked(element.props["defaultChecked"]?.bool ?: (serverRendered && flag("checked")))
            SELECT -> if (!isControlled) { if (multiple) pick(defaultValues()) else select(string("defaultValue") ?: defaultSelection()) }
            PROGRESS, METER -> {}
            RANGE -> if (!isControlled) setRange(sanitize(number("defaultValue") ?: (if (serverRendered) number("value") else null) ?: Double.NaN))
            DATE -> if (!isControlled) setPlain(NNDateValue.sanitize(dateKind!!, string("defaultValue") ?: (if (serverRendered) string("value") else null) ?: ""))
            FILE -> setFiles(emptyList(), null)
            COLOR -> if (!isControlled) setPlain(NNTextValue.color(string("defaultValue") ?: (if (serverRendered) string("value") else null)))
            else -> if (!isControlled) setValue(string("defaultValue") ?: (if (serverRendered) string("value") else null) ?: "")
        }
    }

    /** The select's options can change at any flush (JS renders them after the select). */
    fun syncOptions() {
        if (kind != SELECT) return
        val now = readOptions()
        if (now.map { it.value + "\u0000" + it.label + it.disabled } == options.map { it.value + "\u0000" + it.label + it.disabled }) return
        val current = value
        val currentPicked = picked.map { options[it].value }
        val first = options.isEmpty()
        options = now
        NNForms.statesMayChange(element, document) // its options' :default
        if (multiple) { picked.clear(); pick(propValues() ?: if (first) defaultValues() else currentPicked); return }
        select(string("value") ?: (if (current.isEmpty()) string("defaultValue") ?: defaultSelection() else current))
    }

    /** `select.selectedIndex =`, `option.selected =` (forms.js `set {selected}`): exactly these options (a single select:
     *  the first). */
    fun setSelected(indices: List<Int>) {
        val valid = indices.filter { it in options.indices }
        if (multiple) { picked.clear(); picked.addAll(valid); pickedChanged() } else valid.firstOrNull()?.let { select(options[it].value) }
    }

    /** React's `value` of a multiple select: an array of option values (a string: one). */
    private fun propValues(): List<String>? = element.props["value"]?.let { v -> v.array?.mapNotNull { string2(it) } ?: string2(v)?.let { listOf(it) } }

    /** The default picks: `defaultValue` (an array), else the options with `selected`. */
    private fun defaultValues(): List<String> =
        element.props["defaultValue"]?.array?.mapNotNull { string2(it) } ?: options.filter { it.selected }.map { it.value }

    private fun pick(values: List<String>) {
        picked.clear()
        options.indices.filterTo(picked) { options[it].value in values }
        pickedChanged()
    }

    private fun pickedChanged() {
        value = picked.firstOrNull()?.let { options[it].value } ?: ""
        valueVersion++
        changed()
    }

    /** The multiple select's dialog toggled option `index` (main posts it): applied at once, then input and change, as
     *  Chrome for Android's list box fires them per tap (and iOS's menu per toggle); a disabled option does not toggle; a
     *  controlled select goes back to its prop when the handlers did not take it. */
    fun toggled(index: Int) {
        if (index !in options.indices || options[index].disabled) return
        if (!picked.remove(index)) picked.add(index)
        pickedChanged()
        document.dispatch("input", element)
        document.dispatch("change", element)
        if (isControlled) propValues()?.let { v -> if (v.toSet() != picked.map { options[it].value }.toSet()) pick(v) }
    }

    /** Sanitizes a React `value` prop for a text control without mutating state (NNDocument.applyControlledTextValueEcho). */
    internal fun sanitizedText(v: NNValue): String? {
        if (!isText) return null
        val raw = when (v) {
            is NNValue.Str -> v.value
            is NNValue.Number -> if (v.value % 1.0 == 0.0 && Math.abs(v.value) < 1e15) v.value.toLong().toString() else v.value.toString()
            else -> return null
        }
        return sanitized(raw)
    }

    /** Records updated props without queueing a redundant MOUNT_CONTROL transaction when live state already matches. */
    internal fun noteSyncedProps() { configured = element.props }

    /** The element's props changed (a re-render): controlled values follow their prop. */
    fun propsChanged() {
        val props = element.props
        val old = configured
        configured = props
        if (old == null) return
        when (kind) {
            CHECK, RADIO -> {
                val c = props["checked"]?.bool
                if (c != null && props["checked"] != old["checked"]) setChecked(c)
                props["defaultChecked"]?.bool?.let { defaultOn = it } // React sets defaultChecked only when given
            }
            SELECT -> {
                if (element.box == null) syncOptions() // (a select with a box reads them at its flush)
                if (multiple) { if (props["value"] != old["value"]) propValues()?.let { pick(it) } }
                else {
                    val v = string("value")
                    if (v != null && props["value"] != old["value"]) select(v)
                }
            }
            PROGRESS, METER, FILE -> {}
            DATE -> {
                val v = string("value")
                if (v != null && props["value"] != old["value"]) setPlain(NNDateValue.sanitize(dateKind!!, v))
                else if (!dirty && props["value"] == null && props["defaultValue"] != old["defaultValue"]) setPlain(NNDateValue.sanitize(dateKind!!, string("defaultValue") ?: ""))
            }
            COLOR -> {
                val v = string("value")
                if (v != null && props["value"] != old["value"]) setPlain(NNTextValue.color(v))
                else if (!dirty && props["value"] == null && props["defaultValue"] != old["defaultValue"]) setPlain(NNTextValue.color(string("defaultValue")))
            }
            RANGE -> if (RANGE_PROPS.any { props[it] != old[it] }) setRange(sanitize(number("value") ?: value.toDoubleOrNull() ?: Double.NaN))
            else -> {
                val v = string("value")
                if (v != null && props["value"] != old["value"]) setValue(v)
                else if (!dirty && props["value"] == null && props["defaultValue"] != old["defaultValue"]) setValue(string("defaultValue") ?: "")
            }
        }
        changed()
    }

    // MARK: from main (posted to nn-core)

    /** A user edit: main's text, selection, event count, and whether an IME composition span is active. */
    fun edited(text: String, start: Int, end: Int, count: Int, composing: Boolean = false) {
        if (count <= eventCount) return
        eventCount = count
        // the EditText set its own text again without a change (a new field's inputType, single line or filters): no
        // input event, as a browser fires none and React's value tracker drops one (a controlled field whose onChange
        // navigates, router.replace(`?q=${value}`), re-rendered a new page per event in a loop: 518 requests in 4 s)
        if (text == value) { selectionStart = start; selectionEnd = end; return }
        dirty = true
        value = text
        selectionStart = start
        selectionEnd = end
        regrow()
        document.dispatch("input", element)
        document.dispatch("change", element)
        // react-dom's restoreControlledState: a controlled field shows its prop again when the handlers did not take the edit,
        // except while an IME composition span is active (parity with iOS NNTextControl.swift markedTextRange == nil)
        if (isControlled && !composing) {
            val prop = string("value")
            if (prop != null && prop != value) {
                value = prop
                valueVersion++
                changed()
            }
        }
    }

    fun selectionChanged(start: Int, end: Int) {
        selectionStart = start
        selectionEnd = end
    }

    /** The view's focus changed, after it applied focus request `focusRequest` and blur request `blurRequest`: a request
     *  it has not applied yet decides the state (script focus() then blur(): the view's focus on the way is stale). */
    fun viewFocusChanged(on: Boolean, focusRequest: Int, blurRequest: Int) {
        if (focusRequest < focusRequests || blurRequest < blurRequests) return
        if (!on) focusCancelled = focusRequests
        focusChanged(on)
    }

    fun focusChanged(on: Boolean) {
        if (focused == on) return
        focused = on
        document.controlFocused(this, on)
        NNForms.focusChanged(element, on, document)
    }

    /** Automation `type` into a select: the option whose value or label is `text`; false when there is none. */
    fun choose(text: String): Boolean {
        val i = options.indexOfFirst { it.value == text || it.label == text }
        if (i < 0) return false
        chose(i)
        return true
    }

    /** An arrow, Home, End or page key on a focused select (dom/NNFocus.arrowDefault), as Chrome's closed menu list: the
     *  next / previous enabled option (Home, PageUp: the first; End, PageDown: the last) with input and change. True
     *  when the key is the select's (also at either end: the page does not scroll). iOS: NNSelectControl.stepKey. */
    fun selectKey(key: String): Boolean {
        if (multiple) return key in setOf("ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown")
        val enabled = options.indices.filter { !options[it].disabled }
        val target = when (key) {
            "ArrowDown", "ArrowRight" -> enabled.firstOrNull { it > selected }
            "ArrowUp", "ArrowLeft" -> enabled.lastOrNull { it < selected }
            "Home", "PageUp" -> enabled.firstOrNull()
            "End", "PageDown" -> enabled.lastOrNull()
            else -> return false
        }
        if (target != null) chose(target)
        return true
    }

    /** The picker of a select chose option `index`. */
    fun chose(index: Int) {
        if (index !in options.indices || index == selected || options[index].disabled) return
        selected = index
        value = options[index].value
        valueVersion++
        changed()
        document.dispatch("input", element)
        document.dispatch("change", element)
        if (isControlled) {
            val prop = string("value")
            if (prop != null && prop != value) select(prop)
        }
    }

    /** A tap on a select opens its list, on a date, color or file input its picker (main shows it from the next transaction);
     *  false when the control has none or cannot open it. A date or file input without a box (`hidden`, display: none:
     *  the usual "Choose photo" button's input, opened by `el.click()` / `showPicker()`) has no view to show it: its
     *  picker opens from here (iOS presents it without the view too). One file picker at a time (`filePicking`, as
     *  Chrome's chooser and iOS's NNFileControl.picking): a second click() / showPicker() / tap while it is open does nothing. */
    fun openPicker(): Boolean {
        if ((kind != SELECT && kind != DATE && kind != FILE && kind != COLOR) || NNForms.isDisabled(element) || (kind == DATE && flag("readOnly"))) return false
        if (kind == FILE) { if (filePicking) return false; filePicking = true }
        pickerRequests++
        if (element.box == null && kind != SELECT) {
            val s = spec(null, document.fonts, FloatArray(4))
            android.os.Handler(android.os.Looper.getMainLooper()).post { when (kind) { DATE -> NNPickers.showDate(s); COLOR -> NNColorPicker.show(s); else -> NNPickers.showFiles(s) } }
        }
        changed()
        return true
    }

    // MARK: date, time and file inputs (the twins of ios/Runtime/Forms/NNDateControl.swift and NNFileControl.swift)

    private fun setPlain(v: String) {
        if (v == value) return
        value = v
        valueVersion++
        changed()
    }

    private val withSeconds: Boolean get() = NNDateValue.showsSeconds(dateKind!!, value, number("step"))

    /** The picker closed (main posts it): the chosen value (wire format; "": Clear) snapped to `step` and inside
     *  min/max, then input and change; a value React controls goes back to its prop when the handlers did not take it. */
    fun picked(v: String) {
        val k = dateKind ?: return
        val next = if (v.isEmpty()) "" else NNDateValue.snapped(k, NNDateValue.sanitize(k, v).ifEmpty { v }, string("min"), string("max"),
            number("step"), string("defaultValue") ?: string("value"))
        if (next == value) return
        dirty = true
        setPlain(next)
        document.dispatch("input", element)
        document.dispatch("change", element)
        if (isControlled) {
            val prop = string("value")?.let { NNDateValue.sanitize(k, it) }
            if (prop != null && prop != value) setPlain(prop)
        }
    }

    /** Chrome for Android's colour dialog closed with Set (main posts it): the chosen `#rrggbb`, then input and change
     *  when it differs (Blink's ColorInputType::DidChooseColor; Cancel posts nothing); a value React controls goes back to
     *  its prop when the handlers did not take it. `readonly` does not apply (HTML), `disabled` does. */
    fun colorPicked(v: String) {
        if (kind != COLOR || NNForms.isDisabled(element)) return
        val next = NNTextValue.color(v)
        if (next == value) return
        dirty = true
        setPlain(next)
        document.dispatch("input", element)
        document.dispatch("change", element)
        if (isControlled) string("value")?.let { setPlain(NNTextValue.color(it)) }
    }

    private fun setFiles(list: List<NNPickedFile>, dir: java.io.File?) {
        val old = filesDir
        if (old != null && old != dir) NNPickers.remove(old)
        filesDir = dir
        files = list
        value = list.firstOrNull()?.let { "C:\\fakepath\\" + it.name } ?: ""
        valueVersion++
        changed()
    }

    /** Files a picker returned (copied by main's worker into `dir`): the list, then input and change. */
    fun filesPicked(list: List<NNPickedFile>, dir: java.io.File) {
        filePicking = false
        if (list.isEmpty()) { NNPickers.remove(dir); pickCancelled(); return }
        setFiles(list, dir)
        document.dispatch("input", element)
        document.dispatch("change", element)
    }

    /** The picker closed without a choice: `cancel` (it does not bubble). */
    fun pickCancelled() { filePicking = false; document.dispatch("cancel", element, bubbles = false) }

    /** The file picker could not open (no activity, nothing handles the intent): the next request may try again. */
    fun pickFailed() { filePicking = false }

    private val fileLabel: String
        get() = if (files.isEmpty()) (if (flag("multiple")) "No files chosen" else "No file chosen") else if (files.size == 1) files[0].name else "${files.size} files"

    /** A part's full style (the control-thumb atom: a file input's button, a date input's indicator), or null. */
    private fun partStyle(s: NNComputedStyle): NNComputedStyle? =
        document.rulesOf(element)?.takeIf { r -> r.entries.any { it.condition.pseudo == NNElementState.controlThumb } }?.let {
            dev.nextnative.style.NNStyleResolver.compute(it, table = document.styles, env = document.env, state = element.styleState,
                node = element, parent = s, pseudo = NNElementState.controlThumb)
        }

    /** Chrome's picker indicator (side, gap, alpha; CSS px): `::-webkit-calendar-picker-indicator` may remove or fade it. */
    private fun indicator(s: NNComputedStyle, fontSize: Float): Triple<Float, Float, Float> {
        val p = partStyle(s)
        if (p?.display == "none") return Triple(0f, 0f, 0f)
        val (size, gap) = NNDateValue.indicator(dateKind!!, fontSize)
        return Triple(size, gap, (p?.get(NNProp.opacity)?.number ?: 1.0).toFloat())
    }

    /** The file input's button (`::file-selector-button`, the control-thumb atom), CSS px (a percent height negative). */
    private fun fileButton(s: NNComputedStyle, fonts: NNFonts): NNFileButton {
        val p = partStyle(s)
        fun px(prop: NNProp): Float = (p?.get(prop)?.number ?: 0.0).toFloat()
        val paint = fonts.paint(p ?: s)
        val d = fonts.density
        val title = if (flag("multiple")) "Choose files" else "Choose file"
        val line = (p ?: s).lineHeightPx?.toFloat() ?: fonts.metrics(paint).let { it.ascent + it.descent + it.leading } / d
        val bw = { side: NNProp, style: NNProp -> if ((p?.get(style)?.keyword ?: "none") != "none") px(side) else 0f }
        val insets = floatArrayOf(px(NNProp.paddingLeft) + bw(NNProp.borderLeftWidth, NNProp.borderLeftStyle), px(NNProp.paddingTop) + bw(NNProp.borderTopWidth, NNProp.borderTopStyle),
            px(NNProp.paddingRight) + bw(NNProp.borderRightWidth, NNProp.borderRightStyle), px(NNProp.paddingBottom) + bw(NNProp.borderBottomWidth, NNProp.borderBottomStyle))
        val hv = p?.get(NNProp.height)
        val height = if (hv is NNStyleValue.Percent) -hv.value.toFloat() else hv?.number?.toFloat() ?: (line + insets[1] + insets[3])
        val width = p?.get(NNProp.width)?.number?.toFloat() ?: (ceil(paint.measureText(title) / d) + insets[0] + insets[2])
        val m = p?.colorMatrix
        fun color(prop: NNProp): Int = p?.get(prop)?.color?.let { NNColors.argb(m!!.apply(it)) } ?: 0
        return NNFileButton(p?.let { part(s, NNElementState.controlThumb) }, title, px(NNProp.marginLeft), px(NNProp.marginRight), width, height,
            insets, color(NNProp.color), paint.typeface, paint.textSize)
    }

    // MARK: drawn controls (progress, meter, range; the twin of ios/Runtime/Forms/NNDrawnControls.swift)

    private fun number(name: String): Double? = element.props[name]?.number ?: string(name)?.toDoubleOrNull()

    private fun rangeBounds(): Triple<Double, Double, Double?> {
        val lo = number("min") ?: 0.0
        val hi = maxOf(number("max") ?: 100.0, lo)
        val step = if (string("step")?.lowercase() == "any") null else (number("step")?.takeIf { it > 0 } ?: 1.0)
        return Triple(lo, hi, step)
    }

    /** HTML's value sanitization: the default is the middle, clamped and snapped to the nearest step from the step base
     *  (`min`, else the value attribute: React's `defaultValue` or initial `value`, else 0), ties toward +infinity. */
    private fun sanitize(v: Double): Double {
        val (lo, hi, step) = rangeBounds()
        var x = if (v.isNaN()) lo + (hi - lo) / 2 else v
        x = x.coerceIn(lo, hi)
        if (step != null) {
            val base = number("min") ?: number("defaultValue") ?: number("value") ?: 0.0
            x = base + Math.floor((x - base) / step + 0.5) * step
            if (x > hi) x -= step else if (x < lo) x += step
        }
        return x
    }

    private fun rangeString(v: Double): String = dev.nextnative.flight.FlightJSON.numberString(v)

    private fun setRange(v: Double) {
        val s = rangeString(v)
        if (s == value) return
        value = s
        valueVersion++
        changed()
    }

    /** The value before the drag that is moving the thumb (`change` compares with it when the finger lifts). */
    private var committed: String? = null

    /** A finger on a range (main posts it): the value at `fraction` of the thumb's travel; `input` when it changed, and
     *  when the finger lifted (`end`) `change` if the value differs from before the drag. A controlled range goes back to
     *  its prop when the handlers kept it. */
    fun slid(fraction: Float, end: Boolean) {
        if (kind != RANGE || NNForms.isDisabled(element)) return
        if (committed == null) committed = value
        val (lo, hi, _) = rangeBounds()
        val v = rangeString(sanitize(lo + fraction.coerceIn(0f, 1f) * (hi - lo)))
        if (v != value) {
            value = v
            valueVersion++
            changed()
            document.dispatch("input", element)
        }
        if (!end) return
        val before = committed
        committed = null
        if (before != null && before != value) document.dispatch("change", element)
        if (isControlled) number("value")?.let { setRange(sanitize(it)) }
    }

    /** A key on a focused range, or an assistive technology's increment / decrement (dom/NNFocus.step), as Chrome's
     *  RangeInputType: arrows a step (1 % of the range for `step="any"`), PageUp / PageDown a tenth of the range (at
     *  least a step), Home / End the ends; `input` and `change` when the value moved. False: not a range key. */
    fun stepKey(key: String): Boolean {
        if (kind != RANGE || NNForms.isDisabled(element)) return false
        val (lo, hi, step) = rangeBounds()
        val s = step ?: ((hi - lo) / 100)
        val cur = value.toDoubleOrNull() ?: sanitize(Double.NaN)
        val v = sanitize(when (key) {
            "ArrowUp", "ArrowRight" -> cur + s
            "ArrowDown", "ArrowLeft" -> cur - s
            "PageUp" -> cur + maxOf(s, (hi - lo) / 10)
            "PageDown" -> cur - maxOf(s, (hi - lo) / 10)
            "Home" -> lo
            "End" -> hi
            else -> return false
        })
        val str = rangeString(v)
        if (str == value) return true
        value = str
        valueVersion++
        changed()
        document.dispatch("input", element)
        document.dispatch("change", element)
        if (isControlled) number("value")?.let { setRange(sanitize(it)) }
        return true
    }

    /** The bar's filled fraction: a range's value, a meter's or a progress's (0 for an indeterminate progress). */
    private fun fraction(): Float {
        return when (kind) {
            RANGE -> { val (lo, hi, _) = rangeBounds(); if (hi > lo) ((value.toDoubleOrNull() ?: lo) - lo).div(hi - lo).toFloat() else 0f }
            METER -> {
                val lo = number("min") ?: 0.0; val hi = maxOf(number("max") ?: 1.0, lo)
                if (hi > lo) (((number("value") ?: 0.0).coerceIn(lo, hi) - lo) / (hi - lo)).toFloat() else 0f
            }
            else -> { val mx = number("max")?.takeIf { it > 0 } ?: 1.0; ((number("value") ?: 0.0).coerceIn(0.0, mx) / mx).toFloat() }
        }
    }

    /** The meter's region (HTML §4.10.14): 0 optimum, 1 suboptimum, 2 even less good. */
    private fun region(): Int {
        val lo = number("min") ?: 0.0; val hi = maxOf(number("max") ?: 1.0, lo)
        val v = (number("value") ?: 0.0).coerceIn(lo, hi)
        val low = (number("low") ?: lo).coerceIn(lo, hi); val high = (number("high") ?: hi).coerceIn(low, hi)
        val optimum = (number("optimum") ?: (lo + hi) / 2).coerceIn(lo, hi)
        if (optimum < low) return if (v <= low) 0 else if (v <= high) 1 else 2
        if (optimum > high) return if (v >= high) 0 else if (v >= low) 1 else 2
        return if (v >= low && v <= high) 0 else 1
    }

    /** A part's style reduced to what main draws: background, radius, size, border (CSS px; colors ARGB, 0 = none). */
    private fun part(s: NNComputedStyle, pseudo: NNElementState): NNControlPart? {
        val rules = document.rulesOf(element) ?: return null
        if (rules.entries.none { it.condition.pseudo == pseudo }) return null
        val p = dev.nextnative.style.NNStyleResolver.compute(rules, table = document.styles, env = document.env, state = element.styleState,
            node = element, parent = s, pseudo = pseudo)
        val m = p.colorMatrix
        fun color(prop: NNProp): Int = p[prop].color?.let { NNColors.argb(m.apply(it)) } ?: 0
        val bw = if ((p[NNProp.borderTopStyle].keyword ?: "none") != "none") (p[NNProp.borderTopWidth].number ?: 0.0).toFloat() else 0f
        // the corner radius as computed: px or a percentage of the part's width (x) and height (y), `{x, y}` elliptical
        val rv = p[NNProp.borderTopLeftRadius]
        val rxv = (rv as? NNStyleValue.Obj)?.members?.get("x") ?: rv
        val ryv = (rv as? NNStyleValue.Obj)?.members?.get("y") ?: rv
        fun r(v: NNStyleValue): Float = when (v) { is NNStyleValue.Num -> v.value.toFloat(); is NNStyleValue.Percent -> -v.value.toFloat(); else -> 0f }
        return NNControlPart(color(NNProp.backgroundColor), r(rxv), r(ryv),
            p[NNProp.width].number?.toFloat() ?: -1f, p[NNProp.height].number?.toFloat() ?: -1f, bw, color(NNProp.borderTopColor),
            p[NNProp.appearance].keyword == "none")
    }

    /** A color input's swatch inside its content box: the `::-webkit-color-swatch-wrapper`'s padding (CSS px: left, top,
     *  right, bottom; the control-track part atom), Chrome's UA `4px 2px` (ua.ts). */
    private fun swatchInsets(s: NNComputedStyle): FloatArray {
        val rules = document.rulesOf(element)
        val p = if (rules == null || rules.entries.none { it.condition.pseudo == NNElementState.controlTrack }) null
            else dev.nextnative.style.NNStyleResolver.compute(rules, table = document.styles, env = document.env, state = element.styleState,
                node = element, parent = s, pseudo = NNElementState.controlTrack)
        fun px(prop: NNProp) = (p?.get(prop)?.number ?: 0.0).toFloat()
        return floatArrayOf(px(NNProp.paddingLeft), px(NNProp.paddingTop), px(NNProp.paddingRight), px(NNProp.paddingBottom))
    }

    /** Chrome draws the fallback look once the author styles the box (a border style or a background) or turns
     *  appearance off (Tailwind's preflight `border: 0 solid` does). */
    private fun styled(s: NNComputedStyle): Boolean {
        if (s[NNProp.appearance].keyword == "none") return true
        if ((s[NNProp.borderTopStyle].keyword ?: "none") != "none") return true
        val bg = s[NNProp.backgroundColor].color
        if (bg != null && bg.a > 0) return true
        return s[NNProp.backgroundImage].list?.isNotEmpty() == true
    }

    // MARK: layout (nn-core)

    /** Content size in CSS px (Yoga adds padding and border): `size` characters wide and one line high; a textarea
     *  `cols` × `rows`; a checkbox Chrome on Android's 16 × 16; a button or select its label. */
    fun measure(s: NNComputedStyle?, fonts: NNFonts): FloatArray {
        if (s == null) return floatArrayOf(0f, 0f)
        val platform = element.platformLook != null // `--native-look: platform`: the framework widget's size
        if (kind == CHECK && platform) return floatArrayOf(dev.nextnative.style.NNNativeLook.switchWidth, dev.nextnative.style.NNNativeLook.switchHeight)
        if (kind == CHECK || kind == RADIO) return floatArrayOf(16f, 16f) // Chrome on Android's theme parts (desktop: 13)
        // Chrome's 129 × 16 range (its content size: padding and border add), 10em × 1em and 5em × 1em (the UA sheet sets those two)
        if (kind == RANGE) return floatArrayOf(129f, if (platform) dev.nextnative.style.NNNativeLook.sliderHeight else 16f)
        if (kind == COLOR) return floatArrayOf(44f, 23f) // Chrome's 50 × 27 border box less the UA's border and padding
        if (kind == PROGRESS) return floatArrayOf(160f, 16f)
        if (kind == METER) return floatArrayOf(80f, 16f)
        val paint = fonts.paint(s)
        val d = fonts.density
        // `normal`: ascent + descent + line gap, each rounded at the device scale (Blink SimpleFontData::PlatformInit)
        val line = s.lineHeightPx?.toFloat() ?: fonts.metrics(paint).let { it.ascent + it.descent + it.leading } / d
        if (kind == DATE) { // Chrome's fields and its calendar or clock indicator
            val k = dateKind!!
            val edit = NNDateValue.editWidth(k, withSeconds, java.util.Locale.getDefault()) { paint.measureText(it) / d }
            val (size, gap) = indicator(s, paint.textSize / d)
            // as high as the value's `normal` line + its 1 px margins whatever the field's line-height (Chrome on Android:
            // android.css `::-webkit-date-and-time-value`; 21 px under preflight's inherited 24); the UA sets its width
            return floatArrayOf(ceil(edit + gap + size), fonts.metrics(paint).let { it.ascent + it.descent + it.leading } / d + 2)
        }
        if (kind == FILE) { // 34 zeros, or the button and "No file chosen" (Chrome's LayoutFileUploadControl)
            val b = fileButton(s, fonts)
            val end = b.marginLeft + b.width + b.marginRight
            return floatArrayOf(ceil(maxOf(34 * paint.measureText("0"), end * d + paint.measureText("No file chosen"))) / d, maxOf(line, if (b.height < 0) line else b.height))
        }
        val (avg, extra) = charWidths(s, paint)
        fun number(name: String, fallback: Double): Double =
            (element.props[name]?.number ?: string(name)?.toDoubleOrNull() ?: fallback).let { if (it >= 1) Math.floor(it) else fallback }
        return when (kind) {
            BUTTON -> floatArrayOf(paint.measureText(buttonLabel) / d, line) // Chrome: the text's own width
            SELECT -> { // Blink's menu list: the widest option (device px, rounded up) + the theme's padding while the
                // appearance is not none (Chrome on Android: 4 before, 1 + a 15 px arrow after, 1 above and below a
                // content area as high as ascent + descent); `appearance: none`: no chevron (the CSS draws its own)
                val widest = options.maxOfOrNull { paint.measureText(it.label) } ?: 0f
                if (s.get(NNProp.appearance)?.keyword == "none") floatArrayOf(ceil(widest) / d, line)
                else floatArrayOf(ceil(widest) / d + 20f, fonts.metrics(paint).let { it.ascent + it.descent } / d + 2f)
            }
            // device pixels rounded up, as Chrome lays out at the device scale; a textarea (overflow auto) adds Chrome on
            // Android's 4 px overlay scrollbar thickness unless it does not scroll
            AREA -> floatArrayOf(ceil(number("cols", 20.0).toFloat() * avg) / d + (if (s[NNProp.overflowY]?.keyword in NO_SCROLL) 0f else 4f),
                number("rows", 2.0).toFloat() * line)
            else -> floatArrayOf(ceil(number("size", 20.0).toFloat() * avg + maxOf(0f, extra - avg)) / d, fieldLine(s, line) { fonts.metrics(paint).let { it.ascent + it.descent + it.leading } / d })
        }
    }

    /** A text field's line, Blink's inner editor's (TextControlInnerEditorElement::CustomStyleForLayoutObject): `normal`
     *  when the line-height is not above the font size, or the field's height is a percentage or a px length above the
     *  line-height (Chrome 157 at 24 px, `line-height: 32px`: 32 with `h-[22px]`, 28 with `h-[40px]` or
     *  `leading-[22px]`). iOS's twin: NNTextControl.fieldLine. */
    private inline fun fieldLine(s: NNComputedStyle, line: Float, normal: () -> Float): Float {
        val lh = s.lineHeightPx ?: return line
        val h = s[NNProp.height]
        val percent = h is NNStyleValue.Percent || h is NNStyleValue.Lst && h.items.any { it is NNStyleValue.Percent }
        if (s.fontSize >= lh || percent || (h is NNStyleValue.Num && h.value > lh)) return normal()
        return lh.toFloat()
    }

    /** Blink's character widths for `size` / `cols` (layout_box.cc TextFieldIntrinsicInlineSize, TextAreaIntrinsicInlineSize)
     *  in device px, as Chrome on Android computes them: the average is the primary font's OS/2 xAvgCharWidth (rounded up
     *  from .5), a text field's extra its head bbox width (SimpleFontData max_char_width_ off Apple platforms); for the
     *  families Blink does not trust (as named first in font-family), an average wider than 1.7 '0's, or without the
     *  tables, the '0' advance and no extra. The Swift twin is NNFormControl.charWidths (Chrome on macOS's 'x' / ascent). */
    private fun charWidths(s: NNComputedStyle, paint: android.text.TextPaint): Pair<Float, Float> {
        val zero = paint.measureText("0")
        val first = (s[NNProp.fontFamily].keyword ?: "system").substringBefore(',')
        if (first in UNTRUSTED_AVERAGE || android.os.Build.VERSION.SDK_INT < 31) return zero to 0f
        val t = fontTables(paint) ?: return zero to 0f
        val avg = t[0] * paint.textSize
        if (avg <= 0f || avg > zero * 1.7f) return zero to 0f
        return maxOf(avg, Math.round(avg).toFloat()) to Math.round(t[1] * paint.textSize).toFloat()
    }

    /** A textarea of `field-sizing: content`: as high as its text (the placeholder's while empty) at `width` CSS px, at
     *  least one line (iOS: NNTextControl.sizeThatFits; Chrome's LayoutTextControlMultiLine). The box measures it per
     *  layout (NNBox.measure), an edit re-measures it (edited / setValue). */
    fun growsWithContent(s: NNComputedStyle?): Boolean = kind == AREA && s?.get(NNProp.fieldSizing)?.keyword == "content"

    private var lastGrownWidth = Float.NaN
    private var lastGrownHeight = Float.NaN

    fun contentHeight(s: NNComputedStyle, fonts: NNFonts, width: Float): Float {
        val paint = fonts.paint(s)
        val d = fonts.density
        // `normal` as measure()'s (Blink: ascent + descent + line gap at the device scale; iOS NNFormControl.lineHeight)
        val line = s.lineHeightPx?.toFloat() ?: fonts.metrics(paint).let { it.ascent + it.descent + it.leading } / d
        val shown = if (value.isEmpty()) (string("placeholder") ?: " ") else value + if (value.endsWith("\n")) " " else ""
        val layout = StaticLayout.Builder.obtain(shown, 0, shown.length, paint, maxOf(1, ceil(width * d).toInt())).setIncludePad(false).build()
        // CSS line-height: each line is that tall (the EditText draws with it: NNControlView), else the font's own
        val h = if (s.lineHeightPx != null) layout.lineCount * line else layout.height / d
        val result = maxOf(line, ceil(h))
        lastGrownWidth = width
        lastGrownHeight = result
        return result
    }

    /** An edit of a growing textarea: its box measures again in the next layout only if its height changed. */
    private fun regrow() {
        val box = element.box ?: return
        val style = box.style ?: return
        if (!growsWithContent(style)) return
        val w = lastGrownWidth
        val prev = lastGrownHeight
        if (!w.isNaN() && !prev.isNaN()) {
            if (contentHeight(style, document.fonts, w) == prev) return
        }
        dev.nextnative.layout.NNYogaNative.markDirty(box.yoga)
        document.setNeedsFlush()
    }

    /** What main shows (an immutable snapshot for the mount transaction). `insets`: padding + border in CSS px. */
    fun spec(s: NNComputedStyle?, fonts: NNFonts, insets: FloatArray): NNControlSpec {
        val d = fonts.density
        val style = s
        val paint = style?.let { fonts.paint(it) }
        val matrix = style?.colorMatrix
        fun color(p: NNProp): Int = style?.get(p)?.color?.let { NNColors.argb(matrix!!.apply(it)) } ?: 0
        val placeholderStyle = style?.let { NNForms.placeholderStyle(element, it, document) }
        val placeholderColor = placeholderStyle?.get(NNProp.color)?.color?.let { NNColors.argb(placeholderStyle.colorMatrix.apply(it)) } ?: 0
        val placeholderPaint = placeholderStyle?.let { fonts.paint(it) }
        val lineHeight = style?.lineHeightPx?.toFloat()?.times(d) ?: 0f
        return NNControlSpec(
            control = this,
            kind = kind,
            value = when (kind) {
                SELECT -> optionLabel()
                BUTTON -> buttonLabel
                DATE -> if (value.isEmpty()) NNDateValue.placeholder(dateKind!!, withSeconds, java.util.Locale.getDefault())
                    else NNDateValue.display(dateKind!!, value, withSeconds, java.util.Locale.getDefault())
                FILE -> fileLabel
                else -> value
            },
            valueVersion = valueVersion,
            eventCount = eventCount,
            checked = checked,
            placeholder = string("placeholder"),
            placeholderColor = placeholderColor,
            placeholderTypeface = placeholderPaint?.typeface,
            placeholderTextSize = placeholderPaint?.textSize ?: 0f,
            // a transparent text color is drawn transparent (0 means "none" to the views: black)
            textColor = color(NNProp.color).let { if (it == 0 && style?.get(NNProp.color)?.color != null) CLEAR else it },
            caretColor = style?.get(NNProp.caretColor)?.color?.let { NNColors.argb(matrix!!.apply(it)) },
            accentColor = color(NNProp.accentColor),
            typeface = paint?.typeface,
            textSize = paint?.textSize ?: 16f * d,
            letterSpacing = paint?.letterSpacing ?: 0f,
            lineHeight = lineHeight,
            align = when (style?.get(NNProp.textAlign)?.keyword) { "center" -> 1; "right", "end" -> 2; else -> 0 },
            insets = IntArray(4) { Math.round(insets[it] * d) },
            inputType = inputType(),
            imeOptions = imeOptions(),
            maxLength = element.props["maxLength"]?.number?.toInt() ?: string("maxLength")?.toIntOrNull() ?: -1,
            enabled = !NNForms.isDisabled(element),
            readOnly = flag("readOnly"),
            appearanceNone = style?.get(NNProp.appearance)?.keyword == "none",
            autofill = autofillHint(),
            focusRequest = focusRequests,
            focusCancelled = focusCancelled,
            blurRequest = blurRequests,
            selectRequest = selectRequests,
            selection = if (selectRequests > 0) intArrayOf(selectionStart, selectionEnd) else null,
            pickerRequest = pickerRequests,
            options = if (kind == SELECT) options.map { it.label }.toTypedArray() else null,
            optionsEnabled = if (kind == SELECT) options.map { !it.disabled }.toBooleanArray() else null,
            selected = selected,
            checkedOptions = if (multiple) BooleanArray(options.size) { it in picked } else null,
            datalist = if (kind == TEXT || kind == COLOR) datalist() else null,
            showsKeyboard = string("inputMode")?.lowercase() != "none",
            autoFocus = isText && flag("autoFocus") && !NNForms.isDisabled(element),
            fraction = if (isDrawn(kind) && kind != COLOR) fraction() else 0f,
            region = if (kind == METER) region() else 0,
            indeterminate = kind == PROGRESS && element.props["value"] == null,
            styled = isDrawn(kind) && style != null && styled(style),
            track = if (isDrawn(kind) && style != null) part(style, NNElementState.controlTrack) else null,
            swatch = if (kind == COLOR && style != null) swatchInsets(style) else null,
            thumb = if (isDrawn(kind) && style != null) part(style, NNElementState.controlThumb) else null,
            dateType = dateKind?.type,
            dateValue = if (kind == DATE) value else null,
            min = string("min"),
            max = string("max"),
            step = number("step"),
            indicator = if (kind == DATE && paint != null && style != null) indicator(style, paint.textSize / d).let { it.first * d } else 0f,
            indicatorAlpha = if (kind == DATE && paint != null && style != null) indicator(style, paint.textSize / d).third else 1f,
            fileButton = if (kind == FILE && style != null) fileButton(style, fonts) else null,
            accept = string("accept"),
            multiple = flag("multiple"),
            capture = element.props["capture"] != null,
            growLimit = if (growsWithContent(style)) growLimit(style!!, insets) * d else -1f,
            platformLook = element.platformLook != null,
            pickerStyle = dev.nextnative.style.NNNativeLook.pickerStyle(style),
        )
    }

    /** A growing textarea's content height at its `max-height` (CSS px; infinite without one): past it the box stops
     *  growing and the text scrolls inside (render/NNControlView.layoutNow). */
    private fun growLimit(s: NNComputedStyle, insets: FloatArray): Float {
        val max = s[NNProp.maxHeight].number?.toFloat() ?: return Float.POSITIVE_INFINITY
        return maxOf(0f, max - if (s[NNProp.boxSizing].keyword != "content-box") insets[1] + insets[3] else 0f)
    }

    // MARK: helpers

    private fun changed() {
        document.controlChanged(element)
        regrow()
        NNForms.statesMayChange(element, document) // a value set by script or reset, a checked change (forms/NNFormStates)
    }

    /** A checkbox's `indeterminate` (a JS property, forms.js; a click clears it): `:indeterminate` (forms/NNFormStates). */
    var indeterminate = false
        set(v) { if (v != field) { field = v; NNForms.statesMayChange(element, document) } }
    /** The user edited the value (an input or change event), and its validity shows (`:user-valid` / `:user-invalid`:
     *  edited and left, or a submit attempt); a form reset clears both. */
    var userEdited = false
    var userInteracted = false

    fun string(name: String): String? = when (val v = element.props[name]) {
        is NNValue.Str -> v.value
        is NNValue.Number -> dev.nextnative.flight.FlightJSON.numberString(v.value)
        else -> null
    }

    private fun flag(name: String): Boolean = element.props[name]?.bool == true

    private val buttonLabel: String
        get() = string("value") ?: when (inputType(element)) { "submit" -> "Submit"; "reset" -> "Reset"; else -> "" }

    private fun optionLabel(): String = when {
        multiple -> if (picked.size == 1) options[picked.first()].label else "${picked.size} selected" // Blink's menu list text
        selected in options.indices -> options[selected].label
        else -> ""
    }

    /** Selects the option with value `v`. None has it: HTML's `value` setter (`none`, script's `select.value =`) leaves no
     *  option selected; React's `value` prop (updateOptions) and an option list that lost the selected one select the
     *  first enabled option (HTML's selectedness setting). */
    private fun select(v: String, none: Boolean = false) {
        val i = options.indexOfFirst { it.value == v }
        val index = if (i >= 0 || none) i else options.indexOfFirst { !it.disabled }
        val newValue = if (index in options.indices) options[index].value else ""
        if (index == selected && newValue == value) return
        selected = index
        value = newValue
        valueVersion++
        changed()
    }

    /** The options of the `<datalist>` the field's `list` names (its `<option>` descendants not disabled: the value, else
     *  the text; the label, else the text when it differs), values and labels alternating; null without one (iOS:
     *  NNTextControl.suggestions, which filters on its side). A color input keeps only valid simple colours (#rrggbb), as
     *  Blink's ColorInputType::Suggestions (TypeMismatchFor: IsValidColorString). */
    private fun datalist(): Array<String>? {
        val id = string("list") ?: return null
        val list = document.element(id)?.takeIf { it.tag == "datalist" } ?: return null
        val out = ArrayList<String>()
        fun walk(e: NNElement) {
            for (c in e.children) {
                if (c.isText) continue
                if (c.tag != "option") { walk(c); continue }
                if (c.props["disabled"]?.bool == true) continue
                val content = optionText(c)
                val v = c.props["value"]?.let { string2(it) } ?: content
                if (v.isEmpty() || (kind == COLOR && !SIMPLE_COLOR.matches(v))) continue
                out.add(v); out.add(c.props["label"]?.string ?: if (content != v) content else "")
            }
        }
        walk(list)
        return out.toTypedArray()
    }

    private fun defaultSelection(): String =
        (options.firstOrNull { it.selected } ?: options.firstOrNull { !it.disabled })?.value ?: ""

    /** Its options with their `:default` (forms/NNFormStates): `selected` on the option, else a value of the select's
     *  `defaultValue` (React's defaultSelected) or, server-rendered, of its `value` (the `selected` attribute Next renders). */
    fun defaultOptions(): List<Pair<NNElement, Boolean>> {
        val given = element.props["defaultValue"] ?: if (element.id < 0) element.props["value"] else null
        val values = given?.let { v -> v.array?.mapNotNull { string2(it) } ?: listOfNotNull(string2(v)) } ?: emptyList()
        val out = ArrayList<Pair<NNElement, Boolean>>()
        fun walk(el: NNElement) {
            for (c in el.children) {
                if (c.isText) continue
                if (c.tag == "option") {
                    out.add(c to (c.props["selected"]?.bool == true ||
                        (values.isNotEmpty() && (c.props["value"]?.let { string2(it) } ?: optionText(c)) in values)))
                } else walk(c)
            }
        }
        walk(element)
        return out
    }

    private fun readOptions(): List<Option> {
        val out = ArrayList<Option>()
        fun walk(el: NNElement, groupDisabled: Boolean) {
            for (c in el.children) {
                if (c.isText) continue
                when (c.tag) {
                    "option" -> {
                        val label = c.props["label"]?.string ?: optionText(c)
                        val v = c.props["value"]?.let { string2(it) } ?: optionText(c)
                        out.add(Option(label, v, groupDisabled || c.props["disabled"]?.bool == true, c.props["selected"]?.bool == true))
                    }
                    "optgroup" -> walk(c, groupDisabled || c.props["disabled"]?.bool == true)
                    else -> walk(c, groupDisabled)
                }
            }
        }
        walk(element, false)
        return out
    }

    private fun string2(v: NNValue): String? = when (v) {
        is NNValue.Str -> v.value
        is NNValue.Number -> dev.nextnative.flight.FlightJSON.numberString(v.value)
        else -> null
    }

    /** HTML type / inputMode / autoCapitalize / autoCorrect → Android's input type, as Chrome on Android maps them. */
    private fun inputType(): Int {
        if (!isText) return InputType.TYPE_NULL
        var t = InputType.TYPE_CLASS_TEXT
        var multiline = kind == AREA
        when (if (kind == AREA) "textarea" else inputType(element)) {
            "email" -> t = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
            "url" -> t = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            "tel" -> t = InputType.TYPE_CLASS_PHONE
            "number" -> t = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL or InputType.TYPE_NUMBER_FLAG_SIGNED
            "password" -> t = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            "search" -> t = InputType.TYPE_CLASS_TEXT
            "textarea" -> t = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            else -> t = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        }
        when (string("inputMode")?.lowercase()) {
            "numeric" -> t = InputType.TYPE_CLASS_NUMBER
            "decimal" -> t = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
            "tel" -> t = InputType.TYPE_CLASS_PHONE
            "email" -> t = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
            "url" -> t = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            "text", "search" -> if (t and InputType.TYPE_MASK_CLASS != InputType.TYPE_CLASS_TEXT) t = InputType.TYPE_CLASS_TEXT
        }
        if (t and InputType.TYPE_MASK_CLASS == InputType.TYPE_CLASS_TEXT) {
            when (string("autoCapitalize")?.lowercase()) {
                "off", "none" -> t = t and InputType.TYPE_TEXT_FLAG_CAP_SENTENCES.inv()
                "words" -> t = (t and InputType.TYPE_TEXT_FLAG_CAP_SENTENCES.inv()) or InputType.TYPE_TEXT_FLAG_CAP_WORDS
                "characters" -> t = (t and InputType.TYPE_TEXT_FLAG_CAP_SENTENCES.inv()) or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS
            }
            val correct = element.props["autoCorrect"]
            if (correct?.string?.lowercase() == "off" || correct?.bool == false || element.props["spellCheck"]?.bool == false ||
                string("spellCheck") == "false") t = t or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            if (multiline) t = t or InputType.TYPE_TEXT_FLAG_MULTI_LINE
        }
        return t
    }

    private fun imeOptions(): Int {
        val hint = string("enterKeyHint")?.lowercase()
        val action = when (hint) {
            "done" -> EditorInfo.IME_ACTION_DONE
            "go" -> EditorInfo.IME_ACTION_GO
            "next" -> EditorInfo.IME_ACTION_NEXT
            "previous" -> EditorInfo.IME_ACTION_PREVIOUS
            "search" -> EditorInfo.IME_ACTION_SEARCH
            "send" -> EditorInfo.IME_ACTION_SEND
            "enter" -> EditorInfo.IME_ACTION_NONE
            else -> if (kind == TEXT && inputType(element) == "search") EditorInfo.IME_ACTION_SEARCH else NNForms.returnKey(element, document)
        }
        return action or EditorInfo.IME_FLAG_NO_FULLSCREEN
    }

    private fun autofillHint(): String? = NNTextValue.autofillHint(string("autoComplete"), inputType(element))

    companion object {
        /** A valid simple colour (HTML): a color input's datalist keeps only these. */
        private val SIMPLE_COLOR = Regex("^#[0-9a-fA-F]{6}$")
        const val TEXT = 1
        const val AREA = 2
        const val CHECK = 3
        const val RADIO = 4
        const val BUTTON = 5
        const val SELECT = 6
        const val RANGE = 7
        const val PROGRESS = 8
        const val METER = 9
        const val DATE = 10
        const val FILE = 11
        const val COLOR = 12
        private val RANGE_PROPS = listOf("value", "min", "max", "step")
        private val NO_SCROLL = setOf("hidden", "clip")

        /** Families whose OS/2 average width Blink does not trust (layout_text_control.cc kFontFamiliesWithInvalidCharWidth). */
        private val UNTRUSTED_AVERAGE = setOf("American Typewriter", "Arial Hebrew", "Chalkboard", "Cochin", "Corsiva Hebrew", "Courier",
            "Euphemia UCAS", "Geneva", "Gill Sans", "Hei", "Helvetica", "Hoefler Text", "InaiMathi", "Kai", "Lucida Grande", "Marker Felt",
            "Monaco", "Mshtakan", "New Peninim MT", "Osaka", "Raanana", "STHeiti", "Symbol", "Times", "Apple Braille", "Apple LiGothic",
            "Apple LiSung", "Apple Symbols", "AppleGothic", "AppleMyungjo", "#GungSeo", "#HeadLineA", "#PCMyungjo", "#PilGi")
        private val tables = java.util.WeakHashMap<android.text.TextPaint, FloatArray>()

        /** The paint's primary font's OS/2 xAvgCharWidth and head xMax - xMin per em (the font file that draws '0', its
         *  face in a collection), null without them (API 31+: TextRunShaper). */
        private fun fontTables(paint: android.text.TextPaint): FloatArray? {
            val out = synchronized(tables) { tables[paint] } ?: try {
                val glyphs = android.graphics.text.TextRunShaper.shapeTextRun("0", 0, 1, 0, 1, 0f, 0f, false, paint)
                val font = glyphs.getFont(0)
                val b = font.buffer.duplicate().order(java.nio.ByteOrder.BIG_ENDIAN)
                val dir = if (b.getInt(0) == 0x74746366) b.getInt(12 + 4 * font.ttcIndex) else 0 // 'ttcf'
                var os2 = -1; var head = -1
                for (i in 0 until (b.getShort(dir + 4).toInt() and 0xFFFF)) {
                    val rec = dir + 12 + i * 16
                    when (b.getInt(rec)) { 0x4F532F32 -> os2 = b.getInt(rec + 8); 0x68656164 -> head = b.getInt(rec + 8) }
                }
                val upem = if (head >= 0) b.getShort(head + 18).toInt() and 0xFFFF else 0
                if (os2 < 0 || upem == 0) FloatArray(0)
                else floatArrayOf(b.getShort(os2 + 2) / upem.toFloat(), (b.getShort(head + 40) - b.getShort(head + 36)) / upem.toFloat())
            } catch (e: RuntimeException) { FloatArray(0) }.also { synchronized(tables) { tables[paint] = it } }
            return if (out.isEmpty()) null else out
        }

        /** An option's text (its value and label without those attributes): NNTextValue.collapse. */
        fun optionText(o: NNElement): String = NNTextValue.collapse(o.textContent)

        /** Drawn by render/NNControlView without a field: progress, meter, range and color. */
        fun isDrawn(kind: Int) = kind == RANGE || kind == PROGRESS || kind == METER || kind == COLOR

        fun inputType(el: NNElement): String = (el.props["type"]?.string ?: "text").lowercase()

        /** The control kind of a form element, or 0 (no native control: hidden inputs, unsupported types, other tags). */
        fun kind(el: NNElement): Int = when (el.tag) {
            "textarea" -> AREA
            "select" -> SELECT
            "progress" -> PROGRESS
            "meter" -> METER
            "input" -> when (inputType(el)) {
                "range" -> RANGE
                "file" -> FILE
                "date", "time", "datetime-local", "month", "week" -> DATE
                "color" -> COLOR
                "hidden", "image" -> 0
                "checkbox" -> CHECK
                "radio" -> RADIO
                "submit", "reset", "button" -> BUTTON
                else -> TEXT
            }
            else -> 0
        }
    }
}

/** What main shows for a control: an immutable snapshot taken at the flush that changed it (render/NNControlView). */
/** A text color with no alpha that is not 0 (0: none, the views' black). */
const val CLEAR = 0x00FFFFFF

class NNControlSpec(
    @JvmField val control: NNControl,
    @JvmField val kind: Int,
    @JvmField val value: String,
    /** Bumped whenever nn-core sets the value (main applies a new version only if `eventCount` is its own). */
    @JvmField val valueVersion: Int,
    @JvmField val eventCount: Int,
    @JvmField val checked: Boolean,
    @JvmField val placeholder: String?,
    @JvmField val placeholderColor: Int,
    /** The `::placeholder` style's face and size (px; 0: the text's): `font-style: italic`, a smaller size */
    @JvmField val placeholderTypeface: Typeface?,
    @JvmField val placeholderTextSize: Float,
    @JvmField val textColor: Int,
    @JvmField val accentColor: Int,
    @JvmField val typeface: Typeface?,
    /** px */
    @JvmField val textSize: Float,
    @JvmField val letterSpacing: Float,
    /** px, 0 = normal */
    @JvmField val lineHeight: Float,
    /** 0 start, 1 center, 2 end */
    @JvmField val align: Int,
    /** padding + border, px: left, top, right, bottom */
    @JvmField val insets: IntArray,
    @JvmField val inputType: Int,
    @JvmField val imeOptions: Int,
    @JvmField val maxLength: Int,
    @JvmField val enabled: Boolean,
    @JvmField val readOnly: Boolean,
    @JvmField val appearanceNone: Boolean,
    @JvmField val autofill: String?,
    @JvmField val focusRequest: Int,
    /** Focus requests up to this one were superseded before the view applied them: skipped (NNControl.focus). */
    @JvmField val focusCancelled: Int,
    @JvmField val blurRequest: Int,
    @JvmField val selectRequest: Int,
    @JvmField val selection: IntArray?,
    @JvmField val pickerRequest: Int,
    @JvmField val options: Array<String>?,
    @JvmField val optionsEnabled: BooleanArray?,
    @JvmField val selected: Int,
    /** `<select multiple>`: the picked options (the dialog's checkboxes); null for a single select. */
    @JvmField val checkedOptions: BooleanArray? = null,
    /** `<datalist>` of a text input (`list`): its options' values and labels, alternating (a label "" when none); main
     *  filters them by the text in the field (render/NNControlView.showSuggestions). */
    @JvmField val datalist: Array<String>? = null,
    @JvmField val showsKeyboard: Boolean,
    /** `autoFocus`: the field takes the focus and the keyboard when its view first shows (as focus() from a mount effect). */
    @JvmField val autoFocus: Boolean = false,
    /** Drawn controls: the filled fraction, a meter's region (0 optimum, 1 suboptimum, 2 even less good), an
     *  indeterminate progress, the fallback look (`styled`), the parts' styles (track/bar, thumb/value). */
    @JvmField val fraction: Float = 0f,
    @JvmField val region: Int = 0,
    @JvmField val indeterminate: Boolean = false,
    @JvmField val styled: Boolean = false,
    @JvmField val track: NNControlPart? = null,
    @JvmField val thumb: NNControlPart? = null,
    /** Date and time inputs: the type, the wire value, min/max/step (the platform dialog's bounds); the indicator's
     *  side in px. File inputs: the button, accept/multiple/capture (the intent). */
    @JvmField val dateType: String? = null,
    @JvmField val dateValue: String? = null,
    @JvmField val min: String? = null,
    @JvmField val max: String? = null,
    @JvmField val step: Double? = null,
    @JvmField val indicator: Float = 0f,
    @JvmField val indicatorAlpha: Float = 1f,
    @JvmField val fileButton: NNFileButton? = null,
    @JvmField val accept: String? = null,
    @JvmField val multiple: Boolean = false,
    @JvmField val capture: Boolean = false,
    /** `caret-color: transparent` (input-otp's field over its slots): no cursor */
    @JvmField val caretColor: Int? = null,
    /** `field-sizing: content` textarea: the text height (px) past which the box stops growing (NNControl.growLimit);
     *  -1: the box never grows with its text. */
    @JvmField val growLimit: Float = -1f,
    /** `--native-look: platform` (style/NNNativeLook): a switch checkbox is a Switch, a range a SeekBar, a select's list
     *  a dropdown under it; `pickerStyle` (`--native-picker-style`) `wheels`: the spinner date and time pickers. */
    @JvmField val platformLook: Boolean = false,
    @JvmField val pickerStyle: String = "compact",
    /** Color inputs: the swatch wrapper's padding (CSS px: left, top, right, bottom); the swatch is `thumb`. */
    @JvmField val swatch: FloatArray? = null,
)

/** A file input's button: its part style (background, radius, border), title, margins, border-box size and insets
 *  (padding + border: left, top, right, bottom), all CSS px (a negative height: that percent of the content box). */
class NNFileButton(
    @JvmField val part: NNControlPart?,
    @JvmField val title: String,
    @JvmField val marginLeft: Float,
    @JvmField val marginRight: Float,
    @JvmField val width: Float,
    @JvmField val height: Float,
    @JvmField val insets: FloatArray,
    @JvmField val textColor: Int,
    @JvmField val typeface: Typeface?,
    @JvmField val textSize: Float,
)

/** A picked file: a copy in the app's cache. `lastModified`: ms since 1970. */
class NNPickedFile(val path: String, val name: String, val type: String, val size: Long, val lastModified: Double) {
    val json: Map<String, Any?> get() = mapOf("path" to path, "name" to name, "type" to type, "size" to size.toDouble(), "lastModified" to lastModified)
}

/** A drawn control's part (`::-webkit-slider-thumb`…), reduced: CSS px, ARGB colors (0 = none), -1 = auto size. */
class NNControlPart(
    @JvmField val background: Int,
    /** The top-left corner's horizontal and vertical radius: CSS px, or (negative) a percentage of the part's width / height. */
    @JvmField val radius: Float,
    @JvmField val radiusY: Float,
    @JvmField val width: Float,
    @JvmField val height: Float,
    @JvmField val borderWidth: Float,
    @JvmField val borderColor: Int,
    @JvmField val appearanceNone: Boolean,
)

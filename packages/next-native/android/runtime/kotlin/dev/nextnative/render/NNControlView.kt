// The widget of a form control, inside its box view (main thread; the twin of ios/Runtime/Forms/NNTextControl,
// NNCheckControl, NNSelectControl and NNInputButton). The box view paints the CSS box (background, border, radius,
// shadow, outline); this view fills it and draws the content inside the padding box with the element's font and colors:
//   * text inputs and textareas: a framework EditText (Chrome on Android's own control, so the IME, selection handles,
//     autofill and accessibility are the platform's), transparent, padded by the box's padding + border;
//   * checkbox and radio: drawn (rounded square / circle in `accent-color`, Chrome's blue by default), or nothing with
//     `appearance: none`, where the CSS box and `checked:` variants are the whole look;
//   * progress, meter and `<input type=range>`: drawn as Chrome (the twin of ios/Runtime/Forms/NNDrawnControls.swift:
//     an 8 px pill track, the accent fill, a meter's region colors, a range's 16 px thumb, the fallback look under
//     author borders or backgrounds); a range takes a horizontal drag or a tap, posted to nn-core (NNControl.slid);
//   * `<input type=submit|reset|button>`: its label, centered; `<select>`: the selected option and a chevron, and a
//     single-choice dialog of its options on tap (the default action reaches nn-core first, NNForms.activate); while
//     that list is open something is presented (`pickerShowing`: no deployment switch under it, SPEC §15.1);
//     `<select multiple>`: a dialog of checkboxes, each tap applied (input, change) as a tap in Chrome for Android's
//     list box (html-elements-2);
//   * a text input with a `<datalist>` (`list`): its options as chips in a strip over the keyboard, as Chrome for
//     Android 156 shows them, filtered by the text; a pick typed into the field (input and change) (html-elements-2).
// The live value goes both ways through forms/NNControl's event counter: edits post (text, selection, count) to nn-core;
// values from nn-core apply only when stamped with this view's current count (no keystroke is lost to a stale render).

package dev.nextnative.render

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.Context
import android.content.DialogInterface
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.text.Editable
import android.text.InputFilter
import android.text.SpannableString
import android.text.Spanned
import android.text.style.AbsoluteSizeSpan
import android.text.style.TypefaceSpan
import android.text.TextWatcher
import android.text.method.KeyListener
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.CollectionInfo
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.ListView
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNNavigator
import dev.nextnative.dom.NNDocument
import dev.nextnative.forms.NNControl
import dev.nextnative.forms.NNControlSpec
import dev.nextnative.forms.NNForms

class NNControlView(context: Context, density: Float) : ViewGroup(context) {
    /** Device pixels per CSS px (NNBoxView.densityChanged: the display's changed, and the spec follows). */
    internal var density: Float = density

    companion object {
        private const val CHROME_BLUE = 0xFF0075FF.toInt()
        /** A meter's optimum, suboptimum, even-less-good colors (Chrome). */
        private val METER_COLORS = intArrayOf(0xFF107C10.toInt(), 0xFFFFB900.toInt(), 0xFFD83B01.toInt())
        /** The fallback meter's WebKit gradients (optimum, suboptimum, even less good, the bar). */
        private val METER_GRADIENTS = arrayOf(intArrayOf(0xaadd77, 0xcceeaa, 0x77aa33, 0x77aa33, 0xaadd77), intArrayOf(0xffee77, 0xffffcc, 0xddbb33, 0xddbb33, 0xffee77),
            intArrayOf(0xff7777, 0xffcccc, 0xdd4444, 0xdd4444, 0xff7777), intArrayOf(0xdddddd, 0xeeeeee, 0xcccccc, 0xcccccc, 0xdddddd))

        /** A color input's `#rrggbb` value as opaque ARGB (black when it is not one). */
        fun colorOf(hex: String): Int = 0xFF000000.toInt() or ((if (hex.length == 7) hex.substring(1).toIntOrNull(16) else null) ?: 0)

        /** WCAG contrast of two ARGB colors. */
        fun contrast(a: Int, b: Int): Double {
            fun lum(c: Int): Double {
                fun f(v: Int): Double { val x = v / 255.0; return if (x <= 0.03928) x / 12.92 else Math.pow((x + 0.055) / 1.055, 2.4) }
                return 0.2126 * f(Color.red(c)) + 0.7152 * f(Color.green(c)) + 0.0722 * f(Color.blue(c))
            }
            val x = lum(a); val y = lum(b)
            return (maxOf(x, y) + 0.05) / (minOf(x, y) + 0.05)
        }

        /** The open form dialog (main thread), also checked at the deployment safe point. Dialog.isShowing
         *  is true as soon as show() returns, even before the first traversal attaches the decor view. */
        private var picker: java.lang.ref.WeakReference<AlertDialog>? = null
        val pickerShowing: Boolean get() = picker?.get()?.isShowing == true

        /** Two taps can reach nn-core before the first dialog takes focus. Check at presentation time, including
         *  hidden inputs. Only the current date dialog can hand off to a clock. A queued second OK from that
         *  date then finds the clock in its place. */
        internal fun showPickerDialog(dialog: AlertDialog, replacing: DialogInterface? = null): Boolean {
            if (picker?.get()?.takeIf { it.isShowing } !== replacing) return false
            dialog.show()
            picker = java.lang.ref.WeakReference(dialog)
            return true
        }
    }

    private var spec: NNControlSpec? = null
    private var edit: NNEditText? = null
    /** User edits so far (the event counter). */
    private var eventCount = 0
    private var appliedVersion = -1
    private var appliedFocus = 0
    private var appliedBlur = 0
    private var appliedSelect = 0
    private var appliedPicker = 0
    private var applying = false
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val path = Path()
    private val rect = RectF()

    init {
        setWillNotDraw(false)
        clipChildren = false
    }

    val control: NNControl? get() = spec?.control
    /** The text field, the accessibility node of a text control (app/NNAccessibilityProvider). */
    internal val editText: NNEditText? get() = edit

    fun apply(s: NNControlSpec) {
        val old = spec
        spec = s
        if (old == null) appliedPicker = s.pickerRequest // a list opens on a tap seen by this view only
        alpha = if (!s.enabled && (s.kind == NNControl.CHECK || s.kind == NNControl.RADIO || s.kind == NNControl.SELECT)) 0.5f else 1f
        if (s.indeterminate && !s.styled) postInvalidateOnAnimation() // the indeterminate sweep (onDraw keeps it going)
        if (s.kind == NNControl.TEXT || s.kind == NNControl.AREA) applyText(s, old) else invalidate()
        applyPlatform(s)
        val focus = s.focusRequest > appliedFocus
        val blur = s.blurRequest > appliedBlur
        if (focus || blur) {
            // A replacement view can see both counters for the first time. Apply only the latest intent.
            appliedFocus = s.focusRequest
            appliedBlur = s.blurRequest
            autoFocusPending = false
            if (focus && s.focusRequest > s.focusCancelled) focusField(s)
            else if (blur) blurField()
        } else if (old == null && s.autoFocus && !s.control.didAutoFocus) {
            // React's `autoFocus` / the `autofocus` attribute: focused with the keyboard, as focus() from a mount effect
            // (React Native's autoFocus), in the frame the
            // view first shows: on a pushed screen or a sheet the IME rises as it enters
            autoFocusPending = true
            if (isAttachedToWindow) post { autoFocus() }
        }
        if (s.selectRequest > appliedSelect) {
            appliedSelect = s.selectRequest
            // select() (0 to the end) or setSelectionRange's range, clamped to the text the field shows
            edit?.let { e -> val n = e.text?.length ?: 0; val sel = s.selection
                if (sel == null) e.selectAll() else e.setSelection(sel[0].coerceIn(0, n), sel[1].coerceIn(sel[0].coerceIn(0, n), n)) }
        }
        if (s.pickerRequest > appliedPicker) {
            appliedPicker = s.pickerRequest
            showPicker(s)
        }
    }

    /** Automation `type` (debug builds): `text` as keystrokes into the field, through its TextWatcher like the IME's
     *  ("\n" is the IME action, as Enter on the keyboard). A field it focuses gets the caret at its end, as iOS's
     *  automation and a tap after the text put it. */
    fun type(text: String) {
        val e = edit ?: return
        if (!e.isEnabled) return // a disabled field (its own `disabled`, a `<fieldset disabled>`) takes no keystrokes, as a user's
        if (!e.hasFocus()) { e.requestFocus(); e.setSelection(e.text.length) }
        for (ch in text) {
            if (ch == '\n' && spec?.kind == NNControl.AREA) e.pressEnter() // a textarea's Enter: a key press, as the IME's (key)
            else if (ch == '\n') e.onEditorAction(e.imeOptions and android.view.inputmethod.EditorInfo.IME_MASK_ACTION)
            else e.text.insert(e.selectionEnd.coerceAtLeast(0), ch.toString())
        }
    }

    // MARK: text

    private fun applyText(s: NNControlSpec, old: NNControlSpec?) {
        val e = edit ?: NNEditText(context, this).also {
            edit = it
            it.background = null
            it.defaultFocusHighlightEnabled = false
            it.includeFontPadding = false
            it.isHorizontalFadingEdgeEnabled = false
            addView(it)
            it.addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(t: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(t: CharSequence?, start: Int, before: Int, count: Int) {}
                override fun afterTextChanged(t: Editable?) = edited()
            })
            it.setOnFocusChangeListener { _, focused -> focusChanged(focused) }
            it.setOnEditorActionListener { _, actionId, event ->
                val sp = spec ?: return@setOnEditorActionListener false
                if (sp.kind == NNControl.AREA) return@setOnEditorActionListener false
                if (event != null && event.action != KeyEvent.ACTION_DOWN) return@setOnEditorActionListener true
                if (actionId == EditorInfo.IME_NULL && event == null) return@setOnEditorActionListener false
                val c = sp.control
                NNCore.post { enter(c) }
                true
            }
            applying = true
            it.setText(s.value)
            applying = false
            postedText = s.value
            // A recycled row keeps its control. Continue the edit sequence that produced this value.
            eventCount = s.eventCount
            appliedVersion = s.valueVersion
        }
        // the attributes: some set the EditText's text again, unchanged (isSingleLine and a password inputType through
        // setTransformationMethod, filters), which fires the TextWatcher: no edit (juno-android-gaps: counted as one,
        // a new field's stale "" reached nn-core after a script's value of the next moment and onChange wrote "" back)
        applying = true
        if (old == null || old.typeface != s.typeface) e.typeface = s.typeface
        if (old == null || old.textSize != s.textSize) e.setTextSize(TypedValue.COMPLEX_UNIT_PX, s.textSize)
        if (old == null || old.letterSpacing != s.letterSpacing) e.letterSpacing = s.letterSpacing
        if (old == null || old.textColor != s.textColor) e.setTextColor(if (s.textColor != 0) s.textColor else Color.BLACK)
        if (old == null || old.caretColor != s.caretColor || old.textColor != s.textColor) {
            val caret = s.caretColor ?: e.currentTextColor
            e.isCursorVisible = Color.alpha(caret) != 0
            if (android.os.Build.VERSION.SDK_INT >= 29) {
                e.textCursorDrawable = e.textCursorDrawable?.mutate()?.apply { setTint(caret) }
            }
        }
        if (old == null || old.placeholder != s.placeholder || old.placeholderTypeface != s.placeholderTypeface
            || old.placeholderTextSize != s.placeholderTextSize || old.typeface != s.typeface || old.textSize != s.textSize) e.hint = hintText(s)
        if (old == null || old.placeholderColor != s.placeholderColor) {
            e.setHintTextColor(if (s.placeholderColor != 0) s.placeholderColor else (if (s.textColor != 0) (s.textColor and 0x00FFFFFF) or 0x80000000.toInt() else Color.GRAY))
        }
        val multiline = s.kind == NNControl.AREA
        val gravity = (if (multiline) Gravity.TOP else Gravity.CENTER_VERTICAL) or when (s.align) {
            1 -> Gravity.CENTER_HORIZONTAL; 2 -> Gravity.END; else -> Gravity.START
        }
        if (e.gravity != gravity) e.gravity = gravity
        if (old == null || old.inputType != s.inputType) {
            // the switch sets the text again (TextView's transformation): the caret went to 0, so a show-password eye's
            // next key landed first (`ab`, Show, `c` -> `cab`; Chrome `abc`): the selection is kept
            val a = e.selectionStart; val b = e.selectionEnd
            e.isSingleLine = !multiline // first: it resets the transformation a password type sets
            e.inputType = s.inputType
            e.typeface = s.typeface // a password type set MONOSPACE (and leaving one, the default family)
            if (multiline) e.setHorizontallyScrolling(false)
            if (old != null && a >= 0) { val n = e.text.length; e.setSelection(a.coerceIn(0, n), b.coerceIn(a.coerceIn(0, n), n)) }
        }
        if (old == null || old.imeOptions != s.imeOptions) e.imeOptions = s.imeOptions
        if (multiline && s.lineHeight > 0 && (old == null || old.lineHeight != s.lineHeight)) e.setLineHeight(Math.round(s.lineHeight))
        // CSS half-leading: TextView puts a line's extra spacing (line-height - font height) below its glyphs, Blink half
        // above: a textarea's text sat that much high (juno-chrome-pairs-leftovers: 21 px lines of 14 px Roboto, 2 CSS px
        // above Chrome on Android's). The glyphs move down by it; iOS centres them by `.baselineOffset` (NNTextControl).
        val lead = if (multiline && s.lineHeight > 0) ((Math.round(s.lineHeight) - e.paint.getFontMetricsInt(null)) / 2).coerceAtLeast(-s.insets[1]) else 0
        if (e.paddingLeft != s.insets[0] || e.paddingTop != s.insets[1] + lead || e.paddingRight != s.insets[2] || e.paddingBottom != s.insets[3])
            e.setPadding(s.insets[0], s.insets[1] + lead, s.insets[2], s.insets[3])
        if (old == null || old.maxLength != s.maxLength) e.filters = if (s.maxLength >= 0) arrayOf(InputFilter.LengthFilter(s.maxLength)) else arrayOf()
        if (e.isEnabled != s.enabled) e.isEnabled = s.enabled
        e.setReadOnly(s.readOnly)
        if (s.autofill != null && (old == null || old.autofill != s.autofill)) e.setAutofillHints(s.autofill)
        e.showSoftInputOnFocus = s.showsKeyboard
        applying = false
        // a value from nn-core: only when no keystroke happened since the event count it answers
        if (s.valueVersion != appliedVersion) {
            appliedVersion = s.valueVersion
            if (s.eventCount == eventCount && e.text.toString() != s.value) setText(e, s.value)
        }
    }

    /** Programmatic value: keeps the cursor where the edit happened (its offset from the end of the old text). */
    private fun setText(e: EditText, new: String) {
        val old = e.text.toString()
        val caret = if (e.hasFocus()) e.selectionEnd else -1
        applying = true
        e.setText(new)
        applying = false
        postedText = new
        if (caret >= 0) e.setSelection((caret + new.length - old.length).coerceIn(0, new.length))
    }

    /** The text last posted to nn-core (or applied from it): an edit that leaves it unchanged is no key. */
    private var postedText = ""
    /** The IME had a composition after the last edit (Chrome's `isComposing` on the next keyDown). */
    private var composing = false

    private fun edited() {
        if (applying) return
        val e = edit ?: return
        val c = spec?.control ?: return
        showSuggestions()
        eventCount++
        val count = eventCount
        val text = e.text.toString()
        val start = e.selectionStart.coerceAtLeast(0)
        val end = e.selectionEnd.coerceAtLeast(0)
        // an IME edit (commit, composition, deleteSurroundingText): keyDown "Unidentified" (keyCode 229) first, as Chrome
        // on Android sends for them (preventDefault cannot stop IME text there either); none after a key event of our own
        // (key), autofill, paste or a datalist pick
        val keyDown = if (text != postedText && !e.replaying && !e.noKey) mapOf("key" to "Unidentified", "keyCode" to 229, "isComposing" to composing) else null
        postedText = text
        e.shiftHeld = false // a typed character takes Gboard's one-shot shift
        composing = android.view.inputmethod.BaseInputConnection.getComposingSpanStart(e.text) >= 0
        val isComposing = composing
        NNCore.post {
            if (keyDown != null) c.document.dispatch("keyDown", c.element, keyDown)
            c.edited(text, start, end, count, isComposing)
        }
    }

    /** A key down in the field (a hardware keyboard, or the IME's key events: Backspace in an empty field, the textarea's
     *  Enter, NNEditText.onCreateInputConnection): keyDown at the element (cancelable), and the key applied after it when
     *  not prevented, as Chrome. Its up goes on to the field. False: no key the page sees here (Enter in a single-line
     *  field keeps the editor action, enter; Tab / Escape went to MainActivity first). */
    internal fun key(ev: KeyEvent): Boolean {
        // Gboard's one-shot shift: its Shift up still carries the shift state (Chrome: keyup Shift with shiftKey), and the
        // Enter after it is Shift+Enter; a key released on a hardware keyboard clears it
        if (ev.keyCode == KeyEvent.KEYCODE_SHIFT_LEFT || ev.keyCode == KeyEvent.KEYCODE_SHIFT_RIGHT) edit?.shiftHeld = ev.action == KeyEvent.ACTION_DOWN || ev.isShiftPressed
        if (ev.action != KeyEvent.ACTION_DOWN) return false
        val sp = spec ?: return false
        val code = ev.keyCode
        val (key, keyCode) = when (code) {
            KeyEvent.KEYCODE_DEL -> "Backspace" to 8
            KeyEvent.KEYCODE_FORWARD_DEL -> "Delete" to 46
            KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> if (sp.kind == NNControl.AREA) "Enter" to 13 else return false
            KeyEvent.KEYCODE_DPAD_LEFT -> "ArrowLeft" to 37
            KeyEvent.KEYCODE_DPAD_UP -> "ArrowUp" to 38
            KeyEvent.KEYCODE_DPAD_RIGHT -> "ArrowRight" to 39
            KeyEvent.KEYCODE_DPAD_DOWN -> "ArrowDown" to 40
            KeyEvent.KEYCODE_SHIFT_LEFT, KeyEvent.KEYCODE_SHIFT_RIGHT -> "Shift" to 16 // Gboard's shift key sends it (Chrome: keyDown)
            KeyEvent.KEYCODE_MOVE_HOME -> "Home" to 36
            KeyEvent.KEYCODE_MOVE_END -> "End" to 35
            else -> {
                val ch = ev.unicodeChar.takeIf { it > 0 && !Character.isISOControl(it) } ?: return false
                String(Character.toChars(ch)) to when (code) {
                    in KeyEvent.KEYCODE_A..KeyEvent.KEYCODE_Z -> 65 + code - KeyEvent.KEYCODE_A
                    in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9 -> 48 + code - KeyEvent.KEYCODE_0
                    else -> 0
                }
            }
        }
        val dom = when { key.length > 1 -> key; keyCode >= 65 -> "Key" + keyCode.toChar(); keyCode >= 48 -> "Digit" + keyCode.toChar(); else -> "" }
        val payload = mapOf("key" to key, "code" to dom, "keyCode" to keyCode, "shiftKey" to ev.isShiftPressed, "ctrlKey" to ev.isCtrlPressed,
            "altKey" to ev.isAltPressed, "metaKey" to ev.isMetaPressed, "repeat" to (ev.repeatCount > 0))
        val c = sp.control
        val e = edit ?: return false
        // a soft-keyboard key (the IME's, pressEnter): the IME's edits after it wait for its keyDown (NNKeyQueue)
        val held = e.keys.hold(KeyEvent(ev), ev.flags and KeyEvent.FLAG_SOFT_KEYBOARD != 0)
        NNCore.post {
            val apply = c.document.dispatch("keyDown", c.element, payload) and NNDocument.PREVENT_DEFAULT == 0
            post { e.keys.decided(held, apply) }
        }
        return true
    }

    internal fun selectionChanged(start: Int, end: Int) {
        if (applying) return
        val c = spec?.control ?: return
        NNCore.post { c.selectionChanged(start, end) }
    }

    private fun focusChanged(focused: Boolean) {
        if (!focused && NNBoxView.movingFocus) return // its view is being re-hosted (NNBoxView.setBoxChildren): not a blur
        val c = spec?.control ?: return
        val f = appliedFocus; val b = appliedBlur
        NNCore.post { c.viewFocusChanged(focused, f, b) }
        if (!focused) hideKeyboard()
        if (focused) showSuggestions() else suggestions?.dismiss()
    }

    // MARK: <datalist>

    private var suggestions: android.widget.PopupWindow? = null
    private var suggestionRow: android.widget.LinearLayout? = null

    /** The strip over the keyboard while a field with a `<datalist>` is focused: the options whose value or label contains
     *  the text (case-insensitive, as Chrome; an option equal to it is left out), each a chip (its label below the value);
     *  none: no strip. A PopupWindow at the window's bottom that the keyboard resizes (it sits on the keyboard). */
    private fun showSuggestions() {
        val e = edit
        val list = spec?.datalist
        if (e == null || list == null || !e.hasFocus() || !isAttachedToWindow) { suggestions?.dismiss(); return }
        val text = e.text.toString()
        val typed = text.lowercase()
        val rows = (0 until list.size / 2).map { list[2 * it] to list[2 * it + 1] }
            .filter { (v, label) -> v != text && (typed.isEmpty() || v.lowercase().contains(typed) || label.lowercase().contains(typed)) }
        if (rows.isEmpty()) { suggestions?.dismiss(); return }
        val d = density
        val row = suggestionRow ?: android.widget.LinearLayout(context).also { it.orientation = android.widget.LinearLayout.HORIZONTAL; suggestionRow = it }
        row.removeAllViews()
        for ((v, label) in rows) {
            val chip = android.widget.TextView(context)
            chip.text = if (label.isEmpty()) v else SpannableString("$v\n$label").apply {
                setSpan(AbsoluteSizeSpan(Math.round(12 * d)), v.length + 1, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
            chip.setTextSize(TypedValue.COMPLEX_UNIT_PX, 14 * d)
            chip.setTextColor(Color.rgb(31, 31, 31))
            chip.gravity = Gravity.CENTER_VERTICAL
            chip.minHeight = Math.round(40 * d)
            chip.setPadding(Math.round(12 * d), Math.round(4 * d), Math.round(12 * d), Math.round(4 * d))
            chip.background = android.graphics.drawable.GradientDrawable().apply {
                cornerRadius = 10 * d; setColor(Color.WHITE); setStroke(Math.round(d), Color.rgb(121, 116, 126))
            }
            chip.contentDescription = if (label.isEmpty()) v else "$v, $label"
            chip.setOnClickListener {
                val field = edit ?: return@setOnClickListener
                field.noKey = true // through the TextWatcher: posted as a user edit (input, change), no keyDown
                field.setText(v)
                field.noKey = false
                field.setSelection(v.length)
            }
            row.addView(chip, android.widget.LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginStart = Math.round(8 * d); topMargin = Math.round(6 * d); bottomMargin = Math.round(6 * d)
            })
        }
        if (suggestions == null) {
            val scroll = android.widget.HorizontalScrollView(context)
            scroll.isHorizontalScrollBarEnabled = false
            scroll.setBackgroundColor(Color.rgb(247, 242, 250))
            scroll.addView(row)
            suggestions = android.widget.PopupWindow(scroll, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, false).also { p ->
                p.inputMethodMode = android.widget.PopupWindow.INPUT_METHOD_NEEDED // laid out over the keyboard
                p.softInputMode = android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
                p.isOutsideTouchable = false
            }
        }
        val p = suggestions!!
        if (!p.isShowing) p.showAtLocation(this, Gravity.BOTTOM or Gravity.START, 0, 0)
    }

    /** `autoFocus` not applied yet (the view was not in a window: at its attach). */
    private var autoFocusPending = false

    private fun autoFocus() {
        val s = spec ?: return
        // (a page out of sight keeps it: a tab's first page made hidden before its visit, NNNavigator.prepareTab, takes the
        // focus and the keyboard when it shows, not over the page shown)
        if (!autoFocusPending || !isAttachedToWindow || !isShown) return
        autoFocusPending = false
        if (!s.autoFocus || s.control.didAutoFocus) return
        focusField(s)
        if (edit?.hasFocus() != true) return
        s.control.didAutoFocus = true
        // at launch the window takes focus after this, and its `stateHidden` (the manifest: no keyboard for a field
        // focused without autoFocus) hides a keyboard shown before: shown again once the window has the focus
        if (s.showsKeyboard && !hasWindowFocus()) {
            val tree = viewTreeObserver
            tree.addOnWindowFocusChangeListener(object : android.view.ViewTreeObserver.OnWindowFocusChangeListener {
                override fun onWindowFocusChanged(hasFocus: Boolean) {
                    if (!hasFocus) return
                    if (tree.isAlive) tree.removeOnWindowFocusChangeListener(this)
                    if (edit?.hasFocus() == true) refocus()
                }
            })
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        relayoutOnAttach() // (NNBoxView.kt)
        if (autoFocusPending) post { autoFocus() }
    }

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        if (isVisible && autoFocusPending) post { autoFocus() } // (its page shown: autoFocus)
    }

    private fun focusField(s: NNControlSpec) {
        val e = edit ?: return
        if (!e.hasFocus()) e.requestFocus()
        if (s.showsKeyboard) {
            val imm = context.getSystemService(InputMethodManager::class.java)
            e.post {
                if (!e.hasFocus()) return@post
                dev.nextnative.app.NNDevHooks.keyboardTrace?.invoke("ime requested", -1)
                imm?.showSoftInput(e, InputMethodManager.SHOW_IMPLICIT)
            }
        }
    }

    /** After its view was moved to another parent (a z-index on :focus re-hosts it, NNStacking: saas-starter's `relative
     *  focus:z-10` fields), which took the focus away: the field focused again, its keyboard shown again. */
    internal fun refocus() {
        val e = edit ?: return
        e.requestFocus()
        if (spec?.showsKeyboard == true) {
            val imm = context.getSystemService(InputMethodManager::class.java)
            e.post { imm?.showSoftInput(e, InputMethodManager.SHOW_IMPLICIT) }
        }
    }

    private fun blurField() {
        val e = edit ?: return
        if (!e.hasFocus()) return
        hideKeyboard()
        e.clearFocus()
    }

    private fun hideKeyboard() {
        val e = edit ?: return
        context.getSystemService(InputMethodManager::class.java)?.hideSoftInputFromWindow(e.windowToken, 0)
    }

    /** Enter in a single-line field: keyDown (cancelable), then the next field or implicit submission (nn-core). */
    private fun enter(c: NNControl) {
        val el = c.element
        val document = c.document
        val event = document.dispatch("keyDown", el, mapOf("key" to "Enter"))
        if (event and NNDocument.PREVENT_DEFAULT != 0) return
        NNForms.enter(el, document, handled = event and NNDocument.HANDLED != 0)
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        suggestions?.dismiss() // the page went (a navigation): no strip left over the next one
    }

    // MARK: select

    private fun showPicker(s: NNControlSpec) {
        if (s.kind == NNControl.COLOR) return dev.nextnative.forms.NNColorPicker.show(s)
        if (s.kind == NNControl.DATE) return dev.nextnative.forms.NNPickers.showDate(s)
        if (s.kind == NNControl.FILE) return dev.nextnative.forms.NNPickers.showFiles(s)
        val options = s.options ?: return
        val activity = NNNavigator.activity ?: return
        val enabled = s.optionsEnabled
        val c = s.control
        val checked = s.checkedOptions
        if (checked != null) { // <select multiple>: checkboxes, each tap applied at once (input, change); OK closes it
            val now = checked.copyOf() // the dialog's own state (its rows are checked from it)
            val dialog = AlertDialog.Builder(activity)
                .setMultiChoiceItems(options, now) { d, which, on ->
                    if (enabled != null && !enabled.getOrElse(which) { true }) { // a disabled option does not toggle
                        now[which] = !on
                        (d as AlertDialog).listView.setItemChecked(which, !on)
                    } else NNCore.post { c.toggled(which) }
                }
                .setPositiveButton(android.R.string.ok, null)
                .create()
            if (enabled != null && !enabled.all { it }) { // disabled options greyed, as Chrome's
                val grey = { lv: android.widget.AbsListView -> for (i in 0 until lv.childCount) lv.getChildAt(i).alpha = if (enabled.getOrElse(lv.firstVisiblePosition + i) { true }) 1f else 0.38f }
                dialog.setOnShowListener { val lv = dialog.listView; lv.post { grey(lv) }
                    lv.setOnScrollListener(object : android.widget.AbsListView.OnScrollListener {
                        override fun onScrollStateChanged(v: android.widget.AbsListView, state: Int) {}
                        override fun onScroll(v: android.widget.AbsListView, first: Int, count: Int, total: Int) = grey(v)
                    }) }
            }
            showPickerDialog(dialog)
            return
        }
        if (s.platformLook) return showDropdown(s, options)
        val builder = AlertDialog.Builder(activity)
        val choose = android.content.DialogInterface.OnClickListener { d, which ->
            if (enabled == null || enabled.getOrElse(which) { true }) {
                NNCore.post { c.chose(which) }
                d.dismiss()
            }
        }
        val hasDisabled = enabled != null && !enabled.all { it }
        if (hasDisabled) {
            val adapter = choiceAdapter(builder.context, android.R.layout.select_dialog_singlechoice, options, enabled)
            builder.setSingleChoiceItems(adapter, s.selected, choose)
        } else builder.setSingleChoiceItems(options, s.selected, choose)
        val dialog = builder.create()
        if (hasDisabled) describeChoices(dialog.listView)
        showPickerDialog(dialog)
    }

    // MARK: `--native-look: platform` (style/NNNativeLook)

    /** The framework widget a switch checkbox or a range shows (it takes no touch: the control's own handling decides). */
    private var platform: android.view.View? = null
    private var dropdown: java.lang.ref.WeakReference<android.widget.ListPopupWindow>? = null

    private fun applyPlatform(s: NNControlSpec) {
        val want = if (!s.platformLook) 0 else when (s.kind) { NNControl.CHECK -> 1; NNControl.RANGE -> 2; else -> 0 }
        val has = when (platform) { is android.widget.Switch -> 1; is android.widget.SeekBar -> 2; else -> 0 }
        if (want != has) {
            platform?.let { removeView(it) }
            platform = when (want) {
                1 -> object : android.widget.Switch(context) { override fun dispatchTouchEvent(e: android.view.MotionEvent?) = false }
                2 -> object : android.widget.SeekBar(context) { override fun dispatchTouchEvent(e: android.view.MotionEvent?) = false }.apply { max = 1000 }
                else -> null
            }?.also { v ->
                v.isClickable = false
                v.isFocusable = false
                v.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS // the control is the node
                addView(v)
                if (width > 0) layoutPlatform(v, width, height)
            }
        }
        val v = platform ?: return
        v.isEnabled = s.enabled
        // `accent-color`; else the theme's (a null tint list would drop it)
        val tint = if (s.accentColor != 0) android.content.res.ColorStateList.valueOf(s.accentColor) else null
        when (v) {
            is android.widget.Switch -> if (v.isChecked != s.checked) {
                v.isChecked = s.checked
                if (!v.isAttachedToWindow || v.width == 0) v.jumpDrawablesToCurrentState()
            }
            is android.widget.SeekBar -> {
                if (dragFraction < 0) v.progress = Math.round(s.fraction * 1000)
                if (tint != null) { v.progressTintList = tint; v.thumbTintList = tint }
            }
        }
    }

    private fun layoutPlatform(v: android.view.View, w: Int, h: Int) {
        if (v is android.widget.Switch) { // its own size, centred
            v.measure(0, 0)
            val sw = v.measuredWidth
            val sh = v.measuredHeight
            v.layout((w - sw) / 2, (h - sh) / 2, (w - sw) / 2 + sw, (h - sh) / 2 + sh)
        } else {
            v.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
            v.layout(0, 0, w, h)
        }
    }

    /** ListView reports unknown dimensions when some rows are disabled (they could be separators).
     *  Every row here is an option, including disabled ones. Keep ListView's own row indices and actions. */
    internal fun describeChoices(list: ListView) {
        list.accessibilityDelegate = object : View.AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                val count = list.count
                @Suppress("DEPRECATION")
                info.collectionInfo = if (android.os.Build.VERSION.SDK_INT >= 35) CollectionInfo.Builder()
                    .setRowCount(count).setColumnCount(1).setItemCount(count)
                    .setImportantForAccessibilityItemCount(count).setSelectionMode(CollectionInfo.SELECTION_MODE_SINGLE).build()
                else CollectionInfo.obtain(count, 1, false, CollectionInfo.SELECTION_MODE_SINGLE)
            }
        }
    }

    /** Reject disabled options in the adapter itself, so TalkBack and keyboard selection
     *  see the same restriction as the click handler. Reset recycled rows both ways. */
    internal fun choiceAdapter(context: Context, layout: Int, options: Array<String>, enabled: BooleanArray?): android.widget.ListAdapter =
        object : android.widget.ArrayAdapter<String>(context, layout, options) {
            override fun isEnabled(position: Int) = enabled?.getOrElse(position) { true } ?: true
            override fun areAllItemsEnabled() = enabled?.all { it } ?: true
            override fun getView(position: Int, convertView: android.view.View?, parent: ViewGroup): android.view.View =
                super.getView(position, convertView, parent).also {
                    it.isEnabled = isEnabled(position)
                }
        }

    /** A single `<select>`'s list as a dropdown under the field (a Spinner's), the chosen option checked. */
    private fun showDropdown(s: NNControlSpec, options: Array<String>) {
        val c = s.control
        val enabled = s.optionsEnabled
        dropdown?.get()?.dismiss()
        val adapter = choiceAdapter(context, android.R.layout.simple_list_item_single_choice, options, enabled)
        val list = android.widget.ListPopupWindow(context)
        list.anchorView = this
        list.setAdapter(adapter)
        list.isModal = true
        list.setContentWidth(maxOf(width, measureContentWidth(adapter)))
        list.setOnItemClickListener { _, _, which, _ ->
            NNCore.post { c.chose(which) }
            list.dismiss()
        }
        list.show()
        list.listView?.let { lv ->
            lv.choiceMode = ListView.CHOICE_MODE_SINGLE
            if (!adapter.areAllItemsEnabled()) describeChoices(lv)
            if (s.selected >= 0) { lv.setItemChecked(s.selected, true); lv.setSelection(s.selected) }
        }
        dropdown = java.lang.ref.WeakReference(list)
    }

    private fun measureContentWidth(adapter: android.widget.ListAdapter): Int {
        var w = 0
        val unspecified = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
        val parent = android.widget.FrameLayout(context)
        for (i in 0 until minOf(adapter.count, 50)) {
            val v = adapter.getView(i, null, parent)
            v.measure(unspecified, unspecified)
            w = maxOf(w, v.measuredWidth)
        }
        return w
    }

    // MARK: layout and drawing

    /** Fills the box (main; called with the box's frame). */
    fun layoutTo(w: Int, h: Int) {
        measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
        layout(0, 0, w, h)
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val w = MeasureSpec.getSize(widthMeasureSpec)
        val h = MeasureSpec.getSize(heightMeasureSpec)
        edit?.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h + lineOverflow(h), MeasureSpec.EXACTLY))
        setMeasuredDimension(w, h)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        platform?.let { layoutPlatform(it, r - l, b - t) }
        val e = edit ?: return
        val h = b - t
        val over = lineOverflow(h)
        e.layout(0, -over / 2, r - l, h + over - over / 2)
        e.clipBounds = if (over > 0) android.graphics.Rect(0, over / 2, r - l, over / 2 + h) else null
    }

    /** A single-line field shorter than its text's line (`h-[22px]` with 24 px text): Blink centres the line on the box
     *  and clips it there (the descenders cut), where TextView top-aligns a taller line and scrolls the caret's line into
     *  view (the cap tops cut): the EditText is that much taller, centred on the box and clipped to it. Its px. */
    private fun lineOverflow(h: Int): Int {
        val e = edit ?: return 0
        if (spec?.kind != NNControl.TEXT) return 0
        val line = e.paint.fontMetricsInt.let { it.descent - it.ascent }
        return maxOf(0, line - (h - e.paddingTop - e.paddingBottom))
    }

    private var relayoutPosted = false

    /** The EditText's own size never changes with its text (the box is laid out by nn-core): a request only re-runs its
     *  layout at the same size. */
    @SuppressLint("MissingSuperCall")
    override fun requestLayout() {
        if (relayoutPosted || width == 0) return
        relayoutPosted = true
        post {
            relayoutPosted = false
            if (width > 0) {
                if (layoutNow()) forceLayout() // (same size: else measure / layout skip the EditText)
                layoutTo(width, height)
            }
        }
    }

    /** An edit asked for the EditText's layout, and TextView holds the caret's scroll until it runs (bringPointIntoView
     *  defers while a layout is pending): run it now, unless nn-core is about to give the box its new height (a
     *  `field-sizing: content` textarea below its max-height: there it would scroll a line up first, iOS's
     *  NNTextControl the same). Without it a textarea at its max-height (or of a fixed height) never brought the
     *  caret's line into view. */
    private fun layoutNow(): Boolean {
        val e = edit ?: return false
        if (!e.isLayoutRequested) return false
        val limit = spec?.growLimit ?: -1f
        if (limit < 0f) return true
        val l = e.layout ?: return true
        val line = spec?.lineHeight ?: 0f
        return (if (line > 0f) l.lineCount * line else l.height.toFloat()) > limit + 0.5f
    }

    override fun onDraw(canvas: Canvas) {
        val s = spec ?: return
        when (s.kind) {
            NNControl.CHECK, NNControl.RADIO -> if (platform == null) drawCheck(canvas, s)
            NNControl.BUTTON -> drawLabel(canvas, s, s.value, center = true)
            NNControl.SELECT -> {
                drawLabel(canvas, s, s.value, center = false, reserve = if (s.appearanceNone) 0f else s.textSize)
                if (!s.appearanceNone) drawChevron(canvas, s) // `appearance: none`: the CSS draws its own
            }
            NNControl.PROGRESS, NNControl.METER -> drawMeter(canvas, s)
            NNControl.RANGE -> if (platform == null) drawRange(canvas, s)
            NNControl.DATE -> drawDate(canvas, s)
            NNControl.FILE -> drawFile(canvas, s)
            NNControl.COLOR -> drawColor(canvas, s)
        }
    }

    /** Chrome for Android's color swatch: the value's color in the content box less the
     *  `::-webkit-color-swatch-wrapper`'s padding, with the `::-webkit-color-swatch` part's border and radius (the UA's
     *  1 px #777, ua.ts). The box itself (Chrome's themed button: #efefef, 1 px #767676, 2 px corners) is the CSS box's. */
    private fun drawColor(canvas: Canvas, s: NNControlSpec) {
        val c = contentRect(s)
        val w = s.swatch ?: return
        val r = RectF(c.left + w[0] * density, c.top + w[1] * density, c.right - w[2] * density, c.bottom - w[3] * density)
        if (r.width() <= 0f || r.height() <= 0f) return
        drawPart(canvas, r, s.thumb, colorOf(s.value))
    }

    // MARK: date and file inputs (as Chrome draws them; ios/Runtime/Forms/NNDateControl.swift, NNFileControl.swift)

    /** The fields' text (the value or the placeholder), then the calendar or clock at the end of the content box. */
    private fun drawDate(canvas: Canvas, s: NNControlSpec) {
        canvas.save()
        canvas.translate(density, 0f) // the fields' 1 px padding
        drawLabel(canvas, s, s.value, center = false, reserve = s.indicator + density)
        canvas.restore()
        if (s.indicator <= 0f || s.indicatorAlpha <= 0f) return // `::-webkit-calendar-picker-indicator` hidden
        val c = contentRect(s)
        val side = s.indicator
        val box = RectF(c.right - side, c.centerY() - side / 2, c.right, c.centerY() + side / 2)
        val inset = side * (if (s.dateType == "time") 0.2f else 0.15f)
        box.inset(inset, inset)
        paint.reset()
        paint.isAntiAlias = true
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = maxOf(1f, s.textSize / 12)
        paint.color = if (s.textColor != 0) s.textColor else Color.BLACK
        paint.alpha = Math.round(Color.alpha(paint.color) * s.indicatorAlpha.coerceIn(0f, 1f))
        if (s.dateType == "time") { // a clock: the dial and hands at ten past
            canvas.drawCircle(box.centerX(), box.centerY(), box.width() / 2, paint)
            canvas.drawLine(box.centerX(), box.centerY(), box.centerX(), box.top + box.height() * 0.22f, paint)
            canvas.drawLine(box.centerX(), box.centerY(), box.centerX() + box.width() * 0.25f, box.centerY() + box.height() * 0.12f, paint)
        } else { // a calendar: the page with its header bar and two rings
            rect.set(box.left, box.top + box.height() * 0.12f, box.right, box.bottom)
            canvas.drawRoundRect(rect, box.width() * 0.12f, box.width() * 0.12f, paint)
            paint.style = Paint.Style.FILL
            canvas.drawRect(rect.left, rect.top, rect.right, rect.top + box.height() * 0.22f, paint)
            paint.style = Paint.Style.STROKE
            canvas.drawLine(box.left + box.width() * 0.28f, box.top, box.left + box.width() * 0.28f, box.top + box.height() * 0.2f, paint)
            canvas.drawLine(box.right - box.width() * 0.28f, box.top, box.right - box.width() * 0.28f, box.top + box.height() * 0.2f, paint)
        }
    }

    /** The "Choose file" button (its part style), then the label after it, clipped to the content box. */
    private fun drawFile(canvas: Canvas, s: NNControlSpec) {
        val b = s.fileButton ?: return
        val c = contentRect(s)
        val h = if (b.height < 0) c.height() * -b.height / 100 else b.height * density
        val box = RectF(c.left + b.marginLeft * density, c.centerY() - h / 2, c.left + (b.marginLeft + b.width) * density, c.centerY() + h / 2)
        drawPart(canvas, box, b.part, 0)
        val p = textPaint(s)
        p.typeface = b.typeface
        p.textSize = b.textSize
        if (b.textColor != 0) p.color = b.textColor
        val inner = RectF(box.left + b.insets[0] * density, box.top + b.insets[1] * density, box.right - b.insets[2] * density, box.bottom - b.insets[3] * density)
        val fm = p.fontMetrics
        canvas.drawText(b.title, inner.centerX() - p.measureText(b.title) / 2, inner.centerY() - (fm.ascent + fm.descent) / 2, p)
        val start = box.right + b.marginRight * density
        val lp = textPaint(s)
        val lm = lp.fontMetrics
        canvas.save()
        canvas.clipRect(start, 0f, c.right, height.toFloat())
        canvas.drawText(s.value, start, c.centerY() - (lm.ascent + lm.descent) / 2, lp)
        canvas.restore()
    }

    // MARK: drawn controls (progress, meter, range)

    private val content = RectF()

    private fun contentRect(s: NNControlSpec): RectF {
        content.set(s.insets[0].toFloat(), s.insets[1].toFloat(), (width - s.insets[2]).toFloat(), (height - s.insets[3]).toFloat())
        return content
    }

    private fun accent(s: NNControlSpec): Int = if (s.accentColor != 0) s.accentColor else CHROME_BLUE

    /** The dark #3b3b3b track: an accent of too little contrast (< 3) with Chrome's #efefef track. */
    private fun darkTrack(s: NNControlSpec): Boolean = s.accentColor != 0 && contrast(s.accentColor, 0xFFEFEFEF.toInt()) < 3

    /** Chrome's native bar: a pill `track` with `fraction` filled from its start in `fill`. */
    private fun drawNativeBar(canvas: Canvas, s: NNControlSpec, track: RectF, fraction: Float, fill: Int, disabled: Boolean = false, solidBorder: Int = 0) {
        val dark = darkTrack(s)
        val r = track.height() / 2
        paint.reset(); paint.isAntiAlias = true; paint.style = Paint.Style.FILL
        path.reset(); path.addRoundRect(track, r, r, Path.Direction.CW)
        canvas.save()
        canvas.clipPath(path)
        paint.color = if (dark) 0xFF3B3B3B.toInt() else if (disabled) 0xFFFAFAFA.toInt() else 0xFFEFEFEF.toInt()
        canvas.drawRect(track, paint)
        paint.color = fill
        canvas.drawRect(track.left, track.top, track.left + track.width() * fraction.coerceIn(0f, 1f), track.bottom, paint)
        canvas.restore()
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = density
        paint.color = if (solidBorder != 0) solidBorder else if (dark) 0xFF858585.toInt() else if (disabled) 0xFFD2D2D2.toInt() else 0x80767676.toInt()
        rect.set(track); rect.inset(density / 2, density / 2)
        canvas.drawRoundRect(rect, r - density / 2, r - density / 2, paint)
    }

    /** A part drawn from its style: background, radius, border (CSS px). */
    private fun drawPart(canvas: Canvas, r: RectF, p: dev.nextnative.forms.NNControlPart?, fallback: Int) {
        val bg = p?.background?.takeIf { it != 0 } ?: fallback
        // px or a percentage of the part's width (x) and height (y); radii that overlap scale down together (Backgrounds 3 §5.5)
        var rx = p?.radius?.let { if (it < 0) -it / 100 * r.width() else it * density } ?: 0f
        var ry = p?.radiusY?.let { if (it < 0) -it / 100 * r.height() else it * density } ?: 0f
        if (rx <= 0f || ry <= 0f) { rx = 0f; ry = 0f }
        val f = minOf(1f, if (rx > 0) r.width() / (2 * rx) else 1f, if (ry > 0) r.height() / (2 * ry) else 1f)
        rx *= f; ry *= f
        paint.reset(); paint.isAntiAlias = true
        if (bg != 0) { paint.style = Paint.Style.FILL; paint.color = bg; canvas.drawRoundRect(r, rx, ry, paint) }
        if (p != null && p.borderWidth > 0 && p.borderColor != 0) {
            val w = p.borderWidth * density
            paint.style = Paint.Style.STROKE; paint.strokeWidth = w; paint.color = p.borderColor
            rect.set(r); rect.inset(w / 2, w / 2)
            canvas.drawRoundRect(rect, maxOf(0f, rx - w / 2), maxOf(0f, ry - w / 2), paint)
        }
    }

    private fun drawMeter(canvas: Canvas, s: NNControlSpec) {
        val c = contentRect(s)
        if (c.width() <= 0 || c.height() <= 0) return
        val meter = s.kind == NNControl.METER
        if (s.styled) return drawMeterFallback(canvas, s, c, meter)
        val h = minOf(8 * density, c.height())
        val track = RectF(c.left, c.centerY() - h / 2, c.right, c.centerY() + h / 2)
        when {
            meter -> drawNativeBar(canvas, s, track, s.fraction, METER_COLORS[s.region], solidBorder = 0xFFCBCBCB.toInt())
            s.indeterminate -> {
                drawNativeBar(canvas, s, track, 0f, accent(s))
                val phase = (android.os.SystemClock.uptimeMillis() % 2000) / 2000f // a 2 s sweep
                val chunk = track.width() * 0.2f
                path.reset(); path.addRoundRect(track, track.height() / 2, track.height() / 2, Path.Direction.CW)
                canvas.save(); canvas.clipPath(path)
                paint.reset(); paint.color = accent(s)
                val x = track.left - chunk + (track.width() + chunk) * phase
                canvas.drawRect(x, track.top, x + chunk, track.bottom, paint)
                canvas.restore()
                if (android.animation.ValueAnimator.areAnimatorsEnabled()) postInvalidateOnAnimation()
            }
            else -> drawNativeBar(canvas, s, track, s.fraction, accent(s))
        }
    }

    /** The fallback: the bar fills the box (a meter's is half its height, centred), the parts' styles over Chrome's. */
    private fun drawMeterFallback(canvas: Canvas, s: NNControlSpec, c: RectF, meter: Boolean) {
        val bar = if (meter) RectF(c.left, c.centerY() - c.height() / 4, c.right, c.centerY() + c.height() / 4) else RectF(c)
        fun gradient(r: RectF, hex: IntArray) {
            if (r.width() <= 0) return
            paint.reset()
            paint.shader = android.graphics.LinearGradient(0f, r.top, 0f, r.bottom, hex.map { it or 0xFF000000.toInt() }.toIntArray(),
                floatArrayOf(0f, 0.2f, 0.45f, 0.55f, 1f), android.graphics.Shader.TileMode.CLAMP)
            canvas.drawRect(r, paint)
            paint.shader = null
        }
        val value = RectF(bar.left, bar.top, bar.left + bar.width() * s.fraction, bar.bottom)
        if (meter && (s.track?.background ?: 0) == 0) gradient(bar, METER_GRADIENTS[3]) else drawPart(canvas, bar, s.track, Color.GRAY)
        if (s.indeterminate) return
        if (meter && (s.thumb?.background ?: 0) == 0) gradient(value, METER_GRADIENTS[s.region]) else drawPart(canvas, value, s.thumb, 0xFF008000.toInt())
    }

    /** The thumb's size in px: Chrome's 16 px circle, or the `::-webkit-slider-thumb` box once its appearance is none. */
    private fun thumbSize(s: NNControlSpec): Pair<Float, Float> {
        val t = s.thumb
        return if (thumbStyled(s)) maxOf(0f, t?.width ?: 0f) * density to maxOf(0f, t?.height ?: 0f) * density else 16 * density to 16 * density
    }

    private fun thumbStyled(s: NNControlSpec) = s.thumb?.appearanceNone ?: s.appearanceNone

    /** While a finger moves the thumb: its fraction (nn-core's value arrives a moment later). */
    private var dragFraction = -1f

    private fun drawRange(canvas: Canvas, s: NNControlSpec) {
        val c = contentRect(s)
        if (c.width() <= 0) return
        val (tw, th) = thumbSize(s)
        val fraction = if (dragFraction >= 0) dragFraction else s.fraction
        val cx = c.left + tw / 2 + (c.width() - tw) * fraction
        val disabled = !s.enabled
        if (s.appearanceNone) {
            s.track?.let { t -> // the runnable track: its own height (else the box's), centred
                val h = if (t.height >= 0) t.height * density else c.height()
                drawPart(canvas, RectF(c.left, c.centerY() - h / 2, c.right, c.centerY() + h / 2), t, 0)
            }
        } else {
            val track = RectF(c.left, c.centerY() - 4 * density, c.right, c.centerY() + 4 * density)
            drawNativeBar(canvas, s, track, (cx - c.left) / c.width(), if (disabled) 0xFFCBCBCB.toInt() else accent(s), disabled)
        }
        val box = RectF(cx - tw / 2, c.centerY() - th / 2, cx + tw / 2, c.centerY() + th / 2)
        if (thumbStyled(s)) drawPart(canvas, box, s.thumb, 0)
        else { paint.reset(); paint.isAntiAlias = true; paint.color = if (disabled) 0xFFCBCBCB.toInt() else accent(s); canvas.drawOval(box, paint) }
    }

    private var downX = 0f
    private var downY = 0f
    private var sliding = false

    /** The value's fraction of the thumb's travel at `x` (px in this view). */
    private fun fractionAt(s: NNControlSpec, x: Float): Float {
        (platform as? android.widget.SeekBar)?.let { b -> // the SeekBar's thumb travel (AbsSeekBar.setThumbPos)
            val tw = b.thumb?.intrinsicWidth ?: 0
            val start = b.paddingLeft - b.thumbOffset + tw / 2f
            return ((x - start) / maxOf(1, b.width - b.paddingLeft - b.paddingRight - tw + 2 * b.thumbOffset)).coerceIn(0f, 1f)
        }
        val c = contentRect(s)
        val tw = thumbSize(s).first
        return ((x - c.left - tw / 2) / maxOf(1f, c.width() - tw)).coerceIn(0f, 1f)
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(ev: android.view.MotionEvent): Boolean {
        val s = spec ?: return super.onTouchEvent(ev)
        if (s.kind != NNControl.RANGE || !s.enabled) return super.onTouchEvent(ev)
        val c = s.control
        when (ev.actionMasked) {
            android.view.MotionEvent.ACTION_DOWN -> { downX = ev.x; downY = ev.y; sliding = false }
            android.view.MotionEvent.ACTION_MOVE -> {
                val slop = android.view.ViewConfiguration.get(context).scaledTouchSlop
                if (!sliding && Math.abs(ev.x - downX) > slop && Math.abs(ev.x - downX) >= Math.abs(ev.y - downY)) {
                    sliding = true
                    parent?.requestDisallowInterceptTouchEvent(true) // a horizontal drag moves the thumb, not the page
                }
                if (!sliding && Math.abs(ev.y - downY) > slop) return false // a vertical drag scrolls the page
                if (sliding) {
                    val f = fractionAt(s, ev.x)
                    dragFraction = f
                    (platform as? android.widget.SeekBar)?.progress = Math.round(f * 1000)
                    invalidate()
                    NNCore.post { c.slid(f, end = false) }
                }
            }
            android.view.MotionEvent.ACTION_UP -> {
                val f = fractionAt(s, ev.x)
                dragFraction = -1f
                sliding = false
                NNCore.post { c.slid(f, end = true) } // a tap sets the value at the finger too, as in Chrome
            }
            android.view.MotionEvent.ACTION_CANCEL -> {
                if (sliding) { val f = dragFraction; NNCore.post { c.slid(f, end = true) } }
                dragFraction = -1f
                sliding = false
                invalidate()
            }
        }
        return true
    }

    private fun textPaint(s: NNControlSpec): Paint {
        paint.reset()
        paint.isAntiAlias = true
        paint.typeface = s.typeface
        paint.textSize = s.textSize
        paint.letterSpacing = s.letterSpacing
        paint.color = if (s.textColor != 0) s.textColor else Color.BLACK
        return paint
    }

    private fun drawLabel(canvas: Canvas, s: NNControlSpec, text: String, center: Boolean, reserve: Float = 0f) {
        val p = textPaint(s)
        val l = s.insets[0].toFloat()
        val r = width - s.insets[2] - reserve
        val fm = p.fontMetrics
        val cy = (s.insets[1] + height - s.insets[3]) / 2f
        val baseline = cy - (fm.ascent + fm.descent) / 2
        val w = p.measureText(text)
        val x = if (center) l + ((r - l) - w) / 2 else l
        canvas.save()
        canvas.clipRect(l, 0f, r, height.toFloat())
        canvas.drawText(text, x, baseline, p)
        canvas.restore()
    }

    private fun drawChevron(canvas: Canvas, s: NNControlSpec) {
        val size = s.textSize * 0.5f
        val cx = width - s.insets[2] - size * 0.75f
        val cy = (s.insets[1] + height - s.insets[3]) / 2f
        paint.reset()
        paint.isAntiAlias = true
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 1.5f * density
        paint.strokeCap = Paint.Cap.ROUND
        paint.strokeJoin = Paint.Join.ROUND
        paint.color = ((if (s.textColor != 0) s.textColor else Color.BLACK) and 0x00FFFFFF) or 0x99000000.toInt()
        path.reset()
        path.moveTo(cx - size / 2, cy - size * 0.15f)
        path.lineTo(cx, cy + size * 0.3f)
        path.lineTo(cx + size / 2, cy - size * 0.15f)
        canvas.drawPath(path, paint)
    }

    private fun drawCheck(canvas: Canvas, s: NNControlSpec) {
        if (s.appearanceNone) return
        val side = minOf(width, height).toFloat()
        if (side <= 0) return
        val dark = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES
        val accent = if (s.accentColor != 0) s.accentColor else if (dark) 0xFF99C8FF.toInt() else 0xFF0075FF.toInt()
        val inset = density / 2
        rect.set((width - side) / 2 + inset, (height - side) / 2 + inset, (width + side) / 2 - inset, (height + side) / 2 - inset)
        paint.reset()
        paint.isAntiAlias = true
        val radio = s.kind == NNControl.RADIO
        if (s.checked) {
            paint.style = Paint.Style.FILL
            paint.color = accent
            if (radio) canvas.drawOval(rect, paint) else canvas.drawRoundRect(rect, side * 0.2f, side * 0.2f, paint)
            if (radio) {
                paint.color = if (dark) Color.BLACK else Color.WHITE
                val r = side * 0.2f
                canvas.drawCircle(rect.centerX(), rect.centerY(), r, paint)
            } else {
                paint.style = Paint.Style.STROKE
                paint.color = if (dark) Color.BLACK else Color.WHITE
                paint.strokeWidth = maxOf(1.5f * density, side * 0.13f)
                paint.strokeCap = Paint.Cap.ROUND
                paint.strokeJoin = Paint.Join.ROUND
                path.reset()
                path.moveTo(rect.left + side * 0.24f, rect.top + side * 0.52f)
                path.lineTo(rect.left + side * 0.42f, rect.top + side * 0.70f)
                path.lineTo(rect.left + side * 0.76f, rect.top + side * 0.32f)
                canvas.drawPath(path, paint)
            }
        } else {
            paint.style = Paint.Style.FILL
            paint.color = if (dark) 0xFF3B3B3B.toInt() else Color.WHITE
            if (radio) canvas.drawOval(rect, paint) else canvas.drawRoundRect(rect, side * 0.2f, side * 0.2f, paint)
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = density
            paint.color = if (dark) 0xFF858585.toInt() else 0xFF767676.toInt()
            if (radio) canvas.drawOval(rect, paint) else canvas.drawRoundRect(rect, side * 0.2f, side * 0.2f, paint)
        }
    }
}

/** The placeholder as the hint, with the `::placeholder` style's face and size where they differ from the field's text
 *  (iOS: NNTextControl.updatePlaceholder's attributed placeholder). */
private fun hintText(s: NNControlSpec): CharSequence? {
    val p = s.placeholder ?: return null
    val face = s.placeholderTypeface?.takeIf { it != s.typeface }
    val size = s.placeholderTextSize.takeIf { it > 0f && it != s.textSize }
    if (face == null && size == null) return p
    return SpannableString(p).apply {
        if (face != null) setSpan(TypefaceSpan(face), 0, p.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        if (size != null) setSpan(AbsoluteSizeSpan(Math.round(size)), 0, p.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
}

/** An EditText that reports selection changes and can be read-only (selectable, not editable). Its keys reach the page
 *  first (NNControlView.key): a key down goes to the field after the page's keyDown did not prevent it (`replay`). */
@SuppressLint("ViewConstructor")
class NNEditText(context: Context, private val owner: NNControlView) : EditText(context) {
    private var editable: KeyListener? = null
    /** A key event of ours going to the field now (its keyDown was not prevented): its edit sends no keyDown again. */
    internal var replaying = false
    /** Gboard's shift is on (its Shift key events; the next edit or Enter ends it): the Enter it commits as "\n" is
     *  Shift+Enter, as in Chrome. */
    internal var shiftHeld = false
    /** The current edit is no key (autofill, paste, a datalist pick): no "Unidentified" keyDown, as in Chrome. */
    internal var noKey = false

    override fun dispatchKeyEvent(event: KeyEvent): Boolean = if (!replaying && owner.key(event)) true else super.dispatchKeyEvent(event)

    override fun onAttachedToWindow() { super.onAttachedToWindow(); relayoutOnAttach() } // (NNBoxView.kt)

    fun replay(event: KeyEvent) { replaying = true; try { dispatchKeyEvent(event) } finally { replaying = false } }
    /** Keys out on nn-core and the IME edits behind them, in order (Chrome's one input queue; the IME's edits apply at
     *  once otherwise and would pass a key pressed while JS is busy). */
    internal val keys = dev.nextnative.forms.NNKeyQueue<KeyEvent> { replay(it) }

    /** An Enter key press (down, up) as the IME sends keys (with Shift while its shift key is down). */
    fun pressEnter() {
        val t = android.os.SystemClock.uptimeMillis()
        val meta = if (shiftHeld) KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON else 0
        shiftHeld = false
        for (a in intArrayOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) dispatchKeyEvent(KeyEvent(t, t, a, KeyEvent.KEYCODE_ENTER, 0, meta,
            android.view.KeyCharacterMap.VIRTUAL_KEYBOARD, 0, KeyEvent.FLAG_SOFT_KEYBOARD or KeyEvent.FLAG_KEEP_TOUCH_MODE))
    }

    override fun autofill(value: android.view.autofill.AutofillValue?) { noKey = true; try { super.autofill(value) } finally { noKey = false } }
    override fun onTextContextMenuItem(id: Int): Boolean { noKey = true; try { return super.onTextContextMenuItem(id) } finally { noKey = false } }

    /** The IME's Enter in a textarea commits "\n" (Gboard): an Enter key press instead, as Chrome's ImeAdapter turns it
     *  into one (keyDown "Enter", cancelable: "Enter sends" chat composers). */
    override fun onCreateInputConnection(info: EditorInfo): android.view.inputmethod.InputConnection? {
        val ic = super.onCreateInputConnection(info) ?: return null
        return object : android.view.inputmethod.InputConnectionWrapper(ic, true) {
            override fun commitText(text: CharSequence?, pos: Int): Boolean {
                if (text == null || text.length != 1 || text[0] != '\n' || inputType and EditorInfo.TYPE_TEXT_FLAG_MULTI_LINE == 0) return keys.edit(true) { super.commitText(text, pos) }
                keys.edit(true) { super.finishComposingText() }
                pressEnter() // its keyDown takes its place in `keys` now (applied when the page lets it)
                return true
            }
            // the IME's other edits wait behind keys out on nn-core too (NNKeyQueue), in arrival order
            override fun setComposingText(text: CharSequence?, pos: Int) = keys.edit(true) { super.setComposingText(text, pos) }
            override fun setComposingRegion(start: Int, end: Int) = keys.edit(true) { super.setComposingRegion(start, end) }
            override fun finishComposingText() = keys.edit(true) { super.finishComposingText() }
            override fun deleteSurroundingText(before: Int, after: Int) = keys.edit(true) { super.deleteSurroundingText(before, after) }
            override fun deleteSurroundingTextInCodePoints(before: Int, after: Int) = keys.edit(true) { super.deleteSurroundingTextInCodePoints(before, after) }
            override fun setSelection(start: Int, end: Int) = keys.edit(true) { super.setSelection(start, end) }
            override fun commitCompletion(text: android.view.inputmethod.CompletionInfo?) = keys.edit(true) { super.commitCompletion(text) }
            override fun commitCorrection(info: android.view.inputmethod.CorrectionInfo?) = keys.edit(true) { super.commitCorrection(info) }
            override fun performEditorAction(action: Int) = keys.edit(true) { super.performEditorAction(action) }
        }
    }
    private var readOnly = false
    /** The field's accessible name (its `<label>`, app/NNAccessibilityProvider): TalkBack reads it as the hint, with
     *  the placeholder after it, as Chrome names a labelled field. */
    var accessibilityLabel: String? = null
    /** Its description (aria-describedby, aria-description, title): read after the name and placeholder, as Chrome's hint. */
    var accessibilityDescription: String? = null
    /** Its data-testid / id: the node's resource id (UI Automator), as the page's virtual nodes and iOS's identifier. */
    var accessibilityId: String? = null
    /** `aria-invalid`: content invalid, as Chrome's node. */
    var accessibilityInvalid = false
    var accessibilityRequired = false

    /** Its place in the virtual tree (app/NNAccessibilityProvider: the screen view and the node that lists it): TalkBack
     *  scrolls that node's scroller, not the real views' around the field. */
    var accessibilityParent: Pair<android.view.View, Int>? = null

    override fun onInitializeAccessibilityNodeInfo(info: android.view.accessibility.AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        accessibilityParent?.let { (v, id) -> info.setParent(v, id) }
        accessibilityId?.let { info.viewIdResourceName = it }
        if (accessibilityInvalid) info.isContentInvalid = true
        if (android.os.Build.VERSION.SDK_INT >= 36) info.isFieldRequired = accessibilityRequired
        val label = accessibilityLabel
        val description = accessibilityDescription?.takeIf { it.isNotBlank() }
        if (label == null && description == null) return
        val placeholder = hint?.toString()?.takeIf { it.isNotBlank() && it != label }
        if (android.os.Build.VERSION.SDK_INT >= 26) info.hintText = listOfNotNull(label, placeholder, description).joinToString(", ")
    }

    fun setReadOnly(on: Boolean) {
        if (on == readOnly) return
        readOnly = on
        if (on) { editable = keyListener; keyListener = null } else { keyListener = editable ?: keyListener }
    }

    override fun onSelectionChanged(selStart: Int, selEnd: Int) {
        super.onSelectionChanged(selStart, selEnd)
        @Suppress("SENSELESS_COMPARISON")
        if (owner != null) owner.selectionChanged(selStart, selEnd) // called from EditText's constructor too
    }
}

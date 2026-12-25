// HTML form behaviour on the native DOM, the port of ios/Runtime/Forms/NNForms.swift: click default actions (submit
// and reset buttons, labels, checkboxes and radios), focus states, Enter (next field or implicit submission),
// constraint validation, the entry list, and submission: a function action in an island runs in JS (forms.js), a
// server action is posted the way a browser without JavaScript posts it (NNServerActions), a GET form navigates with
// its query. nn-core only; the controls' widgets are on main (render/NNControlView).

package dev.nextnative.forms

import android.view.inputmethod.EditorInfo
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNCondAtom
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNRuleSet
import dev.nextnative.style.NNStyleResolver

object NNForms {
    private val FIELD_TAGS = setOf("input", "select", "textarea", "button")
    private val BUTTON_TYPES = setOf("submit", "reset", "button", "image")

    /** A select without a box (a `hidden` step) reads its options here: no flush reads them (iOS: NNSelectControl.boxless). */
    fun control(el: NNElement, document: NNDocument): NNControl? =
        document.control(el)?.also { if (it.kind == NNControl.SELECT && el.box == null) it.syncOptions() }

    /** The form `el` belongs to: `form="id"`, else the nearest form ancestor. */
    fun form(el: NNElement, document: NNDocument): NNElement? {
        el.props["form"]?.string?.let { id -> return document.element(id)?.takeIf { it.tag == "form" } }
        return el.parent?.closest { it.tag == "form" }
    }

    /** Its submittable elements (input, select, textarea, button) in tree order. */
    /** The inputs without a form owner: a formless radio's group (HTML §4.10.5.1.15). */
    fun formless(document: NNDocument): List<NNElement> {
        val out = ArrayList<NNElement>()
        fun walk(el: NNElement) {
            if (el.tag == "input" && form(el, document) == null) out.add(el)
            for (c in el.children) if (!c.isText) walk(c)
        }
        document.root?.let(::walk)
        return out
    }

    fun fields(form: NNElement, document: NNDocument): List<NNElement> {
        val out = ArrayList<NNElement>()
        val formId = form.props["id"]?.string
        fun walk(el: NNElement, inside: Boolean) {
            if (FIELD_TAGS.contains(el.tag)) {
                val owner = el.props["form"]?.string
                if (if (owner == null) inside else owner == formId) out.add(el)
            }
            for (c in el.children) if (!c.isText) walk(c, inside || c === form)
        }
        val root = document.root
        if (formId != null && root != null) walk(root, false) else walk(form, true)
        return out
    }

    /** HTML's "valid email address" (§4.10.5.1.5), a domain's labels also in other scripts (Chrome checks them as punycode). */
    private val EMAIL = Regex("^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]{0,61}[\\p{L}\\p{N}])?(?:\\.[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]{0,61}[\\p{L}\\p{N}])?)*$")

    fun isDisabled(el: NNElement): Boolean =
        el.props["disabled"]?.bool == true || el.parent?.closest { it.tag == "fieldset" && it.props["disabled"]?.bool == true } != null

    /** The form's default button (HTML §4.10.21.2): its first submit button in tree order, disabled or not (`:default`). */
    fun defaultButton(form: NNElement, document: NNDocument): NNElement? =
        fields(form, document).firstOrNull { type(it) == "submit" || type(it) == "image" }

    internal fun type(el: NNElement): String = when (el.tag) {
        "input" -> NNControl.inputType(el)
        "button" -> (el.props["type"]?.string ?: "submit").lowercase()
        else -> el.tag
    }

    /** The document holds the user's input (SPEC §15.1: the launch or resume window then does not switch deployments in
     *  place): a focused field, or a field the user edited, unless it is a text field emptied again (a typed draft, a
     *  ticked box, a choice). Web islands' fields are not seen. Main, over nn-core's tree (read only, controls that
     *  exist: a tree changing meanwhile counts as input). `parked`: the segments a same-document navigation detached and
     *  keeps for going back (NNScreen.parkedSegments: a draft on the page below in the same document). iOS: NNForms.holdsInput. */
    fun holdsInput(document: NNDocument, parked: List<NNElement> = emptyList()): Boolean = try {
        val focused = document.focusedElement
        fun walk(el: NNElement): Boolean {
            val c = el.control
            if (c != null && c.userEdited && (!c.isText || c.value.isNotEmpty())) return true
            for (i in 0 until el.children.size) if (walk(el.children[i])) return true
            return false
        }
        focused != null && (focused.tag == "input" || focused.tag == "textarea" || focused.tag == "select") || document.root?.let(::walk) == true
            || parked.any(::walk)
    } catch (e: RuntimeException) { true }

    // MARK: server content rendered anew

    /** What the user did to the server-rendered fields under `root` (a refresh, a revalidation, a Server Action's answer
     *  renders new elements for the same page): React keeps the DOM nodes it reconciles, so a field the user changed keeps
     *  its value (a box's checkedness, a select's choice) and the focused one its focus and selection. Fields pair up by
     *  tag, type and name in tree order (`carry`); islands' own fields stay out (their islands are handed over, state and
     *  all), the server children of a client component (Providers) are in. iOS: NNForms.userState. nn-core. */
    class UserState(internal val fields: Map<String, Field>) {
        class Field(val value: Any?, val edited: Boolean, val interacted: Boolean, val focused: Boolean, val selection: IntArray?,
                    val element: NNElement? = null)
    }

    fun userState(root: NNElement, document: NNDocument): UserState? {
        val all = serverFields(root, document)
        val focused = document.focusedElement
        // a radio the user picked unchecked the others of its group
        val radios = all.mapNotNull { (_, el, c) -> if (c.userEdited && type(el) == "radio") el.props["name"]?.string else null }.toSet()
        val out = HashMap<String, UserState.Field>()
        for ((key, el, c) in all) {
            val carried = c.userEdited || type(el) == "radio" && el.props["name"]?.string in radios
            if (!carried && el !== focused) continue
            val value: Any? = if (!carried) null else when (c.kind) {
                NNControl.CHECK, NNControl.RADIO -> c.checked
                NNControl.SELECT -> c.selectedIndices
                else -> c.value
            }
            out[key] = UserState.Field(value, c.userEdited, c.userInteracted, el === focused,
                if (el === focused && c.isText) intArrayOf(c.selectionStart, c.selectionEnd) else null, el)
        }
        return if (out.isEmpty()) null else UserState(out)
    }

    /** Gives `state` to the fields under `root` (in the document). */
    fun carry(state: UserState, root: NNElement, document: NNDocument) {
        for ((key, el, c) in serverFields(root, document)) {
            val f = state.fields[key] ?: continue
            if (f.element === el) continue // (a patch kept it: as it is, the caret where the user has it now)
            when (val v = f.value) {
                is Boolean -> c.setChecked(v)
                is List<*> -> { c.syncOptions(); c.setSelected(v.filterIsInstance<Int>()) } // (its options are read at the flush)
                is String -> c.setValue(v)
            }
            if (f.value != null) { c.userEdited = f.edited; c.userInteracted = f.interacted }
            if (f.focused && c.focus()) f.selection?.let { c.setSelection(it[0], it[1]) }
        }
    }

    private fun serverFields(root: NNElement, document: NNDocument): List<Triple<String, NNElement, NNControl>> {
        val out = ArrayList<Triple<String, NNElement, NNControl>>()
        val seen = HashMap<String, Int>()
        // (keyed elements on the way: a field never carries into another key's item, as React keeps keyed children)
        // An island's server children are the server's too (a page inside a client Providers: its new render brings new
        // ones, in a new placeholder): walked through the island's JS elements (positive ids: its own fields, handed
        // over with it), wherever JS put their holder.
        fun walk(el: NNElement, parentKeys: String) {
            if (el.tag == "nn-override") return
            val keys = if (el === root || el.id > 0 || el.key == null) parentKeys else "$parentKeys/${el.key}"
            if (el.id < 0 && (el.tag == "input" || el.tag == "textarea" || el.tag == "select")) document.control(el)?.let { c ->
                val key = "${el.tag} ${type(el)} ${el.props["name"]?.string ?: el.props["id"]?.string ?: ""} $keys"
                val n = seen[key] ?: 0
                seen[key] = n + 1
                out.add(Triple("$key $n", el, c))
            }
            for (c in el.children) if (!c.isText) walk(c, keys)
        }
        walk(root, "")
        return out
    }

    // MARK: entry list and validation

    /** The entries the form submits (HTML "constructing the entry list"). */
    fun entries(form: NNElement, submitter: NNElement?, document: NNDocument): List<NNFormEntry> {
        val out = ArrayList<NNFormEntry>()
        for (el in fields(form, document)) {
            val name = el.props["name"]?.string
            if (name.isNullOrEmpty() || isDisabled(el)) continue
            val t = type(el)
            when {
                BUTTON_TYPES.contains(t) -> if (el === submitter && t != "reset") out.add(NNFormEntry(name, string(el, "value") ?: ""))
                t == "checkbox" || t == "radio" -> control(el, document)?.let { if (it.checked) out.add(NNFormEntry(name, it.submitValue)) }
                t == "file" -> { // one entry per file; none chosen: an empty file (multipart `filename=""`, application/octet-stream)
                    val files = control(el, document)?.files ?: emptyList()
                    if (files.isEmpty()) out.add(NNFormEntry(name, "", isFile = true))
                    for (f in files) out.add(NNFormEntry(name, f.name, isFile = true, file = f))
                }
                else -> {
                    val c = control(el, document)
                    val many = c?.entryValues // <select multiple>: one entry per picked option
                    if (many != null) many.forEach { out.add(NNFormEntry(name, it)) }
                    else if (c?.submits != false) { // not a select whose selected option is disabled
                        val value = c?.value ?: string(el, "value") ?: ""
                        // a number field's typed bad input submits "" (its value, as Chrome; forms.js reads it so)
                        out.add(NNFormEntry(name, if (t == "number" && value.isNotEmpty() && NNNumberValue.parse(value) == null) "" else value))
                    }
                }
            }
        }
        return out
    }

    /** HTML's constraint validation of a form (§4.10.20.2; interactive when `report`: a submit, reportValidity()): an
     *  `invalid` event (cancelable, not bubbling: capture phase only above the field) at each invalid candidate in tree order, then the first one no listener
     *  cancelled gets focus and shows its message, read after the events (a listener may set a custom one, Chrome's
     *  order). True when every candidate is valid. form.checkValidity() is `report` false. */
    fun validate(form: NNElement, report: Boolean, document: NNDocument): Boolean {
        val invalid = fields(form, document).filter {
            !isDisabled(it) && it.props["readOnly"]?.bool != true && validationMessage(it, form, document) != null
        }
        if (invalid.isEmpty()) return true
        // offered up the path with one serial (`bubbles`): islands run the ancestors' capture listeners and React's
        // handlers along it once, with no bubble phase (dom-element.js NON_BUBBLING); Chrome + React 19 reach a form's
        // onInvalidCapture / onInvalid so
        val unhandled = invalid.filter { document.dispatch("invalid", it) and NNDocument.PREVENT_DEFAULT == 0 }
        val el = unhandled.firstOrNull()
        if (report && el != null) validationMessage(el, form, document)?.let { this.report(it, el, document) }
        return false
    }

    /** Why the element fails constraint validation: its custom error (`setCustomValidity()`, forms.js) first, as Chrome's
     *  validationMessage, else the built-in one. Null when valid (also `:valid` / `:invalid`: forms/NNFormStates). */
    internal fun validationMessage(el: NNElement, form: NNElement?, document: NNDocument): String? {
        val custom = el.customValidity
        if (!custom.isNullOrEmpty() && customValidates(el)) return custom
        return builtInMessage(el, form, document)
    }

    /** The elements a custom error makes invalid: a submit button and the fields Chrome validates (an input of type
     *  submit, image, reset, button or hidden is barred: BaseButtonInputType::SupportsValidation). */
    private fun customValidates(el: NNElement): Boolean {
        val t = type(el)
        return if (el.tag == "button") t == "submit" else !BUTTON_TYPES.contains(t) && t != "hidden"
    }

    /** The built-in reason the field fails (Chrome's message), null when it does not. `form`: the radio group's scope
     *  (none: the radio alone). */
    /** The constraint the element fails (its ValidityState flag: forms.js validity, exact-rules) and Chrome's message. */
    internal fun builtInError(el: NNElement, form: NNElement?, document: NNDocument): NNInvalid? {
        val t = type(el)
        if (BUTTON_TYPES.contains(t) || t == "hidden") return null
        val c = control(el, document) ?: return null
        val required = el.props["required"]?.bool == true
        when (t) {
            "checkbox" -> return if (required && !c.checked) NNInvalid("valueMissing", "Please check this box if you want to proceed.") else null
            "radio" -> {
                // HTML's radio button group: the form's radios of the same non-empty name; a radio without a name is alone
                val name = el.props["name"]?.string
                val group = if (name.isNullOrEmpty()) listOf(el) else form?.let { f -> fields(f, document).filter { type(it) == "radio" && it.props["name"]?.string == name } } ?: listOf(el)
                return if (required && group.none { control(it, document)?.checked == true }) NNInvalid("valueMissing", "Please select one of these options.") else null
            }
            "file" -> return if (required && c.files.isEmpty()) NNInvalid("valueMissing", "Please select a file.") else null
        }
        val value = c.value
        if (value.isEmpty()) return if (required) NNInvalid("valueMissing", if (t == "select") "Please select an item in the list." else "Please fill out this field.") else null
        c.dateKind?.let { return dateMessage(it, value, el) }
        val length = value.length
        val min = el.props["minLength"]?.number ?: string(el, "minLength")?.toDoubleOrNull()
        if (min != null && length < min.toInt() && c.userEdited) { // tooShort: a user's edit only (HTML)
            return NNInvalid("tooShort", "Please lengthen this text to ${min.toInt()} characters or more (you are currently using $length character${if (length == 1) "" else "s"}).")
        }
        when (t) {
            "email" -> if (!EMAIL.matches(value)) {
                val at = value.indexOf('@')
                if (at < 0) return NNInvalid("typeMismatch", "Please include an '@' in the email address. '$value' is missing an '@'.")
                val domain = value.substring(at + 1)
                if (domain.isEmpty()) return NNInvalid("typeMismatch", "Please enter a part following '@'. '$value' is incomplete.")
                return NNInvalid("typeMismatch", if (domain.startsWith(".") || domain.endsWith(".") || domain.contains("..")) "'.' is used at a wrong position in '$domain'."
                else "Please enter an email address.")
            }
            "url" -> if (!Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:").containsMatchIn(value)) return NNInvalid("typeMismatch", "Please enter a URL.")
            "number" -> NNNumberValue.error(value, NNNumberValue.range(string(el, "min"), string(el, "max"), string(el, "step"),
                string(el, "defaultValue") ?: string(el, "value")))?.let { return it } // bad input, range, step (html-elements-4)
        }
        val pattern = el.props["pattern"]?.string
        if (pattern != null) {
            val ok = try { Regex("^(?:$pattern)$").matches(value) } catch (e: Exception) { true }
            if (!ok) return NNInvalid("patternMismatch", "Please match the requested format.")
        }
        return null
    }

    /** Chrome's range and step messages of the date and time inputs, with values in the field's display format. */
    private fun dateMessage(k: NNDateValue.Kind, value: String, el: NNElement): NNInvalid? {
        val step = number(el, "step")
        val locale = java.util.Locale.getDefault()
        fun show(v: String) = NNDateValue.display(k, v, NNDateValue.showsSeconds(k, v, step), locale)
        val n = NNDateValue.number(k, value) ?: return null
        val min = string(el, "min")?.let { NNDateValue.sanitize(k, it).ifEmpty { null } }
        val max = string(el, "max")?.let { NNDateValue.sanitize(k, it).ifEmpty { null } }
        if (min != null && n < NNDateValue.number(k, min)!!) return NNInvalid("rangeUnderflow", "Value must be ${show(min)} or later.")
        if (max != null && n > NNDateValue.number(k, max)!!) return NNInvalid("rangeOverflow", "Value must be ${show(max)} or earlier.")
        if (string(el, "step")?.trim()?.lowercase() == "any") return null
        val base = min?.let { NNDateValue.number(k, it) }
            ?: (string(el, "defaultValue") ?: (if (el.id < 0) string(el, "value") else null))?.let { NNDateValue.number(k, it) } ?: NNDateValue.defaultBase(k)
        val (below, above) = NNDateValue.stepMismatch(k, value, step, base) ?: return null
        return NNInvalid("stepMismatch", "Please enter a valid value. The two nearest valid values are ${show(below)} and ${show(above)}.")
    }

    /** The built-in validation message (Chrome's text), null when the element satisfies its constraints. */
    internal fun builtInMessage(el: NNElement, form: NNElement?, document: NNDocument): String? = builtInError(el, form, document)?.message

    // MARK: submission

    /** Submits `form` like a browser: validation, the submit event (cancelable), then the action. `requested` false is
     *  `form.submit()`: no validation and no event. */
    fun submit(form: NNElement, submitter: NNElement?, document: NNDocument, requested: Boolean = true) {
        if (requested) submitAttempted(form, document) // `:user-invalid` on every field, novalidate too (forms/NNFormStates)
        if (requested && form.props["noValidate"]?.bool != true && submitter?.props?.get("formNoValidate")?.bool != true) {
            if (!validate(form, true, document)) return
        }
        if (requested && document.dispatch("submit", form, mapOf("submitter" to (submitter?.id ?: 0).toDouble())) and NNDocument.PREVENT_DEFAULT != 0) return
        if ((submitter?.props?.get("formMethod")?.string ?: form.props["method"]?.string)?.lowercase() == "dialog") { // dom/NNTopLayer
            document.topLayer.submitDialogForm(form, submitter)
            return
        }
        val entries = entries(form, submitter, document)
        endEditing(document)
        if (form.id > 0 && NNFormsBridge.submitToJS(form, submitter, entries)) return
        val action = submitter?.props?.get("formAction") ?: form.props["action"]
        val reference = NNServerReference.from(action)
        if (reference != null) {
            NNServerActions.submit(reference, entries, form, document)
            return
        }
        val method = (submitter?.props?.get("formMethod")?.string ?: form.props["method"]?.string ?: "get").lowercase()
        if (method == "post") { // a URL action (NNServerActions.post); another method than post or dialog is GET (HTML)
            val enctype = (submitter?.props?.get("formEncType") ?: form.props["encType"] ?: form.props["enctype"])?.string ?: ""
            NNServerActions.post(action?.string ?: "", entries, enctype, form, document)
            return
        }
        val raw = action?.string ?: ""
        val query = entries.joinToString("&") { NNTextValue.formEncode(it.name) + "=" + NNTextValue.formEncode(it.value) }
        val route = document.delegate?.route(document) ?: "/"
        val url = NNTextValue.getURL(raw, route, query)
        if (Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:").containsMatchIn(raw)) document.delegate?.open(document, url)
        else document.delegate?.navigate(document, url, form)
    }

    /** The reset event (cancelable), then every field back to its default. */
    fun reset(form: NNElement, document: NNDocument) {
        if (document.dispatch("reset", form) and NNDocument.PREVENT_DEFAULT != 0) return
        for (el in fields(form, document)) {
            control(el, document)?.let { resetControl(it, el, document) }
        }
    }

    private fun resetControl(c: NNControl, el: NNElement, document: NNDocument) {
        c.reset()
        c.userEdited = false // user validity back to false (HTML's reset algorithm)
        c.userInteracted = false
        statesMayChange(el, document)
    }

    /** The server-rendered fields under `root` as their markup has them (a segment React renders anew: its DOM is new).
     *  iOS: NNForms.resetServerFields. nn-core. */
    fun resetServerFields(root: NNElement, document: NNDocument) {
        for ((_, el, c) in serverFields(root, document)) resetControl(c, el, document)
    }

    /** A virtual field may have no view yet. Use the same reveal path as script focus before handing it the keyboard. */
    private fun focusField(el: NNElement, document: NNDocument) {
        if (el.closest { it.virtual != null } != null) dev.nextnative.dom.NNFocus.focus(el, document)
        else control(el, document)?.focus()
    }

    /** Focus goes to the field and Chrome's validation message shows (as a toast). */
    fun report(message: String, el: NNElement, document: NNDocument) {
        focusField(el, document)
        document.delegate?.report(document, message)
    }

    // MARK: click, focus, Enter

    /** Default actions of a click on form elements; true when one ran (the document then skips link handling). A click
     *  anywhere else ends text editing (the keyboard goes away). `scripted` (JS's `el.click()`): the keyboard stays, a
     *  text field gets no focus and a select no menu (Chrome 157); file and date inputs still open their picker. */
    fun activate(target: NNElement, document: NNDocument, scripted: Boolean = false, before: NNControl? = document.focusedControl): Boolean {
        val el = target.closest { it.tag == "a" || it.tag == "button" || it.tag == "input" || it.tag == "select" || it.tag == "textarea" || it.tag == "label" }
        // An outside tap ends editing, unless its click handler just focused a new field
        // (e.g. Rename opened a dialog from a menu).
        if (el == null) { if (!scripted && document.focusedControl === before) endEditing(document); return false }
        val t = type(el)
        return when {
            el.tag == "label" -> activateLabel(el, target, document, scripted)
            el.tag == "select" -> { if (!scripted) { control(el, document)?.openPicker(); endEditing(document) }; true }
            (el.tag == "input" && !BUTTON_TYPES.contains(t) && t != "checkbox" && t != "radio") || el.tag == "textarea" -> {
                val c = control(el, document)
                if (c != null && (c.kind == NNControl.DATE || c.kind == NNControl.FILE || c.kind == NNControl.COLOR)) { if (!scripted) endEditing(document); c.openPicker() } // their picker
                else if (!scripted) c?.focus()
                true
            }
            el.tag == "input" && (t == "checkbox" || t == "radio") -> { toggle(el, document, scripted); true }
            el.tag == "a" -> { if (!scripted) endEditing(document); false }
            else -> { // buttons; one that submits or resets nothing leaves the click to a link around it (a `type="button"`
                // pill in a card link: Chrome's default actions bubble, the link navigates). iOS: NNForms.activate.
                val f = if (isDisabled(el)) null else form(el, document)
                if (f != null && (t == "submit" || t == "image")) { submit(f, el, document); true }
                else if (f != null && t == "reset") { reset(f, document); true }
                else isDisabled(el) || el.parent?.closest { it.tag == "a" && it.href != null } == null
            }
        }
    }

    /** A label clicks its control (`htmlFor`, else the first one inside it); a text field gets focus. A field without
     *  keyboard focus (date: its picker opens on the click) is clicked, as Chrome does. A Base UI Checkbox/Switch/Radio
     *  shim root (`$nnLabelable`, a `<span>`) counts as a control: it stands in for Base UI's hidden `<input>`, which the
     *  label clicks on the web. A click that landed in the control already reached it. */
    private fun activateLabel(label: NNElement, clicked: NNElement, document: NNDocument, scripted: Boolean): Boolean {
        fun firstControl(el: NNElement): NNElement? {
            for (c in el.children) {
                if (FIELD_TAGS.contains(c.tag) || c.props["\$nnLabelable"] != null) return c
                firstControl(c)?.let { return it }
            }
            return null
        }
        val target = label.props["htmlFor"]?.string?.let { document.element(it) } ?: firstControl(label) ?: return false
        if (clicked.closest { it === target } != null) return true
        val c = control(target, document)
        when {
            c != null && c.isText -> focusField(target, document)
            target.tag == "select" -> c?.openPicker()
            else -> document.click(target, scripted = scripted) // (el.click(): the control's click is scripted too)
        }
        return true
    }

    /** Checkbox click: toggle; radio: check it and uncheck the rest of its group. Then input and change; a field React
     *  controls goes back to its `checked` prop if the handlers did not take the change. */
    private fun toggle(el: NNElement, document: NNDocument, scripted: Boolean = false) {
        val c = control(el, document) ?: return
        if (isDisabled(el)) return
        if (type(el) == "radio") {
            if (c.checked) return
            // its group: its form's radios, else the document's radios without a form, of the same non-empty name
            // (HTML's radio button group: a radio without a name is in no group)
            val name = el.props["name"]?.string
            if (!name.isNullOrEmpty()) {
                val scope = form(el, document)?.let { fields(it, document) } ?: formless(document)
                for (other in scope) if (other !== el && type(other) == "radio" && other.props["name"]?.string == name) control(other, document)?.setChecked(false)
            }
            c.setChecked(true)
        } else {
            c.setChecked(!c.checked)
            c.indeterminate = false // HTML: a click clears it
        }
        if (!scripted) endEditing(document)
        document.dispatch("input", el)
        document.dispatch("change", el)
        if (c.isControlled) {
            val prop = el.props["checked"]?.bool
            if (prop != null && prop != c.checked) c.setChecked(prop)
        }
    }

    /** `:focus`, `:focus-visible` (keyboard focus), `:focus-within` on the ancestors, and the focus/blur events. */
    fun focusChanged(el: NNElement, focused: Boolean, document: NNDocument) {
        dev.nextnative.dom.NNFocus.fieldFocusChanged(el, focused, document) // the document's focused element (dom/NNFocus)
        document.setState(NNElementState.focus.union(NNElementState.focusVisible), focused, el)
        if (!focused) control(el, document)?.let { userCommitted(el, it, document) } // `:user-invalid` after an edit (forms/NNFormStates)
        var a = el.parent
        while (a != null) {
            document.setState(NNElementState.focusWithin, focused, a)
            a = a.parent
        }
        // a web island's focused field blurs (focus.js; NNInput's tap already did it, an el.focus() did not)
        if (focused) dev.nextnative.web.NNWebIslands.nativeClick()
        document.dispatch(if (focused) "focus" else "blur", el)
    }

    /** Only explicit Next/Previous actions move focus. Otherwise use HTML implicit submission,
     *  even when the current field is not the last. A disabled default still blocks submission. */
    fun enter(el: NNElement, document: NNDocument, handled: Boolean = false) {
        val hint = el.props["enterKeyHint"]?.string?.lowercase()
        val form = form(el, document)
        if (form == null) {
            // A standalone field may handle Enter itself. Leave focus to that handler
            // unless the field asked for an editor action (iOS NNForms.enter).
            if (!handled || !hint.isNullOrEmpty()) endEditing(document)
            return
        }
        if (hint == "next" || hint == "previous") {
            val texts = textFields(form, document)
            val i = texts.indexOfFirst { it === el }
            val j = if (i < 0) -1 else if (hint == "previous") i - 1 else i + 1
            if (j in texts.indices) focusField(texts[j], document) else endEditing(document)
            return
        }
        val button = defaultButton(form, document)
        if (button != null) {
            if (!isDisabled(button)) document.click(button)
        } else if (fields(form, document).none { it !== el && blocksImplicitSubmission(it) }) {
            submit(form, null, document)
        }
    }

    // Chrome and Safari count single-line text inputs even when disabled or read-only, excluding date/time pickers.
    private fun blocksImplicitSubmission(el: NNElement): Boolean = NNControl.kind(el) == NNControl.TEXT

    /** The Enter key's action when the page does not set `enterKeyHint`. */
    fun returnKey(el: NNElement, document: NNDocument): Int =
        if (form(el, document) == null) EditorInfo.IME_ACTION_DONE else EditorInfo.IME_ACTION_GO

    /** Fields Enter can move between: enabled, editable text inputs and textareas. */
    private fun textFields(form: NNElement, document: NNDocument): List<NNElement> = fields(form, document).filter {
        control(it, document)?.isText == true && !isDisabled(it) && it.props["readOnly"]?.bool != true
    }

    /** The keyboard goes away: the focused control loses focus. */
    fun endEditing(document: NNDocument) {
        document.focusedControl?.blur()
    }

    /** The `::placeholder` style: the element's entries with the `placeholder` state, inheriting from the element. */
    fun placeholderStyle(el: NNElement, style: NNComputedStyle, document: NNDocument): NNComputedStyle? {
        val rules = document.rulesOf(el) ?: return null
        val entries = rules.entries.filter { e -> e.condition.atoms.any { it is NNCondAtom.State && it.state.contains(NNElementState.placeholder) } }
        if (entries.isEmpty()) return null
        return NNStyleResolver.compute(NNRuleSet(entries, rules.dependency, emptyList()), table = document.styles, env = document.env,
            state = el.styleState.union(NNElementState.placeholder), node = el, parent = style)
    }

    /** A string prop as HTML reads it (numbers too). */
    fun string(el: NNElement, name: String): String? = when (val v = el.props[name]) {
        is dev.nextnative.model.NNValue.Str -> v.value
        is dev.nextnative.model.NNValue.Number -> dev.nextnative.flight.FlightJSON.numberString(v.value)
        else -> null
    }

    private fun number(el: NNElement, name: String): Double? = el.props[name]?.number ?: el.props[name]?.string?.toDoubleOrNull()
}

/** One entry of a form's entry list: a string, or a file input's (`isFile`; `file` null: none chosen, an empty file). */
class NNFormEntry(val name: String, val value: String, val isFile: Boolean = false, val file: NNPickedFile? = null) {
    /** For forms.js: `[name, value]`, a file `[name, {$file: {path, name, type, size, lastModified}}]` (path "": empty). */
    val json: List<Any?> get() = if (!isFile) listOf(name, value) else listOf(name, mapOf("\$file" to (file?.json
        ?: mapOf("path" to "", "name" to "", "type" to "application/octet-stream", "size" to 0.0, "lastModified" to 0.0))))

    /** The multipart part, as Chrome sends it. */
    val part: NNMultipart.Part? get() {
        if (!isFile) return NNMultipart.Part(name, value, null)
        val bytes = try { file?.let { java.io.File(it.path).readBytes() } ?: ByteArray(0) }
            catch (_: java.io.IOException) { return null }
            catch (_: SecurityException) { return null }
        return NNMultipart.Part(name, null, Triple(bytes, file?.type ?: "", file?.name ?: ""))
    }
}

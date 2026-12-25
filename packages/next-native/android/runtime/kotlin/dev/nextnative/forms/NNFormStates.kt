// The form states that follow a control's live value (Selectors 4 §14), the port of ios/Runtime/Forms/NNFormStates.swift:
// `:placeholder-shown`, `:indeterminate` (a checkbox's JS property), `:valid` / `:invalid` (the submit-time check's
// NNForms.validationMessage: one source of truth), `:user-valid` / `:user-invalid` (once the user changed the value and
// left the field, or tried to submit its form; Selectors 4 §14.5), `:in-range` / `:out-of-range` (§14.6), `:default`
// (§14.3.3: a checkbox / radio checked by default, the options a select selects by default, a form's default button),
// and `:valid` / `:invalid` of forms and fieldsets (none of their fields invalid). A change marks the control (`statesMayChange`); the next flush recomputes the marked ones
// before styles resolve, so typing restyles the field (and what relates to it) only when a state flips. Nothing runs when
// the style table tests none of these states. The prop-driven ones (`:enabled`, `:read-only`, a progress's
// `:indeterminate`) are NNElement.styleState's. nn-core only.

package dev.nextnative.forms

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.style.NNElementState
import java.util.IdentityHashMap

private val FORM_VALUES = NNElementState.formValues.rawValue
private val VALIDITY = NNElementState.valid.rawValue or NNElementState.invalid.rawValue
private val USER_VALIDITY = NNElementState.userValid.rawValue or NNElementState.userInvalid.rawValue
private val DEFAULT = NNElementState.isDefault.rawValue
/** The states this file tracks: the controls' and their groups'. */
private val TRACKED = FORM_VALUES or DEFAULT
private val GROUP_STATES = VALIDITY or DEFAULT

private fun NNDocument.uses(mask: Int) = styles.usedStates.rawValue and mask != 0

/** Something that can change a control's value-driven states happened (a value, a prop, focus left, a submit attempt):
 *  its states are recomputed at the next flush; `now` (a user's edit, in a built tree): at once, so a keystroke that flips
 *  no state causes no flush at all (MAIN typed into an uncontrolled field without one). */
fun NNForms.statesMayChange(el: NNElement, document: NNDocument, now: Boolean = false) {
    if (!document.uses(TRACKED) || (el.tag != "input" && el.tag != "textarea" && el.tag != "select")) return
    if (now) return refresh(listOf(el), document) // a state that flips schedules the flush (NNDocument.setState)
    if (document.formStatesDirty.isEmpty() && document.formGroupsDirty.isEmpty()) document.setNeedsFlush()
    document.formStatesDirty.add(el)
}

/** The forms and fieldsets from `el` up (`el` included) recompute their `:valid` / `:invalid` at the next flush: a new
 *  form or fieldset (none of its fields invalid yet: `:valid`), one a subtree left or joined (a React conditional field
 *  unmounted: Chrome's form turns `:valid`). */
fun NNForms.groupsMayChange(el: NNElement?, document: NNDocument) {
    if (!document.uses(GROUP_STATES)) return
    var a = el
    while (a != null) {
        val cur = a
        if ((cur.tag == "form" || cur.tag == "fieldset") && document.formGroupsDirty.none { it === cur }) {
            if (document.formStatesDirty.isEmpty() && document.formGroupsDirty.isEmpty()) document.setNeedsFlush()
            document.formGroupsDirty.add(cur)
        }
        a = cur.parent
    }
}

/** A fieldset's `disabled` changed: the controls inside restyle (`:enabled`, `:disabled`, `:read-only` are
 *  NNElement.styleState's, read through the fieldset) and recompute their validity (a disabled field is no candidate). */
fun NNForms.fieldsetDisabledChanged(fieldset: NNElement, document: NNDocument) {
    fun walk(e: NNElement) {
        for (c in e.children) {
            if (c.isText) continue
            if (c.tag == "input" || c.tag == "textarea" || c.tag == "select" || c.tag == "button" || c.tag == "fieldset") {
                c.styleDirty = true
                statesMayChange(c, document)
            }
            walk(c)
        }
    }
    walk(fieldset)
}

/** The flush's first step: the marked controls' states, then their forms' and fieldsets'. */
fun NNForms.flushStates(document: NNDocument) {
    if (document.formStatesDirty.isEmpty() && document.formGroupsDirty.isEmpty()) return
    val marked = ArrayList(document.formStatesDirty)
    val groups = ArrayList(document.formGroupsDirty)
    document.formStatesDirty.clear()
    document.formGroupsDirty.clear()
    refresh(marked, document, groups)
}

private fun NNForms.refresh(marked: List<NNElement>, document: NNDocument, dirtyGroups: List<NNElement> = emptyList()) {
    val groups = ArrayList<NNElement>()
    val seen = IdentityHashMap<NNElement, Boolean>()
    for (el in marked) {
        if (seen.put(el, true) != null) continue
        // a radio's validity is its group's (`required` on any of them): the others follow
        val radios = if (type(el) == "radio") radioGroup(el, document) else listOf(el)
        for (r in radios) {
            if (r !== el && seen.put(r, true) != null) continue
            if (refreshControl(r, document)) groups.add(r)
        }
    }
    if (!document.uses(GROUP_STATES)) return
    val done = IdentityHashMap<NNElement, Boolean>()
    for (el in groups) {
        var a = el.parent
        while (a != null) {
            if ((a.tag == "form" || a.tag == "fieldset") && done.put(a, true) == null) refreshGroup(a, document)
            a = a.parent
        }
    }
    for (g in dirtyGroups) if (done.put(g, true) == null) refreshGroup(g, document)
}

/** Recomputes one control's states; true when its validity changed (its form and fieldsets follow). */
private fun NNForms.refreshControl(el: NNElement, document: NNDocument): Boolean {
    val c = control(el, document) ?: return false
    var s = 0
    if (c.isText && el.props["placeholder"] != null && c.value.isEmpty()) s = s or NNElementState.placeholderShown.rawValue
    if (c.indeterminate) s = s or NNElementState.indeterminate.rawValue
    if (isCandidate(el)) {
        val invalid = validationMessage(el, form(el, document), document) != null
        s = s or (if (invalid) NNElementState.invalid else NNElementState.valid).rawValue
        if (c.userInteracted) s = s or (if (invalid) NNElementState.userInvalid else NNElementState.userValid).rawValue
        inRange(el, c)?.let { s = s or (if (it) NNElementState.inRange else NNElementState.outOfRange).rawValue }
    }
    // a checkbox's / radio's `:default` is its control's (its button's is its form's: refreshGroup)
    var mask = FORM_VALUES
    if (c.kind == NNControl.CHECK || c.kind == NNControl.RADIO) { mask = mask or DEFAULT; if (c.defaultOn) s = s or DEFAULT }
    if (c.kind == NNControl.SELECT && document.uses(DEFAULT)) for ((o, on) in c.defaultOptions()) document.setState(NNElementState.isDefault, on, o)
    val old = el.state.rawValue and mask
    if (s == old) return false
    if (old and s.inv() != 0) document.setState(NNElementState(old and s.inv()), false, el)
    if (s and old.inv() != 0) document.setState(NNElementState(s and old.inv()), true, el)
    return (old xor s) and VALIDITY != 0
}

/** A form or fieldset: `:invalid` when one of its fields is, else `:valid`; a form's default button (`:default`). */
private fun NNForms.refreshGroup(group: NNElement, document: NNDocument) {
    if (group.tag == "form" && document.uses(DEFAULT)) {
        val first = defaultButton(group, document)
        for (f in fields(group, document)) {
            if (f.tag == "button" || type(f) == "submit" || type(f) == "image") document.setState(NNElementState.isDefault, f === first, f)
        }
    }
    if (!document.uses(VALIDITY)) return
    fun invalid(e: NNElement): Boolean = e.children.any { it.state.contains(NNElementState.invalid) || invalid(it) }
    val bad = if (group.tag == "form") fields(group, document).any { it.state.contains(NNElementState.invalid) } else invalid(group)
    document.setState(if (bad) NNElementState.valid else NNElementState.invalid, false, group)
    document.setState(if (bad) NNElementState.invalid else NNElementState.valid, true, group)
}

/** `:in-range` (true) / `:out-of-range` (false) of a candidate, null without range limitations (HTML §4.10.5: `min` /
 *  `max` of a number, date or time input; a range input always has its own and clamps its value). An empty or
 *  unparsable value is in range (no underflow or overflow); a time range whose max is below its min wraps midnight. */
private fun NNForms.inRange(el: NNElement, c: NNControl): Boolean? {
    if (el.tag != "input") return null
    val t = type(el)
    if (t == "range") return true
    if (t == "number") {
        val r = NNNumberValue.range(c.string("min"), c.string("max"), null, null)
        if (r.min == null && r.max == null) return null
        val v = NNNumberValue.parse(c.value) ?: return true
        return !(r.min != null && v < r.min) && !(r.max != null && v > r.max)
    }
    val kind = c.dateKind ?: return null
    val lo = c.string("min")?.let { NNDateValue.number(kind, it) }
    val hi = c.string("max")?.let { NNDateValue.number(kind, it) }
    if (lo == null && hi == null) return null
    val v = NNDateValue.number(kind, c.value) ?: return true
    if (t == "time" && lo != null && hi != null && hi < lo) return v >= lo || v <= hi // a reversed range (HTML §4.10.5.1.8)
    return !(lo != null && v < lo) && !(hi != null && v > hi)
}

/** A candidate for constraint validation (HTML §4.10.20.1): a submittable control, not disabled, not read-only (where
 *  `readonly` applies), not a reset/button/hidden input. */
private fun NNForms.isCandidate(el: NNElement): Boolean {
    val t = type(el)
    if (t == "reset" || t == "button" || t == "hidden" || isDisabled(el)) return false
    return el.props["readOnly"]?.bool != true || (el.tag == "input" && NNElement.NOT_TEXT_TYPES.contains(t))
}

/** The radios of `el`'s group: same name, same form (no form: the radio alone). */
private fun NNForms.radioGroup(el: NNElement, document: NNDocument): List<NNElement> {
    val name = el.props["name"]?.string
    if (name.isNullOrEmpty()) return listOf(el)
    val scope = form(el, document)?.let { fields(it, document) } ?: emptyList()
    return scope.filter { type(it) == "radio" && it.props["name"]?.string == name }.ifEmpty { listOf(el) }
}

/** An input or change event the runtime sends at `el` (a user's edit): its states may change; a change of a control that
 *  is not a text field (a checkbox, a select, a picker's choice) makes its validity show at once, a text field's once
 *  focus leaves it (`userCommitted`), as Chrome's "edited and blurred". */
fun NNForms.valueEvent(event: String, el: NNElement, document: NNDocument) {
    if (el.tag != "input" && el.tag != "textarea" && el.tag != "select") return
    val c = control(el, document) ?: return
    c.userEdited = true // also minLength's tooShort: only a value the user edited (NNForms.validationMessage)
    if (!document.uses(FORM_VALUES)) return
    if (event == "change" && !c.isText) c.userInteracted = true
    statesMayChange(el, document, now = true)
}

/** Focus left a field: one the user edited shows its validity (`:user-invalid`). */
fun NNForms.userCommitted(el: NNElement, c: NNControl, document: NNDocument) {
    if (!c.userEdited || c.userInteracted) return
    c.userInteracted = true
    statesMayChange(el, document, now = true)
}

/** A submit attempt (a requested submit, novalidate or not: Chrome 157): every field of the form shows its validity. */
fun NNForms.submitAttempted(form: NNElement, document: NNDocument) {
    if (!document.uses(USER_VALIDITY)) return
    for (f in fields(form, document)) {
        control(f, document)?.userInteracted = true
        statesMayChange(f, document)
    }
}

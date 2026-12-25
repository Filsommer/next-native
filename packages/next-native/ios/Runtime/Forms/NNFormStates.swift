// The form states that follow a control's live value (Selectors 4 §14): `:placeholder-shown`, `:indeterminate` (a
// checkbox's JS property), `:valid` / `:invalid` (the submit-time check's NNForms.validationMessage: one source of truth),
// `:user-valid` / `:user-invalid` (once the user changed the value and left the field, or tried to submit its form;
// Selectors 4 §14.5), `:in-range` / `:out-of-range` (§14.6), `:default` (§14.3.3: a checkbox / radio checked by default,
// the options a select selects by default, a form's default button), and `:valid` / `:invalid` of forms and fieldsets
// (none of their fields invalid). A change marks
// the control (`statesMayChange`); the next flush recomputes the marked ones before styles resolve, so typing restyles
// the field (and what relates to it) only when a state flips. Nothing runs when the style table tests none of these
// states. The prop-driven ones (`:enabled`, `:read-only`, a progress's `:indeterminate`) are NNElement.styleState's.
// Android: forms/NNFormStates.kt (lockstep).

import UIKit

extension NNForms {
    /// Something that can change a control's value-driven states happened (a value, a prop, focus left, a submit attempt):
    /// its states are recomputed at the next flush; `now` (a user's edit, in a built tree): at once, so a keystroke that
    /// flips no state causes no flush at all (MAIN typed into an uncontrolled field without one).
    static func statesMayChange(_ el: NNElement, in document: NNDocument, now: Bool = false) {
        guard !document.styles.usedStates.isDisjoint(with: tracked), el.tag == "input" || el.tag == "textarea" || el.tag == "select" else { return }
        if now { return refresh([el], in: document) } // a state that flips schedules the flush (NNDocument.setState)
        if document.formStatesDirty.isEmpty && document.formGroupsDirty.isEmpty { document.setNeedsFlush() }
        document.formStatesDirty.append(el)
    }

    /// The forms and fieldsets from `el` up (`el` included) recompute their `:valid` / `:invalid` at the next flush: a
    /// new form or fieldset (none of its fields invalid yet: `:valid`), one a subtree left or joined (a React conditional
    /// field unmounted: Chrome's form turns `:valid`).
    static func groupsMayChange(from el: NNElement?, in document: NNDocument) {
        guard !document.styles.usedStates.isDisjoint(with: groupStates) else { return }
        var a = el
        while let cur = a {
            if cur.tag == "form" || cur.tag == "fieldset", !document.formGroupsDirty.contains(where: { $0 === cur }) {
                if document.formStatesDirty.isEmpty && document.formGroupsDirty.isEmpty { document.setNeedsFlush() }
                document.formGroupsDirty.append(cur)
            }
            a = cur.parent
        }
    }

    /// A fieldset's `disabled` changed: the controls inside restyle (`:enabled`, `:disabled`, `:read-only` are
    /// NNElement.styleState's, read through the fieldset) and recompute their validity (a disabled field is no candidate).
    static func fieldsetDisabledChanged(_ fieldset: NNElement, in document: NNDocument) {
        func walk(_ e: NNElement) {
            for c in e.children where !c.isText {
                if ["input", "textarea", "select", "button", "fieldset"].contains(c.tag) {
                    c.styleDirty = true
                    statesMayChange(c, in: document)
                    control(c, in: document)?.disabledChanged() // enabled / dimmed as the fieldset says (NNForms.isDisabled)
                }
                walk(c)
            }
        }
        walk(fieldset)
    }

    /// The flush's first step: the marked controls' states, then their forms' and fieldsets'.
    static func flushStates(_ document: NNDocument) {
        guard !document.formStatesDirty.isEmpty || !document.formGroupsDirty.isEmpty else { return }
        let marked = document.formStatesDirty, groups = document.formGroupsDirty
        document.formStatesDirty = []
        document.formGroupsDirty = []
        refresh(marked, in: document, groups: groups)
    }

    private static func refresh(_ marked: [NNElement], in document: NNDocument, groups dirtyGroups: [NNElement] = []) {
        var groups: [NNElement] = []
        var seen = Set<ObjectIdentifier>()
        for el in marked where seen.insert(ObjectIdentifier(el)).inserted {
            // a radio's validity is its group's (`required` on any of them): the others follow
            let radios = type(el) == "radio" ? radioGroup(el, in: document) : [el]
            for r in radios where r === el || seen.insert(ObjectIdentifier(r)).inserted {
                if refreshControl(r, in: document) { groups.append(r) }
            }
        }
        guard !document.styles.usedStates.isDisjoint(with: groupStates) else { return }
        var done = Set<ObjectIdentifier>()
        for el in groups {
            var a = el.parent
            while let cur = a {
                if cur.tag == "form" || cur.tag == "fieldset", done.insert(ObjectIdentifier(cur)).inserted { refreshGroup(cur, in: document) }
                a = cur.parent
            }
        }
        for g in dirtyGroups where done.insert(ObjectIdentifier(g)).inserted { refreshGroup(g, in: document) }
    }

    /// Recomputes one control's states; true when its validity changed (its form and fieldsets follow).
    @discardableResult
    private static func refreshControl(_ el: NNElement, in document: NNDocument) -> Bool {
        guard let c = control(el, in: document) else { return false }
        var s: NNElementState = []
        if c is NNTextControl, el.props["placeholder"] != nil, c.value.isEmpty { s.insert(.placeholderShown) }
        if c.indeterminate { s.insert(.indeterminate) }
        if isCandidate(el) {
            let invalid = validationMessage(el, form: form(of: el, in: document), in: document) != nil
            s.insert(invalid ? .invalid : .valid)
            if c.userInteracted { s.insert(invalid ? .userInvalid : .userValid) }
            if let inside = inRange(el, c) { s.insert(inside ? .inRange : .outOfRange) }
        }
        // a checkbox's / radio's `:default` is its control's (its button's is its form's: refreshGroup)
        var mask = NNElementState.formValues
        if let check = c as? NNCheckControl { mask.insert(.isDefault); if check.defaultOn { s.insert(.isDefault) } }
        if let select = c as? NNSelectControl, document.styles.usedStates.contains(.isDefault) {
            for (o, on) in select.defaultOptions() { document.setState(.isDefault, on, of: o) }
        }
        let old = el.state.intersection(mask)
        guard s != old else { return false }
        if !old.subtracting(s).isEmpty { document.setState(old.subtracting(s), false, of: el) }
        if !s.subtracting(old).isEmpty { document.setState(s.subtracting(old), true, of: el) }
        return !old.symmetricDifference(s).isDisjoint(with: [.valid, .invalid])
    }

    /// A form or fieldset: `:invalid` when one of its fields is, else `:valid`; a form's default button (`:default`).
    private static func refreshGroup(_ group: NNElement, in document: NNDocument) {
        if group.tag == "form", document.styles.usedStates.contains(.isDefault) {
            let first = defaultButton(of: group, in: document)
            for f in fields(of: group, in: document) where f.tag == "button" || ["submit", "image"].contains(type(f)) {
                document.setState(.isDefault, f === first, of: f)
            }
        }
        guard !document.styles.usedStates.isDisjoint(with: [.valid, .invalid]) else { return }
        func invalid(_ e: NNElement) -> Bool { e.children.contains { $0.state.contains(.invalid) || invalid($0) } }
        let bad = group.tag == "form" ? fields(of: group, in: document).contains { $0.state.contains(.invalid) } : invalid(group)
        document.setState(bad ? .valid : .invalid, false, of: group)
        document.setState(bad ? .invalid : .valid, true, of: group)
    }

    /// The states this file tracks: the controls' and their groups'.
    private static let tracked = NNElementState.formValues.union(.isDefault)
    private static let groupStates: NNElementState = [.valid, .invalid, .isDefault]

    /// `:in-range` (true) / `:out-of-range` (false) of a candidate, nil without range limitations (HTML §4.10.5: `min` /
    /// `max` of a number, date or time input; a range input always has its own and clamps its value). An empty or
    /// unparsable value is in range (no underflow or overflow); a time range whose max is below its min wraps midnight.
    private static func inRange(_ el: NNElement, _ c: NNFormControl) -> Bool? {
        guard el.tag == "input" else { return nil }
        let t = type(el)
        if t == "range" { return true }
        if t == "number" {
            let r = NNNumberValue.range(el)
            guard r.min != nil || r.max != nil else { return nil }
            guard let v = NNNumberValue.parse(c.value) else { return true }
            return !(r.min.map { v < $0 } ?? false) && !(r.max.map { v > $0 } ?? false)
        }
        guard let date = c as? NNDateControl else { return nil }
        let bound = { (p: String) in NNFormControl.string(el.props[p]).flatMap { date.kind.number($0) } }
        let lo = bound("min"), hi = bound("max")
        guard lo != nil || hi != nil else { return nil }
        guard let v = date.kind.number(c.value) else { return true }
        if t == "time", let lo, let hi, hi < lo { return v >= lo || v <= hi } // a reversed range (HTML §4.10.5.1.8)
        return !(lo.map { v < $0 } ?? false) && !(hi.map { v > $0 } ?? false)
    }

    /// A candidate for constraint validation (HTML §4.10.20.1): a submittable control, not disabled, not read-only (where
    /// `readonly` applies), not a reset/button/hidden input.
    private static func isCandidate(_ el: NNElement) -> Bool {
        let t = type(el)
        if ["reset", "button", "hidden"].contains(t) || isDisabled(el) { return false }
        return el.props["readOnly"]?.bool != true || (el.tag == "input" && NNElement.notTextTypes.contains(t))
    }

    /// The radios of `el`'s group: same name, same form (no form: the radio alone).
    private static func radioGroup(_ el: NNElement, in document: NNDocument) -> [NNElement] {
        guard let name = el.props["name"]?.string, !name.isEmpty else { return [el] }
        let scope = form(of: el, in: document).map { fields(of: $0, in: document) } ?? []
        let group = scope.filter { type($0) == "radio" && $0.props["name"]?.string == name }
        return group.isEmpty ? [el] : group
    }

    /// An input or change event the runtime sends at `el` (a user's edit): its states may change; a change of a control
    /// that is not a text field (a checkbox, a select, a picker's choice) makes its validity show at once, a text field's
    /// once focus leaves it (`userCommitted`), as Chrome's "edited and blurred".
    static func valueEvent(_ event: String, at el: NNElement, in document: NNDocument) {
        guard el.tag == "input" || el.tag == "textarea" || el.tag == "select", let c = control(el, in: document) else { return }
        c.userEdited = true // also minLength's tooShort: only a value the user edited (NNForms.validationMessage)
        guard !document.styles.usedStates.isDisjoint(with: .formValues) else { return }
        if event == "change", !(c is NNTextControl) { c.userInteracted = true }
        statesMayChange(el, in: document, now: true)
    }

    /// Focus left a field: one the user edited shows its validity (`:user-invalid`).
    static func userCommitted(_ el: NNElement, control c: NNFormControl, in document: NNDocument) {
        guard c.userEdited, !c.userInteracted else { return }
        c.userInteracted = true
        statesMayChange(el, in: document, now: true)
    }

    /// A submit attempt (a requested submit, novalidate or not: Chrome 157): every field of the form shows its validity.
    static func submitAttempted(_ form: NNElement, in document: NNDocument) {
        guard !document.styles.usedStates.isDisjoint(with: [.userValid, .userInvalid]) else { return }
        for f in fields(of: form, in: document) {
            control(f, in: document)?.userInteracted = true
            statesMayChange(f, in: document)
        }
    }
}

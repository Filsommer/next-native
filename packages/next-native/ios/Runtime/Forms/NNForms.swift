// HTML form behaviour on the native DOM: click default actions (submit and reset buttons, labels, checkboxes and
// radios), focus states, Return (next field or implicit submission), constraint validation, the entry list, and
// submission: a function action in an island runs in JS (forms.js), a server action is posted the way a browser
// without JavaScript posts it (NNServerActions), a GET form navigates with its query.

import UIKit

/// A failed constraint: its ValidityState flag (forms.js validity) and Chrome's message (exact-rules). Android: NNInvalid.
typealias NNInvalid = (flag: String, message: String)

enum NNForms {
    static func control(_ el: NNElement, in document: NNDocument) -> NNFormControl? {
        document.hostedView(for: el) as? NNFormControl
    }

    /// The form `el` belongs to: `form="id"`, else the nearest form ancestor.
    static func form(of el: NNElement, in document: NNDocument) -> NNElement? {
        if let id = el.props["form"]?.string { return document.element(withId: id).flatMap { $0.tag == "form" ? $0 : nil } }
        return el.parent?.closest { $0.tag == "form" }
    }

    /// Its submittable elements (input, select, textarea, button) in tree order.
    /// The inputs without a form owner: a formless radio's group (HTML §4.10.5.1.15).
    static func formless(in document: NNDocument) -> [NNElement] {
        var out: [NNElement] = []
        func walk(_ el: NNElement) {
            if el.tag == "input", form(of: el, in: document) == nil { out.append(el) }
            el.children.forEach(walk)
        }
        if let root = document.root { walk(root) }
        return out
    }

    static func fields(of form: NNElement, in document: NNDocument) -> [NNElement] {
        var out: [NNElement] = []
        func walk(_ el: NNElement, inside: Bool) {
            if ["input", "select", "textarea", "button"].contains(el.tag) {
                let owner = el.props["form"]?.string
                if owner == nil ? inside : owner == form.props["id"]?.string { out.append(el) }
            }
            el.children.forEach { walk($0, inside: inside || $0 === form) }
        }
        if form.props["id"]?.string != nil, let root = document.root { walk(root, inside: false) } else { walk(form, inside: true) }
        return out
    }

    /// HTML's "valid email address" (§4.10.5.1.5), a domain's labels also in other scripts (Chrome checks them as punycode).
    static let emailPattern = #"^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?(?:\.[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?)*$"#

    static func isDisabled(_ el: NNElement) -> Bool {
        el.props["disabled"]?.bool == true || el.parent?.closest { $0.tag == "fieldset" && $0.props["disabled"]?.bool == true } != nil
    }

    static func type(_ el: NNElement) -> String {
        el.tag == "input" ? NNFormControl.inputType(el) : el.tag == "button" ? (el.props["type"]?.string ?? "submit").lowercased() : el.tag
    }

    private static let buttonTypes: Set<String> = ["submit", "reset", "button", "image"]

    /// The document holds the user's input (SPEC §15.1: the launch or resume window then does not switch deployments in
    /// place): a focused field, or a field the user edited, unless it is a text field emptied again (a typed draft, a
    /// ticked box, a choice). Web islands' fields are not seen. `parked`: the content of the pages below, kept for going
    /// back (a draft one page down counts for a gone deployment's G1 / G2). Android: NNForms.holdsInput.
    static func holdsInput(_ document: NNDocument, parked: [NNElement] = []) -> Bool {
        if let el = document.focusedElement, ["input", "textarea", "select"].contains(el.tag) { return true }
        func walk(_ el: NNElement) -> Bool {
            if el.tag == "input" || el.tag == "textarea" || el.tag == "select", let c = control(el, in: document), c.userEdited, !(c is NNTextControl) || !c.value.isEmpty { return true }
            return el.children.contains(where: walk)
        }
        return (document.root.map { [$0] } ?? []).contains(where: walk) || parked.contains(where: walk)
    }

    // MARK: - Server content rendered anew

    /// What the user did to the server-rendered fields under `root` (a refresh, a revalidation, a Server Action's answer
    /// renders new elements for the same page): React keeps the DOM nodes it reconciles, so a field the user changed keeps
    /// its value (a box's checkedness, a select's choice) and the focused one its focus and selection. Fields pair up by
    /// tag, type and name in tree order, under the same keyed elements (`carry`); islands' own fields stay out (their islands
    /// are handed over, state and all), the server children of a client component (Providers) are in. Android: NNForms.userState.
    struct UserState {
        fileprivate var fields: [String: (value: Any?, edited: Bool, interacted: Bool, focused: Bool, selection: Range<Int>?)] = [:]
    }

    static func userState(under root: NNElement, in document: NNDocument) -> UserState? {
        let all = serverFields(under: root, in: document)
        let focused = document.focusedElement
        // a radio the user picked unchecked the others of its group
        let radios = Set(all.compactMap { $0.control.userEdited && type($0.element) == "radio" ? $0.element.props["name"]?.string : nil })
        var state = UserState()
        for f in all {
            let carried = f.control.userEdited || type(f.element) == "radio" && radios.contains(f.element.props["name"]?.string ?? "")
            guard carried || f.element === focused else { continue }
            state.fields[f.key] = (carried ? f.control.userValue : nil, f.control.userEdited, f.control.userInteracted, f.element === focused,
                                   f.element === focused ? f.control.selection : nil)
        }
        return state.fields.isEmpty ? nil : state
    }

    /// Gives `state` to the fields under `root` (in the document and laid out: focus needs the view in its window).
    static func carry(_ state: UserState, to root: NNElement, in document: NNDocument) {
        for f in serverFields(under: root, in: document) {
            guard let s = state.fields[f.key] else { continue }
            if let v = s.value { f.control.restore(userValue: v); f.control.userEdited = s.edited; f.control.userInteracted = s.interacted }
            if s.focused { refocus(f.control, f.element, selection: s.selection, in: document, frames: 30) }
        }
    }

    /// The server-rendered fields under `root` as their markup has them (a segment React renders anew: its DOM is new).
    static func resetServerFields(under root: NNElement, in document: NNDocument) {
        for f in serverFields(under: root, in: document) { reset(f.control, f.element, in: document) }
    }

    private static func reset(_ c: NNFormControl, _ el: NNElement, in document: NNDocument) {
        c.reset()
        c.userEdited = false // user validity back to false (HTML's reset algorithm)
        c.userInteracted = false
        statesMayChange(el, in: document)
    }

    /// Focus back on the field's successor, and again on the next frames while the new content settles (the islands
    /// it mounts lay it out anew, and a field whose view moves to another box loses UIKit's first responder), unless
    /// focus went elsewhere meanwhile.
    private static func refocus(_ c: NNFormControl, _ el: NNElement, selection: Range<Int>?, in document: NNDocument, frames: Int) {
        if document.focusedElement !== el, c.focus(), let r = selection { c.setSelection(r.lowerBound, r.upperBound) }
        guard frames > 0 else { return }
        MainActor.assumeIsolated {
            NNFirstFrame.after { [weak c, weak el, weak document] in
                guard let c, let el, let document, document.element(el.id) === el, document.focusedElement == nil || document.focusedElement === el else { return }
                refocus(c, el, selection: selection, in: document, frames: frames - 1)
            }
        }
    }

    private static func serverFields(under root: NNElement, in document: NNDocument) -> [(key: String, element: NNElement, control: NNFormControl)] {
        var out: [(key: String, element: NNElement, control: NNFormControl)] = [], seen: [String: Int] = [:]
        // (keyed elements on the way: a field never carries into another key's item, as React keeps keyed children)
        // An island's server children are the server's too (a page inside a client Providers: its new render brings new
        // ones, in a new placeholder): walked through the island's JS elements (positive ids: its own fields, handed
        // over with it), wherever JS put their holder.
        func walk(_ el: NNElement, _ keys: String) {
            guard el.tag != "nn-override" else { return }
            let keys = el === root || el.id > 0 ? keys : el.key.map { "\(keys)/\($0)" } ?? keys
            if el.id < 0, el.tag == "input" || el.tag == "textarea" || el.tag == "select", let c = control(el, in: document) {
                let key = "\(el.tag) \(type(el)) \(el.props["name"]?.string ?? el.props["id"]?.string ?? "") \(keys)"
                let n = seen[key, default: 0]
                seen[key] = n + 1
                out.append(("\(key) \(n)", el, c))
            }
            for c in el.children where !c.isText { walk(c, keys) }
        }
        walk(root, "")
        return out
    }

    // MARK: - Entry list and validation

    /// The entries the form submits (HTML "constructing the entry list").
    static func entries(_ form: NNElement, submitter: NNElement?, in document: NNDocument) -> [NNFormEntry] {
        var out: [NNFormEntry] = []
        for el in fields(of: form, in: document) {
            guard let name = el.props["name"]?.string, !name.isEmpty, !isDisabled(el) else { continue }
            let t = type(el)
            switch t {
            case _ where buttonTypes.contains(t):
                if el === submitter, t != "reset" { out.append(NNFormEntry(name, NNFormControl.string(el.props["value"]) ?? "")) }
            case "checkbox", "radio":
                if let c = control(el, in: document), c.checked { out.append(NNFormEntry(name, c.value)) }
            case "file": // one entry per file; none chosen: an empty file (multipart `filename=""`, application/octet-stream)
                let files = (control(el, in: document) as? NNFileControl)?.files ?? []
                if files.isEmpty { out.append(NNFormEntry(name, "", file: .some(nil))) }
                for f in files { out.append(NNFormEntry(name, f.name, file: f)) }
            default:
                let c = control(el, in: document)
                if let values = c?.entryValues { out += values.map { NNFormEntry(name, $0) }; continue } // <select multiple>
                if c?.submits == false { continue } // a select whose selected option is disabled, or none
                let value = c?.value ?? NNFormControl.string(el.props["value"]) ?? ""
                // a number field's typed bad input submits "" (its value, as Chrome; forms.js reads it so)
                out.append(NNFormEntry(name, t == "number" && !value.isEmpty && NNNumberValue.parse(value) == nil ? "" : value))
            }
        }
        return out
    }

    /// HTML's constraint validation of a form (§4.10.20.2; interactive when `report`: a submit, reportValidity()): an
    /// `invalid` event (cancelable, not bubbling: capture phase only above the field) at each invalid candidate in tree order, then the first one no listener
    /// cancelled gets focus and shows its message, read after the events (a listener may set a custom one, Chrome's
    /// order). True when every candidate is valid. form.checkValidity() is `report` false.
    @discardableResult
    static func validate(_ form: NNElement, report: Bool, in document: NNDocument) -> Bool {
        let invalid = fields(of: form, in: document).filter {
            !isDisabled($0) && $0.props["readOnly"]?.bool != true && validationMessage($0, form: form, in: document) != nil
        }
        guard !invalid.isEmpty else { return true }
        // offered up the path with one serial (`bubbles`): islands run the ancestors' capture listeners and React's
        // handlers along it once, with no bubble phase (dom-element.js NON_BUBBLING); Chrome + React 19 reach a form's
        // onInvalidCapture / onInvalid so
        let unhandled = invalid.filter { !document.dispatch("invalid", at: $0).contains(.preventDefault) }
        if report, let el = unhandled.first, let message = validationMessage(el, form: form, in: document) { self.report(message, for: el, in: document) }
        return false
    }

    /// Why the element fails constraint validation: its custom error (`setCustomValidity()`, forms.js) first, as Chrome's
    /// validationMessage, else the built-in one. nil when valid (also `:valid` / `:invalid`: Forms/NNFormStates).
    static func validationMessage(_ el: NNElement, form: NNElement?, in document: NNDocument) -> String? {
        if let custom = el.customValidity, !custom.isEmpty, customValidates(el) { return custom }
        return builtInMessage(el, form: form, in: document)
    }

    /// The built-in validation message (Chrome's text), nil when the element satisfies its constraints.
    static func builtInMessage(_ el: NNElement, form: NNElement?, in document: NNDocument) -> String? { builtInError(el, form: form, in: document)?.message }

    /// The elements a custom error makes invalid: a submit button and the fields Chrome validates (an input of type
    /// submit, image, reset, button or hidden is barred: BaseButtonInputType::SupportsValidation).
    private static func customValidates(_ el: NNElement) -> Bool {
        let t = type(el)
        return el.tag == "button" ? t == "submit" : !buttonTypes.contains(t) && t != "hidden"
    }

    /// The built-in reason the field fails (Chrome's message), nil when it does not. `form`: the radio group's scope
    /// (none: the radio alone).
    /// The constraint the element fails (its ValidityState flag: forms.js validity, exact-rules) and Chrome's message.
    static func builtInError(_ el: NNElement, form: NNElement?, in document: NNDocument) -> NNInvalid? {
        let t = type(el)
        guard !buttonTypes.contains(t), t != "hidden", let c = control(el, in: document) else { return nil }
        let required = el.props["required"]?.bool == true
        switch t {
        case "checkbox": return required && !c.checked ? ("valueMissing", "Please check this box if you want to proceed.") : nil
        case "radio":
            // HTML's radio button group: the form's radios of the same non-empty name; a radio without a name is alone
            let name = el.props["name"]?.string ?? ""
            let group = name.isEmpty ? [el] : form.map { fields(of: $0, in: document) }?.filter { type($0) == "radio" && $0.props["name"]?.string == name } ?? [el]
            return required && !group.contains { control($0, in: document)?.checked == true } ? ("valueMissing", "Please select one of these options.") : nil
        case "file": return required && (c as? NNFileControl)?.files.isEmpty != false ? ("valueMissing", "Please select a file.") : nil
        default: break
        }
        let value = c.value
        if value.isEmpty { return required ? ("valueMissing", t == "select" ? "Please select an item in the list." : "Please fill out this field.") : nil }
        if let date = c as? NNDateControl { return dateMessage(date.kind, value, el) }
        let length = value.utf16.count
        if let min = NNFormControl.integer(el.props["minLength"]), length < min, c.userEdited { // tooShort: a user's edit only (HTML)
            return ("tooShort", "Please lengthen this text to \(min) characters or more (you are currently using \(length) character\(length == 1 ? "" : "s")).")
        }
        switch t {
        case "email" where value.range(of: emailPattern, options: .regularExpression) == nil:
            guard let at = value.firstIndex(of: "@") else { return ("typeMismatch", "Please include an '@' in the email address. '\(value)' is missing an '@'.") }
            let domain = value[value.index(after: at)...]
            if domain.isEmpty { return ("typeMismatch", "Please enter a part following '@'. '\(value)' is incomplete.") }
            return ("typeMismatch", domain.hasPrefix(".") || domain.hasSuffix(".") || domain.contains("..") ? "'.' is used at a wrong position in '\(domain)'." : "Please enter an email address.")
        case "url" where URL(string: value)?.scheme == nil:
            return ("typeMismatch", "Please enter a URL.")
        case "number": // bad input, range, step (html-elements-4)
            if let error = NNNumberValue.error(value, el) { return error }
        default: break
        }
        // an invalid pattern imposes no constraint (HTML §4.10.5.3.6; Android: NNForms.validationMessage)
        if let pattern = el.props["pattern"]?.string, let re = try? NSRegularExpression(pattern: "^(?:\(pattern))$"),
           re.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)) == nil {
            return ("patternMismatch", "Please match the requested format.")
        }
        return nil
    }

    /// Chrome's range and step messages of the date and time inputs, with values in the field's display format.
    private static func dateMessage(_ kind: NNDateValue.Kind, _ value: String, _ el: NNElement) -> NNInvalid? {
        let step = NNFormControl.number(el.props["step"])
        let show = { (v: String) in kind.display(v, seconds: kind.showsSeconds(v, step: step), locale: .current) }
        guard let n = kind.number(value) else { return nil }
        let min = NNFormControl.string(el.props["min"]).flatMap { kind.number($0) != nil ? kind.sanitize($0) : nil }
        let max = NNFormControl.string(el.props["max"]).flatMap { kind.number($0) != nil ? kind.sanitize($0) : nil }
        if let min, n < kind.number(min)! { return ("rangeUnderflow", "Value must be \(show(min)) or later.") }
        if let max, n > kind.number(max)! { return ("rangeOverflow", "Value must be \(show(max)) or earlier.") }
        if NNFormControl.string(el.props["step"])?.trimmingCharacters(in: .whitespaces).lowercased() == "any" { return nil }
        let base = min.flatMap(kind.number) ?? (NNFormControl.string(el.props["defaultValue"]) ?? (el.id < 0 ? NNFormControl.string(el.props["value"]) : nil)).flatMap(kind.number) ?? kind.defaultBase
        guard let nearest = kind.stepMismatch(value, step: step, base: base) else { return nil }
        return ("stepMismatch", "Please enter a valid value. The two nearest valid values are \(show(nearest.0)) and \(show(nearest.1)).")
    }

    // MARK: - Submission

    /// Submits `form` like a browser: validation, the submit event (cancelable), then the action. `requested` false is
    /// `form.submit()`: no validation and no event.
    static func submit(_ form: NNElement, submitter: NNElement?, in document: NNDocument, requested: Bool = true) {
        if requested { submitAttempted(form, in: document) } // `:user-invalid` on every field, novalidate too (Forms/NNFormStates)
        if requested, form.props["noValidate"]?.bool != true, submitter?.props["formNoValidate"]?.bool != true {
            if !validate(form, report: true, in: document) { return }
        }
        if requested, document.dispatch("submit", at: form, payload: ["submitter": submitter?.id ?? 0]).contains(.preventDefault) { return }
        if (submitter?.props["formMethod"]?.string ?? form.props["method"]?.string)?.lowercased() == "dialog" { // DOM/NNTopLayer
            return document.topLayer.submitDialogForm(form, submitter: submitter)
        }
        let entries = entries(form, submitter: submitter, in: document)
        endEditing(document)
        if form.id > 0, NNFormsBridge.submitToJS(form: form, submitter: submitter, entries: entries) { return }
        let action = submitter?.props["formAction"] ?? form.props["action"]
        if let reference = NNServerReference(action) {
            MainActor.assumeIsolated { NNServerActions.submit(reference, entries: entries, form: form, in: document) }
            return
        }
        let method = (submitter?.props["formMethod"]?.string ?? form.props["method"]?.string ?? "get").lowercased()
        if method == "post" { // a URL action (NNServerActions.post); another method than post or dialog is GET (HTML)
            let enctype = (submitter?.props["formEncType"] ?? form.props["encType"] ?? form.props["enctype"])?.string ?? ""
            MainActor.assumeIsolated { NNServerActions.post(to: action?.string ?? "", entries: entries, enctype: enctype, form: form, in: document) }
            return
        }
        var components = URLComponents(string: action?.string ?? "") ?? URLComponents()
        components.percentEncodedQuery = entries.map { formEncode($0.name) + "=" + formEncode($0.value) }.joined(separator: "&")
        let href = components.string ?? ""
        if let url = URL(string: href), url.scheme != nil {
            if document.delegate?.document(document, open: url) != true { NNOpenOutside.open(url) }
        } else {
            let route = (document.delegate as? NNScreenController)?.route ?? "/"
            // HTML's "mutate action URL" keeps the action's #fragment (the page opens scrolled to it); an empty query: Chrome
            // asks for `/path?`, Next's router shows `/path`; an empty fragment (`action="#"`) is none, as Next's router shows
            // the URL (Android: NNTextValue.getURL)
            let path = components.path.isEmpty ? String(route.prefix { $0 != "?" && $0 != "#" }) : components.path
            let query = components.percentEncodedQuery.flatMap { $0.isEmpty ? nil : "?" + $0 } ?? ""
            document.delegate?.document(document, navigate: path + query + (components.percentEncodedFragment.flatMap { $0.isEmpty ? nil : "#" + $0 } ?? ""), from: form)
        }
    }

    /// application/x-www-form-urlencoded, as browsers encode GET form queries (space → `+`).
    static func formEncode(_ s: String) -> String {
        let safe = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789*-._ ")
        return (s.addingPercentEncoding(withAllowedCharacters: safe) ?? s).replacingOccurrences(of: " ", with: "+")
    }

    /// The reset event (cancelable), then every field back to its default.
    static func reset(_ form: NNElement, in document: NNDocument) {
        if document.dispatch("reset", at: form).contains(.preventDefault) { return }
        for el in fields(of: form, in: document) {
            if let c = control(el, in: document) { reset(c, el, in: document) }
        }
    }

    /// A retained control can be detached after its row scrolls away. Focus its row before asking UIKit to edit it.
    private static func focusField(_ el: NNElement, in document: NNDocument) {
        if el.parent?.closest({ $0.virtual != nil }) != nil { NNFocus.focus(el, in: document) }
        else { control(el, in: document)?.focus() }
    }

    /// A message bubble at the field, which gets focus (the browsers' validation popup; above it as WebKit's).
    static func report(_ message: String, for el: NNElement, in document: NNDocument) {
        focusField(el, in: document)
        if let v = control(el, in: document) ?? el.boxView { MainActor.assumeIsolated { NNValidationBubble.show(message, at: v) } }
        // VoiceOver hears it (the bubble is a plain label; Android's message is a system toast, which TalkBack reads)
        NNLiveRegions.announce(message, assertive: true)
    }

    // MARK: - Click, focus, Return

    /// Default actions of a click on form elements; true when one ran (the document then skips link handling).
    /// A tap anywhere else ends text editing (the keyboard goes away). `scripted` (JS's `el.click()`): the keyboard stays
    /// and a text field gets no focus (Chrome 157); file, colour and date inputs still open their picker.
    static func activate(_ target: NNElement, in document: NNDocument, scripted: Bool = false) -> Bool {
        guard let el = target.closest({ ["a", "button", "input", "select", "textarea", "label"].contains($0.tag) }) else {
            if !scripted { endEditing(document) }
            return false
        }
        let t = type(el)
        switch el.tag {
        case "label": return activateLabel(el, from: target, in: document, scripted: scripted)
        case "select": return true
        case "input" where !buttonTypes.contains(t) && t != "checkbox" && t != "radio", "textarea":
            if let c = control(el, in: document), !c.showPicker(), !scripted { c.focus() } // date and file inputs open their picker
            return true
        case "input" where t == "checkbox" || t == "radio":
            toggle(el, in: document, scripted: scripted)
            return true
        case "a":
            if !scripted { endEditing(document) }
            return false
        default: // buttons; one that submits or resets nothing leaves the click to a link around it (a `type="button"`
            // pill in a card link: Chrome's default actions bubble, the link navigates). Android: NNForms.activate.
            guard !isDisabled(el) else { return true }
            guard let form = form(of: el, in: document), ["submit", "image", "reset"].contains(t) else { return el.parent?.closest({ $0.tag == "a" && $0.href != nil }) == nil }
            if t == "reset" { reset(form, in: document) } else { submit(form, submitter: el, in: document) }
            return true
        }
    }

    /// A label clicks its control (`htmlFor`, else the first one inside it); a text field gets focus. A field without
    /// keyboard focus (color, date: their picker opens on the click) is clicked, as Safari and Chrome do. A Base UI
    /// Checkbox/Switch/Radio shim root (`$nnLabelable`, a `<span>`) counts as a control: it stands in for Base UI's
    /// hidden `<input>`, which the label clicks on the web. A click that landed in the control already reached it.
    private static func activateLabel(_ label: NNElement, from clicked: NNElement, in document: NNDocument, scripted: Bool) -> Bool {
        func firstControl(_ el: NNElement) -> NNElement? {
            for c in el.children {
                if ["input", "select", "textarea", "button"].contains(c.tag) || c.props["$nnLabelable"] != nil { return c }
                if let f = firstControl(c) { return f }
            }
            return nil
        }
        guard let target = label.props["htmlFor"]?.string.flatMap(document.element(withId:)) ?? firstControl(label) else { return false }
        if clicked.closest({ $0 === target }) != nil { return true }
        if control(target, in: document) is NNTextControl {
            focusField(target, in: document)
        } else if target.tag == "select" {
            control(target, in: document)?.showPicker() // its menu opens, as a tap on it does (Mobile Safari, Android)
        } else {
            document.click(target, scripted: scripted) // (el.click(): the control's click is scripted too)
        }
        return true
    }

    /// Checkbox click: toggle; radio: check it and uncheck the rest of its group. Then input and change; a field React
    /// controls goes back to its `checked` prop if the handlers did not take the change.
    private static func toggle(_ el: NNElement, in document: NNDocument, scripted: Bool = false) {
        guard !isDisabled(el), let c = control(el, in: document) else { return }
        if type(el) == "radio" {
            guard !c.checked else { return }
            // its group: its form's radios, else the document's radios without a form, of the same non-empty name
            // (HTML's radio button group: a radio without a name is in no group)
            if let name = el.props["name"]?.string, !name.isEmpty {
                let scope = form(of: el, in: document).map { fields(of: $0, in: document) } ?? formless(in: document)
                for other in scope where other !== el && type(other) == "radio" && other.props["name"]?.string == name {
                    control(other, in: document)?.checked = false
                }
            }
            c.checked = true
        } else {
            c.checked.toggle()
            c.indeterminate = false // HTML: a click clears it
        }
        if !scripted { endEditing(document) }
        document.dispatch("input", at: el)
        document.dispatch("change", at: el)
        if c.isControlled, let prop = el.props["checked"]?.bool, prop != c.checked { c.checked = prop }
    }

    /// `:focus`, `:focus-visible` (keyboard focus), `:focus-within` on the ancestors, and the focus/blur events.
    static func focusChanged(_ el: NNElement, _ focused: Bool, in document: NNDocument, control: NNFormControl) {
        NNFocus.fieldFocusChanged(el, focused, in: document) // the document's focused element (DOM/NNFocus)
        document.setState([.focus, .focusVisible], focused, of: el)
        if !focused { userCommitted(el, control: control, in: document) } // `:user-invalid` after an edit (Forms/NNFormStates)
        var ancestor = el.parent
        while let a = ancestor {
            document.setState(.focusWithin, focused, of: a)
            ancestor = a.parent
        }
        // a task when UIKit reports focus from inside a touch on the field; inside script's focus() at once (DOM/NNEventLoop)
        NNEventLoop.focusEvent { [weak document, weak el] in
            if let document, let el { document.dispatch(focused ? "focus" : "blur", at: el) }
        }
        // a web island's focused field blurs: a native field takes its own touches, so NNDocument.click never ran (focus.js)
        if focused { MainActor.assumeIsolated { NNWebIslands.shared.nativeClick(); NNKeyboard.shared.focused(control) } }
    }

    /// Only explicit Next/Previous actions move focus. Otherwise use HTML implicit submission, even
    /// when the current field is not the last. A disabled default button still blocks submission.
    static func enter(from el: NNElement, in document: NNDocument, handled: Bool = false) {
        let hint = el.props["enterKeyHint"]?.string?.lowercased()
        guard let form = form(of: el, in: document) else {
            // A standalone field may handle Enter itself (e.g. pushState while editing).
            // Leave focus to the handler unless the field asked for an editor action.
            if !handled || hint?.isEmpty == false { endEditing(document) }
            return
        }
        if hint == "next" || hint == "previous" {
            let texts = textFields(form, in: document)
            let j = texts.firstIndex { $0 === el }.map { hint == "previous" ? $0 - 1 : $0 + 1 }
            if let j, texts.indices.contains(j) { focusField(texts[j], in: document) } else { endEditing(document) }
            return
        }
        if let button = defaultButton(of: form, in: document) {
            if !isDisabled(button) { document.click(button) }
        } else if !fields(of: form, in: document).contains(where: { $0 !== el && blocksImplicitSubmission($0) }) {
            submit(form, submitter: nil, in: document)
        }
    }

    /// Chrome and Safari count single-line text inputs even when disabled or read-only, excluding date/time pickers.
    private static func blocksImplicitSubmission(_ el: NNElement) -> Bool {
        guard el.tag == "input" else { return false }
        let t = type(el)
        return !NNElement.notTextTypes.contains(t) && NNDateValue.Kind(type: t) == nil
    }

    /// The form's default button (HTML §4.10.21.2): its first submit button in tree order, disabled or not (`:default`).
    static func defaultButton(of form: NNElement, in document: NNDocument) -> NNElement? {
        fields(of: form, in: document).first { ["submit", "image"].contains(type($0)) }
    }

    /// The Return key label when the page does not set `enterKeyHint`.
    static func returnKey(for el: NNElement, in document: NNDocument) -> UIReturnKeyType {
        if NNFormControl.inputType(el) == "search" { return .search }
        return form(of: el, in: document) == nil ? .default : .go
    }

    /// Fields Return can move between: enabled, editable text inputs and textareas.
    private static func textFields(_ form: NNElement, in document: NNDocument) -> [NNElement] {
        fields(of: form, in: document).filter {
            control($0, in: document) is NNTextControl && !isDisabled($0) && $0.props["readOnly"]?.bool != true
        }
    }

    static func endEditing(_ document: NNDocument) {
        MainActor.assumeIsolated { NNKeyboardTrace.mark("endEditing") }
        document.view.window?.endEditing(true)
    }

    #if DEBUG
    /// Automation `type`: keystrokes into the text field `el` is (or contains), or the option of a select. False when
    /// there is no such control.
    static func type(_ text: String, into el: NNElement, in document: NNDocument) -> Bool {
        func find(_ e: NNElement) -> NNFormControl? {
            if let c = control(e, in: document), c is NNTextControl || c is NNSelectControl || c is NNDateControl || c is NNFileControl || c is NNColorControl { return c }
            for child in e.children { if let c = find(child) { return c } }
            return nil
        }
        switch find(el) {
        case let field as NNTextControl: field.type(text)
        case let select as NNSelectControl: select.choose(text)
        case let date as NNDateControl: date.choose(text) // the open picker's Done with this value, else as if picked
        case let file as NNFileControl: file.choose(paths: text.split(separator: "|").map(String.init)) // files on this Mac (simulator)
        case let color as NNColorControl: color.choose(text) // picked (input), the picker closed (change)
        default: return false
        }
        return true
    }
    #endif
}

/// One entry of a form's entry list: a string, or a file input's file (`file` `.some(nil)`: none chosen, an empty file).
struct NNFormEntry {
    let name: String
    let value: String
    var file: NNPickedFile?? = nil

    init(_ name: String, _ value: String, file: NNPickedFile?? = nil) {
        self.name = name
        self.value = value
        self.file = file
    }

    /// For forms.js: `[name, value]`, a file `[name, {$file: {path, name, type, size, lastModified}}]` (path "": empty).
    var json: [Any] {
        guard let file else { return [name, value] }
        return [name, ["$file": file?.json ?? ["path": "", "name": "", "type": "application/octet-stream", "size": 0, "lastModified": 0]]]
    }

    /// The multipart part, as Chrome sends it.
    var part: NNMultipart.Part? {
        guard let file else { return NNMultipart.Part(name: name, text: value) }
        let bytes: Data
        do { bytes = try file.map { try Data(contentsOf: $0.url) } ?? Data() }
        catch { return nil }
        return NNMultipart.Part(name: name, data: bytes,
                                type: file?.type ?? "", filename: file?.name ?? "")
    }
}

extension NNFormControl {
    /// A string prop as HTML reads it (numbers too).
    static func string(_ value: NNValue?) -> String? {
        switch value {
        case .string(let s)?: return s
        case .number(let n)?: return FlightJSON.numberString(n)
        default: return nil
        }
    }

    static func number(_ value: NNValue?) -> Double? {
        value?.number ?? value?.string.flatMap(Double.init)
    }

    /// An integer prop (`maxLength`, `minLength`): a number or a string (`maxLength="4"` from JS without types), as
    /// Android's NNControl reads it.
    static func integer(_ value: NNValue?) -> Int? {
        number(value).flatMap { $0.isFinite && abs($0) < 1e9 ? Int($0) : nil }
    }
}

extension NNDocument {
    /// Dispatches `event` at `el`, then (bubbling) at its ancestors until one stops propagation.
    @discardableResult
    func dispatch(_ event: String, at el: NNElement, payload: [String: Any] = [:], bubbles: Bool = true) -> NNEventResult {
        if event == "input" || event == "change" { NNForms.valueEvent(event, at: el, in: self) } // Forms/NNFormStates
        var result: NNEventResult = []
        var e: NNElement? = el
        var shared = payload
        shared["$nnTarget"] = el.id // one event for the whole bubbling (NNDocument.click)
        // islands run a bubbling event's whole path on its first call; one that does not bubble has no serial: it runs at
        // its element alone (as `dispatchHere`'s toggle events)
        if bubbles { shared["$nnEvent"] = NNDocument.nextEventSerial() }
        while let cur = e, let delegate {
            let r = delegate.document(self, dispatch: event, to: cur, payload: shared)
            result.formUnion(r)
            if r.contains(.stopPropagation) || !bubbles { break }
            if r.contains(.preventDefault) { shared["$nnPrevented"] = true }
            e = cur.parent
        }
        return result
    }

    /// Chrome moves the compatibility mouse after touchend, before mousedown. Over/out bubble in full,
    /// enter/leave stop at the common ancestor. JS uses the opposite path for relatedTarget and React's
    /// enter/leave handlers (derived from over/out, including across island boundaries).
    private func moveTapMouse(to el: NNElement, payload: [String: Any]) {
        let previous = tapMouseTarget.flatMap { isConnected($0) ? $0 : nil }
        guard previous !== el else { return }
        tapMouseTarget = el
        let old = previous.map { Array(sequence(first: $0, next: \.parent)) } ?? []
        let new = Array(sequence(first: el, next: \.parent))
        var shared = 0
        while shared < min(old.count, new.count), old[old.count - 1 - shared] === new[new.count - 1 - shared] { shared += 1 }
        var mouse = payload
        if let previous {
            mouse["$nnRelatedPath"] = new.map(\.id)
            dispatch("mouseOut", at: previous, payload: mouse)
            for cur in old.dropLast(shared) { dispatch("mouseLeave", at: cur, payload: mouse, bubbles: false) }
            mouse["$nnRelatedPath"] = old.map(\.id)
        }
        dispatch("mouseOver", at: el, payload: mouse)
        for cur in new.dropLast(shared).reversed() { dispatch("mouseEnter", at: cur, payload: mouse, bubbles: false) }
    }

    /// The pointer and touch events of a touch on `el` (islands' handlers and DOM listeners, dom-element.js), as Chrome
    /// on Android reports a finger: over/enter/down + touchstart when it lands, moves (touchmove too once past the slop:
    /// `.drag`), up/out/leave + touchend when it lifts. When the page takes it for a scroll: cancel/out/leave (`.scroll`),
    /// then uncancelable touchmoves (`.panMove`) and touchend at the lift (`.panEnd`), no touchcancel; touchcancel only
    /// for a touch that is really gone (`.cancel`, `.panCancel`: a second finger, the system's gesture). A tap's end also
    /// sends the mouse compatibility events before the click (only boundary events when the pointerdown was prevented);
    /// `.tap` sends none and answers false (no click) when the touchstart or touchend was prevented; a touchmove answers
    /// false when prevented (NNDocumentView.keepsTouch). Enter and leave
    /// reach every element the finger entered or left, each its own target: outermost first for enter, innermost first
    /// for leave. Android: NNDocument.kt pointer (lockstep).
    @discardableResult
    func pointer(_ phase: NNPointerPhase, at el: NNElement, payload: [String: Any]) -> Bool {
        if phase == .tap {
            if touchPrevented { return false }
            moveTapMouse(to: el, payload: payload)
            if pointerDownPrevented { return true }
        }
        var payload = payload, moved = true
        if phase == .panMove || phase == .panEnd { payload["cancelable"] = false } // a scroll's: Chrome sends them uncancelable
        for name in phase.events {
            if name.hasSuffix("Enter") || name.hasSuffix("Leave") {
                var chain: [NNElement] = []
                var e: NNElement? = el
                while let cur = e { chain.append(cur); e = cur.parent }
                for cur in name.hasSuffix("Enter") ? chain.reversed() : chain { dispatch(name, at: cur, payload: payload, bubbles: false) }
            } else {
                let r = dispatch(name, at: el, payload: payload)
                if name == "pointerDown" { pointerDownPrevented = r.contains(.preventDefault); touchPrevented = false }
                if name == "touchStart" || name == "touchEnd", r.contains(.preventDefault) { touchPrevented = true }
                // A real button press ends editing before click, unless its
                // pointerdown or mousedown was prevented (Android NNDocument).
                if name == "mouseDown", !r.contains(.preventDefault), let field = focusedElement,
                   field.tag == "input" || field.tag == "textarea",
                   let button = el.closest({ $0.tag == "button" }), !NNForms.isDisabled(button) {
                    NNForms.control(field, in: self)?.blur()
                }
                if name == "touchMove", r.contains(.preventDefault) { moved = false }
            }
        }
        return moved
    }

    /// Turns element states on or off and restyles what depends on them.
    func setState(_ state: NNElementState, _ on: Bool, of el: NNElement) {
        let before = el.state
        if on { el.state.formUnion(state) } else { el.state.subtract(state) }
        guard el.state != before else { return }
        if el.rules?.dependency.contains(.state) != false { el.styleDirty = true }
        stateChanged(el, from: before) // `form:invalid .x`, `.peer:checked ~ .x`
        if styles.hasProps.contains("checked"), let parent = el.parent { // has-[:checked]:
            hasReadersChanged(above: parent, others: styles.relationHasOthersProps.contains("checked"))
        }
        setNeedsFlush()
    }

    /// The element with this `id` attribute.
    func element(withId id: String) -> NNElement? {
        func find(_ el: NNElement) -> NNElement? {
            if el.props["id"]?.string == id { return el }
            for c in el.children where !c.isText { if let hit = find(c) { return hit } }
            return nil
        }
        return root.flatMap(find)
    }

    /// The element with this `id` attribute for a script (`getElementById`, `querySelector("#…")`): one in a server row
    /// of a virtual list that is not built is built (NNDocument+Virtual revealServerRow), as it is in a browser's DOM.
    func scriptElement(withId id: String) -> NNElement? {
        element(withId: id) ?? revealServerRow(withID: id, parse: false)
    }
}

/// A touch's phase and the events it sends (NNDocument.pointer).
enum NNPointerPhase {
    case down, move, drag, up, cancel, tap
    /// The page took the touch for a scroll (Chrome: no touchcancel; the touch's events go on to the lift).
    case scroll, panMove, panEnd, panCancel
    var events: [String] {
        switch self {
        case .down: ["pointerOver", "pointerEnter", "pointerDown", "touchStart"]
        case .move: ["pointerMove"] // within the slop: Chrome sends no touchmove there
        case .drag: ["pointerMove", "touchMove"]
        case .up: ["pointerUp", "pointerOut", "pointerLeave", "touchEnd"]
        case .cancel: ["pointerCancel", "pointerOut", "pointerLeave", "touchCancel"]
        case .scroll: ["pointerCancel", "pointerOut", "pointerLeave"]
        case .panMove: ["touchMove"]
        case .panEnd: ["touchEnd"]
        case .panCancel: ["touchCancel"]
        case .tap: ["mouseMove", "mouseDown", "mouseUp"] // before the click
        }
    }
}

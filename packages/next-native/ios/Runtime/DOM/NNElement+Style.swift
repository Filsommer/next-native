// NNElement as seen by structural selectors (NNSelector): attributes from props, states from both interaction and
// props (`disabled`, `checked`), and a tree in which the native wrappers of client components and route segments do
// not exist (they have no counterpart in the web DOM, so `.space-y-2 > *` must see through an `nn-island`, and
// `body > main` through the `nn-segment` of the page that renders the `main`).

import Foundation

extension NNElement: NNStyleNode {
    static let wrapperTags: Set<String> = ["nn-island", "nn-slot", "nn-override", "nn-segment", "nn-vt", "nn-singleton", "nn-suspense"]

    public var styleTag: String { tag }

    public func hasClass(_ name: String) -> Bool { classList.contains(name) }

    public func styleAttribute(_ name: String) -> String? {
        if let v = attributeOverrides[name] { return v }
        if tag == "html", let v = Self.rootAttributes[name] { return v }
        if !Self.bodyAttributes.isEmpty, tag == "body", let v = Self.bodyAttributes[name] { return v }
        // data-* and aria-* keep booleans as strings, other boolean attributes are present or absent
        let stringsBooleans = name.hasPrefix("data-") || name.hasPrefix("aria-")
        switch props[name] ?? (stringsBooleans ? nil : Self.reactProps[name].flatMap({ props[$0] })) {
        case .string(let s)?: return s
        case .number(let n)?: return n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n)
        case .bool(let b)?: return stringsBooleans ? String(b) : b ? "" : nil
        // React writes a style attribute when the style object has a value (`div[style]`); its text is not kept
        case .object(let o)? where name == "style": return o.contains { $0.value != .null && $0.value != .undefined } ? "" : nil
        default: return nil
        }
    }

    /// The React props of the HTML attributes whose names differ (`[class~=x]`, `label[for]`, `[tabindex]`).
    static let reactProps: [String: String] = [
        "class": "className", "for": "htmlFor", "tabindex": "tabIndex", "readonly": "readOnly", "maxlength": "maxLength",
        "minlength": "minLength", "colspan": "colSpan", "rowspan": "rowSpan", "contenteditable": "contentEditable",
        "autocomplete": "autoComplete", "autofocus": "autoFocus", "autoplay": "autoPlay", "crossorigin": "crossOrigin",
        "datetime": "dateTime", "enctype": "encType", "enterkeyhint": "enterKeyHint", "formaction": "formAction",
        "formnovalidate": "formNoValidate", "hreflang": "hrefLang", "inputmode": "inputMode", "novalidate": "noValidate",
        "playsinline": "playsInline", "spellcheck": "spellCheck", "srcset": "srcSet", "accesskey": "accessKey",
        "allowfullscreen": "allowFullScreen", "accept-charset": "acceptCharset", "http-equiv": "httpEquiv",
        "popovertarget": "popoverTarget", "referrerpolicy": "referrerPolicy", "fetchpriority": "fetchPriority",
        "itemprop": "itemProp", "itemscope": "itemScope", "itemtype": "itemType",
    ]

    public var styleState: NNElementState {
        var s = state
        // a control inside a <fieldset disabled> is disabled too (HTML "actually disabled": NNForms.isDisabled)
        let disabled = props["disabled"]?.bool == true || (Self.fieldsetTags.contains(tag) && NNForms.isDisabled(self))
        if disabled { s.insert(.disabled) }
        if props["checked"]?.bool == true { s.insert(.checked) }
        // the form states the props decide (Selectors 4 §14; the value-driven ones are in `state`: Forms/NNFormStates)
        switch tag {
        case "input", "textarea":
            if !disabled { s.insert(.enabled) }
            if !isReadWrite(disabled) { s.insert(.readOnly) }
        case "button", "select", "option", "optgroup", "fieldset":
            if !disabled { s.insert(.enabled) }
            s.insert(.readOnly)
        case "progress":
            if props["value"] == nil { s.insert(.indeterminate) }
            s.insert(.readOnly)
        default: s.insert(.readOnly) // only editable text fields are `:read-write` (contenteditable is not edited natively)
        }
        return s
    }

    /// `:read-write`: a textarea, or an input whose type takes `readonly` (HTML §4.10.5.3: text-like, number, date and
    /// time types), neither read-only nor disabled (by itself or a disabled fieldset around it: `disabled`).
    private func isReadWrite(_ disabled: Bool) -> Bool {
        if disabled || props["readOnly"]?.bool == true { return false }
        return tag != "input" || !Self.notTextTypes.contains((props["type"]?.string ?? "").lowercased())
    }

    /// The elements a disabled fieldset disables (HTML §4.10.18.2).
    static let fieldsetTags: Set<String> = ["input", "textarea", "select", "button", "fieldset"]

    /// The input types `readonly` does not apply to (an unknown type is a text field).
    static let notTextTypes: Set<String> = ["checkbox", "radio", "file", "hidden", "range", "color", "submit", "reset", "button", "image"]

    public var styleParent: NNStyleNode? { styleParentElement }

    /// A web island's page's answers (NNWebIslandView `queries`): :has() and sibling relations see into its content.
    public var styleIslandQueries: [String: UInt8]? { islandQueries }

    /// `:dir()` agrees with the box's direction: dir=auto and <bdi> by their text (NNBidi.autoDirection; none: the parent's).
    public var styleDirection: String? {
        if autoDirection { return NNBidi.autoDirection(self) }
        switch styleAttribute("dir")?.lowercased() { case "rtl"?: return "rtl"; case "ltr"?: return "ltr"; default: return nil }
    }

    var styleParentElement: NNElement? {
        var p = parent
        while let cur = p, Self.wrapperTags.contains(cur.tag) { p = cur.parent }
        return p
    }

    public var styleChildren: [NNStyleNode] { styleChildElements }

    /// `:empty`: no child elements and no text (native wrappers count by their own children).
    public var styleIsEmpty: Bool {
        !children.contains { c in c.isText ? !(c.text ?? "").isEmpty : Self.wrapperTags.contains(c.tag) ? !c.styleIsEmpty : !c.isAbsentWebIsland }
    }

    /// A virtual list's row counts among all rows of the list, built or not.
    public var styleSiblingPosition: (index: Int, count: Int)? { listParent?.virtual?.position(of: self) }

    /// An nn-island or nn-slot around several rows (a client component's `.map` or fragment, server children passed to
    /// one): a list sees through it, as the web has no such element. One around a single element (a client component
    /// per row) is itself a row.
    var isMultiRowWrapper: Bool { Self.wrapperTags.contains(tag) && children.count(where: { !$0.isText }) != 1 }

    /// A wrapper row's element (a server child in its nn-slot holder and slot, a client component's root): what the
    /// row is, when rows are compared.
    var rowElement: NNElement {
        var e = self
        while Self.wrapperTags.contains(e.tag) {
            let elements = e.children.filter { !$0.isText }
            guard elements.count == 1 else { break }
            e = elements[0]
        }
        return e
    }

    /// The rows a list container lays out: its children, multi-row wrappers replaced by theirs.
    var listRows: [NNElement] {
        guard children.contains(where: \.isMultiRowWrapper) else { return children }
        var out: [NNElement] = []
        func collect(_ e: NNElement) { for c in e.children { if c.isMultiRowWrapper { collect(c) } else { out.append(c) } } }
        collect(self)
        return out
    }

    /// The element whose list this one would be a row of: its parent, through multi-row wrappers.
    var listParent: NNElement? {
        var p = parent
        while let cur = p, cur.isMultiRowWrapper { p = cur.parent }
        return p
    }

    var styleChildElements: [NNElement] {
        children.flatMap { c -> [NNElement] in c.isText || c.isAbsentWebIsland ? [] : Self.wrapperTags.contains(c.tag) ? c.styleChildElements : [c] }
    }
}

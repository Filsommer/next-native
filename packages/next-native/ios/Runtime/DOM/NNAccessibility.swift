// Accessibility semantics of the native DOM (SPEC §17): roles, names and states from the page's HTML and ARIA, as
// Chrome's and Safari's accessibility trees expose the same markup (HTML-AAM, accname 1.2, simplified), in document
// order. Nothing here runs until an assistive technology (VoiceOver, Switch Control, XCUITest) asks: the platform half
// (NNBoxView+Accessibility.swift) builds a box's nodes when its accessibility elements are read and keeps them until the
// document lays out again. The Kotlin twin is dom/NNAccessibility.kt (same roles, names, pieces and dump).

import UIKit

/// One node of the accessibility tree: an element with a role worth exposing, or a piece of a text box's text (plain
/// text, or an inline element such as a link inside a paragraph).
final class NNAXNode {
    /// ARIA role names as Chrome reports them (`link`, `button`, `heading`, `image`, `StaticText`, `list`…).
    let role: String
    var name = ""
    /// The element (nil for a piece of plain text).
    weak var element: NNElement?
    /// Where it is drawn: its box (`range` nil), or the characters `range` of that text box.
    weak var box: NNBox?
    var range: NSRange?
    var level = 0
    /// `true`, `false` or `mixed` for checkboxes, radios and switches.
    var checked: String?
    /// `true`, `false` or `mixed` for a toggle button (`aria-pressed`): Chrome's pressed state, a toggle on both platforms.
    var pressed: String?
    var selected = false
    var expanded: Bool?
    var disabled = false
    var required = false
    /// `aria-invalid` other than false (Chrome's invalid state: TalkBack's "invalid"; no public UIKit equivalent).
    var invalid = false
    var value: String?
    /// A slider's or spin button's range and position (aria-valuemin / -max / -now, an `<input type=range>`'s
    /// min / max / value): TalkBack's RangeInfo; VoiceOver reads `value`.
    var valueRange: (min: Double, max: Double, now: Double)?
    var description: String?
    /// UIKit has no required trait. Keep the author’s name, value and description intact.
    var hint: String? {
        guard required else { return description }
        return description.map { "Required. " + $0 } ?? "Required"
    }
    var identifier: String?
    var children: [NNAXNode] = []
    /// An item's place in its set (1-based) and the set's size: its place among the items of its list, listbox, menu,
    /// tablist or tree, a virtual list's row (Chrome on Android's; TalkBack's CollectionItemInfo); a set container's
    /// `setSize` is its items' count. 0: none. Set while the tree is built deep (NNAccessibility.setPositions).
    var posInSet = 0
    var setSize = 0
    /// A table's (grid's) rows and columns, a cell's row, row span, column and column span in it (HTML's table model,
    /// Chrome's DOM indices: TalkBack's CollectionInfo / CollectionItemInfo, UIAccessibilityContainerDataTable).
    var grid: (rows: Int, cols: Int)?
    var cell: (row: Int, rowSpan: Int, col: Int, colSpan: Int)?

    init(role: String, element: NNElement?) { self.role = role; self.element = element }

    /// A leaf the reader lands on (its content is its name), not a container of other nodes.
    var leaf = false

    /// `role "name" [states] #identifier`, children indented: the dump both runtimes print (automation `a11y`).
    func dump(_ depth: Int = 0, into out: inout [String]) {
        var line = String(repeating: "  ", count: depth) + role
        if !name.isEmpty { line += " \"" + name + "\"" }
        var states: [String] = []
        if level > 0 { states.append("level=\(level)") }
        if let checked { states.append("checked=" + checked) }
        if let pressed { states.append("pressed=" + pressed) }
        if selected { states.append("selected") }
        if let expanded { states.append("expanded=\(expanded)") }
        if disabled { states.append("disabled") }
        if required { states.append("required") }
        if invalid { states.append("invalid") }
        if let value, !value.isEmpty { states.append("value=\"" + value + "\"") }
        if let description, !description.isEmpty { states.append("description=\"" + description + "\"") }
        if posInSet > 0 { states.append("pos=\(posInSet)/\(setSize)") }
        if let grid { states.append("grid=\(grid.rows)x\(grid.cols)") }
        if let cell { states.append("cell=\(cell.row),\(cell.col)" + (cell.rowSpan > 1 || cell.colSpan > 1 ? " span=\(cell.rowSpan)x\(cell.colSpan)" : "")) }
        if !states.isEmpty { line += " [" + states.joined(separator: " ") + "]" }
        if let identifier, !identifier.isEmpty { line += " #" + identifier }
        out.append(line)
        for c in children { c.dump(depth + 1, into: &out) }
    }
}

enum NNAccessibility {
    /// Roles whose children are presentational (HTML-AAM / ARIA "children presentational"): one element, named from content.
    static let leafRoles: Set<String> = ["button", "image", "textbox", "searchbox", "checkbox", "radio", "switch", "combobox",
                                         "slider", "progressbar", "meter", "separator", "spinbutton", "img", "StaticText"]
    /// Roles named from their content when nothing else names them (accname 1.2 §4.3.2 step 2F, ARIA's "name from content").
    static let nameFromContent: Set<String> = ["button", "link", "heading", "checkbox", "radio", "switch", "tab", "menuitem",
                                               "menuitemcheckbox", "menuitemradio", "option", "cell", "gridcell", "columnheader",
                                               "rowheader", "tooltip", "treeitem", "StaticText", "term", "sectionhead"]
    /// Roles that are one element, named from their content, unless they hold interactive elements (Chrome's tree as
    /// a reader walks it); cells and other content-named roles stay containers of their content.
    static let oneElement: Set<String> = ["link", "heading", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "treeitem"]
    /// Interactive roles: a link or heading containing one of these is a container, not one element.
    static let interactiveRoles: Set<String> = ["link", "button", "textbox", "searchbox", "checkbox", "radio", "switch", "combobox",
                                                "slider", "spinbutton", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option"]
    /// Roles that group other nodes (lists, landmarks, dialogs…): containers with a role.
    static let containerRoles: Set<String> = ["list", "listitem", "navigation", "main", "banner", "contentinfo", "complementary",
                                              "region", "form", "search", "dialog", "alertdialog", "article", "tablist", "tabpanel",
                                              "menu", "menubar", "listbox", "group", "table", "row", "rowgroup", "radiogroup", "toolbar",
                                              "tree", "grid", "treegrid", "figure", "paragraph", "blockquote", "status", "alert", "definition",
                                              "LabelText", "generic", "document", "application", "feed", "note", "log", "timer",
                                              "marquee", "math", "directory", "term", "cell", "gridcell", "columnheader", "rowheader", "sectionhead",
                                              "sectionheader", "sectionfooter"]
    /// Landmarks (VoiceOver's rotor, `UIAccessibilityContainerType.landmark`).
    static let landmarkRoles: Set<String> = ["navigation", "main", "banner", "contentinfo", "complementary", "region", "form", "search"]
    /// Explicit `role` values the tree knows (others are ignored, as browsers ignore unknown tokens).
    private static let knownRoles: Set<String> = leafRoles.union(nameFromContent).union(interactiveRoles).union(containerRoles)
        .union(["none", "presentation", "heading", "link"]).subtracting(["StaticText", "LabelText", "sectionhead", "generic"])
    /// Elements that never render (and their content).
    private static let unrendered: Set<String> = ["head", "script", "style", "template", "title", "meta", "link", "noscript", "base",
                                                  "datalist", "param", "source", "track", "nn-head"]
    /// Inline elements that are pieces of their own in a text (a link in a paragraph); other inline elements (strong,
    /// code, label) are part of the text around them.
    static let inlineRoles: Set<String> = leafRoles.union(interactiveRoles).union(["heading"]).subtracting(["StaticText"])
    /// Live regions: their content announces itself and names nothing around it.
    static let liveRoles: Set<String> = ["status", "alert", "log", "marquee", "timer"]
    /// Text pieces: a list marker's characters (NNInlineContent.appendMarker) carry this element id.
    static let markerId = Int.min

    // MARK: - Roles

    /// The element's role: its first known `role` token, else its HTML element's implicit role (HTML-AAM); `generic`
    /// for elements without one; `none` for presentational ones (`alt=""`, `role="none"`).
    static func role(_ el: NNElement) -> String {
        if let explicit = el.props["role"]?.string {
            for token in explicit.split(separator: " ").map({ String($0).lowercased() }) where knownRoles.contains(token) {
                if token == "presentation" || token == "none" { return isFocusable(el) ? implicitRole(el) : "none" }
                return token == "img" ? "image" : token
            }
        }
        return implicitRole(el)
    }

    private static func implicitRole(_ el: NNElement) -> String {
        let p = el.props
        switch el.tag {
        case "a", "area": return p["href"] != nil ? "link" : "generic"
        case "button", "summary": return "button"
        case "h1", "h2", "h3", "h4", "h5", "h6": return "heading"
        case "img":
            if p["alt"]?.string == "", p["aria-label"] == nil, p["aria-labelledby"] == nil, p["title"] == nil { return "none" }
            return "image"
        case "svg":
            // an inline svg is an image when it is named (aria-label, <title>), as Chrome; otherwise a drawing nobody reads
            return p["aria-label"] != nil || p["aria-labelledby"] != nil || svgTitle(el) != nil ? "image" : "none"
        case "input":
            switch NNFormControl.inputType(el) {
            case "button", "submit", "reset", "image": return "button"
            case "checkbox": return "checkbox"
            case "radio": return "radio"
            case "range": return "slider"
            case "number": return "spinbutton"
            case "search": return "searchbox"
            case "file": return "button" // Chrome's and Safari's "Choose File" button
            case "hidden": return "none"
            default: return "textbox"
            }
        case "textarea": return "textbox"
        case "select": return p["multiple"] != nil || (p["size"]?.number ?? 0) > 1 ? "listbox" : "combobox"
        case "option": return "option"
        case "ul", "ol", "menu": return "list"
        case "li": return "listitem"
        case "nav": return "navigation"
        case "main": return "main"
        case "aside": return "complementary"
        case "header", "footer":
            // banner / contentinfo unless inside sectioning content (HTML-AAM)
            let sectioned = el.parent?.closest { ["article", "aside", "main", "nav", "section"].contains($0.tag) } != nil
            return sectioned ? el.tag == "header" ? "sectionheader" : "sectionfooter" : el.tag == "header" ? "banner" : "contentinfo"
        case "section": return hasOwnName(el) ? "region" : "generic"
        case "form": return "form" // Chrome exposes every form (a landmark only when named)
        case "search": return "search"
        case "article": return "article"
        case "dialog": return "dialog"
        case "p": return "paragraph"
        case "label": return "LabelText"
        case "hr": return "separator"
        case "table": return "table"
        case "tr": return "row"
        case "td": return "cell"
        case "th": return headerRole(el)
        case "thead", "tbody", "tfoot": return "rowgroup"
        case "figure": return "figure"
        case "blockquote": return "blockquote"
        case "details", "fieldset", "optgroup": return "group"
        case "progress": return "progressbar"
        case "meter": return "meter"
        case "output": return "status"
        case "dl": return "list"
        case "dt": return "term"
        case "dd": return "definition"
        default: return "generic"
        }
    }

    /// A `<th>`'s role (Blink's DetermineTableCellRole): its scope, else a row header when a non-empty `<td>` is beside
    /// it or at either end of its row (or next to an end: the corner cell), a column header otherwise.
    private static func headerRole(_ th: NNElement) -> String {
        let scope = th.props["scope"]?.string?.lowercased()
        if scope == "row" || scope == "rowgroup" { return "rowheader" }
        if scope == "col" || scope == "colgroup" { return "columnheader" }
        guard let row = th.parent else { return "columnheader" }
        let cells = row.children.filter { !$0.isText }
        guard let i = cells.firstIndex(where: { $0 === th }), cells.count > 1 else { return "columnheader" }
        func td(_ k: Int) -> Bool { k >= 0 && k < cells.count && cells[k].tag == "td" && !cells[k].children.isEmpty }
        func isTh(_ k: Int) -> Bool { k >= 0 && k < cells.count && cells[k].tag == "th" }
        if isTh(i - 1) && isTh(i + 1) { return "columnheader" }
        if td(i - 1) || td(i + 1) { return "rowheader" }
        let n = cells.count
        return row.tag == "tr" && (td(0) || td(n - 1) || td(1) || td(n - 2)) ? "rowheader" : "columnheader"
    }

    private static func hasOwnName(_ el: NNElement) -> Bool {
        nonEmpty(el.props["aria-label"]?.string) != nil || el.props["aria-labelledby"] != nil || nonEmpty(el.props["title"]?.string) != nil
    }

    private static func svgTitle(_ el: NNElement) -> String? {
        el.children.first { $0.tag == "title" }.map { collapse($0.textContent) }.flatMap(nonEmpty)
    }

    static func isFocusable(_ el: NNElement) -> Bool {
        if let t = el.props["tabIndex"]?.number ?? el.props["tabIndex"]?.string.flatMap(Double.init) { return t >= 0 }
        switch el.tag {
        case "a": return el.href != nil
        case "button", "select", "textarea", "summary": return true
        case "input": return NNFormControl.inputType(el) != "hidden"
        default: return false
        }
    }

    // MARK: - Hidden

    /// Not in the accessibility tree: not rendered (`display: none`, `hidden`, unrendered elements), `aria-hidden`,
    /// `visibility: hidden`, or `inert`.
    static func isExcluded(_ el: NNElement) -> Bool {
        if el.isText { return false }
        if unrendered.contains(el.tag) || el.isHidden { return true }
        if isTrue(el.props["aria-hidden"]) || el.props["inert"].map({ $0.bool != false }) == true { return true }
        guard let s = el.style else { return false }
        if s.display == "none" { return true }
        if let v = s[.visibility].keyword, v == "hidden" || v == "collapse" { return true }
        return false
    }

    static func isTrue(_ v: NNValue?) -> Bool { v?.bool ?? (v?.string.map { $0 != "false" } ?? false) }

    // MARK: - Nodes

    /// The node of an element (role, name and states; no children).
    static func node(_ el: NNElement, role r: String? = nil, in document: NNDocument) -> NNAXNode {
        let role = r ?? role(el)
        let n = NNAXNode(role: role, element: el)
        let p = el.props
        n.name = name(el, role: role, in: document)
        if role == "heading" {
            if let l = p["aria-level"]?.number ?? p["aria-level"]?.string.flatMap(Double.init), l >= 1 { n.level = l.saturatingInt32 } // (aria-level="1e20": Kotlin's toInt)
            else if el.tag.count == 2, el.tag.first == "h", let l = Int(el.tag.dropFirst()) { n.level = l }
            else { n.level = 2 }
        }
        if ["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"].contains(role) {
            if let a = p["aria-checked"] { n.checked = a.string == "mixed" ? "mixed" : isTrue(a) ? "true" : "false" }
            else if el.tag == "input" {
                let c = NNForms.control(el, in: document) // an indeterminate checkbox is mixed (HTML-AAM; Chrome, Safari)
                n.checked = role == "checkbox" && c?.indeterminate == true ? "mixed" : (c?.checked ?? isTrue(p["checked"] ?? p["defaultChecked"])) ? "true" : "false"
            }
            else { n.checked = "false" }
        }
        if role == "button", let a = p["aria-pressed"], a.string != "undefined", a.string != "" {
            n.pressed = a.string == "mixed" ? "mixed" : isTrue(a) ? "true" : "false"
        }
        if isTrue(p["aria-selected"]) || isTrue(p["aria-current"]) || (el.tag == "option" && isTrue(p["selected"])) { n.selected = true }
        if let e = p["aria-expanded"] { n.expanded = isTrue(e) }
        else if el.tag == "summary", let details = el.parent, details.tag == "details" { n.expanded = isTrue(details.props["open"]) }
        n.disabled = isTrue(p["aria-disabled"]) || (["button", "input", "select", "textarea", "fieldset", "option", "optgroup"].contains(el.tag) && NNForms.isDisabled(el))
        n.required = isTrue(p["aria-required"]) || (["input", "select", "textarea"].contains(el.tag) && p["required"].map { $0.bool != false } == true)
        if let a = p["aria-invalid"] { n.invalid = a.bool ?? (a.string.map { $0 != "false" && $0 != "" } ?? false) }
        n.value = value(el, role: role, in: document)
        if role == "slider" || role == "spinbutton" { n.valueRange = valueRange(el, role: role, in: document) }
        n.description = description(el, name: n.name, in: document)
        n.identifier = p["data-testid"]?.string ?? p["id"]?.string
        return n
    }

    static func value(_ el: NNElement, role: String, in document: NNDocument) -> String? {
        if let v = el.props["aria-valuetext"]?.string ?? el.props["aria-valuenow"].flatMap({ $0.string ?? $0.number.map(format) }) { return v }
        if el.tag == "input", NNFormControl.inputType(el) == "file" { // Chrome: the first file's name, else "No file chosen"
            let v = NNForms.control(el, in: document)?.value ?? ""
            return v.isEmpty ? "No file chosen" : String(v.split(separator: "\\").last ?? "")
        }
        switch role {
        case "combobox" where !["input", "select", "textarea"].contains(el.tag): // its shown text (Chrome, Safari)
            return nonEmpty(collapse(content(el, in: document)))
        case "textbox", "searchbox", "spinbutton", "combobox", "slider":
            return controlValue(el, in: document)
        case "progressbar", "meter":
            return el.props["value"].flatMap { $0.string ?? $0.number.map(format) }
        default: return nil
        }
    }

    /// aria-valuemin / -max / -now, else an `<input>`'s min / max / value; a slider's defaults are ARIA's and HTML's
    /// (0, 100, the middle); nil without a range or a current value (a spin button without min and max).
    private static func valueRange(_ el: NNElement, role: String, in document: NNDocument) -> (min: Double, max: Double, now: Double)? {
        func num(_ k: String) -> Double? { el.props[k].flatMap { $0.number ?? $0.string.flatMap { Double($0.trimmingCharacters(in: .whitespaces)) } } }
        let input = el.tag == "input", slider = role == "slider"
        guard let lo = num("aria-valuemin") ?? (input ? num("min") : nil) ?? (slider ? 0 : nil),
              let hi = num("aria-valuemax") ?? (input ? num("max") : nil) ?? (slider ? 100 : nil) else { return nil }
        let now = num("aria-valuenow") ?? (input ? NNForms.control(el, in: document).flatMap { Double($0.value) } : slider ? lo + (hi - lo) / 2 : nil)
        return now.map { (lo, max(lo, hi), $0) }
    }

    private static func description(_ el: NNElement, name: String, in document: NNDocument) -> String? {
        if let ids = el.props["aria-describedby"]?.string {
            let text = collapse(ids.split(separator: " ").compactMap { id in element(String(id), from: el, in: document).map { textAlternative($0, in: document, referenced: true) } }.joined(separator: " "))
            if !text.isEmpty { return text }
        }
        if let d = nonEmpty(el.props["aria-description"]?.string) { return d }
        if let t = nonEmpty(el.props["title"]?.string), t != name { return t }
        return nil
    }

    // MARK: - Names (accname 1.2, simplified)

    /// The name an author gave: aria-labelledby's text, else a non-empty aria-label (accname steps 2B, 2C).
    private static func authorName(_ el: NNElement, in document: NNDocument) -> String? {
        if let ids = el.props["aria-labelledby"]?.string {
            let text = collapse(ids.split(separator: " ").compactMap { id in element(String(id), from: el, in: document).map { textAlternative($0, in: document, referenced: true) } }.joined(separator: " "))
            if !text.isEmpty { return text }
        }
        return nonEmpty(el.props["aria-label"]?.string.map(collapse))
    }

    /// The accessible name: aria-labelledby, aria-label, the host language's label (label, alt, value, legend, caption,
    /// an svg's <title>), the content for roles named from it, then `title` (and a field's placeholder).
    static func name(_ el: NNElement, role: String, in document: NNDocument) -> String {
        let p = el.props
        if let own = authorName(el, in: document) { return own }
        if let native = nativeName(el, in: document) { return native }
        if nameFromContent.contains(role) || (role == "generic" && el.tag == "a") {
            let text = collapse(content(el, in: document))
            if !text.isEmpty { return text }
        }
        if let title = nonEmpty(p["title"]?.string.map(collapse)) { return title }
        if ["textbox", "searchbox", "combobox", "spinbutton"].contains(role), let ph = nonEmpty(p["placeholder"]?.string.map(collapse)) { return ph }
        return ""
    }

    private static func nativeName(_ el: NNElement, in document: NNDocument) -> String? {
        let p = el.props
        // a Base UI Checkbox / Switch / Radio shim root (`$nnLabelable`, a <span>) stands in for Base UI's hidden <input>,
        // whose <label> Base UI ties to the root with aria-labelledby (Chrome names it so): its labels name it (halo-a11y)
        if p["$nnLabelable"] != nil {
            return nonEmpty(labels(of: el, in: document).map { collapse(textAlternative($0, in: document, referenced: false, skipping: el)) }.filter { !$0.isEmpty }.joined(separator: " "))
        }
        switch el.tag {
        case "input", "select", "textarea", "button", "meter", "output", "progress":
            // (HTML's labelable elements: a `<label for>` names a Radix / shadcn checkbox, a <button role=checkbox>)
            let type = NNFormControl.inputType(el)
            if el.tag == "input", ["button", "submit", "reset"].contains(type) {
                return nonEmpty(p["value"]?.string) ?? (type == "submit" ? "Submit" : type == "reset" ? "Reset" : nil)
            }
            if el.tag == "input", type == "image" { return nonEmpty(p["alt"]?.string) ?? "Submit" }
            let labels = self.labels(of: el, in: document).map { collapse(textAlternative($0, in: document, referenced: false, skipping: el)) }
            return nonEmpty(labels.filter { !$0.isEmpty }.joined(separator: " ")) ?? (el.tag == "input" && type == "file" ? (p["multiple"]?.bool == true ? "Choose files" : "Choose File") : nil)
        case "img", "area": return nonEmpty(p["alt"]?.string.map(collapse))
        case "svg": return svgTitle(el)
        case "fieldset": return el.children.first { $0.tag == "legend" }.map { collapse(textAlternative($0, in: document, referenced: false)) }.flatMap(nonEmpty)
        case "figure": return el.children.first { $0.tag == "figcaption" }.map { collapse(textAlternative($0, in: document, referenced: false)) }.flatMap(nonEmpty)
        case "table": return el.children.first { $0.tag == "caption" }.map { collapse(textAlternative($0, in: document, referenced: false)) }.flatMap(nonEmpty)
        default: return nil
        }
    }

    /// The `<label>`s of a form field: those whose `htmlFor` is its id, and the label it is inside when it is that
    /// label's first labelable descendant (HTML: a `<label>` without `for` labels only that one).
    static func labels(of el: NNElement, in document: NNDocument) -> [NNElement] {
        var out: [NNElement] = []
        if let id = el.props["id"]?.string, let root = rootElement(el) {
            func walk(_ e: NNElement) {
                if e.tag == "label", e.props["htmlFor"]?.string == id { out.append(e) }
                for c in e.children where !c.isText { walk(c) }
            }
            walk(root)
        }
        if let wrapping = el.parent?.closest({ $0.tag == "label" }), !out.contains(where: { $0 === wrapping }) {
            if wrapping.props["htmlFor"] == nil ? firstLabelable(in: wrapping) === el : wrapping.props["htmlFor"]?.string == el.props["id"]?.string {
                out.append(wrapping)
            }
        }
        return out
    }

    /// A label's first labelable descendant in tree order (HTML: button, input but hidden, meter, output, progress,
    /// select, textarea; and a Base UI control shim root, `$nnLabelable`, as NNForms' label activation counts it).
    private static func firstLabelable(in el: NNElement) -> NNElement? {
        for c in el.children where !c.isText {
            if ["button", "meter", "output", "progress", "select", "textarea"].contains(c.tag)
                || (c.tag == "input" && NNFormControl.inputType(c) != "hidden") || c.props["$nnLabelable"] != nil { return c }
            if let f = firstLabelable(in: c) { return f }
        }
        return nil
    }

    /// The text alternative of a node referenced or walked as content (accname steps 2B–2I).
    static func textAlternative(_ el: NNElement, in document: NNDocument, referenced: Bool, skipping: NNElement? = nil) -> String {
        if el.isText { return el.text ?? "" }
        if el === skipping { return "" } // the labelled element in its label's text: left out (Chrome: <label>Wrap <button>Go</button></label> = "Wrap")
        if !referenced, isExcluded(el) { return "" }
        if let label = nonEmpty(el.props["aria-label"]?.string) { return label }
        switch el.tag {
        case "img", "area": return el.props["alt"]?.string ?? el.props["title"]?.string ?? ""
        case "svg": return svgTitle(el) ?? ""
        case "input", "select", "textarea":
            let type = NNFormControl.inputType(el)
            if el.tag == "input", ["button", "submit", "reset"].contains(type) { return nativeName(el, in: document) ?? "" }
            if el.tag == "input", type == "checkbox" || type == "radio" { return "" }
            return controlValue(el, in: document) ?? ""
        default: break
        }
        return content(el, in: document, skipping: skipping)
    }

    /// Name from content: the children's text alternatives; block-level children are set apart by spaces, as Blink does.
    static func content(_ el: NNElement, in document: NNDocument, skipping: NNElement? = nil) -> String {
        var out = ""
        for c in el.flowChildren {
            if c.isText { out += c.text ?? ""; continue }
            if c.isPseudo { out += generatedText(c); continue }
            if c.tag == "br" { out += " "; continue } // a line break (Chrome: "Budget<br>Add" is "Budget Add")
            // live regions (an sr-only <output>) are not part of a name, as in Chrome
            guard !isExcluded(c), !liveRoles.contains(role(c)) else { continue }
            let text = textAlternative(c, in: document, referenced: false, skipping: skipping)
            let display = c.style?.display ?? "inline"
            let inline = display == "inline" || display == "contents" || display.hasPrefix("inline") || display == "ruby"
            let positioned = c.style.flatMap { $0[.position].keyword }.map { $0 == "absolute" || $0 == "fixed" } ?? false
            out += inline && !positioned ? text : " " + text + " "
        }
        return out
    }

    /// The text a ::before / ::after box generates (its `content` strings).
    private static func generatedText(_ pseudo: NNElement) -> String {
        pseudo.children.filter(\.isText).compactMap(\.text).joined()
    }

    /// The element with id `id` in the document.
    static func element(_ id: String, from el: NNElement, in document: NNDocument) -> NNElement? { document.element(withId: id) }

    /// What a field shows: its text, a select's chosen option's label.
    private static func controlValue(_ el: NNElement, in document: NNDocument) -> String? {
        guard let c = NNForms.control(el, in: document) else { return el.props["value"]?.string ?? el.props["defaultValue"]?.string }
        guard el.tag == "select" else { return c.value }
        func options(_ e: NNElement) -> [NNElement] { e.children.flatMap { $0.tag == "option" ? [$0] : $0.tag == "optgroup" ? options($0) : [] } }
        let chosen = options(el).first { ($0.props["value"]?.string ?? collapse($0.textContent)) == c.value }
        return chosen.map { collapse($0.textContent) } ?? c.value
    }

    private static func format(_ v: Double) -> String { v == v.rounded() && abs(v) < 1e15 ? String(Int(v)) : String(v) }

    private static func rootElement(_ el: NNElement) -> NNElement? {
        var e = el
        while let p = e.parent { e = p }
        return e
    }

    static func collapse(_ s: String) -> String {
        s.split(whereSeparator: { $0.isWhitespace || $0 == "\u{200B}" || $0 == "\u{2060}" || $0 == "\u{FFFC}" }).joined(separator: " ")
    }

    static func nonEmpty(_ s: String?) -> String? {
        guard let s, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return s
    }

    // MARK: - The tree

    /// The accessibility children of an element, in document order: its children's nodes (generic elements without an
    /// identifier pass theirs through), and for text the pieces of its text boxes (plain text, inline elements).
    static func children(of el: NNElement, deep: Bool = true, in document: NNDocument) -> [NNAXNode] {
        var out: [NNAXNode] = []
        if let box = el.box, box.kind == .text, !box.isAnonymous {
            pieces(of: box, owner: el, deep: deep, in: document, into: &out)
            outOfFlow(el, deep: deep, in: document, into: &out)
            return labelled(el, out, in: document)
        }
        // the anonymous text boxes of the nearest box: which holds each inline child
        var context = el
        while context.box == nil, let p = context.parent { context = p }
        var runs: [ObjectIdentifier: NNBox] = [:]
        for b in context.box?.items ?? [] where b.isAnonymous && b.kind == .text { for id in b.runNodes { runs[id] = b } }
        var done = Set<ObjectIdentifier>()
        walk(el, runs: runs, items: context.box?.items ?? [], done: &done, deep: deep, in: document, into: &out)
        return labelled(el, out, in: document)
    }

    /// The out-of-flow children of a text box's element (absolutely positioned or fixed, floated: a search field's clear
    /// button over its input), which its text runs do not hold, after its pieces; inline elements without a box of their
    /// own are looked into.
    private static func outOfFlow(_ el: NNElement, deep: Bool, in document: NNDocument, into out: inout [NNAXNode]) {
        for c in el.flowChildren where !c.isText && !c.isPseudo && !isExcluded(c) && !NNFocus.outsideModal(c, in: document) {
            guard c.box != nil else { outOfFlow(c, deep: deep, in: document, into: &out); continue }
            if isOutOfFlow(c) { add(c, deep: deep, in: document, into: &out) }
        }
    }

    /// Absolutely positioned, fixed or floated, with a box of its own.
    private static func isOutOfFlow(_ el: NNElement) -> Bool {
        guard let b = el.box, !b.isAnonymous else { return false }
        let position = el.style?[.position].keyword
        return b.floatSide != nil || position == "absolute" || position == "fixed"
    }

    /// A label of a checkbox or radio button (wrapping it, or `for` it) that named it is that control: its text is not
    /// read again (Chrome ignores such labels; a label of a text field stays).
    private static func labelled(_ el: NNElement, _ nodes: [NNAXNode], in document: NNDocument) -> [NNAXNode] {
        guard wrapsToggle(el, in: document) else { return nodes }
        return nodes.filter { $0.role != "StaticText" }
    }

    /// Chromium's IsRedundantLabel: the label's control (its `for` target, else its first labelable descendant) is a
    /// checkbox or radio (or a Base UI shim root standing in for one) that is rendered (a box, not hidden or
    /// `visibility: hidden`) and takes its name from its labels (no aria-labelledby or aria-label name of its own).
    /// Otherwise the label's text is the only place it is read (Chrome 158: halo-a11y-fix's cases.html).
    static func wrapsToggle(_ el: NNElement, in document: NNDocument) -> Bool {
        guard el.tag == "label", let control = control(of: el), isToggle(control) else { return false }
        return control.box != nil && !isExcluded(control) && authorName(control, in: document) == nil
    }

    /// A label's labeled control (HTML): its `for` element, else its first labelable descendant.
    private static func control(of label: NNElement) -> NNElement? {
        guard let id = label.props["htmlFor"]?.string else { return firstLabelable(in: label) }
        guard let root = rootElement(label) else { return nil }
        func byId(_ e: NNElement) -> NNElement? {
            if e.props["id"]?.string == id { return e }
            for c in e.children where !c.isText { if let f = byId(c) { return f } }
            return nil
        }
        return byId(root)
    }

    /// A checkbox or radio input, or a Base UI Checkbox / Switch / Radio shim root (`$nnLabelable`) standing in for one.
    private static func isToggle(_ c: NNElement) -> Bool {
        (c.tag == "input" && ["checkbox", "radio"].contains(NNFormControl.inputType(c))) || c.props["$nnLabelable"] != nil
    }

    private static func walk(_ el: NNElement, runs: [ObjectIdentifier: NNBox], items: [NNBox], done: inout Set<ObjectIdentifier>, deep: Bool, in document: NNDocument, into out: inout [NNAXNode]) {
        for c in el.flowChildren {
            // the page behind an open modal (DOM/NNFocus), text runs included (an inline button beside the dialog)
            if !c.isText, NNFocus.outsideModal(c, in: document) { continue }
            // an inline split around its blocks (NNDocument.splitPieces): its parts' texts and its blocks, in their order
            // among the container's items, under its own node when it has a role (a link wrapping a card)
            // (with a role: its parts' text in a text box it shares with other content is left to that box, where it is
            // not read again: `pieces`)
            if !c.isText, document.isSplit(c), let blocks = c.split?.pieces {
                let r = role(c), generic = r == "generic" || r == "none"
                var kids: [NNAXNode] = []
                for b in items {
                    if b.isAnonymous, b.runNodes.contains(ObjectIdentifier(c)) {
                        if generic, done.insert(ObjectIdentifier(b)).inserted, let owner = b.owner { pieces(of: b, owner: owner, deep: deep, in: document, into: &kids) }
                    } else if !b.isAnonymous, let o = b.owner, blocks.contains(where: { $0 === o }) { add(o, deep: deep, in: document, into: &kids) }
                }
                if generic { out += kids; continue }
                let n = node(c, role: r, in: document)
                if isLeaf(r, c) { n.leaf = true } else { n.children = kids }
                out.append(n)
                continue
            }
            // an out-of-flow box among inline content (an absolutely positioned clear button beside a field): its own node,
            // the run that lists it holds none of its text
            if !c.isText, isOutOfFlow(c), !isExcluded(c) { add(c, deep: deep, in: document, into: &out); continue }
            if let run = runs[ObjectIdentifier(c)] {
                if done.insert(ObjectIdentifier(run)).inserted, let owner = run.owner { pieces(of: run, owner: owner, deep: deep, in: document, into: &out) }
                continue
            }
            if c.isText { continue } // white space between blocks (no box)
            guard !isExcluded(c) else { continue }
            if c.box == nil, c.style?.display == "contents" || c.style == nil {
                // display: contents (islands, slots): its children are its parent's, its role still counts
                let r = role(c)
                if r == "generic" || r == "none" { walk(c, runs: runs, items: items, done: &done, deep: deep, in: document, into: &out); continue }
                let n = node(c, role: r, in: document)
                if isLeaf(r, c) { n.leaf = true }
                else { walk(c, runs: runs, items: items, done: &done, deep: deep, in: document, into: &n.children); setPositions(n) }
                out.append(n)
                continue
            }
            add(c, deep: deep, in: document, into: &out)
        }
    }

    /// The node of an element (or its children's nodes, for a generic element). `deep`: with the children of nodes that
    /// have a box of their own (the dump); without, a box view builds its own children when asked (NNBoxView+Accessibility).
    /// overflow-x / -y auto or scroll (not hidden: only scripts scroll it).
    private static func userScrolls(_ el: NNElement) -> Bool {
        guard el.box != nil, let s = el.style else { return false }
        let x: String? = s[.overflowX].keyword, y: String? = s[.overflowY].keyword
        return x == "auto" || x == "scroll" || y == "auto" || y == "scroll"
    }

    static func add(_ el: NNElement, deep: Bool = true, in document: NNDocument, into out: inout [NNAXNode]) {
        let r = role(el)
        let n = node(el, role: r, in: document)
        n.box = el.box
        // kept: a generic element with an identifier (UI tests find it), one hosting a native view (a web island), a
        // user-scrollable box (Chrome keeps scroll containers: TalkBack's scroll actions, VoiceOver's scroll view)
        if r == "none" || (r == "generic" && n.identifier == nil && el.box?.hostedView == nil && !userScrolls(el)) || (r == "LabelText" && wrapsToggle(el, in: document)) {
            out += children(of: el, deep: deep, in: document)
            return
        }
        // a link, heading, tab or option named from its content is one element unless it holds interactive ones
        if isLeaf(r, el) {
            n.leaf = true
        } else if deep || el.box == nil {
            n.children = children(of: el, deep: deep, in: document)
            setPositions(n)
        }
        out.append(n)
    }

    // MARK: - Sets and tables

    /// The item role of each set container (Chrome's Android collections: list, listbox, menu, menubar, tablist, tree).
    static let setItems: [String: Set<String>] = ["list": ["listitem"], "listbox": ["option"], "tablist": ["tab"], "tree": ["treeitem"],
                                                  "menu": ["menuitem", "menuitemcheckbox", "menuitemradio"],
                                                  "menubar": ["menuitem", "menuitemcheckbox", "menuitemradio"]]
    static let tableRoles: Set<String> = ["table", "grid", "treegrid"]
    static let cellRoles: Set<String> = ["cell", "gridcell", "columnheader", "rowheader"]

    /// A container's items: their places and the set's size as Chrome on Android hands them to TalkBack (the items'
    /// DOM places: aria-posinset / -setsize are not read; a virtual list's own row count, Chrome's DOM having every
    /// row); a table's grid. On the node's children as built (`deep`).
    static func setPositions(_ n: NNAXNode) {
        if tableRoles.contains(n.role) { layOutGrid(n); return }
        guard let roles = setItems[n.role] else { return }
        // items in groups and wrappers count with the set (Chrome's places: Radix Select, cmdk, menus); a tree's
        // groups hold the next level's items
        var items: [NNAXNode] = []
        func collect(_ p: NNAXNode) {
            for c in p.children {
                if roles.contains(c.role) { items.append(c) } else if c.role == "generic" || c.role == "none" || c.role == "group" && n.role != "tree" { collect(c) }
            }
        }
        collect(n)
        let places = virtualPlaces(n, items)
        n.setSize = places?.count ?? items.count
        for (i, item) in items.enumerated() { item.posInSet = (places?.indices[i] ?? i) + 1; item.setSize = n.setSize }
    }

    private static func virtualPlaces(_ n: NNAXNode, _ items: [NNAXNode]) -> (indices: [Int], count: Int)? {
        // A server list has only its built window. A transparent wrapper with one
        // child still represents a single item. Never assign one place to two siblings.
        guard let virtual = n.element?.virtual else { return nil }
        var indices: [Int] = []
        indices.reserveCapacity(items.count)
        for item in items {
            guard var row = item.element else { return nil }
            while row.parent !== n.element {
                guard let parent = row.parent, parent.children.count == 1 else { return nil }
                row = parent
            }
            guard let i = virtual.position(of: row)?.index else { return nil }
            indices.append(i)
        }
        return (indices, virtual.rowCount)
    }

    /// HTML's table model over a table's nodes: its rows (in row groups, not in nested tables; the first `<thead>`'s
    /// first, the first `<tfoot>`'s last, as the table layout draws them) and their cells, each placed at the first
    /// column its row's earlier cells and the rows above's row spans leave free. No grid without columns.
    static func layOutGrid(_ table: NNAXNode) {
        func span(_ el: NNElement?, _ keys: [String]) -> Int {
            for k in keys { if let v = el?.props[k].flatMap({ $0.number ?? $0.string.flatMap(Double.init) }), v >= 1 { return min(Int(v), 1000) } }
            return 1
        }
        var taken: [Int: Int] = [:] // column → the last row its cell above spans
        var cols = 0
        func place(_ row: NNAXNode, _ r: Int) {
            var c = 0
            func cells(_ n: NNAXNode) {
                for k in n.children {
                    guard cellRoles.contains(k.role) else { if !tableRoles.contains(k.role) && k.role != "row" { cells(k) }; continue }
                    while (taken[c] ?? -1) >= r { c += 1 }
                    let rs = span(k.element, ["rowSpan", "rowspan", "aria-rowspan"]), cs = span(k.element, ["colSpan", "colspan", "aria-colspan"])
                    k.cell = (r, rs, c, cs)
                    for x in c..<(c + cs) { taken[x] = r + rs - 1 }
                    c += cs
                    cols = max(cols, c)
                }
            }
            cells(row)
        }
        let head = table.children.first { $0.element?.tag == "thead" }
        let foot = table.children.first { $0.element?.tag == "tfoot" }
        var rows = 0
        func collect(_ n: NNAXNode) {
            if n !== table && (tableRoles.contains(n.role) || cellRoles.contains(n.role)) { return }
            if n.role == "row" { place(n, rows); rows += 1; return }
            // Reserve the entire row group (even if it is offscreen), but read
            // only the rows already built. The next group starts after the last row.
            if n.element?.virtual?.buildsChildren == true, n === table || n.role == "rowgroup",
               n.children.allSatisfy({ $0.role == "row" }), let places = virtualPlaces(n, n.children) {
                for (i, child) in n.children.enumerated() { place(child, rows + places.indices[i]) }
                rows += places.count
                return
            }
            for child in n.children where n !== table || child !== head && child !== foot { collect(child) }
        }
        if let head { collect(head) }
        collect(table)
        if let foot { collect(foot) }
        table.grid = cols > 0 ? (rows, cols) : nil
    }

    /// One element named from its content: a leaf role, or a link, heading, tab or option without interactive content. A
    /// button holding interactive elements (a clickable card with its own buttons) is a container, as Chrome's tree
    /// keeps the inner buttons (Android: a node with focusable children is no leaf); a lone button stays one element.
    static func isLeaf(_ r: String, _ el: NNElement) -> Bool {
        if r == "button" { return !hasInteractiveDescendant(el) }
        return leafRoles.contains(r) || (oneElement.contains(r) && !hasInteractiveDescendant(el))
    }

    /// A button or link holding interactive elements (no leaf) that its content does not name: the author named it
    /// (aria-label, aria-labelledby) or it has no content beside its controls (a photo tile with a ♥ button). It is an
    /// element of its own, its other content folded into it (iOS: an element before its controls; Android: the node's
    /// content description), as Chrome's node keeps the name. Android: namedContainer.
    static func namedContainer(_ el: NNElement, role r: String) -> Bool {
        guard interactiveRoles.contains(r), !isLeaf(r, el) else { return false }
        return nonEmpty(el.props["aria-label"]?.string) != nil || nonEmpty(el.props["aria-labelledby"]?.string) != nil || !hasOwnContent(el)
    }

    /// Text or an image outside the element's interactive descendants.
    private static func hasOwnContent(_ el: NNElement) -> Bool {
        for c in el.children {
            if c.isText { if !(c.text ?? "").allSatisfy(\.isWhitespace) { return true }; continue }
            if isExcluded(c) { continue }
            let r = role(c)
            if isFocusable(c) || interactiveRoles.contains(r) { continue }
            if r == "image" || hasOwnContent(c) { return true }
        }
        return false
    }

    private static func hasInteractiveDescendant(_ el: NNElement) -> Bool {
        for c in el.children where !c.isText && !isExcluded(c) {
            if isFocusable(c) || interactiveRoles.contains(role(c)) || hasInteractiveDescendant(c) { return true }
        }
        return false
    }

    /// The pieces of a text box: runs of plain text (`StaticText`) and the inline elements with a role of their own
    /// (a link, an inline button, an image), each with its characters; atomic inlines (inline-blocks) are their own
    /// boxes' nodes.
    static func pieces(of box: NNBox, owner: NNElement, deep: Bool = true, in document: NNDocument, into out: inout [NNAXNode]) {
        guard let text = box.text else { return }
        let atomics = box.items.filter { $0.floatSide == nil }
        var atomicIndex = 0
        var current: (key: NNElement?, node: NNAXNode)?
        // run element id → hidden, or its outermost inline element with a role of its own below the box's element
        var keys: [Int: (hidden: Bool, element: NNElement?)] = [:]
        func key(_ id: Int?) -> (hidden: Bool, element: NNElement?) {
            guard let id, id != owner.id else { return (false, nil) }
            if id == markerId { return (true, nil) } // a list marker: not read, as Safari and TalkBack in Chrome
            if let k = keys[id] { return k }
            var e = document.element(id)
            var k: (hidden: Bool, element: NNElement?) = (false, nil)
            while let cur = e, cur !== owner {
                if isExcluded(cur) { k = (true, nil); break }
                if !cur.isPseudo, inlineRoles.contains(role(cur)) { k.element = cur }
                e = cur.parent
            }
            // a split inline with a role (a link around a card) is one node of its own (`walk`): its parts are not read here
            if let el = k.element, document.isSplit(el) { k = (true, nil) }
            keys[id] = k
            return k
        }
        func flush() {
            guard let c = current else { return }
            current = nil
            if c.key == nil {
                c.node.name = collapse(c.node.name)
                if c.node.name.isEmpty { return }
            }
            out.append(c.node)
        }
        for run in text.elementRuns() {
            if run.atomic {
                flush()
                if atomicIndex < atomics.count, let el = atomics[atomicIndex].owner, !isExcluded(el) { add(el, deep: deep, in: document, into: &out) }
                atomicIndex += 1
                continue
            }
            let (hidden, k) = key(run.element)
            if hidden { flush(); continue }
            if let c = current, c.key === k {
                if k == nil { c.node.name += text.string(run.range) }
                c.node.range = NSUnionRange(c.node.range!, run.range)
                continue
            }
            flush()
            let n: NNAXNode
            if let k {
                n = node(k, in: document)
            } else {
                n = NNAXNode(role: "StaticText", element: nil)
                n.name = text.string(run.range)
            }
            n.leaf = true
            n.box = box
            n.range = run.range
            current = (k, n)
        }
        flush()
    }

    /// The whole tree of a document (the automation `a11y` dump, and the comparison with Chrome's).
    static func tree(_ document: NNDocument) -> [NNAXNode] {
        guard let root = document.root else { return [] }
        var out: [NNAXNode] = []
        // outside a modal dialog the page is inert (DOM/NNTopLayer): only the topmost modal dialog and the top-layer
        // elements shown after it are read; an open modal of the shims or aria-modal dialog likewise (DOM/NNFocus.modal)
        let layer = document.topLayer.entries
        if let modal = layer.lastIndex(where: { $0.kind == .modal && $0.element != nil && !$0.closed }) {
            for e in layer[modal...] { if let el = e.element { add(el, in: document, into: &out) } }
            return out
        }
        if let modal = NNFocus.modal(document) { add(modal, in: document, into: &out); return out }
        add(root, in: document, into: &out)
        return out
    }

    static func dump(_ document: NNDocument) -> String {
        var lines: [String] = []
        for n in tree(document) { n.dump(into: &lines) }
        return lines.joined(separator: "\n")
    }
}

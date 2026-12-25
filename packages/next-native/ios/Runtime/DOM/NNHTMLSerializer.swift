// `innerHTML` / `outerHTML` read: the native element tree serialized as HTML (HTML §13.3, "Serializing HTML fragments"),
// what Chrome's DOM gives after React DOM rendered the same props (React 19's client renderer, as on any client
// navigation: setProp / setInitialProperties). Islands' elements, server-rendered page elements and document-lite's
// <html> / <body> alike (formOp "html": forms.js, web/document.js). The fixture both twins check against is Chrome's
// output for the same markup (src/compiler/test-fixtures/inner-html-chrome.json).
//
// Attributes come from the element's props as React DOM writes them: className → class, htmlFor → for, SVG's camelCase
// aliases (strokeWidth → stroke-width, xlinkHref → xlink:href), booleans ("" or absent; "true" / "false" for data-* /
// aria-* and the booleanish ones), numbers as JavaScript prints them, event handlers and React-only props left out, an
// HTML element's names lowercased (an SVG / MathML one's kept); <input>'s type, value, checked and name after the others,
// <img>'s srcset then src last, a <select defaultValue>'s option `selected`; the style object as Chrome's CSSOM prints
// it ("name: value;" per declaration, numbers with px unless unitless, 0 as 0px). Elements a dangerouslySetInnerHTML
// string made (NNHTMLFragment) keep the string's attributes in its order. Text escaped (&amp; &lt; &gt; &nbsp;; in
// attributes &quot; too), raw text (<style>, <script>…) as it is, void elements without an end tag.
// Not there: elements native leaves out (<script>, <link>, <style> and metadata the build compiles away, a server
// `<div hidden>`), the runtime's own `nn-*` wrappers (their children are serialized in their place), hidden elements
// (a script's replaced children, a hidden Activity / Suspense content), a web island's content. Style values as written
// (Chrome normalizes colours, shorthands). The twin of android/…/dom/NNHTMLSerializer.kt (lockstep).

import Foundation

enum NNHTMLSerializer {
    enum Space { case html, svg, math }

    /// The element and its content.
    static func outer(_ el: NNElement, images: NNImageConfig?) -> String {
        var w = Writer(images: images)
        w.element(el, parent: el.parent?.tag ?? "", space(of: el), fragment: inFragment(el))
        return w.out
    }

    /// Its content (a text node's: its escaped text).
    static func inner(_ el: NNElement, images: NNImageConfig?) -> String {
        var w = Writer(images: images)
        if el.isText { w.text(el.text ?? "", in: el.parent?.tag ?? ""); return w.out }
        let sp = space(of: el), tag = el.tag, fragment = inFragment(el)
        if tag == "textarea", sp == .html, !fragment { w.text(textareaValue(el.props, el.textContent), in: tag); return w.out }
        w.select = selectDefaults(tag, el.props, sp, fragment: fragment) // (its options' `selected`, as outer's)
        w.contents(el, tag: tag, childSpace(tag, sp), fragment: fragment || el.props["dangerouslySetInnerHTML"] != nil)
        return w.out
    }

    /// The start tag of <html> (document-lite's documentElement.outerHTML: web/document.js adds <head> and <body>).
    static func startTag(_ el: NNElement) -> String {
        var w = Writer(images: nil)
        w.start(el.tag, attributes(of: el, el.props, .html, fragment: false, clientLink: false, selected: false))
        return w.out
    }

    // MARK: - Names

    static let voids: Set<String> = ["area", "base", "basefont", "bgsound", "br", "col", "embed", "frame", "hr", "img", "input", "keygen",
                                     "link", "meta", "param", "source", "track", "wbr"]
    static let rawText: Set<String> = ["style", "script", "xmp", "iframe", "noembed", "noframes", "plaintext", "noscript"]
    /// Runtime elements that are not the app's markup (dev tools, view-transition snapshots of other elements).
    static func isRuntimeOnly(_ tag: String) -> Bool {
        tag.hasPrefix("nn-dev") || tag.hasPrefix("nn-vt") || tag.hasPrefix("nn-inspector") || tag.hasPrefix("nn-highlight") || tag == "nn-glass-fade"
    }
    /// next/link's and next/form's own props (Link renders an <a> without them).
    static let linkOnly: Set<String> = ["prefetch", "replace", "scroll", "shallow", "passHref", "locale", "legacyBehavior", "as",
                                        "unstable_dynamicOnHover", "transitionTypes"]
    static let aliases: [String: String] = Dictionary(uniqueKeysWithValues: ("acceptCharset accept-charset htmlFor for httpEquiv http-equiv crossOrigin crossorigin "
        + "accentHeight accent-height alignmentBaseline alignment-baseline arabicForm arabic-form baselineShift baseline-shift capHeight cap-height "
        + "clipPath clip-path clipRule clip-rule colorInterpolation color-interpolation colorInterpolationFilters color-interpolation-filters "
        + "colorProfile color-profile colorRendering color-rendering dominantBaseline dominant-baseline enableBackground enable-background "
        + "fillOpacity fill-opacity fillRule fill-rule floodColor flood-color floodOpacity flood-opacity fontFamily font-family fontSize font-size "
        + "fontSizeAdjust font-size-adjust fontStretch font-stretch fontStyle font-style fontVariant font-variant fontWeight font-weight "
        + "glyphName glyph-name glyphOrientationHorizontal glyph-orientation-horizontal glyphOrientationVertical glyph-orientation-vertical "
        + "horizAdvX horiz-adv-x horizOriginX horiz-origin-x imageRendering image-rendering letterSpacing letter-spacing lightingColor lighting-color "
        + "markerEnd marker-end markerMid marker-mid markerStart marker-start maskType mask-type overlinePosition overline-position "
        + "overlineThickness overline-thickness paintOrder paint-order panose-1 panose-1 pointerEvents pointer-events renderingIntent rendering-intent "
        + "shapeRendering shape-rendering stopColor stop-color stopOpacity stop-opacity strikethroughPosition strikethrough-position "
        + "strikethroughThickness strikethrough-thickness strokeDasharray stroke-dasharray strokeDashoffset stroke-dashoffset "
        + "strokeLinecap stroke-linecap strokeLinejoin stroke-linejoin strokeMiterlimit stroke-miterlimit strokeOpacity stroke-opacity "
        + "strokeWidth stroke-width textAnchor text-anchor textDecoration text-decoration textRendering text-rendering transformOrigin transform-origin "
        + "underlinePosition underline-position underlineThickness underline-thickness unicodeBidi unicode-bidi unicodeRange unicode-range "
        + "unitsPerEm units-per-em vAlphabetic v-alphabetic vHanging v-hanging vIdeographic v-ideographic vMathematical v-mathematical "
        + "vectorEffect vector-effect vertAdvY vert-adv-y vertOriginX vert-origin-x vertOriginY vert-origin-y wordSpacing word-spacing "
        + "writingMode writing-mode xmlnsXlink xmlns:xlink xHeight x-height xlinkActuate xlink:actuate xlinkArcrole xlink:arcrole xlinkHref xlink:href "
        + "xlinkRole xlink:role xlinkShow xlink:show xlinkTitle xlink:title xlinkType xlink:type xmlBase xml:base xmlLang xml:lang xmlSpace xml:space")
        .split(separator: " ").chunks2)
    /// React DOM's boolean props: present ("") when truthy.
    static let booleans: Set<String> = ["inert", "allowFullScreen", "async", "autoPlay", "controls", "credentialless", "default", "defer", "disabled",
        "disablePictureInPicture", "disableRemotePlayback", "formNoValidate", "hidden", "loop", "noModule", "noValidate", "open", "playsInline",
        "readOnly", "required", "reversed", "scoped", "seamless", "itemScope"]
    /// Written as String(value), booleans as "true" / "false".
    static let booleanish: Set<String> = ["contentEditable", "spellCheck", "draggable", "value", "autoReverse", "externalResourcesRequired", "focusable", "preserveAlpha"]
    static let skipped: Set<String> = ["children", "key", "ref", "dangerouslySetInnerHTML", "suppressContentEditableWarning", "suppressHydrationWarning",
                                       "defaultValue", "defaultChecked", "innerHTML", "autoFocus", "innerText", "textContent", "muted"]
    /// React DOM's unitless style properties (a number stays a number).
    static let unitless: Set<String> = Set(("animationIterationCount aspectRatio borderImageOutset borderImageSlice borderImageWidth boxFlex boxFlexGroup "
        + "boxOrdinalGroup columnCount columns flex flexGrow flexPositive flexShrink flexNegative flexOrder gridArea gridRow gridRowEnd gridRowSpan "
        + "gridRowStart gridColumn gridColumnEnd gridColumnSpan gridColumnStart fontWeight lineClamp lineHeight opacity order orphans scale tabSize "
        + "widows zIndex zoom fillOpacity floodOpacity stopOpacity strokeDasharray strokeDashoffset strokeMiterlimit strokeOpacity strokeWidth "
        + "MozAnimationIterationCount MozBoxFlex MozBoxFlexGroup MozLineClamp msAnimationIterationCount msFlex msZoom msFlexGrow msFlexNegative "
        + "msFlexOrder msFlexPositive msFlexShrink msGridColumn msGridColumnSpan msGridRow msGridRowSpan WebkitAnimationIterationCount WebkitBoxFlex "
        + "WebKitBoxFlexGroup WebkitBoxOrdinalGroup WebkitColumnCount WebkitColumns WebkitFlex WebkitFlexGrow WebkitFlexPositive WebkitFlexShrink "
        + "WebkitLineClamp").split(separator: " ").map(String.init))
    static let formThrow = "javascript:throw new Error('A React form was unexpectedly submitted. If you called form.submit() manually, consider using form.requestSubmit() instead. If you\\'re trying to use event.stopPropagation() in a submit event handler, consider also calling event.preventDefault().')"

    static func space(of el: NNElement) -> Space {
        var sp = Space.html
        var chain: [String] = []
        var e = el.parent
        while let p = e { chain.append(p.tag); e = p.parent }
        for tag in chain.reversed() { sp = childSpace(tag, elementSpace(tag, sp)) }
        return elementSpace(el.tag, sp)
    }
    static func elementSpace(_ tag: String, _ inherited: Space) -> Space { tag == "svg" ? .svg : tag == "math" ? .math : inherited }
    static func childSpace(_ tag: String, _ space: Space) -> Space { space == .svg && tag == "foreignObject" ? .html : space }
    /// Whether an ancestor's dangerouslySetInnerHTML string made this element.
    static func inFragment(_ el: NNElement) -> Bool {
        var e = el.parent
        while let p = e { if p.props["dangerouslySetInnerHTML"] != nil { return true }; e = p.parent }
        return false
    }

    // MARK: - Values

    /// JavaScript's String(value) of a prop, nil for what React leaves out (null, undefined, a function: a server action).
    static func string(_ v: NNValue) -> String? {
        switch v {
        case .null, .undefined, .nodes: return nil
        case .string(let s): return s
        case .number(let n): return FlightJSON.numberString(n)
        case .bool(let b): return b ? "true" : "false"
        case .array(let a): return a.map { string($0) ?? "" }.joined(separator: ",")
        case .object: return "[object Object]"
        case .tagged(let type, let value):
            switch type {
            case "ServerAction", "ClientReference", "Symbol": return nil
            case "Number": return value
            case "BigInt": return value
            default: return value
            }
        }
    }
    /// A textarea's default value, its text (React's initTextarea: value, else defaultValue, else its children).
    static func textareaValue(_ props: NNObject, _ children: @autoclosure () -> String) -> String {
        props["value"].flatMap(string) ?? props["defaultValue"].flatMap(string) ?? children()
    }
    static func isFunction(_ v: NNValue) -> Bool { if case .tagged("ServerAction", _) = v { return true }; return false }
    static func truthy(_ v: NNValue) -> Bool {
        switch v {
        case .null, .undefined: return false
        case .bool(let b): return b
        case .number(let n): return n != 0 && !n.isNaN
        case .string(let s): return !s.isEmpty
        case .tagged(let type, let value): return type == "Symbol" ? false : type == "ServerAction" ? false : type == "Number" ? value != "NaN" && value != "-0" : true
        default: return true
        }
    }
    static func number(_ v: NNValue) -> Double? {
        switch v {
        case .number(let n): return n
        case .string(let s): let t = s.trimmingCharacters(in: .whitespaces); return t.isEmpty ? 0 : Double(t)
        case .bool(let b): return b ? 1 : 0
        case .null: return 0
        default: return nil
        }
    }

    /// The style object as Chrome's CSSOM prints the declarations React set.
    static func styleText(_ style: NNObject) -> String {
        var parts: [String] = []
        for (key, v) in style {
            let custom = key.hasPrefix("--")
            var value: String
            switch v {
            case .null, .undefined, .bool, .nodes: continue
            case .number(let n) where !custom:
                value = n == 0 ? (unitless.contains(key) ? "0" : "0px") : FlightJSON.numberString(n) + (unitless.contains(key) ? "" : "px")
            default:
                guard let s = string(v) else { continue }
                value = custom ? s : s.trimmingCharacters(in: .whitespacesAndNewlines)
            }
            if value.isEmpty { continue }
            parts.append("\(custom ? key : cssName(key)): \(value);")
        }
        return parts.joined(separator: " ")
    }
    /// The style object as React's server renderer writes it (`name:value` joined by ";"): what Chrome's root layout
    /// <html> / <body> keep, as the server's HTML wrote them (the root layout never renders again on the client).
    static func serverStyleText(_ style: NNObject) -> String {
        var parts: [String] = []
        for (key, v) in style {
            let custom = key.hasPrefix("--")
            let value: String
            switch v {
            case .null, .undefined, .bool, .nodes: continue
            case .number(let n) where !custom: value = n == 0 || unitless.contains(key) ? FlightJSON.numberString(n) : FlightJSON.numberString(n) + "px"
            default: guard let s = string(v) else { continue }; value = s.trimmingCharacters(in: .whitespacesAndNewlines)
            }
            if value.isEmpty { continue }
            parts.append("\(custom ? key : cssName(key)):\(value)")
        }
        return parts.joined(separator: ";")
    }
    /// fontSize → font-size, WebkitLineClamp → -webkit-line-clamp, msFlex → -ms-flex, cssFloat → float.
    static func cssName(_ key: String) -> String {
        if key == "cssFloat" { return "float" }
        var out = ""
        for c in key { if c.isUppercase { out += "-" + c.lowercased() } else { out.append(c) } }
        return out.hasPrefix("ms-") ? "-" + out : out
    }

    // MARK: - Attributes

    /// The element's attributes in Chrome's order. `selected`: an option a `<select defaultValue>` selects.
    static func attributes(of el: NNElement?, _ props: NNObject, _ space: Space, fragment: Bool, clientLink: Bool, selected: Bool, tag: String? = nil) -> [(String, String)] {
        let tag = tag ?? el?.tag ?? ""
        var out: [(String, String)] = []
        func set(_ name: String, _ value: String?) {
            let name = space == .html ? name.lowercased() : name
            if let i = out.firstIndex(where: { $0.0 == name }) {
                if let value { out[i].1 = value } else { out.remove(at: i) }
            } else if let value { out.append((name, value)) }
        }
        var props = props
        if tag == "html" || tag == "body", let el, !el.className.isEmpty { props["className"] = .string(el.className) } // the theme's classes too
        let serverRoot = (tag == "html" || tag == "body") && (el?.id ?? 0) < 0 // the root layout's, as the server's HTML wrote them
        if fragment { // as the string wrote them (NNHTMLFragment's props), in its order
            for (key, v) in props where !key.hasPrefix("$") && key != "dangerouslySetInnerHTML" {
                let name = key == "className" ? "class" : key == "htmlFor" ? "for" : aliases[key] ?? key
                if case .object(let style) = v { let t = styleText(style); if !t.isEmpty { set(name, t) }; continue }
                if case .bool(true) = v { set(name, ""); continue }
                set(name, string(v))
            }
            return out
        }
        var deferred: [String: NNValue] = [:]
        let defers: Set<String> = tag == "input" ? ["name", "type", "checked", "defaultChecked", "value", "defaultValue"]
            : tag == "img" ? ["src", "srcSet"] : tag == "textarea" ? ["value"] : tag == "select" ? ["value"] : tag == "option" ? ["selected"] : []
        func prop(_ key: String, _ v: NNValue) {
            if key.hasPrefix("$") || skipped.contains(key) { return }
            if key == "multiple" { if truthy(v) { set("multiple", "") }; return } // (the property reflects; muted's does not)
            let k = Array(key.utf8)
            if k.count > 2, k[0] | 0x20 == UInt8(ascii: "o"), k[1] | 0x20 == UInt8(ascii: "n") { return } // an event handler
            if clientLink, linkOnly.contains(key) { return }
            switch key {
            case "className": set("class", known(v))
            case "tabIndex": set("tabindex", known(v))
            case "dir", "role", "viewBox", "width", "height": set(key, known(v))
            case "style":
                if case .object(let style) = v { let t = serverRoot ? serverStyleText(style) : styleText(style); set("style", t.isEmpty ? nil : t) }
            case "data" where tag != "object": set("data", known(v))
            case "src", "href", "data":
                if case .string("") = v, !(tag == "a" && key == "href") { set(key, nil); return }
                if case .bool = v { set(key, nil); return }
                set(key, string(v))
            case "action", "formAction":
                if isFunction(v) { set(key, formThrow); return }
                if case .bool = v { set(key, nil); return }
                set(key, string(v))
            case _ where booleanish.contains(key): set(key, string(v))
            case _ where booleans.contains(key): set(key, truthy(v) ? "" : nil)
            case "capture", "download":
                if case .bool(let b) = v { set(key, b ? "" : nil) } else { set(key, string(v)) }
            case "cols", "rows", "size", "span":
                if let n = number(v), !n.isNaN, n >= 1, string(v) != nil { set(key, string(v)) } else { set(key, nil) }
            case "rowSpan", "start":
                if let n = number(v), !n.isNaN, string(v) != nil { set(key, string(v)) } else { set(key, nil) }
            default:
                let name = aliases[key] ?? key
                if name.hasPrefix("xlink:") || name.hasPrefix("xml:") { set(name, known(v)); return }
                if case .bool(let b) = v {
                    let prefix = name.lowercased().prefix(5)
                    set(name, prefix == "data-" || prefix == "aria-" ? (b ? "true" : "false") : nil)
                    return
                }
                set(name, string(v))
            }
        }
        if tag == "select" { // React's createInstance sets `multiple` (else `size`) before the other props
            if truthy(props["multiple"] ?? .null) { set("multiple", "") } else if let size = props["size"], string(size) != nil { set("size", string(size)) }
        }
        for (key, v) in props {
            if defers.contains(key) { if case .null = v {} else if case .undefined = v {} else { deferred[key] = v }; continue }
            prop(key, v)
        }
        switch tag {
        case "img": // srcset, then src (React sets them last)
            if let v = deferred["srcSet"] { set("srcSet", string(v)) }
            if let v = deferred["src"] { prop("src", v) }
        case "input": // initInput: type, value, checked, name
            let type = deferred["type"]
            if let type, case .bool = type {} else if let type, let t = string(type) { set("type", t) }
            let value = deferred["value"].flatMap { string($0) == nil ? nil : $0 }, def = deferred["defaultValue"].flatMap { string($0) == nil ? nil : $0 }
            if value != nil || def != nil {
                let t = type.flatMap(string)
                if (t == "submit" || t == "reset") && value == nil { break }
                set("value", string(value ?? def!) ?? "")
            }
            if truthy(deferred["checked"] ?? deferred["defaultChecked"] ?? .null) { set("checked", "") }
            if let name = deferred["name"], let n = string(name) { if case .bool = name {} else { set("name", n) } }
        default: break
        }
        if selected { set("selected", "") }
        return out
    }
    /// React's setValueForKnownAttribute: booleans and null leave it out.
    static func known(_ v: NNValue) -> String? { if case .bool = v { return nil }; return string(v) }

    static func escape(_ s: String, attribute: Bool) -> String {
        guard s.unicodeScalars.contains(where: { $0 == "&" || $0 == "<" || $0 == ">" || $0 == "\u{A0}" || (attribute && $0 == "\"") }) else { return s }
        var out = ""
        out.reserveCapacity(s.utf8.count + 16)
        for c in s.unicodeScalars {
            switch c {
            case "&": out += "&amp;"
            case "<": out += "&lt;"
            case ">": out += "&gt;"
            case "\u{A0}": out += "&nbsp;"
            case "\"" where attribute: out += "&quot;"
            default: out.unicodeScalars.append(c)
            }
        }
        return out
    }

    // MARK: - Writer

    /// A <select defaultValue>'s values whose options get `selected` (React's updateOptions with setDefaultSelected).
    struct SelectDefaults { var values: [String]; var multiple: Bool; var done = false }

    /// A `<select>`'s defaults when React sets its options' `selected` from `defaultValue` (no `value`), else nil.
    static func selectDefaults(_ tag: String, _ props: NNObject, _ space: Space, fragment: Bool) -> SelectDefaults? {
        guard tag == "select", space == .html, !fragment, props["value"].flatMap(string) == nil, let def = props["defaultValue"] else { return nil }
        return SelectDefaults(values: def.array.map { $0.compactMap(string) } ?? string(def).map { [$0] } ?? [], multiple: truthy(props["multiple"] ?? .null))
    }

    struct Writer {
        var out = ""
        let images: NNImageConfig?
        var select: SelectDefaults?

        mutating func text(_ t: String, in parent: String) { out += rawText.contains(parent) ? t : escape(t, attribute: false) }

        mutating func start(_ tag: String, _ attrs: [(String, String)]) {
            out += "<" + tag
            for (name, value) in attrs { out += " " + name + "=\"" + escape(value, attribute: true) + "\"" }
            out += ">"
        }

        mutating func element(_ el: NNElement, parent: String, _ space: Space, fragment: Bool) {
            if el.isText { text(el.text ?? "", in: parent); return }
            if el.isHidden || el.isPseudo { return }
            if el.tag.hasPrefix("nn-") { // the runtime's wrappers: their content in their place
                if !isRuntimeOnly(el.tag) { contents(el, tag: parent, space, fragment: fragment) }
                return
            }
            let tag = el.tag.hasPrefix("x-nn-") ? String(el.tag.dropFirst(2)) : el.tag
            write(tag, el.props, el: el, space, fragment: fragment, clientLink: el.isClientLink, text: { el.textContent }) { w, childSpace, inner in
                w.contents(el, tag: tag, childSpace, fragment: inner)
            }
        }

        /// The element's children (a virtual list's: every row as the server gave it, built or not).
        mutating func contents(_ el: NNElement, tag: String, _ space: Space, fragment: Bool) {
            if let rows = el.virtual?.sourceNodes { for n in rows { node(n, parent: tag, space, fragment: fragment) }; return }
            for c in el.children { element(c, parent: tag, space, fragment: fragment) }
        }

        mutating func node(_ n: NNNode, parent: String, _ space: Space, fragment: Bool) {
            switch n {
            case .text(let t): text(t, in: parent)
            case .element(let tag, _, let props, let children):
                if tag.hasPrefix("nn-") { if !isRuntimeOnly(tag) { for c in children { node(c, parent: parent, space, fragment: fragment) } }; return }
                write(tag, props, el: nil, space, fragment: fragment, clientLink: false, text: { NNHTMLSerializer.text(children) }) { w, childSpace, inner in
                    for c in children { w.node(c, parent: tag, childSpace, fragment: inner) }
                }
            case .client(let ref, _, let props, let children):
                switch ref.builtin {
                case "next/link":
                    var p = props
                    if let href = NNTreeRenderer.linkTarget(props) { p["href"] = .string(NNBasePath.server(href)) }
                    write("a", p, el: nil, space, fragment: fragment, clientLink: true, text: { NNHTMLSerializer.text(children) }) { w, childSpace, inner in
                        for c in children { w.node(c, parent: "a", childSpace, fragment: inner) }
                    }
                case "next/image":
                    write("img", NNTreeRenderer.imageProps(props, images: images), el: nil, space, fragment: fragment, clientLink: false, text: { "" }) { _, _, _ in }
                default:
                    for c in children { node(c, parent: parent, space, fragment: fragment) }
                }
            case .suspense(_, let children): for c in children { node(c, parent: parent, space, fragment: fragment) }
            case .lazyRows(let rows): for c in rows.nodes { node(c, parent: parent, space, fragment: fragment) }
            case .pending, .error, .redirect: break
            }
        }

        mutating func write(_ tag: String, _ props: NNObject, el: NNElement?, _ inherited: Space, fragment: Bool, clientLink: Bool,
                            text content: () -> String, children: (inout Writer, Space, Bool) -> Void) {
            let space = elementSpace(tag, inherited)
            var selected = false
            if tag == "option", var s = select, !s.done || s.multiple {
                let value = props["value"].flatMap(string) ?? content().split(whereSeparator: { " \t\n\r\u{0C}".contains($0) }).joined(separator: " ")
                if s.values.contains(value) { selected = true; s.done = true; select = s }
            }
            var attrs = attributes(of: el, props, space, fragment: fragment, clientLink: clientLink, selected: selected, tag: tag)
            if let el, tag == "html" || tag == "body" { // what document-lite's <html> / <body> got from scripts (NNDocument.setRootTheme)
                for (name, value) in (tag == "html" ? NNElement.rootAttributes : NNElement.bodyAttributes).sorted(by: { $0.key < $1.key }) {
                    if let i = attrs.firstIndex(where: { $0.0 == name }) { attrs[i].1 = value } else { attrs.append((name, value)) }
                }
                let vars = (tag == "html" ? NNElement.rootVars : NNElement.bodyVars).sorted(by: { $0.key < $1.key }).map { "\($0.key): \($0.value);" }
                if !vars.isEmpty {
                    if let i = attrs.firstIndex(where: { $0.0 == "style" }) { attrs[i].1 += " " + vars.joined(separator: " ") } else { attrs.append(("style", vars.joined(separator: " "))) }
                }
            }
            start(tag, attrs)
            if space == .html, voids.contains(tag) { return }
            let inner = fragment || props["dangerouslySetInnerHTML"] != nil
            if tag == "textarea", space == .html, !fragment { // its default value is its text (initTextarea)
                text(textareaValue(props, content()), in: tag)
            } else if let defaults = selectDefaults(tag, props, space, fragment: fragment) {
                let outer = select
                select = defaults
                children(&self, childSpace(tag, space), inner)
                select = outer
            } else {
                children(&self, childSpace(tag, space), inner)
            }
            out += "</" + tag + ">"
        }
    }

    static func text(_ nodes: [NNNode]) -> String {
        nodes.map { n -> String in
            switch n {
            case .text(let t): return t
            case .element(_, _, _, let c), .client(_, _, _, let c), .suspense(_, let c): return text(c)
            default: return ""
            }
        }.joined()
    }
}

private extension Array where Element == Substring {
    /// ["a", "b", "c", "d"] → [("a", "b"), ("c", "d")]
    var chunks2: [(String, String)] { stride(from: 0, to: count - 1, by: 2).map { (String(self[$0]), String(self[$0 + 1])) } }
}

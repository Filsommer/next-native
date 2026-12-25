// `dangerouslySetInnerHTML={{ __html }}` (a CMS page's body, a product description): the HTML string as element nodes,
// which the tree renderer builds like the payload's own (styles from the style table: the string's classes and tags
// match the app's CSS as in Chrome). A tolerant fragment parser, not the HTML5 tree builder: start/end/void tags,
// attributes (quoted, unquoted, bare), character references, comments, a `<p>` closed by a block start tag, `<li>` by the
// next `<li>`, end tags closing what they match; inside an `<svg>` SVG's mixed-case tag and attribute names (`viewBox`,
// `linearGradient`) as an HTML parser restores them, and its hyphenated attributes as React props (`strokeWidth`); `script` (never run from innerHTML) and `style` content are dropped.
// Nothing is sanitized beyond that, as React does not sanitize, except that the runtime's own `nn-*` tags (web islands,
// overlays, toasts, segments, slots) are inert here as in Chrome: renamed `x-nn-*`, an unknown element like any other.
// The twin of android/…/model/NNHTMLFragment.kt.

import Foundation

public enum NNHTMLFragment {
    static let voidTags: Set<String> = ["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]
    static let closesP: Set<String> = ["address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset", "figcaption", "figure",
        "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "main", "menu", "nav", "ol", "p", "pre", "section", "table", "ul"]
    static let entities: [String: String] = ["amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": "\u{A0}", "copy": "©",
        "reg": "®", "trade": "™", "hellip": "…", "mdash": "—", "ndash": "–", "lsquo": "‘", "rsquo": "’", "ldquo": "“", "rdquo": "”",
        "bull": "•", "middot": "·", "deg": "°", "times": "×", "euro": "€", "laquo": "«", "raquo": "»"]

    /// SVG's mixed-case names from their lowercase form, which an HTML parser restores inside an svg (HTML §13.2.6.5,
    /// "adjust SVG tag names" and "adjust SVG attributes"): the drawing reads `viewBox`, not `viewbox`.
    static let svgNames: [String: String] = Dictionary(("altGlyph altGlyphDef altGlyphItem animateColor animateMotion animateTransform "
        + "clipPath feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap "
        + "feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode "
        + "feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence foreignObject glyphRef "
        + "linearGradient radialGradient textPath attributeName attributeType baseFrequency baseProfile calcMode clipPathUnits "
        + "diffuseConstant edgeMode filterUnits gradientTransform gradientUnits kernelMatrix kernelUnitLength keyPoints "
        + "keySplines keyTimes lengthAdjust limitingConeAngle markerHeight markerUnits markerWidth maskContentUnits maskUnits "
        + "numOctaves pathLength patternContentUnits patternTransform patternUnits pointsAtX pointsAtY pointsAtZ preserveAlpha "
        + "preserveAspectRatio primitiveUnits refX refY repeatCount repeatDur requiredExtensions requiredFeatures "
        + "specularConstant specularExponent spreadMethod startOffset stdDeviation stitchTiles surfaceScale systemLanguage "
        + "tableValues targetX targetY textLength viewBox viewTarget xChannelSelector yChannelSelector zoomAndPan")
        .split(separator: " ").map { ($0.lowercased(), String($0)) }, uniquingKeysWith: { a, _ in a })

    public static func parse(_ html: String) -> [NNNode] {
        var stack: [(tag: String, props: NNObject, children: [NNNode])] = [("", [:], [])]
        let s = Array(html.unicodeScalars)
        var i = 0
        func close(_ count: Int) {
            for _ in 0..<count {
                let open = stack.removeLast()
                stack[stack.count - 1].children.append(.element(tag: open.tag, key: nil, props: open.props, children: open.children))
            }
        }
        func text(_ t: String) {
            let inPre = stack.contains { $0.tag == "pre" || $0.tag == "textarea" }
            if !inPre, t.contains("\n"), t.allSatisfy(\.isWhitespace) { return } // the HTML's formatting between tags
            if case .text(let prev)? = stack[stack.count - 1].children.last {
                stack[stack.count - 1].children[stack[stack.count - 1].children.count - 1] = .text(prev + t)
            } else {
                stack[stack.count - 1].children.append(.text(t))
            }
        }
        func string(_ a: Int, _ b: Int) -> String { String(String.UnicodeScalarView(s[a..<b])) }
        func find(_ needle: String, from: Int) -> Int? {
            let n = Array(needle.unicodeScalars)
            var j = from
            while j + n.count <= s.count { if Array(s[j..<j + n.count]) == n { return j }; j += 1 }
            return nil
        }
        while i < s.count {
            guard s[i] == "<" else {
                let start = i
                while i < s.count, s[i] != "<" { i += 1 }
                text(decode(string(start, i)))
                continue
            }
            if string(i, min(i + 4, s.count)) == "<!--" { i = (find("-->", from: i + 4).map { $0 + 3 }) ?? s.count; continue }
            if i + 1 < s.count, s[i + 1] == "!" || s[i + 1] == "?" { i = (find(">", from: i).map { $0 + 1 }) ?? s.count; continue }
            let closing = i + 1 < s.count && s[i + 1] == "/"
            var j = i + (closing ? 2 : 1)
            let nameStart = j
            while j < s.count, s[j].properties.isAlphabetic || ("0"..."9").contains(s[j]) || s[j] == "-" || s[j] == ":" { j += 1 }
            var name = string(nameStart, j).lowercased()
            if name.hasPrefix("nn-") { name = "x-" + name } // not the runtime's nn-web / nn-overlay / …: inert
            if name.isEmpty { text("<"); i += 1; continue } // a bare `<`: text
            // in SVG content (an svg, not under its foreignObject): SVG's names, its attributes as React props
            let svg = stack.lastIndex { $0.tag == "svg" }, foreign = stack.lastIndex { $0.tag == "foreignObject" }
            let inSVG = name == "svg" || (svg.map { at in closing || (foreign.map { $0 < at } ?? true) } ?? false) // `</foreignObject>` too
            if inSVG { name = svgNames[name] ?? name }
            // attributes up to the tag's `>`
            var props: NNObject = [:]
            var selfClosing = false
            while j < s.count, s[j] != ">" {
                if s[j] == "/" { selfClosing = true; j += 1; continue }
                if s[j].properties.isWhitespace { j += 1; continue }
                let a = j
                while j < s.count, !s[j].properties.isWhitespace, s[j] != "=", s[j] != ">", s[j] != "/" { j += 1 }
                let attr = string(a, j).lowercased()
                while j < s.count, s[j].properties.isWhitespace { j += 1 }
                var value: String?
                if j < s.count, s[j] == "=" {
                    j += 1
                    while j < s.count, s[j].properties.isWhitespace { j += 1 }
                    if j < s.count, s[j] == "\"" || s[j] == "'" {
                        let q = s[j], v = j + 1
                        j = v
                        while j < s.count, s[j] != q { j += 1 }
                        value = decode(string(v, j))
                        j = min(j + 1, s.count)
                    } else {
                        let v = j
                        while j < s.count, !s[j].properties.isWhitespace, s[j] != ">" { j += 1 }
                        value = decode(string(v, j))
                    }
                }
                if !attr.isEmpty, !closing { props[inSVG ? svgProp(attr) : propName(attr)] = attr == "style" ? .object(style(value ?? "")) : value.map { .string($0) } ?? .bool(true) }
                selfClosing = false
            }
            i = min(j + 1, s.count)
            if closing {
                if let at = stack.lastIndex(where: { $0.tag == name }), at > 0 { close(stack.count - at) }
                continue
            }
            if name == "script" || name == "style" { i = (find("</\(name)", from: i).flatMap { find(">", from: $0) }.map { $0 + 1 }) ?? s.count; continue }
            if closesP.contains(name), let at = stack.lastIndex(where: { $0.tag == "p" }), at > 0 { close(stack.count - at) }
            if name == "li", let at = stack.lastIndex(where: { $0.tag == "li" || $0.tag == "ul" || $0.tag == "ol" }), stack[at].tag == "li" { close(stack.count - at) }
            stack.append((name, props, []))
            if voidTags.contains(name) || selfClosing { close(1) }
        }
        close(stack.count - 1)
        return stack[0].children
    }

    /// An svg element's attribute as its React prop: SVG's case (`viewBox`), `stroke-width` → `strokeWidth` (as
    /// NNSVG's file parser names them; `data-*`, `aria-*` and `xlink:href` as they are).
    static func svgProp(_ attr: String) -> String {
        if let name = svgNames[attr] { return name }
        guard attr.contains("-"), !attr.hasPrefix("data-"), !attr.hasPrefix("aria-") else { return propName(attr) }
        var out = "", upper = false
        for c in attr {
            if c == "-" { upper = !out.isEmpty; continue }
            out.append(upper ? Character(c.uppercased()) : c)
            upper = false
        }
        return out
    }

    /// An attribute's React prop name.
    static func propName(_ attr: String) -> String {
        switch attr {
        case "class": return "className"
        case "for": return "htmlFor"
        case "colspan": return "colSpan"
        case "rowspan": return "rowSpan"
        case "tabindex": return "tabIndex"
        case "srcset": return "srcSet"
        default: return attr
        }
    }

    /// A `style` attribute as React's style object (camelCase names; custom properties as they are).
    static func style(_ css: String) -> NNObject {
        var out: NNObject = [:]
        for decl in css.split(separator: ";") {
            guard let colon = decl.firstIndex(of: ":") else { continue }
            let name = decl[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
            let value = decl[decl.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            guard !name.isEmpty, !value.isEmpty else { continue }
            if name.hasPrefix("--") { out[name] = .string(value); continue }
            var key = "", upper = false
            for c in name.hasPrefix("-ms-") ? String(name.dropFirst()) : name { // -webkit-x → WebkitX, -ms-x → msX
                if c == "-" { upper = true; continue }
                key.append(upper ? Character(c.uppercased()) : c)
                upper = false
            }
            out[key] = .string(value)
        }
        return out
    }

    /// Character references: named (a common set), decimal and hex.
    static func decode(_ t: String) -> String {
        guard t.contains("&") else { return t }
        var out = "", rest = Substring(t)
        while let amp = rest.firstIndex(of: "&") {
            out += rest[..<amp]
            let after = rest[rest.index(after: amp)...]
            if let semi = after.prefix(12).firstIndex(of: ";") {
                let ref = String(after[..<semi])
                var decoded: String?
                if ref.hasPrefix("#x") || ref.hasPrefix("#X") { decoded = UInt32(ref.dropFirst(2), radix: 16).flatMap(Unicode.Scalar.init).map { String(Character($0)) } }
                else if ref.hasPrefix("#") { decoded = UInt32(ref.dropFirst()).flatMap(Unicode.Scalar.init).map { String(Character($0)) } }
                else { decoded = entities[ref] }
                if let decoded { out += decoded; rest = after[after.index(after: semi)...]; continue }
            }
            out += "&"
            rest = after
        }
        return out + rest
    }
}

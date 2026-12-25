// React `style={{…}}` objects from Flight payloads → declarations applied after the class entries (SPEC §4.3).
// Numbers are px except for unitless properties; CSS strings are parsed with the table's value rules.

import Foundation

public enum NNInlineStyle {
    /// `rem`: the style table's root font size; NNCSSText reads every rem as 16, so the text gets the table's in px first
    /// (as its templates do: NNStyleTable.finish).
    public static func decls(_ style: NNOrderedMap<Any>, fonts: [String: [NNFontFace]] = [:], rem: Double = 16) -> [NNDecl] {
        // In source order (CSSOM §6.7: React DOM sets a style object's keys in order, as the server's HTML writes them):
        // a shorthand sets its longhands at its position and the last declaration of a longhand wins
        // (`{marginTop: 8, margin: 0}`: 0; `{margin: 0, marginTop: 8}`: 8), as the resolver applies the list.
        var important: [NNDecl] = []
        var normal: [NNDecl] = []
        normal.reserveCapacity(style.count)
        for (key, value) in style {
            guard !(value is NSNull) else { continue }
            var raw = value
            // `!important` (React writes the text as is into the server's HTML, where it counts): the value without it,
            // the declarations after the others (they win among them) and above the author's (NNDecl.important)
            let isImportant = (raw as? String).flatMap(withoutImportant).map { raw = $0; return true } ?? false
            var out = rem != 16 && raw is String ? decls(key: key, raw: NNCSSText.remUnits(raw as! String, rem: rem), fonts: fonts) : decls(key: key, raw: raw, fonts: fonts)
            if NNProp.flipKeys.contains(key) { for i in out.indices { out[i].flips = true } } // `marginInlineStart`: by direction
            if isImportant { for i in out.indices { out[i].important = true }; important += out } else { normal += out }
        }
        return important.isEmpty ? normal : normal + important
    }

    /// `color-scheme` (CSS Color Adjust 1 §2.1: `normal | [light | dark | <custom-ident>]+ && only?`) as the converter
    /// types it (props.ts): `light dark` when both are listed (in any order), else `dark`, `light` or `normal`; `only` and
    /// other idents drop out. nil: invalid (the declaration is dropped). Android: NNInlineStyle.colorScheme (lockstep).
    static func colorScheme(_ text: String) -> String? {
        let words = text.lowercased().split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" }).map(String.init)
        guard !words.isEmpty, words.allSatisfy({ $0.first!.isLetter || $0.first == "-" || $0.first == "_" }),
              words != ["only"], !(words.contains("normal") && words.count > 1) else { return nil }
        let light = words.contains("light"), dark = words.contains("dark")
        return light && dark ? "light dark" : dark ? "dark" : light ? "light" : "normal"
    }

    /// A value ending in `!important` without it (nil: it does not end so).
    static func withoutImportant(_ text: String) -> String? {
        guard text.hasSuffix("important"), let bang = text.lastIndex(of: "!"),
              text[text.index(after: bang)...].trimmingCharacters(in: .whitespaces).lowercased() == "important" else { return nil }
        return text[..<bang].trimmingCharacters(in: .whitespaces)
    }

    /// The other custom properties of a style object (`style={{"--drawer-swipe-strength": 1}}`, Base UI's vars):
    /// numbers as written, as React DOM sets them.
    public static func vars(_ style: NNOrderedMap<Any>) -> [String: String] {
        style.reduce(into: [:]) { out, kv in
            guard kv.key.hasPrefix("--"), !NNNativeStyle.isNative(kv.key) else { return }
            if let v = kv.value as? String { out[kv.key] = v.trimmingCharacters(in: .whitespaces) }
            else if let n = kv.value as? NSNumber { out[kv.key] = n.doubleValue == n.doubleValue.rounded() && abs(n.doubleValue) < 1e15 ? String(Int(n.doubleValue)) : String(n.doubleValue) }
        }
    }

    /// `--native-*` custom properties of a style object (SPEC §10; `style={{"--native-material": "glass"}}`).
    public static func native(_ style: NNOrderedMap<Any>) -> [String: String] {
        style.reduce(into: [:]) { out, kv in
            if NNNativeStyle.isNative(kv.key), let v = kv.value as? String { out[kv.key] = v.trimmingCharacters(in: .whitespaces) }
        }
    }

    /// The shorthand keys a style object may hold (the inline-parity checks walk them with CSS-wide keywords).
    static let shorthands: Set<String> = ["margin", "padding", "borderWidth", "borderStyle", "borderColor", "borderRadius", "gap", "flex",
                                                  "background", "marginInline", "marginBlock", "paddingInline", "paddingBlock",
                                                  "borderTop", "borderRight", "borderBottom", "borderLeft", "borderInline", "borderBlock",
                                                  "borderInlineStart", "borderInlineEnd", "borderBlockStart", "borderBlockEnd", "outline",
                                                  "transition", "gridColumn", "gridRow", "gridArea", "font", "textDecoration", "inset", "overflow", "overscrollBehavior",
                                                  "flexFlow", "placeItems", "placeContent", "placeSelf", "listStyle", "textWrap",
                                                  "insetInline", "insetBlock", "gridGap", "gridTemplate", "grid", "container", "animation"]

    /// Shorthands without a table key (NNProp.byName): the longhands a CSS-wide keyword on them sets, as the converter's
    /// KEYWORD_TARGETS (props.ts).
    static let keywordTargets: [String: [NNProp]] = [
        "listStyle": [.listStyleType, .listStylePosition, .listStyleImage], "flexFlow": [.flexDirection, .flexWrap],
        "placeItems": [.alignItems, .justifyItems], "placeContent": [.alignContent, .justifyContent], "placeSelf": [.alignSelf, .justifySelf],
        "borderSpacing": [.borderSpacingX, .borderSpacingY], "container": [.containerName, .containerType],
        "containIntrinsicSize": [.containIntrinsicHeight, .containIntrinsicWidth], "wordWrap": [.overflowWrap], "textWrap": [.textWrapMode, .textWrapStyle],
        "textIndent": [.textIndent, .textIndentLines],
        "animationRange": [.animationRangeStart, .animationRangeEnd], "scrollTimeline": [.scrollTimelineName, .scrollTimelineAxis],
        "viewTimeline": [.viewTimelineName, .viewTimelineAxis, .viewTimelineInset],
        "gridArea": [.gridRowStart, .gridColumnStart, .gridRowEnd, .gridColumnEnd],
        "gridTemplate": [.gridTemplateRows, .gridTemplateColumns, .gridTemplateAreas],
        "grid": [.gridTemplateRows, .gridTemplateColumns, .gridTemplateAreas, .gridAutoRows, .gridAutoColumns, .gridAutoFlow],
        "gridGap": [.rowGap, .columnGap], "borderImage": [.borderImageSource, .borderImageSlice, .borderImageWidth, .borderImageOutset, .borderImageRepeat],
    ]

    /// Background longhands, one value per layer: like composed values, their vars are left to the resolver.
    public static let layerKeys: Set<String> = ["backgroundSize", "backgroundPosition", "backgroundRepeat", "backgroundClip", "backgroundOrigin", "backgroundAttachment",
                                                 "maskSize", "maskPosition", "maskRepeat", "maskOrigin", "maskClip"]

    /// React DOM's unitless properties (react-dom 19 `unitlessNumbers`): a number is written without `px` (`gridRow: 3`,
    /// `order: 2`, `scale: 1.5`, `animationIterationCount: 2`); every other number is px (0 too, which is 0 either way).
    private static let unitless: Set<String> = [
        "animationIterationCount", "aspectRatio", "borderImageOutset", "borderImageSlice", "borderImageWidth", "boxFlex", "boxFlexGroup",
        "boxOrdinalGroup", "columnCount", "columns", "flex", "flexGrow", "flexPositive", "flexShrink", "flexNegative", "flexOrder",
        "gridArea", "gridRow", "gridRowEnd", "gridRowSpan", "gridRowStart", "gridColumn", "gridColumnEnd", "gridColumnSpan",
        "gridColumnStart", "fontWeight", "lineClamp", "lineHeight", "opacity", "order", "orphans", "scale", "tabSize", "widows",
        "zIndex", "zoom", "fillOpacity", "floodOpacity", "stopOpacity", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit",
        "strokeOpacity", "strokeWidth", "WebkitAnimationIterationCount", "WebkitBoxFlex", "WebkitBoxOrdinalGroup", "WebkitColumnCount",
        "WebkitColumns", "WebkitFlex", "WebkitFlexGrow", "WebkitFlexPositive", "WebkitFlexShrink", "WebkitLineClamp"]

    /// SVG elements (their attributes can be presentation attributes; `a` is left to HTML). By length, then name: every
    /// createElement asks, and hashing the tag for a Set cost every HTML element ~20 ns (Kotlin's Set: the JVM caches a
    /// String's hash).
    public static func isSVG(_ tag: String) -> Bool {
        if tag.utf8.first == 102, tag.hasPrefix("fe") { return true } // filter primitives (feFlood…), feFunc* and feMergeNode
        switch tag.utf8.count {
        case 1: return tag == "g"
        case 3: return tag == "svg" || tag == "use"
        case 4: return tag == "path" || tag == "rect" || tag == "line" || tag == "text" || tag == "defs" || tag == "stop" || tag == "mask"
        case 5: return tag == "tspan" || tag == "image"
        case 6: return tag == "circle" || tag == "symbol" || tag == "switch" || tag == "marker" || tag == "filter"
        case 7: return tag == "ellipse" || tag == "polygon" || tag == "pattern"
        case 8: return tag == "polyline" || tag == "textPath" || tag == "clipPath"
        case 14: return tag == "linearGradient" || tag == "radialGradient"
        default: return false
        }
    }

    /// SVG presentation attributes (SVG 2 §6.6 and the property index), as React names them (camelCase).
    static let presentationNames: Set<String> = ["fill", "fillOpacity", "fillRule", "stroke", "strokeWidth", "strokeOpacity", "strokeLinecap",
                                                 "strokeLinejoin", "strokeMiterlimit", "strokeDasharray", "strokeDashoffset", "stopColor",
                                                 "stopOpacity", "clipPath", "clipRule", "mask", "markerStart", "markerMid", "markerEnd",
                                                 "textAnchor", "dominantBaseline", "vectorEffect", "paintOrder", "color", "opacity", "display",
                                                 "visibility", "fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing",
                                                 "overflow", "pointerEvents", "filter", "maskType", "floodColor", "floodOpacity",
                                                 "colorInterpolationFilters", "lightingColor", "transformOrigin", "textDecoration", "direction"]

    /// `transform-origin: 0 0`, SVG content's default (CSS Transforms 1 §5's UA rule for elements without a CSS layout
    /// box), as the first, lowest declaration of every SVG element but `<svg>`.
    static let svgOrigin = NNDecl(prop: .transformOrigin, value: .list([.number(0), .number(0)]))
    /// `overflow: hidden`, a marker's default (SVG 2's UA rule `marker { overflow: hidden }`), below its attributes and CSS.
    static let markerOverflow = [NNDecl(prop: .overflowX, value: .keyword("hidden")), NNDecl(prop: .overflowY, value: .keyword("hidden"))]

    /// The geometry properties an element's attributes set (SVG 2 §9: cx, cy, r of a circle; cx, cy, rx, ry of an
    /// ellipse; rx, ry of a rect); on other elements (a radialGradient's cx, r) they stay attributes.
    static func isGeometry(_ name: String, _ tag: String) -> Bool {
        switch name {
        case "cx", "cy": return tag == "circle" || tag == "ellipse"
        case "r": return tag == "circle"
        case "rx", "ry": return tag == "ellipse" || tag == "rect"
        case "width", "height": return tag == "rect" // (an svg's: its box's, presentation above)
        case "x", "y": return tag == "rect" || tag == "image" // (a text's are lists, a use's and an svg's stay attributes)
        default: return false
        }
    }

    private static let presentationProps: [String: [NNProp]] = Dictionary(uniqueKeysWithValues: presentationNames.compactMap { n in
        NNProp.byName[n].map { (n, $0) }
    })

    /// An SVG element's presentation attributes (`fill="red"`, React's `strokeWidth={2}`, `stroke-width="2"`) as
    /// declarations: the lowest author-level declarations, below every style rule and the style attribute (SVG 2 §6.6).
    /// An `<svg>`'s width and height are its box's CSS width and height too (an outer svg's are presentation attributes).
    /// `props`: the attributes (strings or numbers).
    public static func presentation(_ props: [String: Any], tag: String, fonts: [String: [NNFontFace]] = [:]) -> [NNDecl] {
        var out: [NNDecl] = tag == "svg" ? [] : [svgOrigin]
        if tag == "marker" { out += markerOverflow }
        for key in props.keys.sorted() {
            let raw = props[key]
            presentation(key: key, number: (raw as? NSNumber)?.doubleValue ?? (raw as? Double), text: raw as? String, tag: tag, fonts: fonts, into: &out)
        }
        return out
    }

    /// One presentation attribute as declarations, appended to `out`; false when `key` is not one. The common values
    /// (numbers, keywords, hex colors) skip the CSS value parser: an icon carries several (lucide's svg: fill, stroke, its
    /// width, caps, joins). A value with `var()` stays CSS text for the resolver, which reads the element's own and its
    /// ancestors' custom properties (shadcn/recharts' `fill="var(--color-desktop)"`, set on the chart's container).
    @discardableResult
    public static func presentation(key: String, number: Double?, text: String?, tag: String, fonts: [String: [NNFontFace]] = [:],
                                    into out: inout [NNDecl]) -> Bool {
        let name = key.utf8.contains(45) ? NNCSSText.camel(key) : key // `stroke-width`
        guard let props = presentationProps[name] ?? (tag == "svg" && (name == "width" || name == "height") || isGeometry(name, tag) ? NNProp.byName[name] : nil)
        else {
            // a shorthand (line, style, color): the CSS parser's declarations
            guard name == "textDecoration" else { return false }
            if let t = text?.trimmingCharacters(in: .whitespaces), !t.isEmpty { out += decls(key: name, raw: t, fonts: fonts) }
            return true
        }
        func add(_ v: NNStyleValue) { for p in props { out.append(NNDecl(prop: p, value: v)) } }
        // a list property: its parser (`center`, `0 100`, a lone `75` keeps the other axis centered; numbers are px)
        // (an invalid one, `left left`, is dropped: the SVG default 0 0 stays)
        if name == "transformOrigin" {
            let t = number.map { "\($0)" } ?? text ?? ""
            if t.contains("var(") { out.append(NNDecl(prop: .transformOrigin, value: .template(t))) }
            else if let v = NNCSSText.plain(.transformOrigin, t) { out.append(NNDecl(prop: .transformOrigin, value: v)) }
            return true
        }
        if let number { add(.number(number)); return true }
        guard let raw = text, let head = raw.utf8.first, let tail = raw.utf8.last else { return text != nil }
        let t = head == 32 || tail == 32 || head == 9 || tail == 9 ? raw.trimmingCharacters(in: .whitespaces) : raw
        if t.isEmpty { return true }
        if name == "fontFamily", !t.contains("var(") { add(.keyword(fontFamily(t, fonts: fonts))); return true }
        let first = t.utf8.first!
        if first == 35, props[0].isColor, let c = NNColor(hex: t) { add(.color(c)); return true } // #hex
        let identifier = t.utf8.allSatisfy { ($0 >= 97 && $0 <= 122) || ($0 >= 65 && $0 <= 90) || $0 == 45 }
        // (font-size keywords, `large` / `smaller`, are sizes: the CSS parser's, as Kotlin's decls route)
        if identifier, props[0] != .fontSize, !props[0].isColor || t == "none" || t == "currentColor" || t.lowercased() == "currentcolor" {
            add(.keyword(t))
            return true
        }
        if (first >= 48 && first <= 57) || first == 46 || first == 45, let n = Double(t) { add(.number(n)); return true }
        if t.utf8.contains(40), t.contains("var(") { add(.template(t)); return true }
        out += decls(key: name, raw: t, fonts: fonts)
        return true
    }

    /// One presentation attribute as declarations; nil when `key` is not one.
    public static func presentation(key: String, number: Double?, text: String?, tag: String, fonts: [String: [NNFontFace]] = [:]) -> [NNDecl]? {
        var out: [NNDecl] = []
        return presentation(key: key, number: number, text: text, tag: tag, fonts: fonts, into: &out) ? out : nil
    }

    /// Keys of a style object whose value is one property's CSS text: a `var()` the `:root` does not define stays for the
    /// resolver (an ancestor's custom property: `style={{ fill: "var(--c)" }}`), as composed values' vars do.
    static func keepsVars(_ key: String) -> Bool {
        guard let props = NNProp.byName[key], props.count == 1, NNCSSText.shorthandTargets[key] == nil else { return false }
        return !["transitionDuration", "transitionDelay", "animationDuration", "animationDelay", "containIntrinsicHeight",
                 "containIntrinsicBlockSize", "containIntrinsicWidth", "containIntrinsicInlineSize"].contains(key)
    }

    /// Keys of a style object whose `var()`s all stay for the resolver, `:root`'s too (NNStyleResolver falls back to them
    /// after the element's and its ancestors'): colors and SVG properties, finished like presentation attributes. Other
    /// properties take `:root`'s values before parsing: the resolver's parser for them knows fewer forms (`16 / 9`).
    static func keepsRootVars(_ key: String) -> Bool {
        guard keepsVars(key), let p = NNProp.byName[key]?.first else { return false }
        return p.isColor || p.rawValue >= NNProp.svgStart
    }
    private static let sides = ["Top", "Right", "Bottom", "Left"]

    static func decls(key: String, raw: Any, fonts: [String: [NNFontFace]]) -> [NNDecl] {
        let text: String
        if let n = raw as? NSNumber {
            if key == "flex" { return n.doubleValue < 0 ? [] : flex(n.doubleValue) }
            if key == "lineHeight" { return [NNDecl(prop: .lineHeight, value: .multiplier(n.doubleValue))] }
            if key == "tabSize" { return [NNDecl(prop: .tabSize, value: .multiplier(n.doubleValue))] } // React writes it unitless
            if key == "order" || key == "zIndex" { // an <integer>: React writes 1.5 as "1.5", which is none
                return n.doubleValue == n.doubleValue.rounded() ? [NNDecl(prop: key == "order" ? .order : .zIndex, value: .number(n.doubleValue))] : []
            }
            text = unitless.contains(key) ? "\(n.doubleValue)" : "\(n.doubleValue)px"
        } else if let s = raw as? String {
            text = s
        } else {
            return []
        }
        // `revert-layer` / `revert` in the style attribute (CSS Cascade 5 §7.3, §7.4; `!important` or not): the style
        // attribute is a layer above the author's, so revert-layer leaves the cascade without the declaration; revert rolls
        // back to the user agent's value (NNStyleResolver.specified)
        switch NNInlineStyle.cssWideKeyword(text) {
        case "revert-layer"?: return []
        case "revert"?: return (NNCSSText.shorthandTargets[key] ?? NNProp.byName[key] ?? []).map { NNDecl(prop: $0, value: .keyword("revert")) }
        default: break
        }
        // a shorthand that still reads vars (the element's or an ancestor's: Cal.diy's inline `background:
        // repeating-linear-gradient(… var(--disabled-gradient-background) …)`) is expanded by the resolver
        // as is a multi-side key (`padding: "8px var(--g)"`, `borderColor: "var(--c)"`: css-small-leftovers (c)): sides split
        // after the substitution, a var's fallback (`var(--p, 3px)`) and a var of several values included
        // (and one with cq* lengths, `background: linear-gradient(green 5cqw, …)`: its container's size per element)
        if text.contains("var(") || NNCSSText.hasContainerUnits(text), let targets = NNCSSText.shorthandTargets[key] ?? NNProp.byName[key].flatMap({ $0.count > 1 ? $0 : nil }) {
            return targets.map { NNDecl(prop: $0, value: .template(NNCSSText.shorthandTemplate(key, text))) }
        }
        // font features and emphasis marks: a CSS-wide keyword as the converter's (unset and revert inherit: all inherited)
        if fontTextKeys.contains(key), let g = globalKeyword(text) {
            let props: [NNProp] = key == "fontVariant" ? fontVariantProps : key == "textEmphasis" ? [.textEmphasisStyle, .textEmphasisColor]
                : key == "fontSynthesis" ? synthesisProps : NNProp.byName[key] ?? []
            return props.map { NNDecl(prop: $0, value: .keyword(g)) }
        }
        // `inherit` / `initial` / `unset` (CSS Cascade 4 §7.3): every longhand the key sets takes the keyword, as the
        // converter types it; the resolver gives `unset` the inherited or the initial value. `all` (§3.2): every property
        if key != "font", let k = cssWideKeyword(text), k == "inherit" || k == "initial" || k == "unset",
           let props = key == "all" ? NNProp.allCases.filter({ $0 != .colorFilter && $0 != .direction && $0 != .unicodeBidi })
            : keywordTargets[key] ?? NNCSSText.shorthandTargets[key] ?? NNProp.byName[key] {
            return props.map { NNDecl(prop: $0, value: .keyword(k)) }
        }
        switch key {
        case "flex": return flex(text)
        case "fontFamily": // (a var() an element sets, next/font's variable class or an ancestor's style: the resolver's)
            return [NNDecl(prop: .fontFamily, value: text.contains("var(") ? .template(text) : .keyword(fontFamily(text, fonts: fonts)))]
        // not drawn, but a stacking context all the same (NNBoxView.isStackingContext), as the converter keeps them
        case "willChange":
            guard let k = willChangeKeywords(text) else { return [] } // invalid: the declaration is dropped
            return (makesStackingContext(key, text) ? [NNDecl(prop: .isolation, value: .keyword("isolate"))] : []) + [NNDecl(prop: .willChange, value: .keyword(k))]
        case "mixBlendMode": // drawn (NNBoxView), and a stacking context as the converter keeps it
            let mode = text.trimmingCharacters(in: .whitespaces).lowercased()
            guard NNCSSText.blendModes.contains(mode) else { return [] }
            return (makesStackingContext(key, text) ? [NNDecl(prop: .isolation, value: .keyword("isolate"))] : []) + [NNDecl(prop: .mixBlendMode, value: .keyword(mode))]
        case "backgroundBlendMode": // one per background layer
            let modes = text.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
            guard modes.allSatisfy(NNCSSText.blendModes.contains) else { return [] }
            return [NNDecl(prop: .backgroundBlendMode, value: .list(modes.map(NNStyleValue.keyword)))]
        case "WebkitTextFillColor": return decls(key: "textFillColor", raw: text, fonts: fonts)
        case "WebkitClipPath": return decls(key: "clipPath", raw: text, fonts: fonts) // the prefixed alias, as the converter's
        case "WebkitBackgroundClip": return decls(key: "backgroundClip", raw: text, fonts: fonts)
        case "wordWrap": return decls(key: "overflowWrap", raw: text, fonts: fonts) // the legacy alias (CSS Text 3 §5.5)
        case "colorScheme": return colorScheme(text).map { [NNDecl(prop: .colorScheme, value: .keyword($0))] } ?? []
        case "lineClamp", "WebkitLineClamp": // a count, or none/auto (no clamp: the converter's 0); else invalid (dropped)
            let t = text.trimmingCharacters(in: .whitespaces).lowercased()
            if let n = Double(t) { return [NNDecl(prop: .numberOfLines, value: .number((n + 0.5).rounded(.down)))] } // Math.round
            return t == "none" || t == "auto" ? [NNDecl(prop: .numberOfLines, value: .number(0))] : []
        case "clip": // the legacy clip (CSS Masking 1 §8) as rect() text; invalid: dropped
            return legacyClip(text).map { [NNDecl(prop: .clip, value: .keyword($0))] } ?? []
        case "clipPath": // a basic shape or a geometry box is a stacking context (Masking 1 §5), as the converter keeps it
            let t = text.trimmingCharacters(in: .whitespaces)
            let stacking = t.lowercased() != "none" && !t.lowercased().hasPrefix("url(")
            let shape: NNStyleValue = t.contains("var(") ? .template(t) : value(t, for: .clipPath)
            return (stacking ? [NNDecl(prop: .isolation, value: .keyword("isolate"))] : []) + [NNDecl(prop: .clipPath, value: shape)]
        case "container": // `<name>+ [/ <type>]` (CSS Conditional 5 §6.3)
            let parts = text.split(separator: "/", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
            guard let name = parts.first, !name.isEmpty else { return [] }
            return [NNDecl(prop: .containerName, value: .keyword(name)),
                    NNDecl(prop: .containerType, value: .keyword(parts.count > 1 ? parts[1].lowercased() : "normal"))]
        case "maskMode", "maskComposite", "WebkitMaskComposite": // per mask layer (Masking 1 §6.2, §6.7), as the converter's
            let words = text.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
            let mode = key == "maskMode", valid = mode ? ["alpha", "luminance", "match-source"] : ["add", "subtract", "intersect", "exclude"]
            guard key != "WebkitMaskComposite", words.allSatisfy(valid.contains) else { return [] }
            return [NNDecl(prop: mode ? .maskMode : .maskComposite, value: .list(words.map { .keyword(mode && $0 != "luminance" ? "alpha" : $0) }))]
        case "cornerShape", "cornerTopLeftShape", "cornerTopRightShape", "cornerBottomRightShape", "cornerBottomLeftShape",
             "cornerStartStartShape", "cornerStartEndShape", "cornerEndStartShape", "cornerEndEndShape": // CSS Borders 4 §5.3
            let props = NNProp.byName[key] ?? [], values = key == "cornerShape" ? sides(words(text)) : [text]
            let k = values.compactMap(cornerShape)
            guard k.count == values.count, k.count == props.count else { return [] } // an invalid value drops the declaration
            return zip(props, k).map { NNDecl(prop: $0, value: .number(max(min($1, 1e9), -1e9))) }
        case "borderImage", "borderImageSource", "borderImageSlice", "borderImageWidth", "borderImageOutset", "borderImageRepeat":
            return borderImage(key, text)
        case "overflowClipMargin": return NNInlineStyle.clipMargin(text).map { [NNDecl(prop: .overflowClipMargin, value: .keyword($0))] } ?? []
        case "contain": return NNContainment.keywords(text).map { [NNDecl(prop: .contain, value: .keyword($0))] } ?? []
        case "maskImage", "WebkitMaskImage": // mask layers (an SVG <mask>'s url(#id) is SVG content's), a stacking context
            guard makesStackingContext(key, text) else { return [NNDecl(prop: .maskImage, value: .keyword("none"))] }
            let layers = text.contains("url(#") || text.contains("url(\"#") || text.contains("url('#") ? [] : [NNDecl(prop: .maskImage, value: .template(text))]
            return [NNDecl(prop: .isolation, value: .keyword("isolate"))] + layers
        case "background": return (NNCSSText.background(text) ?? [:]).sorted { $0.key.rawValue < $1.key.rawValue }.map { NNDecl(prop: $0.key, value: $0.value) }
        case "transition": return transition(text)
        case "gridColumn", "gridRow": return gridPlacement(key, text)
        // the legacy gutter aliases (CSS Box Alignment 3 §8.3)
        case "gridGap", "gridRowGap", "gridColumnGap":
            return decls(key: key == "gridGap" ? "gap" : key == "gridRowGap" ? "rowGap" : "columnGap", raw: text, fonts: fonts)
        case "gridTemplate", "grid": return gridTemplate(key, text)
        case "gridArea": // row-start / column-start / row-end / column-end; an omitted line is auto, or a name the line it
            // pairs with is (Grid §8.4: `grid-area: main` is main on all four)
            // (invalid lines: no declarations, so a template is unset, an inline value dropped, as in Chrome)
            guard let lines = NNCSSText.gridLines(text, most: 4) else { return [] }
            var values: [NNStyleValue] = []
            for i in 0..<4 { values.append(i < lines.count ? lines[i] : omittedLine(values[i == 1 ? 0 : i - 2])) }
            return zip([NNProp.gridRowStart, .gridColumnStart, .gridRowEnd, .gridColumnEnd], values).map { NNDecl(prop: $0, value: $1) }
        case "outline": return (NNCSSText.shorthand("outline", text) ?? [:]).sorted { $0.key.rawValue < $1.key.rawValue }.map { NNDecl(prop: $0.key, value: $0.value) }
        case "margin", "padding", "borderWidth", "borderStyle", "borderColor", "inset":
            return boxSides(key, text)
        case "borderRadius": // `10px 20px / 5px`: the horizontal radii, then the vertical ones (as the converter's)
            let halves = text.split(separator: "/", maxSplits: 1).map(String.init)
            let x = sides(words(halves.first ?? text)), y = halves.count > 1 ? sides(words(halves[1])) : x
            guard x.count == 4, y.count == 4 else { return [] }
            return NNProp.radii.enumerated().map { i, p in NNDecl(prop: p, value: radius(x[i], y[i], for: p)) }
        case "borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius",
             "borderStartStartRadius", "borderStartEndRadius", "borderEndStartRadius", "borderEndEndRadius": // `10px 20px`
            guard let p = NNProp.byName[key]?.first else { return [] }
            let v = words(text)
            guard let first = v.first else { return [] }
            return [NNDecl(prop: p, value: radius(first, v.count > 1 ? v[1] : first, for: p))]
        case "marginInline", "paddingInline", "marginBlock", "paddingBlock", "insetInline", "insetBlock":
            let base = key.hasPrefix("margin") ? "margin" : key.hasPrefix("padding") ? "padding" : ""
            let pair = key.hasSuffix("Inline") ? ["Left", "Right"] : ["Top", "Bottom"]
            let values = words(text)
            return pair.enumerated().compactMap { i, side in
                guard let prop = NNProp.byName[base.isEmpty ? side.lowercased() : base + side]?.first,
                      let v = values.indices.contains(i) ? values[i] : values.first else { return nil }
                return NNDecl(prop: prop, value: value(v, for: prop))
            }
        case "gap", "overflow", "overscrollBehavior": // row/column, x/y: one value sets both
            let props: [NNProp] = key == "gap" ? [.rowGap, .columnGap] : key == "overflow" ? [.overflowX, .overflowY] : [.overscrollBehaviorX, .overscrollBehaviorY]
            let v = words(text)
            guard let first = v.first else { return [] }
            return [NNDecl(prop: props[0], value: value(first, for: props[0])), NNDecl(prop: props[1], value: value(v.count > 1 ? v[1] : first, for: props[1]))]
        case "placeItems", "placeContent", "placeSelf": // align then justify
            let props: [NNProp] = key == "placeItems" ? [.alignItems, .justifyItems] : key == "placeContent" ? [.alignContent, .justifyContent] : [.alignSelf, .justifySelf]
            // a value's `safe` / `unsafe` / `first` / `last` goes with its keyword (`safe center unsafe end`)
            let v = words(text).reduce(into: [String]()) { out, w in
                if let last = out.last, ["safe", "unsafe", "first", "last"].contains(last) { out[out.count - 1] += " " + w } else { out.append(w) }
            }
            guard let first = v.first else { return [] }
            return [NNDecl(prop: props[0], value: value(first, for: props[0])), NNDecl(prop: props[1], value: value(v.count > 1 ? v[1] : first, for: props[1]))]
        case "flexFlow":
            var out: [NNDecl] = []
            for w in words(text) {
                if w.hasPrefix("row") || w.hasPrefix("column") { out.append(NNDecl(prop: .flexDirection, value: .keyword(w))) }
                else if w == "wrap" || w == "nowrap" || w == "wrap-reverse" { out.append(NNDecl(prop: .flexWrap, value: .keyword(w))) }
            }
            return out
        case "font": return font(text, fonts: fonts)
        // font features (DOM/NNFonts.features): typed as the converter types them, an invalid value dropped
        case "fontVariant": return fontVariant(text)
        case "fontVariantLigatures", "fontVariantCaps", "fontVariantNumeric", "fontVariantEastAsian", "fontVariantPosition":
            guard let prop = NNProp.byName[key]?.first, let v = fontVariantValue(prop, text) else { return [] }
            return [NNDecl(prop: prop, value: .keyword(v))]
        // emphasis marks: the style as the converter's mark character, the shorthand's color, the over/under side
        case "textEmphasisStyle": return emphasisMark(text).map { [NNDecl(prop: .textEmphasisStyle, value: .keyword($0))] } ?? []
        case "textEmphasis":
            var mark: [String] = [], color: NNStyleValue = .keyword("currentColor")
            for w in words(text) {
                if w.lowercased() != "currentcolor", let c = NNColor(css: w) { color = .color(c) } else if w.lowercased() != "currentcolor" { mark.append(w) }
            }
            guard let m = mark.isEmpty ? "none" : emphasisMark(mark.joined(separator: " ")) else { return [] }
            return [NNDecl(prop: .textEmphasisStyle, value: .keyword(m)), NNDecl(prop: .textEmphasisColor, value: color)]
        case "textEmphasisPosition":
            let side = words(text).map { $0.lowercased() }.first { $0 == "over" || $0 == "under" }
            return side.map { [NNDecl(prop: .textEmphasisPosition, value: .keyword($0))] } ?? []
        case "fontFeatureSettings": return featureSettings(text).map { [NNDecl(prop: .fontFeatureSettings, value: .keyword($0))] } ?? []
        // font-synthesis (the converter's fontSynthesis): the shorthand lists what may be synthesized, a longhand auto | none
        case "fontSynthesis":
            let w = words(text).map { $0.lowercased() }, kinds = ["weight", "style", "small-caps", "position"]
            guard !w.isEmpty, w == ["none"] || (w.allSatisfy(kinds.contains) && Set(w).count == w.count) else { return [] }
            return synthesisProps.enumerated().map { NNDecl(prop: $1, value: .keyword(w.contains(kinds[$0]) ? "auto" : "none")) }
        case "fontSynthesisWeight", "fontSynthesisStyle", "fontSynthesisSmallCaps":
            let k = text.trimmingCharacters(in: .whitespaces).lowercased()
            guard k == "auto" || k == "none", let prop = NNProp.byName[key]?.first else { return [] }
            return [NNDecl(prop: prop, value: .keyword(k))]
        case "fontVariationSettings": return variationSettings(text).map { [NNDecl(prop: .fontVariationSettings, value: .keyword($0))] } ?? []
        case "textDecorationSkipInk":
            let k = text.trimmingCharacters(in: .whitespaces).lowercased()
            return ["auto", "none", "all"].contains(k) ? [NNDecl(prop: .textDecorationSkipInk, value: .keyword(k == "none" ? "none" : "auto"))] : []
        case "fontKerning":
            let k = text.trimmingCharacters(in: .whitespaces).lowercased()
            return ["auto", "normal", "none"].contains(k) ? [NNDecl(prop: .fontKerning, value: .keyword(k))] : []
        // font-size-adjust, font-stretch / font-width, line-break as the converter types them (props.ts)
        case "fontSizeAdjust": return fontSizeAdjust(text).map { [NNDecl(prop: .fontSizeAdjust, value: .keyword($0))] } ?? []
        case "fontStretch", "fontWidth": return fontStretch(text).map { [NNDecl(prop: .fontStretch, value: .number($0))] } ?? []
        case "lineBreak":
            let k = text.trimmingCharacters(in: .whitespaces).lowercased()
            return ["auto", "loose", "normal", "strict", "anywhere"].contains(k) ? [NNDecl(prop: .lineBreak, value: .keyword(k))] : []
        // newer text properties as the converter types them (props.ts textKeyword); an invalid value is dropped
        case "textUnderlinePosition", "textAutospace", "fontVariantEmoji", "mathDepth", "zoom":
            guard let prop = NNProp.byName[key]?.first, let v = textKeyword(key, text) else { return [] }
            return [NNDecl(prop: prop, value: v)]
        case "textDecoration": // line(s), style, color, thickness: the ones left out at their initial values (as the converter)
            var lines: [String] = []
            var style = NNStyleValue.keyword("solid"), color = NNStyleValue.keyword("currentColor"), thickness = NNStyleValue.keyword("auto")
            for w in words(text) {
                let lower = w.lowercased()
                if ["underline", "overline", "line-through", "none"].contains(lower) { lines.append(lower) }
                else if ["solid", "double", "dotted", "dashed", "wavy"].contains(lower) { style = .keyword(lower) }
                else if lower == "auto" || lower == "from-font" { thickness = .keyword(lower) }
                else if lower.first.map({ "0123456789.+-".contains($0) }) == true || lower.hasPrefix("calc(") {
                    if let t = decls(key: "textDecorationThickness", raw: w, fonts: fonts).first?.value { thickness = t }
                }
                else if lower != "currentcolor", let c = NNColor(css: w) { color = .color(c) }
            }
            return [NNDecl(prop: .textDecorationLine, value: .keyword(lines.isEmpty ? "none" : lines.joined(separator: " "))),
                    NNDecl(prop: .textDecorationStyle, value: style), NNDecl(prop: .textDecorationColor, value: color),
                    NNDecl(prop: .textDecorationThickness, value: thickness)]
        case "listStyle": // type and position (an image is not drawn); `none` is the type, a string marker JSON-quoted
            var type: String?, position = "outside"
            for t in NNCSSText.tokenize(text).first ?? [] {
                switch t {
                case .ident(let w) where w == "inside" || w == "outside": position = w
                case .ident(let w) where type == nil: type = words(text).first { $0.lowercased() == w } ?? w // names keep their case
                case .string(let s) where type == nil: type = NNCSSText.jsonQuoted(s)
                default: break
                }
            }
            return [NNDecl(prop: .listStyleType, value: .keyword(type ?? "disc")), NNDecl(prop: .listStylePosition, value: .keyword(position))]
        case "listStyleType": // a counter style name as written, or a string marker JSON-quoted as the converter writes it
            let t = text.trimmingCharacters(in: .whitespaces)
            guard t.first == "\"" || t.first == "'" else { return t.isEmpty ? [] : [NNDecl(prop: .listStyleType, value: .keyword(t))] }
            guard case .string(let s)? = NNCSSText.tokenize(t).first?.first else { return [] }
            return [NNDecl(prop: .listStyleType, value: .keyword(NNCSSText.jsonQuoted(s)))]
        case "textWrap": // text-wrap-mode and text-wrap-style
            var out: [NNDecl] = []
            for w in words(text) {
                if w == "wrap" || w == "nowrap" { out.append(NNDecl(prop: .textWrapMode, value: .keyword(w))) }
                else if ["auto", "balance", "pretty", "stable"].contains(w) {
                    out.append(NNDecl(prop: .textWrapStyle, value: .keyword(w)))
                    if !out.contains(where: { $0.prop == .textWrapMode }) { out.append(NNDecl(prop: .textWrapMode, value: .keyword("wrap"))) }
                }
            }
            return out
        case "containIntrinsicSize", "containIntrinsicHeight", "containIntrinsicBlockSize", "containIntrinsicWidth", "containIntrinsicInlineSize":
            // `[auto]? <length> | none`, for the size shorthand once or twice (width, then height)
            let sizes = text.split(separator: " ").filter { $0 != "auto" }.map(String.init)
            let width = key == "containIntrinsicSize" || key == "containIntrinsicWidth" || key == "containIntrinsicInlineSize"
            let height = key == "containIntrinsicSize" ? sizes.count > 1 ? sizes[1] : sizes.first : width ? nil : sizes.first
            return (width ? sizes.first.map { [NNDecl(prop: .containIntrinsicWidth, value: NNStyleValue.parse($0, for: .containIntrinsicWidth))] } ?? [] : [])
                + (height.map { [NNDecl(prop: .containIntrinsicHeight, value: NNStyleValue.parse($0, for: .containIntrinsicHeight))] } ?? [])
        case "borderSpacing": // `<x> <y>?`, a calc() as one word (Tailwind's `calc(4px * 4) 4px`, from a template)
            let v = words(text)
            guard let x = v.first, v.count <= 2 else { return [] }
            return [NNDecl(prop: .borderSpacingX, value: value(x, for: .borderSpacingX)),
                    NNDecl(prop: .borderSpacingY, value: value(v.count > 1 ? v[1] : x, for: .borderSpacingY))]
        case "animationRange": // `0 120px, entry 10% exit`: start and end per animation (one value: the end is `normal`, or
            // the start's range at 100%)
            let ranges = ["cover", "contain", "entry", "exit", "entry-crossing", "exit-crossing", "scroll"]
            var starts: [String] = [], ends: [String] = []
            for part in text.split(separator: ",") {
                var w = part.split(separator: " ").map(String.init)
                func edge() -> String? {
                    guard let a = w.first else { return nil }
                    w.removeFirst()
                    guard ranges.contains(a), let b = w.first, !ranges.contains(b) else { return a }
                    w.removeFirst()
                    return a + " " + b
                }
                guard let start = edge() else { return [] }
                let end = edge() ?? start.split(separator: " ").first.map { ranges.contains(String($0)) ? "\($0) 100%" : "normal" } ?? "normal"
                guard w.isEmpty else { return [] }
                starts.append(start); ends.append(end)
            }
            return [NNDecl(prop: .animationRangeStart, value: value(starts.joined(separator: ","), for: .animationRangeStart)),
                    NNDecl(prop: .animationRangeEnd, value: value(ends.joined(separator: ","), for: .animationRangeEnd))]
        case "viewTimeline": // `--name [axis] [inset{1,2}]`
            let ws = words(text)
            guard let name = ws.first else { return [] }
            let axis = ws.dropFirst().filter { ["block", "inline", "x", "y"].contains($0) }, insets = ws.dropFirst().filter { !axis.contains($0) }
            guard axis.count <= 1, insets.count <= 2 else { return [] }
            return [NNDecl(prop: .viewTimelineName, value: value(name, for: .viewTimelineName)),
                    NNDecl(prop: .viewTimelineAxis, value: value(axis.first ?? "block", for: .viewTimelineAxis)),
                    NNDecl(prop: .viewTimelineInset, value: value(insets.isEmpty ? "auto" : insets.joined(separator: " "), for: .viewTimelineInset))]
        case "scrollTimeline": // `--name [axis]`
            let ws = words(text)
            guard let name = ws.first, ws.count <= 2 else { return [] }
            return [NNDecl(prop: .scrollTimelineName, value: value(name, for: .scrollTimelineName)),
                    NNDecl(prop: .scrollTimelineAxis, value: value(ws.count > 1 ? ws[1] : "block", for: .scrollTimelineAxis))]
        case "animation": // `style={{animation: "spin 1s linear infinite"}}`: the shorthand's longhand lists
            return (NNCSSText.animation(text) ?? [:]).map { NNDecl(prop: $0.key, value: $0.value) }
        case _ where layerKeys.contains(key):
            // per-layer lists, as the table's (`backgroundSize: "12px 12px"`); with a var(), finished by the resolver
            guard let prop = NNProp.byName[key]?.first else { return [] }
            if text.contains("var(") { return [NNDecl(prop: prop, value: .template(text))] }
            return NNCSSText.backgroundLayers(prop, NNCSSText.tokenize(text)).map { [NNDecl(prop: prop, value: $0)] } ?? []
        case _ where NNCSSText.borderShorthands[key] != nil: return border(text, sides: NNCSSText.borderShorthands[key]!)
        case "textIndent": // the length, and `hanging` (CSS Text 3 §8.1) as the converter's textIndentLines (`each-line` not built)
            let ws = words(text), kept = ws.filter { !["hanging", "each-line"].contains($0.lowercased()) }, rest = kept.joined(separator: " ")
            guard !kept.isEmpty, ws.count - kept.count <= 2 else { return [] }
            let hanging = ws.contains { $0.lowercased() == "hanging" }
            return [NNDecl(prop: .textIndent, value: rest.contains("var(") ? .template(rest) : value(rest, for: .textIndent)),
                    NNDecl(prop: .textIndentLines, value: .keyword(hanging ? "hanging" : "normal"))]
        case "transitionDuration", "transitionDelay":
            // CSS times ("400ms", "0.2s") → seconds, as the table stores them
            guard let prop = NNProp.byName[key]?.first else { return [] }
            let t = text.trimmingCharacters(in: .whitespaces)
            let seconds = t.hasSuffix("ms") ? Double(t.dropLast(2)).map { $0 / 1000 } : t.hasSuffix("s") ? Double(t.dropLast()) : Double(t)
            return seconds.map { [NNDecl(prop: prop, value: .number($0))] } ?? []
        default:
            guard let props = NNProp.byName[key] else { return [] }
            if key == "flexGrow" || key == "flexShrink", let n = Double(text), n < 0 { return [] } // invalid (Flexbox §7.3)
            // shadows, transforms, filters, gradients, and values reading an ancestor's custom property: CSS text the
            // resolver finishes like the table's templates
            let late = text.utf8.contains(40) && text.contains("var(")
            if !late, props.count == 1, case let p = props[0], p == .flexBasis || p == .order || p == .zIndex { // invalid ones drop
                var v = value(text, for: p)
                if p == .flexBasis { // (a constant `min(…)` typed here, its clamp at 0 too)
                    if case .keyword = v, text.contains("("), !text.contains("%"), !NNEnvLength.hasRelativeLength(text) { v = NNCSSText.plain(p, text) ?? v }
                    return NNCSSText.flexBasis(v, text).map { [NNDecl(prop: p, value: $0)] } ?? []
                }
                return NNCSSText.plain(p, text) == nil && !text.contains("(") ? [] : [NNDecl(prop: p, value: v)]
            }
            return props.map { NNDecl(prop: $0, value: $0.isComposed || late ? .template(text) : value(text, for: $0)) }
        }
    }

    /// `grid-template` / `grid` as `<rows> / <columns>` or the areas form (`"a b" 40px "c d" / 1fr 1fr`; Grid §7.4, §7.8),
    /// line names kept, as the converter does; `grid` also resets the implicit grid. `auto-flow` is not typed (dropped).
    static func gridTemplate(_ key: String, _ text: String) -> [NNDecl] {
        let parts = text.split(separator: "/", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
        guard !text.contains("auto-flow") else { return [] }
        var out: [NNDecl]
        if text.contains("\"") || text.contains("'") {
            guard parts.count <= 2, let rows = NNCSSText.gridTemplateAreasForm(parts[0]) else { return [] }
            out = [NNDecl(prop: .gridTemplateRows, value: rows.tracks),
                   NNDecl(prop: .gridTemplateColumns, value: parts.count == 2 ? value(parts[1], for: .gridTemplateColumns) : .list([])),
                   NNDecl(prop: .gridTemplateAreas, value: rows.areas)]
        } else {
            guard parts.count == 2, !parts.contains(where: \.isEmpty) else { return [] }
            out = [NNDecl(prop: .gridTemplateRows, value: value(parts[0], for: .gridTemplateRows)),
                   NNDecl(prop: .gridTemplateColumns, value: value(parts[1], for: .gridTemplateColumns)),
                   NNDecl(prop: .gridTemplateAreas, value: .list([]))]
        }
        if key == "grid" {
            out += [NNDecl(prop: .gridAutoRows, value: .list([])), NNDecl(prop: .gridAutoColumns, value: .list([])), NNDecl(prop: .gridAutoFlow, value: .keyword("row"))]
        }
        return out
    }

    /// `<font size>` (HTML §15.3.4's legacy font size): `N`, `+N` or `-N` (from 3), clamped to 1–7, as the absolute
    /// font-size keywords x-small … xxx-large in px (Chrome's: 10, 13, 16, 18, 24, 32, 48); nil when not a size. Digits
    /// past the 32-bit range read 0, as Chrome's (`size="100000000000000000000"`, React's text of `{1e20}`: 10 px; `+1e20`,
    /// `-1e20`: 16 px; MAIN trapped in `Int(1e20)`). A number prop is the text React writes (`1e21` → "1e+21": 1). `color`
    /// and `face` are not mapped. Android: NNInlineStyle.legacyFontSize.
    static func legacyFontSize(_ v: NNValue?) -> Double? {
        let t: String
        switch v {
        case .string(let s)?: t = s.trimmingCharacters(in: .whitespaces)
        case .number(let n)? where n.isFinite:
            let m = (abs(n) >= 1e21 ? n / pow(10, floor(log10(abs(n)))) : n).rounded(.towardZero)
            t = m == 0 ? "0" : String(format: "%.0f", m)
        default: return nil
        }
        let sign = t.first == "+" ? 1 : t.first == "-" ? -1 : 0
        let all = t.dropFirst(sign == 0 ? 0 : 1).prefix { $0.isASCII && $0.isNumber }, digits = all.drop { $0 == "0" }
        guard !all.isEmpty else { return nil }
        let n = digits.count > 10 ? 0 : Int(digits).map { $0 > Int(Int32.max) ? 0 : $0 } ?? 0
        let size = min(7, max(1, sign == 0 ? n : 3 + sign * n))
        return [10, 13, 16, 18, 24, 32, 48][size - 1]
    }

    /// `overflow-clip-margin` as the converter writes it (`clipMarginKeywords`): `<box> <px>px`, or `<box> <n><unit>` with
    /// a font-relative or viewport unit the resolver computes (`content-box 1em`: NNStyleResolver); nil when invalid.
    static func clipMargin(_ text: String) -> String? {
        let boxes = ["content-box", "padding-box", "border-box"]
        var box: String?, px: Double?, relative: String?
        for w in text.lowercased().split(separator: " ").map(String.init) {
            if boxes.contains(w), box == nil { box = w; continue }
            guard px == nil, relative == nil else { return nil }
            if w.hasSuffix("rem"), let n = Double(w.dropLast(3)), n.isFinite { px = n * 16 }
            else if w.hasSuffix("px"), let n = Double(w.dropLast(2)), n.isFinite { px = n }
            else if let n = Double(w), n == 0 { px = 0 }
            else if let u = clipMarginUnits.first(where: { w.hasSuffix($0) }), Double(w.dropLast(u.count)) != nil { relative = w }
            else { return nil }
        }
        guard box != nil || px != nil || relative != nil else { return nil } // negative: a smaller clip (as Chrome 157)
        if let relative { return "\(box ?? "padding-box") \(relative)" }
        let n = px ?? 0
        return "\(box ?? "padding-box") \(n.wholeText)px"
    }
    private static let clipMarginUnits = ["vmin", "vmax", "cap", "em", "ex", "ch", "ic", "lh", "vw", "vh"]

    /// `will-change` of a property that makes a stacking context, `mix-blend-mode` other than normal, a `mask-image`
    /// (the converter's `stackingMarker`).
    private static func makesStackingContext(_ key: String, _ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespaces).lowercased()
        switch key {
        case "willChange":
            return t.split(separator: ",").contains { stackingWillChange.contains($0.trimmingCharacters(in: .whitespaces)) }
        case "mixBlendMode": return t != "normal" && !t.isEmpty
        default: return t != "none" && !t.isEmpty
        }
    }

    /// The legacy `clip` (CSS Masking 1 §8): `auto`, or `rect(<top>, <right>, <bottom>, <left>)` with lengths or `auto`
    /// (commas, or spaces throughout) as `rect(t r b l)`, the rect() basic shape (each from the border box's top or left
    /// edge, `auto` its own edge); nil when invalid. The converter's twin: props.ts legacyClip.
    static func legacyClip(_ text: String) -> String? {
        let t = text.trimmingCharacters(in: .whitespaces).lowercased()
        if t == "auto" { return t }
        guard t.hasPrefix("rect("), t.hasSuffix(")") else { return nil }
        let inner = t.dropFirst(5).dropLast().trimmingCharacters(in: .whitespaces)
        let parts = inner.contains(",") ? inner.split(separator: ",", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
            : inner.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" }).map(String.init)
        func length(_ p: String) -> Bool { legacyLength.firstMatch(in: p, range: NSRange(p.startIndex..., in: p)) != nil }
        guard parts.count == 4, parts.allSatisfy(length) else { return nil }
        return "rect(\(parts.joined(separator: " ")))"
    }

    private static let legacyLength = try! NSRegularExpression(pattern: "^(auto|0|-?(\\d+\\.?\\d*|\\.\\d+)(px|em|rem|ex|ch|vw|vh|vmin|vmax|cm|mm|q|in|pt|pc))$")

    /// `will-change` as the converter types it (props.ts willChangeKeywords): `auto`, or the features lower-cased and
    /// space-separated; nil when invalid (an item that is not one identifier, a reserved word in a list).
    static func willChangeKeywords(_ text: String) -> String? {
        let items = text.lowercased().split(separator: ",", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
        let ident = { (w: String) in !w.isEmpty && w.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" } && !(w.first?.isNumber ?? true) }
        guard items.allSatisfy(ident) else { return nil }
        if items == ["auto"] { return "auto" }
        let reserved: Set<String> = ["auto", "none", "all", "will-change", "initial", "inherit", "unset", "revert", "revert-layer", "default"]
        return items.contains(where: reserved.contains) ? nil : items.joined(separator: " ")
    }

    /// `will-change` values that make a stacking context (Will Change §2.1: the properties whose non-initial values do).
    static let stackingWillChange: Set<String> = ["opacity", "transform", "translate", "rotate", "scale", "filter", "backdrop-filter",
                                                  "perspective", "clip-path", "mask", "mask-image", "mask-border", "mix-blend-mode",
                                                  "isolation", "contain"]

    /// One value as the table types it: the table's simple forms (`NNStyleValue.parse`), else the converter's other
    /// shapes as runtime CSS text has them (`NNCSSText.plain`: `16 / 9`, grid tracks, `span 2`, `start`, `calc(2 * 8px)`,
    /// `larger`). A keyword it cannot type (`auto`, `max(10px, 5vw)`) stays as it was.
    /// A corner's radii: one value when equal, else `{x, y}` (the converter's form, NNCorners).
    private static func radius(_ x: String, _ y: String, for prop: NNProp) -> NNStyleValue {
        let h = value(x, for: prop)
        if x == y { return h }
        return .object(["x": h, "y": value(y, for: prop)])
    }

    private static func value(_ text: String, for prop: NNProp) -> NNStyleValue {
        if listProps.contains(prop) || typedFirst.contains(prop) { return NNCSSText.plain(prop, text) ?? NNStyleValue.parse(text, for: prop) } // one entry per item
        let v = NNStyleValue.parse(text, for: prop)
        // a color typed only for the element (`light-dark()`, a relative color from currentcolor): finished by the
        // resolver as the table's templates are
        if prop.isColor, case .keyword(let k) = v, k.contains("(") { return .template(k) }
        // stretch's prefixed aliases on size properties, as the converter writes them (Sizing 4 §3.1; wpt-flexgrid-4)
        if case .keyword(let k) = v, sizeProps.contains(prop), ["-webkit-fill-available", "-moz-available"].contains(k.lowercased()) { return .keyword("stretch") }
        guard case .keyword(let k) = v, !NNEnvLength.isRuntime(k), let typed = NNCSSText.plain(prop, k) else { return v }
        if case .keyword(let t) = typed, t.lowercased() == k.lowercased() { return v } // as written (`currentColor`)
        return typed
    }

    /// Properties whose one-value forms the table types otherwise than NNStyleValue.parse: origins as `[x, y]`, an
    /// <integer> calc() rounded, border widths' keywords, `oblique <angle>`, mask boxes, quotes as a list.
    private static let typedFirst: Set<NNProp> = [.transformOrigin, .perspectiveOrigin, .zIndex, .order, .flexGrow, .flexShrink, .outlineWidth, .borderTopWidth,
                                                  .borderRightWidth, .borderBottomWidth, .borderLeftWidth, .fontStyle, .maskClip, .maskOrigin,
                                                  .backgroundClip, .backgroundOrigin, .quotes, .textIndent, .objectPosition]
    private static let sizeProps: Set<NNProp> = [.width, .height, .minWidth, .minHeight, .maxWidth, .maxHeight]

    /// Properties the table holds as lists even for one value (grid tracks, animations, transitioned properties).
    private static let listProps: Set<NNProp> = [.gridTemplateColumns, .gridTemplateRows, .gridAutoColumns, .gridAutoRows, .gridTemplateAreas, .transitionProperty,
                                                 .animationName, .animationDuration, .animationDelay, .animationTimingFunction,
                                                 .animationIterationCount, .animationDirection, .animationFillMode,
                                                 .animationPlayState, .animationTimeline, .animationRangeStart, .animationRangeEnd, .viewTimelineInset]

    /// The `font` shorthand (CSS Fonts 4 §2.8): [style] [variant] [weight] [stretch] size[/line-height] family; what it
    /// leaves out is reset (normal style and weight, `line-height: normal`), as the converter types it. A system font
    /// keyword (`caption`, `menu`…) or a missing size is invalid.
    private static func font(_ text: String, fonts: [String: [NNFontFace]]) -> [NNDecl] {
        // a CSS-wide keyword (`font: inherit` on a form control: next-learn) sets the longhands the converter sets
        let keyword = text.trimmingCharacters(in: .whitespaces).lowercased()
        if ["inherit", "initial", "unset"].contains(keyword) {
            let k: NNStyleValue = .keyword(keyword == "initial" ? "initial" : "inherit") // the font longhands inherit
            return [.fontFamily, .fontSize, .fontWeight, .fontStyle, .lineHeight, .fontStretch, .fontSizeAdjust].map { NNDecl(prop: $0, value: k) }
        }
        // Safari's Dynamic Type opt-in (`font: -apple-system-body`): the text style's font (the converter's textStyleProps;
        // Android drops it as Chrome does)
        if keyword.hasPrefix("-apple-system-"), !keyword.contains(" ") {
            return [NNDecl(prop: .fontFamily, value: .keyword("system")), NNDecl(prop: .fontSize, value: .keyword(keyword)),
                    NNDecl(prop: .fontWeight, value: .number(["-apple-system-headline", "-apple-system-short-headline"].contains(keyword) ? 590 : keyword == "-apple-system-title4" ? 860 : 400)),
                    NNDecl(prop: .fontStyle, value: .keyword("normal")), NNDecl(prop: .lineHeight, value: .keyword("normal"))]
        }
        let parts = words(text)
        var style = "normal", weight: NNStyleValue = .number(400), caps = "normal", i = 0, stretch = 100.0
        while i < parts.count {
            let w = parts[i].lowercased()
            if w == "italic" || w == "oblique" {
                style = w
                // `oblique <angle>` (CSS Fonts 4 §2.4): the angle is not drawn (the converter's font-style)
                if w == "oblique", i + 1 < parts.count, ["deg", "rad", "grad", "turn"].contains(where: parts[i + 1].lowercased().hasSuffix) { i += 1 }
            }
            else if w == "small-caps" { caps = w }
            else if w == "bold" { weight = .number(700) }
            else if w == "bolder" || w == "lighter" { weight = .keyword(w) }
            else if let n = Double(w), n >= 1, n <= 1000 { weight = .number(n) }
            else if let s = stretchKeywords[w], w != "normal" { stretch = s }
            else if !["normal", "small-caps"].contains(w) { break }
            i += 1
        }
        guard i < parts.count - 1 || (i == parts.count - 1 && parts[i].contains("/")) else { return [] }
        // A division inside calc() belongs to the size, not the line height.
        var depth = 0
        let sizeAndLine = parts[i].split(maxSplits: 1, omittingEmptySubsequences: false) { ch in
            if ch == "(" { depth += 1 } else if ch == ")" { depth -= 1 }
            return ch == "/" && depth == 0
        }.map(String.init)
        var rest = parts[(i + 1)...].joined(separator: " ")
        var line: String? = sizeAndLine.count > 1 ? sizeAndLine[1] : nil
        if line == nil, rest.hasPrefix("/") { // `12px / 1.5 Arial`
            let after = rest.dropFirst().trimmingCharacters(in: .whitespaces)
            let lineWord = after.prefix { $0 != " " }
            line = String(lineWord)
            rest = after.dropFirst(lineWord.count).trimmingCharacters(in: .whitespaces)
        }
        let size = value(sizeAndLine[0], for: .fontSize)
        guard !rest.isEmpty, size.keyword.map(NNEnvLength.isRuntime) ?? true else { return [] }
        let lineHeight: NNStyleValue = line.map { NNStyleValue.parse($0, for: .lineHeight) } ?? .keyword("normal")
        // the shorthand resets the font-variant longhands and font-kerning (CSS Fonts 4 §2.8), as the converter
        return [NNDecl(prop: .fontStyle, value: .keyword(style)), NNDecl(prop: .fontWeight, value: weight), NNDecl(prop: .fontSize, value: size),
                NNDecl(prop: .lineHeight, value: lineHeight), NNDecl(prop: .fontFamily, value: .keyword(fontFamily(rest, fonts: fonts)))]
            + fontVariantProps.map { NNDecl(prop: $0, value: .keyword($0 == .fontVariantCaps ? caps : "normal")) }
            + [NNDecl(prop: .fontKerning, value: .keyword("auto")), NNDecl(prop: .fontStretch, value: .number(stretch)),
               NNDecl(prop: .fontSizeAdjust, value: .keyword("none")), NNDecl(prop: .fontVariantAlternates, value: .keyword("normal")),
               NNDecl(prop: .fontVariantEmoji, value: .keyword("normal"))]
    }

    /// `font-stretch` keywords as percentages (CSS Fonts 4 §2.3); props.ts fontStretch.
    static let stretchKeywords: [String: Double] = ["ultra-condensed": 50, "extra-condensed": 62.5, "condensed": 75, "semi-condensed": 87.5,
        "normal": 100, "semi-expanded": 112.5, "expanded": 125, "extra-expanded": 150, "ultra-expanded": 200]
    static func fontStretch(_ text: String) -> Double? {
        let t = text.trimmingCharacters(in: .whitespaces).lowercased()
        if t.hasSuffix("%"), let n = Double(t.dropLast()), n >= 0 { return n }
        return stretchKeywords[t]
    }
    /// A newer text property's value as props.ts textKeyword types it (Chrome 157's grammar), nil when invalid.
    static func textKeyword(_ key: String, _ text: String) -> NNStyleValue? {
        let k = text.lowercased().split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" }).joined(separator: " ")
        switch key {
        case "textUnderlinePosition":
            if ["auto", "from-font", "under"].contains(k) { return .keyword(k) }
            let w = k.split(separator: " ").map(String.init)
            let side = w.filter { $0 == "left" || $0 == "right" }, rest = w.filter { $0 != "left" && $0 != "right" }
            guard side.count == 1, rest.count <= 1, rest.first.map({ $0 == "under" || ($0 == "from-font" && w[0] == "from-font") }) ?? true else { return nil }
            return .keyword(rest.first ?? "auto")
        case "textAutospace": return k == "normal" || k == "no-autospace" ? .keyword(k) : nil
        case "fontVariantEmoji": return ["normal", "text", "emoji", "unicode"].contains(k) ? .keyword(k) : nil
        case "mathDepth":
            if let n = Int(k) { return .number(Double(n)) }
            if k == "auto-add" { return .keyword(k) }
            guard k.hasPrefix("add("), k.hasSuffix(")"), let n = Int(k.dropFirst(4).dropLast().trimmingCharacters(in: .whitespaces)) else { return nil }
            return .keyword("add(\(n))")
        case "zoom": // a number or percentage ≥ 0, `normal` (props.ts textKeyword): 0 is 1
            if k == "normal" { return .number(1) }
            let pct = k.hasSuffix("%")
            guard let n = Double(pct ? String(k.dropLast()) : k), n >= 0, n.isFinite, k.first != "+" else { return nil }
            let z = pct ? n / 100 : n
            return .number(z == 0 ? 1 : z)
        default: return nil
        }
    }

    /// `font-size-adjust` as props.ts fontSizeAdjust types it (`ex-height 0.5`, `cap-height from-font`, `none`).
    static func fontSizeAdjust(_ text: String) -> String? {
        let w = text.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
        if w == ["none"] { return "none" }
        guard w.count == 1 || w.count == 2 else { return nil }
        let metric = w.count == 2 ? w[0] : "ex-height", value = w[w.count - 1]
        guard ["ex-height", "cap-height", "ch-width", "ic-width", "ic-height"].contains(metric) else { return nil }
        if value == "from-font" { return "\(metric) from-font" }
        guard let n = Double(value), n >= 0, n.isFinite else { return nil }
        return "\(metric) " + (n == n.rounded() && abs(n) < 1e9 ? String(Int(n)) : String(n))
    }

    private static let fontTextKeys: Set<String> = ["fontVariant", "fontVariantLigatures", "fontVariantCaps", "fontVariantNumeric", "fontVariantEastAsian",
                                                    "fontVariantPosition", "fontFeatureSettings", "fontKerning", "textEmphasis", "textEmphasisStyle",
                                                    "textEmphasisColor", "textEmphasisPosition", "fontSynthesis", "fontSynthesisWeight",
                                                    "fontSynthesisStyle", "fontSynthesisSmallCaps", "fontVariationSettings",
                                                    "fontSizeAdjust", "fontStretch", "lineBreak"]
    private static let synthesisProps: [NNProp] = [.fontSynthesisWeight, .fontSynthesisStyle, .fontSynthesisSmallCaps]

    /// A value that is a CSS-wide keyword, lowercased, without a trailing `!important`; nil for any other value.
    static func cssWideKeyword(_ text: String) -> String? {
        var t = text.trimmingCharacters(in: .whitespaces).lowercased()
        if t.hasSuffix("important"), let bang = t.lastIndex(of: "!"), t[t.index(after: bang)...].trimmingCharacters(in: .whitespaces) == "important" {
            t = t[..<bang].trimmingCharacters(in: .whitespaces)
        }
        return ["inherit", "initial", "unset", "revert", "revert-layer"].contains(t) ? t : nil
    }

    /// `inherit`, or `initial`, for a CSS-wide keyword of an inherited property (unset and revert inherit).
    private static func globalKeyword(_ text: String) -> String? {
        switch text.trimmingCharacters(in: .whitespaces).lowercased() {
        case "initial": return "initial"
        case "inherit", "unset", "revert", "revert-layer": return "inherit"
        default: return nil
        }
    }

    /// The font-variant longhands and their keyword groups (CSS Fonts 4 §6; the converter's FONT_VARIANTS).
    private static let fontVariantProps: [NNProp] = [.fontVariantLigatures, .fontVariantCaps, .fontVariantNumeric, .fontVariantEastAsian, .fontVariantPosition]
    private static let fontVariantGroups: [NNProp: [[String]]] = [
        .fontVariantLigatures: [["common-ligatures", "no-common-ligatures"], ["discretionary-ligatures", "no-discretionary-ligatures"],
                                ["historical-ligatures", "no-historical-ligatures"], ["contextual", "no-contextual"]],
        .fontVariantCaps: [["small-caps", "all-small-caps", "petite-caps", "all-petite-caps", "unicase", "titling-caps"]],
        .fontVariantNumeric: [["lining-nums", "oldstyle-nums"], ["proportional-nums", "tabular-nums"], ["diagonal-fractions", "stacked-fractions"],
                              ["ordinal"], ["slashed-zero"]],
        .fontVariantEastAsian: [["jis78", "jis83", "jis90", "jis04", "simplified", "traditional"], ["full-width", "proportional-width"], ["ruby"]],
        .fontVariantPosition: [["sub", "super"]],
    ]

    /// A font-variant longhand's keywords (lowercase, in written order); nil when invalid (the declaration is dropped).
    static func fontVariantValue(_ prop: NNProp, _ text: String) -> String? {
        let words = text.lowercased().split(whereSeparator: { $0 == " " || $0 == "\t" }).map(String.init)
        if words.count == 1, words[0] == "normal" || (words[0] == "none" && prop == .fontVariantLigatures) { return words[0] }
        guard !words.isEmpty, let groups = fontVariantGroups[prop] else { return nil }
        var seen = Set<Int>()
        for w in words {
            guard let g = groups.firstIndex(where: { $0.contains(w) }), seen.insert(g).inserted else { return nil }
        }
        return words.joined(separator: " ")
    }

    /// `font-variant`: every longhand, those it does not name `normal` (alternates and emoji keywords are not drawn).
    private static func fontVariant(_ text: String) -> [NNDecl] {
        let words = text.lowercased().split(whereSeparator: { $0 == " " || $0 == "\t" }).map(String.init)
        var parts: [NNProp: [String]] = [:]
        if words.count == 1, words[0] == "normal" || words[0] == "none" { parts[.fontVariantLigatures] = words }
        else {
            for w in words {
                if let p = fontVariantProps.first(where: { fontVariantGroups[$0]!.contains { $0.contains(w) } }) { parts[p, default: []].append(w) }
                else if !["historical-forms", "emoji", "text", "unicode"].contains(w) { return [] }
            }
        }
        var out: [NNDecl] = []
        for p in fontVariantProps {
            guard let ws = parts[p] else { out.append(NNDecl(prop: p, value: .keyword("normal"))); continue }
            guard let v = fontVariantValue(p, ws.joined(separator: " ")) else { return [] }
            out.append(NNDecl(prop: p, value: .keyword(v)))
        }
        // font-variant-alternates: historical-forms only (the converter's fontVariant; its functions are not taken here)
        return out + [NNDecl(prop: .fontVariantAlternates, value: .keyword(words.contains("historical-forms") ? "\"hist\" 1" : "normal"))]
    }

    /// `text-emphasis-style` as the mark the runtime draws (the converter's EMPHASIS_MARKS): `none`, a string's first
    /// code point, or a shape (`circle` by default) filled (by default) or open; nil when invalid.
    static func emphasisMark(_ text: String) -> String? {
        let t = text.trimmingCharacters(in: .whitespaces)
        if let q = t.first, q == "\"" || q == "'" {
            guard t.count >= 2, t.last == q else { return nil }
            return t.dropFirst().dropLast().unicodeScalars.first.map { String($0) } ?? "none" // the first character, as the converter
        }
        let ws = t.lowercased().split(separator: " ").map(String.init)
        if ws == ["none"] { return "none" }
        var fill: String?, shape: String?
        for w in ws {
            if w == "filled" || w == "open", fill == nil { fill = w }
            else if emphasisShapes[w] != nil, shape == nil { shape = w }
            else { return nil }
        }
        guard fill != nil || shape != nil, let marks = emphasisShapes[shape ?? "circle"] else { return nil }
        return fill == "open" ? marks.1 : marks.0
    }
    private static let emphasisShapes: [String: (String, String)] = ["dot": ("\u{2022}", "\u{25E6}"), "circle": ("\u{25CF}", "\u{25CB}"),
                                                                     "double-circle": ("\u{25C9}", "\u{25CE}"), "triangle": ("\u{25B2}", "\u{25B3}"),
                                                                     "sesame": ("\u{FE45}", "\u{FE46}")]

    /// `font-feature-settings` as the converter writes it (`"liga" 0, "ss01" 1`); nil when invalid.
    /// `font-variation-settings` as the converter writes it (`variationSettings`): `"wght" 650, "slnt" -10.5` (numbers to
    /// 4 decimals), `normal`, or nil when invalid.
    static func variationSettings(_ text: String) -> String? {
        let t = text.trimmingCharacters(in: .whitespaces)
        if t.lowercased() == "normal" { return "normal" }
        var items: [String] = []
        for raw in t.split(separator: ",", omittingEmptySubsequences: false) {
            let chars = Array(raw.trimmingCharacters(in: .whitespaces))
            guard chars.count >= 7, chars[0] == "\"" || chars[0] == "'", chars[5] == chars[0] else { return nil }
            let tag = String(chars[1...4])
            guard tag.unicodeScalars.allSatisfy({ $0.value >= 0x20 && $0.value <= 0x7E }) else { return nil }
            let rest = String(chars[6...]).trimmingCharacters(in: .whitespaces)
            guard !rest.isEmpty, rest.allSatisfy({ $0.isASCII && ($0.isNumber || ".-eE".contains($0)) }), let n = Double(rest), n.isFinite else { return nil }
            let r = (n * 10_000).rounded() / 10_000
            items.append("\"\(tag)\" " + (r == r.rounded() && abs(r) < 1e15 ? String(Int(r)) : String(r)))
        }
        return items.isEmpty ? nil : items.joined(separator: ", ")
    }

    static func featureSettings(_ text: String) -> String? {
        let t = text.trimmingCharacters(in: .whitespaces)
        if t.lowercased() == "normal" { return "normal" }
        var items: [String] = []
        for raw in t.split(separator: ",", omittingEmptySubsequences: false) {
            let item = raw.trimmingCharacters(in: .whitespaces)
            guard let q = item.first, q == "\"" || q == "'", item.count >= 6 else { return nil }
            let chars = Array(item)
            guard chars[5] == q else { return nil }
            let tag = String(chars[1...4])
            guard tag.unicodeScalars.allSatisfy({ $0.value >= 0x20 && $0.value <= 0x7E }) else { return nil }
            let rest = String(chars[6...]).trimmingCharacters(in: .whitespaces).lowercased()
            let value: Int?
            switch rest {
            case "", "on": value = 1
            case "off": value = 0
            default: value = rest.allSatisfy(\.isASCII) && rest.allSatisfy(\.isNumber) ? Int(rest) : nil
            }
            guard let value else { return nil }
            items.append("\"\(tag)\" \(value)")
        }
        return items.isEmpty ? nil : items.joined(separator: ", ")
    }

    private static func flex(_ n: Double) -> [NNDecl] {
        [NNDecl(prop: .flexGrow, value: .number(n)), NNDecl(prop: .flexShrink, value: .number(1)), NNDecl(prop: .flexBasis, value: .percent(0))]
    }

    /// `flex`: `none`, `auto`, `initial`, or grow [shrink] [basis] / a basis alone (CSS Flexbox §7.2).
    private static func flex(_ text: String) -> [NNDecl] {
        let parts = words(text) // a calc() basis is one word
        func decls(_ g: Double, _ sh: Double, _ b: NNStyleValue) -> [NNDecl] {
            [NNDecl(prop: .flexGrow, value: .number(g)), NNDecl(prop: .flexShrink, value: .number(sh)), NNDecl(prop: .flexBasis, value: b)]
        }
        switch parts.first {
        case "none"?: return decls(0, 0, .keyword("auto"))
        case "auto"?: return decls(1, 1, .keyword("auto"))
        case "initial"?: return decls(0, 1, .keyword("auto"))
        default: break
        }
        let numbers = parts.prefix { Double($0) != nil }.compactMap(Double.init)
        let written = parts.dropFirst(numbers.count).first
        let basis = written.flatMap { NNCSSText.flexBasis(NNStyleValue.parse($0, for: .flexBasis), $0) }
        if written != nil, basis == nil { return [] } // a negative basis: invalid (Flexbox §7.2)
        if numbers.isEmpty { return basis.map { decls(1, 1, $0) } ?? [] }
        if numbers.prefix(2).contains(where: { $0 < 0 }) { return [] } // a negative factor: invalid (Flexbox §7.1)
        return decls(numbers[0], numbers.count > 1 ? numbers[1] : 1, basis ?? .percent(0))
    }

    /// `transition`: one entry per comma-separated transition (property, duration, easing, delay; no property: `all`).
    /// The timings are lists matched to the properties by index when they differ, one value when every entry has the
    /// same (the converter's `transition`).
    private static func transition(_ text: String) -> [NNDecl] {
        var props: [NNStyleValue] = [], durations: [NNStyleValue] = [], delays: [NNStyleValue] = [], timings: [NNStyleValue] = []
        // `allow-discrete` / `normal` (transition-behavior, CSS Transitions 2 §2.5): written only when an item has one
        var behaviors: [NNStyleValue] = [], behaves = false
        for g in NNCSSText.tokenize(text) {
            var times = 0, duration = 0.0, delay = 0.0, timing: NNStyleValue = .keyword("ease"), prop: NNStyleValue?
            var behavior = "normal"
            for t in g {
                switch t {
                case .ident(let k) where k.lowercased() == "allow-discrete" || k.lowercased() == "normal": behavior = k.lowercased(); behaves = true
                case _ where NNCSSText.seconds(t) != nil: // a calc() of times too (a template's `calc(0.8 * var(--duration))`)
                    let sec = NNCSSText.seconds(t)!
                    if times == 0 { duration = sec } else { delay = sec }
                    times += 1
                case .ident(let k) where ["ease", "linear", "ease-in", "ease-out", "ease-in-out", "step-start", "step-end"].contains(k):
                    timing = NNCSSText.timingFunction(t) ?? .keyword(k)
                case .function("cubic-bezier", _), .function("steps", _), .function("linear", _):
                    if let f = NNCSSText.timingFunction(t) { timing = f }
                case .ident(let k): prop = .keyword(k == "all" ? "all" : NNCSSText.camel(k))
                default: break
                }
            }
            props.append(prop ?? .keyword("all"))
            durations.append(.number(duration)); delays.append(.number(delay)); timings.append(timing)
            behaviors.append(.keyword(behavior))
        }
        if props.isEmpty { props = [.keyword("all")]; durations = [.number(0)]; delays = [.number(0)]; timings = [.keyword("ease")] }
        let same = Set(durations.indices.map { "\(durations[$0])|\(delays[$0])|\(timings[$0])" }).count == 1
        return [NNDecl(prop: .transitionProperty, value: .list(props)),
                NNDecl(prop: .transitionDuration, value: same ? durations[0] : .list(durations)),
                NNDecl(prop: .transitionDelay, value: same ? delays[0] : .list(delays)),
                NNDecl(prop: .transitionTimingFunction, value: same ? timings[0] : .list(timings))]
            + (behaves ? [NNDecl(prop: .transitionBehavior, value: behaviors.allSatisfy { $0 == behaviors[0] } ? behaviors[0] : .list(behaviors))] : [])
    }

    /// `grid-column` / `grid-row`: `<line> [/ <line>]`, a line being `auto`, an integer or `span <n>` (as the table
    /// types them: a number, `{span: n}`, "auto"); one value sets the start, the end is `auto`.
    private static func gridPlacement(_ key: String, _ text: String) -> [NNDecl] {
        guard let sides = NNCSSText.gridLines(text, most: 2) else { return [] }
        let start = sides[0], end = sides.count > 1 ? sides[1] : omittedLine(start)
        let props: [NNProp] = key == "gridColumn" ? [.gridColumnStart, .gridColumnEnd] : [.gridRowStart, .gridRowEnd]
        return [NNDecl(prop: props[0], value: start), NNDecl(prop: props[1], value: end)]
    }

    /// An omitted line of `grid-area` / `grid-row` / `grid-column`: the name of the line it pairs with when that is a
    /// name alone, else `auto` (Grid §8.4).
    private static func omittedLine(_ pair: NNStyleValue) -> NNStyleValue {
        if case .object(let o) = pair, o["name"] != nil, o.count == 1 { return pair }
        return .keyword("auto")
    }

    /// Space-separated values, `rgb(…)`/`hsl(…)` groups kept whole.
    private static func words(_ text: String) -> [String] {
        var parts: [String] = [], depth = 0, cur = ""
        for ch in text {
            if ch == "(" { depth += 1 } else if ch == ")" { depth -= 1 }
            if ch == " " && depth == 0 { if !cur.isEmpty { parts.append(cur) }; cur = "" } else { cur.append(ch) }
        }
        if !cur.isEmpty { parts.append(cur) }
        return parts
    }

    /// The superellipse parameter of a `corner-shape` value (a keyword or `superellipse(<number> | ±infinity)`; CSS
    /// Borders 4 §5.3), drawn by DOM/NNCornerShape.
    static func cornerShape(_ text: String) -> Double? {
        let t = text.trimmingCharacters(in: .whitespaces).lowercased()
        switch t {
        case "round": return 1
        case "squircle": return 2
        case "bevel": return 0
        case "scoop": return -1
        case "square": return .infinity
        case "notch": return -.infinity
        default:
            guard t.hasPrefix("superellipse("), t.hasSuffix(")") else { return nil }
            let arg = t.dropFirst(13).dropLast().trimmingCharacters(in: .whitespaces)
            if arg == "infinity" { return .infinity }
            if arg == "-infinity" { return -.infinity }
            return Double(arg)
        }
    }

    /// `border-image` and its longhands (CSS Backgrounds 3 §6) as the converter types them (DOM/NNBorderImage): the
    /// source as image text, the slice as numbers / percentages / `fill`, widths and outsets with `"<n>x"` factors.
    static func borderImage(_ key: String, _ text: String) -> [NNDecl] {
        // `/` apart from its neighbours outside parentheses
        var spaced = "", depth = 0
        for ch in text {
            if ch == "(" { depth += 1 } else if ch == ")" { depth -= 1 }
            spaced += ch == "/" && depth == 0 ? " / " : String(ch)
        }
        let w = words(spaced)
        func length(_ s: String, factor: Bool) -> NNStyleValue? {
            let t = s.lowercased()
            if t == "auto" { return .keyword("auto") }
            func num(_ s: Substring) -> Double? { Double(s).flatMap { $0.isFinite ? $0 : nil } } // not "infinity" (Kotlin / CSS)
            if t.hasSuffix("%"), let n = num(t.dropLast()) { return .percent(n) }
            if t.hasSuffix("rem"), let n = num(t.dropLast(3)) { return .number(n * 16) }
            if t.hasSuffix("px"), let n = num(t.dropLast(2)) { return .number(n) }
            if let n = num(Substring(t)) { return factor ? .keyword("\(n.wholeText)x") : .number(n) }
            return nil
        }
        func slice(_ parts: [String]) -> NNStyleValue? {
            let fill = parts.contains { $0.lowercased() == "fill" }
            let v = parts.filter { $0.lowercased() != "fill" }.map { p -> NNStyleValue? in p.hasSuffix("%") ? Double(p.dropLast()).map { .percent($0) } : Double(p).map { .number($0) } }
            guard !v.contains(where: { $0 == nil }), (1...4).contains(v.count) else { return nil }
            return .list(sides(v.compactMap { $0 }) + (fill ? [.keyword("fill")] : []))
        }
        func lengths(_ parts: [String]) -> NNStyleValue? {
            let v = parts.map { length($0, factor: true) }
            return v.contains(where: { $0 == nil }) || !(1...4).contains(v.count) ? nil : .list(sides(v.compactMap { $0 }))
        }
        let repeats: Set<String> = ["stretch", "repeat", "round", "space"]
        switch key {
        case "borderImageSource": return [NNDecl(prop: .borderImageSource, value: text.trimmingCharacters(in: .whitespaces) == "none" ? .keyword("none") : .template(text))]
        case "borderImageSlice": return slice(w).map { [NNDecl(prop: .borderImageSlice, value: $0)] } ?? []
        case "borderImageWidth": return lengths(w).map { [NNDecl(prop: .borderImageWidth, value: $0)] } ?? []
        case "borderImageOutset": return lengths(w).map { [NNDecl(prop: .borderImageOutset, value: $0)] } ?? []
        case "borderImageRepeat":
            guard (1...2).contains(w.count), w.allSatisfy({ repeats.contains($0) }) else { return [] }
            return [NNDecl(prop: .borderImageRepeat, value: .list([.keyword(w[0]), .keyword(w.count > 1 ? w[1] : w[0])]))]
        default: break
        }
        // the shorthand: a source, a repeat, and slice [/ width [/ outset]] between; omitted parts take their initial values
        var source = "none", rep: [String] = [], groups: [[String]] = [[]]
        for part in w {
            let l = part.lowercased()
            if l.hasPrefix("url(") || l.contains("gradient(") || l == "none" { source = part }
            else if repeats.contains(l) { rep.append(l) }
            else if part == "/" { groups.append([]) }
            else { groups[groups.count - 1].append(part) }
        }
        guard groups.count <= 3, rep.count <= 2 else { return [] }
        // the parts left out take their initial values, as the converter writes them
        let sl = groups[0].isEmpty ? .list(sides([.percent(100)])) : slice(groups[0])
        let wd = groups.count > 1 && !groups[1].isEmpty ? lengths(groups[1]) : .list(sides([.keyword("1x")]))
        let os = groups.count > 2 && !groups[2].isEmpty ? lengths(groups[2]) : .list(sides([.keyword("0x")]))
        guard let sl, let wd, let os else { return [] }
        return [NNDecl(prop: .borderImageSource, value: source == "none" ? .keyword("none") : .template(source)),
                NNDecl(prop: .borderImageSlice, value: sl), NNDecl(prop: .borderImageWidth, value: wd), NNDecl(prop: .borderImageOutset, value: os),
                NNDecl(prop: .borderImageRepeat, value: .list([.keyword(rep.first ?? "stretch"), .keyword(rep.count > 1 ? rep[1] : rep.first ?? "stretch")]))]
    }

    /// CSS 1–4 value box shorthand → top, right, bottom, left (also border-image's lists, DOM/NNBorderImage).
    static func sides<T>(_ v: [T]) -> [T] {
        switch v.count {
        case 1: return [v[0], v[0], v[0], v[0]]
        case 2: return [v[0], v[1], v[0], v[1]]
        case 3: return [v[0], v[1], v[2], v[1]]
        case 4...: return Array(v.prefix(4))
        default: return []
        }
    }

    private static func boxSides(_ key: String, _ text: String) -> [NNDecl] {
        let props = NNProp.byName[key] ?? []
        return zip(props, sides(words(text))).map { NNDecl(prop: $0, value: value($1, for: $0)) }
    }

    /// `border: 1px solid rgba(0,0,0,.3)` (also `borderRight: …`).
    static func border(_ text: String, sides: [String]) -> [NNDecl] {
        var out: [NNDecl] = []
        let parts = words(text)
        let widths: [String: Double] = ["thin": 1, "medium": 3, "thick": 5]
        for part in parts {
            let lower = part.lowercased()
            if let color = NNColor(css: part) ?? NNCSSText.tokenize(part).first?.first.flatMap({ NNCSSText.color($0, current: .black) }),
               lower != "currentcolor" {
                out += sides.compactMap { NNProp.byName["border\($0)Color"]?.first }.map { NNDecl(prop: $0, value: .color(color)) }
            } else if lower == "currentcolor" {
                out += sides.compactMap { NNProp.byName["border\($0)Color"]?.first }.map { NNDecl(prop: $0, value: .keyword("currentColor")) }
            } else if ["solid", "dashed", "dotted", "double", "groove", "ridge", "inset", "outset", "none", "hidden"].contains(lower) {
                out += sides.compactMap { NNProp.byName["border\($0)Style"]?.first }.map { NNDecl(prop: $0, value: .keyword(lower)) }
            } else {
                let v = widths[lower].map(NNStyleValue.number) ?? NNStyleValue.parse(part, for: .borderTopWidth)
                out += sides.compactMap { NNProp.byName["border\($0)Width"]?.first }.map { NNDecl(prop: $0, value: v) }
            }
        }
        // a border shorthand resets what it leaves out: no style is none (`border: 1px red` draws nothing)
        if !out.contains(where: { NNProp.borderStyles.contains($0.prop) }) {
            out += sides.compactMap { NNProp.byName["border\($0)Style"]?.first }.map { NNDecl(prop: $0, value: .keyword("none")) }
        }
        // `border` (all four sides) also resets border-image (Backgrounds 3 §4.4): the UA's themed control frame
        if sides.count == 4 { out.append(NNDecl(prop: .borderImageSource, value: .keyword("none"))) }
        return out
    }

    /// A CSS font stack → one native family (same policy as the converter, styles.md §3.7).
    public static func fontFamily(_ stack: String, fonts: [String: [NNFontFace]]) -> String {
        // the CSS-wide keywords (`font-family: inherit` on a form control): the keyword, as the converter
        switch stack.trimmingCharacters(in: .whitespaces).lowercased() {
        case "inherit", "unset": return "inherit"
        case "initial": return "standard" // the initial family (NNProp.initial), as the converter's `initial`
        default: break
        }
        let installed: Set<String> = ["Arial", "Helvetica", "Helvetica Neue", "Times New Roman", "Georgia", "Courier New",
                                      "Menlo", "Avenir", "Avenir Next", "Verdana", "Trebuchet MS", "Palatino",
                                      "Hiragino Kaku Gothic ProN", "Hiragino Mincho ProN", "Hiragino Sans", "PingFang SC", "PingFang TC", "PingFang HK"]
        // the families in order up to the first generic, a trailing `system` implied (the converter's resolveFontFamily)
        var out: [String] = []
        let entries = stack.split(separator: ",")
        for raw in entries {
            let given = raw.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
            // family names match ASCII case-insensitively (CSS Fonts 4 §5.1): the declared name
            let lower = given.lowercased()
            let name = fonts[given] != nil || installed.contains(given) ? given
                : fonts.keys.first { $0.lowercased() == lower } ?? installed.first { $0.lowercased() == lower } ?? given
            var generic: String?
            switch name {
            case "system-ui", "-apple-system", "BlinkMacSystemFont", "ui-sans-serif": generic = "system"
            case "sans-serif": generic = "sans-serif" // a keyword of its own: Helvetica in Mobile Safari (the converter's GENERIC_FAMILIES)
            case "ui-monospace", "SFMono-Regular", "SF Mono": generic = "system-mono"
            case "monospace": generic = "monospace" // the default fixed font (the converter's GENERIC_FAMILIES)
            case "ui-serif": generic = "system-serif"
            case "ui-rounded": generic = "system-rounded"
            case "serif": generic = "serif" // a keyword of its own (the converter's GENERIC_FAMILIES)
            case "-webkit-standard": generic = "standard" // the default font (the initial family)
            case "cursive": generic = "Snell Roundhand"
            case "fantasy": generic = "Papyrus"
            default: break
            }
            // after an Apple-only generic, a name iOS lacks too: Android's font map may have it (the converter's APPLE_ONLY)
            let native = fonts[name] != nil || installed.contains(name) ? name : generic ?? (out.contains { $0.hasPrefix("system-") } && !name.isEmpty ? name : nil)
            if let native, !out.contains(native) { out.append(native) }
            // Apple's own generics do not end the list (Chrome on Android skips them; the converter's APPLE_ONLY)
            if let generic, fonts[name] == nil, !["system-mono", "system-serif", "system-rounded"].contains(generic) { break }
        }
        if out.count > 1 && (out.last == "system" || out.last == "sans-serif") { out.removeLast() }
        // the default fixed font's 13 px is the bare generic's only: a longer list stays a list (the converter's rule)
        if out == ["monospace"] && entries.count > 1 { return "monospace,monospace" }
        // nothing available: the names as given, drawn in the fallback font (the converter's resolveFontFamily)
        if out.isEmpty {
            let names = entries.map { $0.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "\"'")) }.filter { !$0.isEmpty }
            return names.isEmpty ? "standard" : names.joined(separator: ",")
        }
        return out.joined(separator: ",")
    }
}

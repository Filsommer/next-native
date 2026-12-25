// Cascade, inheritance and runtime units: a port of src/compiler/test-fixtures/styles/resolve-reference.mjs
// (validated against Chrome by ios/Tests/Style on the conformance fixtures), plus structural selectors and the
// composed values (shadows, filters, transforms, gradients) finished from element-local vars after the cascade.

import Foundation

/// Computed values for every `NNProp` (lengths in px except `%`/`auto`, `em`/`vh`/`vw` resolved).
public struct NNComputedStyle: Equatable, Sendable {
    /// The properties before NNProp.svgStart.
    var values: [NNStyleValue]
    /// The SVG properties (NNProp.svgStart…), nil while every one has its initial value: SVG elements and the elements
    /// that set (or inherit) one allocate them, the others' styles stay as small and quick to compute as without SVG.
    var svg: [NNStyleValue]?
    /// `--native-*` custom properties (SPEC §10), inherited like CSS custom properties except `--native-material`.
    public internal(set) var native: [String: String] = [:]
    /// What the element's surface becomes natively (decided from `native`, backdrop-filter and the background).
    public internal(set) var material: NNMaterial {
        get { materialBox?.value ?? .none }
        set { materialBox = newValue == .none ? nil : MaterialBox(value: newValue) }
    }
    /// `material` when it is not `.none` (nearly every element's): 8 bytes in every style instead of 80, as every
    /// element and box view holds a style (ios-heap-per-box).
    private var materialBox: MaterialBox?
    final class MaterialBox: Equatable, Sendable {
        let value: NNMaterial
        init(value: NNMaterial) { self.value = value }
        static func == (a: MaterialBox, b: MaterialBox) -> Bool { a.value == b.value }
    }
    /// `display: list-item` (laid out as `block`, with a marker: DOM/NNListMarker).
    public internal(set) var listItem = false
    /// An absolutely positioned box that was inline-level before blockification (CSS 2.1 §9.7): its static position is
    /// where a zero-width inline would start a line there (§10.3.7: beside floats, by `text-align`; NNBox.applyLayout).
    public internal(set) var inlineLevel = false
    /// Layout takes the basis keyword. Only transitions need to distinguish calc-size from a bare keyword.
    var calcWidth = false
    var calcHeight = false
    /// The lines `-webkit-line-clamp` clamps the box to (0: none): its value on a `display: -webkit-box` (or
    /// `-webkit-inline-box`) box with `-webkit-box-orient: vertical`, which the resolver makes a block (inline-block)
    /// box; on any other box the property computes but does not apply (CSS Overflow 4 §4.2; NNInlineContent,
    /// NNDocument.resolveLineClamps).
    public internal(set) var lineClamp = 0
    /// Custom properties the element's children inherit: those it inherited plus the ones it sets, except element-local
    /// (`@property … inherits: false`) ones. Base UI's `--transform-origin` on a positioner reaches its popup this way.
    public internal(set) var inheritedVars = NNInheritedVars()
    /// The element's own custom properties, kept while it has an animation: its @keyframes read them
    /// (tw-animate-css's `--tw-enter-opacity`, `--tw-enter-scale`…).
    public internal(set) var animationVars: [String: String] = [:]
    /// The registered `<color>` / `<length>` custom properties (NNStyleTable.syntax) its transition-property names, with
    /// their values as the cascade computes them (never the animated ones): NNLayoutAnimations transitions them (Tailwind
    /// 4's `transition` / `transition-colors` name `--tw-gradient-from/via/to`). Empty for nearly every element.
    public internal(set) var transitionVars: [String: String] = [:]
    /// A value read `env(keyboard-inset-height)` or `env(safe-area-inset-bottom)` (NNCSSText.movesWithKeyboard): the element restyles when the keyboard moves (NNDocument).
    public internal(set) var readsKeyboard = false
    /// Which ::first-line properties (bit i: NNProp.firstLine[i]) the element declares itself, not by `inherit` (or
    /// `color: currentcolor`): on a block's first line these keep the element's value, the others take the
    /// ::first-line's (NNInlineContent.onFirstLine; CSS Pseudo 4 §2.2.1).
    public internal(set) var declaresFirstLine: UInt64 = 0
    /// The font size as a multiple of `medium` when it comes from it (the initial value, inherited, or em/percentages of
    /// it); nil after an absolute size. The default font size is 13 px for the generic `monospace` alone (the browsers'
    /// default fixed font, which Blink keeps through such sizes: `font: 1.5em monospace` is 19.5 px), 16 px otherwise.
    public internal(set) var mediumFactor: Double? = 1
    /// The effective zoom (CSS Viewport 1 §5): the product of the element's and its ancestors' `zoom`, which its
    /// lengths are scaled by (as Chrome 157 lays them out; getComputedStyle reads them unscaled in Chrome, here scaled).
    public internal(set) var zoomFactor: Double = 1
    /// The font size as a multiple of the parent's (1: inherited; an em or percentage size; nil: absolute): on a block's
    /// first line an inline's relative size applies to the ::first-line's (NNInlineContent.onFirstLine).
    public internal(set) var fontScale: Double? = 1
    /// Color properties (not `color`) computed from currentcolor: currentcolor computes to itself (CSS Color 4 §6.4,
    /// Color 5 §3), so a child's `inherit` takes the value before it was resolved and resolves it with the child's own
    /// color. The `currentColor` keyword (the initial value of the border, outline and text-decoration colors: every
    /// element has some) is a bit (i: NNProp.currentColorKeywords[i]); a value computed from it
    /// (`color-mix(in srgb, currentcolor 50%, var(--c))`) its text with the element's custom properties substituted,
    /// in `currentColorTemplates` (nil for nearly every element).
    public internal(set) var currentColorKeywords: UInt8 = 0
    /// The properties an `!important` declaration set: running animations leave them alone (CSS Cascade 5 §6.1: the
    /// animation origin is below the important ones; NNAnimations, NNLayoutAnimations).
    public internal(set) var important: Set<NNProp> = []
    public internal(set) var currentColorTemplates: [NNProp: String]?

    /// The value a child's `inherit` of `p` takes when the element computed `p` from currentcolor (nil otherwise).
    func currentColorValue(_ p: NNProp) -> NNStyleValue? {
        if currentColorKeywords != 0, let i = NNProp.currentColorKeywords.firstIndex(of: p), currentColorKeywords & (1 << i) != 0 {
            return .keyword("currentColor")
        }
        return currentColorTemplates?[p].map { .template($0) }
    }

    public subscript(_ p: NNProp) -> NNStyleValue {
        get {
            let i = p.rawValue
            if i < NNProp.svgStart { return values[i] }
            return svg?[i - NNProp.svgStart] ?? NNProp.initial[i]
        }
        set {
            let i = p.rawValue
            if i < NNProp.svgStart { values[i] = newValue; return }
            if svg == nil {
                if newValue == NNProp.initial[i] { return }
                svg = Array(NNProp.initial[NNProp.svgStart...])
            }
            svg![i - NNProp.svgStart] = newValue
        }
    }

    public static let initial = NNComputedStyle(values: Array(NNProp.initial[..<NNProp.svgStart]))
}

extension NNProp {
    /// Border and outline widths, snapped as Chrome's (the resolver).
    static let snappedWidths: [NNProp] = [.borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth, .outlineWidth]
    /// The color properties whose initial value is `currentColor` (bit i of NNComputedStyle.currentColorKeywords: the
    /// element computed `self[i]` from the keyword); `outlineColor` last.
    static let currentColorKeywords: [NNProp] = [.borderTopColor, .borderRightColor, .borderBottomColor, .borderLeftColor,
        .textDecorationColor, .backgroundColor, .outlineColor]

    /// The properties ::first-line sets (CSS Pseudo 4 §2.2: font, color, spacing, decoration, shadow, emphasis; the line
    /// height). Its background and the rest do not apply here.
    static let firstLine: [NNProp] = [.color, .fontFamily, .fontSize, .fontWeight, .fontStyle, .lineHeight, .letterSpacing,
        .wordSpacing, .textShadow, .textDecorationLine, .textDecorationColor, .textDecorationStyle, .textDecorationThickness,
        .textUnderlineOffset, .textDecorationSkipInk, .fontVariantLigatures, .fontVariantCaps, .fontVariantNumeric, .fontVariantEastAsian,
        .fontVariantPosition, .fontFeatureSettings, .fontKerning, .fontSynthesisWeight, .fontSynthesisStyle, .fontSynthesisSmallCaps,
        .fontVariationSettings, .textEmphasisStyle, .textEmphasisColor, .textEmphasisPosition]
}

public enum NNStyleResolver {
    // Filter the fixed property list once. Keep declaration order and both passes for layer lengths.
    private static let plainTemplateProps = NNProp.allCases.filter { !$0.isComposed && !$0.isColor }
    private static let colorTemplateProps = NNProp.allCases.filter { $0.isColor && $0 != .color }
    private static let composedTemplateProps = NNProp.allCases.filter { $0.isComposed || NNProp.layerLengths.contains($0) }

    /// A border or outline width (> 0, CSS px) snapped as Chrome's (CSS Values 4 "snap as a border width"; Blink
    /// StyleBuilderConverter::ConvertBorderWidth → ClampLineWidth on the zoomed width, the device scale factor being part
    /// of the zoom): in device px, between 0 and 1 is 1, wider ones floor to whole device px. Chrome 157 at DSF 3:
    /// `border-[0.5px]` 0.333333px (one device row), 1.5px 1.33333px, 3.9px 3.66667px; at 2.625 even 1px is 0.761905px.
    static func snapWidth(_ w: Double, scale: Double) -> Double {
        let d = w * scale
        return d < 1 ? 1 / scale : (d + 1e-4).rounded(.down) / scale
    }
    /// A composed value's px and rem lengths × `z` (shadows' {x, y, blur, spread}, grid tracks with their minmax(),
    /// fit-content() and repeat()); em ones follow the zoomed font, percentages, fr and keywords stay.
    static func zoomed(_ v: NNStyleValue, _ z: Double, rem: Double) -> NNStyleValue {
        switch v {
        case .number(let n): return .number(n * z)
        case .rem(let n): return .number(n * rem * z)
        case .list(let items): return .list(items.map { zoomed($0, z, rem: rem) })
        case .object(let o): return .object(o.mapValues { zoomed($0, z, rem: rem) })
        default: return v
        }
    }

    /// Whether an element has an `svg` ancestor (SVG content, foreignObject's included).
    static func insideSVG(_ node: NNStyleNode?) -> Bool {
        var p = node?.styleParent
        while let e = p { if e.styleTag == "svg" { return true }; p = e.styleParent }
        return false
    }

    /// Whether a value is font-relative (em, or a runtime length with em / ch / ex / lh / cap / ic units): under `zoom` it
    /// follows the scaled font size already.
    static func fontRelative(_ v: NNStyleValue) -> Bool {
        switch v {
        case .em: return true
        case .keyword(let k): return NNEnvLength.isRuntime(k) && fontRelative(k)
        default: return false
        }
    }
    static func fontRelative(_ k: String) -> Bool {
        k.range(of: #"\d(em|ex|ch|lh|cap|ic)\b"#, options: .regularExpression) != nil // (`2rem` is not)
    }
    /// Whether a value holds an em length (in a list, at any depth).
    static func hasEm(_ v: NNStyleValue) -> Bool {
        switch v {
        case .em, .rem, .viewport: return true // `10vh` in a list (background-position: 0 10vh)
        case .list(let l): return l.contains(where: hasEm)
        case .object(let o): return o.values.contains(where: hasEm) // a grid track's minmax(16rem, 1fr)
        case .keyword(let k): return NNEnvLength.isRuntime(k) // `2ch`, `1lh` in a list (background-size: 2ch 2ch)
        default: return false
        }
    }

    /// The value with its rem lengths in px at `rem`: keyframe values the animations read without the resolver
    /// (NNAnimations, NNLayoutAnimations; a table with runtime rem keeps them as `.rem`).
    static func remResolved(_ v: NNStyleValue, _ rem: Double) -> NNStyleValue {
        switch v { case .rem(let n): return .number(n * rem); case .list(let l): return .list(l.map { remResolved($0, rem) }); default: return v }
    }

    /// A list's em lengths in px at `fontSize` and its runtime lengths (font-relative units, env(), cq*) computed, the
    /// element's font made at the first one. A static function, not a nested one in `compute`: a nested function
    /// capturing `compute`'s `c` and `font` boxed both for every element and cost the warm restyle +13.8 % instructions
    /// (perf-drift-6).
    static func listResolved(_ v: NNStyleValue, fontSize: Double, rem: Double, font: inout NNFontContext?, style c: NNComputedStyle,
                             table: NNStyleTable, env: NNStyleEnv, containers: NNContainers?) -> NNStyleValue {
        switch v {
        case .em(let n): return .number(n * fontSize)
        case .rem(let n): return .number(n * rem)
        case .viewport(let n, let h): return .number(n / 100 * (h ? env.height : env.width))
        case .list(let l): return .list(l.map { listResolved($0, fontSize: fontSize, rem: rem, font: &font, style: c, table: table, env: env, containers: containers) })
        case .object(let o) where o.values.contains(where: hasEm):
            return .object(o.mapValues { listResolved($0, fontSize: fontSize, rem: rem, font: &font, style: c, table: table, env: env, containers: containers) })
        case .keyword(let k) where NNEnvLength.isRuntime(k):
            if font == nil { font = NNFontContext(c, fontSize: fontSize, table: table) }
            return NNEnvLength.evaluate(k, env: env, containers: containers, font: font, percent: false)?.value ?? v
        default: return v
        }
    }

    /// text-decoration-thickness and text-underline-offset: a percentage is of 1em (CSS Text Decoration 4 §2.4, §2.5); a
    /// calc() with one becomes em, which the per-property loop then computes. Kept out of that loop: two checks per
    /// property and element there cost the Shop's warm restyle +10.7 % instructions (perf-drift-2 §2).
    static func decorationPercents(_ c: inout NNComputedStyle, fontSize: Double) {
        for p in [NNProp.textDecorationThickness, .textUnderlineOffset] {
            if case .percent(let n) = c[p] { c[p] = .number(n / 100 * fontSize) }
            else if case .keyword(let k) = c[p], NNCSSText.has(k, "%") { c[p] = .keyword(Self.percentAsEm(k)) }
        }
    }

    /// `calc(50% + 4px)` as `calc(0.5em + 4px)`: the percentages of a length relative to the font size.
    static func percentAsEm(_ s: String) -> String {
        let re = try! NSRegularExpression(pattern: "(-?[0-9]*\\.?[0-9]+(?:e-?[0-9]+)?)%")
        var out = s
        for m in re.matches(in: s, range: NSRange(s.startIndex..., in: s)).reversed() {
            guard let r = Range(m.range, in: s), let nr = Range(m.range(at: 1), in: s), let n = Double(s[nr]) else { continue }
            out.replaceSubrange(r, with: "\(n / 100)em")
        }
        return out
    }

    /// Declared values after the cascade: matching entries in order, then inline declarations (`style={{…}}`), plus the
    /// element-local and `--native-*` vars the matching entries set. Entries with structural selectors need `node`.
    /// `pseudo` (`.before`, `.after`): the declared values of that pseudo-element, from the entries with its atom only.
    /// `presentation`: an SVG element's presentation attributes, the lowest author-level declarations (after the user
    /// agent's `uaEntries`, before every author entry).
    /// `importantEntries`: the first order of the author's `!important` entries (NNStyleTable): the inline declarations
    /// go before them, and the properties they set are `important` (running animations do not override them).
    static func specified(_ rules: NNRuleSet, inline: [NNDecl], presentation: [NNDecl] = [], uaEntries: Int = 0, importantEntries: Int = .max,
                          inlineVars: [String: String] = [:], env: NNStyleEnv,
                          state: NNElementState, node: NNStyleNode?, containers: NNContainers? = nil,
                          pseudo: NNElementState = [], rtl parentRTL: Bool = false)
        -> (values: [NNStyleValue?], vars: [String: String], native: [String: String], svg: Bool, important: Set<NNProp>) {
        // logical declarations (NNDecl.flips) land on the side the element's direction gives: the parent's until its own
        // `direction` is known, so the cascade runs again when the element's differs and it has one (rare: `dir` on a box
        // with `ps-4`)
        var rtl = parentRTL, flipped = false
        var s = [NNStyleValue?](repeating: nil, count: NNProp.count)
        var vars: [String: String] = [:], native: [String: String] = [:]
        var svg = false // whether an SVG property is declared
        var important: Set<NNProp> = []
        var presented = presentation.isEmpty
        func present() {
            presented = true
            for d in presentation {
                s[d.prop.rawValue] = d.value
                if d.prop.rawValue >= NNProp.svgStart { svg = true }
            }
        }
        if !presented, uaEntries == 0 { present() }
        let state = state.union(pseudo)
        func applies(_ entry: NNStyleEntry) -> Bool {
            guard entry.condition.pseudo == pseudo, entry.condition.matches(env, state, containers) else { return false }
            if let selector = entry.selector { guard let node, selector.matches(node) else { return false } }
            return true
        }
        /// `revert-layer:<order>` (the converter's revert and revert-layer): the value of the matching declarations below
        /// that cascade order (and the presentation attributes below every entry), nil when none.
        func rolledBack(_ p: NNProp, below order: Int) -> NNStyleValue? {
            var v = presentation.last { $0.prop == p }?.value
            for entry in rules.entries where entry.order < order && entry.decls.contains(where: { $0.prop == p }) && applies(entry) {
                for d in entry.decls where d.prop == p { v = Self.revertOrder(d.value).map { rolledBack(p, below: min($0, entry.order)) } ?? d.value }
            }
            return v
        }
        /// The same for a custom property (`--a: revert-layer`): the earlier layers' value, nil when none (then it inherits).
        func rolledBackVar(_ name: String, below order: Int) -> String? {
            var v: String?
            for entry in rules.entries where entry.order < order && entry.vars.contains(where: { $0.name == name }) && applies(entry) {
                for d in entry.vars where d.name == name { v = Self.revertOrder(d.value).map { rolledBackVar(name, below: min($0, entry.order)) } ?? d.value }
            }
            return v
        }
        // the style attribute's declarations: above the author's normal ones, below the `!important` ones (CSS Cascade 5 §6.1)
        // and its `!important` ones (NNDecl.important) above every author declaration
        func applyInline(_ wanted: Bool = false) {
            for d in inline where d.important == wanted {
                var p = d.prop
                if d.flips { flipped = true; if rtl { p = p.mirrored } }
                // `revert` in the style attribute: the user agent's value (NNInlineStyle; nil: none, i.e. unset)
                s[p.rawValue] = d.value == .keyword("revert") ? rolledBack(d.prop, below: uaEntries) : d.value
                if d.prop.rawValue >= NNProp.svgStart { svg = true }
                if wanted { important.insert(p) }
            }
        }
        let importantInline = inline.contains { $0.important }
        func cascade() {
            var inlined = false
            for entry in rules.entries where applies(entry) {
                if !presented, !entry.isUA(uaEntries) { present() }
                if !inlined, entry.isImportant(importantEntries) { if !presented { present() }; inlined = true; applyInline() }
                for d in entry.decls {
                    var p = d.prop
                    if d.flips { flipped = true; if rtl { p = p.mirrored } }
                    s[p.rawValue] = Self.revertOrder(d.value).map { rolledBack(d.prop, below: min($0, entry.order)) } ?? d.value
                    if d.prop.rawValue >= NNProp.svgStart { svg = true }
                    if inlined { important.insert(p) }
                }
                for v in entry.vars { vars[v.name] = Self.revertOrder(v.value).map { rolledBackVar(v.name, below: min($0, entry.order)) ?? "revert-layer" } ?? v.value }
                for v in entry.native { native[v.name] = v.value }
            }
            if !presented { present() }
            if !inlined { applyInline() }
            if importantInline { applyInline(true) }
        }
        cascade()
        if flipped {
            let own: Bool
            switch s[NNProp.direction.rawValue] {
            case .keyword("rtl")?: own = true
            case .keyword("ltr")?, .keyword("initial")?: own = false
            default: own = parentRTL
            }
            if own != rtl {
                rtl = own
                s = [NNStyleValue?](repeating: nil, count: NNProp.count)
                vars = [:]; native = [:]; svg = false; important = []; presented = presentation.isEmpty
                if !presented, uaEntries == 0 { present() }
                cascade()
            }
        }
        // the user agent's themed control frame (ua.ts: a `border-image` on input / button) gives way to any author border,
        // border-radius or background, as Chrome drops the theme then (LayoutTheme::IsControlStyled): the UA border shows
        if s[NNProp.borderImageSource.rawValue].map({ $0 != .keyword("none") }) == true,
           uaEntries > 0, !inline.contains(where: { $0.prop == .borderImageSource }) {
            let author = rules.entries.filter { !$0.isUA(uaEntries) && $0.decls.contains { Self.themeDropping.contains($0.prop) } && applies($0) }
            if !author.contains(where: { $0.decls.contains { $0.prop == .borderImageSource } }),
               !author.isEmpty || inline.contains(where: { Self.themeDropping.contains($0.prop) }) {
                s[NNProp.borderImageSource.rawValue] = nil
            }
        }
        for (k, v) in inlineVars { vars[k] = v }
        return (s, vars, native, svg, important)
    }

    /// Author properties that drop a control's theme (Blink's HasAuthorBorder / HasAuthorBorderRadius / HasAuthorBackground).
    static let themeDropping: Set<NNProp> = [.borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth,
        .borderTopStyle, .borderRightStyle, .borderBottomStyle, .borderLeftStyle, .borderTopColor, .borderRightColor,
        .borderBottomColor, .borderLeftColor, .borderTopLeftRadius, .borderTopRightRadius, .borderBottomRightRadius,
        .borderBottomLeftRadius, .borderImageSource, .borderImageSlice, .borderImageWidth, .borderImageOutset, .borderImageRepeat,
        .backgroundColor, .backgroundImage, .backgroundSize, .backgroundPosition, .backgroundRepeat, .backgroundClip,
        .backgroundOrigin, .backgroundAttachment]

    /// The cascade order of a `revert-layer:<order>` value.
    static func revertOrder(_ v: NNStyleValue) -> Int? {
        guard case .keyword(let k) = v, k.hasPrefix("revert-layer:") else { return nil }
        return Int(k.dropFirst(13))
    }

    /// The same for a custom property's text (most values end at their first byte).
    static func revertOrder(_ v: String) -> Int? {
        guard v.utf8.first == 0x72, v.hasPrefix("revert-layer:") else { return nil }
        return Int(v.dropFirst(13))
    }

    /// Whether the element's used color scheme is dark (CSS Color Adjust 1 §2.1): `color-scheme: dark`, or `light dark`
    /// while the document is dark (its theme, else the device's); `light` is light, and `normal` is the page's supported
    /// schemes (the color-scheme meta, `env.pageScheme`: as Chrome, the computed value stays `normal`), light without
    /// one. light-dark() and the system colors resolve against it.
    static func usesDark(_ c: NNComputedStyle, env: NNStyleEnv) -> Bool {
        switch c[.colorScheme].keyword {
        case "dark"?: return true
        case "light dark"?: return env.dark
        case "light"?: return false
        default: return env.pageScheme == "dark" || (env.pageScheme == "light dark" && env.dark)
        }
    }

    static let animationProps: [NNProp] = [.animationName, .animationDuration, .animationTimingFunction, .animationDelay,
                                           .animationIterationCount, .animationDirection, .animationFillMode,
                                           .animationPlayState]

    /// Constant keyframes (CSS Animations 1 §3, CSS Cascade 5 §6.1): an animation whose keyframes give a property one
    /// value at 0 %, at 100 % and at every stop that sets it holds that value over its whole active interval; when that
    /// interval is every moment (no delay unless it fills backwards; infinite unless it fills forwards) the value is in
    /// the animation origin: above the normal declarations, below the `!important` ones. Set as specified values, so the
    /// properties no native animation drives (color, border colours…) take it too; a later animation of the list wins.
    /// The Kotlin twin is NNStyleResolver.constantKeyframes.
    static func constantKeyframes(_ spec: inout [NNStyleValue?], table: NNStyleTable, important: Set<NNProp>, rtl: Bool) {
        guard let names = spec[NNProp.animationName.rawValue]?.list else { return }
        func at(_ p: NNProp, _ i: Int) -> NNStyleValue? {
            guard let l = spec[p.rawValue]?.list, !l.isEmpty else { return nil }
            return l[i % l.count]
        }
        var held: [(NNProp, NNStyleValue)] = []
        for (i, n) in names.enumerated() {
            guard let name = n.keyword, let frames = table.keyframes[name], !frames.isEmpty else { continue }
            let fill = at(.animationFillMode, i)?.keyword ?? "none", count = at(.animationIterationCount, i)
            guard (at(.animationDelay, i)?.number ?? 0) <= 0 || fill == "backwards" || fill == "both",
                  count?.keyword == "infinite" || fill == "forwards" || fill == "both" else { continue }
            var value: [NNProp: NNStyleValue] = [:], first: [NNProp: Double] = [:], last: [NNProp: Double] = [:], mixed: Set<NNProp> = []
            for f in frames {
                for d in f.decls {
                    let p = d.flips && rtl ? d.prop.mirrored : d.prop
                    guard p != .animationTimingFunction else { continue }
                    // the author's value at that stop; a named range's stop: placed by its timeline (not known here)
                    if d.value == .keyword("revert-layer") || f.range != nil { mixed.insert(p); continue }
                    if let v = value[p], v != d.value { mixed.insert(p) }
                    value[p] = d.value
                    first[p] = min(first[p] ?? f.offset, f.offset)
                    last[p] = max(last[p] ?? f.offset, f.offset)
                }
            }
            for (p, v) in value where !mixed.contains(p) && first[p] == 0 && last[p] == 1 && !important.contains(p) { held.append((p, v)) }
        }
        for (p, v) in held { spec[p.rawValue] = v }
    }

    /// `parent` is the inheritance parent; `layoutParentDisplay` the display of the nearest box ancestor
    /// (differs from the parent's when the parent is `display: contents`), used for blockification.
    /// `inlineNative`: `--native-*` properties of the inline style.
    /// `inlineVars`: custom properties of the inline style (and native's own, e.g. a positioned popup's
    /// `--transform-origin`), set after the entries' ones.
    /// `containers`: the query containers around the element (`@container` conditions, cq* units).
    /// `pseudo`: the element's `::before` or `::after` box instead (its entries only, `parent` = the element's style).
    /// `presentation`: an SVG element's presentation attributes (NNInlineStyle.presentation), below every entry.
    /// `rootVars`: whether var() falls back to the table's `:root` custom properties (an element of the page: `fill=
    /// "var(--chart-1)"`); an svg file drawn by `<img>` is a document of its own, without the page's.
    public static func compute(_ rules: NNRuleSet, inline: [NNDecl] = [], presentation: [NNDecl] = [], inlineNative: [String: String] = [:],
                               inlineVars: [String: String] = [:], table: NNStyleTable,
                               env: NNStyleEnv, state: NNElementState = [], node: NNStyleNode? = nil, parent: NNComputedStyle?,
                               layoutParentDisplay: String? = nil, containers: NNContainers? = nil, pseudo: NNElementState = [],
                               rootVars: Bool = true, animatedVars: [String: String] = [:]) -> NNComputedStyle {
        let (declared, declaredVars, native, declaresSVG, important) = specified(rules, inline: inline, presentation: presentation, uaEntries: table.uaEntries,
                                                                  importantEntries: table.importantEntries, inlineVars: inlineVars,
                                                                  env: env, state: state, node: node, containers: containers, pseudo: pseudo,
                                                                  rtl: parent?.isRTL ?? false)
        var spec = declared
        if !table.keyframes.isEmpty, spec[NNProp.animationName.rawValue] != nil {
            constantKeyframes(&spec, table: table, important: important, rtl: parent?.isRTL ?? false)
        }
        var c = NNComputedStyle.initial
        c.important = important
        if let parent {
            for p in table.inheritedProps { c[p] = parent[p] }
            if let svg = parent.svg { // the SVG properties as a whole, then the ones that do not inherit
                c.svg = svg
                for p in table.svgResets where c[p] != NNProp.initial[p.rawValue] { c[p] = NNProp.initial[p.rawValue] }
            }
        }
        // the content language (HTML §3.2.6.2): the element's `lang`, else its parent's (NNProp.contentLanguage)
        if let lang = node?.styleAttribute("lang") { c[.contentLanguage] = .keyword(lang.lowercased()) }
        else if let parent { c[.contentLanguage] = parent[.contentLanguage] }
        // whether any declared value is a template: the passes that finish them are skipped otherwise (most elements)
        var templates = false
        // an inherited color computed from currentcolor (`fill-current/50` on an <svg>) inherits as computed, currentcolor
        // in it (CSS Color 5 §3): resolved again with this element's color, as an explicit `inherit` (currentColorValue)
        if let inherited = parent?.currentColorTemplates {
            for (p, text) in inherited where p.rawValue >= NNProp.svgStart ? !table.svgResets.contains(p) : table.inheritedProps.contains(p) {
                c[p] = .template(text)
                templates = true
            }
        }
        for p in declaresSVG ? NNProp.allCases : NNProp.coreCases {
            guard let v = spec[p.rawValue] else { continue }
            switch v {
            case .template: templates = true; c[p] = v
            case .keyword("inherit"):
                if let v = parent?.currentColorValue(p) { // resolved again with this element's color
                    c[p] = v
                    if case .template = v { templates = true }
                } else {
                    c[p] = parent?[p] ?? NNProp.initial[p.rawValue]
                }
            case .keyword("initial"): c[p] = NNProp.initial[p.rawValue]
            case .keyword("unset"): break // (a style attribute's) the inherited value or the initial one, as `c` holds it
            // `color: currentColor` (Tailwind's text-current) is the inherited color
            case .keyword(let k) where p == .color && k.lowercased() == "currentcolor": c[p] = parent?[p] ?? NNProp.initial[p.rawValue]
            default: c[p] = v
            }
        }
        for (i, p) in NNProp.firstLine.enumerated() {
            guard let v = spec[p.rawValue] else { continue }
            if case .keyword(let k) = v, k == "inherit" || (p == .color && k.lowercased() == "currentcolor") { continue }
            c.declaresFirstLine |= 1 << UInt64(i)
        }

        // custom properties: the element's own, then the ones it inherits (all but element-local ones inherit, as in CSS),
        // then `:root`'s for the scheme (every element inherits them; an ancestor that sets one wins, as in the cascade)
        // a CSS-wide keyword as a custom property's value (CSS Variables 1 §2.3): inherit, unset (custom properties
        // inherit) and revert take the parent's value, initial the registered initial value; else the guaranteed-invalid one
        var vars = declaredVars
        for (k, v) in declaredVars {
            // most values (`0`, `#fff`, `var(…)`) end here at their first byte: only i…, u…, r… can be a keyword
            guard let first = v.utf8.first.map({ $0 | 0x20 }), first == 0x69 || first == 0x75 || first == 0x72, v.utf8.count <= 12 else { continue }
            switch v.lowercased() {
            case "inherit", "unset", "revert", "revert-layer":
                vars[k] = parent?.inheritedVars[k] ?? (rootVars ? table.rootVar(k, dark: env.dark) : nil) ?? NNStyleTable.invalidVar
            case "initial": vars[k] = table.initialVars[k] ?? NNStyleTable.invalidVar
            default: break
            }
        }
        // a registered `<color>` / `<length>` custom property whose computed value does not match its syntax (`red green`,
        // a lowered light-dark()'s two fallbacks) is invalid at computed-value time: unset (CSS Properties and Values 1
        // §2.4), the parent's value for an inheriting one, else the registered initial value; never the invalid text
        // (MAIN painted `background: var(--t)` transparent). Android: NNStyleResolver.kt (lockstep)
        if !table.syntax.isEmpty {
            for (k, v) in declaredVars where vars[k] == v {
                guard let syntax = table.syntax[k] else { continue }
                let text = NNCSSText.readsVar(v) ? NNCSSText.substitute(v, lookup: { n in
                    n == k ? nil : (vars[n] ?? parent?.inheritedVars[n] ?? (rootVars ? table.rootVar(n, dark: env.dark) : nil)).flatMap { $0 == NNStyleTable.invalidVar ? nil : $0 }
                }, initial: table.initialVars) : v
                if let text, NNCSSText.matchesSyntax(syntax, text) { continue }
                vars[k] = (table.localVars.contains(k) ? nil : parent?.inheritedVars[k] ?? (rootVars ? table.rootVar(k, dark: env.dark) : nil))
                    ?? table.initialVars[k] ?? NNStyleTable.invalidVar
            }
        }
        // registered custom properties a running transition animates (NNLayoutAnimations.animatedVars): the element's
        // values over its cascade's, which `transitionVars` keeps
        let cascadeVars = vars
        if !animatedVars.isEmpty { vars.merge(animatedVars) { $1 } }
        // the parent's variables themselves when the element changes none (most elements), else its own values over them
        // (NNInheritedVars): a copy per element was ~26 KB of heap per box on Android under a theme's few hundred
        // variables (android-heap-per-box)
        let parentVars = parent?.inheritedVars ?? NNInheritedVars()
        var ownVars: [String: String] = [:]
        func inherit(_ k: String, _ v: String) {
            if (ownVars[k] ?? parentVars[k]) == v { return }
            ownVars[k] = v
        }
        for (k, v) in vars where !table.localVars.contains(k) { inherit(k, v) }
        // a custom property declared with var()s computes on the element that declares it (CSS Variables §3): what its
        // descendants inherit is that value (a theme preset's `--ring: var(--primary)` on <html>), invalid stays invalid
        if vars.values.contains(where: NNCSSText.readsVar) {
            let declared: (String) -> String? = { vars[$0] ?? parent?.inheritedVars[$0] ?? (rootVars ? table.rootVar($0, dark: env.dark) : nil) }
            for (k, v) in vars where NNCSSText.readsVar(v) && !table.localVars.contains(k) {
                let value = NNCSSText.substitute(v, lookup: { n in n == k ? nil : declared(n).flatMap { $0 == NNStyleTable.invalidVar ? nil : $0 } },
                                                 initial: table.initialVars) ?? NNStyleTable.invalidVar
                // a CSS-wide keyword the substitution produced (`--c: var(--none, unset)`) applies to the custom property
                // as if declared (CSS Variables 1 §3; Chrome 158, WPT wide-keyword-fallback-002): the parent's value
                switch value.trimmingCharacters(in: .whitespaces).lowercased() {
                case "inherit", "unset", "revert", "revert-layer":
                    inherit(k, parent?.inheritedVars[k] ?? (rootVars ? table.rootVar(k, dark: env.dark) : nil) ?? NNStyleTable.invalidVar)
                case "initial": inherit(k, table.initialVars[k] ?? NNStyleTable.invalidVar)
                default: inherit(k, value)
                }
            }
        }
        // root templates (root vars reading other vars: `--default-font-family: var(--font-geist-sans)`) resolve on the root
        // element, against its own vars (next/font's class on <html>, or not): every element inherits what it has
        if parent == nil, rootVars, !table.rootTemplates.isEmpty {
            let own: (String) -> String? = { vars[$0] ?? table.rootVar($0, dark: env.dark) }
            for name in table.rootTemplates where vars[name] == nil {
                guard let text = table.rootVar(name, dark: env.dark) else { continue }
                inherit(name, NNCSSText.substitute(text, lookup: own, initial: table.initialVars) ?? NNStyleTable.invalidVar)
            }
        }
        let inheritedVars = ownVars.isEmpty ? parentVars : parentVars.adding(ownVars)
        c.inheritedVars = inheritedVars
        let lookup: (String) -> String? = {
            let v = vars[$0] ?? inheritedVars[$0] ?? (rootVars ? table.rootVar($0, dark: env.dark) : nil)
            return v == NNStyleTable.invalidVar ? nil : v
        }
        if !table.syntax.isEmpty, let names = c[.transitionProperty].list, names.contains(where: { $0.keyword?.hasPrefix("--") == true }) {
            for case .keyword(let k) in names where table.syntax[k] != nil {
                let v = cascadeVars[k] ?? (table.localVars.contains(k) ? nil : parentVars[k]) ?? (rootVars ? table.rootVar(k, dark: env.dark) : nil) ?? table.initialVars[k]
                guard let v, v != NNStyleTable.invalidVar else { continue }
                c.transitionVars[k] = NNCSSText.readsVar(v) ? NNCSSText.substitute(v, lookup: { $0 == k ? nil : lookup($0) }, initial: table.initialVars) : v
            }
        }
        // a template finished for the element: its vars substituted, light-dark() resolved by its used color-scheme
        // (a style attribute's light-dark() too: its templates are the element's own)
        let lightDark = table.lightDark || !inline.isEmpty
        let dark = lightDark && Self.usesDark(c, env: env)
        let ownRem: Double? = parent == nil && table.remRuntime ? table.medium : nil // the root's templates: rem of the initial size
        func finish(_ text: String) -> String? {
            let t = table.finish(text, lookup: lookup, rem: ownRem)
            return lightDark ? t.map { NNCSSText.lightDark($0, dark: dark) } : t
        }
        /// A declaration invalid at computed-value time (a var() without fallback is missing) is unset.
        func unset(_ p: NNProp) -> NNStyleValue { table.inherited[p.rawValue] ? parent?[p] ?? NNProp.initial[p.rawValue] : NNProp.initial[p.rawValue] }
        // shorthands left to the runtime (`background: var(--button-bg)`, `border: 1px solid var(--x)`): substituted and
        // expanded once, each longhand takes its part (or its initial value); invalid when a var is missing
        var expanded: [String: [NNProp: NNStyleValue]?] = [:]
        for p in templates ? NNProp.allCases : [] {
            guard case .template(let text) = c[p], let (key, body) = NNCSSText.shorthandParts(text) else { continue }
            if expanded[text] == nil {
                expanded[text] = .some(finish(body)
                    .map { NNCSSText.viewportUnits(NNCSSText.containerUnits(NNCSSText.environment($0, env: env), containers: containers, env: env),
                                                   width: env.width, height: env.height) }
                    .flatMap { NNCSSText.shorthand(key, $0, fonts: table.fonts) })
            }
            if let values = expanded[text] ?? nil { c[p] = values[p] ?? NNProp.initial[p.rawValue] } else { c[p] = unset(p) }
        }
        // runtime templates of plain properties (`transform-origin: var(--transform-origin)`), before units resolve
        for p in templates ? plainTemplateProps : [] {
            guard case .template(let text) = c[p], !animationProps.contains(p) else { continue }
            if p == .fontFamily { // a family var (next/font's class var): one family, as the converter picks it
                let family = finish(text).map { NNInlineStyle.fontFamily($0, fonts: table.fonts) }
                c[p] = family == "inherit" ? parent?[p] ?? NNProp.initial[p.rawValue] : family.map { NNStyleValue.keyword($0) } ?? unset(p)
                continue
            }
            // background / mask sizes and positions with font-relative units (shadcn-v4's shimmer `calc(200% + (3ch +
            // 40px) * 2)`): with the composed properties, in the element's font
            if NNProp.layerLengths.contains(p), let t = finish(text), NNCSSText.hasFontUnits(t) { continue }
            if let t = finish(text),
               let v = NNCSSText.plain(p, NNCSSText.viewportUnits(NNCSSText.containerUnits(NNCSSText.environment(t, env: env), containers: containers, env: env),
                                                                width: env.width, height: env.height)) {
                c[p] = v
                if p == .width || p == .height, case .keyword = v, t.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().hasPrefix("calc-size(") {
                    if p == .width { c.calcWidth = true } else { c.calcHeight = true }
                }
                if NNCSSText.movesWithKeyboard(t) { c.readsKeyboard = true }
            } else {
                c[p] = unset(p)
            }
        }
        // an animation longhand's template (Radix Themes' `animation-delay: calc(var(--d) * -1)`): its own list; the
        // shorthand's (tw-animate-css's `animate-in` reads `--tw-duration`) expanded with the shorthands above
        for p in templates ? animationProps : [] {
            guard case .template(let text) = c[p] else { continue }
            c[p] = finish(text).flatMap { NNCSSText.plain(p, NNCSSText.viewportUnits(NNCSSText.environment($0, env: env), width: env.width, height: env.height)) } ?? unset(p)
        }
        if (c[.animationName].list ?? []).contains(where: { $0.keyword != "none" }) { c.animationVars = vars }

        // zoom (CSS Viewport 1 §5): the element's lengths × the product of its and its ancestors' zooms; a length it
        // inherits (its parent's, already scaled by the parent's product) × its own zoom; em follows the scaled font size
        let ownZoom: Double = { if case .number(let z) = c[.zoom], z > 0 { return z }; return 1 }()
        c.zoomFactor = (parent?.zoomFactor ?? 1) * ownZoom
        // an SVG element inside an svg: its lengths are user units, which the outer svg's viewBox (or its zoom: NNSVG
        // build) scales (Blink LayoutSVGRoot); zoomed here too they were scaled twice (a 24 × 24 rect drew 6 × 6 in its
        // 12 × 12 svg at zoom .5; edge-logged-in-fix)
        let zooms = (c.zoomFactor != 1 || ownZoom != 1) && !Self.insideSVG(node)
        /// the factor of a length property: declared here (not `inherit`) or its initial value (a non-inherited one's: a
        /// default `medium` border) × the product, else (inherited) × the own zoom
        func zoomOf(_ p: NNProp) -> Double {
            switch spec[p.rawValue] {
            case .keyword("inherit")?: return ownZoom
            case nil, .keyword("unset")?: return table.inherited[p.rawValue] ? ownZoom : c.zoomFactor
            default: return c.zoomFactor
            }
        }

        // (the root's parent: the initial font size, Android's text-scale opt-in's too: NNStyleTable.medium)
        let parentFont = parent?[.fontSize].number ?? table.medium
        // math-depth (MathML Core §3.2): `add(n)` from the parent's; `auto-add` adds 1 only under `math-style: compact`,
        // which the runtimes do not take (the parent's)
        let parentDepth = parent?[.mathDepth].number ?? 0
        if case .keyword(let k) = c[.mathDepth] {
            c[.mathDepth] = .number(parentDepth + (k.hasPrefix("add(") ? Double(k.dropFirst(4).dropLast()) ?? 0 : 0))
        }
        let parentFactor = parent == nil ? 1 : parent!.mediumFactor
        let medium = (c[.fontFamily].keyword == "monospace" ? 13.0 : 16) * table.medium / 16
        switch spec[NNProp.fontSize.rawValue] {
        case nil, .keyword("inherit")?: c.mediumFactor = parentFactor
        case .em(let n)?: c.mediumFactor = parentFactor.map { $0 * n }
        case .percent(let n)?: c.mediumFactor = parentFactor.map { $0 * n / 100 }
        case .keyword("initial")?, .keyword("medium")?: c.mediumFactor = 1
        default: c.mediumFactor = nil
        }
        switch spec[NNProp.fontSize.rawValue] {
        case nil, .keyword("inherit")?: c.fontScale = 1
        case .em(let n)?: c.fontScale = n
        case .percent(let n)?: c.fontScale = n / 100
        default: c.fontScale = nil
        }
        switch c[.fontSize] {
        case _ where c.mediumFactor != nil && (medium != 16 || parent?[.fontFamily].keyword == "monospace"):
            c[.fontSize] = .number(c.mediumFactor! * medium) // to or from the default fixed font's size
        case .em(let n): c[.fontSize] = .number(n * parentFont)
        // rem of the root's own font size: the initial one (CSS Values 4 §6.1.1.1)
        case .rem(let n): c[.fontSize] = .number(n * (parent == nil ? table.medium : table.rem))
        case .percent(let n): c[.fontSize] = .number(n / 100 * parentFont)
        case .viewport(let n, let h): c[.fontSize] = .number(n / 100 * (h ? env.height : env.width))
        // `font-size: math` (MathML Core §3.3; Blink's MathScriptScaleFactor): the parent's size × 0.71 per math-depth
        // step down from the parent's (÷ per step up), the scale-downs of a font without a MATH table
        case .keyword("math"): c[.fontSize] = .number(min(parentFont * NNStyleValue.mathScale((c[.mathDepth].number ?? 0) - parentDepth), 10_000))
        // `font: -apple-system-body` (the converter's `ios` entry): the text style's size at the user's text size (Safari's
        // Dynamic Type opt-in); a keyword iOS has no style for keeps the parent's size
        case .keyword(let k) where k.hasPrefix("-apple-system-"): c[.fontSize] = .number(NNStyleEnv.textStyleSize(k, env.textSize) ?? parentFont)
        case .keyword(let k) where NNEnvLength.isRuntime(k): // `5cqi`, `max(16px, min(5cqi, 48px))`, `2ch`: the parent's font
            let font = NNFontContext(parent, fontSize: parentFont, table: table, rem: parent == nil ? table.medium : nil)
            c[.fontSize] = NNEnvLength.evaluate(k, env: env, containers: containers, font: font).map { .number($0) } ?? .number(parentFont)
        default: break
        }
        if zooms, case .number(let n) = c[.fontSize] {
            // relative to the parent's (scaled) size: × the own zoom; an absolute size (px, rem, vw, a keyword of medium): × the product
            switch spec[NNProp.fontSize.rawValue] {
            case _ where c.mediumFactor != nil && (medium != 16 || parent?[.fontFamily].keyword == "monospace"): c[.fontSize] = .number(n * c.zoomFactor)
            case nil, .keyword("inherit")?, .keyword("unset")?, .em?, .percent?, .keyword("math")?, .keyword("larger")?, .keyword("smaller")?:
                c[.fontSize] = .number(n * ownZoom)
            default: c[.fontSize] = .number(n * c.zoomFactor)
            }
        }
        let parentWeight = parent?[.fontWeight].number ?? 400
        switch c[.fontWeight].keyword {
        case "bolder": c[.fontWeight] = .number(parentWeight < 350 ? 400 : parentWeight < 550 ? 700 : parentWeight < 900 ? 900 : parentWeight)
        case "lighter": c[.fontWeight] = .number(parentWeight < 550 ? 100 : parentWeight < 750 ? 400 : 700)
        case "normal": c[.fontWeight] = .number(400)
        case "bold": c[.fontWeight] = .number(700)
        default: break
        }

        let fontSize = c[.fontSize].number ?? 16
        // rem: the root element's font size (the root's own, as it computes now)
        let rem = node?.styleTag == "html" ? fontSize : table.rem
        switch c[.lineHeight] {
        case .em(let n): c[.lineHeight] = .number(n * fontSize)
        case .rem(let n): c[.lineHeight] = .number(n * rem)
        case .percent(let n): c[.lineHeight] = .number(n / 100 * fontSize)
        // `2lh`, `calc(1lh + 4px)`, `3ch`: the element's font, `lh` the parent's line height (CSS Values 4 §6.1.1)
        case .keyword(let k) where NNEnvLength.isRuntime(k):
            let inherited = parent.map { p in p.lineHeightPx ?? NNFontContext(p, fontSize: parentFont, table: table).units.lineHeight }
            let own = NNFontContext(c, fontSize: fontSize, table: table, lineHeight: inherited ?? NNFontContext(c, fontSize: fontSize, table: table).units.lineHeight)
            c[.lineHeight] = NNEnvLength.evaluate(k, env: env, containers: containers, font: own).map { .number($0) } ?? (parent?[.lineHeight] ?? .keyword("normal"))
        default: break
        }
        if zooms, case .number(let n) = c[.lineHeight] {
            switch spec[NNProp.lineHeight.rawValue] {
            case .em?, .percent?: break // of the scaled font size
            case .keyword(let k)? where NNEnvLength.isRuntime(k): break
            default: c[.lineHeight] = .number(n * zoomOf(.lineHeight))
            }
        }
        var font: NNFontContext? // the element's own font, for the font-relative units: made for an element that uses one
        decorationPercents(&c, fontSize: fontSize)
        // zoom's lengths inside composed values: shadows' offsets, blur and spread, grid track sizes (edge-logged-in-fix)
        if zooms { for p in NNProp.zoomedComposed { let z = zoomOf(p); if z != 1 { c[p] = Self.zoomed(c[p], z, rem: rem) } } }
        for p in c.svg == nil ? NNProp.coreCases : NNProp.allCases where p != .fontSize && p != .lineHeight {
            let z = zooms && NNProp.zoomedLengths.contains(p) ? zoomOf(p) : 1
            switch c[p] {
            case .em(let n): c[p] = .number(n * fontSize)
            case .rem(let n): c[p] = .number(n * rem * z)
            case .number(let n) where z != 1: c[p] = .number(n * z)
            // a %/px sum (`calc(100% - 2rem)`): its px part
            case .list(let items) where z != 1 && !items.contains(where: { if case .keyword(let k) = $0 { return NNEnvLength.isRuntime(k) }; return Self.fontRelative($0) }):
                c[p] = .list(items.map {
                    switch $0 {
                    case .number(let n): return .number(n * z)
                    case .rem(let n): return .number(n * rem * z)
                    case .viewport(let n, let h): return .number(n / 100 * (h ? env.height : env.width) * z)
                    default: return $0
                    }
                })
            // em inside lists (`transform-origin: 5em 10em`, background positions): computed, so `inherit` takes px
            case .list(let items) where items.contains(where: Self.hasEm):
                // and the runtime lengths in it (font-relative units, env(), cq*), as a lone value's below
                c[p] = Self.listResolved(c[p], fontSize: fontSize, rem: rem, font: &font, style: c, table: table, env: env, containers: containers)
            case .viewport(let n, let h): c[p] = .number(n / 100 * (h ? env.height : env.width) * z)
            // env(), cq*, viewport and font-relative units, calc()/max()/min() of them; a box length's percentage stays
            // one (`calc(100% - 4ch)`: NNYoga resolves it against the containing block)
            case .keyword(let k) where NNEnvLength.isRuntime(k):
                if font == nil { font = NNFontContext(c, fontSize: fontSize, table: table) }
                // (vertical-align's percentages: of the line height, NNLineBox.align; letter-spacing's: of the font size,
                // kept to inherit as percentages, CSS Text 4 §8.2; text-indent's: of the block's width, `calc(5em - 0%)`)
                if let v = NNEnvLength.evaluate(k, env: env, containers: containers, font: font,
                                                percent: NNProp.percentLengths.contains(p) || p == .verticalAlign || p == .letterSpacing || p == .textIndent) {
                    c[p] = v.value
                    // (a font-relative part follows the scaled font already: such a mix is left as computed)
                    if z != 1, case .number(let n) = v.value, !Self.fontRelative(k) { c[p] = .number(n * z) }
                }
                if NNCSSText.movesWithKeyboard(k) { c.readsKeyboard = true }
            // an elliptical corner (`{x, y}`): its two radii computed the same way
            case .object(let o) where NNProp.radii.contains(p):
                c[p] = .object(o.mapValues { v in
                    switch v {
                    case .em(let n): return .number(n * fontSize)
                    case .rem(let n): return .number(n * rem * z)
                    case .number(let n): return .number(n * z)
                    case .viewport(let n, let h): return .number(n / 100 * (h ? env.height : env.width) * z)
                    case .keyword(let k) where NNEnvLength.isRuntime(k):
                        if font == nil { font = NNFontContext(c, fontSize: fontSize, table: table) }
                        return NNEnvLength.evaluate(k, env: env, containers: containers, font: font, percent: true)?.value ?? .number(0)
                    default: return v
                    }
                })
            default: break
            }
        }

        // colors computed from currentcolor (`color-mix(in oklab, currentcolor 50%, transparent)`): `color` mixes the
        // inherited color, the other color properties the element's own
        if case .template(let text) = c[.color] {
            c[.color] = finish(text)
                .flatMap { NNCSSText.colorValue(.color, $0, currentColor: parent?.color ?? .black) } ?? unset(.color)
        }
        for p in templates ? colorTemplateProps : [] {
            if case .template(let text) = c[p] {
                let finished = finish(text)
                c[p] = finished.flatMap { NNCSSText.colorValue(p, $0, currentColor: c.color) } ?? unset(p)
                // kept with this element's custom properties: a child's `inherit` substitutes only currentcolor
                if let finished, NNCSSText.has(finished, "currentcolor", ignoringCase: true) {
                    c.currentColorTemplates = (c.currentColorTemplates ?? [:]).merging([p: finished]) { $1 }
                }
            }
        }
        if case .color(let color) = c[.color] {
            for (i, p) in NNProp.currentColorKeywords.dropLast().enumerated() where c[p] == .keyword("currentColor") {
                c[p] = .color(color)
                c.currentColorKeywords |= 1 << i
            }
        }
        for (style, width) in zip(NNProp.borderStyles, [NNProp.borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth]) {
            if let k = c[style].keyword, k == "none" || k == "hidden" { c[width] = .number(0) } // a side without a style has no width
        }
        for p in NNProp.snappedWidths { if case .number(let w) = c[p], w > 0 { c[p] = .number(snapWidth(w, scale: env.scale)) } }
        if c[.outlineColor] == .keyword("currentColor") { c[.outlineColor] = c[.color]; c.currentColorKeywords |= 1 << 6 }
        // `outline-width` keeps its value under `outline-style: none` (CSS UI 4 §5.2; `inherit` reads it): not drawn then

        // a basic shape's font-relative and viewport lengths (`polygon(0 0, 20em 0, 50vw 20px)`) in px as the element
        // computes them (Masking 1 §5.1 <length-percentage>s); NNClipShape resolves the percentages against the box
        if case .keyword(let k) = c[.clipPath], k != "none", !k.hasPrefix("url("), !k.hasPrefix("path("), NNEnvLength.hasRelativeLength(k) {
            if font == nil { font = NNFontContext(c, fontSize: fontSize, table: table) }
            c[.clipPath] = .keyword(NNCSSText.fontUnits(NNCSSText.viewportUnits(k, width: env.width, height: env.height), font: font!))
        }
        // the legacy `clip`'s rect() too (CSS Masking 1 §8: <length>s)
        if case .keyword(let k) = c[.clip], k.hasPrefix("rect("), NNEnvLength.hasRelativeLength(k) {
            if font == nil { font = NNFontContext(c, fontSize: fontSize, table: table) }
            c[.clip] = .keyword(NNCSSText.fontUnits(NNCSSText.viewportUnits(k, width: env.width, height: env.height), font: font!))
        }
        // overflow-clip-margin's length in a font-relative or viewport unit (`content-box 1em`, CSS Overflow 4 §3.3)
        if case .keyword(let k) = c[.overflowClipMargin], !k.hasSuffix("px") {
            if font == nil { font = NNFontContext(c, fontSize: fontSize, table: table) }
            c[.overflowClipMargin] = NNInlineStyle.clipMargin(NNCSSText.fontUnits(NNCSSText.viewportUnits(k, width: env.width, height: env.height), font: font!))
                .map { .keyword($0) } ?? .keyword("padding-box 0px")
        }
        let currentColor = c.color
        for p in templates ? composedTemplateProps : [] {
            if case .template(let text) = c[p] {
                if font == nil { font = NNFontContext(c, fontSize: fontSize, table: table) }
                let t = finish(text)
                // env(keyboard-inset-height) in a composed value restyles with the keyboard too (NNDocument)
                if let t, NNCSSText.movesWithKeyboard(t) { c.readsKeyboard = true }
                // viewport and container units and env() in px too (`translateY(100vh)`, `translate: 0 50dvh`, a gradient
                // stop's `5cqw`), as the other templates
                let units = { (t: String) in NNCSSText.fontUnits(NNCSSText.viewportUnits(NNCSSText.containerUnits(NNCSSText.environment(t, env: env), containers: containers, env: env),
                                                                                         width: env.width, height: env.height), font: font!) }
                if NNProp.layerLengths.contains(p) { // a plain value, its units resolved first
                    c[p] = t.flatMap { NNCSSText.plain(p, units($0)) } ?? unset(p)
                    continue
                }
                c[p] = t.map { NNCSSText.value(p, units($0), currentColor: currentColor) } ?? unset(p)
                // zoom: a shadow's lengths finished here (Tailwind's shadow-* are var() templates); em ones follow the
                // zoomed font, so a text with any is left as computed, as a lone value's (edge-logged-in-fix)
                if zooms, let t, NNProp.zoomedComposed.contains(p), !Self.fontRelative(t) { let z = zoomOf(p); if z != 1 { c[p] = Self.zoomed(c[p], z, rem: rem) } }
            }
        }
        derivePaint(&c, parent: parent, env: nil)

        // `display: list-item` lays out as a block with a marker
        // (an inline list item as an inline or inline-block box)
        if case .keyword(let k) = c[.display], k.hasSuffix("list-item") {
            c[.display] = .keyword(k == "inline-list-item" ? "inline" : k == "inline-block-list-item" ? "inline-block" : "block")
            c.listItem = true
        }
        // `display: -webkit-box` / `-webkit-inline-box` (Compatibility §3; CSS Overflow 4 §4.2): a block (inline-block)
        // box whose `-webkit-line-clamp` applies with `-webkit-box-orient: vertical` only; on any other box it does not
        // (Tailwind's `line-clamp-1 flex` is a flex container, WPT webkit-line-clamp-002 a horizontal box)
        if case .keyword(let k) = c[.display], k == "-webkit-box" || k == "-webkit-inline-box" {
            c[.display] = .keyword(k == "-webkit-box" ? "block" : "inline-block")
            if c[.boxOrient].keyword == "vertical" { c.lineClamp = max(0, Int(c[.numberOfLines].number ?? 0)) }
        }
        // Blockification (CSS 2.1 §9.7): flex and grid items and absolutely positioned boxes are blocks (an inline
        // `absolute` badge must not join its parent's line of text); the root element is never inline.
        let display = c[.display].keyword
        let container = layoutParentDisplay ?? parent?[.display].keyword
        let outOfFlow = c[.position].keyword == "absolute" || c[.position].keyword == "fixed"
        // a float is blockified too; an absolutely positioned box does not float (CSS 2.1 §9.7)
        if outOfFlow, c[.float] != .keyword("none") { c[.float] = .keyword("none") }
        let floated = c[.float] != .keyword("none")
        if outOfFlow, let display, display.hasPrefix("inline") { c.inlineLevel = true }
        if outOfFlow || floated || ["flex", "inline-flex", "grid", "inline-grid"].contains(container) {
            if display == "inline" || display == "inline-block" { c[.display] = .keyword("block") }
            else if display == "inline-flex" { c[.display] = .keyword("flex") }
            else if display == "inline-grid" { c[.display] = .keyword("grid") }
            // and layout-internal boxes are block containers, an inline-table a table (CSS Display 3 §2.7): a `td` in a
            // `display: flex` row (react-day-picker's weeks) is a block flex item, not a table cell
            else if display == "inline-table" { c[.display] = .keyword("table") }
            else if let display, display.hasPrefix("table-") { c[.display] = .keyword("block") }
        }
        if parent == nil, display == "inline" || display == "inline-block" { c[.display] = .keyword("block") }

        c.native = NNNativeStyle.cascade(inherited: parent?.native ?? [:], declared: native, inline: inlineNative)
        c.material = NNMaterial.decide(c, env: env)
        return c
    }

    /// What the resolver derives from `filter` and `backdrop-filter` (again for their animated values:
    /// NNLayoutAnimations.paintStyle): the color matrix of the element's and its ancestors' color functions, which
    /// apply to everything the element and its descendants paint; with `env`, the material.
    static func derivePaint(_ c: inout NNComputedStyle, parent: NNComputedStyle?, env: NNStyleEnv?) {
        let own = NNColorMatrix(filters: c[.filter].list ?? [])
        let inheritedMatrix = parent?.colorMatrix ?? .identity
        c[.colorFilter] = own.isIdentity && inheritedMatrix.isIdentity ? .list([]) : own.after(inheritedMatrix).value
        if let env { c.material = NNMaterial.decide(c, env: env) }
    }
}

public extension NNComputedStyle {
    var display: String { self[.display].keyword ?? "inline" }
    var fontSize: Double { self[.fontSize].number ?? 16 }
    var fontWeight: Double { self[.fontWeight].number ?? 400 }
    var color: NNColor { self[.color].color ?? .black }

    /// `line-height` in px, nil for `normal` (port of `lineHeightPx`).
    var lineHeightPx: Double? {
        switch self[.lineHeight] {
        case .number(let n): return n
        case .multiplier(let m): return (m * fontSize * 64).rounded() / 64 // layout units: 1.4286 × 14px is 20px
        default: return nil
        }
    }

    /// `letter-spacing` in px (`normal` = 0).
    /// letter-spacing in px: a percentage (`10%`, `calc(0.05em + 5%)`: CSS Text 4 §8.2) of the element's own font size,
    /// as the computed value keeps it (a child inherits the percentage).
    var letterSpacing: Double { NNEnvLength.resolve(self[.letterSpacing], basis: fontSize) ?? 0 }

    /// The color matrix of this element's and its ancestors' `filter` color functions.
    var colorMatrix: NNColorMatrix { NNColorMatrix(value: self[.colorFilter]) ?? .identity }

    /// `overflow` clips the box when either axis is not visible.
    var clips: Bool { self[.overflowX].keyword != "visible" || self[.overflowY].keyword != "visible" }

    /// CSS Overflow §3: visible computes to auto unless the other axis is visible or clip.
    func overflowVisible(_ axis: NNProp) -> Bool {
        guard self[axis].keyword == "visible" else { return false }
        let other = self[axis == .overflowX ? .overflowY : .overflowX].keyword
        return other == "visible" || other == "clip"
    }

    /// `direction: rtl`: the inline base direction runs from the right.
    var isRTL: Bool { self[.direction].keyword == "rtl" }

    /// `text-align` as a physical side: `start`/`end` (and `match-parent`) by the direction; `center`, `justify` as they are.
    var textAlignSide: String {
        let k = self[.textAlign].keyword ?? "start"
        switch k {
        case "left", "right", "center", "justify": return k
        case "end": return isRTL ? "left" : "right"
        default: return isRTL ? "right" : "left"
        }
    }

    /// The box's content is clipped to its padding box: `overflow` other than visible, or paint containment.
    var clipsContent: Bool { clips || containment.contains(.paint) }

    /// Its pictures are scaled without smoothing (`image-rendering: pixelated` or `crisp-edges`, CSS Images 3 §5.4:
    /// nearest neighbour up and down, as Chrome draws both). Android: NNPaint.pixelated.
    var pixelated: Bool { let k = self[.imageRendering].keyword; return k == "pixelated" || k == "crisp-edges" }

    /// Its scrollbars hidden, as Chrome: `scrollbar-width: none`; else, while `scrollbar-width` and `scrollbar-color`
    /// are both `auto` (CSS Scrollbars 1 §3; Chrome 121+), a `::-webkit-scrollbar` rule gives it custom scrollbars,
    /// which show only a painted thumb and nothing with `display: none` (measured on Chrome 156 for Android:
    ///). Native indicators stand in for a painted thumb (its colours are not drawn).
    var hidesScrollbars: Bool {
        let width = self[.scrollbarWidth].keyword ?? "auto"
        if width != "auto" || (self[.scrollbarColor].keyword ?? "auto") != "auto" { return width == "none" }
        guard self[.webkitScrollbar].keyword == "custom" else { return false }
        return self[.webkitScrollbarDisplay].keyword == "none" || self[.webkitScrollbarThumb].keyword != "visible"
    }

    /// `content-visibility: hidden` where it applies: a box size containment can apply to (CSS Contain 2 §4), not one
    /// without a principal box (`display: none | contents`), a non-atomic inline, an internal table box other than a cell,
    /// a ruby box (WPT content-visibility-on-display-contents: the contents of a `display: contents` element still show).
    var hidesContents: Bool {
        guard self[.contentVisibility] == .keyword("hidden") else { return false }
        let d = display
        return !(d == "none" || d == "contents" || d == "inline" || d.hasPrefix("ruby") || d.hasPrefix("table-") && d != "table-cell" && d != "table-caption")
    }

    /// The containment types of `contain` that apply to the box (CSS Containment 2 §3): none without a principal box
    /// (`display: none | contents`) or for a non-atomic inline box (`replaced`: an image or svg is atomic); layout and
    /// paint not for internal table boxes other than cells, size not for any of them nor for tables; none for internal
    /// ruby boxes.
    /// `content-visibility: hidden` (CSS Contain 2 §4) adds size, layout, style and paint containment; its contents are
    /// skipped (NNDocument.skipsContents).
    func containment(replaced: Bool = false) -> NNContainment {
        let hidden = hidesContents
        let k: String
        if case .keyword(let w) = self[.contain], w != "none" { k = hidden ? w + " size layout style paint" : w }
        else if hidden { k = "size layout style paint" } else { return [] }
        let d = display
        if d == "none" || d == "contents" || d == "inline" && !replaced || d.hasPrefix("ruby-") { return [] }
        var c = NNContainment(k)
        if d.hasPrefix("table-") && d != "table-caption" {
            c.remove(.size)
            c.remove(.inlineSize)
            if d != "table-cell" { c.remove(.layout); c.remove(.paint) }
        } else if d == "table" || d == "inline-table" {
            c.remove(.size)
            c.remove(.inlineSize)
        }
        return c
    }
    var containment: NNContainment { containment() }
    /// Style containment (CSS Contain 2 §3.3), which applies to every box, inline ones included: counters changed
    /// inside are scoped to the subtree, and its list items belong to no list outside it.
    var styleContained: Bool {
        if hidesContents { return true }
        guard case .keyword(let k) = self[.contain], display != "none" else { return false }
        return NNContainment(k).contains(.style)
    }

    /// A scroll container (CSS Overflow 3 §3.1): `hidden`, `auto` or `scroll` on either axis. `clip` clips without
    /// being one: it makes no formatting context (margins collapse through it, as in Chrome) and keeps an inline-block's
    /// baseline on its last line.
    var isScrollContainer: Bool { Self.scrolls(self[.overflowX].keyword) || Self.scrolls(self[.overflowY].keyword) }
    private static func scrolls(_ k: String?) -> Bool { k == "hidden" || k == "auto" || k == "scroll" }
}

/// The types of `contain` (CSS Containment 2 §2), from the converter's canonical list (`strict`/`content` expanded).
public struct NNContainment: OptionSet, Sendable {
    public let rawValue: UInt8
    public static let size = NNContainment(rawValue: 1), inlineSize = NNContainment(rawValue: 2), layout = NNContainment(rawValue: 4)
    public static let style = NNContainment(rawValue: 8), paint = NNContainment(rawValue: 16)
    public init(rawValue: UInt8) { self.rawValue = rawValue }
    init(_ keywords: String) {
        var c: NNContainment = []
        for w in keywords.split(separator: " ") {
            switch w {
            case "size": c.insert(.size)
            case "inline-size": c.insert(.inlineSize)
            case "layout": c.insert(.layout)
            case "style": c.insert(.style)
            case "paint": c.insert(.paint)
            default: break
            }
        }
        self = c
    }
    /// The canonical list of a `contain` value (the converter's `containKeywords`): nil when invalid.
    static func keywords(_ text: String) -> String? {
        let words = text.lowercased().split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" }).map(String.init)
        if words == ["none"] { return "none" }
        if words == ["strict"] { return "size layout style paint" }
        if words == ["content"] { return "layout style paint" }
        let order = ["size", "inline-size", "layout", "style", "paint"]
        guard !words.isEmpty, Set(words).count == words.count, words.allSatisfy(order.contains),
              !(words.contains("size") && words.contains("inline-size")) else { return nil }
        return order.filter(words.contains).joined(separator: " ")
    }
    /// A containing block for absolutely and fixed positioned descendants, a stacking context and an independent
    /// formatting context (layout and paint containment, §3.2 and §3.4).
    var isContainer: Bool { !isDisjoint(with: [.layout, .paint]) }
}

/// Lengths the compiler leaves with `env(safe-area-inset-*)` or `env(keyboard-inset-height)` in them
/// (src/compiler/styles/values.ts): "env(safe-area-inset-top)", "-env(…)", "calc(68px + max(env(safe-area-inset-bottom),
/// 12px))", and cq* units ("10cqw", "max(16px, 5cqi)"), vmin/vmax. Sums, differences, products and quotients by numbers,
/// unary minus, calc(), max(), min(), clamp() of px (rem and absolute units in inline styles), viewport units, container
/// units and the insets; anything else leaves the value unresolved. A box length (NNProp.boxLengths) keeps its
/// percentages for the layout, which resolves them against the containing block (`resolve`).
enum NNEnvLength {
    /// The environment variables the runtime knows (SPEC §10.5); nil for others.
    static func variable(_ name: String, env: NNStyleEnv) -> Double? {
        switch name {
        case "safe-area-inset-top": return env.safeArea[0]
        case "safe-area-inset-right": return env.safeArea[1]
        case "safe-area-inset-bottom": return max(0, env.safeArea[2] - env.covered)
        case "safe-area-inset-left": return env.safeArea[3]
        case "keyboard-inset-height": return env.keyboard
        default: return nil
        }
    }

    static func evaluate(_ text: String, env: NNStyleEnv, containers: NNContainers? = nil, font: NNFontContext? = nil) -> Double? {
        guard let v = evaluate(text, env: env, containers: containers, font: font, percent: false) else { return nil }
        return v.px
    }

    /// With `percent`, the value keeps its percentages (a box length): `.number`, `.list([.percent, .number])` for a
    /// sum (`calc(50% + 2em)`), and for min()/max()/clamp() of a percentage (`min(80%, 56ch)`, `calc(100% -
    /// max(10%, 2rem))`) the expression over those, every other unit in px: `.list([.keyword(op), operands…])` with op
    /// `min`, `max`, `calc` (a sum) or `*` (a number times an operand), which `resolve` evaluates.
    static func evaluate(_ text: String, env: NNStyleEnv, containers: NNContainers?, font: NNFontContext?, percent: Bool) -> (px: Double, value: NNStyleValue)? {
        var p = Parser(s: Array(text.utf8), env: env, containers: containers ?? NNContainers(), font: font, percents: percent)
        guard let v = p.sum() else { return nil }
        p.spaces()
        return p.i == p.s.count ? (v.px, v.value) : nil
    }

    /// A box length the layout resolves (`.number`, `.percent`, a `.list` of `evaluate(percent: true)`) in px, its
    /// percentages of `basis`; nil for anything else.
    static func resolve(_ v: NNStyleValue, basis: Double) -> Double? {
        switch v {
        case .number(let n): return n
        case .percent(let p): return p / 100 * basis
        case .list(let parts):
            guard case .keyword(let op)? = parts.first else {
                guard parts.count == 2, case .percent(let p) = parts[0], case .number(let px) = parts[1] else { return nil }
                return p / 100 * basis + px
            }
            var args: [Double] = []
            for part in parts.dropFirst() { guard let a = resolve(part, basis: basis) else { return nil }; args.append(a) }
            switch op {
            case "calc": return args.reduce(0, +)
            case "min": return args.min()
            case "max": return args.max()
            case "*": return args.count == 2 ? args[0] * args[1] : nil
            default: return nil
            }
        default: return nil
        }
    }

    private static let containerUnits = ["cqw", "cqh", "cqi", "cqb", "cqmin", "cqmax"]

    /// A length the converter left for the runtime: env(safe-area-inset-*), cq* units, calc()/max()/min() of them.
    /// It runs for every keyword value of every element (`flex`, `auto`, `relative`…), so the first and last bytes
    /// rule those out before any string search: a function ends in `)`, a cq length starts like a number.
    static func isRuntime(_ k: String) -> Bool {
        let u = k.utf8
        guard let first = u.first, let last = u.last else { return false }
        if last == UInt8(ascii: ")") {
            return k.hasPrefix("env(") || k.hasPrefix("-env(") || k.hasPrefix("calc(") || k.hasPrefix("max(") || k.hasPrefix("min(")
                || k.hasPrefix("-max(") || k.hasPrefix("-min(") || k.hasPrefix("clamp(")
        }
        guard first == UInt8(ascii: "-") || first == UInt8(ascii: ".") || (first >= UInt8(ascii: "0") && first <= UInt8(ascii: "9")) else { return false }
        return containerUnits.contains { k.hasSuffix($0) } || k.hasSuffix("vmin") || k.hasSuffix("vmax")
            || fontUnits.contains { k.hasSuffix($0) }
    }

    /// Whether CSS text has a font-relative or viewport length (`20em`, `50vw`): a digit or `.` before the unit.
    static func hasRelativeLength(_ text: String) -> Bool {
        let u = Array(text.utf8)
        for i in u.indices.dropFirst() where (u[i - 1] >= UInt8(ascii: "0") && u[i - 1] <= UInt8(ascii: "9")) || u[i - 1] == UInt8(ascii: ".") {
            let rest = String(decoding: u[i...].prefix(4), as: UTF8.self)
            if relativeUnits.contains(where: rest.hasPrefix) { return true }
        }
        return false
    }
    private static let relativeUnits = ["em", "rem", "ex", "ch", "cap", "ic", "lh", "vw", "vh", "vmin", "vmax", "dv", "sv", "lv", "rch", "rex", "rcap", "ric", "rlh"]

    /// The font-relative units the converter leaves to the runtime (`4ch`, `2ex`, `1lh`), alone or in calc().
    private static let fontUnits = ["ch", "ex", "cap", "ic", "lh"]

    /// A declared value with cq* units: its element is styled again when its container's size changes.
    static func usesContainerUnits(_ v: NNStyleValue) -> Bool {
        let k: String
        switch v { case .keyword(let t), .template(let t): k = t; default: return false } // a composed value's text too (a gradient)
        guard k.contains("cq") else { return false }
        return containerUnits.contains { k.contains($0) }
    }

    /// A length while it is computed: px, and a percentage kept apart where the caller resolves one later; past a
    /// min()/max()/clamp() of a percentage, the expression (`calc`, the `.list` form of `evaluate`).
    private struct Length {
        var px: Double, pct = 0.0
        var calc: NNStyleValue? = nil
        /// It had a percentage term: a <length-percentage> even where its percentages cancel (`calc(40px + 10% - 20% / 2)`
        /// is `calc(0% + 40px)`, CSS Values 4 §10.9), so an indefinite basis still makes it `auto`.
        var typed = false
        var linear: Bool { calc == nil }
        /// A number (no unit, no percentage): a factor.
        var plain: Bool { calc == nil && pct == 0 && !typed }
        var value: NNStyleValue { calc ?? (pct == 0 && !typed ? .number(px) : px == 0 && pct != 0 ? .percent(pct) : .list([.percent(pct), .number(px)])) }
        /// The operands of a sum.
        var terms: [NNStyleValue] {
            if case .list(let parts)? = calc, parts.first == .keyword("calc") { return Array(parts.dropFirst()) }
            return [value]
        }
        static func + (a: Length, b: Length) -> Length {
            if a.linear && b.linear { return Length(px: a.px + b.px, pct: a.pct + b.pct, typed: a.typed || b.typed) }
            return Length(px: 0, calc: .list([.keyword("calc")] + a.terms + b.terms))
        }
        static prefix func - (a: Length) -> Length { a.scaled(-1) }
        func scaled(_ k: Double) -> Length {
            linear ? Length(px: px * k, pct: pct * k, typed: typed) : Length(px: 0, calc: .list([.keyword("*"), .number(k), value]))
        }
    }

    private struct Parser {
        let s: [UInt8]
        let env: NNStyleEnv
        let containers: NNContainers
        let font: NNFontContext?
        let percents: Bool
        var i = 0

        mutating func spaces() { while i < s.count, s[i] == 0x20 { i += 1 } }
        mutating func eat(_ c: Character) -> Bool {
            spaces()
            guard i < s.count, s[i] == c.asciiValue! else { return false }
            i += 1
            return true
        }
        mutating func word() -> String {
            let start = i
            while i < s.count, s[i] == 0x2D || (0x61...0x7A).contains(s[i]) || (0x41...0x5A).contains(s[i]) { i += 1 }
            return String(decoding: s[start..<i], as: UTF8.self).lowercased()
        }

        mutating func sum() -> Length? {
            guard var v = product() else { return nil }
            while true {
                if eat("+") { guard let t = product() else { return nil }; v = v + t }
                else if eat("-") { guard let t = product() else { return nil }; v = v + -t }
                else { return v }
            }
        }

        /// `a * b`, `a / b` (one side a number in valid CSS: a factor has no percentage, and the converter writes a
        /// number's px; a product of two lengths is not resolved).
        mutating func product() -> Length? {
            guard var v = term() else { return nil }
            while true {
                if eat("*") {
                    guard let t = term() else { return nil }
                    if v.plain { v = t.scaled(v.px) } else if t.plain { v = v.scaled(t.px) } else { return nil }
                } else if eat("/") {
                    guard let t = term(), t.plain, t.px != 0 else { return nil }
                    v = v.scaled(1 / t.px)
                } else { return v }
            }
        }

        mutating func term() -> Length? {
            spaces()
            guard i < s.count else { return nil }
            if s[i] == 0x2D, i + 1 < s.count, !(0x30...0x39).contains(s[i + 1]), s[i + 1] != 0x2E { // -env(…), -max(…)
                i += 1
                return term().map { -$0 }
            }
            if (0x30...0x39).contains(s[i]) || s[i] == 0x2E || s[i] == 0x2D { return number() }
            let name = word()
            guard eat("(") else { return nil }
            switch name {
            case "env":
                spaces()
                let value = NNEnvLength.variable(word(), env: env)
                // a fallback (`env(x, 0px)`) is not needed: the variables always exist
                while i < s.count, s[i] != 0x29 { i += 1 }
                guard let value, eat(")") else { return nil }
                return Length(px: value)
            case "calc", "": // calc(), and parentheses inside one (`calc((100% - 2rem) / 3)`)
                guard let v = sum(), eat(")") else { return nil }
                return v
            case "max", "min", "clamp":
                var args: [Length] = []
                repeat { guard let v = sum() else { return nil }; args.append(v) } while eat(",")
                guard eat(")") else { return nil }
                if name == "clamp" { // max(MIN, min(VAL, MAX))
                    guard args.count == 3, let upper = compare("min", [args[1], args[2]]) else { return nil }
                    return compare("max", [args[0], upper])
                }
                return compare(name, args)
            default:
                return nil
            }
        }

        /// min()/max() of lengths; with a percentage (a box length's: comparing one needs the containing block) the
        /// expression, which the layout resolves.
        func compare(_ name: String, _ args: [Length]) -> Length? {
            if args.allSatisfy({ $0.linear && $0.pct == 0 && !$0.typed }) {
                return (name == "max" ? args.map(\.px).max() : args.map(\.px).min()).map { Length(px: $0) }
            }
            guard percents, !args.isEmpty else { return nil }
            return Length(px: 0, calc: .list([.keyword(name)] + args.map(\.value)))
        }

        mutating func number() -> Length? {
            let start = i
            if s[i] == 0x2D { i += 1 }
            while i < s.count, (0x30...0x39).contains(s[i]) || s[i] == 0x2E { i += 1 }
            if i < s.count, s[i] == 0x25 { // %
                i += 1
                guard percents, let n = Double(String(decoding: s[start..<(i - 1)], as: UTF8.self)) else { return nil }
                return Length(px: 0, pct: n, typed: true)
            }
            guard let n = Double(String(decoding: s[start..<i], as: UTF8.self)) else { return nil }
            return px(n, word()).map { Length(px: $0) }
        }

        func px(_ n: Double, _ unit: String) -> Double? {
            switch unit {
            case "px": return n
            case "rem": return n * (font?.rem ?? 16)
            case "": return n // 0, or a factor of a product
            case "em": return font.map { n * $0.em }
            case "ch": return font.map { n * $0.units.ch }
            case "ex": return font.map { n * $0.units.ex }
            case "cap": return font.map { n * $0.units.cap }
            case "ic": return font.map { n * $0.units.ic }
            case "lh": return font.map { n * $0.units.lineHeight }
            case "rch": return font.map { n * $0.rootUnits.ch }
            case "rex": return font.map { n * $0.rootUnits.ex }
            case "rcap": return font.map { n * $0.rootUnits.cap }
            case "ric": return font.map { n * $0.rootUnits.ic }
            case "rlh": return font.map { n * $0.rootUnits.lineHeight }
            case "vh", "dvh", "svh", "lvh": return n / 100 * env.height
            case "vw", "dvw", "svw", "lvw": return n / 100 * env.width
            case "vmin": return n / 100 * min(env.width, env.height)
            case "vmax": return n / 100 * max(env.width, env.height)
            case let unit where NNCSSText.absoluteUnits[unit] != nil: return n * NNCSSText.absoluteUnits[unit]!
            case let unit where unit.hasPrefix("cq"): return containers.unit(unit, env: env).map { n / 100 * $0 }
            default: return nil
            }
        }
    }
}

/// Font-relative units of one font in px (CSS Values 4 §6.1.1): the advance of "0" (`ch`), the x-height (`ex`), the cap
/// height (`cap`), the advance of "水" (`ic`) and the element's line height (`lh`: its computed `line-height`, the font's
/// normal line height for `normal`). Without the font's metrics, CSS's fallbacks: ½ em, ½ em, the ascent (taken as
/// 0.8 em), 1 em, 1.2 em.
public struct NNFontUnits: Equatable, Sendable {
    public var ch, ex, cap, ic, lineHeight: Double
    public init(ch: Double, ex: Double, cap: Double, ic: Double, lineHeight: Double) {
        self.ch = ch; self.ex = ex; self.cap = cap; self.ic = ic; self.lineHeight = lineHeight
    }
    init(fontSize: Double) { self.init(ch: fontSize / 2, ex: fontSize / 2, cap: fontSize * 0.8, ic: fontSize, lineHeight: fontSize * 1.2) }
}

/// The font an element's lengths are relative to (its own, or its parent's for `font-size`): `em` and `rem` in px, and its
/// other units, measured on first use through the table's `fontUnits` (`lh` is the style's line height when it is not
/// `normal`).
final class NNFontContext {
    let em: Double, rem: Double
    private let family: String, weight: Double, italic: Bool, lineHeight: Double?, lang: String?, adjust: String?
    private let measure: ((_ family: String, _ size: Double, _ weight: Double, _ italic: Bool, _ lang: String?, _ adjust: String?) -> NNFontUnits)?

    /// `lineHeight`: what `lh` is instead of the style's line height (the parent's, in `line-height` itself).
    /// `rem`: what rem is instead of the root's font size (the root's own font-size: the initial size).
    init(_ s: NNComputedStyle?, fontSize: Double, table: NNStyleTable, lineHeight lh: Double? = nil, rem r: Double? = nil) {
        em = fontSize; rem = r ?? table.rem; self.table = table
        family = s?[.fontFamily].keyword ?? "system"; weight = s?.fontWeight ?? 400
        italic = s?[.fontStyle].keyword == "italic" || s?[.fontStyle].keyword == "oblique"
        lineHeight = lh ?? s?.lineHeightPx
        lang = s?[.contentLanguage].keyword
        adjust = s?[.fontSizeAdjust].keyword
        measure = s == nil ? nil : table.fontUnits
    }

    private(set) lazy var units: NNFontUnits = {
        var u = measure?(family, em, weight, italic, lang, adjust) ?? NNFontUnits(fontSize: em)
        if let lineHeight { u.lineHeight = lineHeight }
        return u
    }()

    /// The root font units (CSS Values 4 §6.1.1.2: `rch`, `rex`, `rcap`, `ric`, `rlh`): the root element's font at `rem`.
    private(set) lazy var rootUnits: NNFontUnits = {
        guard let root = table.rootStyle else { return NNFontUnits(fontSize: rem) }
        return NNFontContext(root, fontSize: rem, table: table).units
    }()
    private let table: NNStyleTable
}

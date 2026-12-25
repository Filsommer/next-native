// Computed font properties → UIFont: bundled web fonts through NNFontRegistry, `system*` generics through the
// system font, other names (Arial, Times New Roman…) as installed iOS families.

import CoreText
import UIKit

public final class NNFonts {
    let registry: NNFontRegistry
    private var cache: [String: UIFont] = [:]
    private var emoji: [CGFloat: (font: UIFont, raise: CGFloat, pad: CGFloat)] = [:]

    public init(registry: NNFontRegistry) { self.registry = registry }

    /// These fonts and a document's own `@font-face` faces (an SVG file's: NNSVGFile.fonts), its faces first.
    func adding(_ faces: [String: [NNFontFace]]) -> NNFonts {
        NNFonts(registry: NNFontRegistry(families: registry.families.merging(faces) { $1 }, resolve: registry.resolve))
    }

    /// Loads the bundled faces and runs one TextKit layout per family, so CoreText's one-time setup (~10 ms on
    /// the simulator) happens on the launch preload thread instead of in the first frame. Call it before the
    /// main thread uses this object (the instance is not thread-safe).
    /// `preloaded`: the first page's font preload hints (`:HL[href, "font"]`, NNRouteResources.fonts). With hints, only
    /// the families with a preloaded file are loaded, as a browser fetches only those before the first paint; the others
    /// open when text draws in them (Halo's font picker: 8 of 9 families, 29 of 33 WOFF2 files, were 16-17 ms of the
    /// iPhone launch). Without hints (plain `@font-face` CSS): every family.
    /// The Kotlin twin is NNFonts.warmUp.
    public func warmUp(preloaded: [String] = []) {
        for family in registry.preloadedFamilies(preloaded) {
            let font = font(family: family, size: 16, weight: 400, italic: false)
            let sample = NSAttributedString(string: "Aa", attributes: [.font: font])
            _ = NNTextLayout(sample, chips: [], strut: .init(font: font, lineHeight: nil)).measure(maxWidth: 100)
        }
    }

    /// Apple Color Emoji at `size` px as Blink draws a fallback face: at that size, no adjustment (font_fallback_list.cc
    /// looks every fallback up with the run's FontDescription). CoreText scales this face up below 24 px (its glyphs,
    /// ascent and descent x1.25 up to 16 px, tapering to 1 at 24: a 13.3 px emoji drew 16.6 px, Chrome 157 13.3) and
    /// rounds its advances up below 32 px (+1 px). The size whose CoreText ascent is the linear one (found once per
    /// size), with a fixed advance of 1 em (every glyph of the face is 1 em wide at 32 px and up), draws and measures as
    /// Chrome's: ink, line metrics, advance. Android draws Noto Color Emoji linearly already (as Chrome on Android).
    func linearEmoji(_ size: CGFloat) -> UIFont { linearEmojiFace(size).font }

    /// linearEmoji's font and how far its glyphs are drawn raised (px): CoreText's small-size scaling also lowers the
    /// glyphs, by 3/8 of what it adds (1 px at 13.3, 1.5 at 20, 0 from 24: the ink sat 3-5 device px below Chrome's).
    /// The glyph bounding rects show it (Apple Color Emoji's ink bottom is 1/8 em below the baseline when drawn linearly),
    /// so the raise is linear bottom - scaled bottom; the line metrics stay (ascent and descent are already linear).
    /// `pad`: what each emoji's advance lacks (px, a kern): CoreText rounds this face's advances to whole px at any size and
    /// font matrix (13.3 -> 13), Blink gets them at the device-px size, so whole device px (Chrome 158 at 3x: 13.333 at
    /// 13.3 px, 14.667 at 14.5, 20.333 at 20.4).
    func linearEmojiFace(_ size: CGFloat) -> (font: UIFont, raise: CGFloat, pad: CGFloat) {
        if let f = emoji[size] { return f }
        func ascent(_ s: CGFloat) -> CGFloat { CTFontGetAscent(CTFontCreateWithName("AppleColorEmoji" as CFString, s, nil)) }
        let target = size * ascent(64) / 64 // (linear from 24 px)
        var lo = size / 2, hi = size
        if ascent(hi) > target + 1e-3 {
            for _ in 0..<24 { let m = (lo + hi) / 2; if ascent(m) < target { lo = m } else { hi = m } }
        }
        func bottom(_ s: CGFloat) -> CGFloat {
            let f = CTFontCreateWithName("AppleColorEmoji" as CFString, s, nil)
            var c: [UniChar] = [0xD83D, 0xDFE5], g: [CGGlyph] = [0, 0] // 🟥
            guard CTFontGetGlyphsForCharacters(f, &c, &g, 2) else { return 0 }
            return CTFontGetBoundingRectsForGlyphs(f, .horizontal, &g, nil, 1).minY
        }
        let fixed = CTFontDescriptorCreateWithAttributes([kCTFontFixedAdvanceAttribute: size] as CFDictionary)
        let f = CTFontCreateWithFontDescriptor(CTFontDescriptorCreateWithNameAndSize("AppleColorEmoji" as CFString, hi), hi, nil)
        let font = CTFontCreateCopyWithAttributes(f, hi, nil, fixed)
        var c: [UniChar] = [0xD83D, 0xDFE5], g: [CGGlyph] = [0, 0] // (every glyph has the fixed advance)
        let advance = CTFontGetGlyphsForCharacters(font, &c, &g, 2) ? CGFloat(CTFontGetAdvancesForGlyphs(font, .horizontal, &g, nil, 1)) : size
        let scale = CGFloat(NNYoga.scale)
        let face = (font: font as UIFont, raise: max(0, size * bottom(64) / 64 - bottom(hi)), pad: (size * scale).rounded() / scale - advance)
        emoji[size] = face
        return face
    }

    /// The font of the style's first available font (CSS Fonts 4 §5): the line box, inline boxes and font units use it.
    public func font(for s: NNComputedStyle) -> UIFont { font(for: s, family: firstAvailable(s[.fontFamily].keyword ?? "system")) }

    /// The families of a `font-family` list as the converter writes it (`A-no-space,B`: CSS Fonts 4 §5's fallback order,
    /// the system font implied after the last).
    static func families(_ keyword: String) -> [String] { keyword.contains(",") ? keyword.split(separator: ",").map(String.init) : [keyword] }

    /// The first available font's family: the first of the list whose unicode-range covers U+0020 (CSS Fonts 4 §5), the
    /// system font when none does. The Kotlin twin is NNFonts.firstAvailable.
    public func firstAvailable(_ keyword: String) -> String {
        guard keyword.contains(",") || registry.hasRanges(keyword) else { return keyword }
        return Self.families(keyword).first { registry.covers($0, 0x20) } ?? "system"
    }

    /// The parts of `range` (UTF-16) and the family each is drawn in, by code point (CSS Fonts 4 §5.4): the first family
    /// of the list whose unicode-range covers it and, for a family without one in a list, whose font has a glyph for it
    /// (the generics cover everything; a bundled family's subsets are cut to their ranges); the system font when none
    /// does. A space stays in the part it is in. nil: all of it is in the first available font (a single family without
    /// a unicode-range, the common case). `lang` (the content language): a character no family of the list has is
    /// drawn in the language's own face (languageFamily, its serif face for a stack ending in the generic `serif`), as
    /// Chrome falls back for it. The Kotlin twin is NNFonts.segments.
    public func segments(_ text: NSString, range: NSRange, style s: NNComputedStyle, lang: String? = nil) -> [(range: NSRange, family: String)]? {
        let keyword = s[.fontFamily].keyword ?? "system"
        let given = Self.families(keyword), first = firstAvailable(keyword)
        let script = lang.flatMap { languageFamily($0, serif: given.last == "serif") }
        guard keyword.contains(",") || registry.hasRanges(keyword) || script != nil else { return nil }
        let bundled: Set<String> = script == nil ? [] : Set(registry.familyNames)
        // a bundled face alone keeps CoreText's fallback (with the language attribute: the language's sans face)
        if script != nil, given.count == 1, !registry.hasRanges(first), bundled.contains(first) || first.hasPrefix("system") { return nil }
        var list = given
        if let script, !list.contains(script) { list.append(script) }
        func covers(_ family: String, _ cp: UInt32, _ units: [UniChar]) -> Bool {
            if family.hasPrefix("system") || family == script { return true }
            if registry.hasRanges(family) { return registry.covers(family, cp) }
            // an installed family under a CJK language is glyph-checked (Times' cascade would take the Mincho face)
            guard given.count > 1 || (script != nil && !bundled.contains(family)) else { return true }
            var u = units, glyphs = [CGGlyph](repeating: 0, count: units.count)
            return CTFontGetGlyphsForCharacters(font(for: s, family: family), &u, &glyphs, units.count) && glyphs[0] != 0
        }
        // the whole run in the first family (one glyph lookup): the common case of a list (`Arial, Helvetica, sans-serif`)
        if list[0] == first, !registry.hasRanges(first) {
            if first.hasPrefix("system") { return nil }
            var u = [UniChar](repeating: 0, count: range.length), glyphs = [CGGlyph](repeating: 0, count: range.length)
            text.getCharacters(&u, range: range)
            if CTFontGetGlyphsForCharacters(font(for: s, family: first), &u, &glyphs, range.length) { return nil }
        }
        var parts: [(range: NSRange, family: String)] = []
        var i = range.location, current = first
        while i < NSMaxRange(range) {
            let c = text.character(at: i)
            var units = [c], cp = UInt32(c)
            if UTF16.isLeadSurrogate(c), i + 1 < NSMaxRange(range), UTF16.isTrailSurrogate(text.character(at: i + 1)) {
                units.append(text.character(at: i + 1))
                cp = 0x10000 + ((UInt32(c) - 0xD800) << 10) + (UInt32(units[1]) - 0xDC00)
            }
            // a joiner (ZWNJ, ZWJ) stays in its neighbour's part, the one before it or (first) the one after it, so its
            // joining context is shaped with it (CSS Text 3 §7.3; Chrome's HarfBuzz shapes across font runs; WPT
            // shaping-join-002: a ZWJ of a unicode-range face left the Arabic letters beside it isolated). The Kotlin twin's segments.
            let joiner = c == 0x200C || c == 0x200D
            var at = i
            if joiner, i == range.location { while at < NSMaxRange(range) - 1, text.character(at: at) == 0x200C || text.character(at: at) == 0x200D { at += 1 } }
            let next = at == i ? (cp, units) : nextCharacter(text, at, NSMaxRange(range))
            // (a space stays too, unless its part's family has a unicode-range without U+0020: font-face-unicode-range-2's
            // space after an & of a U+26 face is the next family's, as in Chrome)
            let stays = joiner || (c == 0x20 && registry.covers(current, 0x20))
            let family = stays && i > range.location ? current : list.first { covers($0, next.0, next.1) } ?? "system"
            if let last = parts.last, last.family == family { parts[parts.count - 1].range.length += units.count }
            else { parts.append((NSRange(location: i, length: units.count), family)) }
            current = family
            i += units.count
        }
        return parts.count == 1 && parts[0].family == first ? nil : parts
    }

    /// The code point at `i` of `text` (a surrogate pair's) and its UTF-16 units.
    private func nextCharacter(_ text: NSString, _ i: Int, _ end: Int) -> (UInt32, [UniChar]) {
        let c = text.character(at: i)
        if UTF16.isLeadSurrogate(c), i + 1 < end, UTF16.isTrailSurrogate(text.character(at: i + 1)) {
            let low = text.character(at: i + 1)
            return (0x10000 + ((UInt32(c) - 0xD800) << 10) + (UInt32(low) - 0xDC00), [c, low])
        }
        return (UInt32(c), [c])
    }

    /// The face Chrome on macOS draws a CJK content language in where the page's fonts have no glyph (its per-script
    /// standard font: Hiragino Kaku Gothic ProN for `ja`, PingFang SC / TC for Simplified / Traditional Chinese, Apple SD
    /// Gothic Neo for `ko`; for a stack whose generic is `serif`, its per-script serif font: Hiragino Mincho ProN, Songti
    /// SC / TC, AppleMyungjo; CSS Fonts 4 §5.4 language-sensitive fallback), the first installed (iOS ships Hiragino
    /// Mincho but neither Songti nor AppleMyungjo: those fall to the standard face); nil for other languages (CoreText's
    /// own fallback with the language attribute). The Kotlin twin is NNFonts.languageFamily.
    func languageFamily(_ lang: String, serif: Bool = false) -> String? {
        let key = serif ? lang + "|serif" : lang
        if let hit = languageFamilies[key] { return hit }
        let tag = lang.lowercased(), parts = tag.split(separator: "-")
        let traditional = parts.contains("hant") || (!parts.contains("hans") && parts.contains { ["tw", "hk", "mo"].contains($0) })
        let candidates: [String]
        switch parts.first ?? "" { // Traditional Chinese: the Hant script or a region writing it (Chrome's zh-TW / zh-HK / zh-MO)
        case "ja": candidates = (serif ? ["Hiragino Mincho ProN"] : []) + ["Hiragino Kaku Gothic ProN", "Hiragino Sans"]
        case "ko": candidates = (serif ? ["AppleMyungjo"] : []) + ["Apple SD Gothic Neo"]
        case "zh": candidates = traditional ? (serif ? ["Songti TC"] : []) + ["PingFang TC"] : (serif ? ["Songti SC"] : []) + ["PingFang SC"]
        default: candidates = []
        }
        let family = candidates.first { !UIFont.fontNames(forFamilyName: $0).isEmpty }
        languageFamilies[key] = .some(family)
        return family
    }
    private var languageFamilies: [String: String?] = [:]

    /// `standard` (the initial family: the browser's default font) and the generic `serif` under a CJK content language
    /// (NNProp.contentLanguage): the language's own face (languageFamily: its standard face, its serif face), which
    /// Chrome on macOS takes as the first available font (its per-script font settings; CSS Fonts 4 §4.2: generic
    /// families may map per language), so the line box, emphasis marks and Latin text are that face's; the family
    /// itself otherwise (`standard` is Times New Roman). Android has no per-script generic fonts (Chrome on Android
    /// falls back per character only).
    func scriptFamily(_ family: String, _ s: NNComputedStyle) -> String {
        guard family == "standard" || family == "serif", let lang = s[.contentLanguage].keyword, !lang.isEmpty else { return family }
        return languageFamily(lang, serif: family == "serif") ?? family
    }

    /// The font of the style in `family` (one family of its list).
    public func font(for s: NNComputedStyle, family given: String) -> UIFont {
        let family = scriptFamily(given, s)
        let italic = s[.fontStyle].keyword == "italic" || s[.fontStyle].keyword == "oblique"
        var font = font(family: family, size: adjustedSize(s, family: family), weight: s.fontWeight, italic: italic,
                        oblique: s[.fontSynthesisStyle].keyword != "none", stretch: s[.fontStretch].number ?? 100)
        if let axes = s[.fontVariationSettings].keyword, axes != "normal" { font = withVariations(font, axes) }
        let features = NNFontFeatures.of(s, family: family, face: registry.features(family: family, weight: s.fontWeight, italic: italic,
                                                                                    stretch: s[.fontStretch].number ?? 100))
        return features.isEmpty ? font : withFeatures(font, features)
    }

    /// The used font size of the style in `family` under `font-size-adjust` (CSS Fonts 5 §2.6): the size at which that
    /// font's metric (x-height, cap height, the advance of "0" or of "水") is the aspect value × the font size, the aspect
    /// value given or (`from-font`) the first available font's own. Each family of the list is adjusted by its own
    /// metric; em units keep the computed size. The Kotlin twin is NNFonts.adjustedSize.
    public func adjustedSize(_ s: NNComputedStyle, family: String) -> Double {
        adjustedSize(s[.fontSizeAdjust].keyword, family: family, list: s[.fontFamily].keyword ?? "system", size: s.fontSize, weight: s.fontWeight,
                     italic: s[.fontStyle].keyword == "italic" || s[.fontStyle].keyword == "oblique", stretch: s[.fontStretch].number ?? 100)
    }

    private func adjustedSize(_ adjust: String?, family: String, list: String, size: Double, weight: Double, italic: Bool, stretch: Double) -> Double {
        guard let adjust, adjust != "none", size > 0 else { return size }
        let parts = adjust.split(separator: " "), metric = parts.first.map(String.init) ?? "ex-height"
        func aspect(_ family: String) -> Double {
            let u = units(family: family, size: size, weight: weight, italic: italic, stretch: stretch)
            let m = metric == "cap-height" ? u.cap : metric == "ch-width" ? u.ch : metric.hasPrefix("ic-") ? u.ic : u.ex
            return m / size
        }
        let target = parts.count > 1 ? Double(parts[1]) ?? aspect(firstAvailable(list)) : 1
        let own = aspect(family)
        guard own > 0 else { return size }
        return max(size * target / own, 0.01) // 0: no glyphs (CoreText takes a size of 0 as its default, 12)
    }

    /// A synthesized bold (CSS Fonts 4 §5.3: font-weight 600 or more from a bundled face whose weights end below 600,
    /// unless `font-synthesis-weight: none`) as NSAttributedString's `strokeWidth` (percent of the font size, negative:
    /// stroked and filled): the outline grows by what Skia emboldens Blink's glyphs by, size × 1/24 at 9 px to 1/32 at
    /// 36 px (interpolated, clamped) in all. Android sets Paint.isFakeBoldText, the same Skia emboldening. nil: none.
    public func syntheticBold(_ s: NNComputedStyle, family: String? = nil) -> CGFloat? {
        guard s.fontWeight >= 600, s[.fontSynthesisWeight].keyword != "none",
              registry.synthesizesBold(family: family ?? firstAvailable(s[.fontFamily].keyword ?? "system"), weight: s.fontWeight,
                                       italic: s[.fontStyle].keyword == "italic" || s[.fontStyle].keyword == "oblique",
                                       stretch: s[.fontStretch].number ?? 100) else { return nil }
        let t = min(max((s.fontSize - 9) / 27, 0), 1)
        return -CGFloat((1.0 / 24 + t * (1.0 / 32 - 1.0 / 24)) * 100)
    }

    /// The font with `font-variation-settings` axes (the converter's `"wght" 650, …`) over the ones it has (the `wght` of
    /// font-weight: CSS Fonts 4 §7.2, the later setting wins); a font without such an axis ignores it.
    private func withVariations(_ base: UIFont, _ text: String) -> UIFont {
        let key = "\(base.fontName)|\(base.pointSize)|\(ObjectIdentifier(base))|" + text
        if let hit = cache[key] { return hit }
        var axes = (CTFontCopyVariation(base) as? [NSNumber: Any]) ?? [:]
        for item in text.split(separator: ",") {
            let parts = item.split(separator: "\"", omittingEmptySubsequences: false)
            guard parts.count == 3, let value = Double(parts[2].trimmingCharacters(in: .whitespaces)) else { continue }
            let tag = parts[1].unicodeScalars.reduce(0) { $0 << 8 | Int($1.value) }
            axes[NSNumber(value: tag)] = value
        }
        var matrix = CTFontGetMatrix(base)
        let d = CTFontDescriptorCreateCopyWithAttributes(CTFontCopyFontDescriptor(base), [kCTFontVariationAttribute: axes] as CFDictionary)
        let font = NNMetricOverrides.carry(from: base, to: CTFontCreateWithFontDescriptor(d, base.pointSize, &matrix)) as UIFont
        cache[key] = font
        return font
    }

    /// The font-relative units of the style's font (NNStyleTable.fontUnits): the advance of "0" and of "水" (CSS's
    /// fallbacks, ½ em and 1 em, when the font has no glyph for it), the x-height, the cap height and the normal line
    /// height (as NNTextLayout.metrics lays out `line-height: normal`).
    public func units(family: String, size: Double, weight: Double, italic: Bool) -> NNFontUnits {
        units(family: family, size: size, weight: weight, italic: italic, stretch: 100)
    }

    /// The units of a style's font (NNStyleTable.fontUnits: `ch`, `ex`, `cap`, `ic`, `lh`): under a CJK content
    /// language a first available `standard` or `serif` is the language's face (scriptFamily), as the text is drawn in
    /// (Chrome: `width: 30ch` of a `lang=ja` box is 30 advances of Hiragino's "0", 21 px at 32 px, not Times's 16).
    /// `adjust`: the style's `font-size-adjust`: the units are the used font's (CSS Values 4 §6.1.1; WPT font-size-adjust-units-001).
    public func units(family: String, size: Double, weight: Double, italic: Bool, lang: String?, adjust: String?) -> NNFontUnits {
        let first = firstAvailable(family)
        var family = family
        if first == "standard" || first == "serif", let lang, !lang.isEmpty, let script = languageFamily(lang, serif: first == "serif") { family = script }
        let used = adjustedSize(adjust, family: firstAvailable(family), list: family, size: size, weight: weight, italic: italic, stretch: 100)
        return units(family: family, size: used, weight: weight, italic: italic, stretch: 100)
    }

    public func units(family: String, size: Double, weight: Double, italic: Bool, stretch: Double) -> NNFontUnits {
        let first = firstAvailable(family)
        let font = font(family: first, size: size, weight: weight, italic: italic, stretch: stretch)
        // ic: 水 in the font that draws it (CSS Values 4 §6.1.1), the first family whose unicode-range covers it
        let icFamily = registry.covers(first, 0x6C34) ? first : Self.families(family).first { registry.covers($0, 0x6C34) } ?? "system"
        let icFont = icFamily == first ? font : self.font(family: icFamily, size: size, weight: weight, italic: italic, stretch: stretch)
        let key = "\(font.fontName)|\(font.pointSize)|\(stretch)|\(icFont.fontName)|units"
        if let hit = unitCache[key] { return hit }
        func advance(_ c: UniChar, in font: UIFont) -> Double? {
            var ch = c, glyph: CGGlyph = 0
            guard CTFontGetGlyphsForCharacters(font, &ch, &glyph, 1), glyph != 0 else { return nil }
            return CTFontGetAdvancesForGlyphs(font, .horizontal, &glyph, nil, 1)
        }
        let size = Double(font.pointSize)
        let u = NNFontUnits(ch: advance(0x30, in: font) ?? size / 2, ex: Double(font.xHeight), cap: Double(font.capHeight),
                            ic: advance(0x6C34, in: icFont) ?? size,
                            lineHeight: Double(font.cssAscent + font.cssDescent + font.cssLineGap))
        unitCache[key] = u
        return u
    }
    private var unitCache: [String: NNFontUnits] = [:]

    /// The font with OpenType feature settings (CoreText applies the font's defaults: liga, clig, calt, kern…).
    private func withFeatures(_ base: UIFont, _ features: [(tag: String, value: Int)]) -> UIFont {
        let key = "\(base.fontName)|\(base.pointSize)|" + features.map { "\($0.tag)=\($0.value)" }.joined(separator: ",")
        if let hit = cache[key] { return hit }
        let settings: [[String: Any]] = features.map { [kCTFontOpenTypeFeatureTag as String: $0.tag, kCTFontOpenTypeFeatureValue as String: $0.value] }
        let font = UIFont(descriptor: base.fontDescriptor.addingAttributes([.featureSettings: settings]), size: base.pointSize)
        NNMetricOverrides.carry(from: base, to: font)
        cache[key] = font
        return font
    }

    public func font(family: String, size given: Double, weight: Double, italic: Bool, oblique: Bool = true, stretch: Double = 100) -> UIFont {
        let size = given
        let key = "\(family)|\(size)|\(weight)|\(italic)|\(oblique)|\(stretch)"
        if let hit = cache[key] { return hit }
        var font: UIFont
        if let ct = registry.font(family: family, size: size, weight: weight, italic: italic, oblique: oblique, stretch: stretch) {
            font = ct as UIFont
        } else {
            let w = Self.weight(weight)
            var base: UIFont
            var slant = italic // an italic asked of a face that is not: UIKit's italic of it, if any
            switch family {
            case "system": base = .systemFont(ofSize: size, weight: w)
            case "sans-serif": // the generic: Helvetica in Mobile Safari (system-ui is the system font)
                base = installedFace("Helvetica", weight: weight, italic: italic).flatMap { UIFont(name: $0.name, size: size) } ?? .systemFont(ofSize: size, weight: w)
            case "system-mono": base = .monospacedSystemFont(ofSize: size, weight: w)
            case "monospace": // the generic: WebKit's default fixed font (and Chrome's on macOS)
                base = installedFace("Courier", weight: weight, italic: italic).flatMap { UIFont(name: $0.name, size: size) }
                    ?? .monospacedSystemFont(ofSize: size, weight: w)
            case "system-serif", "system-rounded": // ui-serif (New York), ui-rounded (SF Pro Rounded), as Safari draws them
                let d = UIFont.systemFont(ofSize: size, weight: w).fontDescriptor.withDesign(family == "system-serif" ? .serif : .rounded)
                base = d.map { UIFont(descriptor: $0, size: size) } ?? .systemFont(ofSize: size, weight: w)
            default: // the generic `serif` and `standard` (the initial family): Times New Roman (Chrome's and WebKit's default font)
                // a name iOS does not have (not bundled either): Mobile Safari's fallback font, its default font, Times
                // New Roman (default-font); a bundled family whose files did not load: the system font
                let known = family == "serif" || family == "standard" || registry.familyNames.contains(family)
                if let face = installedFace(family == "serif" || family == "standard" ? "Times New Roman" : family, weight: weight, italic: italic)
                    ?? (known ? nil : installedFace("Times New Roman", weight: weight, italic: italic)),
                   let f = UIFont(name: face.name, size: size) {
                    base = f; slant = italic && !face.italic
                } else {
                    base = .systemFont(ofSize: size, weight: w) // not installed
                }
            }
            if slant, let d = base.fontDescriptor.withSymbolicTraits(base.fontDescriptor.symbolicTraits.union(.traitItalic)) {
                base = UIFont(descriptor: d, size: size)
            }
            // the system faces (".SFUI-…", ".NewYork-…") at the CSS weight itself, as Mobile Safari draws them: UIKit's named
            // weights are other places of the `wght` axis (heavy 860, semibold 590, black 1000: 800 text 1.4 % too wide)
            let bold = Self.boldText()
            if bold || weight != 400, base.fontName.hasPrefix(".") {
                let axis: [Int: Double] = [0x7767_6874: bold ? Self.boldTextWeight(weight) : weight] // 'wght'
                base = UIFont(descriptor: base.fontDescriptor.addingAttributes([.init(rawValue: kCTFontVariationAttribute as String): axis]), size: size)
            }
            font = base
        }
        // `font-size: 0` draws nothing and its text takes no room (Chrome: the gap-free `font-size: 0` row of inline-blocks,
        // WPT flow-start-flow-end-reverse, font-size-zero-3's float), made 1e-5 pt: the system fonts and CoreText's faces
        // take 0 as their default size, 12, and TextKit drops the kerning of a 0 pt named face (an atomic inline's
        // placeholder width: the row's boxes stacked); 400 characters stay under pixelCeil's 0.01 device px
        if given <= 0 { font = NNMetricOverrides.carry(from: font, to: font.withSize(1e-5)) as UIFont }
        cache[key] = font
        return font
    }

    /// An installed family's faces: PostScript name, CSS weight (from UIKit's weight trait) and whether it is italic.
    private var installed: [String: [(name: String, weight: Double, italic: Bool)]] = [:]

    /// CSS font matching (Fonts 4 §5.2) over an installed family's faces: the style first (italic faces for italic,
    /// upright ones otherwise, when the family has them), then the weight: for a desired weight of 400–500 the heavier
    /// ones up to 500, then the lighter ones (nearest first), then those above 500; below 400 the lighter ones first,
    /// above 500 the heavier ones first (Georgia at 500 is its Regular, as in Chrome, not UIKit's nearest, Bold). nil:
    /// not installed.
    private func installedFace(_ family: String, weight: Double, italic: Bool) -> (name: String, weight: Double, italic: Bool)? {
        let faces = installed[family] ?? {
            let list = UIFont.fontNames(forFamilyName: family).compactMap { name -> (name: String, weight: Double, italic: Bool)? in
                guard let f = UIFont(name: name, size: 12) else { return nil }
                let traits = f.fontDescriptor.object(forKey: .traits) as? [UIFontDescriptor.TraitKey: Any]
                let w = (traits?[.weight] as? NSNumber).map { CGFloat(truncating: $0) } ?? 0
                return (name, Self.cssWeight(w), f.fontDescriptor.symbolicTraits.contains(.traitItalic))
            }
            installed[family] = list
            return list
        }()
        let styled = faces.filter { $0.italic == italic }
        let pool = styled.isEmpty ? faces : styled
        return pool.min { NNFontRegistry.weightRank($0.weight, desired: weight) < NNFontRegistry.weightRank($1.weight, desired: weight) }
    }

    /// UIKit's weight trait (−1…1) as a CSS weight: the nearest of UIFont.Weight's nine values.
    private static func cssWeight(_ trait: CGFloat) -> Double {
        let steps: [(UIFont.Weight, Double)] = [(.ultraLight, 100), (.thin, 200), (.light, 300), (.regular, 400), (.medium, 500),
                                                (.semibold, 600), (.bold, 700), (.heavy, 800), (.black, 900)]
        return steps.min { abs($0.0.rawValue - trait) < abs($1.0.rawValue - trait) }!.1
    }

    /// The setting (tests replace it).
    static var boldText: () -> Bool = { UIAccessibility.isBoldTextEnabled }
    /// The `wght` Mobile Safari draws a system face's CSS weight at under Settings ▸ Accessibility ▸ Bold Text (measured,
    /// iOS 27: every weight 1…1000; UIKit's own boost differs at 100 and 500, and in New York: 568, 674, 810, 934).
    static func boldTextWeight(_ css: Double) -> Double {
        switch css {
        case ..<152: return 152
        case ..<274: return 274
        case ..<400: return 400
        case ..<510: return 590
        case ..<589: return 700
        case ..<699: return 860
        default: return 1000
        }
    }

    private static func weight(_ css: Double) -> UIFont.Weight {
        switch css {
        case ..<150: return .ultraLight
        case ..<250: return .thin
        case ..<350: return .light
        case ..<450: return .regular
        case ..<550: return .medium
        case ..<650: return .semibold
        case ..<750: return .bold
        case ..<850: return .heavy
        default: return .black
        }
    }
}

extension NNColor {
    var uiColor: UIColor {
        guard displayP3 else { return UIColor(red: r, green: g, blue: b, alpha: a) }
        // outside Display P3 (unclipped components: the converter's, NNColor(linearSRGB:)): extended, so that the screen
        // clips it once in its own gamut, as Chrome does
        if r < 0 || r > 1 || g < 0 || g > 1 || b < 0 || b > 1, let space = CGColorSpace(name: CGColorSpace.extendedDisplayP3),
           let c = CGColor(colorSpace: space, components: [r, g, b, a].map { CGFloat($0) }) { return UIColor(cgColor: c) }
        return UIColor(displayP3Red: r, green: g, blue: b, alpha: a)
    }
}

extension UIFont {
    /// The ascent browsers on Apple platforms give Times, Helvetica and Courier: the font's rounded ascent + 15 % of
    /// its rounded ascent + descent (Blink FontMetrics::AscentDescentWithHacks on macOS, "to match Safari's ascent";
    /// WebKit's needsAscentAdjustment), so their line-height: normal, content area, text-top and lh are Microsoft's
    /// metrics: Helvetica (the generic sans-serif) and Courier (monospace) at 16 px are 18 px tall, not 16. UIKit's own
    /// ascender adds an unrounded 15 % to Helvetica only (19 px lines), so the base is CoreText's. Chrome on Android
    /// has no such rule (the Kotlin twin has none). Not SVG text's baselines.
    private func ascentAdjustment(_ s: CGFloat = 1) -> CGFloat? {
        if NNMetricOverrides.of(self)?.ascent != nil { return nil }
        switch familyName {
        case "Helvetica", "Courier", "Times":
            return floor(((CTFontGetAscent(self) * s).rounded() + (CTFontGetDescent(self) * s).rounded()) * 0.15 + 0.5)
        default: return nil
        }
    }
    private var ascentAdjustment: CGFloat? { ascentAdjustment() }
    /// The rounded ascent of the CSS content area (line boxes, text-top, marks, lh).
    var cssAscent: CGFloat {
        if let a = NNMetricOverrides.of(self)?.ascent { return (CGFloat(a) * pointSize).rounded() }
        return ascentAdjustment.map { CTFontGetAscent(self).rounded() + $0 } ?? ascender.rounded()
    }
    /// `cssAscent` in device pixels at scale `s`, as Chrome rounds it when it lays out at the device scale.
    func cssAscent(scale s: CGFloat) -> CGFloat {
        ascentAdjustment(s).map { (CTFontGetAscent(self) * s).rounded() + $0 } ?? (cssAscentExact * s).rounded()
    }
    /// The unrounded ascent of the CSS content area (inline boxes' backgrounds): an `ascent-override` face's
    /// fraction of the font size (CSS Fonts 4 §4.10).
    var cssAscentExact: CGFloat {
        if let a = NNMetricOverrides.of(self)?.ascent { return CGFloat(a) * pointSize }
        return ascentAdjustment.map { CTFontGetAscent(self) + $0 } ?? ascender
    }
    /// The unrounded descent (positive) of the CSS content area: a `descent-override` face's fraction of the font size.
    var cssDescentExact: CGFloat { NNMetricOverrides.of(self)?.descent.map { CGFloat($0) * pointSize } ?? -descender }
    /// The rounded descent of the CSS content area (line boxes, text-bottom).
    var cssDescent: CGFloat { cssDescentExact.rounded() }
    /// The rounded line gap `line-height: normal` adds: a `line-gap-override` face's fraction of the font size.
    var cssLineGap: CGFloat { (NNMetricOverrides.of(self)?.lineGap.map { CGFloat($0) * pointSize } ?? leading).rounded() }
}

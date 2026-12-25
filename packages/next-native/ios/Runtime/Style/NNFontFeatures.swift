// Font features: the OpenType feature settings of a computed style (font-kerning, the font-variant longhands,
// font-feature-settings), which DOM/NNFonts applies to the font. Pure, so the style harnesses check it on both runtimes.

enum NNFontFeatures {
    /// The OpenType features a computed style asks for, in CSS Fonts 4 §7.2's order (font-kerning, the font-variant
    /// longhands, then font-feature-settings; a later setting of a tag wins): empty when all are `normal`. The Kotlin
    /// twin (style/NNFontFeatures.kt) gives Paint.fontFeatureSettings the same list.
    /// `family`: the family the font is drawn in, whose @font-feature-values names font-variant-alternates takes.
    /// `face`: the face's `font-feature-settings` descriptor (CSS Fonts 4 §4.8), first: under every property (§7.2).
    static func of(_ s: NNComputedStyle, family: String = "", face: String? = nil) -> [(tag: String, value: Int)] {
        if face == nil, s[.fontKerning].keyword == "auto", s[.fontFeatureSettings].keyword == "normal", s[.fontVariantAlternates].keyword == "normal",
           variantProps.allSatisfy({ s[$0].keyword == "normal" }) { return [] } // the common case: nothing to look up
        var out: [(tag: String, value: Int)] = []
        func set(_ tag: String, _ value: Int) {
            if let i = out.firstIndex(where: { $0.tag == tag }) { out[i].value = value } else { out.append((tag, value)) }
        }
        func settings(_ text: Substring) { // `"liga" 0, "ss01" 1` (the converter's form)
            for item in text.split(separator: ",") {
                let parts = item.split(separator: "\"", omittingEmptySubsequences: false)
                guard parts.count >= 2 else { continue }
                let tag = String(parts[parts.count - 2]), rest = parts.count > 2 ? parts.last!.trimmingCharacters(in: .whitespaces) : ""
                if tag.count == 4 { set(tag, Int(rest) ?? 1) }
            }
        }
        if let face { settings(Substring(face)) }
        switch s[.fontKerning].keyword {
        case "normal": set("kern", 1)
        case "none": set("kern", 0)
        default: break
        }
        for prop in variantProps {
            guard let value = s[prop].keyword, value != "normal" else { continue }
            for word in value.split(separator: " ") {
                for (tag, on) in variantFeatures[String(word)] ?? [] { set(tag, on) }
            }
        }
        // font-variant-alternates: the features of every family, then those of the family's @font-feature-values names
        if let alt = s[.fontVariantAlternates].keyword, alt != "normal" {
            let segments = alt.split(separator: ";", omittingEmptySubsequences: false), name = family.lowercased()
            settings(segments[0])
            for seg in segments.dropFirst() {
                guard let eq = seg.firstIndex(of: "=") else { continue }
                if seg[..<eq] == name { settings(seg[seg.index(after: eq)...]) }
            }
        }
        if let text = s[.fontFeatureSettings].keyword, text != "normal" { settings(Substring(text)) }
        return out
    }

    private static let variantProps: [NNProp] = [.fontVariantLigatures, .fontVariantCaps, .fontVariantNumeric, .fontVariantEastAsian, .fontVariantPosition]

    /// The features of each font-variant keyword (CSS Fonts 4 §6).
    private static let variantFeatures: [String: [(String, Int)]] = [
        "none": [("liga", 0), ("clig", 0), ("dlig", 0), ("hlig", 0), ("calt", 0)],
        "common-ligatures": [("liga", 1), ("clig", 1)], "no-common-ligatures": [("liga", 0), ("clig", 0)],
        "discretionary-ligatures": [("dlig", 1)], "no-discretionary-ligatures": [("dlig", 0)],
        "historical-ligatures": [("hlig", 1)], "no-historical-ligatures": [("hlig", 0)],
        "contextual": [("calt", 1)], "no-contextual": [("calt", 0)],
        "small-caps": [("smcp", 1)], "all-small-caps": [("c2sc", 1), ("smcp", 1)], "petite-caps": [("pcap", 1)],
        "all-petite-caps": [("c2pc", 1), ("pcap", 1)], "unicase": [("unic", 1)], "titling-caps": [("titl", 1)],
        "lining-nums": [("lnum", 1)], "oldstyle-nums": [("onum", 1)], "proportional-nums": [("pnum", 1)], "tabular-nums": [("tnum", 1)],
        "diagonal-fractions": [("frac", 1)], "stacked-fractions": [("afrc", 1)], "ordinal": [("ordn", 1)], "slashed-zero": [("zero", 1)],
        "jis78": [("jp78", 1)], "jis83": [("jp83", 1)], "jis90": [("jp90", 1)], "jis04": [("jp04", 1)], "simplified": [("smpl", 1)],
        "traditional": [("trad", 1)], "full-width": [("fwid", 1)], "proportional-width": [("pwid", 1)], "ruby": [("ruby", 1)],
        "sub": [("subs", 1)], "super": [("sups", 1)],
    ]
}

// Bidirectional text beyond CoreText's paragraph reordering (rtl-bidi): HTML's auto directionality (`dir=auto`, <bdi>)
// and the bidi controls `unicode-bidi` stands for. The Kotlin twin is android/…/text/NNBidi.kt (which also reorders the
// Android lines, UAX #9, as CoreText does here).

import Foundation

enum NNBidi {
    /// The bidi controls an inline element's `unicode-bidi` stands for (CSS Writing Modes 4 §2.4.2), in its direction:
    /// embeddings, isolates (`dir`, <bdi>) and overrides (<bdo>); nil for `normal`.
    static func controls(_ s: NNComputedStyle) -> (open: String, close: String)? {
        guard let k = s[.unicodeBidi].keyword, k != "normal" else { return nil }
        let rtl = s.isRTL
        switch k {
        case "embed": return (rtl ? "\u{202B}" : "\u{202A}", "\u{202C}")
        case "isolate": return (rtl ? "\u{2067}" : "\u{2066}", "\u{2069}")
        case "bidi-override": return (rtl ? "\u{202E}" : "\u{202D}", "\u{202C}")
        case "isolate-override": return (rtl ? "\u{2067}\u{202E}" : "\u{2066}\u{202D}", "\u{202C}\u{2069}")
        case "plaintext": return ("\u{2068}", "\u{2069}") // a first-strong isolate
        default: return nil
        }
    }

    /// The direction of a text's first strong character (UAX #9 P2, isolates not skipped): "rtl" for a Hebrew, Arabic…
    /// letter (bidi classes R, AL), "ltr" for another letter (L); nil when it has none (digits, punctuation, spaces).
    static func firstStrong(_ text: String) -> String? {
        for c in text.unicodeScalars {
            // the marks are strong too (UAX #9: LRM is L, RLM R, ALM AL; WPT text-align-start-016's `&rlm;TIN`)
            if c.value == 0x200E { return "ltr" }
            if c.value == 0x200F || c.value == 0x061C { return "rtl" }
            switch c.properties.generalCategory {
            case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter: return isRTL(c.value) ? "rtl" : "ltr"
            default: continue
            }
        }
        return nil
    }

    /// The right-to-left blocks: Hebrew to Arabic Extended-A (with Syriac, Thaana, N'Ko, Samaritan, Mandaic), the Hebrew
    /// and Arabic presentation forms, and the supplementary planes' right-to-left scripts.
    static func isRTL(_ v: UInt32) -> Bool {
        (0x0590...0x08FF).contains(v) || (0xFB1D...0xFDFF).contains(v) || (0xFE70...0xFEFF).contains(v) ||
            (0x10800...0x10FFF).contains(v) || (0x1E800...0x1EFFF).contains(v)
    }

    /// Whether an element's directionality comes from its content (HTML §3.2.6.4): `dir=auto`, or a <bdi> without a
    /// valid `dir`.
    static func isAuto(tag: String, dir: String?) -> Bool { dir == "auto" || (tag == "bdi" && dir != "ltr" && dir != "rtl") }

    /// HTML's auto directionality: the first strong character of the element's text (an input's or textarea's value),
    /// skipping <bdi>, script, style, textarea and elements with a `dir` of their own; nil when it has none (the element
    /// then inherits its parent's direction).
    static func autoDirection(_ el: NNElement) -> String? {
        if el.tag == "input" || el.tag == "textarea" { return (el.props["value"]?.string ?? el.props["defaultValue"]?.string).flatMap(firstStrong) }
        func walk(_ e: NNElement) -> String? {
            for c in e.children {
                if c.isText { if let d = c.text.flatMap(firstStrong) { return d }; continue }
                if c.tag == "bdi" || c.tag == "script" || c.tag == "style" || c.tag == "textarea" { continue }
                if let dir = c.props["dir"]?.string?.lowercased(), dir == "ltr" || dir == "rtl" || dir == "auto" { continue }
                if let d = walk(c) { return d }
            }
            return nil
        }
        return walk(el)
    }
}

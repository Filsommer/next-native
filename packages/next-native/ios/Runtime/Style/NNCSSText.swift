// Finishes composed values (`{"$css": …}` template text, styles.md §4) after the cascade: substitutes the
// element-local vars, evaluates calc() and color-mix(), and parses the result into the typed value the painter
// uses. The converter normalizes everything else (colors are #hex or color(display-p3 …), lengths px).
//
// Typed shapes (same as when the converter types a value itself):
//   boxShadow/textShadow  [{x, y, blur, spread, color, inset?}]           no-op shadows dropped
//   filter/backdropFilter [["blur", px] | ["grayscale", n] … | ["hue-rotate", deg] | ["drop-shadow", x, y, blur, color]]
//   transform             [["translate", x, y] | ["rotate", deg] | ["scale", sx, sy] | ["skew", ax, ay] | ["matrix", a…f]
//                          | ["translate3d", x, y, z] | ["scale3d", sx, sy, sz] | ["rotate3d", x, y, z, deg] | ["perspective", d]
//                          | ["matrix3d", 16 numbers, column-major]]
//   translate / scale     [x, y] (px or %) / [sx, sy];  rotate: deg;  "none" keyword
//   backgroundImage       {type: linear|radial, angle? | to?, space, stops: [[color, position|"auto"]]} or "none"

import Foundation

enum NNCSSText {
    /// Substitutes `var(--x[, fallback])`: the element's own vars first, then @property initial values, then the
    /// fallback (a missing var without fallback is the guaranteed-invalid value: empty here).
    static func substitute(_ text: String, vars: [String: String], initial: [String: String], depth: Int = 0) -> String {
        substitute(text, lookup: { vars[$0] }, initial: initial) ?? substitute(text, lookup: { vars[$0] ?? "" }, initial: initial) ?? ""
    }

    /// Bounds on hostile or broken CSS (a doubling chain `--b: var(--a) var(--a)` ×25 was 64 MB and 20 s, a 20 000-deep
    /// `calc((((…` overflowed the stack): var() substitutions per value (real tables: at most 71), a substituted value's
    /// bytes (Blink's CSSVariableData::kMaxVariableBytes, css-variables #long-variables; real tables: at most 427 B) and
    /// parenthesis / function nesting (real tables: at most 4). Kotlin twin: the same three.
    private static let maxVarSteps = 4_096
    private static let maxVarOutput = 2_097_152
    private static let maxGroupDepth = 64

    /// Substitutes `var(--x[, fallback])` with `lookup` (the element's custom properties, then the ones it inherits),
    /// then @property initial values, then the fallback. nil when a var without fallback is missing: the declaration is
    /// invalid at computed-value time (CSS Variables §3), and the property is unset. A custom property whose own value
    /// is invalid counts as missing (its var()s use their fallbacks). Substituted values are token sequences: a space
    /// keeps them from merging with what is next to them (`var(--d)var(--e)` with `.1s` and `ease`).
    static func substitute(_ text: String, lookup: (String) -> String?, initial: [String: String], depth: Int = 0) -> String? {
        var steps = 0
        return substitute(text, lookup: lookup, initial: initial, depth: depth, steps: &steps)
    }

    private static func substitute(_ text: String, lookup: (String) -> String?, initial: [String: String], depth: Int, steps: inout Int) -> String? {
        guard depth < 32, text.utf8.count <= maxVarOutput else { return nil }
        steps += 1
        guard steps <= maxVarSteps else { return nil }
        guard let start = varRange(text) else { return text }
        var out = String(text[..<start.lowerBound])
        var i = start.upperBound, level = 1
        var comma: String.Index?
        while i < text.endIndex, level > 0 {
            switch text[i] {
            case "(": level += 1
            case ")": level -= 1
            case "," where level == 1 && comma == nil: comma = i
            default: break
            }
            if level > 0 { i = text.index(after: i) }
        }
        let close = i
        let name = text[start.upperBound..<(comma ?? close)].trimmingCharacters(in: .whitespaces)
        var value: String?
        if let own = lookup(name) ?? initial[name] { value = substitute(own, lookup: lookup, initial: initial, depth: depth + 1, steps: &steps) }
        if value == nil, let comma {
            value = substitute(String(text[text.index(after: comma)..<close]), lookup: lookup, initial: initial, depth: depth + 1, steps: &steps)
        }
        guard let value else { return nil }
        out = glue(out, value.trimmingCharacters(in: .whitespaces))
        guard out.utf8.count <= maxVarOutput else { return nil }
        let rest = close < text.endIndex ? String(text[text.index(after: close)...]) : ""
        guard let tail = substitute(rest, lookup: lookup, initial: initial, depth: depth, steps: &steps) else { return nil }
        let merged = glue(out, tail)
        return merged.utf8.count <= maxVarOutput ? merged : nil
    }

    /// `var(--x[, fallback])` references to the custom properties in `vars` replaced by their values; references to
    /// other ones stay as written (their fallbacks substituted the same way), for a later substitution that knows more
    /// vars (an element's own and inherited ones).
    static func substituteKnown(_ text: String, vars: [String: String], depth: Int = 0) -> String {
        var steps = 0
        return substituteKnown(text, vars: vars, depth: depth, steps: &steps)
    }

    private static func substituteKnown(_ text: String, vars: [String: String], depth: Int, steps: inout Int) -> String {
        steps += 1
        guard depth < 32, steps <= maxVarSteps, text.utf8.count <= maxVarOutput, let start = text.range(of: "var(") else { return text }
        var i = start.upperBound, level = 1
        var comma: String.Index?
        while i < text.endIndex, level > 0 {
            switch text[i] {
            case "(": level += 1
            case ")": level -= 1
            case "," where level == 1 && comma == nil: comma = i
            default: break
            }
            if level > 0 { i = text.index(after: i) }
        }
        guard i < text.endIndex else { return text } // unbalanced: as written
        let name = text[start.upperBound..<(comma ?? i)].trimmingCharacters(in: .whitespaces)
        let head = String(text[..<start.lowerBound])
        let tail = substituteKnown(String(text[text.index(after: i)...]), vars: vars, depth: depth, steps: &steps)
        if let value = vars[name] {
            let own = substituteKnown(value, vars: vars, depth: depth + 1, steps: &steps).trimmingCharacters(in: .whitespaces)
            let res = glue(glue(head, own), tail)
            return res.utf8.count <= maxVarOutput ? res : text
        }
        let fallback = comma.map { ", " + substituteKnown(String(text[text.index(after: $0)..<i]), vars: vars, depth: depth + 1, steps: &steps)
            .trimmingCharacters(in: .whitespaces) } ?? ""
        let res = head + "var(" + name + fallback + ")" + tail
        return res.utf8.count <= maxVarOutput ? res : text
    }

    /// Viewport units (`100dvh`, `50vw`) as px, so calc() can add them to other lengths (the Drawer's
    /// `calc(100dvh - 6rem)`). The small, large and dynamic viewports are the same natively.
    /// cq* lengths in CSS text as px (Contain 3 §6.1: a gradient stop's `5cqw` in a composed value the converter leaves
    /// as text), as `viewportUnits`; a unit whose container is not laid out yet stays.
    static func containerUnits(_ text: String, containers: NNContainers?, env: NNStyleEnv) -> String {
        guard has(text, "cq") else { return text }
        let c = containers ?? NNContainers(), ns = text as NSString
        var out = "", last = 0
        for m in containerUnit.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            guard let n = Double(ns.substring(with: m.range(at: 1))), let basis = c.unit(ns.substring(with: m.range(at: 2)), env: env) else { continue }
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last)) + "\(n * basis / 100)px"
            last = m.range.location + m.range.length
        }
        return out + ns.substring(from: last)
    }
    /// Whether CSS text has a cq* length (`5cqw`): a shorthand with one is expanded per element (NNInlineStyle).
    static func hasContainerUnits(_ text: String) -> Bool {
        has(text, "cq") && containerUnit.firstMatch(in: text, range: NSRange(location: 0, length: (text as NSString).length)) != nil
    }
    private static let containerUnit = try! NSRegularExpression(pattern: "(?<![\\w.])(-?\\d*\\.?\\d+)(cqmin|cqmax|cqw|cqh|cqi|cqb)(?![\\w-])")

    static func viewportUnits(_ text: String, width: Double, height: Double) -> String {
        guard has(text, "vh") || has(text, "vw") || has(text, "vm") else { return text }
        let ns = text as NSString
        var out = "", last = 0
        for m in viewportUnit.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            guard let n = Double(ns.substring(with: m.range(at: 1))) else { continue }
            let unit = ns.substring(with: m.range(at: 2))
            let basis = unit.hasSuffix("vh") ? height : unit.hasSuffix("vw") ? width : unit == "vmin" ? min(width, height) : max(width, height)
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last)) + "\(n * basis / 100)px"
            last = m.range.location + m.range.length
        }
        return out + ns.substring(from: last)
    }
    /// `rem` lengths as px at the root font size `rem` (the style table's: NNStyleTable.finish). Done on the text, so what
    /// is parsed and memoized here depends on the text alone, never on which deployment's table was built last (SPEC §15).
    /// Whether `text` contains the ASCII `needle` (`ignoringCase`: a lowercase needle, ASCII letters of either case in the
    /// text). A UTF-8 scan: Foundation's `contains`/`range(of:)` bridge every string they look at, which was a quarter of
    /// a warm restyle of run-time templates.
    static func has(_ text: String, _ needle: StaticString, ignoringCase: Bool = false) -> Bool {
        var text = text
        return text.withUTF8 { t in
            needle.withUTF8Buffer { n in
                guard n.count <= t.count else { return false }
                outer: for i in 0...(t.count - n.count) {
                    for j in 0..<n.count {
                        let c = t[i + j]
                        if (ignoringCase && c >= 0x41 && c <= 0x5A ? c | 0x20 : c) != n[j] { continue outer }
                    }
                    return true
                }
                return false
            }
        }
    }

    /// Whether the text has a `var(` (a UTF-8 scan: Foundation's `contains` bridges every string it looks at).
    static func readsVar(_ text: String) -> Bool { varRange(text) != nil }

    /// The first `var(` in the text (a UTF-8 scan, as `readsVar`).
    static func varRange(_ text: String) -> Range<String.Index>? {
        let u = text.utf8
        var i = u.startIndex, state = 0
        while i < u.endIndex {
            switch (state, u[i]) {
            case (_, 0x76): state = 1 // v
            case (1, 0x61): state = 2 // a
            case (2, 0x72): state = 3 // r
            case (3, 0x28): // (
                let end = u.index(after: i)
                return u.index(i, offsetBy: -3)..<end
            default: state = 0
            }
            i = u.index(after: i)
        }
        return nil
    }

    static func remUnits(_ text: String, rem: Double) -> String {
        guard has(text, "rem") else { return text }
        let ns = text as NSString
        var out = "", last = 0
        for m in remUnit.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            guard let n = Double(ns.substring(with: m.range(at: 1))) else { continue }
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last)) + "\(n * rem)px"
            last = m.range.location + m.range.length
        }
        return out + ns.substring(from: last)
    }
    private static let remUnit = try! NSRegularExpression(pattern: "(?<![\\w.])(-?\\d*\\.?\\d+)rem(?![\\w-])")
    /// `em` and the font-relative units (`ch`, `ex`, `cap`, `ic`, `lh`) as px in the element's font (a composed value's
    /// text: `box-shadow: 0 0 0 .25em`, `translate: 2ch`), before it is parsed.
    static func fontUnits(_ text: String, font: NNFontContext) -> String {
        guard has(text, "em") || has(text, "ch") || has(text, "ex") || has(text, "cap") || has(text, "ic")
                || has(text, "lh") else { return text }
        let ns = text as NSString
        var out = "", last = 0
        for m in fontUnit.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            guard let n = Double(ns.substring(with: m.range(at: 1))) else { continue }
            let u = font.units
            let px: Double
            switch ns.substring(with: m.range(at: 2)) {
            case "em": px = font.em
            case "rem": px = font.rem
            case "ch": px = u.ch
            case "ex": px = u.ex
            case "cap": px = u.cap
            case "ic": px = u.ic
            case "lh": px = u.lineHeight
            case "rch": px = font.rootUnits.ch
            case "rex": px = font.rootUnits.ex
            case "rcap": px = font.rootUnits.cap
            case "ric": px = font.rootUnits.ic
            default: px = font.rootUnits.lineHeight
            }
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last)) + "\(n * px)px"
            last = m.range.location + m.range.length
        }
        return out + ns.substring(from: last)
    }
    /// Whether the text has a font-relative length (`calc(200% + 3ch)`): resolved once the element's font is known.
    static func hasFontUnits(_ text: String) -> Bool {
        fontUnit.firstMatch(in: text, range: NSRange(location: 0, length: (text as NSString).length)) != nil
    }
    private static let fontUnit = try! NSRegularExpression(pattern: "(?<![\\w.])(-?\\d*\\.?\\d+)(r?em|r?ch|r?ex|r?cap|r?ic|r?lh)(?![\\w-])")
    /// Whether the text reads an environment variable the keyboard changes (NNStyleEnv.keyboard, covered).
    static func movesWithKeyboard(_ text: String) -> Bool { has(text, "keyboard-inset") || has(text, "safe-area-inset-bottom") }
    /// `env(safe-area-inset-top|right|bottom|left[, fallback])` and `env(keyboard-inset-height[, fallback])` as px.
    static func environment(_ text: String, env: NNStyleEnv) -> String {
        guard has(text, "env(") else { return text }
        let ns = text as NSString
        var out = "", last = 0
        for m in environmentVariable.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            let value = NNEnvLength.variable(ns.substring(with: m.range(at: 1)), env: env) ?? 0
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last)) + "\(value)px"
            last = m.range.location + m.range.length
        }
        return out + ns.substring(from: last)
    }
    private static let environmentVariable = try! NSRegularExpression(pattern: "env\\(\\s*(safe-area-inset-(?:top|right|bottom|left)|keyboard-inset-height)\\s*(?:,[^()]*(?:\\([^()]*\\)[^()]*)*)?\\)")
    private static let viewportUnit = try! NSRegularExpression(pattern: "(?<![\\w.])(-?\\d*\\.?\\d+)(dvh|svh|lvh|vh|dvw|svw|lvw|vw|vmin|vmax)(?![\\w-])")

    /// `a` then `b`, with a space when the last character of `a` and the first of `b` would merge into one token.
    private static func glue(_ a: String, _ b: String) -> String {
        guard let x = a.unicodeScalars.last, let y = b.unicodeScalars.first else { return a + b }
        // `-` too: `var(--dash)-` is two `-` delims, not the ident `--` (CSS Variables §3, WPT variable-reference-without-whitespace)
        func word(_ c: Unicode.Scalar) -> Bool { isDigit(c) || isNameStart(c) || c == "%" || c == "-" }
        return word(x) && (word(y) || y == ".") && y != "%" ? a + " " + b : a + b
    }

    // MARK: - Tokens

    indirect enum Token: Equatable {
        case number(Double, unit: String)   // unit "" for plain numbers
        case ident(String)
        case hash(String)
        case string(String)                 // `"…"` / `'…'`, escapes decoded (`content`)
        case function(String, [[Token]])    // arguments split at top-level commas
        case op(Character)                  // + - * / (calc), / (color alpha)
    }

    /// Top-level comma-separated groups of tokens.
    static func tokenize(_ text: String) -> [[Token]] {
        var scalars = Array(text.unicodeScalars)[...]
        return groups(&scalars)
    }

    private static func groups(_ s: inout ArraySlice<Unicode.Scalar>, depth: Int = 0) -> [[Token]] {
        guard depth < maxGroupDepth else {
            // Drain to matching ')' iteratively so stack never overflows on deep `((...))` input.
            var level = 1
            while let c = s.first, level > 0 {
                s.removeFirst()
                if c == "(" { level += 1 } else if c == ")" { level -= 1 }
            }
            return [[]]
        }
        var out: [[Token]] = [[]]
        while let c = s.first {
            if c == ")" { s.removeFirst(); break }
            if c == "," { s.removeFirst(); out.append([]); continue }
            if c == " " || c == "\n" || c == "\t" { s.removeFirst(); continue }
            if c == "#" {
                s.removeFirst()
                out[out.count - 1].append(.hash("#" + word(&s)))
                continue
            }
            if c == "\"" || c == "'" {
                out[out.count - 1].append(.string(quoted(&s)))
                continue
            }
            // CSS tokenization: a sign directly followed by a digit is part of the number ("-3px"); calc() operators
            // are whitespace-separated
            if isDigit(c) || c == "." || ((c == "-" || c == "+") && s.dropFirst().first.map { isDigit($0) || $0 == "." } == true) {
                out[out.count - 1].append(number(&s))
                continue
            }
            if c == "(" { // a parenthesized calc() term: `calc((var(--a) - var(--b)) * 12px)`
                s.removeFirst()
                out[out.count - 1].append(.function("calc", groups(&s, depth: depth + 1)))
                continue
            }
            if c == "+" || c == "*" || c == "/" || (c == "-" && !(s.dropFirst().first.map(isNameStart) ?? false)) {
                s.removeFirst()
                out[out.count - 1].append(.op(Character(c)))
                continue
            }
            let name = word(&s)
            if name.isEmpty { s.removeFirst(); continue } // stray character
            if s.first == "(" {
                s.removeFirst()
                if name.lowercased() == "url", let q = s.first, q != "\"", q != "'" { // `url(/a.png)`: the address as written
                    var raw = String.UnicodeScalarView()
                    while let c = s.first, c != ")" { raw.append(c); s.removeFirst() }
                    if !s.isEmpty { s.removeFirst() }
                    out[out.count - 1].append(.function("url", [[.string(String(raw).trimmingCharacters(in: .whitespaces))]]))
                    continue
                }
                out[out.count - 1].append(.function(name.lowercased(), groups(&s, depth: depth + 1)))
            } else {
                out[out.count - 1].append(.ident(name.lowercased()))
            }
        }
        return out.count == 1 && out[0].isEmpty ? [] : out
    }

    /// A quoted string from its opening quote: JSON escapes (`\"`, `\\`, `\n`, `\u201C`: the converter writes strings with
    /// JSON.stringify) and CSS hex escapes (`\201C `).
    private static func quoted(_ s: inout ArraySlice<Unicode.Scalar>) -> String {
        let quote = s.removeFirst()
        var out = String.UnicodeScalarView()
        while let c = s.first {
            s.removeFirst()
            if c == quote { break }
            guard c == "\\", let e = s.first else { out.append(c); continue }
            s.removeFirst()
            switch e {
            case "n": out.append("\n")
            case "t": out.append("\t")
            case "r": out.append("\r")
            case "b": out.append("\u{8}")
            case "f": out.append("\u{C}")
            case "u" where s.prefix(4).count == 4 && s.prefix(4).allSatisfy(isHex):
                let v = UInt32(String(String.UnicodeScalarView(s.prefix(4))), radix: 16) ?? 0xFFFD
                s.removeFirst(4)
                out.append(Unicode.Scalar(v) ?? "\u{FFFD}")
            case _ where isHex(e):
                var hex = String(e)
                while hex.count < 6, let h = s.first, isHex(h) { hex.unicodeScalars.append(h); s.removeFirst() }
                if s.first == " " { s.removeFirst() }
                out.append(Unicode.Scalar(UInt32(hex, radix: 16) ?? 0xFFFD) ?? "\u{FFFD}")
            default: out.append(e)
            }
        }
        return String(out)
    }

    private static func isHex(_ c: Unicode.Scalar) -> Bool { isDigit(c) || (c >= "a" && c <= "f") || (c >= "A" && c <= "F") }

    /// A string as JSON writes it (the converter's `content` strings are JSON.stringify output, kept in that form).
    static func jsonQuoted(_ text: String) -> String {
        var out = "\""
        for c in text.unicodeScalars {
            switch c {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            case "\u{8}": out += "\\b"
            case "\u{C}": out += "\\f"
            case _ where c.value < 0x20: out += String(format: "\\u%04x", c.value)
            default: out.unicodeScalars.append(c)
            }
        }
        return out + "\""
    }

    private static func isDigit(_ c: Unicode.Scalar) -> Bool { c >= "0" && c <= "9" }
    private static func isNameStart(_ c: Unicode.Scalar) -> Bool { c == "-" || c == "_" || (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") }

    private static func word(_ s: inout ArraySlice<Unicode.Scalar>) -> String {
        var w = ""
        while let c = s.first, isNameStart(c) || isDigit(c) { w.unicodeScalars.append(c); s.removeFirst() }
        return w
    }

    private static func number(_ s: inout ArraySlice<Unicode.Scalar>) -> Token {
        var n = ""
        if let c = s.first, c == "-" || c == "+" { n.unicodeScalars.append(c); s.removeFirst() }
        while let c = s.first, isDigit(c) || c == "." || ((c == "e" || c == "E") && s.dropFirst().first.map { isDigit($0) || $0 == "-" } == true) {
            n.unicodeScalars.append(c); s.removeFirst()
            if c == "e" || c == "E", let sign = s.first, sign == "-" { n.unicodeScalars.append(sign); s.removeFirst() }
        }
        var unit = ""
        if s.first == "%" { s.removeFirst(); unit = "%" } else { unit = word(&s).lowercased() }
        return .number(Double(n) ?? 0, unit: unit)
    }

    // MARK: - calc()

    /// CSS absolute units in px (`4cm` in an svg's width attribute, `12pt` in an inline style).
    static let absoluteUnits: [String: Double] = ["pt": 4.0 / 3, "pc": 16, "in": 96, "cm": 96 / 2.54, "mm": 96 / 25.4, "q": 96 / 101.6]

    /// A calc() result: px and % kept apart (mixed sums are approximated by their px part), or a plain number/angle/time.
    private struct Quantity { var px = 0.0, percent = 0.0, deg = 0.0, plain = 0.0, sec = 0.0 }

    private static func quantity(_ t: Token) -> Quantity? {
        switch t {
        case .number(let v, let unit):
            switch unit {
            case "": return Quantity(plain: v)
            case "px": return Quantity(px: v)
            case "rem": return Quantity(px: v * 16) // a style table's text has its rem in px already (`remUnits`)
            case "%": return Quantity(percent: v)
            case _ where absoluteUnits[unit] != nil: return Quantity(px: v * absoluteUnits[unit]!)
            case "deg": return Quantity(deg: v)
            case "rad": return Quantity(deg: v * 180 / .pi)
            case "turn": return Quantity(deg: v * 360)
            case "grad": return Quantity(deg: v * 0.9)
            case "s": return Quantity(sec: v)
            case "ms": return Quantity(sec: v / 1000)
            default: return nil
            }
        case .function("calc", let args): return args.first.flatMap(evaluate)
        // min()/max()/clamp() compare like-typed values (Base UI's Drawer: `max(0px, calc(…))`, `clamp(0, …, 1)`); the
        // comparison uses the sum of the parts (a mixed px/% argument is compared by its px part)
        case .function(let name, let args) where name == "min" || name == "max" || name == "clamp":
            let values = args.compactMap(evaluate)
            guard values.count == args.count, !values.isEmpty else { return nil }
            func key(_ q: Quantity) -> Double { q.px + q.percent + q.deg + q.plain + q.sec }
            if name == "clamp" {
                guard values.count == 3 else { return nil }
                let lo = values[0], v = values[1], hi = values[2]
                return key(v) < key(lo) ? lo : key(v) > key(hi) ? (key(hi) < key(lo) ? lo : hi) : v
            }
            return values.dropFirst().reduce(values[0]) { name == "min" ? (key($1) < key($0) ? $1 : $0) : (key($1) > key($0) ? $1 : $0) }
        default: return nil
        }
    }

    /// A time (`0.2s`, `150ms`, a calc()/min()/max()/clamp() of times: `calc(0.8 * 0.1s)`) in seconds; nil: not a time.
    static func seconds(_ t: Token) -> Double? {
        switch t {
        case .number(let v, let unit): return unit == "s" ? v : unit == "ms" ? v / 1000 : nil
        case .function(let f, _) where f == "calc" || f == "min" || f == "max" || f == "clamp":
            guard let q = quantity(t), q.px == 0, q.percent == 0, q.deg == 0, q.plain == 0 else { return nil }
            return q.sec
        default: return nil
        }
    }

    /// Left-to-right with * and / binding tighter than + and -.
    private static func evaluate(_ tokens: [Token]) -> Quantity? {
        var terms: [(sign: Double, q: Quantity)] = []
        var sign = 1.0, cur: Quantity?, pendingOp: Character?
        for t in tokens {
            if case .op(let o) = t {
                if o == "+" || o == "-" { if let c = cur { terms.append((sign, c)) }; cur = nil; sign = o == "-" ? -1 : 1 }
                else { pendingOp = o }
                continue
            }
            guard let q = quantity(t) else { return nil }
            if let c = cur, let op = pendingOp {
                // one side of * and / is a plain number in valid CSS
                let isPlain = { (x: Quantity) in x.px == 0 && x.percent == 0 && x.deg == 0 && x.sec == 0 }
                let (scale, base) = isPlain(q) ? (q.plain, c) : (c.plain, q)
                let k = op == "*" ? scale : (scale == 0 ? 0 : 1 / scale)
                cur = op == "*" ? Quantity(px: base.px * k, percent: base.percent * k, deg: base.deg * k, plain: isPlain(q) && isPlain(c) ? c.plain * q.plain : base.plain * k, sec: base.sec * k)
                    : Quantity(px: c.px * k, percent: c.percent * k, deg: c.deg * k, plain: c.plain * k, sec: c.sec * k)
                pendingOp = nil
            } else {
                cur = q
            }
        }
        if let c = cur { terms.append((sign, c)) }
        return terms.reduce(into: Quantity()) { acc, t in
            acc.px += t.sign * t.q.px; acc.percent += t.sign * t.q.percent; acc.deg += t.sign * t.q.deg; acc.plain += t.sign * t.q.plain
            acc.sec += t.sign * t.q.sec
        }
    }

    /// An `animation-range-start` / `-end` entry: `normal`, a length-percentage, or a named range and its offset
    /// (`entry 10%`: `.list([.keyword("entry"), .percent(10)])`; omitted: 0% for a start, 100% for an end), as the
    /// converter's (styles/props.ts rangeEdge).
    static func rangeEdge(_ g: [Token], end: Bool) -> NNStyleValue? {
        guard let t = g.first, g.count <= 2 else { return nil }
        if case .ident(let k) = t {
            if k == "normal", g.count == 1 { return .keyword("normal") }
            guard ["cover", "contain", "entry", "exit", "entry-crossing", "exit-crossing", "scroll"].contains(k) else { return nil }
            guard let o = g.count > 1 ? percentOrLength(g[1]) : .percent(end ? 100 : 0) else { return nil }
            return .list([.keyword(k), o])
        }
        return g.count == 1 ? length(t) : nil
    }

    /// A view timeline's inset: `auto` or a length-percentage.
    static func inset(_ t: Token) -> NNStyleValue? { t == .ident("auto") ? .keyword("auto") : percentOrLength(t) }

    /// `length`, keeping a plain percentage typed (`0%` is `.percent(0)`, as the converter writes it).
    static func percentOrLength(_ t: Token) -> NNStyleValue? {
        if case .number(let n, "%") = t { return .percent(n) }
        return length(t)
    }

    /// A length/percentage token (also calc()): px number or % value; a sum of both (`calc(100% + 2px)`, the Drawer's
    /// closed transform) is `.list([.percent, .number])`, which NNTransform.length resolves against the box.
    static func length(_ t: Token) -> NNStyleValue? {
        guard let q = quantity(t) else { return nil }
        if q.percent != 0 && q.px == 0 { return .percent(q.percent) }
        if q.percent != 0 { return .list([.percent(q.percent), .number(q.px)]) }
        return .number(q.px != 0 ? q.px : q.plain) // a unitless 0 is a length
    }

    /// A translation's length: `length`, except that min()/max()/clamp() comparing a percentage with px (Base UI's
    /// Drawer: `translateY(max(100dvh, 100%))`, the viewport units already px) keep the comparison as the expression
    /// `.list([.keyword("min" | "max"), operands…])` (clamp(a, b, c) = max(a, min(b, c))), which NNTransform.length
    /// resolves against the box (NNEnvLength.resolve). The Kotlin twin: NNCSSText.translation.
    static func translation(_ t: Token) -> NNStyleValue? {
        if case .function("calc", let args) = t, args.count == 1, args[0].count == 1, case .function = args[0][0] { return translation(args[0][0]) }
        guard case .function(let name, let args) = t, name == "min" || name == "max" || name == "clamp" else { return length(t) }
        let parts = args.map { a -> NNStyleValue? in a.count == 1 ? translation(a[0]) : length(.function("calc", [a])) }
        func hasPercent(_ v: NNStyleValue?) -> Bool {
            switch v { case .percent?: return true; case .list(let l)?: return l.contains { hasPercent($0) }; default: return false }
        }
        guard parts.contains(where: hasPercent) else { return length(t) }
        let v = parts.compactMap { $0 }
        guard v.count == args.count, name != "clamp" || v.count == 3 else { return nil }
        return name == "clamp" ? .list([.keyword("max"), v[0], .list([.keyword("min"), v[1], v[2]])]) : .list([.keyword(name)] + v)
    }

    static func angle(_ t: Token) -> Double? {
        guard let q = quantity(t) else { return nil }
        return q.deg != 0 ? q.deg : q.plain
    }

    /// `N` or `N%` (filter amounts, scale factors).
    private static func factor(_ t: Token) -> Double? {
        guard let q = quantity(t) else { return nil }
        return q.percent != 0 ? q.percent / 100 : q.plain
    }

    // MARK: - Colors

    static func color(_ t: Token, current: NNColor) -> NNColor? {
        switch t {
        case .hash(let h): return NNColor(hex: h)
        case .ident("transparent"): return .clear
        case .ident("currentcolor"): return current
        case .ident(let name): return NNColor.named[name.lowercased()]
        case .function(let name, let args) where args.first?.first == .ident("from"):
            return relative(name, args, current: current)
        case .function(let name, let args) where name == "hsl" || name == "hsla" || name == "hwb" || name == "oklab" || name == "oklch"
            || name == "lab" || name == "lch":
            // `hsl(222 47% 11% / .5)`, `hsl(222, 47%, 11%)`, `hwb(270 20% 10%)`, `oklch(62.3% 0.214 259.8)`,
            // `lab(66.98% -58.27 19.54)`: channels in order, `none` = 0
            let c = args.flatMap { $0 }.filter { if case .op = $0 { return false }; return true }
            guard c.count >= 3 else { return nil }
            func value(_ t: Token, percent: Double) -> Double? { // a number, or a percentage of `percent`
                switch t {
                case .number(let v, "%"): return v / 100 * percent
                case .number(let v, ""): return v
                case .ident("none"): return 0
                default: return nil
                }
            }
            let alpha = c.count > 3 ? min(1, max(0, value(c[3], percent: 1) ?? 1)) : 1
            if name.hasPrefix("hsl") || name == "hwb" {
                guard let h = c[0] == .ident("none") ? 0 : angle(c[0]), let x = value(c[1], percent: 100), let y = value(c[2], percent: 100) else { return nil }
                if name == "hwb" { return NNColor(hue: h, whiteness: x / 100, blackness: y / 100, alpha: alpha) }
                return NNColor(hue: h, saturation: x / 100, lightness: y / 100, alpha: alpha)
            }
            if name == "lab" || name == "lch" { // L 0…100; a and b: 100% = 125, chroma: 100% = 150
                guard let l = value(c[0], percent: 100).map({ min(100, max(0, $0)) }), let x = value(c[1], percent: name == "lab" ? 125 : 150) else { return nil }
                if name == "lab" {
                    guard let y = value(c[2], percent: 125) else { return nil }
                    return NNColor(lab: (l, x, y), alpha: alpha)
                }
                guard let h = c[2] == .ident("none") ? 0 : angle(c[2]) else { return nil }
                let chroma = max(0, x)
                return NNColor(lab: (l, chroma * cos(h * .pi / 180), chroma * sin(h * .pi / 180)), alpha: alpha)
            }
            guard let l = value(c[0], percent: 1).map({ min(1, max(0, $0)) }), let x = value(c[1], percent: 0.4) else { return nil }
            if name == "oklab" {
                guard let y = value(c[2], percent: 0.4) else { return nil }
                return NNColor(oklab: (l, x, y), alpha: alpha)
            }
            guard let h = c[2] == .ident("none") ? 0 : angle(c[2]) else { return nil }
            let chroma = max(0, x)
            return NNColor(oklab: (l, chroma * cos(h * .pi / 180), chroma * sin(h * .pi / 180)), alpha: alpha)
        case .function("color", let args):
            guard let a = args.first, case .ident(let space)? = a.first else { return nil }
            let n = a.compactMap { t -> Double? in if case .number(let v, let u) = t { return u == "%" ? v / 100 : v }; return nil }
            guard n.count >= 3 else { return nil }
            let alpha = n.count > 3 ? n[3] : 1
            switch space {
            case "display-p3", "srgb": return NNColor(r: n[0], g: n[1], b: n[2], a: alpha, displayP3: space == "display-p3")
            case "srgb-linear": return NNColor(linearSRGB: (n[0], n[1], n[2]), alpha: alpha)
            case "display-p3-linear": // CSS Color 4 §10.4: linear Display P3 → linear sRGB
                return NNColor(linearSRGB: (1.2249401 * n[0] - 0.2249404 * n[1], -0.0420569 * n[0] + 1.0420571 * n[1],
                                            -0.0196376 * n[0] - 0.0786361 * n[1] + 1.0982735 * n[2]), alpha: alpha)
            case "xyz", "xyz-d65": return NNColor(xyzD65: (n[0], n[1], n[2]), alpha: alpha)
            case "xyz-d50": return NNColor(xyzD50: (n[0], n[1], n[2]), alpha: alpha)
            default: return NNColor(predefined: space, (n[0], n[1], n[2]), alpha: alpha)
            }
        case .function(let name, let args) where name == "rgb" || name == "rgba":
            let n = args.flatMap { $0 }.compactMap { t -> Double? in
                if case .number(let v, let u) = t { return u == "%" ? v / 100 * 255 : v }
                return t == .ident("none") ? 0 : nil // a missing channel is 0 (CSS Color 4 §4.4)
            }
            guard n.count >= 3 else { return nil }
            let alpha = n.count > 3 ? (n[3] > 1 ? n[3] / 255 : n[3]) : 1
            func channel(_ v: Double) -> Double { min(max(v, 0), 255) / 255 } // clamped (CSS Color 4 §5.1)
            return NNColor(r: channel(n[0]), g: channel(n[1]), b: channel(n[2]), a: min(max(alpha, 0), 1))
        case .function("color-mix", let args):
            func part(_ g: [Token]) -> (color: NNColor, weight: Double?)? {
                guard let c = g.lazy.compactMap({ color($0, current: current) }).first else { return nil }
                let p = g.lazy.compactMap { t -> Double? in if case .number(let v, "%") = t { return v / 100 }; return nil }.first
                return (c, p)
            }
            guard args.count == 3, args[0].count >= 2, case .ident(let space) = args[0][1],
                  let m1 = part(args[1]), let m2 = part(args[2]) else { return nil }
            let w1 = m1.weight ?? (m2.weight.map { 1 - $0 } ?? 0.5), w2 = m2.weight ?? (1 - w1)
            let sum = w1 + w2
            guard sum > 0 else { return .clear }
            // `in hsl longer hue`: the hue interpolation method (CSS Color 4 §12.4)
            var method = "shorter"
            if args[0].count >= 4, case .ident(let m) = args[0][2] { method = m }
            var mixed = m1.color.mixed(with: m2.color, weight: w1 / sum, in: space, hue: method)
            if sum < 1 { mixed.a *= sum }
            return mixed
        default: return nil
        }
    }

    /// A relative color (CSS Color 5 §4): `hsl(from currentcolor 120 s l)`, `oklch(from var(--c) l c h / 50%)`,
    /// `color(from x rec2020 r g b)`: the origin's channels in the function's space replace the channel keywords (in
    /// calc(), min(), max() and clamp() too), then it parses as the absolute color.
    private static func relative(_ name: String, _ args: [[Token]], current: NNColor) -> NNColor? {
        guard args.count == 1 else { return nil }
        var tokens = args[0]
        guard tokens.count >= 2, let origin = color(tokens[1], current: current) else { return nil }
        tokens.removeFirst(2)
        var space = name
        if name == "color" {
            guard case .ident(let s)? = tokens.first else { return nil }
            space = s
            tokens.removeFirst()
        }
        guard let channels = origin.channels(in: space) else { return nil }
        func substituted(_ t: Token) -> Token {
            switch t {
            case .ident(let k): return channels[k].map { .number($0, unit: "") } ?? t
            case .function(let f, let a):
                let inner = Token.function(f, a.map { $0.map(substituted) })
                if let q = quantity(inner), q.px == 0, q.deg == 0, q.sec == 0 { return .number(q.percent != 0 ? q.percent : q.plain, unit: q.percent != 0 ? "%" : "") }
                return inner
            default: return t
            }
        }
        let body = tokens.map(substituted)
        return color(.function(name, [name == "color" ? [.ident(space)] + body : body]), current: current)
    }

    /// `light-dark(<light>, <dark>)` (the converter's form of light-dark() and of system colors that differ by scheme;
    /// nested, in any value) replaced by the side the element's used color scheme picks (CSS Color 5 §2).
    static func lightDark(_ text: String, dark: Bool) -> String {
        guard hasLightDark(text) else { return text }
        let s = Array(text.unicodeScalars)
        var i = 0, out = String.UnicodeScalarView()
        let head = Array("light-dark(".unicodeScalars)
        while i < s.count {
            guard i + head.count <= s.count, Array(s[i..<i + head.count]) == head, i == 0 || !Self.isNameScalar(s[i - 1]) else { out.append(s[i]); i += 1; continue }
            // the arguments: up to the top-level comma, then to the matching parenthesis
            var depth = 0, j = i + head.count, comma = -1
            while j < s.count {
                let ch = s[j]
                if ch == "(" { depth += 1 } else if ch == ")" { if depth == 0 { break }; depth -= 1 } else if ch == ",", depth == 0, comma < 0 { comma = j }
                j += 1
            }
            guard comma > 0, j < s.count else { out.append(s[i]); i += 1; continue }
            let side = dark ? String(String.UnicodeScalarView(s[(comma + 1)..<j])) : String(String.UnicodeScalarView(s[(i + head.count)..<comma]))
            out.append(contentsOf: lightDark(side.trimmingCharacters(in: .whitespaces), dark: dark).unicodeScalars)
            i = j + 1
        }
        return String(out)
    }

    /// Whether the text holds `light-dark(`: a byte search (String.contains goes through Foundation, ~10 % of a style walk
    /// over every template of shadcn-v4).
    private static func hasLightDark(_ text: String) -> Bool {
        var text = text
        return text.withUTF8 { b in
            guard b.count >= 11, let base = b.baseAddress else { return false }
            return "light-dark(".utf8CString.withUnsafeBufferPointer { n in memmem(base, b.count, n.baseAddress, 11) != nil }
        }
    }

    private static func isNameScalar(_ c: Unicode.Scalar) -> Bool {
        (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c == "-" || c == "_"
    }

    // MARK: - Composed properties

    private static var cache: [String: NNStyleValue] = [:]

    /// The typed value of a composed property from its substituted text. Main thread only (memoized).
    static func value(_ prop: NNProp, _ text: String, currentColor: NNColor) -> NNStyleValue {
        if prop == .fill || prop == .stroke { // SVG paints other than colors stay as written (NNSVG reads them)
            let t = text.trimmingCharacters(in: .whitespaces)
            if t == "none" || t.hasPrefix("url(") || t.hasPrefix("context-") { return .keyword(t) }
            if t.lowercased() == "currentcolor" { return .keyword("currentColor") } // the element's color, not a cached one
        }
        let key = "\(prop.rawValue)|\(text)"
        if let hit = cache[key] { return hit } // a text with currentcolor is never cached
        let usesCurrent = has(text, "currentcolor", ignoringCase: true)
        let v = parse(prop, tokenize(text), current: currentColor)
        if !usesCurrent {
            if cache.count >= 4096 { cache.removeAll(keepingCapacity: true) }
            cache[key] = v
        }
        return v
    }

    /// A color property's value from its substituted text, nil when the text is not one color (`orange red` from
    /// `var(--b,orange)var(--c)`): invalid at computed-value time, the declaration is unset (CSS Variables 1 §3.1). SVG
    /// paints (`fill`, `stroke`) as `value`.
    static func colorValue(_ prop: NNProp, _ text: String, currentColor: NNColor) -> NNStyleValue? {
        if prop != .fill && prop != .stroke {
            let ok = oneColor[text] ?? {
                let groups = tokenize(text)
                let ok = groups.count == 1 && groups[0].count == 1 && color(groups[0][0], current: currentColor) != nil
                if oneColor.count >= 4096 { oneColor.removeAll(keepingCapacity: true) }
                oneColor[text] = ok // whether a text is one color does not depend on currentcolor's value
                return ok
            }()
            guard ok else { return nil }
        }
        return value(prop, text, currentColor: currentColor)
    }
    private static var oneColor: [String: Bool] = [:]

    /// Whether a registered custom property's computed text matches its syntax (NNStyleTable.syntax: `color`, `length`):
    /// one token of that type; a light-dark() colour on both sides. Functions count as matching (calc(), colour
    /// functions: the painter evaluates them). Main thread only (memoized). Kotlin twin: NNCSSText.matchesSyntax.
    static func matchesSyntax(_ syntax: String, _ text: String) -> Bool {
        let key = syntax + "|" + text
        if let hit = syntaxMatches[key] { return hit }
        var ok = true
        if syntax == "color", hasLightDark(text) {
            ok = matchesSyntax(syntax, lightDark(text, dark: false)) && matchesSyntax(syntax, lightDark(text, dark: true))
        } else if syntax == "color" || syntax == "length" {
            let g = tokenize(text)
            if g.count != 1 || g[0].count != 1 { ok = false } else {
                switch (syntax, g[0][0]) {
                case (_, .function): ok = true
                case ("color", let t): ok = color(t, current: NNColor(r: 0, g: 0, b: 0)) != nil
                case ("length", .number(let v, let unit)): ok = unit.isEmpty ? v == 0 : !nonLengthUnits.contains(unit.lowercased())
                default: ok = false
                }
            }
        }
        if syntaxMatches.count >= 4096 { syntaxMatches.removeAll(keepingCapacity: true) }
        syntaxMatches[key] = ok
        return ok
    }
    private static var syntaxMatches: [String: Bool] = [:]
    private static let nonLengthUnits: Set<String> = ["%", "deg", "rad", "grad", "turn", "s", "ms", "hz", "khz", "dpi", "dpcm", "dppx", "x", "fr"]

    private static func parse(_ prop: NNProp, _ groups: [[Token]], current: NNColor) -> NNStyleValue {
        let none = groups.isEmpty || groups == [[.ident("none")]]
        switch prop {
        case .boxShadow, .textShadow:
            return .list(groups.compactMap { shadow($0, current: current, currentKeyword: prop == .textShadow) })
        case .filter, .backdropFilter:
            return none ? .list([]) : .list(groups.flatMap { $0 }.compactMap { filter($0, current: current) })
        case .transform:
            // a token that is not a function, or a function with a keyword argument (`scale(invalid)`), makes the
            // declaration invalid (CSS Transforms 1 §7): none, so an SVG element's transform attribute applies
            let fns = groups.flatMap { $0 }
            let invalid = fns.contains { t in
                guard case .function(_, let args) = t else { return true }
                if case .function("perspective", _) = t, args.flatMap({ $0 }) == [.ident("none")] { return false }
                return args.flatMap { $0 }.contains { if case .ident = $0 { return true }; return false }
            }
            return none || invalid ? .list([]) : .list(fns.compactMap(transformFunction))
        case .translate:
            guard !none, let g = groups.first else { return .keyword("none") }
            let v = g.compactMap(translation)
            if v.count > 2, v[2] != .number(0) { return .list(Array(v[..<3])) } // a z (CSS Transforms 2 §5.1)
            return v.isEmpty ? .keyword("none") : .list([v[0], v.count > 1 ? v[1] : .number(0)])
        case .scale:
            guard !none, let g = groups.first else { return .keyword("none") }
            let v = g.compactMap(factor)
            if v.count > 2, v[2] != 1 { return .list(v.prefix(3).map(NNStyleValue.number)) } // a z (CSS Transforms 2 §5.1)
            return v.isEmpty ? .keyword("none") : .list([.number(v[0]), .number(v.count > 1 ? v[1] : v[0])])
        case .rotate:
            guard !none, let g = groups.first, let a = g.compactMap(angle).last else { return .keyword("none") }
            // an axis (CSS Transforms 2 §5.1): `x`/`y`/`z` or three numbers before the angle
            var axis: [Double] = g.compactMap { t -> Double? in if case .number(let v, "") = t { return v }; return nil }
            for case .ident(let w) in g { axis = w == "x" ? [1, 0, 0] : w == "y" ? [0, 1, 0] : w == "z" ? [0, 0, 1] : axis }
            if axis.count == 4 { axis.removeLast() } // a unitless 0 angle
            if axis.count == 3, axis[0] != 0 || axis[1] != 0 { return .list((axis + [a]).map(NNStyleValue.number)) }
            return .number(axis.count == 3 && axis[2] < 0 ? -a : a)
        case .backgroundImage, .maskImage, .borderImageSource, .listStyleImage:
            return backgroundImage(groups, current: current)
        // `scrollbar-color` through a var(): `auto`, or colours (not drawn: NNComputedStyle.hidesScrollbars)
        case .scrollbarColor:
            return .keyword(groups == [[.ident("auto")]] ? "auto" : "custom")
        case .scrollSnapType:
            // `x mandatory`, `both`, `inline proximity`: axis then strictness (proximity when left out)
            let words: [String] = (groups.first ?? []).compactMap { (t: Token) -> String? in
                if case .ident(let w) = t { return w.lowercased() }
                return nil
            }
            guard let axis = words.first, axis != "none" else { return .keyword("none") }
            let a = axis == "inline" ? "x" : axis == "block" ? "y" : axis
            return .keyword(a + " " + (words.dropFirst().first ?? "proximity"))
        case let p where p.isColor:
            return groups.first?.first.flatMap { color($0, current: current) }.map(NNStyleValue.color) ?? .keyword("currentColor")
        default:
            return .keyword("none")
        }
    }

    /// `keepZero`: a drop-shadow() of zero offsets and blur stays (a filter list's function: `drop-shadow(0 0) url(#f)` is no
    /// list of url()s alone); box-shadow drops it.
    /// `currentKeyword` (text-shadow, inherited): a shadow without a color or in `currentcolor` gets no `color` member, so
    /// it is drawn in each element's own color where it is inherited (CSS Color 4 §6.4: currentcolor inherits as a
    /// keyword; Text Decoration 3 §4: the color defaults to currentcolor).
    private static func shadow(_ g: [Token], current: NNColor, keepZero: Bool = false, currentKeyword: Bool = false) -> NNStyleValue? {
        var lengths: [Double] = [], color = current, inset = false, isCurrent = true
        for t in g {
            if t == .ident("inset") { inset = true }
            else if let l = length(t), case .number(let n) = l { lengths.append(n) }
            else if let c = Self.color(t, current: current) { color = c; isCurrent = t == .ident("currentcolor") }
        }
        guard lengths.count >= 2 else { return nil }
        let blur = lengths.count > 2 ? lengths[2] : 0, spread = lengths.count > 3 ? lengths[3] : 0
        let keyword = currentKeyword && isCurrent
        // Tailwind composes five shadow slots: the unused ones are `0 0 #0000`
        if (color.a == 0 && !keyword) || (!keepZero && lengths[0] == 0 && lengths[1] == 0 && blur == 0 && spread == 0) { return nil }
        var o: [String: NNStyleValue] = ["x": .number(lengths[0]), "y": .number(lengths[1]), "blur": .number(blur),
                                         "spread": .number(spread)]
        if !keyword { o["color"] = .color(color) }
        if inset { o["inset"] = .keyword("inset") }
        return .object(o)
    }

    private static func filter(_ t: Token, current: NNColor) -> NNStyleValue? {
        guard case .function(let name, let args) = t else { return nil }
        let first = args.first ?? []
        switch name {
        case "blur": return .list([.keyword("blur"), first.first.flatMap(length) ?? .number(0)])
        case "url": // an SVG <filter> (DOM/NNSVG: on SVG content)
            guard case .string(let u)? = first.first, !u.isEmpty else { return nil }
            return .list([.keyword("url"), .keyword(u)])
        case "hue-rotate": return .list([.keyword(name), .number(first.first.flatMap(angle) ?? 0)])
        case "drop-shadow":
            guard case .object(let o)? = shadow(first, current: current, keepZero: true) else { return nil }
            return .list([.keyword(name), o["x"]!, o["y"]!, o["blur"]!, o["color"]!])
        case "brightness", "contrast", "grayscale", "invert", "opacity", "saturate", "sepia":
            return .list([.keyword(name), .number(first.first.flatMap(factor) ?? 1)])
        default: return nil
        }
    }

    /// Compositing and Blending 1 §5 (and plus-lighter): `mix-blend-mode` and `background-blend-mode` values.
    static let blendModes: Set<String> = ["normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn",
                                          "hard-light", "soft-light", "difference", "exclusion", "hue", "saturation", "color",
                                          "luminosity", "plus-lighter"]

    private static func transformFunction(_ t: Token) -> NNStyleValue? {
        guard case .function(let name, let args) = t else { return nil }
        let a = args.flatMap { $0 }
        let lengths = a.compactMap(translation), angles = a.compactMap(angle), factors = a.compactMap(factor)
        let zero = NNStyleValue.number(0)
        switch name {
        case "translate": return .list([.keyword("translate"), lengths.first ?? zero, lengths.count > 1 ? lengths[1] : zero])
        // 3D functions (CSS Transforms 2 §12): kept 2D when they are (a zero z, a z axis), else their own forms
        case "translate3d", "translatez":
            let xyz = name == "translatez" ? [zero, zero, lengths.first ?? zero] : [lengths.first ?? zero, lengths.count > 1 ? lengths[1] : zero, lengths.count > 2 ? lengths[2] : zero]
            return xyz[2] == zero ? .list([.keyword("translate"), xyz[0], xyz[1]]) : .list([.keyword("translate3d")] + xyz)
        case "scalez": return .list([.keyword("scale3d"), .number(1), .number(1), .number(factors.first ?? 1)])
        case "rotatex", "rotatey", "rotate3d":
            // the axis as plain numbers, then the angle (rotateX(a) = rotate3d(1, 0, 0, a))
            let q = a.compactMap(quantity)
            guard let deg = q.last.map({ $0.deg != 0 ? $0.deg : $0.plain }) else { return nil }
            let axis = name == "rotatex" ? [1.0, 0, 0] : name == "rotatey" ? [0, 1.0, 0] : q.dropLast().map(\.plain)
            guard axis.count == 3 else { return nil }
            if axis[0] == 0, axis[1] == 0 { return axis[2] == 0 ? nil : .list([.keyword("rotate"), .number(axis[2] < 0 ? -deg : deg)]) }
            return .list([.keyword("rotate3d")] + (axis + [deg]).map(NNStyleValue.number))
        case "perspective": // `none` (identity) is 0; a length at least 1px (`perspective(0)`: Transforms 2 §13)
            if a.contains(.ident("none")) { return .list([.keyword("perspective"), .number(0)]) }
            guard let d = a.compactMap(quantity).first else { return nil }
            return .list([.keyword("perspective"), .number(max(d.px != 0 ? d.px : d.plain, 1))])
        case "matrix3d":
            let n = a.compactMap { t -> Double? in if case .number(let v, "") = t { return v }; return nil }
            return n.count == 16 ? .list([.keyword("matrix3d")] + n.map(NNStyleValue.number)) : nil
        case "translatex": return .list([.keyword("translate"), lengths.first ?? zero, zero])
        case "translatey": return .list([.keyword("translate"), zero, lengths.first ?? zero])
        case "rotate", "rotatez": return .list([.keyword("rotate"), .number(angles.first ?? 0)])
        case "scale3d" where factors.count > 2 && factors[2] != 1:
            return .list([.keyword("scale3d"), .number(factors[0]), .number(factors[1]), .number(factors[2])])
        case "scale", "scale3d":
            let x = factors.first ?? 1
            return .list([.keyword("scale"), .number(x), .number(factors.count > 1 ? factors[1] : x)])
        case "scalex": return .list([.keyword("scale"), .number(factors.first ?? 1), .number(1)])
        case "scaley": return .list([.keyword("scale"), .number(1), .number(factors.first ?? 1)])
        case "skew": return .list([.keyword("skew"), .number(angles.first ?? 0), .number(angles.count > 1 ? angles[1] : 0)])
        case "skewx": return .list([.keyword("skew"), .number(angles.first ?? 0), .number(0)])
        case "skewy": return .list([.keyword("skew"), .number(0), .number(angles.first ?? 0)])
        case "matrix":
            let n = a.compactMap { t -> Double? in if case .number(let v, "") = t { return v }; return nil }
            return n.count == 6 ? .list([.keyword("matrix")] + n.map(NNStyleValue.number)) : nil
        default: return nil
        }
    }

    /// `background-image` layers, top first: gradients, `url()` images (`{type: url, url}`) and `none`; "none" when no
    /// layer is an image.
    static func backgroundImage(_ groups: [[Token]], current: NNColor) -> NNStyleValue {
        let layers = groups.map { g -> NNStyleValue in g.first.flatMap { image($0, current: current) } ?? .keyword("none") }
        // several layers stay a list even when all are none: their count picks the background color's clip (NNBoxView)
        return layers.count > 1 || layers.contains { $0 != .keyword("none") } ? .list(layers) : .keyword("none")
    }

    private static func image(_ t: Token, current: NNColor) -> NNStyleValue? {
        if case .function("url", let args) = t, case .string(let url)? = args.first?.first, !url.isEmpty {
            return .object(["type": .keyword("url"), "url": .keyword(url)])
        }
        return gradient(t, current: current)
    }

    static let nonLegacyColors: Set<String> = ["lab", "lch", "oklab", "oklch", "color", "color-mix"]
    static let hueMethods: Set<String> = ["shorter", "longer", "increasing", "decreasing"]

    private static func gradient(_ t: Token, current: NNColor) -> NNStyleValue? {
        guard case .function(let name, var args) = t, name.hasSuffix("linear-gradient") || name.hasSuffix("radial-gradient")
                || name.hasSuffix("conic-gradient") else { return nil }
        let conic = name.contains("conic")
        var o: [String: NNStyleValue] = ["type": .keyword(name.contains("linear") ? "linear" : conic ? "conic" : "radial"), "space": .keyword("srgb")]
        // repeating-*: the stops repeat along the gradient line (NNGradient)
        if name.hasPrefix("repeating-") { o["repeating"] = .keyword("true") }
        var method = false
        // a leading group without a color is the gradient line / shape plus the interpolation space
        if let head = args.first, !head.contains(where: { Self.color($0, current: current) != nil }) {
            args.removeFirst()
            var words: [String] = [], size: [NNStyleValue] = [], at: [Token]?
            for (i, t) in head.enumerated() {
                if at != nil { at!.append(t); continue }
                switch t {
                case .ident("in"): break
                case .ident("at"): at = []
                case .ident(let w) where i > 0 && head[i - 1] == .ident("in"): o["space"] = .keyword(w); method = true
                // a polar space's hue interpolation method (CSS Color 4 §12.4): `in oklch longer hue`
                case .ident(let w) where method && Self.hueMethods.contains(w) && i + 1 < head.count && head[i + 1] == .ident("hue"): o["hue"] = .keyword(w)
                case .ident("hue") where method && i > 0 && Self.hueMethods.contains(where: { head[i - 1] == .ident($0) }): break
                case .ident(let w): words.append(w)
                case .number(_, let unit) where ["deg", "rad", "turn", "grad"].contains(unit): o["angle"] = .number(angle(t) ?? 0)
                // a computed angle: shadcn-v4's shimmer `calc(90deg + var(--shimmer-angle))`
                case .function(let f, _) where ["calc", "min", "max", "clamp"].contains(f) && (quantity(t)?.deg ?? 0) != 0:
                    o["angle"] = .number(quantity(t)!.deg)
                default: if let l = sumLength(t) { size.append(l) } // a radial size: `40px`, `900px 500px`, `50% 30%`
                }
            }
            if let to = words.firstIndex(of: "to") { o["to"] = .keyword(words[(to + 1)...].joined(separator: " ")) }
            // radial: shape, extent keyword or explicit size, center (`at <x> <y>`)
            if words.contains("circle") || (size.count == 1 && !words.contains("ellipse")) { o["shape"] = .keyword("circle") }
            if let extent = words.first(where: { ["closest-side", "closest-corner", "farthest-side", "farthest-corner"].contains($0) }) { o["extent"] = .keyword(extent) }
            if !size.isEmpty { o["size"] = .list(size) }
            if let at { o["at"] = position(at) }
        }
        var stops: [NNStyleValue] = []
        for g in args {
            guard let i = g.firstIndex(where: { color($0, current: current) != nil }), let c = color(g[i], current: current) else { continue } // hints are ignored
            // no method: Oklab once a stop is not a legacy sRGB color (CSS Images 4 §3.5, CSS Color 4 §12.1; the
            // converter writes `in oklab` where its authored stops were, as their text here is hex)
            if !method, case .function(let f, _) = g[i], Self.nonLegacyColors.contains(f) { o["space"] = .keyword("oklab") }
            // `calc(100% - 12px)` stays a sum: NNGradient resolves it on the line; conic positions are degrees or %
            let positions = conic ? g.compactMap { t -> NNStyleValue? in
                guard let q = quantity(t) else { return nil }
                return q.percent != 0 ? .percent(q.percent) : .number(q.deg != 0 ? q.deg : q.plain)
            } : g.compactMap(sumLength)
            if positions.isEmpty { stops.append(.list([.color(c), .keyword("auto")])) }
            for p in positions { stops.append(.list([.color(c), p])) } // two positions = two stops
        }
        guard stops.count >= 1 else { return nil }
        o["stops"] = .list(stops)
        return .object(o)
    }

    /// A `<position>` of one or two keywords or lengths (`top`, `right top`, `5% 15%`, `calc(100% - 10px) 80%`) as
    /// [x, y]: percentages, px or %+px sums.
    static func position(_ tokens: [Token]) -> NNStyleValue {
        let keyword: [String: (axis: Int, pct: Double)] = ["left": (0, 0), "right": (0, 100), "top": (1, 0), "bottom": (1, 100), "center": (-1, 50)]
        var xy: [NNStyleValue?] = [nil, nil], free: [NNStyleValue] = []
        for t in tokens.prefix(2) {
            if case .ident(let w) = t, let k = keyword[w] {
                if k.axis >= 0 { xy[k.axis] = .percent(k.pct) } else { free.append(.percent(50)) }
            } else if let l = sumLength(t) { free.append(l) }
        }
        // lengths and `center` fill the axes the keywords left, x first
        for v in free { if xy[0] == nil { xy[0] = v } else if xy[1] == nil { xy[1] = v } }
        return .list([xy[0] ?? .percent(50), xy[1] ?? .percent(50)])
    }
}

// MARK: - Plain properties and animations from runtime templates

extension NNCSSText {
    /// The value of a non-composed property from its substituted template text (a declaration the converter left to
    /// the runtime because it reads vars only the element knows: `transform-origin: var(--transform-origin)`,
    /// `max-height: var(--available-height)`, `transition-duration: calc(var(--drawer-swipe-strength) * .4s)`).
    /// nil: invalid (the property is unset). Main thread only (memoized).
    /// A runtime template's substituted text for an inset, size or margin holding anchor() / anchor-size() (a `var()` in
    /// the value made it `{"$css": …}`), as the converter writes anchor values (styles/anchor.ts anchorText): typed
    /// `attr(name type(…))` as `attr(name)`, white space collapsed; the anchor pass evaluates it (DOM/NNAnchors). Nil for
    /// any other property or text.
    static func anchorTemplate(_ prop: NNProp, _ text: String) -> String? {
        guard text.contains("anchor(") || text.contains("anchor-size("), anchorProps.contains(prop) else { return nil }
        return text.trimmingCharacters(in: .whitespaces)
            .replacingOccurrences(of: #"\battr\(\s*([^\s(),]+)[^()]*(?:\([^()]*\)[^()]*)*\)"#, with: "attr($1)", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"\(\s+"#, with: "(", options: .regularExpression)
            .replacingOccurrences(of: #"\s+\)"#, with: ")", options: .regularExpression)
    }
    private static let anchorProps: Set<NNProp> = [.top, .right, .bottom, .left, .marginTop, .marginRight, .marginBottom, .marginLeft,
                                                   .width, .height, .minWidth, .minHeight, .maxWidth, .maxHeight]

    static func plain(_ prop: NNProp, _ text: String) -> NNStyleValue? {
        if let t = anchorTemplate(prop, text) { return .keyword(t) } // (placed after layout: DOM/NNAnchors)
        let key = "p\(prop.rawValue)|\(text)"
        if let hit = cache[key] { return hit }
        let v = parsePlain(prop, text)
        if let v { cache[key] = v }
        return v
    }

    /// A flex-basis as typed from `text`: nil for a literal below 0 (`-50px`: invalid, Flexbox §7.2; the declaration is
    /// dropped); a math function's is clamped at 0 (CSS Values 4 §10.12). The converter's twin: clampFlexMath, negativeLength.
    static func flexBasis(_ v: NNStyleValue, _ text: String) -> NNStyleValue? {
        let n: Double
        switch v {
        case .number(let x), .percent(let x), .em(let x), .rem(let x), .viewport(let x, _): n = x
        default: return v
        }
        guard n < 0 else { return v }
        guard text.contains("(") else { return nil }
        if case .percent = v { return .percent(0) }
        return .number(0)
    }

    private static func parsePlain(_ prop: NNProp, _ text: String) -> NNStyleValue? {
        guard prop == .flexBasis else { return parseValue(prop, text) }
        return parseValue(prop, text).flatMap { flexBasis($0, text) }
    }

    private static func parseValue(_ prop: NNProp, _ text: String) -> NNStyleValue? {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return nil }
        let groups = tokenize(trimmed)
        guard let first = groups.first, !first.isEmpty else { return nil }
        switch prop {
        case .transformOrigin, .perspectiveOrigin:
            // keywords and lengths; one value centers the other axis; `calc(100% + 4px)` (Base UI's side origin) keeps
            // both parts: NNTransform.length adds them; a transform-origin's third value is its z (a length)
            // (an axis named twice is invalid, `left left`, unless the first was a `center`: `center left`)
            var x: NNStyleValue?, y: NNStyleValue?, z: NNStyleValue?, xCenter = false
            func horizontal(_ v: NNStyleValue) -> Bool {
                if x != nil { guard xCenter, y == nil else { return false }; y = .percent(50) }
                x = v; xCenter = false
                return true
            }
            for t in first {
                switch t {
                case .ident("left"): guard horizontal(.percent(0)) else { return nil }
                case .ident("right"): guard horizontal(.percent(100)) else { return nil }
                case .ident("top"): guard y == nil else { return nil }; y = .percent(0)
                case .ident("bottom"): guard y == nil else { return nil }; y = .percent(100)
                case .ident("center"):
                    if x == nil { x = .percent(50); xCenter = true } else if y == nil { y = .percent(50) } else { return nil }
                default:
                    guard let l = sumLength(t) else { return nil }
                    // a length never follows a lone vertical keyword (`top 100%` is invalid: Transforms 1 §6)
                    if x == nil { guard y == nil else { return nil }; x = l } else if y == nil { y = l } else if prop == .transformOrigin, case .number = l { z = l } else { return nil }
                }
            }
            if let z, z != .number(0) { return .list([x ?? .percent(50), y ?? .percent(50), z]) }
            return .list([x ?? .percent(50), y ?? .percent(50)])
        case .opacity:
            guard let q = first.first.flatMap(quantity) else { return nil }
            let n = q.percent != 0 ? q.percent / 100 : q.plain
            return .number(min(max(n, 0), 1))
        case .transitionDuration, .transitionDelay, .transitionTimingFunction:
            // one value per comma-separated transition: a list when they differ (matched to transition-property by index)
            let items: [NNStyleValue] = groups.compactMap { g in
                guard let t = g.first else { return nil }
                return prop == .transitionTimingFunction ? timingFunction(t) : quantity(t).map { .number($0.sec) }
            }
            guard items.count == groups.count, let one = items.first else { return nil }
            return items.allSatisfy { $0 == one } ? one : .list(items)
        case .touchAction: // Tailwind's `var(--tw-pan-x,) var(--tw-pan-y,) var(--tw-pinch-zoom,)`: the keywords left, as written
            let words = first.compactMap { t -> String? in if case .ident(let k) = t { return k.lowercased() }; return nil }
            return groups.count == 1 && words.count == first.count ? .keyword(words.joined(separator: " ")) : nil
        case .transitionBehavior: // `normal` | `allow-discrete` per transition: one keyword, or a list when they differ
            let items: [NNStyleValue] = groups.compactMap { g in
                if case .ident(let n)? = g.first, g.count == 1, ["normal", "allow-discrete"].contains(n.lowercased()) { return .keyword(n.lowercased()) }
                return nil
            }
            guard items.count == groups.count, let one = items.first else { return nil }
            return items.allSatisfy { $0 == one } ? one : .list(items)
        case .transitionProperty:
            return .list(groups.compactMap { g in
                if case .ident(let n)? = g.first { return .keyword(camel(n)) }
                return nil
            })
        case .aspectRatio: // `16 / 9`, `1.5`, `auto`; `auto 16 / 9` (either order) as the converter's `[auto, r]` (NNAutoRatio)
            let auto = first.contains(.ident("auto")), ratio = first.filter { $0 != .ident("auto") }
            if auto && ratio.isEmpty { return .keyword("auto") }
            guard case .number? = ratio.first, let q = evaluate(ratio) else { return auto ? nil : first.first.flatMap(keyword) }
            guard q.plain > 0, q.plain.isFinite else { return .keyword("auto") } // degenerate (`1 / 0`): auto
            return auto ? .list([.keyword("auto"), .number(q.plain)]) : .number(q.plain)
        case .gridTemplateColumns, .gridTemplateRows:
            if first.count == 1, case .ident(let k) = first[0], k == "none" || k == "subgrid" { return k == "none" ? .list([]) : .keyword(k) }
            return gridTracks(tokenize(namedLines(trimmed)).first ?? []).map(NNStyleValue.list)
        case .gridAutoColumns, .gridAutoRows:
            if first == [.ident("auto")] { return .list([]) } // the initial value, as the converter leaves it
            if first.contains(where: { if case .function("repeat", _) = $0 { return true }; return false }) { return nil } // <track-size>+ (Chrome)
            return gridTracks(first).map(NNStyleValue.list)
        case .outlineWidth, .borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth: // <line-width> keywords
            if first.count == 1, case .ident(let k) = first[0], let w = ["thin": 1.0, "medium": 3, "thick": 5][k] { return .number(w) }
            return first.count == 1 ? sumLength(first[0]) : nil
        case .textIndent: // a calc() of one kind folded (`calc(30% + 20%)`); a %/px sum keeps both parts
            return first.count == 1 ? sumLength(first[0]) : nil
        case .fontStyle: // `oblique <angle>` is oblique (the angle is not drawn: the converter's)
            if case .ident("oblique")? = first.first { return .keyword("oblique") }
            return first.count == 1 ? keyword(first[0]) : nil
        case .quotes: // pairs of strings, as written (the table's: NNStyleValue.decode); `auto` | `none`
            if first.count == 1, case .ident(let k) = first[0] { return .keyword(k) }
            let strings = first.compactMap { t -> String? in if case .string(let s) = t { return s }; return nil }
            guard strings.count == first.count, !strings.isEmpty, strings.count % 2 == 0 else { return nil }
            return .list(strings.map { NNStyleValue.keyword($0) })
        case .gridColumnStart, .gridColumnEnd, .gridRowStart, .gridRowEnd:
            return gridLine(trimmed)
        case .gridTemplateAreas:
            if first == [.ident("none")] { return .list([]) }
            return gridAreas(first).map(NNStyleValue.list)
        case .alignItems, .alignContent, .alignSelf, .justifyContent, .justifyItems, .justifySelf:
            // as the converter types them: start/end → flex-start/flex-end, a content distribution's normal → stretch (the
            // items' and selves' `normal` kept: a grid's replaced items start under it), `first baseline` → baseline;
            // flow-start/flow-end (the start and end of the flex flow, reversed directions included: Chrome 157) → flex-start/flex-end
            guard let k = first.compactMap({ t -> String? in if case .ident(let k) = t, k != "safe", k != "unsafe", k != "first", k != "last" { return k }; return nil }).first
            else { return nil }
            // `last baseline`: its fallback alignment, safe end (CSS Align 3 §4.2), as the converter types it
            if k == "baseline", first.contains(.ident("last")) { return .keyword("flex-end") }
            let v: String
            switch k {
            case "start" where prop == .justifyContent, "end" where prop == .justifyContent: v = k // the writing mode's (NNYoga.flexJustify)
            case "start", "self-start", "flow-start": v = "flex-start"
            case "end", "self-end", "flow-end": v = "flex-end"
            case "normal" where prop == .alignContent || prop == .justifyContent: v = "stretch"
            default: v = k
            }
            // `safe center` / `safe flex-end` as the converter keeps them (NNYoga.apply's safe mask); a safe start is start
            return .keyword(first.contains(.ident("safe")) && v != "flex-start" && v != "start" ? "safe " + v : v)
        case .fontSize:
            if first.count == 1, case .ident(let k) = first[0] {
                if k == "larger" { return .em(1.2) }
                if k == "smaller" { return .em(0.8333) }
                if let px = absoluteFontSizes[k] { return .number(px) }
                return .keyword(k)
            }
            // calc()/min()/max()/clamp() with font-relative units (Radix Themes' `calc(var(--scale) * 1em)`): computed in the
            // parent's font by the resolver's font-size step (NNEnvLength), as a converter-left one
            if first.count == 1, case .function(let name, _) = first[0], name == "calc" || name == "min" || name == "max" || name == "clamp",
               NNEnvLength.hasRelativeLength(trimmed) { return .keyword(trimmed) }
            return first.first.flatMap(length).map(pxPart)
        case .borderTopStyle, .borderRightStyle, .borderBottomStyle, .borderLeftStyle:
            return first.first.flatMap(keyword)
        case .animationName, .animationDuration, .animationDelay, .animationTimingFunction, .animationIterationCount,
             .animationDirection, .animationFillMode, .animationPlayState:
            // one entry per comma-separated animation, as the table's lists
            let items: [NNStyleValue] = groups.compactMap { g in
                guard let t = g.first else { return nil }
                switch prop {
                case .animationDuration, .animationDelay: return quantity(t).map { .number($0.sec) }
                case .animationTimingFunction: return timingFunction(t)
                case .animationIterationCount:
                    if case .number(let n, "") = t { return .number(n) }
                    return keyword(t)
                default:
                    if case .string(let s) = t { return .keyword(s) }
                    if prop == .animationName, case .ident(let k) = t { return .keyword(asWritten(k, trimmed)) } // names keep their case
                    return keyword(t)
                }
            }
            return items.count == groups.count ? .list(items) : nil
        case .animationTimeline, .animationRangeStart, .animationRangeEnd:
            // scroll-driven animations, one entry per animation (DOM/NNAnimations' scroll timelines; the converter's)
            let items: [NNStyleValue] = groups.compactMap { g in
                if prop != .animationTimeline { return rangeEdge(g, end: prop == .animationRangeEnd) }
                guard g.count == 1 else { return nil }
                if case .ident(let k) = g[0], k == "auto" || k == "none" || k.hasPrefix("--") { return .keyword(k.hasPrefix("--") ? asWritten(k, trimmed) : k) }
                if case .function("view", let args) = g[0], args.count <= 1 { // `view(<axis> <inset>{1,2})`
                    var axis = "block", insets: [NNStyleValue] = []
                    for t in args.first ?? [] {
                        if case .ident(let k) = t, ["block", "inline", "x", "y"].contains(k) { axis = k }
                        else if let v = inset(t) { insets.append(v) } else { return nil }
                    }
                    guard insets.count <= 2 else { return nil }
                    let a = insets.first ?? .keyword("auto")
                    return .list([.keyword("view"), .keyword(axis), a, insets.count > 1 ? insets[1] : a])
                }
                guard case .function("scroll", let args) = g[0], args.count <= 1 else { return nil }
                var scroller = "nearest", axis = "block"
                let words = args.first ?? []
                for case .ident(let k) in words {
                    if ["nearest", "root", "self"].contains(k) { scroller = k } else if ["block", "inline", "x", "y"].contains(k) { axis = k } else { return nil }
                }
                return words.count <= 2 ? .list([.keyword("scroll"), .keyword(scroller), .keyword(axis)]) : nil
            }
            return items.count == groups.count ? .list(items) : nil
        case .scrollTimelineName, .scrollTimelineAxis, .viewTimelineName, .viewTimelineAxis:
            guard first.count == 1, case .ident(let k) = first[0] else { return nil }
            if prop == .scrollTimelineName || prop == .viewTimelineName { return k == "none" || k.hasPrefix("--") ? .keyword(asWritten(k, trimmed)) : nil }
            return ["block", "inline", "x", "y"].contains(k) ? .keyword(k) : nil
        case .viewTimelineInset: // `auto | <length-percentage>`, once or twice (start, end)
            let v = first.compactMap(inset)
            guard groups.count == 1, v.count == first.count, (1...2).contains(v.count) else { return nil }
            return .list([v[0], v.count > 1 ? v[1] : v[0]])
        case .timelineScope: // `none | all | <dashed-ident>#`
            if groups.count == 1, first.count == 1, case .ident(let k) = first[0], k == "none" || k == "all" { return .keyword(k) }
            let names: [NNStyleValue] = groups.compactMap { g in
                guard g.count == 1, case .ident(let k) = g[0], k.hasPrefix("--") else { return nil }
                return .keyword(asWritten(k, trimmed))
            }
            return names.count == groups.count ? .list(names) : nil
        case .zIndex, .flexGrow, .flexShrink, .fontWeight, .order:
            guard let q = first.first.flatMap(quantity) else { return first.first.flatMap(keyword) }
            if case .number = first[0] { // a literal (a math function clamps and rounds instead, CSS Values 4 §10.9, §10.12)
                if (prop == .flexGrow || prop == .flexShrink) && q.plain < 0 { return nil } // invalid (Flexbox §7.3)
                // an <integer> has digits and a sign only (`1.5`, `1e1`, `5px` are invalid, CSS Values 4 §5.2)
                if prop == .zIndex || prop == .order, !trimmed.utf8.allSatisfy({ ($0 >= 48 && $0 <= 57) || $0 == 43 || $0 == 45 }) { return nil }
            }
            if prop == .flexGrow || prop == .flexShrink { return .number(max(0, q.plain)) }
            // an <integer> calc() rounds to the nearest integer, halves up (CSS Values 4 §10.9)
            return .number(prop == .zIndex || prop == .order ? (q.plain + 0.5).rounded(.down) : q.plain)
        case .tabSize: // a count of spaces (a multiplier) or a non-negative length
            guard first.count == 1, let q = quantity(first[0]) else { return first.first.flatMap(keyword) }
            if case .number(_, let unit) = first[0], unit.isEmpty { return q.plain >= 0 ? .multiplier(q.plain) : nil }
            return q.px >= 0 && q.percent == 0 ? .number(q.px) : nil
        case .lineHeight:
            // a unitless line height is a multiplier (Tailwind 4's `var(--tw-leading, calc(1.25 / 0.875))`)
            guard first.count == 1, let q = quantity(first[0]) else { return first.first.flatMap(keyword) }
            if q.px == 0 && q.percent == 0, case .number(_, let unit) = first[0], unit == "em" { return .em(q.plain) }
            return q.percent != 0 ? .percent(q.percent) : q.px != 0 ? .number(q.px) : .multiplier(q.plain)
        case .content:
            return content(groups)
        case .objectPosition: // a <position> (CSS Images 3 §5.5): background-position's, without its 3-value form
            return first.count == 3 || first.count > 4 ? nil : backgroundPosition(first)
        case .backgroundSize, .backgroundPosition, .backgroundRepeat, .backgroundClip, .backgroundOrigin, .maskSize, .maskPosition, .maskRepeat,
             .maskOrigin, .maskClip, .backgroundAttachment:
            return backgroundLayers(prop, groups)
        case .listStyleType: // a counter style name, or a string marker JSON-quoted as the converter writes it (`var(--marker)`)
            guard first.count == 1 else { return nil }
            if case .string(let text) = first[0] { return .keyword(jsonQuoted(text)) }
            if case .ident(let k) = first[0] { return .keyword(k) }
            return nil
        case .strokeDasharray, .clipPath, .mask, .markerStart, .markerMid, .markerEnd, .paintOrder:
            return .keyword(trimmed) // dash lengths as written ("6 5"), split by NNSVG against the viewport; `url(#id)`; keywords
        default:
            if first.count == 1, case .ident(let k) = first[0] { return .keyword(k) }
            if first.count == 1, case .number(let v, let unit) = first[0] {
                switch unit {
                case "px", "": return .number(v)
                case "%": return .percent(v)
                case "rem": return .rem(v)
                case _ where absoluteUnits[unit] != nil: return .number(v * absoluteUnits[unit]!)
                case "em": return .em(v)
                case "vh", "dvh", "svh", "lvh": return .viewport(v, height: true)
                case "vw", "dvw", "svw", "lvw": return .viewport(v, height: false)
                default: return nil
                }
            }
            // calc()/min()/max()/clamp() with font-relative units (a template's em custom property: shadcn/typeset's
            // `calc(var(--typeset-flow) * 1.4)` with `--typeset-flow: 1.25em`): `quantity` has no font, so the runtime
            // length step computes it in the element's font (NNEnvLength), as a converter-left `calc(2ch + 4px)`
            if first.count == 1, case .function(let name, _) = first[0], name == "calc" || name == "min" || name == "max" || name == "clamp",
               NNEnvLength.hasRelativeLength(trimmed) { return .keyword(trimmed) }
            // `calc-size(auto, size)` (CSS Values 5 §7) lays out as its basis keyword; keyframes keep it interpolable
            // (NNLayoutAnimations)
            if first.count == 1, case .function("calc-size", let args) = first[0], NNProp.boxLengths.contains(prop), args.count == 2,
               case .ident(let k)? = args[0].first, ["auto", "fit-content", "min-content", "max-content"].contains(k),
               args[1] == [.ident("size")] { return .keyword(k) }
            // With var() the comparison reaches us as text. As for translate(), the percentage
            // basis is known only at layout. Keep the operands until then.
            if NNProp.boxLengths.contains(prop) { return first.first.flatMap(translation) }
            // a %/px sum: Yoga lengths keep both parts (NNYoga resolves them against the containing block), and
            // vertical-align's (of the line height: NNLineBox.align); elsewhere, where no box size is known, its px part
            return first.first.flatMap(length).map { NNProp.percentLengths.contains(prop) || prop == .verticalAlign ? $0 : pxPart($0) }
        }
    }

    /// `content` from template text (Tailwind's `content: var(--tw-content)`), in the converter's shapes (props.ts
    /// contentValue): `none`/`normal`, one string JSON-quoted, or a list of parts (strings, `[attr, name]`,
    /// `[counter, name, style]`, `[counters, name, separator, style]`, open-/close-quote). nil: invalid.
    static func content(_ groups: [[Token]]) -> NNStyleValue? {
        guard groups.count == 1, let tokens = groups.first, !tokens.isEmpty else { return nil }
        if tokens.count == 1, case .ident(let k) = tokens[0], k == "none" || k == "normal" { return .keyword(k) }
        var parts: [NNStyleValue] = []
        for t in tokens {
            switch t {
            case .string(let text): parts.append(.keyword(jsonQuoted(text)))
            case .op("/"): return parts.isEmpty ? nil : parts.count == 1 && parts[0].keyword?.hasPrefix("\"") == true ? parts[0] : .list(parts)
            case .ident(let k) where ["open-quote", "close-quote", "no-open-quote", "no-close-quote"].contains(k): parts.append(.keyword(k))
            case .function("url", let args): // an image (props.ts contentValue)
                guard case .string(let u)? = args.first?.first else { return nil }
                parts.append(.list([.keyword("url"), .keyword(u)]))
            case .function(let name, let args) where name == "image-set" || name == "-webkit-image-set":
                guard let u = args.lazy.compactMap({ g -> String? in
                    switch g.first { case .string(let u)?: return u; case .function("url", let a)?: if case .string(let u)? = a.first?.first { return u }; return nil; default: return nil }
                }).first else { return nil }
                parts.append(.list([.keyword("url"), .keyword(u)]))
            case .function(let name, let args) where name == "attr" || name == "counter" || name == "counters":
                let words: [String] = args.compactMap { g in
                    switch g.first { case .ident(let w)?: return w; case .string(let w)?: return w; default: return nil }
                }
                if name == "attr", let n = words.first {
                    // `attr(name, "fallback")`: an untyped attr()'s fallback string, JSON-quoted (props.ts contentValue)
                    if args.count == 2, args[0].count == 1, args[1].count == 1, case .string(let fb) = args[1][0] {
                        parts.append(.list([.keyword("attr"), .keyword(n), .keyword(jsonQuoted(fb))]))
                    } else { parts.append(.list([.keyword("attr"), .keyword(n)])) }
                }
                else if name == "counter", let n = words.first { parts.append(.list([.keyword("counter"), .keyword(n), .keyword(words.count > 1 ? words[1] : "decimal")])) }
                else if name == "counters", words.count >= 2 {
                    parts.append(.list([.keyword("counters"), .keyword(words[0]), .keyword(jsonQuoted(words[1])), .keyword(words.count > 2 ? words[2] : "decimal")]))
                } else { return nil }
            default: return nil
            }
        }
        return parts.count == 1 && parts[0].keyword?.hasPrefix("\"") == true ? parts[0] : .list(parts)
    }

    /// Font sizes of the absolute keywords (CSS Fonts 4 §2.5, as the converter's table).
    private static let absoluteFontSizes: [String: Double] = ["xx-small": 9, "x-small": 10, "small": 13, "medium": 16, "large": 18,
                                                              "x-large": 24, "xx-large": 32, "xxx-large": 48]

    /// `[a b]` line names as a `names("a b")` token (the tokenizer keeps strings' case; custom idents are case-sensitive).
    static func namedLines(_ text: String) -> String {
        text.replacingOccurrences(of: #"\[([^\]]*)\]"#, with: " names(\"$1\") ", options: .regularExpression)
    }

    /// `grid-template-areas`' rows (Grid §7.3) as the table holds them (props.ts gridAreas): one string per row, its cells
    /// separated by one space (`.`… an empty cell). nil: not strings.
    static func gridAreas(_ tokens: [Token]) -> [NNStyleValue]? {
        var rows: [NNStyleValue] = []
        for t in tokens {
            guard case .string(let row) = t else { return nil }
            let cells = row.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" }).map { $0.allSatisfy { $0 == "." } ? "." : String($0) }
            guard !cells.isEmpty else { return nil }
            rows.append(.keyword(cells.joined(separator: " ")))
        }
        return rows
    }

    /// `grid-template`'s areas form (Grid §7.4): `[<line-names>? <string> <track-size>? <line-names>?]+` → the row track
    /// list (names and sizes, `auto` where a row has none) and the areas; nil: not that form.
    static func gridTemplateAreasForm(_ rows: String) -> (tracks: NNStyleValue, areas: NNStyleValue)? {
        let tokens = tokenize(namedLines(rows)).first ?? []
        var list: [Token] = [], strings: [Token] = [], sized = true
        for t in tokens {
            switch t {
            case .string: if !sized { list.append(.ident("auto")) }; strings.append(t); sized = false
            case .function("names", _): if !sized { list.append(.ident("auto")); sized = true }; list.append(t)
            default: guard !sized else { return nil }; list.append(t); sized = true
            }
        }
        if !sized { list.append(.ident("auto")) }
        guard !strings.isEmpty, let tracks = gridTracks(list), let areas = gridAreas(strings) else { return nil }
        return (.list(tracks), .list(areas))
    }

    /// A grid track list as the table holds it (props.ts gridTracks): px lengths, `"1fr"`, `"auto"`, `"min-content"`,
    /// `{min, max}` for minmax(), `{fitContent}` for fit-content(), integer repeat() expanded, `{repeat: "auto-fill", tracks}`,
    /// `{names}` for the line names before a track (`names("a b")` tokens, NNCSSText.namedLines). nil: invalid.
    /// A repeat() count's cap: the grid engine's track limit (nn_grid MAX_GRID_TRACKS, Grid §7.2.3.1 lets UAs clamp; an
    /// expanded `repeat(1e20, 1fr)` trapped / ran Android out of memory). Kotlin: NNCSSText.MAX_GRID_TRACKS.
    static let maxGridTracks = 10000
    private static func gridTracks(_ tokens: [Token]) -> [NNStyleValue]? {
        func track(_ t: Token) -> NNStyleValue? {
            switch t {
            case .number(let v, "fr"): return .keyword("\(v.wholeText)fr")
            case .number(let v, "em"): return .em(v) // of the grid's font size, as the table's
            case .number(let v, "rem"): return .rem(v)
            case .ident(let k) where k == "auto" || k == "min-content" || k == "max-content": return .keyword(k)
            case .function("minmax", let args) where args.count == 2:
                guard let lo = args[0].first.flatMap(track), let hi = args[1].first.flatMap(track) else { return nil }
                return .object(["min": lo, "max": hi])
            case .function("fit-content", let args):
                guard let l = args.first?.first.flatMap(length) else { return nil }
                return .object(["fitContent": l])
            default:
                guard let l = length(t), l.list == nil else { return nil }
                return l
            }
        }
        // line names: one entry per line, adjacent groups merged, each name once
        func merge(_ out: inout [NNStyleValue], _ names: [NNStyleValue]) {
            guard !names.isEmpty else { return }
            var have: [NNStyleValue] = []
            if case .object(let o)? = out.last, let last = o["names"]?.list { have = last; out.removeLast() }
            for n in names where !have.contains(n) { have.append(n) }
            out.append(.object(["names": .list(have)]))
        }
        func named(_ out: inout [NNStyleValue], _ t: Token) -> Bool {
            guard case .function("names", let args) = t else { return false }
            if case .string(let text)? = args.first?.first {
                merge(&out, text.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" }).map { .keyword(String($0)) })
            }
            return true
        }
        var out: [NNStyleValue] = []
        for t in tokens {
            if named(&out, t) { continue }
            if case .function("repeat", let args) = t, args.count >= 2 {
                var one: [NNStyleValue] = []
                for r in args.dropFirst().flatMap({ $0 }) {
                    if named(&one, r) { continue }
                    guard let v = track(r) else { return nil }
                    one.append(v)
                }
                switch args[0].first {
                case .number(let n, "")?:
                    for _ in 0..<min(max(n.saturatingInt, 0), maxGridTracks) {
                        for v in one { if case .object(let o) = v, let names = o["names"]?.list { merge(&out, names) } else { out.append(v) } }
                    }
                case .ident(let k)? where k == "auto-fill" || k == "auto-fit": out.append(.object(["repeat": .keyword(k), "tracks": .list(one)]))
                default: return nil
                }
                continue
            }
            guard let v = track(t) else { return nil }
            out.append(v)
        }
        return out
    }

    /// A grid line as the table types it (props.ts gridLine, Grid §8.3): an integer, `{span: n}`, `auto`, or a named line
    /// `{name}`, `{name, index}`, `{span, name}` (in any order: `span 2 a`, `a 2`). Names keep their case.
    static func gridLine(_ text: String) -> NNStyleValue {
        var span = false, index: Double?, name: String?
        for w in text.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" }).map(String.init) {
            if w.lowercased() == "span" { span = true }
            else if let n = Double(w), n.isFinite, n == n.rounded() { index = n }
            else if w.lowercased() != "auto" { name = w }
        }
        if span { return name.map { .object(["span": .number(max(index ?? 1, 1)), "name": .keyword($0)]) } ?? .object(["span": .number(index ?? 1)]) }
        if let name { return index.map { .object(["name": .keyword(name), "index": .number($0)]) } ?? .object(["name": .keyword(name)]) }
        return index.map(NNStyleValue.number) ?? .keyword("auto")
    }

    /// `grid-area` / `grid-row` / `grid-column` text as its 1 to `most` lines (`/`-separated), nil unless each is a valid
    /// `<grid-line>` (Grid §8.3): `auto`, a custom ident, an integer other than 0 with an optional ident, `span` first or
    /// last with a positive integer and / or an ident. Chrome 157 drops the whole declaration otherwise (`'1 / 1'` quoted,
    /// five parts, `0`, `1.5`, `2px`, `span 0`, `1 2`, `1 / / 2`: all its lines auto).
    static func gridLines(_ text: String, most: Int) -> [NNStyleValue]? {
        let parts = text.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard parts.count <= most, parts.allSatisfy(validGridLine) else { return nil }
        return parts.map(gridLine)
    }

    private static func validGridLine(_ text: String) -> Bool {
        let words = text.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" }).map { $0.lowercased() }
        if words == ["auto"] { return true }
        guard !words.isEmpty, words.count <= 3 else { return false }
        var span: Int?, ints: [Int] = [], idents = 0
        for (i, w) in words.enumerated() {
            if w == "span" { guard span == nil else { return false }; span = i }
            else if let n = Int(w) ?? (w.hasSuffix(".0") ? Int(w.dropLast(2)) : nil) { ints.append(n) } // (a style number: "2.0")
            else if customIdent(w) { idents += 1 }
            else { return false }
        }
        guard ints.count <= 1, idents <= 1, ints.first != 0 else { return false }
        guard let s = span else { return !ints.isEmpty || idents == 1 }
        return (s == 0 || s == words.count - 1) && words.count > 1 && (ints.first ?? 1) > 0
    }

    /// A `<custom-ident>` (Values 4 §4.2, lowercased): an ident, not a CSS-wide keyword nor `auto` / `span`.
    private static func customIdent(_ w: String) -> Bool {
        let wide: Set<String> = ["auto", "span", "inherit", "initial", "unset", "default", "revert", "revert-layer"]
        guard let first = w.first, !wide.contains(w) else { return false }
        let start: (Character) -> Bool = { $0.isLetter || $0 == "_" || !$0.isASCII }
        let body = w.dropFirst(first == "-" ? 1 : 0)
        guard let lead = body.first, start(lead) || (first == "-" && lead == "-") else { return false }
        return w.allSatisfy { start($0) || $0.isNumber || $0 == "-" }
    }

    /// A `calc(% + px)` sum approximated by its px part (where a box size is not known).
    private static func pxPart(_ v: NNStyleValue) -> NNStyleValue {
        if case .list(let parts) = v, parts.count == 2, case .number = parts[1] { return parts[1] }
        return v
    }

    /// A length that may be a sum of a percentage and px (`calc(100% + 4px)`): `.list([.percent, .number])`.
    private static func sumLength(_ t: Token) -> NNStyleValue? {
        guard let q = quantity(t) else { return nil }
        if q.percent != 0 && q.px != 0 { return .list([.percent(q.percent), .number(q.px)]) }
        if q.percent != 0 { return .percent(q.percent) }
        return .number(q.px != 0 ? q.px : q.plain)
    }

    private static func keyword(_ t: Token) -> NNStyleValue? {
        if case .ident(let k) = t { return .keyword(k) }
        return nil
    }

    /// An identifier as `text` writes it (the tokens are lowercased; names such as keyframes are case-sensitive).
    static func asWritten(_ k: String, _ text: String) -> String {
        var word = ""
        for c in text + " " {
            if c.isLetter || c.isNumber || c == "-" || c == "_" || !c.isASCII { word.append(c); continue }
            if word.lowercased() == k { return word }
            word = ""
        }
        return k
    }

    /// A property name in camelCase (`stroke-width` → `strokeWidth`; NNInlineStyle and NNSVG too).
    static func camel(_ s: String) -> String {
        var out = "", upper = false
        for c in s {
            if c == "-" { upper = !out.isEmpty; continue }
            out.append(upper ? Character(c.uppercased()) : c)
            upper = false
        }
        return out
    }

    /// An easing as the converter types it: keyword, `[x1, y1, x2, y2]`, `["steps", n, position]` or `["linear", y0, x0,
    /// …]` (every input given: the compiler's linearEasing).
    static func timingFunction(_ t: Token) -> NNStyleValue? {
        switch t {
        case .ident("step-start"): return .list([.keyword("steps"), .number(1), .keyword("start")]) // as the converter (Easing 1 §4)
        case .ident("step-end"): return .list([.keyword("steps"), .number(1), .keyword("end")])
        case .ident(let k): return .keyword(k)
        case .function("cubic-bezier", let args):
            let n = args.flatMap { $0 }.compactMap { t -> Double? in if case .number(let v, "") = t { return v }; return nil }
            return n.count == 4 ? .list(n.map(NNStyleValue.number)) : nil
        case .function("steps", let args):
            guard case .number(let count, "")? = args.first?.first else { return nil }
            var position = "end"
            if case .ident(let p)? = args.dropFirst().first?.first { position = p }
            return .list([.keyword("steps"), .number(count), .keyword(position)])
        case .function("linear", let args): return linearEasing(args)
        default: return nil
        }
    }

    /// `linear(<stops>)` → `["linear", y0, x0, y1, x1, …]`: the first input 0, the last at least the largest before it,
    /// inputs never decreasing, runs without one spaced evenly between their neighbours; a stop with two percentages is
    /// two points (CSS Easing 2 §2.1; the compiler's linearEasing). nil: invalid.
    private static func linearEasing(_ args: [[Token]]) -> NNStyleValue? {
        var ys: [Double] = [], xs: [Double?] = []
        for g in args {
            guard case .number(let y, "")? = g.first, g.count <= 3 else { return nil }
            if g.count == 1 { ys.append(y); xs.append(nil) }
            for t in g.dropFirst() {
                guard case .number(let x, "%") = t else { return nil }
                ys.append(y); xs.append(x / 100)
            }
        }
        let n = ys.count
        guard n >= 2 else { return nil }
        if xs[0] == nil { xs[0] = 0 }
        if xs[n - 1] == nil { xs[n - 1] = max(1, xs.compactMap { $0 }.max() ?? 1) }
        var largest = -Double.infinity
        for i in 0..<n { if let x = xs[i] { xs[i] = max(x, largest); largest = max(x, largest) } }
        var i = 1
        while i < n {
            guard xs[i] == nil else { i += 1; continue }
            var j = i
            while xs[j] == nil { j += 1 }
            let a = xs[i - 1]!, b = xs[j]!
            for k in i..<j { xs[k] = a + (b - a) * Double(k - i + 1) / Double(j - i + 1) }
            i = j
        }
        func r(_ v: Double) -> Double { (v * 10000).rounded() / 10000 }
        var out: [NNStyleValue] = [.keyword("linear")]
        for k in 0..<n { out.append(.number(r(ys[k]))); out.append(.number(r(xs[k]!))) }
        return .list(out)
    }

    /// The `animation` shorthand → its eight longhands, one list entry per comma-separated animation (CSS Animations
    /// §3.10: the first time is the duration, the second the delay; a keyword goes to the first longhand it is valid
    /// for that is not set yet, and only then to the name). nil: invalid.
    static func animation(_ text: String) -> [NNProp: NNStyleValue]? {
        let key = "animation|\(text)"
        if let hit = cache[key] {
            guard case .object(let o) = hit else { return nil }
            var out: [NNProp: NNStyleValue] = [:]
            for (k, v) in o { if let p = NNProp.byName[k]?.first { out[p] = v } }
            return out
        }
        let groups = tokenize(text.trimmingCharacters(in: .whitespaces))
        guard !groups.isEmpty, let lists = parseAnimations(groups, text) else { cache[key] = .keyword("invalid"); return nil }
        var named: [String: NNStyleValue] = [:]
        for (p, v) in lists { named[p.name] = v }
        cache[key] = .object(named)
        return lists
    }

    private static func parseAnimations(_ groups: [[Token]], _ text: String) -> [NNProp: NNStyleValue]? {
        var lists: [NNProp: [NNStyleValue]] = [:]
        let directions: Set<String> = ["normal", "reverse", "alternate", "alternate-reverse"]
        let fills: Set<String> = ["none", "forwards", "backwards", "both"]
        let easings: Set<String> = ["ease", "linear", "ease-in", "ease-out", "ease-in-out", "step-start", "step-end"]
        for g in groups {
            var name: String?, duration: Double?, delay: Double?, timing: NNStyleValue?, count: NNStyleValue?
            var direction: String?, fill: String?, play: String?
            for t in g {
                switch t {
                case .number(let v, let unit) where unit == "s" || unit == "ms":
                    let sec = unit == "ms" ? v / 1000 : v
                    if duration == nil { duration = sec } else { delay = sec }
                case .number(let v, ""): count = .number(v)
                case .function("calc", _):
                    guard let q = quantity(t) else { return nil }
                    if q.sec != 0 || q.plain == 0 { if duration == nil { duration = q.sec } else { delay = q.sec } } else { count = .number(q.plain) }
                case .function("cubic-bezier", _), .function("steps", _), .function("linear", _):
                    guard let f = timingFunction(t) else { return nil }
                    timing = f
                case .ident(let k):
                    if easings.contains(k), timing == nil { timing = timingFunction(t) }
                    else if k == "infinite", count == nil { count = .keyword(k) }
                    else if directions.contains(k), direction == nil { direction = k }
                    else if fills.contains(k), fill == nil { fill = k }
                    else if k == "running" || k == "paused", play == nil { play = k }
                    else if name == nil { name = asWritten(k, text) }
                    else { return nil }
                default: return nil
                }
            }
            lists[.animationName, default: []].append(.keyword(name ?? "none"))
            lists[.animationDuration, default: []].append(.number(duration ?? 0))
            lists[.animationDelay, default: []].append(.number(delay ?? 0))
            lists[.animationTimingFunction, default: []].append(timing ?? .keyword("ease"))
            lists[.animationIterationCount, default: []].append(count ?? .number(1))
            lists[.animationDirection, default: []].append(.keyword(direction ?? "normal"))
            lists[.animationFillMode, default: []].append(.keyword(fill ?? "none"))
            lists[.animationPlayState, default: []].append(.keyword(play ?? "running"))
            lists[.animationTimeline, default: []].append(.keyword("auto")) // the shorthand resets it (CSS Animations 2)
        }
        return lists.mapValues(NNStyleValue.list)
    }
}

// MARK: - Shorthands finished at runtime

extension NNCSSText {
    /// Shorthands the converter leaves to the runtime when they read vars only the element knows (`background:
    /// var(--button-bg)`, `border: 1px solid var(--x)`, an inline `background: repeating-linear-gradient(… var(--y) …)`),
    /// and the longhands each one sets. Each longhand holds `shorthandTemplate(key, text)`; the resolver substitutes the
    /// text once and expands it (`shorthand`).
    static let shorthandTargets: [String: [NNProp]] = {
        var m: [String: [NNProp]] = [
            "background": [.backgroundColor, .backgroundImage, .backgroundSize, .backgroundPosition, .backgroundRepeat, .backgroundClip, .backgroundOrigin,
                           .backgroundAttachment],
            "outline": [.outlineWidth, .outlineStyle, .outlineColor],
            "flex": [.flexGrow, .flexShrink, .flexBasis],
            "gridColumn": [.gridColumnStart, .gridColumnEnd],
            "gridRow": [.gridRowStart, .gridRowEnd],
            // Radix Themes' `grid-area: var(--grid-area)`, Tailwind's `border-spacing: var(--tw-border-spacing-x) var(--tw-border-spacing-y)`
            "gridArea": [.gridRowStart, .gridColumnStart, .gridRowEnd, .gridColumnEnd],
            "borderSpacing": [.borderSpacingX, .borderSpacingY],
            "transition": [.transitionProperty, .transitionDuration, .transitionTimingFunction, .transitionDelay, .transitionBehavior],
            // (a longhand's template, `animation-delay: 0s, calc(var(--d) + 5s)`, is its own list: NNStyleResolver)
            "animation": NNStyleResolver.animationProps,
            "font": [.fontStyle, .fontWeight, .fontSize, .lineHeight, .fontFamily, .fontVariantLigatures, .fontVariantCaps, .fontVariantNumeric,
                     .fontVariantEastAsian, .fontVariantPosition, .fontKerning],
            "textDecoration": [.textDecorationLine, .textDecorationStyle, .textDecorationColor, .textDecorationThickness],
        ]
        for (key, sides) in borderShorthands {
            m[key] = sides.flatMap { side in ["Width", "Style", "Color"].map { NNProp.byName0Swift("border\(side)\($0)") } }
        }
        return m
    }()

    /// `border`, its sides and its logical sides (left-to-right) → the physical sides they set.
    static let borderShorthands: [String: [String]] = [
        "border": ["Top", "Right", "Bottom", "Left"], "borderTop": ["Top"], "borderRight": ["Right"], "borderBottom": ["Bottom"],
        "borderLeft": ["Left"], "borderInline": ["Left", "Right"], "borderBlock": ["Top", "Bottom"], "borderInlineStart": ["Left"],
        "borderInlineEnd": ["Right"], "borderBlockStart": ["Top"], "borderBlockEnd": ["Bottom"],
    ]

    private static let marker: Character = "\u{0}"

    /// The template text a longhand of shorthand `key` holds.
    static func shorthandTemplate(_ key: String, _ text: String) -> String { "\(marker)\(key)\(marker)\(text)" }

    /// (shorthand key, its text) of a longhand's template, nil for an ordinary template.
    static func shorthandParts(_ template: String) -> (key: String, text: String)? {
        guard template.first == marker, let end = template.dropFirst().firstIndex(of: marker) else { return nil }
        return (String(template[template.index(after: template.startIndex)..<end]), String(template[template.index(after: end)...]))
    }

    /// A shorthand's substituted text → the values of its longhands (unset ones at their initial values); nil: invalid.
    /// `fonts`: the table's faces, the families `font` may name.
    static func shorthand(_ key: String, _ text: String, fonts: [String: [NNFontFace]] = [:]) -> [NNProp: NNStyleValue]? {
        let cacheKey = "s\(key)|\(fonts.isEmpty ? "" : fonts.keys.sorted().joined(separator: ","))|\(text)"
        if let hit = cache[cacheKey] {
            guard case .object(let o) = hit else { return nil }
            return o.reduce(into: [:]) { out, kv in if let p = NNProp.byName[kv.key]?.first { out[p] = kv.value } }
        }
        var out: [NNProp: NNStyleValue]?
        switch key {
        case "background": out = background(text)
        case "flex", "transition", "gridColumn", "gridRow", "gridArea", "borderSpacing", "font", "textDecoration":
            let decls = NNInlineStyle.decls(key: key, raw: text, fonts: fonts)
            if !decls.isEmpty { out = decls.reduce(into: [:]) { $0[$1.prop] = $1.value } }
        default:
            if let sides = borderShorthands[key] {
                out = NNInlineStyle.border(text, sides: sides).reduce(into: [:]) { $0[$1.prop] = $1.value }
            } else if key == "outline" {
                out = [:]
                // `auto` is an outline style only (the focus ring), not a border one: taken out before the border parse
                let words = text.split(separator: " ").map(String.init)
                let auto = words.contains { $0.lowercased() == "auto" }
                for d in NNInlineStyle.border(auto ? words.filter { $0.lowercased() != "auto" }.joined(separator: " ") : text, sides: ["Top"]) {
                    let p: NNProp = d.prop == .borderTopStyle ? .outlineStyle : d.prop == .borderTopWidth ? .outlineWidth : .outlineColor
                    out?[p] = d.value
                }
                if auto { out?[.outlineStyle] = .keyword("auto") }
            } else if (NNProp.byName[key]?.count ?? 0) > 1 { // a multi-side key (`padding`, `borderRadius`, `gap`…)
                let decls = NNInlineStyle.decls(key: key, raw: text, fonts: fonts)
                if !decls.isEmpty { out = decls.reduce(into: [:]) { $0[$1.prop] = $1.value } }
            }
        }
        if var o = out, let targets = shorthandTargets[key] ?? NNProp.byName[key] {
            for p in targets where o[p] == nil { o[p] = NNProp.initial[p.rawValue] }
            out = o
        }
        cache[cacheKey] = out.map { o in .object(o.reduce(into: [:]) { $0[$1.key.name] = $1.value }) } ?? .keyword("invalid")
        return out
    }

    /// The `background` shorthand (CSS Backgrounds 3 §3.10), layers top first: an image (gradient, url(), none), a
    /// position with an optional `/ size`, a repeat style, an attachment, up to two boxes (origin, then clip); the last layer may have
    /// the color. A layer without an image keeps its place (it paints nothing). nil: nothing recognizable.
    static func background(_ text: String) -> [NNProp: NNStyleValue]? {
        let groups = tokenize(text.trimmingCharacters(in: .whitespaces))
        guard !groups.isEmpty else { return nil }
        var images: [NNStyleValue] = [], sizes: [NNStyleValue] = [], positions: [NNStyleValue] = [], repeats: [NNStyleValue] = []
        var origins: [NNStyleValue] = [], clips: [NNStyleValue] = [], attachments: [NNStyleValue] = []
        var color: NNStyleValue = .color(.clear), colored = false
        let repeatWords: Set<String> = ["repeat", "no-repeat", "space", "round", "repeat-x", "repeat-y"]
        let boxWords: Set<String> = ["border-box", "padding-box", "content-box", "text"]
        for (i, g) in groups.enumerated() {
            var image: NNStyleValue = .keyword("none"), pos: [Token] = [], size: [Token] = [], rep: [String] = [], boxes: [String] = []
            var afterSlash = false, attachment = "scroll"
            for t in g {
                if case .op("/") = t { afterSlash = true; continue }
                if let img = Self.image(t, current: .black) { image = img; continue }
                switch t {
                case .ident("none"): continue
                case .ident(let w) where repeatWords.contains(w): rep.append(w)
                case .ident(let w) where boxWords.contains(w): boxes.append(w)
                case .ident(let w) where w == "scroll" || w == "fixed" || w == "local": attachment = w == "fixed" ? w : "scroll" // (local: scroll)
                case .ident(let w) where w == "cover" || w == "contain": size = [t]
                default:
                    if i == groups.count - 1, let c = Self.color(t, current: .black) {
                        // one color, in the last layer: a second (`orange red` from `var(--b,orange)var(--c)`) is invalid
                        if colored { return nil }
                        colored = true
                        color = t == .ident("currentcolor") ? .keyword("currentColor") : .color(c)
                    } else if afterSlash { size.append(t) } else { pos.append(t) }
                }
            }
            images.append(image)
            sizes.append(Self.backgroundSize(size))
            positions.append(Self.backgroundPosition(pos))
            repeats.append(Self.backgroundRepeat(rep))
            origins.append(.keyword(boxes.first ?? "padding-box"))
            clips.append(.keyword(boxes.count > 1 ? boxes[1] : boxes.first ?? "border-box"))
            attachments.append(.keyword(attachment))
        }
        // as the converter: the layer longhands only with an image (without one they paint nothing), the boxes always
        // (they clip the colour: `background: lime content-box`)
        guard images.contains(where: { $0 != .keyword("none") }) else {
            return [.backgroundColor: color, .backgroundImage: .keyword("none"), .backgroundClip: .list(clips), .backgroundOrigin: .list(origins)]
        }
        return [.backgroundColor: color, .backgroundImage: .list(images), .backgroundSize: .list(sizes),
                .backgroundPosition: .list(positions), .backgroundRepeat: .list(repeats), .backgroundClip: .list(clips),
                .backgroundOrigin: .list(origins), .backgroundAttachment: .list(attachments)]
    }

    /// A background longhand's layer list, as the table holds it (an inline `backgroundSize: "12px 12px, auto"`, a
    /// template `background-position: var(--p)`): sizes, positions, `[x, y]` repeats, clip or origin boxes.
    static func backgroundLayers(_ prop: NNProp, _ groups: [[Token]]) -> NNStyleValue? {
        let layers = groups.map { g -> NNStyleValue? in
            switch prop {
            case .backgroundSize, .maskSize: return backgroundSize(g)
            case .backgroundPosition, .maskPosition: return backgroundPosition(g)
            case .backgroundRepeat, .maskRepeat: return backgroundRepeat(g.compactMap { if case .ident(let w) = $0 { return w }; return nil })
            case .backgroundAttachment: if case .ident(let w)? = g.first { return .keyword(w == "fixed" ? w : "scroll") }; return nil
            default: if case .ident(let w)? = g.first { return .keyword(w) }; return nil
            }
        }
        guard !layers.isEmpty, !layers.contains(where: { $0 == nil }) else { return nil }
        return .list(layers.compactMap { $0 })
    }

    /// One layer's `<repeat-style>` as `[x, y]`: `repeat-x`, `repeat-y`, one keyword for both axes, or two.
    static func backgroundRepeat(_ words: [String]) -> NNStyleValue {
        let xy = words.first == "repeat-x" ? ["repeat", "no-repeat"] : words.first == "repeat-y" ? ["no-repeat", "repeat"]
            : words.isEmpty ? ["repeat", "repeat"] : words.count == 1 ? [words[0], words[0]] : Array(words.prefix(2))
        return .list(xy.map { .keyword($0) })
    }

    /// `auto` | `cover` | `contain` | `[w, h]` (px, %, or `auto`).
    static func backgroundSize(_ tokens: [Token]) -> NNStyleValue {
        if tokens.isEmpty { return .keyword("auto") }
        if case .ident(let k)? = tokens.first, k == "cover" || k == "contain" { return .keyword(k) }
        let v = tokens.prefix(2).map { t -> NNStyleValue in
            if case .ident("auto") = t { return .keyword("auto") }
            if case .number(let n, "em") = t { return .em(n) } // the box's font size (@tailwindcss/forms' 1.5em chevron)
            if case .number(let n, "rem") = t { return .rem(n) }
            return sumLength(t) ?? .keyword("auto")
        }
        return v.count == 1 && v[0] == .keyword("auto") ? .keyword("auto") : .list([v[0], v.count > 1 ? v[1] : .keyword("auto")])
    }

    /// A `<bg-position>` as `[x%, x px, y%, y px]` (one to four values: keywords, lengths, keyword-offset pairs).
    static func backgroundPosition(_ tokens: [Token]) -> NNStyleValue {
        typealias Axis = (pct: Double, px: Double)
        func offset(_ t: Token) -> Axis? {
            guard let q = quantity(t) else { return nil }
            return (q.percent, q.px != 0 ? q.px : q.plain)
        }
        let edge: [String: (axis: Int, pct: Double)] = ["left": (0, 0), "right": (0, 100), "top": (1, 0), "bottom": (1, 100), "center": (-1, 50)]
        var axes: [Axis?] = [nil, nil]
        var free: [Axis] = []
        var i = 0
        while i < tokens.count {
            let t = tokens[i]
            if case .ident(let w) = t, let e = edge[w] {
                // a keyword followed by an offset (3/4-value syntax): measured from that edge
                var a: Axis = (e.pct, 0)
                if e.axis >= 0, i + 1 < tokens.count, tokens.count > 2, let o = offset(tokens[i + 1]) {
                    a = e.pct == 100 ? (100 - o.pct, -o.px) : (o.pct, o.px)
                    i += 1
                }
                if e.axis >= 0, axes[e.axis] == nil { axes[e.axis] = a } else { free.append(a) }
            } else if let o = offset(t) { free.append(o) }
            i += 1
        }
        for a in free { if axes[0] == nil { axes[0] = a } else if axes[1] == nil { axes[1] = a } }
        let x = axes[0] ?? (tokens.isEmpty ? (0, 0) : (50, 0)), y = axes[1] ?? (tokens.isEmpty ? (0, 0) : (50, 0))
        return .list([.number(x.pct), .number(x.px), .number(y.pct), .number(y.px)])
    }
}

private extension NNProp {
    static func byName0Swift(_ name: String) -> NNProp { NNProp.allCases.first { $0.name == name }! }
}

// Values of the style table (schema v1) and of computed styles.
// Foundation-only so the resolver is testable on macOS (ios/Tests/Style).

import Foundation

/// A color as emitted by the converter: sRGB `#rrggbb[aa]` or Display P3 `{"p3":[r,g,b,a]}`; components 0…1.
public struct NNColor: Equatable, Hashable, Sendable {
    public var r, g, b, a: Double
    public var displayP3: Bool

    public init(r: Double, g: Double, b: Double, a: Double = 1, displayP3: Bool = false) {
        self.r = r; self.g = g; self.b = b; self.a = a; self.displayP3 = displayP3
    }

    public static let clear = NNColor(r: 0, g: 0, b: 0, a: 0)
    public static let black = NNColor(r: 0, g: 0, b: 0)
    public static let white = NNColor(r: 1, g: 1, b: 1)

    /// WCAG 2 relative luminance (sRGB components, alpha ignored).
    public var luminance: Double {
        func lin(_ v: Double) -> Double { let v = min(max(v, 0), 1); return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
    }

    /// WCAG 2 contrast ratio of two opaque colours (1…21).
    public static func contrast(_ a: NNColor, _ b: NNColor) -> Double {
        let x = a.luminance, y = b.luminance
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

    /// `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`.
    public init?(hex: String) {
        var h = Substring(hex)
        guard h.first == "#" else { return nil }
        h = h.dropFirst()
        if h.count == 3 || h.count == 4 { h = Substring(h.map { "\($0)\($0)" }.joined()) }
        guard h.count == 6 || h.count == 8, let v = UInt64(h, radix: 16) else { return nil }
        let full = h.count == 8 ? v : (v << 8) | 0xff
        self.init(r: Double((full >> 24) & 0xff) / 255, g: Double((full >> 16) & 0xff) / 255,
                  b: Double((full >> 8) & 0xff) / 255, a: Double(full & 0xff) / 255)
    }

    /// CSS color text at runtime (inline styles, SVG presentation attributes and files): hex, `rgb()`/`rgba()`,
    /// `color(display-p3|srgb r g b / a)`, `transparent`, the 148 named colors (`NNColor.named`: the one table for CSS
    /// and SVG, checked against lightningcss by the converter's tests), and through `NNCSSText.color` `hsl()`, `hwb()`,
    /// `lab()`/`lch()`, `oklab()`/`oklch()`, `color(srgb-linear|xyz|xyz-d50|xyz-d65 …)` and `color-mix()` (one with
    /// `currentcolor` is the resolver's: `NNStyleValue.parse`).
    public init?(css: String) {
        let s = css.trimmingCharacters(in: .whitespaces).lowercased()
        if s.hasPrefix("#") { self.init(hex: s); return }
        if s.hasPrefix("color(display-p3 ") || s.hasPrefix("color(srgb ") {
            let parts = s.dropFirst(6).prefix { $0 != ")" }.split { $0 == " " || $0 == "/" }
            guard parts.count >= 4 else { return nil }
            let n = parts.dropFirst().compactMap { $0.hasSuffix("%") ? Double($0.dropLast()).map { $0 / 100 } : Double($0) }
            guard n.count >= 3 else { return nil }
            self.init(r: n[0], g: n[1], b: n[2], a: n.count > 3 ? n[3] : 1, displayP3: parts[0] == "display-p3")
            return
        }
        // (`rgb(from …)` and `none` channels: the tokenized path below)
        if s.hasPrefix("rgb"), !s.contains("from"), !s.contains("none") {
            let nums = s.drop { $0 != "(" }.dropFirst().prefix { $0 != ")" }
                .split { $0 == "," || $0 == " " || $0 == "/" }
                .compactMap { part -> Double? in
                    part.hasSuffix("%") ? Double(part.dropLast()).map { $0 / 100 * 255 } : Double(part)
                }
            guard nums.count >= 3 else { return nil }
            let alpha = nums.count > 3 ? (nums[3] > 1 ? nums[3] / 255 : nums[3]) : 1
            func channel(_ v: Double) -> Double { min(max(v, 0), 255) / 255 } // clamped (CSS Color 4 §5.1)
            self.init(r: channel(nums[0]), g: channel(nums[1]), b: channel(nums[2]), a: min(max(alpha, 0), 1))
            return
        }
        if s == "transparent" { self = .clear; return }
        if let c = NNColor.named[s] { self = c; return }
        // `hsl()`, `hwb()`, `lab()`, `lch()`, `oklch()`, `oklab()`, `color()`, `color-mix()`: as runtime CSS text reads them
        guard s.hasPrefix("rgb") || s.hasPrefix("hsl") || s.hasPrefix("hwb") || s.hasPrefix("okl") || s.hasPrefix("lab(") || s.hasPrefix("lch(")
                || s.hasPrefix("color(") || s.hasPrefix("color-mix("), !s.contains("currentcolor"),
              let t = NNCSSText.tokenize(s).first, t.count == 1, let c = NNCSSText.color(t[0], current: .clear) else { return nil }
        self = c
    }
}

/// One declared or computed value. Strings from the table are classified once at load time.
public indirect enum NNStyleValue: Hashable, Sendable {
    /// CSS px (== iOS pt) for lengths; a plain number for unitless properties (opacity, flexGrow, fontWeight…).
    case number(Double)
    case percent(Double)
    case em(Double)
    /// `rem`: of the root element's font size (NNStyleTable.rem), resolved as the element computes (a table whose rem the
    /// converter left to the runtime: `remRuntime`; inline styles).
    case rem(Double)
    /// `vh/dvh/svh/lvh` (height = true) or `vw` units, in percent of the viewport.
    case viewport(Double, height: Bool)
    /// Unitless `line-height` ("1.5"): inherited as the multiplier.
    case multiplier(Double)
    case color(NNColor)
    /// `auto`, `none`, `normal`, `block`, `inherit`, `initial`, `currentColor`, `calc(…)`, `env(…)`, font names…
    case keyword(String)
    case list([NNStyleValue])
    case object([String: NNStyleValue])
    /// A composed value (`{"$css": …}`): CSS text over element-local vars, finished after the cascade (NNCSSText).
    case template(String)

    public var number: Double? { if case .number(let n) = self { return n }; return nil }
    public var keyword: String? { if case .keyword(let k) = self { return k }; return nil }
    public var color: NNColor? { if case .color(let c) = self { return c }; return nil }
    public var list: [NNStyleValue]? { if case .list(let l) = self { return l }; return nil }

    /// `font-size: math`'s factor for a math-depth `steps` below the parent's (negative: above): 0.71 per step, the
    /// scale-down of a font without a MATH table (MathML Core §3.3), multiplied out (the Kotlin twin's mathScale).
    static func mathScale(_ steps: Double) -> Double {
        var f = 1.0
        for _ in 0..<min(Int(abs(steps)), 64) { f *= 0.71 }
        return steps < 0 ? 1 / f : f
    }

    /// Classifies a JSON value from the style table for `prop` (a boolean is the number 0 or 1, as on Android).
    static func decode(_ json: FlightValue, for prop: NNProp?) -> NNStyleValue? {
        switch json {
        case .number(let n): return .number(n)
        case .bool(let b): return .number(b ? 1 : 0)
        case .string(let s): return parse(s, for: prop)
        // `quotes`' marks are strings as written: "1" "9" are no numbers, " " no white space to trim (WPT
        // quote-scoping-001's "A" "Z" "1" "9" lost its second pair; the Kotlin twin's decode)
        case .array(let a): return .list(a.compactMap { prop == .quotes ? $0.stringValue.map { .keyword($0) } : decode($0, for: nil) })
        case .object(let o):
            if let p3 = o["p3"]?.tableDoubles, p3.count == 4 {
                return .color(NNColor(r: p3[0], g: p3[1], b: p3[2], a: p3[3], displayP3: true))
            }
            if let css = o["$css"]?.stringValue { return .template(css) }
            return .object(o.dictionary(compactMapping: { decode($0, for: nil) }))
        default: return nil
        }
    }

    static func parse(_ raw: String, for prop: NNProp?) -> NNStyleValue {
        let s = raw.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("#"), let c = NNColor(hex: s) { return .color(c) }
        if s == "transparent" { return .color(.clear) }
        if prop?.isColor == true, let c = NNColor(css: s) { return .color(c) }
        // an inline `color-mix(in srgb, currentcolor 50%, transparent)`: finished per element, from its color
        if prop?.isColor == true, s.range(of: "color-mix(", options: [.anchored, .caseInsensitive]) != nil,
           s.range(of: "currentcolor", options: .caseInsensitive) != nil {
            return .template(s.lowercased())
        }
        if prop == .lineHeight || prop == .tabSize, let n = Double(s) { return .multiplier(n) }
        // `overlay`: a legacy value alias of `auto` (CSS Overflow 3 §3.1), as the converter types it
        if prop == .overflowX || prop == .overflowY, s.caseInsensitiveCompare("overlay") == .orderedSame { return .keyword("auto") }
        if let n = number(s, suffix: "px") { return .number(n) }
        if prop == .opacity, let n = number(s, suffix: "%") { return .number(n / 100) }
        if let n = number(s, suffix: "%") { return .percent(n) }
        if let n = number(s, suffix: "rem") { return .rem(n) }
        if let n = number(s, suffix: "em") { return .em(n) }
        for (unit, px) in NNCSSText.absoluteUnits { if let n = number(s, suffix: unit) { return .number(n * px) } } // 4cm, 12pt
        for unit in ["dvh", "svh", "lvh", "vh"] { if let n = number(s, suffix: unit) { return .viewport(n, height: true) } }
        for unit in ["dvw", "svw", "lvw", "vw"] { if let n = number(s, suffix: unit) { return .viewport(n, height: false) } }
        if let n = Double(s) { return .number(n) }
        // a box length's, text-indent's, vertical-align's (`calc(50% + 25px)`: of the line height, NNLineBox.align), or a list item's (`transform-origin: calc(50% + 50px) …`: NNTransform.length adds the parts)
        if s.hasPrefix("calc("), prop.map({ NNProp.percentLengths.contains($0) || $0 == .textIndent || $0 == .verticalAlign }) ?? true, let sum = mixedLength(s) { return sum }
        return .keyword(s)
    }

    /// `calc(100% + -32px)` (the converter's form of a %/px sum; also `-`): `.list([.percent, .number])`, which NNYoga
    /// resolves against the containing block. With rem: a runtime length (NNEnvLength), of the root's font size.
    private static func mixedLength(_ s: String) -> NNStyleValue? {
        let inner = s.dropFirst(5).dropLast().replacingOccurrences(of: " - ", with: " + -")
        var percent = 0.0, px = 0.0, typed = false
        for term in inner.components(separatedBy: " + ") {
            let t = term.trimmingCharacters(in: .whitespaces)
            if let n = number(t, suffix: "%") { percent += n; typed = true }
            else if let n = number(t, suffix: "px") { px += n }
            else { return nil }
        }
        // `calc(0% + 40px)`: a percentage that cancelled keeps the type (NNEnvLength's Length.typed)
        return percent == 0 && !typed ? .number(px) : px == 0 && percent != 0 ? .percent(percent) : .list([.percent(percent), .number(px)])
    }

    private static func number(_ s: String, suffix: String) -> Double? {
        guard s.hasSuffix(suffix) else { return nil }
        return Double(s.dropLast(suffix.count))
    }
}

extension Double {
    /// Kotlin's `toLong()`: toward zero, saturating, NaN 0 (Swift's `Int(_:)` traps on `1e20`, `Infinity`: a prop React
    /// passes through).
    var saturatingInt: Int { isNaN ? 0 : self >= 0x1p63 ? .max : self < -0x1p63 ? .min : Int(self) }
    /// Kotlin's `toInt()`: the same at the 32-bit range.
    var saturatingInt32: Int { Int(Int32(clamping: saturatingInt)) }
    /// A number as `if (n == rint(n)) n.toLong().toString() else n.toString()` writes it on Android (`16`, `0.5`).
    var wholeText: String { self == rounded() ? String(saturatingInt) : String(self) }
}

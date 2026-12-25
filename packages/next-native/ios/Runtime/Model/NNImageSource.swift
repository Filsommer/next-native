// Which file an `<img>` shows (SPEC §4.1). `srcset`/`sizes` pick a candidate as Chrome does: `w` descriptors become
// densities over the `sizes` slot (the first entry whose media condition matches, else 100vw), and the candidate is the
// smallest whose density reaches the screen's scale, else the largest (what Chrome picks: commerce's hero at 402 CSS px
// and 3x takes 1920w, not 1200w at a density of 2.985). next/image writes Next's srcset for the default loader
// (get-img-props.js generateImgAttrs: the optimizer URL `/_next/image?url=…&w=…&q=…` at Next's widths), so a picture
// that only exists behind the optimizer draws and a 3 MB original is fetched as the ~60 KB variant Chrome gets. The twin
// of android/…/model/NNImageSource.kt (same vectors: ios/Tests/Flight/main.swift, android/tests/kotlin/ImageSourceTests.kt).

import Foundation

/// next.config `images` (the manifest's `images`, compiler/next-config.ts imageConfig).
public struct NNImageConfig: Codable, Sendable, Equatable {
    public var deviceSizes: [Double]
    public var imageSizes: [Double]
    /// the optimizer's path, `/_next/image`
    public var path: String
    /// `default`; anything else runs the app's loader in JS (next/image is then an island)
    public var loader: String
    public var unoptimized: Bool
    public var qualities: [Double]?
    public var dangerouslyAllowSVG: Bool
}

public enum NNImageSource {
    nonisolated(unsafe) private static let viewportWidths = try! Regex(#"(?:^|\s)(1?\d?\d)vw"#)

    /// next/image's `src`, `srcSet` and `sizes` for the default loader, as Next's getImgProps writes them; `src` as
    /// given when unoptimized (the prop, the config, data:/blob: URLs, SVG files without dangerouslyAllowSVG).
    public static func nextImage(src: String, width: Double?, quality: Double?, sizes: String?, unoptimized: Bool,
                                 config c: NNImageConfig) -> (src: String, srcSet: String?, sizes: String?) {
        if unoptimized || c.unoptimized || src.hasPrefix("data:") || src.hasPrefix("blob:")
            || (!c.dangerouslyAllowSVG && src.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)[0].hasSuffix(".svg")) {
            return (src, nil, nil)
        }
        let all = (c.deviceSizes + c.imageSizes).sorted()
        var widths: [Double], kind: String
        if let sizes {
            let percents = sizes.matches(of: viewportWidths).compactMap { $0.output[1].substring.flatMap { Double($0) } }
            let smallest = (percents.min() ?? 0) * 0.01
            widths = percents.isEmpty ? all : all.filter { $0 >= (c.deviceSizes.first ?? 0) * smallest }
            kind = "w"
        } else if let width {
            widths = []
            for w in [width, width * 2] {
                let p = all.first { $0 >= w } ?? all.last ?? w
                if !widths.contains(p) { widths.append(p) }
            }
            kind = "x"
        } else {
            widths = c.deviceSizes
            kind = "w"
        }
        let q = quality.map { $0 != 0 ? $0 : 75 } ?? 75 // Next's findClosestQuality: the closest of qualities, from qualities[0]
        let quality = c.qualities.flatMap { qs in qs.first.map { qs.reduce($0) { abs($1 - q) < abs($0 - q) ? $1 : $0 } } } ?? q
        let (bare, dpl) = deployment(src)
        let url = { (w: Double) in "\(c.path)?url=\(encodeURIComponent(bare))&w=\(Int(w))&q=\(Int(quality))\(dpl.map { "&dpl=\($0)" } ?? "")" }
        let srcSet = widths.enumerated().map { "\(url($1)) \(kind == "w" ? Int($1) : $0 + 1)\(kind)" }.joined(separator: ", ")
        return (url(widths.last ?? 0), srcSet, sizes ?? (kind == "w" ? "100vw" : nil))
    }

    /// The URL an `<img>` shows: its `srcset`'s candidate for the viewport width and screen scale, else `src`.
    public static func chosen(_ props: NNObject, viewportWidth: Double, scale: Double) -> String? {
        chosen(props, env: NNMediaEnv(width: viewportWidth, scale: scale))
    }

    /// The same against the whole media environment (`sizes`' media conditions read every feature NNMediaQuery knows).
    public static func chosen(_ props: NNObject, env: NNMediaEnv) -> String? { candidate(props, env: env)?.url }

    /// The candidate and its density (HTML's current pixel density: `naturalWidth` is the picture's width / it).
    public static func candidate(_ props: NNObject, env: NNMediaEnv) -> (url: String, density: Double)? {
        let scale = env.scale
        let src = props["src"]?.string ?? props["src"]?.object?["src"]?.string
        guard let srcset = (props["srcSet"] ?? props["srcset"])?.string else { return src.map { ($0, 1) } }
        var all: [(url: String, density: Double)] = []
        var hasWidth = false
        let size = sourceSize(props["sizes"]?.string, env: env)
        for c in candidates(srcset) {
            if let w = c.width { hasWidth = true; all.append((c.url, w / size)) } else { all.append((c.url, c.density ?? 1)) }
        }
        if let src, !src.isEmpty, !hasWidth, !all.contains(where: { $0.density == 1 }) { all.append((src, 1)) }
        guard !all.isEmpty else { return src.map { ($0, 1) } }
        var sorted: [(url: String, density: Double)] = []
        for c in all.sorted(by: { $0.density < $1.density }) where !sorted.contains(where: { $0.density == c.density }) { sorted.append(c) }
        return sorted.first { $0.density >= scale } ?? sorted[sorted.count - 1]
    }

    /// The `url` of an optimizer URL (`<path>?url=%2Fshop%2Fphone.png&w=828&q=75`) when it is root-relative: the file the
    /// bundle may have in its `public/`. Not an SVG file without `dangerouslyAllowSVG`: the optimizer answers it with a 400.
    public static func optimizedLocalPath(_ src: String, path: String, allowSVG: Bool) -> String? {
        guard src.hasPrefix(path + "?") else { return nil }
        for pair in src.dropFirst(path.count + 1).split(separator: "&") where pair.hasPrefix("url=") {
            guard let url = String(pair.dropFirst(4)).removingPercentEncoding, url.hasPrefix("/"), !url.hasPrefix("//") else { return nil }
            if !allowSVG, url.prefix(while: { $0 != "#" && $0 != "?" }).hasSuffix(".svg") { return nil }
            return url
        }
        return nil
    }

    /// `srcset`'s image candidate strings (HTML: a URL, then descriptors up to the next comma).
    static func candidates(_ srcset: String) -> [(url: String, width: Double?, density: Double?)] {
        var out: [(url: String, width: Double?, density: Double?)] = []
        let s = Array(srcset.unicodeScalars)
        var i = 0
        let space = { (c: Unicode.Scalar) in c == " " || c == "\t" || c == "\n" || c == "\r" || c == "\u{0C}" }
        while i < s.count {
            while i < s.count, space(s[i]) || s[i] == "," { i += 1 }
            let start = i
            while i < s.count, !space(s[i]) { i += 1 }
            var url = String(String.UnicodeScalarView(s[start..<i]))
            if url.isEmpty { break }
            var descriptors = ""
            if url.hasSuffix(",") {
                while url.hasSuffix(",") { url.removeLast() }
            } else {
                let from = i
                var depth = 0
                while i < s.count, !(s[i] == "," && depth == 0) { if s[i] == "(" { depth += 1 } else if s[i] == ")" { depth -= 1 }; i += 1 }
                descriptors = String(String.UnicodeScalarView(s[from..<i]))
            }
            var width: Double?, density: Double?
            for d in descriptors.split(whereSeparator: { $0.isWhitespace }) {
                if d.hasSuffix("w"), let w = Double(d.dropLast()), w > 0 { width = w }
                else if d.hasSuffix("x"), let x = Double(d.dropLast()), x > 0 { density = x }
            }
            if !url.isEmpty { out.append((url, width, density)) }
        }
        return out
    }

    /// `sizes`: the length of the first entry whose media condition matches (NNMediaQuery), in CSS px; entries it cannot
    /// read are skipped, as browsers do; 100vw without one.
    static func sourceSize(_ sizes: String?, env: NNMediaEnv) -> Double {
        let vw = env.width
        guard let sizes else { return vw }
        for entry in sizes.split(separator: ",") {
            let e = entry.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let close = e.lastIndex(of: ")")
            let condition = close.map { String(e[...$0]) } ?? ""
            let lengthText = close.map { String(e[e.index(after: $0)...]) } ?? e
            guard let length = cssLength(lengthText.trimmingCharacters(in: .whitespaces), vw: vw) else { continue }
            if condition.isEmpty || NNMediaQuery.matches(condition, env) { return length }
        }
        return vw
    }

    /// HTML's source selection for an `<img>` in a `<picture>` (§4.8.4.3.4, "update the source set"): the `<source>`
    /// siblings before it, in order; the first with a `srcset` that has candidates, whose `media` matches (NNMediaQuery,
    /// as the style engine's conditions) and whose `type` the platform decodes (`decodes`: a MIME type's essence,
    /// lowercased) gives the img its `srcset` and `sizes`, and the img's own `src` is not a candidate then. nil: the
    /// img's own attributes.
    public static func pictureSource(_ sources: [NNObject], env: NNMediaEnv, decodes: (String) -> Bool) -> NNObject? {
        for s in sources {
            guard let srcset = (s["srcSet"] ?? s["srcset"])?.string, !candidates(srcset).isEmpty else { continue }
            if let media = s["media"]?.string, !NNMediaQuery.matches(media, env) { continue }
            if let type = s["type"]?.string {
                let essence = type.split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false)[0]
                    .trimmingCharacters(in: .whitespaces).lowercased()
                if !essence.isEmpty, !decodes(essence) { continue }
            }
            var out: NNObject = ["srcSet": .string(srcset)]
            if let sizes = s["sizes"]?.string { out["sizes"] = .string(sizes) }
            return out
        }
        return nil
    }

    private static func cssLength(_ s: String, vw: Double) -> Double? {
        for (unit, scale) in [("px", 1.0), ("vw", vw / 100), ("rem", 16.0), ("em", 16.0)] where s.hasSuffix(unit) {
            return Double(s.dropLast(unit.count)).map { $0 * scale }
        }
        return s == "0" ? 0 : nil
    }

    /// Next's default loader (image-loader.js): a root-relative src's `dpl` (the deployment id Next puts on a static
    /// import's URL, `/_next/static/media/a.jpg?dpl=…`) leaves the src, which keeps its other parameters as
    /// URLSearchParams writes them, and ends the optimizer URL as `&dpl=…`; an immutable asset's src stays whole. Next's
    /// optimizer refuses a `url` whose query holds `dpl` ("url" parameter is not allowed: Edge's investor photos, a
    /// blank card with its alt text, edge-blockers-8-12). A src without one gets no `&dpl=` natively (the server's
    /// NEXT_DEPLOYMENT_ID; a pinned app's requests carry `x-deployment-id`). Android's twin: NNImageSource.kt deployment.
    private static func deployment(_ src: String) -> (String, String?) {
        guard src.hasPrefix("/"), !src.hasPrefix("//"), !src.contains("/_next/static/immutable"), let q = src.firstIndex(of: "?") else { return (src, nil) }
        let params = src[src.index(after: q)...].split(separator: "&").map { pair -> (String, String) in
            guard let eq = pair.firstIndex(of: "=") else { return (formDecode(pair), "") }
            return (formDecode(pair[..<eq]), formDecode(pair[pair.index(after: eq)...]))
        }
        guard let dpl = params.first(where: { $0.0 == "dpl" })?.1, !dpl.isEmpty else { return (src, nil) }
        let rest = params.filter { $0.0 != "dpl" }.map { formEncode($0.0) + "=" + formEncode($0.1) }.joined(separator: "&")
        return (String(src[..<q]) + (rest.isEmpty ? "" : "?" + rest), dpl)
    }

    /// application/x-www-form-urlencoded parsing of one name or value: `+` a space, then percent-decoding (an invalid
    /// `%` stays), as UTF-8.
    private static func formDecode(_ s: Substring) -> String {
        let b = Array(s.utf8)
        var out: [UInt8] = [], i = 0
        let hex = { (c: UInt8) -> Int? in Character(UnicodeScalar(c)).hexDigitValue.flatMap { c < 128 ? $0 : nil } }
        while i < b.count {
            if b[i] == 0x25, i + 2 < b.count, let hi = hex(b[i + 1]), let lo = hex(b[i + 2]) { out.append(UInt8(hi * 16 + lo)); i += 3 }
            else { out.append(b[i] == 0x2B ? 0x20 : b[i]); i += 1 }
        }
        return String(decoding: out, as: UTF8.self)
    }

    /// URLSearchParams' serializer: `*-._` and ASCII alphanumerics kept, a space `+`, the rest percent-encoded UTF-8.
    private static func formEncode(_ s: String) -> String {
        var out = ""
        for c in s.utf8 {
            switch c {
            case 0x2A, 0x2D, 0x2E, 0x30...0x39, 0x41...0x5A, 0x5F, 0x61...0x7A: out.append(Character(UnicodeScalar(c)))
            case 0x20: out.append("+")
            default: out += String(format: "%%%02X", c)
            }
        }
        return out
    }

    /// JavaScript's encodeURIComponent.
    static func encodeURIComponent(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.!~*'()")) ?? s
    }
}

/// What media queries are evaluated against: the viewport (CSS px), the screen's scale and the preferences
/// (NNDocument builds it from its NNStyleEnv; Android: the same fields).
public struct NNMediaEnv: Equatable, Sendable {
    public var width: Double, height: Double, scale: Double
    public var dark = false, canHover = false, reduceMotion = false, contrastMore = false, reduceTransparency = false
    public init(width: Double, height: Double = 0, scale: Double = 1) { self.width = width; self.height = height; self.scale = scale }
}

/// A media query list as a browser evaluates it (Media Queries 4/5: `<source media>`, `sizes` conditions): queries
/// joined by commas (one matching is enough), `only`/`not` and a media type (`all`, `screen`; `print` and others match
/// nothing), conditions joined by `and` / `or`, `not`, nesting, plain, `min-`/`max-` and range features (`(width >=
/// 600px)`, `(400px < width <= 700px)`). Features: width, height, aspect-ratio, orientation, prefers-color-scheme,
/// prefers-reduced-motion, prefers-contrast, prefers-reduced-transparency, hover, any-hover, pointer, any-pointer
/// (fine with a pointer that hovers, else coarse), resolution (dppx, x, dpi, dpcm), -webkit-device-pixel-ratio, color,
/// monochrome, grid, scripting, update, forced-colors, inverted-colors, dynamic-range, color-gamut (p3: what UIKit draws). A feature it does not know, or a
/// value it cannot read, is unknown: false, also under `not` (Media Queries 4 §3.2), and so is a query it cannot parse.
/// The Kotlin twin: model/NNImageSource.kt NNMediaQuery.
public enum NNMediaQuery {
    public static func matches(_ list: String, _ env: NNMediaEnv) -> Bool {
        let text = list.lowercased()
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return true }
        var depth = 0, start = text.startIndex
        var parts: [Substring] = []
        for i in text.indices {
            switch text[i] {
            case "(": depth += 1
            case ")": depth -= 1
            case "," where depth == 0: parts.append(text[start..<i]); start = text.index(after: i)
            default: break
            }
        }
        parts.append(text[start...])
        return parts.contains { query(String($0), env) == true }
    }

    private static func tokens(_ s: String) -> [String] {
        var out: [String] = [], cur = ""
        for ch in s {
            if ch == "(" || ch == ")" || ch.isWhitespace {
                if !cur.isEmpty { out.append(cur); cur = "" }
                if !ch.isWhitespace { out.append(String(ch)) }
            } else { cur.append(ch) }
        }
        if !cur.isEmpty { out.append(cur) }
        return out
    }

    /// One query: `[only | not] <type> [and <condition>]`, or a condition. nil: unknown.
    private static func query(_ q: String, _ env: NNMediaEnv) -> Bool? {
        var t = tokens(q)[...]
        guard !t.isEmpty else { return nil } // an empty query in a list is not valid
        if t.first != "(" && t.first != "not" || (t.first == "not" && t.dropFirst().first != "(") {
            var negate = false
            if t.first == "only" { t = t.dropFirst() } else if t.first == "not" { negate = true; t = t.dropFirst() }
            guard let type = t.first, type != "(" else { return nil }
            t = t.dropFirst()
            var ok: Bool? = type == "all" || type == "screen"
            if !t.isEmpty {
                guard t.first == "and" else { return nil }
                t = t.dropFirst()
                guard let c = condition(&t, env, allowOr: false), t.isEmpty else { return nil }
                ok = and(ok, c.known)
            }
            return negate ? ok.map(!) : ok
        }
        guard let c = condition(&t, env, allowOr: true), t.isEmpty else { return nil }
        return c.known
    }

    private static func and(_ a: Bool?, _ b: Bool?) -> Bool? { a == false || b == false ? false : (a == nil || b == nil ? nil : true) }
    private static func or(_ a: Bool?, _ b: Bool?) -> Bool? { a == true || b == true ? true : (a == nil || b == nil ? nil : false) }

    /// A parsed condition's value: nil when it is unknown (an unknown feature or value).
    private struct Value { let known: Bool? }

    /// `not <in-parens>` | `<in-parens> [and <in-parens>]*` | `<in-parens> [or <in-parens>]*`; nil: a syntax error.
    private static func condition(_ t: inout ArraySlice<String>, _ env: NNMediaEnv, allowOr: Bool) -> Value? {
        if t.first == "not" {
            t = t.dropFirst()
            return inParens(&t, env).map { Value(known: $0.known.map(!)) }
        }
        guard let first = inParens(&t, env) else { return nil }
        var v = first.known
        if let joiner = t.first, joiner == "and" || (joiner == "or" && allowOr) {
            while t.first == joiner {
                t = t.dropFirst()
                guard let next = inParens(&t, env) else { return nil }
                v = joiner == "and" ? and(v, next.known) : or(v, next.known)
            }
        }
        return t.first == "and" || t.first == "or" ? nil : Value(known: v)
    }

    /// `( <condition> )` or `( <feature> )`.
    private static func inParens(_ t: inout ArraySlice<String>, _ env: NNMediaEnv) -> Value? {
        guard t.first == "(" else { return nil }
        t = t.dropFirst()
        if t.first == "(" || t.first == "not" {
            guard let c = condition(&t, env, allowOr: true), t.first == ")" else { return nil }
            t = t.dropFirst()
            return c
        }
        var inner: [String] = [], depth = 0
        while let x = t.first {
            t = t.dropFirst()
            if x == "(" { depth += 1 } else if x == ")" { if depth == 0 { return Value(known: feature(inner.joined(separator: " "), env)) }; depth -= 1 }
            inner.append(x)
        }
        return nil
    }

    /// A media feature: `name`, `name: value`, or a range. nil: unknown.
    static func feature(_ text: String, _ env: NNMediaEnv) -> Bool? {
        let s = text.replacingOccurrences(of: " ", with: "")
        if let colon = s.firstIndex(of: ":") {
            var name = String(s[..<colon]), value = String(s[s.index(after: colon)...])
            if name.hasPrefix("-webkit-") { name = String(name.dropFirst(8)) } // -webkit-min-device-pixel-ratio
            var op = "="
            if name.hasPrefix("min-") { op = ">="; name = String(name.dropFirst(4)) } else if name.hasPrefix("max-") { op = "<="; name = String(name.dropFirst(4)) }
            if op != "=" || numeric(name) { return compare(name, op, value, env) }
            value = value.lowercased()
            return discrete(name, value, env)
        }
        // a range: `name op v`, `v op name`, `v op name op v`
        let ops = [">=", "<=", ">", "<", "="]
        var pieces: [String] = [], cur = "", rest = Substring(s)
        while !rest.isEmpty {
            if let o = ops.first(where: { rest.hasPrefix($0) }) { pieces.append(cur); pieces.append(o); cur = ""; rest = rest.dropFirst(o.count) }
            else { cur.append(rest.removeFirst()) }
        }
        pieces.append(cur)
        if pieces.count == 1 { return discrete(s, nil, env) } // boolean context
        let flip = ["<": ">", ">": "<", "<=": ">=", ">=": "<=", "=": "="]
        if pieces.count == 3 {
            if numeric(pieces[0]) { return compare(pieces[0], pieces[1], pieces[2], env) }
            if numeric(pieces[2]) { return compare(pieces[2], flip[pieces[1]]!, pieces[0], env) }
            return nil
        }
        if pieces.count == 5, numeric(pieces[2]), pieces[1] != "=", pieces[3] != "=" {
            return and(compare(pieces[2], flip[pieces[1]]!, pieces[0], env), compare(pieces[2], pieces[3], pieces[4], env))
        }
        return nil
    }

    private static func numeric(_ name: String) -> Bool {
        ["width", "height", "aspect-ratio", "resolution", "device-pixel-ratio", "color", "monochrome", "device-width", "device-height"].contains(name)
    }

    private static func compare(_ name: String, _ op: String, _ value: String, _ env: NNMediaEnv) -> Bool? {
        let actual: Double, wanted: Double?
        switch name {
        case "width", "device-width": actual = env.width; wanted = length(value, env)
        case "height", "device-height": actual = env.height; wanted = length(value, env)
        case "aspect-ratio":
            actual = env.height > 0 ? env.width / env.height : 0
            let p = value.split(separator: "/").map { Double($0) }
            wanted = p.count == 2 ? p[0].flatMap { a in p[1].flatMap { b in b > 0 ? a / b : nil } } : p.count == 1 ? p[0] : nil
        case "resolution":
            actual = env.scale
            wanted = [("dppx", 1.0), ("dpcm", 2.54 / 96), ("dpi", 1.0 / 96), ("x", 1.0)].first { value.hasSuffix($0.0) }
                .flatMap { u in Double(value.dropLast(u.0.count)).map { $0 * u.1 } }
        case "device-pixel-ratio": actual = env.scale; wanted = Double(value)
        case "color": actual = 8; wanted = Double(value)
        case "monochrome": actual = 0; wanted = Double(value)
        default: return nil
        }
        guard let w = wanted else { return nil }
        let eps = 1e-9
        switch op {
        case ">=": return actual >= w - eps
        case "<=": return actual <= w + eps
        case ">": return actual > w + eps
        case "<": return actual < w - eps
        default: return abs(actual - w) <= eps
        }
    }

    /// Discrete features; `value` nil: the boolean context (true unless the feature's value is its "none" one).
    private static func discrete(_ name: String, _ value: String?, _ env: NNMediaEnv) -> Bool? {
        let current: String, none: String?
        switch name {
        case "width", "height", "aspect-ratio", "resolution", "device-pixel-ratio", "device-width", "device-height":
            return value == nil ? true : nil
        case "color": return value == nil ? true : nil
        case "monochrome": return value == nil ? false : nil
        case "orientation": current = env.width > env.height ? "landscape" : "portrait"; none = nil
        case "prefers-color-scheme": current = env.dark ? "dark" : "light"; none = nil
        case "prefers-reduced-motion": current = env.reduceMotion ? "reduce" : "no-preference"; none = "no-preference"
        case "prefers-contrast": current = env.contrastMore ? "more" : "no-preference"; none = "no-preference"
        case "prefers-reduced-transparency": current = env.reduceTransparency ? "reduce" : "no-preference"; none = "no-preference"
        case "hover", "any-hover": current = env.canHover ? "hover" : "none"; none = "none"
        case "pointer", "any-pointer": current = env.canHover ? "fine" : "coarse"; none = "none"
        case "grid": return value == nil ? false : value == "0" ? true : value == "1" ? false : nil
        case "scripting": current = "enabled"; none = "none"
        case "update": current = "fast"; none = "none"
        case "forced-colors": current = "none"; none = "none"
        case "inverted-colors": current = "none"; none = "none"
        case "dynamic-range", "video-dynamic-range": current = "standard"; none = nil
        // the screen's gamut covers the one asked for (Display P3, as Safari; the Android twin draws sRGB)
        case "color-gamut": guard let value else { return true }; return ["srgb": true, "p3": true, "rec2020": false][value]
        default: return nil
        }
        guard let value else { return none.map { current != $0 } ?? true }
        let known: [String: Set<String>] = [
            "orientation": ["portrait", "landscape"], "prefers-color-scheme": ["light", "dark"],
            "prefers-reduced-motion": ["no-preference", "reduce"], "prefers-contrast": ["no-preference", "more", "less", "custom"],
            "prefers-reduced-transparency": ["no-preference", "reduce"], "hover": ["none", "hover"], "any-hover": ["none", "hover"],
            "pointer": ["none", "coarse", "fine"], "any-pointer": ["none", "coarse", "fine"], "scripting": ["none", "initial-only", "enabled"],
            "update": ["none", "slow", "fast"], "forced-colors": ["none", "active"], "inverted-colors": ["none", "inverted"],
            "dynamic-range": ["standard", "high"], "video-dynamic-range": ["standard", "high"],
        ]
        guard known[name]?.contains(value) == true else { return nil }
        return value == current
    }

    private static func length(_ s: String, _ env: NNMediaEnv) -> Double? {
        if s == "0" { return 0 }
        let units: [(String, Double)] = [("px", 1), ("rem", 16), ("em", 16), ("vw", env.width / 100), ("vh", env.height / 100),
                                         ("cm", 96 / 2.54), ("mm", 96 / 25.4), ("q", 96 / 101.6), ("in", 96), ("pt", 4.0 / 3), ("pc", 16)]
        for (unit, scale) in units where s.hasSuffix(unit) {
            return Double(s.dropLast(unit.count)).map { $0 * scale }
        }
        return nil
    }
}

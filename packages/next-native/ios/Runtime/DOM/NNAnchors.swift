// CSS Anchor Positioning 1 (SPEC §14 "CSS anchor positioning"; the converter's styles/anchor.ts types it): an absolutely
// positioned or fixed box placed against the border box of another element (its anchor), found by `anchor-name`.
// After each layout the anchor pass reads the anchors' boxes (the box tree's frames, inner scroll offsets subtracted:
// scroll compensation), resolves `anchor()` / `anchor-size()` in insets, sizes and margins, `position-area`'s grid,
// self-alignment (`anchor-center`, the area's default) and the position options (`position-try-fallbacks`: the try
// tactics, `@position-try` rules, area keywords; `position-try-order`; the last successful option is kept while it
// fits), and writes the result as the box's used insets / sizes / margins (`usedStyle`, which the box's Yoga style is
// built from). A result that differs makes the document sync and lay out again (bounded). `position-visibility` hides
// the box (its view) when its anchor is clipped away or no option fits; `container-type: anchored` containers answer
// `@container anchored(fallback: …)` with the option chosen. Scrolling runs the pass again (NNDocument.visibleRect,
// contentDidScroll): only the boxes a scroll can move (fixed ones; an anchor in a scroll container below the box's
// containing block). Horizontal-tb, left to right (logical sides as physical). Kotlin twin: dom/NNAnchors.kt.

import UIKit
import yoga

/// The anchor functions' arithmetic (Foundation only: the Style tests run it on macOS).
enum NNAnchorEval {
    /// What an expression resolves against.
    struct Context {
        /// The containing block (padding box; the position area once one applies), document coordinates.
        var cb: CGRect
        /// An anchor's border box by name (nil: the default anchor), document coordinates; nil when none is acceptable.
        var anchor: (String?) -> CGRect?
        /// An attribute of the positioned element (`attr(x)` names).
        var attr: (String) -> String? = { _ in nil }
        var em: Double = 16
        var rem: Double = 16
    }

    enum Token: Equatable { case num(Double, String), ident(String), fn(String), open, close, comma, op(Character) }

    static func tokenize(_ s: String) -> [Token]? {
        var out: [Token] = []
        let c = Array(s.unicodeScalars)
        var i = 0
        func isNameStart(_ u: Unicode.Scalar) -> Bool { CharacterSet.letters.contains(u) || u == "_" || u == "-" || u.value > 127 }
        func isName(_ u: Unicode.Scalar) -> Bool { isNameStart(u) || CharacterSet.decimalDigits.contains(u) }
        func isDigit(_ u: Unicode.Scalar) -> Bool { CharacterSet.decimalDigits.contains(u) }
        func valueBefore() -> Bool { if case .num? = out.last { return true }; if case .close? = out.last { return true }; if case .ident? = out.last { return true }; return false }
        while i < c.count {
            let u = c[i]
            if u == " " || u == "\t" || u == "\n" { i += 1; continue }
            if u == "(" { out.append(.open); i += 1; continue }
            if u == ")" { out.append(.close); i += 1; continue }
            if u == "," { out.append(.comma); i += 1; continue }
            if u == "*" || u == "/" { out.append(.op(Character(u))); i += 1; continue }
            let signedNumber = (u == "-" || u == "+") && i + 1 < c.count && (isDigit(c[i + 1]) || c[i + 1] == ".") && !valueBefore()
            if isDigit(u) || u == "." || signedNumber {
                var j = i + 1
                while j < c.count, isDigit(c[j]) || c[j] == "." || ((c[j] == "e" || c[j] == "E") && j + 1 < c.count && (isDigit(c[j + 1]) || c[j + 1] == "-")) {
                    if c[j] == "e" || c[j] == "E" { j += 1 }
                    j += 1
                }
                guard let n = Double(String(String.UnicodeScalarView(c[i..<j]))) else { return nil }
                var k = j
                if k < c.count, c[k] == "%" { k += 1 } else { while k < c.count, CharacterSet.letters.contains(c[k]) { k += 1 } }
                out.append(.num(n, String(String.UnicodeScalarView(c[j..<k])).lowercased()))
                i = k; continue
            }
            if u == "+" || u == "-", !(u == "-" && i + 1 < c.count && isNameStart(c[i + 1])) { out.append(.op(Character(u))); i += 1; continue }
            if isNameStart(u) {
                var j = i + 1
                while j < c.count, isName(c[j]) { j += 1 }
                let name = String(String.UnicodeScalarView(c[i..<j]))
                if j < c.count, c[j] == "(" { out.append(.fn(name.lowercased())); i = j + 1 } else { out.append(.ident(name)); i = j }
                continue
            }
            return nil
        }
        return out
    }

    /// `text` (an inset, size or margin holding anchor() / anchor-size()) in px for `prop`; nil when it is invalid at
    /// computed-value time (no acceptable anchor and no fallback, a side of the other axis, anchor() outside an inset).
    static func length(_ text: String, prop: NNProp, _ cx: Context) -> Double? {
        guard let tokens = tokenize(text) else { return nil }
        var p = Parser(t: tokens, prop: prop, cx: cx)
        guard let v = p.sum(), p.i == tokens.count, !v.number else { return nil }
        return v.px
    }

    /// The axis a property measures along (insets, sizes, margins).
    static func vertical(_ prop: NNProp) -> Bool {
        switch prop {
        case .top, .bottom, .height, .minHeight, .maxHeight, .marginTop, .marginBottom: return true
        default: return false
        }
    }

    static func isInset(_ prop: NNProp) -> Bool { prop == .top || prop == .right || prop == .bottom || prop == .left }

    struct Value { var px: Double; var number: Bool }

    struct Parser {
        let t: [Token]
        let prop: NNProp
        let cx: Context
        var i = 0

        init(t: [Token], prop: NNProp, cx: Context) { self.t = t; self.prop = prop; self.cx = cx }

        var basis: Double { NNAnchorEval.vertical(prop) && !(prop == .marginTop || prop == .marginBottom) ? Double(cx.cb.height) : Double(cx.cb.width) }

        mutating func sum() -> Value? {
            guard var a = product() else { return nil }
            while i < t.count, case .op(let o) = t[i], o == "+" || o == "-" {
                i += 1
                guard let b = product(), a.number == b.number else { return nil }
                a.px += o == "+" ? b.px : -b.px
            }
            return a
        }

        mutating func product() -> Value? {
            guard var a = unary() else { return nil }
            while i < t.count, case .op(let o) = t[i], o == "*" || o == "/" {
                i += 1
                guard let b = unary() else { return nil }
                if o == "*" { guard a.number || b.number else { return nil }; a = Value(px: a.px * b.px, number: a.number && b.number) }
                else { guard b.number, b.px != 0 else { return nil }; a.px /= b.px }
            }
            return a
        }

        mutating func unary() -> Value? {
            guard i < t.count else { return nil }
            switch t[i] {
            case .op("-"): i += 1; return unary().map { Value(px: -$0.px, number: $0.number) }
            case .op("+"): i += 1; return unary()
            case .num(let n, let unit):
                i += 1
                switch unit {
                case "": return Value(px: n, number: true)
                case "px": return Value(px: n, number: false)
                case "%": return Value(px: n / 100 * basis, number: false)
                case "em": return Value(px: n * cx.em, number: false)
                case "rem": return Value(px: n * cx.rem, number: false)
                default:
                    if let f = NNCSSText.absoluteUnits.first(where: { $0.0 == unit })?.1 { return Value(px: n * f, number: false) }
                    return nil
                }
            case .open:
                i += 1
                guard let v = sum(), i < t.count, t[i] == .close else { return nil }
                i += 1; return v
            case .fn(let name):
                i += 1
                switch name {
                case "calc":
                    guard let v = sum(), i < t.count, t[i] == .close else { return nil }
                    i += 1; return v
                case "min", "max", "clamp":
                    var args: [Value] = []
                    while true {
                        guard let v = sum() else { return nil }
                        args.append(v)
                        guard i < t.count else { return nil }
                        if t[i] == .comma { i += 1; continue }
                        if t[i] == .close { i += 1; break }
                        return nil
                    }
                    guard let first = args.first, args.allSatisfy({ $0.number == first.number }) else { return nil }
                    if name == "clamp" { guard args.count == 3 else { return nil }; return Value(px: max(args[0].px, min(args[1].px, args[2].px)), number: first.number) }
                    return Value(px: name == "min" ? args.map(\.px).min()! : args.map(\.px).max()!, number: first.number)
                case "anchor", "anchor-size": return anchorFunction(size: name == "anchor-size")
                default: return nil
                }
            default: return nil
            }
        }

        /// `anchor([<name>] <side>[, <fallback>])`, `anchor-size([<name>] [<size>][, <fallback>])` (the opening
        /// parenthesis read).
        mutating func anchorFunction(size: Bool) -> Value? {
            var name: String?, side: Token?
            while i < t.count, t[i] != .comma, t[i] != .close {
                switch t[i] {
                case .ident(let w) where w.hasPrefix("--"): name = w; i += 1
                case .fn("attr"):
                    guard i + 2 < t.count, case .ident(let a) = t[i + 1], t[i + 2] == .close else { return nil }
                    name = cx.attr(a)?.trimmingCharacters(in: .whitespaces); i += 3
                    if name?.hasPrefix("--") != true { return nil }
                default: side = t[i]; i += 1
                }
            }
            var resolved: Double?
            if let rect = cx.anchor(name) { resolved = size ? sizeOf(rect, side) : position(rect, side) }
            if i < t.count, t[i] == .comma {
                i += 1
                let fallback = sum()
                guard i < t.count, t[i] == .close else { return nil }
                i += 1
                if resolved == nil { return fallback.flatMap { $0.number ? nil : $0 } }
            } else {
                guard i < t.count, t[i] == .close else { return nil }
                i += 1
            }
            return resolved.map { Value(px: $0, number: false) }
        }

        /// anchor(): the side's position as this inset's length (from its containing block edge).
        func position(_ a: CGRect, _ side: Token?) -> Double? {
            guard NNAnchorEval.isInset(prop) else { return nil } // anchor() is valid in the insets only
            let v = NNAnchorEval.vertical(prop), endSide = prop == .bottom || prop == .right
            let lo = Double(v ? a.minY : a.minX), hi = Double(v ? a.maxY : a.maxX)
            var pos: Double
            switch side {
            case .ident(let w)?:
                switch w.lowercased() {
                case "top": guard v else { return nil }; pos = lo
                case "bottom": guard v else { return nil }; pos = hi
                case "left": guard !v else { return nil }; pos = lo
                case "right": guard !v else { return nil }; pos = hi
                case "start", "self-start": pos = lo
                case "end", "self-end": pos = hi
                case "center": pos = (lo + hi) / 2
                case "inside": pos = endSide ? hi : lo
                case "outside": pos = endSide ? lo : hi
                default: return nil
                }
            case .num(let n, "%")?: pos = lo + n / 100 * (hi - lo)
            default: return nil
            }
            let cbLo = Double(v ? cx.cb.minY : cx.cb.minX), cbHi = Double(v ? cx.cb.maxY : cx.cb.maxX)
            return endSide ? cbHi - pos : pos - cbLo
        }

        /// anchor-size(): the anchor's width or height (the property's own axis when not named).
        func sizeOf(_ a: CGRect, _ side: Token?) -> Double? {
            switch side {
            case nil: return Double(NNAnchorEval.vertical(prop) ? a.height : a.width)
            case .ident(let w)?:
                switch w.lowercased() {
                case "width", "inline", "self-inline": return Double(a.width)
                case "height", "block", "self-block": return Double(a.height)
                default: return nil
                }
            default: return nil
            }
        }
    }

    /// A value that holds an anchor function (the converter keeps it as text).
    static func isAnchored(_ v: NNStyleValue) -> Bool {
        if case .keyword(let k) = v { return k.contains("anchor(") || k.contains("anchor-size(") }
        return false
    }
}

/// `position-area` (§3.1): the tracks of the 3 × 3 grid an area spans on each axis (0 start, 1 the anchor's, 2 end).
struct NNAnchorArea: Equatable {
    var x: ClosedRange<Int>
    var y: ClosedRange<Int>

    private enum Axis { case x, y, either }
    private static func keyword(_ w: String) -> (Axis, ClosedRange<Int>)? {
        var k = w
        let span = k.hasPrefix("span-")
        if span { k.removeFirst(5) }
        if k == "all" { return span ? (.either, 0...2) : nil }
        let startish: Set<String> = ["left", "x-start", "inline-start", "self-x-start", "self-inline-start", "top", "y-start", "block-start", "self-y-start", "self-block-start", "start", "self-start"]
        let endish: Set<String> = ["right", "x-end", "inline-end", "self-x-end", "self-inline-end", "bottom", "y-end", "block-end", "self-y-end", "self-block-end", "end", "self-end"]
        let axis: Axis = ["left", "right", "x-start", "x-end", "inline-start", "inline-end", "self-x-start", "self-x-end", "self-inline-start", "self-inline-end"].contains(k) ? .x
            : ["top", "bottom", "y-start", "y-end", "block-start", "block-end", "self-y-start", "self-y-end", "self-block-start", "self-block-end"].contains(k) ? .y : .either
        if k == "center" { return span ? nil : (.either, 1...1) }
        if startish.contains(k) { return (axis, span ? 0...1 : 0...0) }
        if endish.contains(k) { return (axis, span ? 1...2 : 2...2) }
        return nil
    }

    /// One or two area keywords (`top`, `block-end span-inline-end`); nil for `none` or an invalid value.
    init?(_ text: String) {
        let w = text.lowercased().split(separator: " ").map(String.init)
        guard !w.isEmpty, w.count <= 2, w != ["none"] else { return nil }
        let parsed = w.compactMap(Self.keyword)
        guard parsed.count == w.count else { return nil }
        if parsed.count == 1 {
            let (a, r) = parsed[0]
            switch a {
            case .x: x = r; y = 0...2
            case .y: y = r; x = 0...2
            case .either: x = r; y = r
            }
            return
        }
        let (a1, r1) = parsed[0], (a2, r2) = parsed[1]
        switch (a1, a2) {
        case (.x, .y), (.x, .either), (.either, .y): x = r1; y = r2
        case (.y, .x), (.y, .either), (.either, .x), (.either, .either): y = r1; x = r2
        default: return nil // two keywords of one axis
        }
    }

    /// The area's rectangle: the grid's lines are the containing block's edges (or the anchor's, when beyond them) and
    /// the anchor's edges.
    func rect(cb: CGRect, anchor a: CGRect) -> CGRect {
        func lines(_ lo: CGFloat, _ hi: CGFloat, _ alo: CGFloat, _ ahi: CGFloat) -> [CGFloat] { [min(lo, alo), alo, ahi, max(hi, ahi)] }
        let lx = lines(cb.minX, cb.maxX, a.minX, a.maxX), ly = lines(cb.minY, cb.maxY, a.minY, a.maxY)
        return CGRect(x: lx[x.lowerBound], y: ly[y.lowerBound], width: lx[x.upperBound + 1] - lx[x.lowerBound], height: ly[y.upperBound + 1] - ly[y.lowerBound])
    }

    /// The `normal` self-alignment an area gives an axis: towards the anchor (start / end), centred in the anchor's
    /// track, anchor-centred when it spans all three.
    static func alignment(_ r: ClosedRange<Int>) -> String {
        switch (r.lowerBound, r.upperBound) {
        case (0, 0), (0, 1): return "end"
        case (2, 2), (1, 2): return "start"
        case (1, 1): return "center"
        default: return "anchor-center"
        }
    }

    var text: String {
        func k(_ r: ClosedRange<Int>, _ s: String, _ e: String) -> String {
            switch (r.lowerBound, r.upperBound) {
            case (0, 0): return s
            case (2, 2): return e
            case (1, 1): return "center"
            case (0, 1): return "span-" + s
            case (1, 2): return "span-" + e
            default: return "span-all"
            }
        }
        return "\(k(y, "top", "bottom")) \(k(x, "left", "right"))"
    }
}

/// The try tactics and option declarations (§5.1, §5.2): which properties a position option sets.
enum NNAnchorTry {
    static let props: [NNProp] = [.top, .right, .bottom, .left, .marginTop, .marginRight, .marginBottom, .marginLeft,
                                  .width, .height, .minWidth, .minHeight, .maxWidth, .maxHeight, .alignSelf, .justifySelf,
                                  .positionArea, .positionAnchor]

    /// The declarations of option `text` over `base` (an area, `--rule` and / or tactics); nil when it names no rule.
    static func apply(_ text: String, base: [NNProp: NNStyleValue], rules: [String: [NNProp: NNStyleValue]]) -> [NNProp: NNStyleValue]? {
        var v = base
        if let area = NNAnchorArea(text) { v[.positionArea] = .keyword(area.text); return v }
        for w in text.split(separator: " ").map(String.init) {
            if w.hasPrefix("--") {
                guard let rule = rules[w] else { return nil }
                for (p, x) in rule { v[p] = x }
            }
        }
        for w in text.split(separator: " ") {
            switch w {
            case "flip-block", "flip-y": flip(&v, vertical: true)
            case "flip-inline", "flip-x": flip(&v, vertical: false)
            case "flip-start": flipStart(&v)
            default: break
            }
        }
        return v
    }

    private static func swap(_ v: inout [NNProp: NNStyleValue], _ a: NNProp, _ b: NNProp) { let x = v[a]; v[a] = v[b]; v[b] = x }

    private static func flip(_ v: inout [NNProp: NNStyleValue], vertical: Bool) {
        let (s, e, ms, me, align) = vertical ? (NNProp.top, NNProp.bottom, NNProp.marginTop, NNProp.marginBottom, NNProp.alignSelf)
            : (.left, .right, .marginLeft, .marginRight, .justifySelf)
        swap(&v, s, e); swap(&v, ms, me)
        let sides = vertical ? ["top": "bottom", "bottom": "top", "start": "end", "end": "start", "self-start": "self-end", "self-end": "self-start"]
            : ["left": "right", "right": "left", "start": "end", "end": "start", "self-start": "self-end", "self-end": "self-start"]
        for p in [s, e] { if case .keyword(let k)? = v[p] { v[p] = .keyword(rewrite(k, sides: sides, flipPercent: true, sizes: [:])) } }
        if case .keyword(let a)? = v[align] {
            let m = ["start": "end", "end": "start", "self-start": "self-end", "self-end": "self-start", "flex-start": "flex-end", "flex-end": "flex-start", "left": "right", "right": "left"]
            v[align] = .keyword(m[a] ?? a)
        }
        if case .keyword(let k)? = v[.positionArea], var area = NNAnchorArea(k) {
            let r = vertical ? area.y : area.x
            let flipped = (2 - r.upperBound)...(2 - r.lowerBound)
            if vertical { area.y = flipped } else { area.x = flipped }
            v[.positionArea] = .keyword(area.text)
        }
    }

    private static func flipStart(_ v: inout [NNProp: NNStyleValue]) {
        swap(&v, .top, .left); swap(&v, .bottom, .right)
        swap(&v, .marginTop, .marginLeft); swap(&v, .marginBottom, .marginRight)
        swap(&v, .width, .height); swap(&v, .minWidth, .minHeight); swap(&v, .maxWidth, .maxHeight)
        swap(&v, .alignSelf, .justifySelf)
        let sides = ["top": "left", "left": "top", "bottom": "right", "right": "bottom"]
        let sizes = ["width": "height", "height": "width", "block": "inline", "inline": "block", "self-block": "self-inline", "self-inline": "self-block"]
        for p in [NNProp.top, .left, .bottom, .right, .width, .height, .minWidth, .minHeight, .maxWidth, .maxHeight, .marginTop, .marginLeft, .marginBottom, .marginRight] {
            if case .keyword(let k)? = v[p], NNAnchorEval.isAnchored(.keyword(k)) { v[p] = .keyword(rewrite(k, sides: sides, flipPercent: false, sizes: sizes)) }
        }
        if case .keyword(let k)? = v[.positionArea], var area = NNAnchorArea(k) {
            (area.x, area.y) = (area.y, area.x)
            v[.positionArea] = .keyword(area.text)
        }
    }

    /// The side (and size) keywords of every anchor() (anchor-size()) in `text` swapped, before each one's fallback.
    static func rewrite(_ text: String, sides: [String: String], flipPercent: Bool, sizes: [String: String]) -> String {
        guard let tokens = NNAnchorEval.tokenize(text) else { return text }
        var out = "", depth = 0
        var stack: [(size: Bool, depth: Int, args: Bool)] = [] // anchor functions open; `args`: the first argument is read
        var prev: NNAnchorEval.Token?
        for t in tokens {
            let inArgs = stack.last.map { $0.args && $0.depth == depth } ?? false
            var piece: String
            switch t {
            case .num(var n, let u):
                if inArgs, flipPercent, u == "%", stack.last?.size == false { n = 100 - n }
                piece = (n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n)) + u
            case .ident(let w): piece = inArgs ? ((stack.last?.size == true ? sizes : sides)[w.lowercased()] ?? w) : w
            case .fn(let f):
                piece = f + "("
                depth += 1
                if f == "anchor" || f == "anchor-size" { stack.append((f == "anchor-size", depth, true)) }
            case .open: piece = "("; depth += 1
            case .close:
                piece = ")"
                if let last = stack.last, last.depth == depth { stack.removeLast() }
                depth -= 1
            case .comma:
                piece = ","
                if let last = stack.last, last.depth == depth { stack[stack.count - 1].args = false }
            case .op(let o): piece = String(o)
            }
            var spaced = prev != nil && t != .close && t != .comma
            if case .fn? = prev { spaced = false }
            if prev == .open { spaced = false }
            out += (spaced ? " " : "") + piece
            prev = t
        }
        return out
    }
}

/// One anchored element's state between passes.
final class NNAnchorState {
    /// The used values the box's Yoga style takes (insets, sizes, margins in px; `auto`).
    var used: [NNProp: NNStyleValue] = [:]
    /// The option chosen (0: the base style), its text (`none` for the base) and the fallbacks list it indexes.
    var option = 0
    var optionText = "none"
    var lastSuccess: Int?
    var fallbacksText = ""
    var hidden = false
    /// A scroll can move it against its anchor (a fixed box; a scroll container between an anchor and its containing
    /// block): the scroll passes place only these.
    var scrolls = true
}

final class NNAnchors {
    /// Elements whose style names anchors, and the positioned ones that use anchor positioning (NNDocument.resolveStyles).
    private var named: [ObjectIdentifier: NNWeakElement] = [:]
    private var anchored: [ObjectIdentifier: NNWeakElement] = [:]
    private var states: [ObjectIdentifier: NNAnchorState] = [:]
    /// The anchors by name during a pass (built on first use, dropped after it).
    private var index: [String: [NNElement]]?
    /// The anchored elements in tree order as the last full pass found them (a scroll pass keeps it).
    private var order: [NNWeakElement] = []
    /// During one box's placement: an anchor it found sits in a scroll container below its containing block.
    private var sawScroller = false
    /// How many boxes the last pass placed (the DOM checks).
    private(set) var lastPlaced = 0

    var isEmpty: Bool { anchored.isEmpty }

    /// Called when an element's style is set.
    func note(_ el: NNElement, _ s: NNComputedStyle) {
        let id = ObjectIdentifier(el)
        if (s[.anchorName].keyword ?? "none") != "none" { named[id] = NNWeakElement(element: el) } else if named[id] != nil { named[id] = nil }
        if Self.usesAnchors(s) {
            anchored[id] = NNWeakElement(element: el)
            if states[id] == nil { let st = NNAnchorState(); states[id] = st; el.anchorState = st }
        } else if anchored[id] != nil {
            if states[id]?.hidden == true, let box = el.box { box.anchorHidden = false; box.view.applyVisibility(s, transition: nil) }
            anchored[id] = nil; states[id] = nil; el.anchorState = nil
        }
    }

    /// A positioned box placed by anchor positioning.
    static func usesAnchors(_ s: NNComputedStyle) -> Bool {
        guard s.display != "none", let p = s[.position].keyword, p == "absolute" || p == "fixed" else { return false }
        if (s[.positionArea].keyword ?? "none") != "none" || s[.justifySelf].keyword == "anchor-center" || s[.alignSelf].keyword == "anchor-center" { return true }
        if let a = s[.positionAnchor].keyword, a.hasPrefix("--") || a.hasPrefix("attr(") { return true }
        return NNAnchorTry.props.contains { NNAnchorEval.isAnchored(s[$0]) }
    }

    /// `el`'s style with its used anchor values (the box's Yoga style).
    func usedStyle(_ el: NNElement, _ s: NNComputedStyle) -> NNComputedStyle { Self.used(el, s) }

    /// (the same without the document: what NNBox.positionedStyle reads while its owner is laid out)
    static func used(_ el: NNElement, _ s: NNComputedStyle) -> NNComputedStyle {
        guard let st = el.anchorState, !st.used.isEmpty else { return s }
        var m = s
        for (p, v) in st.used { m[p] = v }
        return m
    }

    /// The option an anchored query container's anchor pass chose (`none`: its own style).
    func option(of el: NNElement) -> String { states[ObjectIdentifier(el)]?.optionText ?? "none" }

    // MARK: - The pass

    /// After a layout: every anchored box placed again (`scrolled`: after a scroll, only those a scroll can move); true
    /// when a used style changed (the document syncs and lays out once more) or an anchored container's option did (its
    /// dependents restyle).
    func update(_ doc: NNDocument, scrolled: Bool = false) -> Bool {
        guard !anchored.isEmpty else { return false }
        index = nil
        defer { index = nil }
        var changed = false
        var els: [NNElement] = []
        lastPlaced = 0
        if scrolled {
            els = order.compactMap { r in r.element.flatMap { states[ObjectIdentifier($0)]?.scrolls == true && doc.isConnected($0) ? $0 : nil } }
            if els.isEmpty { return false }
        } else {
            // tree order (one walk of the document; chains of anchored anchors settle in one pass)
            for (id, ref) in anchored where ref.element == nil { anchored[id] = nil; states[id] = nil }
            var left = anchored.count
            func walk(_ e: NNElement) {
                if anchored[ObjectIdentifier(e)] != nil { els.append(e); left -= 1 }
                for c in e.children where left > 0 && !c.isText { walk(c) }
            }
            if let root = doc.root { walk(root) }
            order = els.map { NNWeakElement(element: $0) }
        }
        for el in els {
            guard let st = states[ObjectIdentifier(el)], let s = el.style, let box = el.box, box.owner === el, !box.layoutFrame.isNull else { continue }
            sawScroller = false
            lastPlaced += 1
            let r = place(el, box, s, st, doc)
            st.scrolls = sawScroller || s[.position].keyword == "fixed" || box.inFixedLayer || Self.crossesScroller(el, upTo: Self.containingBlockElement(el))
            if !Self.same(r.used, st.used) {
                st.used = r.used
                box.placement = nil
                doc.markNeedsSync(el)
                changed = true
            }
            if r.optionText != st.optionText {
                st.optionText = r.optionText
                if (s[.containerType].keyword ?? "").split(separator: " ").contains("anchored") { doc.markContainerDependents(el); changed = true }
            }
            st.option = r.option
            if r.hidden != st.hidden { st.hidden = r.hidden; box.anchorHidden = r.hidden; box.view.applyVisibility(s, transition: nil) }
        }
        return changed
    }

    /// Equal used values (lengths within 0.01 px: frames read back from layout carry float noise).
    static func same(_ a: [NNProp: NNStyleValue], _ b: [NNProp: NNStyleValue]) -> Bool {
        guard a.count == b.count else { return false }
        for (p, v) in a {
            guard let w = b[p] else { return false }
            if case .number(let x) = v, case .number(let y) = w { if abs(x - y) > 0.01 { return false } } else if v != w { return false }
        }
        return true
    }

    private struct Result { var used: [NNProp: NNStyleValue]; var option: Int; var optionText: String; var hidden: Bool }

    private func place(_ el: NNElement, _ box: NNBox, _ s: NNComputedStyle, _ st: NNAnchorState, _ doc: NNDocument) -> Result {
        let fixed = s[.position].keyword == "fixed"
        guard let cb = containingBlock(box, fixed: fixed, doc) else { return Result(used: st.used, option: st.option, optionText: st.optionText, hidden: st.hidden) }
        var base: [NNProp: NNStyleValue] = [:]
        for p in NNAnchorTry.props { base[p] = s[p] }
        let fallbacks = s[.positionTryFallbacks].keyword ?? "none"
        if fallbacks != st.fallbacksText { st.fallbacksText = fallbacks; st.lastSuccess = nil }
        let texts = ["none"] + (fallbacks == "none" ? [] : fallbacks.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) })
        let rules = doc.styles.positionTry
        let em = s[.fontSize].number ?? 16, rem = doc.styles.rem
        let edges = (h: Double(NNYoga.horizontalEdges(box.yoga)),
                     v: Double(YGNodeLayoutGetPadding(box.yoga, .top) + YGNodeLayoutGetPadding(box.yoga, .bottom) + YGNodeLayoutGetBorder(box.yoga, .top) + YGNodeLayoutGetBorder(box.yoga, .bottom)))
        let natural = CGSize(width: min(NNIntrinsic.maxContentWidth(box), max(cb.width, 0)), height: box.layoutFrame.height)
        let here = docRect(box, doc) ?? .zero
        var options: [(index: Int, text: String, p: Placed)] = []
        for (i, text) in texts.enumerated() {
            guard let decls = i == 0 ? base : NNAnchorTry.apply(text, base: base, rules: rules) else { continue }
            let anchorName = decls[.positionAnchor]?.keyword ?? "auto"
            let defaultAnchor = anchorRect(named: anchorName, for: el, doc)
            let lookup: (String?) -> CGRect? = { [unowned self] name in name == nil ? defaultAnchor : self.anchorRect(named: name!, for: el, doc) }
            options.append((i, text, Self.placed(decls, cb: cb, defaultAnchor: defaultAnchor, lookup: lookup, attr: { el.declarationAttribute($0) },
                                                 em: em, rem: rem, natural: natural, minWidth: { NNIntrinsic.minContentWidth(box) }, here: here,
                                                 borderBox: s[.boxSizing].keyword != "content-box", edges: edges)))
        }
        guard !options.isEmpty else { return Result(used: [:], option: 0, optionText: "none", hidden: false) }
        // position-try-order: by the size of each option's inset-modified containing block, largest first (stable)
        let order = s[.positionTryOrder].keyword ?? "normal"
        if order != "normal" {
            let key: (Placed) -> CGFloat = order == "most-width" || order == "most-inline-size" ? { $0.imcb.width } : { $0.imcb.height }
            options = options.enumerated().sorted { a, b in key(a.element.p) != key(b.element.p) ? key(a.element.p) > key(b.element.p) : a.offset < b.offset }.map(\.element)
        }
        // the last successful option while it still fits, else the first that fits; none: the last successful (or the first)
        var chosen = options.first { $0.index == st.lastSuccess && $0.p.fits }
        if chosen == nil { chosen = options.first { $0.p.fits } }
        let fits = chosen != nil
        if let c = chosen { st.lastSuccess = c.index }
        let pick = chosen ?? options.first { $0.index == st.lastSuccess } ?? options[0]
        let visibility = s[.positionVisibility].keyword ?? "anchor-visible"
        var hidden = false
        if visibility.contains("no-overflow"), !fits { hidden = true }
        let defaultName = pick.index == 0 ? (base[.positionAnchor]?.keyword ?? "auto") : (NNAnchorTry.apply(pick.text, base: base, rules: rules)?[.positionAnchor]?.keyword ?? "auto")
        let anchorEl = anchorElement(named: defaultName, for: el, doc)
        if visibility.contains("anchor-valid"), anchorEl == nil, pick.p.usesDefault { hidden = true }
        if visibility.contains("anchor-visible"), let a = anchorEl, clippedAway(a, positioned: el, fixed: fixed, doc) { hidden = true }
        return Result(used: pick.p.used, option: pick.index, optionText: pick.index == 0 ? "none" : pick.text.split(separator: " ").joined(separator: "/"), hidden: hidden)
    }

    struct Placed {
        var used: [NNProp: NNStyleValue]
        var imcb: CGRect
        var fits: Bool
        var usesDefault: Bool
    }

    /// One option's used values and whether its margin box fits its inset-modified containing block (§5.3).
    /// `natural`: the box's max-content width (at most the containing block's) and laid-out height; `minWidth`: its
    /// min-content width (asked only when the max-content one does not fit).
    static func placed(_ d: [NNProp: NNStyleValue], cb: CGRect, defaultAnchor: CGRect?, lookup: @escaping (String?) -> CGRect?,
                       attr: @escaping (String) -> String?, em: Double, rem: Double, natural: CGSize, minWidth: () -> CGFloat = { 0 },
                       here: CGRect, borderBox: Bool, edges: (h: Double, v: Double)) -> Placed {
        let areaText = d[.positionArea]?.keyword ?? "none"
        let area = defaultAnchor.flatMap { a in NNAnchorArea(areaText).map { ($0, $0.rect(cb: cb, anchor: a)) } }
        let region = area?.1 ?? cb
        var used: [NNProp: NNStyleValue] = [:]
        var usesDefault = area != nil
        let cx = NNAnchorEval.Context(cb: region, anchor: { name in if name == nil { usesDefault = true }; return lookup(name) }, attr: attr, em: em, rem: rem)
        func resolve(_ p: NNProp) -> NNStyleValue {
            let v = d[p] ?? NNProp.initial[p.rawValue]
            guard NNAnchorEval.isAnchored(v) else { return v }
            if let px = NNAnchorEval.length(v.keyword!, prop: p, cx) { return .number(px) }
            // invalid at computed-value time: as `unset` (insets and sizes auto, max sizes none, margins 0)
            switch p {
            case .maxWidth, .maxHeight: return .keyword("none")
            case .marginTop, .marginRight, .marginBottom, .marginLeft: return .number(0)
            default: return .keyword("auto")
            }
        }
        var fits = true, imcb = CGRect.zero
        for vertical in [false, true] {
            let (sP, eP, msP, meP, szP, minP, maxP, alP) = vertical
                ? (NNProp.top, NNProp.bottom, NNProp.marginTop, NNProp.marginBottom, NNProp.height, NNProp.minHeight, NNProp.maxHeight, NNProp.alignSelf)
                : (.left, .right, .marginLeft, .marginRight, .width, .minWidth, .maxWidth, .justifySelf)
            let lo = Double(vertical ? region.minY : region.minX), hi = Double(vertical ? region.maxY : region.maxX)
            let cbLo = Double(vertical ? cb.minY : cb.minX)
            let basis = hi - lo
            func px(_ v: NNStyleValue, _ b: Double = basis) -> Double? {
                switch v { case .number(let n): return n; case .percent(let p): return p / 100 * b; default: return nil }
            }
            let sV = resolve(sP), eV = resolve(eP), msV = resolve(msP), meV = resolve(meP), szV = resolve(szP), minV = resolve(minP), maxV = resolve(maxP)
            var sIn = px(sV), eIn = px(eV)
            if area != nil { sIn = sIn ?? 0; eIn = eIn ?? 0 } // auto insets are 0 in an area
            let ms = px(msV, Double(cb.width)) ?? 0, me = px(meV, Double(cb.width)) ?? 0
            let ilo = lo + (sIn ?? 0), ihi = hi - (eIn ?? 0)
            let edge = vertical ? edges.v : edges.h
            let toBorder = { (x: Double) in borderBox ? x : x + edge } // a used size in the box's box-sizing → its border box
            let fromBorder = { (x: Double) in borderBox ? x : max(0, x - edge) }
            var size = px(szV).map(toBorder)
            if let m = px(minV).map(toBorder) { size = size.map { max($0, m) } }
            if let m = px(maxV).map(toBorder) { size = size.map { min($0, m) } }
            let measured = Double(vertical ? natural.height : natural.width)
            let alignText = d[alP]?.keyword ?? "normal", unsafe = alignText.hasPrefix("unsafe ")
            var align = alignText.replacingOccurrences(of: "safe ", with: "").replacingOccurrences(of: "unsafe ", with: "")
            if align == "auto" || align == "normal" { align = area.map { NNAnchorArea.alignment(vertical ? $0.0.y : $0.0.x) } ?? "normal" }
            if ["self-start", "flex-start", "left", "top"].contains(align) { align = "start" }
            if ["self-end", "flex-end", "right", "bottom"].contains(align) { align = "end" }
            let aligned = ["start", "end", "center", "anchor-center"].contains(align) || align == "stretch" && area != nil
            var pos: Double, sz: Double
            if !aligned {
                // the insets as written (Yoga places the box): both set with an auto size stretch it between them
                sz = size ?? (sIn != nil && eIn != nil ? max(0, ihi - ilo - ms - me) : measured)
                if let s = sIn { pos = lo + s + ms } else if let e = eIn { pos = hi - e - me - sz } else { pos = Double(vertical ? here.minY : here.minX) }
                used[sP] = sV; used[eP] = eV
                if area != nil { used[sP] = .number(sIn! + lo - cbLo); used[eP] = .number(eIn! + Double(vertical ? cb.maxY : cb.maxX) - hi) }
                if let s = size, NNAnchorEval.isAnchored(d[szP] ?? .keyword("auto")) { used[szP] = .number(fromBorder(s)) } else if szV != d[szP] { used[szP] = szV }
            } else {
                let avail = max(0, ihi - ilo - ms - me)
                // an auto size: fit-content across (min(max-content, max(min-content, the room)): CSS 2.1 §10.3.7), the
                // content's height down; neither is cut to the room: a box that does not fit takes another option or is
                // shifted (below)
                if let size { sz = size } else if align == "stretch" { sz = avail } else {
                    sz = vertical || measured <= avail ? measured : max(avail, min(measured, Double(minWidth())))
                    if let m = px(maxV).map(toBorder) { sz = min(sz, m) } // (a percentage of the area's size)
                    if let m = px(minV).map(toBorder) { sz = max(sz, m) }
                }
                switch align {
                case "start": pos = ilo + ms
                case "end": pos = ihi - me - sz
                case "center": pos = (ilo + ihi) / 2 - sz / 2
                case "stretch": pos = ilo + ms
                default: // anchor-center: on the default anchor's centre, kept inside its containing block when it fits
                    if let a = defaultAnchor {
                        usesDefault = true
                        pos = Double(vertical ? a.midY : a.midX) - sz / 2
                        if sz <= avail { pos = min(max(pos, ilo + ms), ihi - me - sz) }
                    } else { pos = (ilo + ihi) / 2 - sz / 2 }
                }
                used[sP] = .number(pos - ms - cbLo)
                used[eP] = .keyword("auto")
                if size != nil || align == "stretch" { used[szP] = .number(fromBorder(sz)) }
                else if !vertical {
                    // fit-content: the width at most that (a content-sized height is the content's)
                    let cap = fromBorder(max(avail, sz))
                    used[maxP] = .number(px(maxV).map { min($0, cap) } ?? cap)
                } else if let m = px(maxV) { used[maxP] = .number(m) }
            }
            if px(msV, Double(cb.width)) != nil || NNAnchorEval.isAnchored(d[msP] ?? .number(0)) || area != nil { used[msP] = .number(ms) }
            if px(meV, Double(cb.width)) != nil || NNAnchorEval.isAnchored(d[meP] ?? .number(0)) || area != nil { used[meP] = .number(me) }
            for p in [minP, maxP] where used[p] == nil && NNAnchorEval.isAnchored(d[p] ?? .keyword("auto")) {
                used[p] = px(resolve(p)).map { .number(fromBorder(toBorder($0))) } ?? resolve(p)
            }
            // the margin box within the inset-modified containing block (a box at its static position fits there)
            let staticAxis = !aligned && sIn == nil && eIn == nil
            let overflows = pos - ms < ilo - 0.5 || pos + sz + me > ihi + 0.5
            if !staticAxis, overflows { fits = false }
            // the default overflow alignment: an aligned box that overflows its inset-modified containing block is shifted
            // into its containing block (with an area: the grid, which takes in an anchor beyond it) as little as it
            // takes, or to its start when it is larger (§3.1, Position 3 §4.4; Chrome); not when `unsafe`
            if aligned, overflows, !unsafe {
                var bLo = cbLo, bHi = Double(vertical ? cb.maxY : cb.maxX)
                if area != nil, let a = defaultAnchor { bLo = min(bLo, Double(vertical ? a.minY : a.minX)); bHi = max(bHi, Double(vertical ? a.maxY : a.maxX)) }
                pos = sz + ms + me <= bHi - bLo + 0.5 ? min(max(pos, bLo + ms), bHi - me - sz) : bLo + ms
                used[sP] = .number(pos - ms - cbLo)
            }
            if vertical { imcb.origin.y = CGFloat(ilo); imcb.size.height = CGFloat(max(0, ihi - ilo)) } else { imcb.origin.x = CGFloat(ilo); imcb.size.width = CGFloat(max(0, ihi - ilo)) }
        }
        return Placed(used: used, imcb: imcb, fits: fits, usesDefault: usesDefault)
    }

    // MARK: - Geometry

    /// A box's border box in document coordinates: its frames summed up the box tree, inner scroll offsets out; a box
    /// in the fixed layer is placed in the viewport (the page's scroll offset in).
    func docRect(_ box: NNBox, _ doc: NNDocument) -> CGRect? {
        guard !box.layoutFrame.isNull else { return nil }
        var r = box.layoutFrame
        var cur = box.parentBox, last = box
        while let p = cur {
            r.origin.x += p.layoutFrame.minX; r.origin.y += p.layoutFrame.minY
            let o = Self.scrollOffset(p)
            r.origin.x -= o.x; r.origin.y -= o.y
            last = p; cur = p.parentBox
        }
        if last === doc.positioning.fixedRoot || last === doc.topLayer.positioning.fixedRoot || last.inFixedLayer {
            r.origin.x += doc.visibleRect.minX; r.origin.y += doc.visibleRect.minY
        }
        return r
    }

    static func scrollOffset(_ box: NNBox) -> CGPoint {
        if let s = box.view.contentHost as? UIScrollView { return s.contentOffset }
        return box.view.scriptOffset
    }

    /// The containing block's padding box (document coordinates): the viewport for a fixed box, else the box's
    /// absolute containing block (NNYoga.absoluteBlock) in its parent.
    private func containingBlock(_ box: NNBox, fixed: Bool, _ doc: NNDocument) -> CGRect? {
        if fixed || box.inFixedLayer {
            return CGRect(x: doc.visibleRect.minX, y: doc.visibleRect.minY, width: CGFloat(doc.env.width), height: CGFloat(doc.env.height))
        }
        guard let parent = box.parentBox, let block = NNYoga.absoluteBlock(box), let p = docRect(parent, doc) else { return nil }
        let o = Self.scrollOffset(parent)
        var r = block.box
        if let place = box.placement, place.initialBlock { r.size = CGSize(width: place.viewportWidth, height: place.viewportHeight) } // (NNBox.absoluteBlock)
        return r.offsetBy(dx: p.minX - o.x, dy: p.minY - o.y)
    }

    /// The acceptable anchor element `name` refers to for `positioned` (§2): `auto` / `normal` its implicit anchor (a
    /// popover's invoker), a name the last element in tree order with that anchor-name that is laid out, not the
    /// positioned element or inside it, in its containing block's subtree and in its anchor-scope.
    func anchorElement(named name: String, for positioned: NNElement, _ doc: NNDocument) -> NNElement? {
        let a = findAnchor(named: name, for: positioned, doc)
        if let a, !sawScroller, Self.crossesScroller(a, upTo: Self.containingBlockElement(positioned)) { sawScroller = true }
        return a
    }

    /// An element between `e` and `cb` (the initial containing block when nil; the root and <body> left out: their
    /// overflow is the viewport's) that clips or scrolls its content.
    static func crossesScroller(_ e: NNElement, upTo cb: NNElement?) -> Bool {
        var cur = e.parent
        while let p = cur, p !== cb, p.parent != nil, p.tag != "body" {
            if let s = p.style, (s[.overflowX].keyword ?? "visible") != "visible" || (s[.overflowY].keyword ?? "visible") != "visible" { return true }
            cur = p.parent
        }
        return false
    }

    private func findAnchor(named name: String, for positioned: NNElement, _ doc: NNDocument) -> NNElement? {
        if name == "auto" || name == "normal" { return doc.topLayer.invoker(of: positioned) }
        guard name.hasPrefix("--") || name.hasPrefix("attr(") else { return nil }
        let wanted = name.hasPrefix("attr(") ? attrName(name, positioned) : name
        guard let wanted else { return nil }
        let cbEl = Self.containingBlockElement(positioned)
        var best: NNElement?
        for e in candidates(wanted, positioned) {
            guard e !== positioned, let s = e.style, Self.names(s, e).contains(wanted), let b = e.box, b.owner === e,
                  !b.layoutFrame.isNull, doc.isConnected(e), !Self.isAncestor(positioned, of: e) else { continue }
            if let cbEl, !Self.isAncestor(cbEl, of: e) { continue }
            if !inScope(e, wanted, positioned) { continue }
            if let p = s[.position].keyword, p == "absolute" || p == "fixed", !NNStacking.precedes(e, positioned) { continue }
            if best == nil || NNStacking.precedes(best!, e) { best = e }
        }
        return best
    }

    /// The elements that may be `positioned`'s anchor `name`: inside the anchor-scope that covers the name around it (a
    /// list row's own anchors: no scan of every row's), else every element with the name.
    private func candidates(_ name: String, _ positioned: NNElement) -> [NNElement] {
        var cur: NNElement? = positioned
        while let e = cur {
            if Self.scopes(e, name) {
                var out: [NNElement] = []
                func walk(_ x: NNElement) { if named[ObjectIdentifier(x)] != nil { out.append(x) }; for c in x.children where !c.isText { walk(c) } }
                walk(e)
                return out
            }
            cur = e.parent
        }
        if index == nil {
            var m: [String: [NNElement]] = [:]
            for ref in named.values { if let e = ref.element, let s = e.style { for n in Self.names(s, e) { m[n, default: []].append(e) } } }
            index = m
        }
        return index?[name] ?? []
    }

    /// `e`'s anchor-scope covers `name`.
    private static func scopes(_ e: NNElement, _ name: String) -> Bool {
        guard let k = e.style?[.anchorScope].keyword, k != "none" else { return false }
        return k == "all" || k.split(separator: ",").contains { w in
            let t = w.trimmingCharacters(in: .whitespaces)
            if t.hasPrefix("attr(") { return e.declarationAttribute(t.dropFirst(5).prefix { $0 != ")" }.trimmingCharacters(in: .whitespaces))?.trimmingCharacters(in: .whitespaces) == name }
            return t == name
        }
    }

    func anchorRect(named name: String, for positioned: NNElement, _ doc: NNDocument) -> CGRect? {
        anchorElement(named: name, for: positioned, doc).flatMap { $0.box.flatMap { docRect($0, doc) } }
    }

    private func attrName(_ text: String, _ el: NNElement) -> String? {
        let attr = text.dropFirst(5).prefix { $0 != ")" }.trimmingCharacters(in: .whitespaces)
        let v = el.declarationAttribute(attr)?.trimmingCharacters(in: .whitespaces)
        return v?.hasPrefix("--") == true ? v : nil
    }

    private static func names(_ s: NNComputedStyle, _ e: NNElement) -> [String] {
        guard let k = s[.anchorName].keyword, k != "none" else { return [] }
        return k.split(separator: ",").compactMap { part -> String? in
            let w = part.trimmingCharacters(in: .whitespaces)
            if w.hasPrefix("attr(") {
                let a = w.dropFirst(5).prefix { $0 != ")" }.trimmingCharacters(in: .whitespaces)
                return e.declarationAttribute(a)?.trimmingCharacters(in: .whitespaces)
            }
            return w
        }
    }

    /// The nearest ancestor (or the element) whose anchor-scope covers `name` must contain the positioned element too.
    private func inScope(_ anchor: NNElement, _ name: String, _ positioned: NNElement) -> Bool {
        var cur: NNElement? = anchor
        while let e = cur {
            if Self.scopes(e, name) { return e === positioned || Self.isAncestor(e, of: positioned) }
            cur = e.parent
        }
        return true
    }

    static func isAncestor(_ a: NNElement, of e: NNElement) -> Bool {
        var cur = e.parent
        while let p = cur { if p === a { return true }; cur = p.parent }
        return false
    }

    /// The element whose box is an absolute box's containing block (nil: the initial one), a fixed box's: nil.
    static func containingBlockElement(_ el: NNElement) -> NNElement? {
        guard el.style?[.position].keyword == "absolute" else { return nil }
        var cur = el.parent
        while let p = cur {
            if let s = p.style, NNStacking.isContainingBlock(s, root: p.parent == nil) { return p.parent == nil ? nil : p }
            cur = p.parent
        }
        return nil
    }

    /// `anchor-visible`: the anchor is clipped away by a clipping box between it and the positioned box's containing
    /// block (an inner scroll container; for a fixed box the viewport too).
    private func clippedAway(_ anchor: NNElement, positioned: NNElement, fixed: Bool, _ doc: NNDocument) -> Bool {
        guard let box = anchor.box, var visible = docRect(box, doc) else { return false }
        let cbEl = Self.containingBlockElement(positioned)
        var cur = anchor.parent
        while let p = cur, p !== cbEl {
            if let s = p.style, let b = p.box, b.owner === p, let r = docRect(b, doc) {
                // an overflow other than visible clips on its axis (hidden, clip, a scroll container's scrollport)
                let cx = (s[.overflowX].keyword ?? "visible") != "visible", cy = (s[.overflowY].keyword ?? "visible") != "visible"
                if cx { let lo = max(visible.minX, r.minX), hi = min(visible.maxX, r.maxX); if hi <= lo { return true }; visible.origin.x = lo; visible.size.width = hi - lo }
                if cy { let lo = max(visible.minY, r.minY), hi = min(visible.maxY, r.maxY); if hi <= lo { return true }; visible.origin.y = lo; visible.size.height = hi - lo }
            }
            cur = p.parent
        }
        if fixed || positioned.box?.inFixedLayer == true {
            let port = CGRect(x: doc.visibleRect.minX, y: doc.visibleRect.minY, width: CGFloat(doc.env.width), height: CGFloat(doc.env.height))
            let v = visible.intersection(port)
            if v.isNull || v.width <= 0 && v.height <= 0 { return true }
        }
        return false
    }
}

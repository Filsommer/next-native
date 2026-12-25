// CSS counters (CSS Lists 3 §4), the pure part (the document's pass: DOM/NNDocument+Counters.swift): `counter-reset`, `counter-increment` and `counter-set`, inherited in tree order, and
// the implicit `list-item` counter (an `ol`/`ul`/`menu` resets it, `<ol start reversed>` included; a list item increments
// it, by -1 in a reversed `ol`; `<li value>` sets it). Evaluated after the styles are resolved, over the whole tree, in
// documents that use counters (NNStyleTable.usesCounters, or an inline counter property): the ::before/::after `content`
// (counter(), counters()) and the list items' markers (listOrdinal) take their values. Other documents keep the cheaper
// path: content counters are 1 and markers count their list (NNListMarker.ordinals).
// Elements without a box (`display: none`) neither change nor carry counters; ::before is the element's first child and
// ::after its last, as in the CSS counters algorithm. Style containment (CSS Contain 2 §3.3) seals the counters an
// element's subtree inherits: changing one there creates a new counter, which does not leave the subtree.

import Foundation

struct NNCounter {
    let name: String
    /// The element (or pseudo-element) that created it, and that element's parent: a later sibling's reset replaces it.
    let creator: ObjectIdentifier, creatorParent: ObjectIdentifier?
    var value: Int
    /// Inherited into an element with style containment: read-only inside it (an increment or a set there creates a
    /// new counter, CSS Contain 2 §3.3).
    var sealed = false
}

enum NNCounters {
    /// `name [integer]` pairs of a counter property's computed value (`none`: none); `byDefault` when the integer is omitted.
    static func pairs(_ v: NNStyleValue, byDefault: Int) -> [(name: String, value: Int)] {
        guard case .keyword(let text) = v, text != "none" else { return [] }
        var out: [(name: String, value: Int)] = []
        for w in text.split(separator: " ") {
            if let n = Int(w), !out.isEmpty { out[out.count - 1].value = clamp(n) }
            else if isName(w) { out.append((String(w), byDefault)) }
            else { return [] } // not a <custom-ident> (`- -` from `var(--dash)-`): the declaration is invalid
        }
        return out
    }

    /// An identifier: a letter, `_` or non-ASCII first, or `-` then one of those or `-` (CSS Syntax 3 §4.3.9).
    private static func isName(_ w: Substring) -> Bool {
        func start(_ c: Character) -> Bool { c.isLetter || c == "_" || !c.isASCII }
        guard let f = w.first else { return false }
        if f == "-" { return w.dropFirst().first.map { start($0) || $0 == "-" } ?? false }
        return start(f)
    }

    /// Counter values are 32-bit integers in browsers (Chrome clamps).
    static func clamp(_ n: Int) -> Int { min(max(n, Int(Int32.min)), Int(Int32.max)) }

    /// An `<ol start>` / `<li value>` attribute as HTML's rules for parsing integers read it (HTML §2.3.4.1, as Chrome:
    /// leading whitespace, a sign, the leading digits; nil when none or out of the 32-bit range, which the list then
    /// ignores: `ol.start` stays 1). A number prop is the text React writes (`String(n)`: `2.5` → 2, `1e21` → "1e+21").
    static func htmlInteger(_ v: NNValue?) -> Int? {
        if let n = v?.number {
            guard n.isFinite else { return nil } // "NaN", "Infinity"
            let m = abs(n) >= 1e21 ? (n / pow(10, floor(log10(abs(n))))).rounded(.towardZero) : n.rounded(.towardZero)
            return abs(m) <= Double(Int32.max) || m == Double(Int32.min) ? Int(m) : nil
        }
        guard let s = v?.string else { return nil }
        var u = Substring(s).drop { " \t\n\r\u{0C}".contains($0) }, sign = 1
        if let f = u.first, f == "-" || f == "+" { sign = f == "-" ? -1 : 1; u = u.dropFirst() }
        let all = u.prefix { $0.isASCII && $0.isNumber }, digits = all.drop { $0 == "0" }
        guard !all.isEmpty, digits.count <= 10 else { return nil }
        let n = (Int(digits) ?? 0) * sign
        return n == clamp(n) ? n : nil
    }

    /// Whether a `content` value reads counters.
    static func reads(_ content: NNStyleValue) -> Bool {
        guard case .list(let parts) = content else { return false }
        return parts.contains { if case .list(let f) = $0, let k = f.first?.keyword { return k == "counter" || k == "counters" }; return false }
    }

    /// The element's counters set (CSS Lists 3 §4.4.1): its parent's, the counters of its preceding sibling it does not
    /// have yet (a counter of the name it has only sealed included: one its sibling created in the contained subtree),
    /// and the values of the element immediately preceding it in tree order.
    static func inherit(parent: [NNCounter], sibling: [NNCounter]?, preceding: [NNCounter]) -> [NNCounter] {
        var set = parent
        for c in sibling ?? [] where !c.sealed && set.last(where: { $0.name == c.name })?.sealed ?? true { set.append(c) }
        for i in set.indices {
            if let v = preceding.last(where: { $0.name == set[i].name && $0.creator == set[i].creator }) { set[i].value = v.value }
        }
        return set
    }

    /// A new counter on the element (§4.4.2): it replaces the innermost one of that name when the element or a previous
    /// sibling created that one.
    static func instantiate(_ name: String, _ value: Int, creator: ObjectIdentifier, parent: ObjectIdentifier?, in set: inout [NNCounter]) {
        if let i = set.lastIndex(where: { $0.name == name }), set[i].creator == creator || (parent != nil && set[i].creatorParent == parent) {
            set.remove(at: i)
        }
        set.append(NNCounter(name: name, creator: creator, creatorParent: parent, value: value))
    }

    /// Reset, then increment, then set (a counter an increment or set names that the element does not have is
    /// instantiated at 0 first). `list`: the implicit list-item changes of an HTML list element or list item.
    static func apply(_ s: NNComputedStyle, list: (reset: Int?, increment: Int?, set: Int?), creator: ObjectIdentifier,
                      parent: ObjectIdentifier?, to set: inout [NNCounter]) {
        var resets = pairs(s[.counterReset], byDefault: 0), increments = pairs(s[.counterIncrement], byDefault: 1)
        var sets = pairs(s[.counterSet], byDefault: 0)
        if let r = list.reset, !resets.contains(where: { $0.name == "list-item" }) { resets.append(("list-item", r)) }
        if let n = list.increment, !increments.contains(where: { $0.name == "list-item" }) { increments.append(("list-item", n)) }
        if let v = list.set, !sets.contains(where: { $0.name == "list-item" }) { sets.append(("list-item", v)) }
        for (name, value) in resets { instantiate(name, value, creator: creator, parent: parent, in: &set) }
        for (name, value) in increments {
            if set.last(where: { $0.name == name })?.sealed ?? true { instantiate(name, 0, creator: creator, parent: parent, in: &set) }
            let i = set.lastIndex { $0.name == name }!
            // an increment past the 32-bit range is not applied (Blink: the value stays at the last one in range)
            if set[i].value + value == clamp(set[i].value + value) { set[i].value += value }
        }
        for (name, value) in sets {
            if set.last(where: { $0.name == name })?.sealed ?? true { instantiate(name, 0, creator: creator, parent: parent, in: &set) }
            set[set.lastIndex { $0.name == name }!].value = value
        }
    }
}

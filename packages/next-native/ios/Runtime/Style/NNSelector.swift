// Structural conditions of style entries (the 4th entry field, styles.md §4; built by the converter's
// selectors.ts): attributes (ids are `[id=x]`), :first-child/:last-child/:only-child/:nth-child()/:nth-last-child(), the
// `-of-type` forms, `:nth-child(An+B of S)`, :empty, :root, :lang(), :not(S), a chain of relations to other elements
// (`.group:hover *`, `.peer[data-on] ~ *`, `.space-y-2 > *`, `.a > .b .c`) and :has() (several, on the subject or on a
// related element: `.group/alert:has(>svg) *`). Matched against any element exposing NNStyleNode, so this stays
// Foundation-only and testable on macOS.

import Foundation

/// What selector matching needs from an element (NNElement in the app, test nodes in Tests/Style).
public protocol NNStyleNode: AnyObject {
    var styleTag: String { get }
    func hasClass(_ name: String) -> Bool
    /// Attribute value as the DOM would serialize it (`data-on={true}` → "true"), nil when absent.
    func styleAttribute(_ name: String) -> String?
    var styleState: NNElementState { get }
    /// Parent element for selectors: native wrappers (`nn-island`…) are transparent.
    var styleParent: NNStyleNode? { get }
    /// Element children for selectors (text nodes excluded, native wrappers flattened).
    var styleChildren: [NNStyleNode] { get }
    /// Index among the parent's style children and their count, when the parent knows them without the children
    /// existing (rows of a virtual list: only those near the viewport are built); nil to count `styleChildren`.
    var styleSiblingPosition: (index: Int, count: Int)? { get }
    /// `:empty`: no element children and no text.
    var styleIsEmpty: Bool { get }
    /// Which element this is (nodes standing for one element, a `<use>` instance's, are the same node).
    var styleIdentity: ObjectIdentifier { get }
    /// `:dir()`: the element's own direction (`dir` ltr or rtl; dir=auto's and <bdi>'s from their text), nil to take
    /// its parent's.
    var styleDirection: String? { get }
    /// A web island's stand-in (`nn-web`): its page's answers to the table's island queries (`q`), by query: bits
    /// NNSelector.islandAny / Root / First / Last; nil for other elements, and for an island before its page answered
    /// (it then matches as the element it is natively).
    var styleIslandQueries: [String: UInt8]? { get }
}

extension NNStyleNode {
    public var styleSiblingPosition: (index: Int, count: Int)? { nil }
    public var styleIsEmpty: Bool { styleChildren.isEmpty }
    public var styleIdentity: ObjectIdentifier { ObjectIdentifier(self) }
    public var styleIslandQueries: [String: UInt8]? { nil }
    public var styleDirection: String? { // without a document's text, dir=auto counts as ltr
        switch styleAttribute("dir")?.lowercased() { case "rtl"?: return "rtl"; case "ltr"?, "auto"?: return "ltr"; default: return nil }
    }
}

struct NNSelector {
    /// What a web island's page answers per query (island.js `islandQueries`): an element of it matches (any depth), a
    /// root matches, the first root does, the last root does.
    static let islandAny: UInt8 = 1, islandRoot: UInt8 = 2, islandFirst: UInt8 = 4, islandLast: UInt8 = 8

    struct Compound {
        /// Its match reads the element's position among its siblings (structural pseudos, `+`/`~` relations, sibling :has()).
        var testsPosition: Bool {
            pseudos.contains { if case .nth = $0.0 { return true }; if case .only = $0.0 { return true }; return false } || !nthOf.isEmpty
                || relations.contains { $0.combinator == "+" || $0.combinator == "~" } || has.contains { $0.combinator == "+" || $0.combinator == "~" }
        }

        /// The element may match the compound: its tag and classes (an ancestor flagged for `positionAncestors`).
        func mayMatch(_ node: NNStyleNode) -> Bool { (tag == nil || tag == node.styleTag) && classes.allSatisfy(node.hasClass) }
        /// Its descendant `:has()` arguments (`html:has([data-x])`: `[data-x]`), and the attributes a compound reads: for
        /// NNWebIslandView.rootHas (here: walking `has` in a main-actor body makes Swift infer Compound's Sendable in a cycle).
        var descendantHas: [Compound] { has.compactMap { $0.combinator == " " && !$0.negated ? $0.2 : nil } }
        var attributeNames: [String] { attributes.map { $0.name } }

        /// `nth`: An+B among the siblings (`fromEnd`: counted from the last; `ofType`: only those of the element's tag).
        enum Pseudo { case nth(a: Int, b: Int, fromEnd: Bool, ofType: Bool), only(ofType: Bool), empty, root, link, lang([String]), rtl(Bool) }
        var classes: [String] = []
        var tag: String?
        var states: NNElementState = []
        /// States the element must not be in (`:not(:hover)`; the converter prefixes them with "!").
        var notStates: NNElementState = []
        /// `negated`: `:not([…])` (the converter prefixes the name with "!"); `ci`: the value compares ASCII
        /// case-insensitively (`[type=a i]`; `value` is lowercased).
        var attributes: [(name: String, op: String?, value: String?, negated: Bool, ci: Bool)] = []
        var pseudos: [(Pseudo, negated: Bool)] = []
        /// :has() conditions, all of which must hold: a child (`>`) or descendant (` `) matching the compound; `negated`:
        /// none may (`:not(:has(…))`, Tailwind's `not-has-*`; the converter prefixes the combinator with "!").
        var has: [(combinator: String, negated: Bool, Compound)] = []
        /// `:not(S)`: compounds (with their relations) none of which may match.
        var negations: [Compound] = []
        /// `:nth-child(An+B of S)` / `:nth-last-child(…)`: the position counts only the siblings matching one of `of`.
        var nthOf: [(a: Int, b: Int, fromEnd: Bool, negated: Bool, of: [Compound])] = []
        /// The relations to other elements, all of which must hold: each element matches its compound, whose own
        /// relations continue the chain (`.a > .b .c`: `.c`'s relation is ` .b`, `.b`'s is `> .a`); several when an
        /// `:is()` argument brought one of its own (`[data-x] .y:is(.dark *)`: ` [data-x]` and ` .dark`).
        var relations: [(combinator: String, Compound)] = []
        /// The compound as CSS (`q`: a :has() argument's, a sibling relation's): a web island's page answers it.
        var query: String?

        init(json: FlightObject) {
            query = json["q"]?.stringValue
            classes = json["c"]?.tableStrings ?? []
            tag = json["t"]?.stringValue
            for name in json["s"]?.tableStrings ?? [] {
                if name.hasPrefix("!") { notStates.formUnion(NNElementState.byName[String(name.dropFirst())] ?? []) } else { states.formUnion(NNElementState.byName[name] ?? []) }
            }
            attributes = (json["a"]?.tableStringLists ?? []).compactMap { a in
                guard let name = a.first else { return nil }
                let negated = name.hasPrefix("!"), ci = a.count > 3 && a[3] == "i"
                return (negated ? String(name.dropFirst()) : name, a.count > 2 ? a[1] : nil, a.count > 2 ? (ci ? a[2].lowercased() : a[2]) : nil, negated, ci)
            }
            pseudos = (json["p"]?.tableStrings ?? []).compactMap { raw in
                let negated = raw.hasPrefix("!")
                guard let p = Self.pseudo(negated ? String(raw.dropFirst()) : raw) else { return nil }
                return (p, negated)
            }
            // `h`: one [combinator, compound] pair, or a list of them
            let h = json["h"]?.tableArray ?? []
            has = (h.first?.stringValue != nil ? [h] : h.compactMap(\.tableArray)).compactMap { p in
                guard p.count == 2, let comb = p[0].stringValue, let c = p[1].tableObject else { return nil }
                let negated = comb.hasPrefix("!")
                return (negated ? String(comb.dropFirst()) : comb, negated, Compound(json: c))
            }
            negations = (json["n"]?.tableArray ?? []).compactMap { $0.tableObject.map(Compound.init(json:)) }
            nthOf = (json["o"]?.tableArray ?? []).compactMap { v in
                guard let pair = v.tableArray, pair.count == 2, let raw = pair[0].stringValue, let alts = pair[1].tableArray else { return nil }
                let negated = raw.hasPrefix("!")
                guard case .nth(let a, let b, let fromEnd, false)? = Self.pseudo(negated ? String(raw.dropFirst()) : raw) else { return nil }
                return (a, b, fromEnd, negated, alts.compactMap { $0.tableObject.map(Compound.init(json:)) })
            }
            // `r`: one [combinator, compound] pair, or a list of them
            let r = json["r"]?.tableArray ?? []
            relations = (r.first?.stringValue != nil ? [r] : r.compactMap(\.tableArray)).compactMap { p in
                guard p.count == 2, let comb = p[0].stringValue, let c = p[1].tableObject else { return nil }
                return (comb, Compound(json: c))
            }
        }

        /// "first", "last", "only", "nth:A:B", "nth-last:A:B", "nth-type:A:B", "nth-last-type:A:B", "only-type", "empty",
        /// "root", "link", "lang:<range>,<range>…", "dir:ltr", "dir:rtl"
        private static func pseudo(_ p: String) -> Pseudo? {
            switch p {
            case "first": return .nth(a: 0, b: 1, fromEnd: false, ofType: false)
            case "last": return .nth(a: 0, b: 1, fromEnd: true, ofType: false)
            case "only": return .only(ofType: false)
            case "only-type": return .only(ofType: true)
            case "empty": return .empty
            case "root": return .root
            case "link": return .link
            case "dir:ltr": return .rtl(false)
            case "dir:rtl": return .rtl(true)
            default:
                if p.hasPrefix("lang:") { return .lang(p.dropFirst(5).split(separator: ",", omittingEmptySubsequences: false).map(String.init)) }
                let parts = p.split(separator: ":")
                guard parts.count == 3, let a = Int(parts[1]), let b = Int(parts[2]) else { return nil }
                switch parts[0] {
                case "nth": return .nth(a: a, b: b, fromEnd: false, ofType: false)
                case "nth-last": return .nth(a: a, b: b, fromEnd: true, ofType: false)
                case "nth-type": return .nth(a: a, b: b, fromEnd: false, ofType: true)
                case "nth-last-type": return .nth(a: a, b: b, fromEnd: true, ofType: true)
                default: return nil
                }
            }
        }

        func matches(_ n: NNStyleNode, statesToo: Bool = true) -> Bool {
            if let tag, n.styleTag != tag { return false }
            if statesToo, !states.isEmpty || !notStates.isEmpty { // the state read once (a protocol call), only when tested
                let s = n.styleState
                if !s.isSuperset(of: states) || s.rawValue & notStates.rawValue != 0 { return false }
            }
            for c in classes where !n.hasClass(c) { return false }
            for a in attributes where Self.matches(a.ci ? n.styleAttribute(a.name)?.lowercased() : n.styleAttribute(a.name), a.op, a.value) == a.negated { return false }
            for (p, negated) in pseudos where Self.matches(p, n) == negated { return false }
            for x in nthOf {
                // the element itself must match S; it is counted among the siblings that do
                let position = x.of.contains(where: { $0.matches(n) })
                    ? Self.position(of: n, among: { s in x.of.contains { $0.matches(s) } }) : nil
                let hit = position.map { Self.nth(x.a, x.b, x.fromEnd ? $0.count - $0.index : $0.index + 1) } ?? false
                if hit == x.negated { return false }
            }
            for c in negations where c.matches(n) { return false }
            for (comb, negated, c) in has {
                switch comb {
                case ">": if n.styleChildren.contains(where: { c.matches($0, island: NNSelector.islandRoot) }) == negated { return false }
                case " ": if Self.anyDescendant(of: n, c) == negated { return false }
                case "~", "+": if Self.laterSibling(of: n, comb, c) == negated { return false } // shadcn's ButtonGroup: `:not(:has(~[data-slot]))`
                default: return false
                }
            }
            for (comb, c) in relations where !Self.related(n, comb, c) { return false }
            return true
        }

        /// `:has(~ c)` / `:has(+ c)`: whether a later sibling (`+`: the next one) of `node` matches `c`.
        private static func laterSibling(of node: NNStyleNode, _ comb: String, _ c: Compound) -> Bool {
            let siblings = node.styleParent?.styleChildren ?? []
            guard let i = siblings.firstIndex(where: { $0.styleIdentity == node.styleIdentity }) else { return false }
            let after = comb == "+" ? siblings[(i + 1)..<min(siblings.count, i + 2)] : siblings[(i + 1)...]
            return after.contains { c.matches($0, island: comb == "+" ? NNSelector.islandFirst : NNSelector.islandRoot) }
        }

        /// `n` as a related element: a web island's stand-in by its page's answer for the compound (`bit`: which of its
        /// elements must match), any other element (or an island not answered yet) as itself.
        func matches(_ n: NNStyleNode, island bit: UInt8) -> Bool {
            if let query, let answers = n.styleIslandQueries { return (answers[query] ?? 0) & bit != 0 }
            return matches(n)
        }

        /// Whether an element related to `node` by `comb` matches `c` (and `c`'s own relation chain: a descendant
        /// combinator tries every ancestor, a later-sibling one every earlier sibling).
        private static func related(_ node: NNStyleNode, _ comb: String, _ c: Compound) -> Bool {
            switch comb {
            case ">":
                guard let p = node.styleParent else { return false }
                return c.matches(p)
            case " ":
                var p = node.styleParent
                while let cur = p {
                    if c.matches(cur) { return true }
                    p = cur.styleParent
                }
                return false
            case "~", "+":
                let siblings = node.styleParent?.styleChildren ?? []
                guard let i = siblings.firstIndex(where: { $0.styleIdentity == node.styleIdentity }) else { return false }
                let before = comb == "+" ? siblings[max(0, i - 1)..<i] : siblings[..<i]
                return before.contains { c.matches($0, island: comb == "+" ? NNSelector.islandLast : NNSelector.islandRoot) }
            default: return false
            }
        }

        /// The element's index among its parent's style children that pass `filter` (nil: all of them), and their count.
        private static func position(of n: NNStyleNode, among filter: ((NNStyleNode) -> Bool)?) -> (index: Int, count: Int) {
            if filter == nil, let p = n.styleSiblingPosition { return p }
            let siblings = n.styleParent?.styleChildren.filter { filter?($0) ?? true } ?? [n]
            return (siblings.firstIndex { $0.styleIdentity == n.styleIdentity } ?? 0, siblings.count)
        }

        /// An+B with n ≥ 0, 1-based positions.
        private static func nth(_ a: Int, _ b: Int, _ pos: Int) -> Bool {
            if a == 0 { return pos == b }
            let n = (pos - b) / a
            return (pos - b) % a == 0 && n >= 0
        }

        private static func matches(_ p: Pseudo, _ n: NNStyleNode) -> Bool {
            switch p {
            case .nth(let a, let b, let fromEnd, let ofType):
                let tag = n.styleTag
                let (index, count) = position(of: n, among: ofType ? { $0.styleTag == tag } : nil)
                return nth(a, b, fromEnd ? count - index : index + 1)
            case .only(let ofType):
                let tag = n.styleTag
                return position(of: n, among: ofType ? { $0.styleTag == tag } : nil).count == 1
            case .empty: return n.styleIsEmpty
            case .root: return n.styleParent == nil
            case .link: return (n.styleTag == "a" || n.styleTag == "area") && n.styleAttribute("href") != nil
            case .lang(let ranges):
                var e: NNStyleNode? = n
                while let cur = e {
                    if let lang = cur.styleAttribute("lang") { return ranges.contains { languageMatches(lang, $0) } }
                    e = cur.styleParent
                }
                return false
            case .rtl(let rtl): // `:dir()`: the nearest element with a direction of its own, else ltr
                var e: NNStyleNode? = n
                while let cur = e {
                    if let d = cur.styleDirection { return (d == "rtl") == rtl }
                    e = cur.styleParent
                }
                return !rtl
            }
        }

        /// RFC 4647 §3.3.2 extended filtering, ASCII case-insensitive (Selectors 4 `:lang()`): `*-CH` matches `de-CH`,
        /// `de` matches `de-Latn-DE`; `""` matches an empty language.
        static func languageMatches(_ tag: String, _ range: String) -> Bool {
            if range.isEmpty { return tag.isEmpty }
            let t = tag.lowercased().split(separator: "-", omittingEmptySubsequences: false)
            let r = range.lowercased().split(separator: "-", omittingEmptySubsequences: false)
            guard r[0] == "*" || r[0] == t[0] else { return false }
            var i = 1, j = 1
            while i < r.count {
                if r[i] == "*" { i += 1; continue }
                if j >= t.count { return false }
                if r[i] == t[j] { i += 1; j += 1; continue }
                if t[j].count == 1 { return false }
                j += 1
            }
            return true
        }

        private static func anyDescendant(of node: NNStyleNode, _ c: Compound) -> Bool {
            node.styleChildren.contains { c.matches($0, island: NNSelector.islandAny) || anyDescendant(of: $0, c) }
        }

        private static func matches(_ value: String?, _ op: String?, _ expected: String?) -> Bool {
            guard let value else { return false }
            guard let op, let expected else { return true }
            switch op {
            case "=": return value == expected
            case "~=": return value.split(separator: " ").contains { $0 == expected }
            case "|=": return value == expected || value.hasPrefix(expected + "-")
            case "^=": return !expected.isEmpty && value.hasPrefix(expected)
            case "$=": return !expected.isEmpty && value.hasSuffix(expected)
            case "*=": return !expected.isEmpty && value.contains(expected)
            default: return false
            }
        }
    }

    /// Conditions on the subject beyond the class or tag the entry is filed under (its states are in the condition), and
    /// its relation chain.
    let subject: Compound

    /// The table's parsed JSON, read without dynamic casts (NNStyleTable.init).
    init(json: FlightObject) {
        subject = Compound(json: json)
    }

    /// The compounds of the relation chains (`.a > .b .c`: `.b`, then `.a`; every relation's, depth first).
    private var chain: [Compound] {
        var out: [Compound] = []
        func visit(_ c: Compound) { for (_, r) in c.relations { out.append(r); visit(r) } }
        visit(subject)
        return out
    }

    /// A relation compound that tests element states (`.group:hover *`, `input:checked + label`, `:active > span`): the
    /// elements it can match (NNDocument.stateChanged).
    public struct StateRelation: Hashable {
        let classes: [String]
        let tag: String?
        let states: NNElementState
    }

    /// Which elements a change of a state relation's states on an element it matches restyles: in `scope`, those with
    /// the subject's class or tag (the one its entry is filed under), every one for neither (`.group:hover *`).
    /// Blink's and WebKit's invalidation sets, reduced to these.
    struct Reach: Hashable {
        /// `children`: `:active > .x`; `subtree`: `.group:hover .x` (or a deeper subject); `siblings`: `.peer:checked ~ .x`;
        /// `siblingSubtrees`: `.peer:checked ~ .a .x`.
        enum Scope: Int { case children, subtree, siblings, siblingSubtrees }
        let scope: Scope
        let subjectClass: String?
        let subjectTag: String?
    }

    /// Its relation compounds that test states (their negations' and :has() arguments' included: `.group:has(:active) .x`
    /// changes with the group's own press), each with what its match reaches: the
    /// combinator that links it to the compound below it (`+`/`~`: later siblings; ` `/`>`: descendants, only the
    /// children for the subject's own `>`). Android: NNSelector.kt (lockstep).
    func stateRelations(subjectClass: String?, subjectTag: String?, into out: inout [StateRelation: Set<Reach>]) {
        func deep(_ c: Compound) -> NNElementState { // a :has() argument's states, its own relations' included
            c.relations.reduce(tested(c)) { $0.union(deep($1.1)) }
        }
        func tested(_ c: Compound) -> NNElementState {
            c.has.reduce(c.negations.reduce(c.states.union(c.notStates)) { $0.union(tested($1)) }) { $0.union(deep($1.2)) }
        }
        func walk(_ x: Compound, fromSubject: Bool) {
            for (comb, r) in x.relations {
                let s = tested(r)
                if !s.isEmpty {
                    let sibling = comb == "+" || comb == "~"
                    let scope: Reach.Scope = sibling ? (fromSubject ? .siblings : .siblingSubtrees) : (fromSubject && comb == ">" ? .children : .subtree)
                    out[StateRelation(classes: r.classes, tag: r.tag, states: s), default: []]
                        .insert(Reach(scope: scope, subjectClass: subjectClass, subjectTag: subjectClass == nil ? subjectTag : nil))
                }
                walk(r, fromSubject: false)
            }
            for n in x.negations { walk(n, fromSubject: fromSubject) } // `.x:not(.group:hover *)`: from the same element
        }
        walk(subject, fromSubject: true)
    }

    /// Every state its compounds test, negated ones included (NNStyleTable.usedStates).
    var states: NNElementState {
        func all(_ c: Compound) -> NNElementState {
            var s = c.states.union(c.notStates)
            for (_, r) in c.relations { s.formUnion(all(r)) }
            for h in c.has { s.formUnion(all(h.2)) }
            for n in c.negations { s.formUnion(all(n)) }
            for o in c.nthOf { for x in o.of { s.formUnion(all(x)) } }
            return s
        }
        return all(subject)
    }

    /// Which changes elsewhere in the tree can change the result (see NNStyleDependency).
    var dependency: NNStyleDependency {
        func of(_ c: Compound) -> NNStyleDependency {
            var d: NNStyleDependency = []
            if !c.pseudos.isEmpty || !c.nthOf.isEmpty { d.insert(.siblings) }
            if !c.relations.isEmpty || !c.nthOf.isEmpty { d.insert(.relatives) }
            if !c.has.isEmpty || c.pseudos.contains(where: { if case .empty = $0.0 { return true }; return false }) { d.insert(.descendants) }
            if c.has.contains(where: { $0.combinator == "~" || $0.combinator == "+" }) { d.insert(.siblings) }
            // a negation reads what its compound does: the UA's `[popover]:not(dialog[open])`, of every element, reads none
            // but its own (each insert restyled all the siblings)
            for n in c.negations { d.formUnion(of(n)) }
            return d
        }
        return of(subject)
    }

    /// The compounds of other elements whose position among their siblings the result reads: a structural pseudo-class,
    /// a sibling relation or a sibling :has() on an ancestor (`li:last-child .x`, Tailwind's `[li:last-child_&]:`, `li + li
    /// .x`, `li:has(+ li) .x`). Moving, inserting or removing a sibling of such an ancestor restyles its dependents
    /// (NNDocument.positionChanged); the subject's own position is `dependency` `.siblings`.
    var positionAncestors: [Compound] {
        var out: [Compound] = []
        func visit(_ c: Compound, other: Bool) {
            if other, c.testsPosition { out.append(c) }
            for (_, r) in c.relations { visit(r, other: true) }
            for n in c.negations { visit(n, other: other) } // `.x:not(li:last-child *)`: `li` is another element
        }
        visit(subject, other: false)
        return out
    }

    /// Classes of the elements a relation looks at (`group`, `peer`…): changes on those must restyle their relatives.
    var relationClasses: [String] { chain.flatMap(\.classes) }

    /// Classes of related elements tested with :has() (`group-has-*`): children added or removed below one restyle its
    /// subtree.
    var relationHasClasses: [String] { chain.flatMap { $0.has.isEmpty ? [] : $0.classes } }

    /// Related compounds with a :has() and no class (`html:has([data-launch-sequence]) [data-site-nav]`): no class to find
    /// them by, so a subtree coming or going that holds what their :has() looks for restyles the subtrees of the ancestors
    /// they may match (NNDocument.hasReadersChanged; Racketshop C-160 / C-197).
    var relationHasOthers: [Compound] { chain.filter { !$0.has.isEmpty && $0.classes.isEmpty } }

    /// Compounds of its relation chain that may be <html>'s with a descendant :has() (`html:has([data-x]) .y`): a web
    /// island's page mirrors what natively matches their arguments (NNWebIslandView.rootHas).
    var rootHasCompounds: [Compound] {
        chain.filter { ($0.tag == nil || $0.tag == "html") && $0.has.contains { $0.combinator == " " && !$0.negated } }
    }

    /// What the compounds of its :has() conditions test, as element props (`className`, attribute names; `checked` and
    /// `disabled` for states): a change of one below an element restyles the elements whose :has() may read it.
    var hasProps: [String] { ([subject] + chain).flatMap(Self.hasProps) }

    /// The props `c`'s :has() conditions test (hasProps).
    static func hasProps(_ c: Compound) -> [String] {
        c.has.flatMap { h -> [String] in
            (h.2.classes.isEmpty ? [] : ["className"]) + h.2.attributes.map(\.name) + (h.2.states.isEmpty && h.2.notStates.isEmpty ? [] : stateProps)
        }
    }

    /// The props element states follow (NNElement.styleState): a :has() testing a state reads them.
    static let stateProps = ["checked", "disabled", "readOnly", "type"]

    /// Attributes a relation without classes looks at (`details[open] > summary`, `[data-state=open] *`): a change of
    /// one of them on any element must restyle its relatives (a relation with classes is found by its classes).
    var relationAttributes: [String] { chain.flatMap { $0.classes.isEmpty ? $0.attributes.map(\.name) : [] } }

    /// Every attribute name tested anywhere in this selector (subject, relations, negations, :has(), :nth-of).
    func usedAttributes(into out: inout Set<String>) {
        func visit(_ c: Compound) {
            for a in c.attributes { out.insert(a.name) }
            for (_, r) in c.relations { visit(r) }
            for h in c.has { visit(h.2) }
            for n in c.negations { visit(n) }
            for o in c.nthOf { for x in o.of { visit(x) } }
        }
        visit(subject)
    }

    /// The island queries of its compounds (`q`, Compound.query).
    /// (Into `out`: no array per selector, the table walks tens of thousands of them at decode.)
    func islandQueries(into out: inout Set<String>) {
        func visit(_ c: Compound) {
            for (_, r) in c.relations { if let q = r.query { out.insert(q) }; visit(r) }
            for h in c.has { if let q = h.2.query { out.insert(q) }; visit(h.2) }
            for n in c.negations { visit(n) }
        }
        visit(subject)
    }

    func matches(_ node: NNStyleNode) -> Bool { subject.matches(node, statesToo: false) }
}

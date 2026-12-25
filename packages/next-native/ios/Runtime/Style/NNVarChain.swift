/// The custom properties an element's children inherit (NNComputedStyle.inheritedVars): an element that declares some
/// adds its own values over its parent's chain, which is shared, not copied (Blink's StyleInheritedVariables keeps the
/// root's the same way); one that declares none shares its parent's. A theme's few hundred variables (radix-themes'
/// `.radix-themes`) were otherwise copied into every element that sets one (a button's `--accent-*`; android-heap-per-box).
/// Lookups walk at most `maxDepth` nodes: past it the levels above the first are copied into one node. `dictionary`
/// (rare: a view transition's root, a comparison of unrelated chains) builds the whole map each time. The twin of
/// Android's NNVarChain.
public struct NNInheritedVars: Equatable, Sendable {
    final class Node: Sendable {
        let own: [String: String]
        let parent: Node?
        let depth: Int
        /// The own values' hash and the parent's shape (NNInheritedVars.same).
        let shapeHash: Int
        init(own: [String: String], parent: Node?, depth: Int) {
            self.own = own; self.parent = parent; self.depth = depth
            var h = Hasher()
            h.combine(own)
            h.combine(parent?.shapeHash ?? 0)
            shapeHash = h.finalize()
        }
    }
    static let maxDepth = 8
    private let node: Node?

    public init() { node = nil }
    private init(node: Node?) { self.node = node }

    /// The names an element's style read from its inherited variables while it was computed (NNDocument.restyle sets it
    /// around NNStyleResolver.compute; nil: not recording). `readsAll`: something read every variable (`dictionary`).
    nonisolated(unsafe) static var reads: Set<String>?
    nonisolated(unsafe) static var readsAll = false
    /// How many times a whole map was built (`dictionary`; the DOM suite counts them over a var-only change).
    nonisolated(unsafe) static var flattened = 0

    public subscript(key: String) -> String? {
        if Self.reads != nil { Self.reads!.insert(key) }
        return value(key)
    }

    /// The nearest value of `key`, not recorded as read (comparisons).
    private func value(_ key: String) -> String? {
        var n = node
        while let m = n {
            if let v = m.own[key] { return v }
            n = m.parent
        }
        return nil
    }

    public var isEmpty: Bool { node == nil }

    /// Every variable, the nearest value of each.
    public var dictionary: [String: String] {
        if Self.reads != nil { Self.readsAll = true }
        Self.flattened &+= 1
        guard let node else { return [:] }
        var d = NNInheritedVars(node: node.parent).dictionary
        for (k, v) in node.own { d[k] = v }
        return d
    }

    /// `own` (the element's values, not empty) over these (a node over none too: elements that declare the same values
    /// at the top are built the same way).
    func adding(_ own: [String: String]) -> NNInheritedVars {
        let depth = (node?.depth ?? 0) + 1
        if depth <= Self.maxDepth { return NNInheritedVars(node: Node(own: own, parent: node, depth: depth)) }
        // too deep: the levels above the first (a component's few values each) copied into one node over it (a theme's
        // hundreds stay shared)
        var levels: [[String: String]] = []
        var base = node!
        while base.depth > 1, let p = base.parent { levels.append(base.own); base = p }
        var merged: [String: String] = [:]
        for m in levels.reversed() { merged.merge(m) { _, new in new } }
        merged.merge(own) { _, new in new }
        return NNInheritedVars(node: Node(own: merged, parent: base, depth: 2))
    }

    /// Built the same way: the same nodes, or nodes of equal own values over parents built the same way (equal contents;
    /// variables built differently may be equal too). Copies nothing.
    static func same(_ a: Node?, _ b: Node?) -> Bool {
        if a === b { return true }
        guard let a, let b, a.depth == b.depth, a.shapeHash == b.shapeHash, a.own == b.own else { return false }
        return same(a.parent, b.parent)
    }

    /// A hash that `same` variables share (NNSharedStyles).
    var shapeHash: Int { node?.shapeHash ?? 0 }

    public static func == (a: NNInheritedVars, b: NNInheritedVars) -> Bool {
        // a restyled element over the same (or an equally built) parent, the common case: its own values decide
        if same(a.node, b.node) { return true }
        // chains that share their tail (a script's setProperty on an ancestor: its children's chains over the old and the
        // new value): only the nodes they do not share. Comparing the whole maps cost every element under the ancestor
        // a copy and hash of the theme's few hundred variables (E-276: ~0.7 ms each in a debug build, 1,037 elements per
        // watchlist edge)
        if let names = changed(a, b) { return names.isEmpty }
        return a.dictionary == b.dictionary
    }

    static func same(_ a: NNInheritedVars, _ b: NNInheritedVars) -> Bool { same(a.node, b.node) }

    /// The names whose values differ between `a` and `b`, read off the nodes the two chains do not share (a parent that
    /// set a few variables on its style: only those); nil when that is more than `limit` names (a theme switched).
    static func changed(_ a: NNInheritedVars, _ b: NNInheritedVars, limit: Int = 64) -> Set<String>? {
        var x = a.node, y = b.node, names = Set<String>()
        while !same(x, y) {
            let dx = x?.depth ?? 0, dy = y?.depth ?? 0
            if dx >= dy, let m = x { names.formUnion(m.own.keys); x = m.parent }
            if dy >= dx, let m = y { names.formUnion(m.own.keys); y = m.parent }
            if names.count > limit { return nil }
        }
        return names.filter { a.value($0) != b.value($0) }
    }
}

/// One storage for equal computed styles of elements under the same custom properties (inheritedVars built the same way,
/// NNInheritedVars.same: comparing the contents of two theme-sized chains would copy them), as Blink and WebKit share
/// styles: about a third of a page's styles are distinct (radix-themes /sink: 7 847 of 25 972) and each holds a value
/// array of NNProp.count entries (android-heap-per-box). Styles are values here, not objects that can be held weakly
/// (Android's NNSharedStyles keeps its entries across passes): the table lives for one style pass (NNDocument), and past
/// `maxCount` entries it starts again.
struct NNSharedStyles {
    private struct Key: Hashable {
        let style: NNComputedStyle
        let hash: Int
        func hash(into h: inout Hasher) { h.combine(hash) }
        static func == (a: Key, b: Key) -> Bool {
            a.hash == b.hash && NNInheritedVars.same(a.style.inheritedVars, b.style.inheritedVars) && a.style == b.style
        }
    }
    static let maxCount = 16384
    private var table = Set<Key>()

    mutating func share(_ s: NNComputedStyle) -> NNComputedStyle {
        var h = Hasher()
        h.combine(s.values)
        h.combine(s.inheritedVars.shapeHash)
        let key = Key(style: s, hash: h.finalize())
        if let i = table.firstIndex(of: key) { return table[i].style }
        if table.count >= Self.maxCount { table.removeAll() }
        table.insert(key)
        return s
    }

}

// A server <Suspense> boundary kept in the document around islands (SPEC §4.4). Natively a server boundary is resolved
// when the tree renders (its children once complete, else its fallback); an island that suspends afterwards (its first
// render use()s a promise that is still pending) has nothing to fall back to. So the renderer keeps an island's nearest
// boundary as an `nn-suspense` wrapper (display: contents) holding its fallback's nodes (NNTreeRenderer.hasIsland: only
// where an island sits below it). While an island under it waits (islands.js `islandHeld`), the boundary's content is
// hidden (display: none, as React hides it) and its fallback is built into a second `nn-suspense` right after it (where
// React puts it); once no island under it waits, the fallback goes and the content shows again
// (NNScreenController.showFallbacks). Kotlin: dom/NNSuspense.kt.

import Foundation

final class NNSuspense {
    static let tag = "nn-suspense"
    /// The boundary's fallback (Flight nodes), built when it shows.
    let fallback: [NNNode]
    /// The fallback's holder while it shows (the boundary's content is hidden then).
    var shown: NNElement?

    init(fallback: [NNNode]) { self.fallback = fallback }

    /// The kept boundary an island placeholder suspends to: the nearest one above it (a fallback's holder is not one:
    /// an island in a fallback suspends to the next boundary up, as in React). Nil: none (its wait holds the page).
    static func boundary(of el: NNElement) -> NNElement? {
        var p = el.parent
        while let cur = p {
            if cur.suspense != nil { return cur }
            p = cur.parent
        }
        return nil
    }

    /// The fallbacks of the boundaries `nodes` leave pending (their content not complete): what a payload shows there.
    static func pendingFallbacks(_ nodes: [NNNode]) -> [[NNNode]] {
        nodes.flatMap { node -> [[NNNode]] in
            switch node {
            case .element(_, _, _, let children), .client(_, _, _, let children): return pendingFallbacks(children)
            case let .suspense(fallback, children): return NNTreeRenderer.isComplete(children) ? pendingFallbacks(children) : [fallback]
            default: return []
            }
        }
    }

    /// The route segments a document shows on its `children` chain, by depth: what a navigation from it shares.
    static func chain(_ root: NNElement?) -> [Int: String] {
        var out: [Int: String] = [:]
        func walk(_ el: NNElement) {
            for c in el.children where !c.isText {
                if c.tag == NNSegments.tag {
                    guard NNSegments.isChildrenSlot(c.props) else { continue }
                    let k = key(c)
                    if let d = NNSegments.depth(c.props) { out[d] = k }
                    return k.hasPrefix("__") ? () : walk(c) // (one segment per level on the chain; a page's is the last)
                }
                walk(c)
            }
        }
        if let root { walk(root) }
        return out
    }

    /// Whether `boundary` is new in the navigation from a document whose segments were `from` (`chain`; nil: none, a
    /// first render): inside a route segment that document did not show. A boundary in a layout both share (the root
    /// layout's own markup included) already shows content there: in a transition (every navigation) React keeps that
    /// content rather than falling back, so its island's wait holds the page instead (Chrome).
    static func isNew(_ boundary: NNElement, from: [Int: String]?) -> Bool {
        guard let from else { return true }
        var p = boundary.parent
        while let cur = p {
            if cur.tag == NNSegments.tag {
                guard NNSegments.isChildrenSlot(cur.props), let d = NNSegments.depth(cur.props), from[d] == key(cur) else { return true }
            }
            p = cur.parent
        }
        return false
    }

    /// A segment as React keys it: its name with a param's value; a page's search params left out (the same page with
    /// other search params keeps its components).
    private static func key(_ el: NNElement) -> String {
        let name = el.props["segment"]?.string ?? ""
        if name.hasPrefix("__PAGE__") { return "__PAGE__" }
        return el.props["param"]?.string.map { "\(name)=\($0)" } ?? name
    }
}

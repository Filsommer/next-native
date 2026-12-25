// A server <Suspense> boundary kept in the document around islands, the port of ios/Runtime/Render/NNSuspense.swift.
// Natively a server boundary is resolved when the tree renders (its children once complete, else its fallback); an
// island that suspends afterwards (its first render use()s a promise that is still pending) has nothing to fall back to.
// So the renderer keeps an island's nearest boundary as an `nn-suspense` wrapper (display: contents) holding its
// fallback's nodes (NNTreeRenderer.hasIsland: only where an island sits below it). While an island under it waits
// (islands.js `islandHeld`), the boundary's content is hidden (display: none, as React hides it) and its fallback is
// built into a second `nn-suspense` right after it (where React puts it); once no island under it waits, the fallback
// goes and the content shows again (NNScreen.showFallbacks).

package dev.nextnative.dom

import dev.nextnative.model.NNNode

class NNSuspense(
    /** The boundary's fallback (Flight nodes), built when it shows. */
    val fallback: List<NNNode>,
) {
    /** The fallback's holder while it shows (the boundary's content is hidden then). */
    var shown: NNElement? = null

    companion object {
        const val TAG = "nn-suspense"

        /** The kept boundary an island placeholder suspends to: the nearest one above it (a fallback's holder is not
         *  one: an island in a fallback suspends to the next boundary up, as in React). Null: none (its wait holds the page). */
        fun boundary(el: NNElement): NNElement? {
            var p = el.parent
            while (p != null) {
                if (p.suspense != null) return p
                p = p.parent
            }
            return null
        }

        /** The fallbacks of the boundaries `nodes` leave pending (their content not complete): what a payload shows
         *  there. Swift: NNSuspense.pendingFallbacks. */
        fun pendingFallbacks(nodes: List<NNNode>): List<List<NNNode>> = nodes.flatMap { n ->
            when (n) {
                is NNNode.Element -> pendingFallbacks(n.children)
                is NNNode.Client -> pendingFallbacks(n.children)
                is NNNode.Suspense -> if (NNTreeRenderer.isComplete(n.children)) pendingFallbacks(n.children) else listOf(n.fallback)
                else -> emptyList()
            }
        }

        /** The route segments a document shows on its `children` chain, by depth: what a navigation from it shares.
         *  Swift: NNSuspense.chain. */
        fun chain(root: NNElement?): Map<Int, String> {
            val out = HashMap<Int, String>()
            fun walk(el: NNElement) {
                for (c in el.children) {
                    if (c.isText) continue
                    if (c.tag == "nn-segment") {
                        if (!childrenSlot(c)) continue
                        val k = key(c)
                        c.props["depth"]?.number?.toInt()?.let { out[it] = k }
                        if (!k.startsWith("__")) walk(c) // (one segment per level on the chain; a page's is the last)
                        return
                    }
                    walk(c)
                }
            }
            if (root != null) walk(root)
            return out
        }

        /** Whether `boundary` is new in the navigation from a document whose segments were `from` (`chain`; null: none,
         *  a first render): inside a route segment that document did not show. A boundary in a layout both share (the
         *  root layout's own markup included) already shows content there: in a transition (every navigation) React
         *  keeps that content rather than falling back, so its island's wait holds the page instead (Chrome). */
        fun isNew(boundary: NNElement, from: Map<Int, String>?): Boolean {
            if (from == null) return true
            var p = boundary.parent
            while (p != null) {
                if (p.tag == "nn-segment") {
                    val d = p.props["depth"]?.number?.toInt()
                    if (!childrenSlot(p) || d == null || from[d] != key(p)) return true
                }
                p = p.parent
            }
            return false
        }

        private fun childrenSlot(el: NNElement) = (el.props["slot"]?.string ?: "children") == "children"

        /** A segment as React keys it: its name with a param's value; a page's search params left out (the same page
         *  with other search params keeps its components). */
        private fun key(el: NNElement): String {
            val name = el.props["segment"]?.string ?: ""
            if (name.startsWith("__PAGE__")) return "__PAGE__"
            return el.props["param"]?.string?.let { "$name=$it" } ?: name
        }
    }
}

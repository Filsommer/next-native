package dev.nextnative.style

/** The custom properties an element's children inherit (NNComputedStyle.inheritedVars) when the element declares some:
 *  its own values over its parent's map, which is shared, not copied (Blink's StyleInheritedVariables keeps the root's the
 *  same way). A theme's few hundred variables (radix-themes' `.radix-themes`) were otherwise copied into every element
 *  that sets one (a button's `--accent-*`): ~270 entries each, 75 MB on its /sink page (android-heap-per-box). Lookups
 *  walk at most [MAX_DEPTH] maps: past it the levels above the first are copied into one map. Iteration (rare: a view
 *  transition's root, an animation's key, a comparison with another chain) builds the whole map each time. The twin of
 *  iOS's NNVarChain. */
internal class NNVarChain private constructor(
    private val own: Map<String, String>,
    private val parent: Map<String, String>,
    private val depth: Int,
) : AbstractMap<String, String>() {
    override fun get(key: String): String? { reads?.add(key); return value(key) }
    override fun containsKey(key: String): Boolean { reads?.add(key); return own.containsKey(key) || parent.containsKey(key) }

    /** The nearest value of [key], not recorded as read (comparisons). */
    private fun value(key: String): String? {
        own[key]?.let { return it }
        val p = parent
        return if (p is NNVarChain) p.value(key) else p[key]
    }
    override val entries: Set<Map.Entry<String, String>> get() { if (reads != null) readsAll = true; return flat().entries }

    private fun flat(): Map<String, String> { flattened++; return HashMap(parent).also { it.putAll(own) } }

    /** [shapeHash]'s, computed once. */
    private var shape = 0

    override fun equals(other: Any?): Boolean {
        if (other === this) return true
        // a restyled element over the same (or an equally built) parent, the common case: its own values decide
        if (other is NNVarChain && same(this, other)) return true
        // chains that share their tail (a script's setProperty on an ancestor: its children's chains over the old and the
        // new value): only the maps they do not share. Comparing the whole maps cost every element under the ancestor a
        // copy of the theme's few hundred variables (E-276, 1,037 elements per watchlist edge). iOS: NNInheritedVars ==
        if (other is NNVarChain) changed(this, other)?.let { return it.isEmpty() }
        return super.equals(other)
    }

    override fun hashCode(): Int = super.hashCode()

    companion object {
        const val MAX_DEPTH = 8

        /** The names an element's style read from the chain it inherits while it was computed (NNDocument.restyle sets
         *  it around NNStyleResolver.compute; null: not recording; nn-core only). [readsAll]: something read every one. */
        @JvmStatic internal var reads: HashSet<String>? = null
        @JvmStatic internal var readsAll = false
        /** How many times a whole map was built ([entries]; host-dom/VarOnlyRestyle.kt counts them over a var-only change). */
        @JvmStatic internal var flattened = 0

        /** The names whose values differ between [a] and [b] (chains), read off the maps the two do not share (a parent
         *  that set a few variables on its style: only those); null when that is more than [limit] names (a theme
         *  switched) or either is no chain. iOS: NNInheritedVars.changed. */
        fun changed(a: Map<String, String>, b: Map<String, String>, limit: Int = 64): Set<String>? {
            if (a !is NNVarChain || b !is NNVarChain) return null
            var x: Map<String, String> = a
            var y: Map<String, String> = b
            val names = HashSet<String>()
            while (!same(x, y)) {
                val cx = x as? NNVarChain
                val cy = y as? NNVarChain
                val dx = cx?.depth ?: 0
                val dy = cy?.depth ?: 0
                if (cx == null && cy == null) return null // two plain maps that differ: not chains of ours
                if (cx != null && dx >= dy) { names.addAll(cx.own.keys); x = cx.parent }
                if (cy != null && dy >= dx) { names.addAll(cy.own.keys); y = cy.parent }
                if (names.size > limit) return null
            }
            return names.filterTo(HashSet()) { lookup(a, it) != lookup(b, it) }
        }

        private fun lookup(m: Map<String, String>, key: String): String? = if (m is NNVarChain) m.value(key) else m[key]

        /** Built the same way: the same map, or chains of equal own values over parents built the same way (equal
         *  contents; chains built differently may be equal too). Copies nothing. */
        fun same(a: Map<String, String>, b: Map<String, String>): Boolean {
            if (a === b) return true
            if (a !is NNVarChain || b !is NNVarChain || a.depth != b.depth) return false
            return a.shapeHash() == b.shapeHash() && a.own == b.own && same(a.parent, b.parent)
        }

        /** A hash that [same] maps share: the identity of a plain map, a chain's own values and its parent's shape. */
        fun shapeHash(m: Map<String, String>): Int = if (m is NNVarChain) m.shapeHash() else System.identityHashCode(m)

        private fun NNVarChain.shapeHash(): Int {
            if (shape == 0) shape = (own.hashCode() * 31 + shapeHash(parent)).let { if (it == 0) 1 else it }
            return shape
        }

        /** [own] (the element's values, not empty) over [parent] (a chain over an empty map too: elements that declare
         *  the same values at the top are built the same way). */
        fun of(own: Map<String, String>, parent: Map<String, String>): Map<String, String> {
            val depth = (parent as? NNVarChain)?.depth?.plus(1) ?: 1
            if (depth <= MAX_DEPTH) return NNVarChain(own, parent, depth)
            // too deep: the levels above the first (a component's few values each) copied into one map over it (a
            // theme's hundreds stay shared)
            var base = parent as NNVarChain
            val levels = ArrayList<Map<String, String>>()
            while (base.depth > 1) { levels.add(base.own); base = base.parent as NNVarChain }
            val merged = HashMap<String, String>()
            for (m in levels.asReversed()) merged.putAll(m)
            merged.putAll(own)
            return NNVarChain(merged, base, 2)
        }
    }
}

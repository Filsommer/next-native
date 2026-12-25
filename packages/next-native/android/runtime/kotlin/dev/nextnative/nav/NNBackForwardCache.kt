// Next 16's back/forward cache of React state (layout-router.js + bfcache-state-manager.js; SPEC §10.4), the twin of
// ios/Runtime/Navigation/NNBackForwardCache.swift. Pure (tests/kotlin/RoutesTests.kt).
//
// With `cacheComponents`, every layout level renders its last 3 segments (MAX_BF_CACHE_ENTRIES), the shown one visible
// and the others inside hidden <Activity> boundaries, keyed by the concrete segment (`n|2|d`; the page's search params
// are not part of it): a page shown again by back, forward or a link keeps its React state while its segment is still
// in its level's list, whatever the history says. The lists are ordered by when a segment was last shown; a fourth
// segment drops the oldest with every level below it. Without `cacheComponents` the lists hold the shown segment only.
//
// The native stacks keep the pages below the top one as they always did (a native stack keeps its screens). This holds
// what they let go: pages left by going back, kept while Next would keep them, for forward or a link to the same page.
// A level is a URL path prefix (the route's segments with their values; a route group adds no level of its own) and the
// page itself the last level (`""`: /page and /page/2 differ there).

package dev.nextnative.nav

class NNBackForwardCache<T>(cacheComponents: Boolean) {
    /** Segments per level (Next's MAX_BF_CACHE_ENTRIES): 3 with `cacheComponents`, else 1 (nothing kept). */
    val entries = if (cacheComponents) 3 else 1
    /** A level (path prefix, "" the root) → its segments, the most recently shown first. */
    private val levels = HashMap<String, MutableList<String>>()
    /** Content kept for a page (`first`: its path), the most recent last. */
    val kept = ArrayList<Pair<String, T>>()
    /** Kept content that is no longer kept (evicted, a memory warning): free it. */
    var onEvict: (T) -> Unit = {}

    companion object {
        /** A route's key: its path (search params and fragment aside, Next's segment keys have none). */
        fun key(route: String): String {
            var path = route.substringBefore('#').substringBefore('?')
            if (path.length > 1 && path.endsWith("/")) path = path.dropLast(1)
            return path.ifEmpty { "/" }
        }

        /** The (level, segment) pairs of a key: `/page/2` → ("", "page"), ("/page", "2"), ("/page/2", ""). */
        private fun steps(key: String): List<Pair<String, String>> {
            val out = ArrayList<Pair<String, String>>()
            var level = ""
            for (part in key.split('/').filter { it.isNotEmpty() } + "") {
                out.add(level to part)
                level += "/$part"
            }
            return out
        }
    }

    /** `route` is shown (any navigation, back and forward included): its segments move to the front of their levels;
     *  what falls out of a list goes with every level below it, and kept content Next would no longer keep is evicted. */
    fun shown(route: String) {
        for ((level, segment) in steps(key(route))) {
            val list = levels.getOrPut(level) { ArrayList() }
            list.remove(segment)
            list.add(0, segment)
            while (list.size > entries) {
                val dropped = level + "/" + list.removeAt(list.size - 1)
                levels.keys.removeAll { it == dropped || it.startsWith("$dropped/") }
            }
        }
        val gone = kept.filter { !isKept(it.first) }
        kept.removeAll(gone)
        gone.forEach { onEvict(it.second) }
    }

    /** Whether Next still holds the state of the page at `key` (every segment of it in its level's list). */
    fun isKept(key: String): Boolean = steps(key).all { (level, segment) -> levels[level]?.contains(segment) == true }

    /** Keeps `content` (a page left by going back) while Next would; false when it would not (the caller frees it). */
    fun keep(route: String, content: T): Boolean {
        val key = key(route)
        if (entries <= 1 || !isKept(key)) return false
        kept.indexOfFirst { it.first == key }.takeIf { it >= 0 }?.let { onEvict(kept.removeAt(it).second) }
        kept.add(key to content)
        return true
    }

    /** The content kept for `route`, taken out of the cache. */
    fun take(route: String): T? {
        val key = key(route)
        val i = kept.indexOfFirst { it.first == key }
        return if (i < 0) null else kept.removeAt(i).second
    }

    /** A memory warning (onTrimMemory), a new deployment: all kept content goes. */
    fun clear() {
        val gone = ArrayList(kept)
        kept.clear()
        gone.forEach { onEvict(it.second) }
    }
}

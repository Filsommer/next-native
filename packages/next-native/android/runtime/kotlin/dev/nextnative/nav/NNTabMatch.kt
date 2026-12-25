// Which next-native/tab-bar tab a route belongs to (SPEC §10.0 item 5), the twin of
// ios/Runtime/Navigation/NNTabMatch.swift and src/tab-bar/match.ts (keep the three in step): a tab covers its `href`,
// the paths below it (`/` only itself) and its `match` prefixes; of the tabs that cover a route the most specific is
// current (the longest matching href or prefix), the first of equals.

package dev.nextnative.nav

object NNTabMatch {
    /** `ahead`: its first page may be made before it is tapped (NNNavigator.prepareTab): not a link that sets how much is
     *  prefetched itself (`prefetch={false}`, `"auto"`, `"shell"`). */
    class Tab(val href: String, val match: List<String>?, val ahead: Boolean = true)

    /** The length of the longest of the tab's `href` and `match` prefixes that covers `route`, null when none does. */
    fun specificity(route: String, href: String, match: List<String>?): Int? {
        val path = tabPath(route)
        var best: Int? = null
        for (prefix in listOf(href) + (match ?: emptyList())) {
            val p = tabPath(prefix)
            if (under(path, p) && p.length > (best ?: -1)) best = p.length
        }
        return best
    }

    /** The index of the tab `route` belongs to among a bar's tabs (in order), null when none matches. */
    fun current(route: String, tabs: List<Tab>): Int? {
        var index: Int? = null
        var best = -1
        tabs.forEachIndexed { i, tab ->
            val s = specificity(route, tab.href, tab.match)
            if (s != null && s > best) { best = s; index = i }
        }
        return index
    }

    /** `/a/b/` → `/a/b`, the query and the fragment dropped. */
    fun pathOf(href: String): String {
        var path = href.takeWhile { it != '?' && it != '#' }
        if (path.isEmpty()) path = "/"
        if (path.length > 1 && path.endsWith("/")) path = path.dropLast(1)
        return path
    }

    // Compare UTF-8 URL spellings without decoding escaped separators or changing the route used for navigation.
    private const val HEX = "0123456789ABCDEF"
    private val escape = Regex("%[0-9a-fA-F]{2}")
    fun tabPath(href: String): String {
        val path = pathOf(href)
        val encoded = if (path.all { it.code in 33..126 }) path else buildString {
            for (byte in path.encodeToByteArray()) {
                val b = byte.toInt() and 255
                if (b in 33..126) append(b.toChar())
                else append('%').append(HEX[b shr 4]).append(HEX[b and 15])
            }
        }
        return if ('%' in encoded) escape.replace(encoded) { it.value.uppercase() } else encoded
    }

    private fun under(path: String, prefix: String): Boolean =
        if (prefix == "/") path == "/" else path == prefix || path.startsWith("$prefix/")
}

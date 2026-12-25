package dev.nextnative.nav

// next-native.config.json `links` as the runtime matches it (app/NNUniversalLinks.kt; iOS Navigation/NNUniversalLinks.swift;
// src/links opensApp): which https links of the app's domains open a route, which stay on the web. Patterns as in
// apple-app-site-association: `*` any characters, `?` one, over the whole path (percent-decoded). No Android API: the
// host JVM suite runs it (tests/kotlin/LinkRulesTests.kt).
class NNLinkRules(val domains: List<String>, val paths: List<Regex>, val exclude: List<Regex>) {
    /** `example.com` the host itself, `*.example.com` its subdomains. */
    fun covers(host: String) = domains.any { if (it.startsWith("*.")) host.endsWith(it.substring(1)) else host == it }
    fun opensApp(path: String) = exclude.none { it.matches(path) } && paths.any { it.matches(path) }

    /** What a link of the app's domains does: the path it opens (`/path?query#fragment`, its path `normalized`: the
     *  rules match the path the router opens), or `Outside`. */
    sealed class Match { data class Path(val path: String) : Match(); object Outside : Match() }

    /** `url`'s match; null for a URL of no domain of the app (another site, another scheme). */
    fun match(url: String): Match? {
        val u = uri(url) ?: return null
        val host = u.host?.lowercase() ?: return null
        if (!u.scheme.equals("https", ignoreCase = true) || !covers(host)) return null
        val path = normalized(u.rawPath ?: "")
        val decoded = percentDecoded(path) ?: return Match.Outside
        if (!opensApp(decoded)) return Match.Outside
        return Match.Path(path + (u.rawQuery?.let { "?$it" } ?: "") + (u.rawFragment?.let { "#$it" } ?: ""))
    }

    companion object {
        /** `path` percent-decoded as UTF-8, strictly (iOS removingPercentEncoding, TS decodeURIComponent): null for a `%`
         *  not before two hex digits or bytes that are not UTF-8 (`/x%FF`; URLDecoder wrote U+FFFD and the link opened). */
        fun percentDecoded(path: String): String? {
            val bytes = java.io.ByteArrayOutputStream(path.length)
            var i = 0
            while (i < path.length) {
                if (path[i] == '%') {
                    val byte = path.substring(i + 1, minOf(i + 3, path.length)).takeIf { it.length == 2 }?.toIntOrNull(16) ?: return null
                    bytes.write(byte); i += 3
                } else {
                    val n = Character.charCount(path.codePointAt(i))
                    bytes.write(path.substring(i, i + n).toByteArray(Charsets.UTF_8)); i += n
                }
            }
            return try { Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes.toByteArray())).toString() }
            catch (e: java.nio.charset.CharacterCodingException) { null }
        }

        /** `url` as java.net.URI, after its path, query and fragment are percent-encoded where URI refuses them and
         *  Foundation's URL(string:) encodes them (iOS opens such a link: `?utm_content=a|b` is `?utm_content=a%7Cb`):
         *  a space, `" < > \ ^ ` { | }`, `[ ]`, a `%` not before two hex digits, a second `#`, controls and non-ASCII
         *  (UTF-8). The authority stays as it is (null for `nn-app://a b`, as iOS). Null when it still does not parse. */
        fun uri(url: String): java.net.URI? {
            val colon = url.indexOf(':')
            var from = colon + 1
            if (colon > 0 && url.startsWith("//", from)) from = url.indexOfAny(charArrayOf('/', '?', '#'), from + 2).let { if (it < 0) url.length else it }
            val b = StringBuilder(url.length + 16).append(url, 0, from)
            var hash = false
            var i = from
            fun hex(k: Int) = k < url.length && url[k].let { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }
            while (i < url.length) {
                val c = url.codePointAt(i)
                val n = Character.charCount(c)
                val keep = when {
                    c == '#'.code -> !hash.also { hash = true }
                    c == '%'.code -> hex(i + 1) && hex(i + 2)
                    c <= 0x20 || c >= 0x7f -> false
                    else -> c.toChar() !in "\"<>\\^`{|}[]"
                }
                if (keep) b.append(url, i, i + n)
                else for (byte in url.substring(i, i + n).toByteArray(Charsets.UTF_8)) b.append('%').append("%02X".format(byte.toInt() and 0xff))
                i += n
            }
            return try { java.net.URI(b.toString()) } catch (e: java.net.URISyntaxException) { null }
        }

        /** The manifest's JSON `{domains, paths, exclude}`, or null (none, or no domain). */
        fun parse(json: String?): NNLinkRules? {
            val d = json?.let { try { dev.nextnative.model.NNJSON.asObject(dev.nextnative.model.NNJSON.parse(it)) } catch (e: Exception) { null } } ?: return null
            fun list(k: String) = (d[k] as? List<*>)?.filterIsInstance<String>() ?: emptyList()
            val domains = list("domains").map { it.lowercase() }.ifEmpty { return null }
            return NNLinkRules(domains, list("paths").map(::pattern), list("exclude").map(::pattern))
        }

        /** A percent-encoded path as the router reads it (NNBasePath.inApp; iOS NNLinkRules.normalized): `.` / `..`
         *  segments (`%2e` too, as WHATWG URL) removed, then repeated slashes collapsed; `/` for none. Android and iOS
         *  hand the app a link as written (`/public/../admin`, `//admin`, `/public/%2e%2e/admin`), which opens `/admin`
         *  (antigravity-security H3). */
        fun normalized(path: String): String {
            val segments = path.split('/')
            val out = ArrayList<String>()
            for (i in 1 until segments.size) {
                val last = i == segments.size - 1
                when (segments[i].lowercase()) {
                    ".", "%2e" -> if (last) out.add("")
                    "..", ".%2e", "%2e.", "%2e%2e" -> { out.removeLastOrNull(); if (last) out.add("") }
                    else -> out.add(segments[i])
                }
            }
            return ("/" + out.joinToString("/")).replace(SLASHES, "/")
        }
        private val SLASHES = Regex("/{2,}")

        /** A `links` pattern as a regular expression over the whole path. */
        fun pattern(p: String) = Regex(p.map { when (it) { '*' -> ".*"; '?' -> "."; else -> Regex.escape(it.toString()) } }.joinToString(""), RegexOption.DOT_MATCHES_ALL)
    }
}

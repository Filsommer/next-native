// The runtime's cookie jar (app/NNHttp: fetch, Server Actions, route requests, images and web islands share it), the
// twin of what HTTPCookieStorage.shared does on iOS: cookies kept and sent as RFC 6265 and its update 6265bis (what
// browsers implement) say. It is the runtime's own: java.net's CookieManager/HttpCookie are not RFC 6265 — an RFC 2965
// Cookie header for every Set-Cookie with Max-Age (`name="v"; $Path="/"; $Domain="localhost.local"`, which servers read
// as a quoted value: Rallly's sign-in came back to its login page), names compared without case, no host-only cookies
// (`example.com`'s went to `evilexample.com`), a Domain attribute never checked against the response's host, quotes
// dropped, a comma splitting a Max-Age cookie's value, and ART's put refusing a Path that is not a prefix of the
// response's path (§9).
//
// What it does: Set-Cookie parsing (§5.2: the last attribute wins, Max-Age over Expires, §5.1.1's date algorithm, an
// expiry at most 400 days away); storage (§5.3: host-only cookies, a Domain attribute must domain-match the response's
// host and not be a public suffix — `com`, `co.uk`, `vercel.app`: isPublicSuffix, ICANN and private rules —, the default
// path, a cookie replaced by the one with its name, domain and path, HttpOnly ones never set nor replaced from script;
// 6265bis: Secure ones only from secure origins (HTTPS, and http://localhost as in Chrome) and never shadowed from plain HTTP, the `__Secure-`/`__Host-` prefixes,
// no control characters, name + value at most 4096 bytes, 180 cookies per site, 3000 in all); the Cookie header (§5.4: host and path match,
// Secure only to secure origins, longer paths first, then older first). SameSite is kept, not applied: the runtime's requests
// are the app's own, as URLSession's are on iOS; the requests of a web island's foreign frames get no cookies at all
// (web/NNWebIslands.kt). The cookies with an expiry are kept across launches in `file` (noBackupFilesDir/nn-cookies.json), as
// HTTPCookieStorage.shared keeps them; session cookies end with the process, as when a browser quits. Pure JVM (the
// lockstep rule). Any thread.

package dev.nextnative.model

import java.io.File
import java.net.URI
import java.util.Locale

/** A stored cookie (RFC 6265 §5.3). `domain`: the response's host (host-only) or the Domain attribute, lowercase with
 *  no leading dot; `expiry`: ms since the epoch, Long.MAX_VALUE for a session cookie; `sameSite`: strict, lax, none or
 *  null (none given). */
class NNCookie(val name: String, val value: String, val domain: String, val hostOnly: Boolean, val path: String,
               val expiry: Long, val secure: Boolean, val httpOnly: Boolean, val sameSite: String?, val creation: Long) {
    val persistent: Boolean get() = expiry != Long.MAX_VALUE
    internal var lastAccess = creation
    override fun toString() = "$name=$value; domain=$domain${if (hostOnly) " (host-only)" else ""}; path=$path"
}

class NNCookieJar(private var file: File?, private val now: () -> Long = System::currentTimeMillis) {
    private val cookies = ArrayList<NNCookie>()
    private var loaded = false
    private var written: String? = null
    /** Creation times strictly increase (§5.4's order between cookies of equal path length). */
    private var clock = 0L

    /** The `Cookie` header for a request to `uri` (`script`: what `document.cookie` reads, no HttpOnly); null if none. */
    @Synchronized fun header(uri: URI, script: Boolean = false): String? {
        val sent = matching(uri, script)
        return if (sent.isEmpty()) null else sent.joinToString("; ") { if (it.name.isEmpty()) it.value else "${it.name}=${it.value}" }
    }

    /** The cookies a request to `uri` sends (§5.4), in the header's order. */
    @Synchronized fun matching(uri: URI, script: Boolean = false): List<NNCookie> {
        load()
        val host = NNCookies.canonicalHost(uri.host) ?: return emptyList()
        val path = uri.rawPath?.ifEmpty { null } ?: "/"
        val secure = NNCookies.isSecure(uri)
        val t = now()
        if (cookies.removeAll { it.expiry <= t }) save()
        val out = cookies.filter { c ->
            (if (c.hostOnly) host == c.domain else NNCookies.domainMatches(host, c.domain)) && NNCookies.pathMatches(path, c.path) &&
                (secure || !c.secure) && !(script && c.httpOnly)
        }.sortedWith(compareByDescending<NNCookie> { it.path.length }.thenBy { it.creation })
        for (c in out) c.lastAccess = t
        return out
    }

    /** A response's Set-Cookie values for a request to `uri` (an "HTTP" API: HttpOnly cookies allowed). */
    @Synchronized fun put(uri: URI, setCookies: List<String>, deploymentPin: Boolean = false) {
        if (setCookies.isEmpty()) return
        var dirty = false
        for (v in setCookies) if (store(uri, v, http = true, saveNow = false)) dirty = true
        if (dirty) save(deploymentPin)
    }

    /** `document.cookie = value` for the page at `uri` (a "non-HTTP" API: never HttpOnly, never replacing one). */
    @Synchronized fun setFromScript(uri: URI, value: String) { store(uri, value, http = false, saveNow = true) }

    /** Removes the cookies named `name` that a request to `uri` would send (the OTA pin, app/NNDeployment). */
    @Synchronized fun remove(uri: URI, name: String) {
        val gone = matching(uri).filter { it.name == name }.toSet()
        if (gone.isNotEmpty()) { cookies.removeAll { it in gone }; save() }
    }

    /** Every stored cookie (tests). */
    @Synchronized fun all(): List<NNCookie> { load(); return cookies.toList() }

    @Synchronized fun removeAll() { load(); cookies.clear(); save() }

    /** Next Native Go switches projects: the cookies stay in the current file, the jar starts again from `newFile`'s. */
    @Synchronized fun swap(newFile: File?) { load(); save(); cookies.clear(); file = newFile; loaded = false; written = null }

    private fun store(uri: URI, header: String, http: Boolean, saveNow: Boolean): Boolean {
        load()
        val host = NNCookies.canonicalHost(uri.host) ?: return false
        val c = NNCookies.parse(header) ?: return false
        val t = now()
        val latest = t + NNCookies.MAX_AGE_S * 1000
        val expiry = when { // §5.3 step 3: Max-Age wins over Expires; 6265bis: at most 400 days away
            c.maxAge != null -> if (c.maxAge <= 0) Long.MIN_VALUE else t + c.maxAge * 1000
            c.expires != null -> minOf(c.expires, latest)
            else -> Long.MAX_VALUE
        }
        // §5.3 steps 4-6: a Domain attribute names the response's host or a parent of it, never a public suffix (a single
        // label, as `com`, or one of isPublicSuffix's, as `co.uk`; the same as the host: host-only); for an IP address only
        // the address itself, host-only (as Chromium and Firefox: `ip=2` then replaces `ip=1; Domain=10.0.2.2`)
        var domain = host
        var hostOnly = true
        val d = c.domain
        if (!d.isNullOrEmpty()) {
            if (NNCookies.isPublicSuffix(d) || NNCookies.isIp(host)) { if (d != host) return false }
            else if (!NNCookies.domainMatches(host, d)) return false
            else { domain = d; hostOnly = false }
        }
        val path = c.path ?: NNCookies.defaultPath(uri.rawPath)
        val secureOrigin = NNCookies.isSecure(uri)
        if (c.secure && !secureOrigin) return false // 6265bis §5.7 step 14
        if (c.httpOnly && !http) return false // §5.3 step 10
        // 6265bis step 16: a plain-HTTP response does not shadow a Secure cookie (at its path or below: the test is not
        // symmetric, the draft's note; Chrome and iOS's store the same)
        if (!c.secure && !secureOrigin && cookies.any {
                it.secure && it.name == c.name && it.expiry > t && NNCookies.pathMatches(path, it.path) &&
                    (NNCookies.domainMatches(domain, it.domain) || NNCookies.domainMatches(it.domain, domain))
            }) return false
        // the cookie prefixes (6265bis §4.1.3): `__Host-` with Secure, no Domain attribute and an explicit `Path=/`
        if (c.name.startsWith("__Secure-", ignoreCase = true) && !c.secure) return false
        if (c.name.startsWith("__Host-", ignoreCase = true) && (!c.secure || c.domain != null || c.path != "/")) return false
        // §5.3 step 11: the cookie with the same name, domain and path is replaced (its creation time kept)
        var creation = maxOf(t, clock + 1)
        val i = cookies.indexOfFirst { it.name == c.name && it.domain == domain && it.hostOnly == hostOnly && it.path == path }
        if (i >= 0) {
            val old = cookies[i]
            if (!http && old.httpOnly) return false
            creation = old.creation
            cookies.removeAt(i)
        } else clock = creation
        if (expiry > t) {
            cookies.add(NNCookie(c.name, c.value, domain, hostOnly, path, expiry, c.secure, c.httpOnly, c.sameSite, creation).also { it.lastAccess = t })
            // at most 180 per site (Chrome's per-domain limit, by registrable domain; §6.1: at least 50), its least
            // recently used going first: a server a fetch() reaches cannot push the app's cookies out from its hosts
            val site = NNCookies.site(domain)
            val ofSite = cookies.filter { it.domain.endsWith(site) && NNCookies.site(it.domain) == site }
            if (ofSite.size > MAX_COOKIES_PER_SITE) ofSite.minByOrNull { it.lastAccess }?.let { cookies.remove(it) }
            if (cookies.size > MAX_COOKIES) cookies.minByOrNull { it.lastAccess }?.let { cookies.remove(it) }
        }
        if (saveNow) save()
        return true
    }

    // MARK: the file

    /** The cookies with an expiry, as the file holds them (expiry and creation in ms since the epoch). */
    @Synchronized fun persisted(): String {
        load()
        val t = now()
        return cookies.filter { it.persistent && it.expiry > t }.joinToString(",\n", "[", "]") { c ->
            "{\"name\":${q(c.name)},\"value\":${q(c.value)},\"domain\":${q(c.domain)},\"hostOnly\":${c.hostOnly},\"path\":${q(c.path)}," +
                "\"secure\":${c.secure},\"httpOnly\":${c.httpOnly},\"sameSite\":${q(c.sameSite)},\"expires\":${c.expiry},\"creation\":${c.creation}}"
        }
    }

    /** The jar may have changed (any thread, inside its lock: post, do not call back): web islands' pages hold a copy
     *  of what document.cookie reads (web/NNWebIslands.cookiesChanged; iOS NNScriptCookies.onChange). */
    @Volatile var onChange: (() -> Unit)? = null
    /** Invalidate pending launch responses even for session cookies that never go to disk. */
    @Volatile var onMutation: (() -> Unit)? = null

    private fun save(deploymentPin: Boolean = false) {
        if (!deploymentPin) onMutation?.invoke()
        onChange?.invoke()
        val f = file ?: return
        val text = persisted()
        if (text == written) return
        written = text
        try {
            val tmp = File(f.path + ".tmp")
            tmp.writeText(text)
            if (!tmp.renameTo(f)) { f.delete(); tmp.renameTo(f) }
        } catch (e: Exception) {}
    }

    /** Once, at the first use (the first request of a launch). */
    private fun load() {
        if (loaded) return
        loaded = true
        val f = file ?: return
        val rows = try { NNJSON.asObjectList(NNJSON.parse(f.readBytes())) } catch (e: Exception) { null } ?: return
        val t = now()
        for (r in rows) {
            val expires = (r["expires"] as? Number)?.toLong() ?: continue
            val name = r["name"] as? String ?: continue
            if (expires <= t) continue
            var domain = (r["domain"] as? String)?.removePrefix(".")?.lowercase(Locale.ROOT)
            val hostOnly: Boolean = r["hostOnly"] as? Boolean ?: run { // the first format (java.net's store: the response's
                // uri, and its Domain attribute or its host + ".local")
                val host = try { NNCookies.canonicalHost(URI(r["uri"] as? String ?: "").host) } catch (e: Exception) { null }
                (domain == null || domain == host || domain == "$host.local").also { if (it) domain = host }
            }
            // The stored jar may predate a suffix-list update.
            if (!hostOnly && NNCookies.isPublicSuffix(domain ?: continue)) continue
            val creation = (r["creation"] as? Number)?.toLong() ?: t
            cookies.add(NNCookie(name, r["value"] as? String ?: "", domain ?: continue, hostOnly, r["path"] as? String ?: "/", expires,
                r["secure"] == true, r["httpOnly"] == true, r["sameSite"] as? String, creation).also { it.lastAccess = t })
            clock = maxOf(clock, creation)
        }
        written = persisted()
    }

    private fun q(s: String?): String {
        if (s == null) return "null"
        val b = StringBuilder("\"")
        for (ch in s) when {
            ch == '"' -> b.append("\\\"")
            ch == '\\' -> b.append("\\\\")
            ch < ' ' -> b.append(String.format("\\u%04x", ch.code))
            else -> b.append(ch)
        }
        return b.append('"').toString()
    }

    companion object {
        const val MAX_COOKIES = 3000
        const val MAX_COOKIES_PER_SITE = 180
    }
}

/** RFC 6265's algorithms, for the jar and its tests. */
object NNCookies {
    /** 6265bis: an expiry at most 400 days away. */
    const val MAX_AGE_S = 400L * 24 * 3600

    /** The default * rule covers a single label. A wildcard consumes exactly
     *  one label, and a matching exception wins over the wildcard. */
    fun isPublicSuffix(domain: String): Boolean {
        val dot = domain.indexOf('.')
        if (dot < 0 || domain in publicSuffixRules) return true
        return "*" + domain.substring(dot) in publicSuffixRules && "!$domain" !in publicSuffixRules
    }

    /** The registrable domain of a cookie's domain (the public suffix and one label more; an IP address, a single label
     *  or a public suffix itself as it is): the jar's per-site quota. */
    fun site(domain: String): String {
        if (isIp(domain)) return domain
        var d = domain
        while (true) {
            val parent = d.substringAfter('.', "")
            if (parent.isEmpty() || isPublicSuffix(parent) || "!$d" in publicSuffixRules) return d
            d = parent
        }
    }


    class Parsed(val name: String, val value: String, val expires: Long?, val maxAge: Long?, val domain: String?, val path: String?,
                 val secure: Boolean, val httpOnly: Boolean, val sameSite: String?)

    /** §5.2 (6265bis §5.6): a Set-Cookie value; null when the user agent ignores it. */
    fun parse(header: String): Parsed? {
        val parts = header.split(';')
        val pair = parts[0]
        val eq = pair.indexOf('=')
        val name = (if (eq < 0) "" else pair.substring(0, eq)).trim(' ', '\t')
        val value = (if (eq < 0) pair else pair.substring(eq + 1)).trim(' ', '\t')
        if (name.isEmpty() && value.isEmpty()) return null
        if ((name + value).any { (it < ' ' && it != '\t') || it == '\u007f' }) return null
        if (name.toByteArray(Charsets.UTF_8).size + value.toByteArray(Charsets.UTF_8).size > 4096) return null
        var expires: Long? = null
        var maxAge: Long? = null
        var domain: String? = null
        var path: String? = null
        var secure = false
        var httpOnly = false
        var sameSite: String? = null
        for (a in parts.drop(1)) {
            val e = a.indexOf('=')
            val key = (if (e < 0) a else a.substring(0, e)).trim(' ', '\t').lowercase(Locale.ROOT)
            val v = if (e < 0) "" else a.substring(e + 1).trim(' ', '\t')
            if (v.length > 1024) continue
            when (key) {
                "expires" -> parseDate(v)?.let { expires = it }
                "max-age" -> parseMaxAge(v)?.let { maxAge = it }
                "domain" -> if (v.isNotEmpty()) domain = v.removePrefix(".").lowercase(Locale.ROOT) // empty: ignored
                "path" -> path = if (v.startsWith("/")) v else null // empty or relative: the default path
                "secure" -> secure = true
                "httponly" -> httpOnly = true
                "samesite" -> sameSite = v.lowercase(Locale.ROOT).takeIf { it == "strict" || it == "lax" || it == "none" }
            }
        }
        return Parsed(name, value, expires, maxAge, domain, path, secure, httpOnly, sameSite)
    }

    /** §5.2.2: delta-seconds (≤ 0: now), at most 400 days; null when the attribute is ignored. */
    fun parseMaxAge(v: String): Long? {
        val digits = v.removePrefix("-")
        if (digits.isEmpty() || !digits.all { it in '0'..'9' }) return null
        if (v.startsWith("-")) return 0
        val n = digits.trimStart('0')
        return if (n.length > 12) MAX_AGE_S else minOf((n.ifEmpty { "0" }).toLong(), MAX_AGE_S)
    }

    private val MONTHS = listOf("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")

    private fun isDelimiter(c: Char) = c == '\t' || c in ' '..'/' || c in ';'..'@' || c in '['..'`' || c in '{'..'~'

    /** `token` starts with min..max digits, then its end or a non-digit: their value. */
    private fun leading(token: String, from: Int, min: Int, max: Int): Pair<Int, Int>? {
        var i = from
        while (i < token.length && i - from < max && token[i] in '0'..'9') i++
        if (i - from < min || (i < token.length && token[i] in '0'..'9')) return null
        return token.substring(from, i).toInt() to i
    }

    /** §5.1.1: a cookie date (ms since the epoch, UTC); null when it does not parse. */
    fun parseDate(s: String): Long? {
        var time: IntArray? = null
        var day = -1
        var month = -1
        var year = -1
        val tokens = ArrayList<String>()
        val b = StringBuilder()
        for (c in s) if (isDelimiter(c)) { if (b.isNotEmpty()) { tokens.add(b.toString()); b.clear() } } else b.append(c)
        if (b.isNotEmpty()) tokens.add(b.toString())
        for (token in tokens) {
            if (time == null) {
                val h = leading(token, 0, 1, 2)
                val m = h?.takeIf { it.second < token.length && token[it.second] == ':' }?.let { leading(token, it.second + 1, 1, 2) }
                val sec = m?.takeIf { it.second < token.length && token[it.second] == ':' }?.let { leading(token, it.second + 1, 1, 2) }
                if (h != null && m != null && sec != null) { time = intArrayOf(h.first, m.first, sec.first); continue }
            }
            if (day < 0) { val d = leading(token, 0, 1, 2); if (d != null) { day = d.first; continue } }
            if (month < 0 && token.length >= 3) { val i = MONTHS.indexOf(token.substring(0, 3).lowercase(Locale.ROOT)); if (i >= 0) { month = i + 1; continue } }
            if (year < 0) { val y = leading(token, 0, 2, 4); if (y != null) { year = y.first; continue } }
        }
        if (year in 70..99) year += 1900 else if (year in 0..69) year += 2000
        val t = time ?: return null
        if (day !in 1..31 || month < 1 || year < 1601 || t[0] > 23 || t[1] > 59 || t[2] > 59) return null
        val leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
        val days = intArrayOf(31, if (leap) 29 else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)
        if (day > days[month - 1]) return null
        return ((daysFromCivil(year, month, day) * 24 + t[0]) * 60 + t[1]) * 60_000L + t[2] * 1000L
    }

    /** Days since 1970-01-01 of a proleptic Gregorian date. */
    private fun daysFromCivil(y0: Int, m: Int, d: Int): Long {
        val y = if (m <= 2) y0 - 1 else y0
        val era = (if (y >= 0) y else y - 399) / 400
        val yoe = y - era * 400
        val doy = (153 * (m + (if (m > 2) -3 else 9)) + 2) / 5 + d - 1
        val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146097L + doe - 719468
    }

    /** A request's host as cookies compare it: lowercase, without a trailing dot; null without one. */
    fun canonicalHost(host: String?): String? = host?.lowercase(Locale.ROOT)?.trimEnd('.')?.ifEmpty { null }

    private val IPV4 = Regex("^[0-9]+(\\.[0-9]+){3}$")
    fun isIp(host: String) = host.startsWith("[") || host.contains(':') || IPV4.matches(host)

    /** §5.1.3: `host` domain-matches `domain` (the same, or a name under it; never for an IP address). */
    fun domainMatches(host: String, domain: String): Boolean =
        host == domain || (!isIp(host) && host.length > domain.length && host.endsWith(domain) && host[host.length - domain.length - 1] == '.')

    /** §5.1.4's default-path of a request path. */
    fun defaultPath(path: String?): String {
        if (path.isNullOrEmpty() || !path.startsWith("/")) return "/"
        val i = path.lastIndexOf('/')
        return if (i <= 0) "/" else path.substring(0, i)
    }

    /** §5.1.4: `cookiePath` path-matches `requestPath`. */
    fun pathMatches(requestPath: String, cookiePath: String): Boolean {
        if (requestPath == cookiePath) return true
        if (!requestPath.startsWith(cookiePath)) return false
        return cookiePath.endsWith("/") || requestPath[cookiePath.length] == '/'
    }

    /** A "secure" origin for cookies: HTTPS (and WSS), and as in Chrome a potentially trustworthy http:// one: the host
     *  `localhost` or `*.localhost`, 127.0.0.0/8, `[::1]` (6265bis §5.8.1, Secure Contexts §3.1; the cookie vectors' L
     *  cases, checked against Chromium). An emulator's `10.0.2.2` is not one: Chrome there neither. */
    fun isSecure(uri: URI): Boolean {
        if (uri.scheme.equals("https", ignoreCase = true) || uri.scheme.equals("wss", ignoreCase = true)) return true
        if (!uri.scheme.equals("http", ignoreCase = true) && !uri.scheme.equals("ws", ignoreCase = true)) return false
        val host = (uri.host ?: return false).lowercase(Locale.ROOT).trimEnd('.')
        return host == "localhost" || host.endsWith(".localhost") || host == "[::1]" || host == "::1" ||
            (host.startsWith("127.") && host.split('.').let { p -> p.size == 4 && p.all { it.toIntOrNull()?.let { n -> n in 0..255 } == true } })
    }
}

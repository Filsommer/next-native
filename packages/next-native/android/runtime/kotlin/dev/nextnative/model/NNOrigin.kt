// Which URLs are the app's (pure, JVM-tested: tests/kotlin/OriginTests.kt; security-fetch-and-links F2 / F7).
//   pathOn(url, origin)        url's path, query and fragment when it is on `origin` (scheme, host, port), else null
//   otherScheme(url)           an absolute URL of a scheme other than http(s): never a route
//   cacheFile(url, cacheDir)   a file: URL's file when it is inside a folder of the cache directory JS gets files from (JS_FILES), else null
//   pickedDocument(…)          whether a picker app's answer may be read: another app's content://, never file: or our own provider
//   pickedFileName(name)       a picked document's name as a file name (no `/`, `.`, `..`, control characters)
//   scheme(url)                an absolute URL's scheme, lowercased (null for a relative one)
//   redacted(text)             text for the log: URLs without their query and fragment, data: URLs cut short
package dev.nextnative.model

import java.io.File
import java.net.URI
import java.net.URL

object NNOrigin {
    private val AUTHORITY = Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://[^/?#]*")
    private val SCHEME = Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:")

    /** `tel:…`, `myapp://…`: java.net.URL has no handler for most schemes, and NNHttp.resolve's fallback glued them to
     *  the route (`/products` + `tel:1` = the route `/productstel:1`); iOS's URL(string:) sees the scheme. */
    fun otherScheme(url: String): Boolean = SCHEME.find(url)?.value?.lowercase().let { it != null && it != "http:" && it != "https:" }

    /** Origins compared as scheme + host + port (default ports filled in), as iOS NNRouter.sameOrigin and the auth sheet
     *  do: `https://app.example.com.evil.com/x` is not on `https://app.example.com` (a string prefix said it was). */
    fun pathOn(url: String, origin: String): String? {
        val u = try { URL(url) } catch (e: Exception) { return null }
        val o = try { URL(origin) } catch (e: Exception) { return null }
        val port = { x: URL -> if (x.port >= 0) x.port else x.defaultPort }
        if (!u.protocol.equals(o.protocol, true) || !u.host.equals(o.host, true) || port(u) != port(o)) return null
        val authority = AUTHORITY.find(url) ?: return null
        return url.substring(authority.range.last + 1).ifEmpty { "/" }
    }

    /** The file a file: URL names, symlinks and `..` resolved, when it is inside `cacheDir` (where native modules put
     *  the files they hand to JS: the camera's photo, a picked file's copy); null for anything else, as Chrome loads no
     *  file: URL (iOS NNWebFetch.inCaches). */
    fun cacheFile(url: String, cacheDir: File?): File? {
        val root = cacheDir?.canonicalPath ?: return null
        val file = try { File(URI(url)).canonicalFile } catch (e: Exception) { return null }
        return file.takeIf { f -> JS_FILES.any { f.path.startsWith("$root/$it/") } }
    }

    /** The cache folders whose files JS gets as file: URLs: a picked file's copy and modules' files (nn-files: the image
     *  module's nn-files/nn-image; a package's own files go under nn-files/<name>), a recording (nn-rec), the camera's
     *  photo (nn-camera). Not the rest of the cache: the HTTP cache (other origins' responses, their Set-Cookie
     *  headers), WebView data, the launch snapshot (sec-runtime-native's file: review). iOS: NNWebFetch.jsFolders. */
    val JS_FILES = listOf("nn-files", "nn-rec", "nn-camera")

    /** A document an `ACTION_GET_CONTENT` picker answered may be read only when it is another app's content:// URI. Any
     *  app can answer that implicit intent, and ContentResolver opens what it names with this app's own rights: a
     *  file:///data/data/<app>/… URI (the cookie jar, localStorage) or a content:// URI of one of this app's providers
     *  would be copied and handed to the page's <input type=file> (antigravity-security H6). `owner`: the package of
     *  the provider of `authority` (PackageManager.resolveContentProvider, disabled ones too), `self` this app's. */
    fun pickedDocument(scheme: String?, authority: String?, owner: String?, self: String): Boolean =
        scheme.equals("content", ignoreCase = true) && !authority.isNullOrEmpty() && owner != self && authority != "$self.nnfiles"

    /** A picked document's display name as the name of its copy: its last path segment without control characters,
     *  "file" for an empty name, `.` or `..` (another app's provider names it). */
    fun pickedFileName(name: String?): String {
        val n = (name ?: "").substringAfterLast('/').filter { it >= ' ' && it != '\u007F' }.trim()
        return if (n.isEmpty() || n == "." || n == "..") "file" else n
    }

    /** `FILE:///x` → "file", `https://a` → "https", `/x` / `x` / `x/y:z` → null (a scheme is letters first, before any `/`). */
    fun scheme(url: String): String? = SCHEME.find(url)?.value?.dropLast(1)?.lowercase()

    /** For the log (release builds keep warnings): a URL's query and fragment carry tokens, invite codes, signed URLs'
     *  signatures; they are cut, as is a data: URL past its type (antigravity-security M17). */
    fun redacted(text: String): String = text
        .replace(LOGGED_URL) { m -> cut(m.value) { it.substringBefore('?').substringBefore('#') } }
        .replace(DATA_URL) { m -> cut(m.value) { it.substringBefore(',').take(40) + ",…" } }

    /** `f` of a URL found in text, the punctuation after it (`url: message`) kept. */
    private fun cut(found: String, f: (String) -> String): String {
        val url = found.dropLastWhile { it in ":;,.)" }
        return f(url) + found.substring(url.length)
    }

    private val LOGGED_URL = Regex("""\b[a-zA-Z][a-zA-Z0-9+.-]*://[^\s"'<>]*""")
    private val DATA_URL = Regex("""\bdata:[^\s"'<>]*""")
}

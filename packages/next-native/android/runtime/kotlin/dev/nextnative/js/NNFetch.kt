// fetch() on HttpURLConnection, the twin of ios/Runtime/JS/Web/NNWebFetch.swift (src/runtime/web/fetch.js has the JS
// half). Each request runs on a network thread (app/NNHttp's pool, with the process's cookie store shared with Server
// Actions and route requests); its head and body chunks are handed to nn-core, where they are buffered until JS asks
// for them (`fetchRead`), so a slow reader never piles up JS objects and an unread body costs no bridge calls. Backpressure:
// the network thread stops reading at HIGH_WATER bytes JS has not taken (read but not handed over) until JS takes some,
// asks for the whole body (it then reads on to the end) or aborts; a body nobody reads holds ≤ 1 MiB + one chunk.
//   JS → native: __nnWeb.fetch(id, method, url, headersJSON, body bytes | null, optionsJSON {redirect, cache, cookies}),
//                fetchRead(id, all), fetchAbort(id)       (headers as JSON: NNWebBridge.BOOT adapts the array)
//   native → JS: __nnWebFetchHeadJSON(id, status, url, redirected, headersJSON), __nnWebFetchFail(id, message, cause)
//                before a head, __nnWebFetchData(id, bytes | null, done, error | null) once per fetchRead,
//                __nnWebFetchSent(id, sent, total) while it sends a body whose options ask for `progress`
// Redirects are followed here, hop by hop (HttpURLConnection does not follow http ↔ https): Fetch's rules (303 / a POST
// on 301-302 → GET without its body headers, Authorization dropped on another origin, 20 hops). `cache` maps onto the
// HTTP cache (NNHttp.httpCache) as Fetch's modes do. file: URLs inside the cache directory are read here (200). Not supported: a method outside
// HttpURLConnection's (OPTIONS GET HEAD POST PUT DELETE TRACE PATCH: lower-case `patch`, WebDAV's; it throws → "Load
// failed", LIMITS.md), data: URLs (fetch.js answers them).

package dev.nextnative.js

import dev.nextnative.app.NNCore
import dev.nextnative.app.NNHttp
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNOrigin
import dev.nextnative.model.waitLikeChrome
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL

class NNFetch(
    private val callJS: (String, Array<Any?>) -> Unit,
    private val cacheDir: () -> java.io.File?,
    private val publicDoc: ((String) -> NNHttp.Response?)? = null,
) {
    private companion object {
        val REDIRECTS = setOf(301, 302, 303, 307, 308)
        /** The bytes read and not yet handed to JS at which the network thread waits (NNWebFetch.swift: the same). */
        const val HIGH_WATER = 1 shl 20
        /** Fetch's request-body-header names, dropped with the body on a redirect to GET. */
        val BODY_HEADERS = setOf("content-encoding", "content-language", "content-location", "content-type")
    }

    private class Request(val id: Int) {
        @Volatile var connection: HttpURLConnection? = null
        @Volatile var aborted = false
        val buffer = ByteArrayOutputStream()
        var done = false
        var error: String? = null
        var headSent = false
        /** JS is waiting for bytes: true wants the whole body at the end, false the next chunk. */
        var read: Boolean? = null
        /** JS wants the body's upload progress (XMLHttpRequest.upload). */
        var progress = false
        /** Bytes read off the connection and not yet handed to JS, and whether JS asked for the whole body (`lock`). */
        private var unread = 0L
        private var wantsAll = false
        private val lock = Object()

        /** The network thread, before a read: waits while JS holds back (HIGH_WATER unread, no whole-body read, no abort). */
        fun awaitRoom() = synchronized(lock) { while (unread >= HIGH_WATER && !wantsAll && !aborted) lock.wait() }
        fun added(n: Int) = synchronized(lock) { unread += n }
        /** nn-core: `n` bytes went to JS, or JS asked for the whole body, or the request was aborted. */
        fun taken(n: Int, all: Boolean = false) = synchronized(lock) { unread -= n; if (all) wantsAll = true; lock.notifyAll() }
    }

    private val requests = HashMap<Int, Request>() // nn-core

    fun start(id: Int, method: String, url: String, headersJSON: String, body: ByteArray?, optionsJSON: String) {
        val headers = (try { NNJSON.parse(headersJSON) as? List<*> } catch (e: Exception) { null }) ?: emptyList<Any?>()
        val options = try { NNJSON.asObject(NNJSON.parse(optionsJSON)) } catch (e: Exception) { null } ?: emptyMap()
        val redirect = options["redirect"] as? String ?: "follow"
        val cache = options["cache"] as? String ?: "default"
        val credentials = Credentials(options["cookies"] != false, options["credentials"] as? String, options["origin"] as? String)
        val r = Request(id)
        r.progress = options["progress"] == true
        requests[id] = r
        NNHttp.cookies // installs the shared cookie store
        NNHttp.pool.execute { run(r, id, method, url, headers, body, redirect, cache, credentials) }
    }

    /** Fetch's credentials per hop: "include" always, "omit" never, "same-origin" while every URL of the chain is on the
     *  page's origin (one hop elsewhere and the rest send and keep none: the page's cookies went to the other site when
     *  the first hop's choice held for the chain). An older fetch.js sends only `cookies`: it holds for every hop. */
    private class Credentials(val first: Boolean, val mode: String?, val origin: String?) {
        private var tainted = false
        fun forHop(url: String): Boolean {
            if (origin == null || NNOrigin.pathOn(url, origin) == null) tainted = true
            return when (mode) { "include" -> true; "omit" -> false; "same-origin" -> !tainted; else -> first }
        }
    }

    /** The request on a network thread; each hop inside `withoutCookies` when it sends and keeps none. */
    private fun run(r: Request, id: Int, method0: String, url: String, headers: List<Any?>, body0: ByteArray?, redirect: String, cache: String, credentials: Credentials) {
        // Only event-stream data marks a live frame. Headers, bytes and EOF
        // share the network queue with ordinary fetches and WebSockets.
        var events = false
        fun deliver(task: () -> Unit) = if (events) NNCore.postStream(task) else NNCore.postNetwork(task)
        var conn: HttpURLConnection? = null
        try {
            if (url.startsWith("file:")) return file(r, id, url)
            // Offline bundle (no serverUrl): serve GET/HEAD to `http://localhost/<path>` from bundled `public/` files.
            if ((method0 == "GET" || method0 == "HEAD") && publicDoc != null) {
                val u = try { URL(url) } catch (_: Exception) { null }
                if (u != null && u.protocol.equals("http", ignoreCase = true) && u.host.equals("localhost", ignoreCase = true) &&
                    u.port == -1 && u.userInfo == null) {
                    val doc = publicDoc.invoke(u.path)
                    if (doc != null) {
                        val bytes = if (method0 == "HEAD") ByteArray(0) else doc.body
                        val type = doc.header("Content-Type") ?: "application/octet-stream"
                        val headJSON = NNJSONWriter.write(listOf("Content-Type", type, "Content-Length", doc.body.size.toString()))
                        NNCore.postNetwork {
                            if (requests[id] !== r) return@postNetwork
                            r.headSent = true
                            callJS("__nnWebFetchHeadJSON", arrayOf(id.toDouble(), 200.0, url, false, headJSON))
                            r.buffer.write(bytes); r.done = true; flush(r)
                        }
                        return
                    }
                }
            }
            NNHttp.httpCache
            var target = url
            var method = method0
            var body = body0
            var hops = 0
            var dropBodyHeaders = false
            var crossed = false // a hop to another origin: Authorization removed, for the rest of the chain (Fetch)
            while (true) {
                val c = URL(target).openConnection() as HttpURLConnection
                conn = c
                r.connection = c
                c.requestMethod = method
                c.instanceFollowRedirects = false
                c.waitLikeChrome() // no idle timeout, TCP's connect bound (model/NNIdleTimeout.kt)
                c.useCaches = cache != "no-store"
                val set = HashSet<String>()
                var i = 0
                while (i + 1 < headers.size) {
                    val k = (headers[i] as? String ?: "").lowercase()
                    i += 2
                    if ((k == "authorization" && crossed) || (dropBodyHeaders && k in BODY_HEADERS)) continue
                    set.add(k)
                    c.addRequestProperty(headers[i - 2] as String, headers[i - 1] as? String ?: "")
                }
                if ("accept" !in set) c.setRequestProperty("Accept", "*/*")
                if ("user-agent" !in set) c.setRequestProperty("User-Agent", NNHttp.userAgent)
                if ("accept-language" !in set) c.setRequestProperty("Accept-Language", NNHttp.acceptLanguage)
                // the app's server (route handlers): X-Next-Native (docs/guides/web-and-app.md)
                if (credentials.origin != null && NNOrigin.pathOn(target, credentials.origin) != null)
                    for ((k, v) in dev.nextnative.app.NNRuntime.identityHeaders) c.setRequestProperty(k, v)
                // Fetch's cache modes (HTTP-network-or-cache fetch): only-if-cached / force-cache take a stale entry
                if ("cache-control" !in set) when (cache) {
                    "no-store", "reload" -> { c.setRequestProperty("Cache-Control", "no-cache"); c.setRequestProperty("Pragma", "no-cache") }
                    "no-cache" -> c.setRequestProperty("Cache-Control", "max-age=0")
                    "force-cache" -> c.setRequestProperty("Cache-Control", "max-stale=2147483647")
                    "only-if-cached" -> c.setRequestProperty("Cache-Control", "only-if-cached, max-stale=2147483647")
                }
                val withCookies = credentials.forHop(target)
                val hopBody = body?.takeIf { method != "GET" && method != "HEAD" }
                val exchange = { if (hopBody != null) send(r, id, c, hopBody); c.responseCode }
                val status = if (withCookies) exchange() else NNHttp.withoutCookies(exchange)
                if (cache == "only-if-cached" && status == 504) return failNow(r, c, "not in the HTTP cache (only-if-cached)")
                val location = c.getHeaderField("Location")
                if (status !in REDIRECTS || location == null || redirect == "manual") break
                if (redirect == "error") return failNow(r, c, "redirect mode is \"error\"")
                val next = URL(URL(target), location)
                if (++hops > 20 || (next.protocol != "http" && next.protocol != "https")) return failNow(r, c, "redirect to $next")
                try { c.inputStream.use { } } catch (e: java.io.IOException) {} // the redirect's own body
                c.disconnect()
                if ((status == 303 && method != "HEAD") || ((status == 301 || status == 302) && method == "POST")) { method = "GET"; body = null; dropBodyHeaders = true }
                if (NNHttp.originOf(next.toString()) != NNHttp.originOf(target)) crossed = true
                target = next.toString()
            }
            val c = conn!!
            val status = c.responseCode
            val finalUrl = c.url.toString()
            val list = ArrayList<String>()
            // never Set-Cookie (a browser's fetch exposes none; the cookie store took them): any script could read an
            // HttpOnly cookie from __nnWebFetchHeadJSON before fetch.js dropped it (iOS NNWebFetch.headerList)
            for ((k, vs) in c.headerFields) if (k != null && !k.equals("set-cookie", true) && !k.equals("set-cookie2", true)) for (v in vs) { list.add(k); list.add(v) }
            val headJSON = NNJSONWriter.write(list)
            val redirected = hops > 0
            NNCore.postNetwork {
                if (requests[id] !== r) return@postNetwork
                r.headSent = true
                callJS("__nnWebFetchHeadJSON", arrayOf(id.toDouble(), status.toDouble(), finalUrl, redirected, headJSON))
            }
            events = c.contentType?.substringBefore(';')?.trim().equals("text/event-stream", ignoreCase = true)
            val stream = (if (status >= 400) c.errorStream else c.inputStream)
            if (stream != null) stream.use { s ->
                val chunk = ByteArray(16384)
                while (!r.aborted) {
                    r.awaitRoom()
                    if (r.aborted) break
                    val n = s.read(chunk)
                    if (n < 0) break
                    val copy = chunk.copyOf(n)
                    r.added(n)
                    deliver { if (requests[id] === r) { r.buffer.write(copy); flush(r) } }
                }
            }
            deliver { if (requests[id] === r) { r.done = true; flush(r) } }
        } catch (e: Exception) {
            if (r.aborted) return
            deliver {
                if (requests[id] !== r) return@deliver
                if (!r.headSent) fail(r, "Load failed", e.message ?: e.toString())
                else { r.done = true; r.error = e.message ?: e.toString(); flush(r) }
            }
        } finally {
            if (r.aborted) r.connection?.disconnect()
        }
    }

    /** The request body, with its upload progress when JS asked (at most every 50 ms and at its end:
     *  `__nnWebFetchSent`, xhr.js' upload events). */
    private fun send(r: Request, id: Int, c: HttpURLConnection, body: ByteArray) {
        c.doOutput = true
        c.setFixedLengthStreamingMode(body.size)
        c.outputStream.use { out ->
            if (!r.progress) return@use out.write(body)
            var at = 0
            var last = 0L
            while (at < body.size) {
                val n = minOf(65536, body.size - at)
                out.write(body, at, n)
                at += n
                val now = android.os.SystemClock.uptimeMillis()
                if (now - last < 50 && at < body.size) continue
                last = now
                val sent = at.toDouble()
                NNCore.postNetwork { if (requests[id] === r) callJS("__nnWebFetchSent", arrayOf(id.toDouble(), sent, body.size.toDouble())) }
            }
        }
    }

    /** A file: URL (a picker's or the camera's result), as iOS answers it: 200 with its type and length, or a failure;
     *  only inside the app's cache directory (model/NNOrigin.cacheFile), else Chrome's rejection of every file: fetch. */
    private fun file(r: Request, id: Int, url: String) {
        val f = NNOrigin.cacheFile(url, cacheDir())
        if (f == null) {
            NNCore.postNetwork { if (requests[id] === r) fail(r, "Failed to fetch", "Fetch API cannot load $url: outside the app's cache directory") }
            return
        }
        val bytes = f.readBytes()
        val type = java.net.URLConnection.guessContentTypeFromName(f.name) ?: "application/octet-stream"
        val headJSON = NNJSONWriter.write(listOf("Content-Type", type, "Content-Length", bytes.size.toString()))
        NNCore.postNetwork {
            if (requests[id] !== r) return@postNetwork
            r.headSent = true
            callJS("__nnWebFetchHeadJSON", arrayOf(id.toDouble(), 200.0, url, false, headJSON))
            r.buffer.write(bytes); r.done = true; flush(r)
        }
    }

    private fun failNow(r: Request, c: HttpURLConnection, cause: String) {
        c.disconnect()
        fail(r, "Load failed", cause)
    }

    fun read(id: Int, all: Boolean) {
        val r = requests[id] ?: return deliver(id, null, true, "The request was aborted")
        r.read = all
        if (all) r.taken(0, all = true) // the whole body: the network thread reads on to the end
        flush(r)
    }

    fun abort(id: Int) {
        val r = requests.remove(id) ?: return
        r.aborted = true
        r.taken(0) // (a network thread waiting for room ends)
        NNHttp.pool.execute { r.connection?.disconnect() }
    }

    /** Every request of a JS runtime that is going (NNWebBridge.dispose): their threads and connections end, and none
     *  hands a late chunk to the next runtime (whose fetch ids start over). */
    fun abortAll() { for (id in requests.keys.toList()) abort(id) }

    private fun fail(r: Request, message: String, cause: String) {
        NNCore.postNetwork {
            if (requests[r.id] !== r) return@postNetwork
            requests.remove(r.id)
            callJS("__nnWebFetchFail", arrayOf(r.id.toDouble(), message, cause))
        }
    }

    private fun flush(r: Request) {
        val all = r.read ?: return
        if (!(r.done || (!all && r.buffer.size() > 0))) return
        r.read = null
        val chunk = r.buffer.toByteArray()
        r.buffer.reset()
        r.taken(chunk.size)
        if (r.done) requests.remove(r.id)
        deliver(r.id, chunk, r.done, r.error)
    }

    private fun deliver(id: Int, chunk: ByteArray?, done: Boolean, error: String?) {
        callJS("__nnWebFetchData", arrayOf(id.toDouble(), chunk, done, error))
    }
}

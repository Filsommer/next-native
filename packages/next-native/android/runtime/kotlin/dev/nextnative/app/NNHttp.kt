// HTTP for the runtime (the io pool): Server Actions, live route payloads, images, web
// islands and the islands' fetch() share one cookie jar (model/NNCookies.kt's RFC 6265 jar behind the process's
// CookieHandler, which HttpURLConnection consults), the twin of iOS's HTTPCookieStorage.shared, and one user agent
// (navigator.userAgent).
// The server is the bundle's `serverUrl`, or the launch extra `--es NNServerUrl http://localhost:3000` (through
// `adb reverse`), the twin of iOS's -NNServerUrl.

package dev.nextnative.app

import android.os.Build
import java.io.ByteArrayOutputStream
import java.io.InputStream
import dev.nextnative.model.NNCookieJar
import dev.nextnative.model.waitLikeChrome
import java.net.CookieHandler
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ThreadFactory

object NNHttp {
    /** `navigator.userAgent`, sent by every request (`open`): Chrome on Android's form plus `NextNative <application
     *  id>/<version>` (the app, NNRuntime.userAgentToken; read once NNRuntime.init ran: NNLaunch.start), so `userAgent()` /
     *  UA parsers read Chrome on a mobile (without `Chrome/`: "Mobile Safari"). The version is the Chrome release the
     *  runtime is checked against, reduced as Chrome's (`157.0.0.0`): the installed WebView's is not visible to the app
     *  until WebView loads (package visibility), so reading it made the UA differ between launches. */
    val userAgent: String by lazy {
        "Mozilla/5.0 (Linux; Android ${Build.VERSION.RELEASE}; ${Build.MODEL}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Mobile Safari/537.36 NextNative ${NNRuntime.userAgentToken}"
    }

    /** `Accept-Language`, as Chrome on Android sends it (model/NNAcceptLanguage.kt) from the device's languages
     *  (LocaleList: the app's own per-app languages when set), read per request (a change in Settings reaches the next). */
    val acceptLanguage: String get() = dev.nextnative.model.NNAcceptLanguage.header(android.os.LocaleList.getDefault().toLanguageTags().split(','))

    /** An image's `Accept`, Chrome on Android's: names AVIF (decoded from Android 12) and WebP, so an image CDN or
     *  Next's optimizer (`images.formats`) answers them instead of the original. */
    val imageAccept: String get() =
        (if (Build.VERSION.SDK_INT >= 31) "image/avif," else "") + "image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"

    /** A connection to `url` with what a browser's request tells every server: `User-Agent` and `Accept-Language`
     *  (the caller's own headers, set afterwards, win). */
    fun open(url: String): HttpURLConnection = (URL(url).openConnection() as HttpURLConnection).apply {
        setRequestProperty("User-Agent", userAgent)
        setRequestProperty("Accept-Language", acceptLanguage)
    }

    /** The server: the launch extra NNServerUrl, else the bundle's serverUrl. */
    @Volatile var serverOverride: String? = null

    fun origin(bundle: NNBundle?): String? = serverOverride ?: bundle?.origin

    /** The app, for the cookie store's file (noBackupFilesDir/nn-cookies.json), resolved at the first request. */
    @Volatile private var app: android.content.Context? = null

    /** At the launch's start (NNLaunch), before any request. */
    fun init(context: android.content.Context) { if (app == null) app = context.applicationContext ?: context }

    /** The shared jar (the cookies with an expiry kept across launches in noBackupFilesDir/nn-cookies.json, as iOS's
     *  HTTPCookieStorage.shared keeps them), installed as the process's CookieHandler on first use. noBackupFilesDir: the
     *  session stays on this device, in no cloud backup nor device-to-device transfer whatever the maker
     *  (iOS excludes its cookie files from backups); a jar an older build kept in
     *  filesDir moves there once. */
    val cookies: NNCookieJar by lazy {
        val jar = (CookieHandler.getDefault() as? Jar)?.jar ?: run {
            val file = try {
                app?.let { a ->
                    java.io.File(a.noBackupFilesDir, "nn-cookies.json").also { f ->
                        val old = java.io.File(a.filesDir, "nn-cookies.json")
                        if (old.exists() && !f.exists()) old.renameTo(f)
                    }
                }
            } catch (e: Exception) { null }
            NNCookieJar(file).also { if (CookieHandler.getDefault() == null) CookieHandler.setDefault(Jar(it)) }
        }
        jar.onMutation = { NNLastLaunch.cache?.invalidate() }
        jar
    }

    /** The process's CookieHandler: the shared jar, except on a thread inside `withoutCookies` (OTA requests: a
     *  `__vdpl` cookie would pin the latest check, SPEC §15.1; fetch() with `credentials: "omit"`; a web island's
     *  foreign frames), which neither sends nor keeps cookies. */
    private class Jar(val jar: NNCookieJar) : CookieHandler() {
        override fun get(uri: java.net.URI, requestHeaders: MutableMap<String, MutableList<String>>): MutableMap<String, MutableList<String>> {
            if (bypass.get() == true) return HashMap()
            val header = jar.header(uri) ?: return HashMap()
            return hashMapOf("Cookie" to mutableListOf(header))
        }
        override fun put(uri: java.net.URI, responseHeaders: MutableMap<String, MutableList<String>>) {
            if (bypass.get() == true) return
            val values = responseHeaders.entries.filter { (it.key as String?).equals("Set-Cookie", ignoreCase = true) }.flatMap { it.value }
            if (values.isNotEmpty()) jar.put(uri, values)
        }
    }

    private val bypass = ThreadLocal<Boolean>()

    /** Runs `block` (blocking requests on this thread) without the shared cookies. */
    fun <T> withoutCookies(block: () -> T): T {
        cookies
        val before = bypass.get()
        bypass.set(true)
        try { return block() } finally { bypass.set(before) }
    }

    /** Network threads (requests block while they read); separate from the image io pool. */
    val pool: ExecutorService = Executors.newCachedThreadPool(object : ThreadFactory {
        private var n = 0
        override fun newThread(r: Runnable): Thread = Thread(r, "nn-net-${n++}").apply { isDaemon = true }
    })

    class Response(val status: Int, val url: String, val headers: List<Pair<String, String>>, val body: ByteArray,
                   val publicLaunch: NNLaunchCache.Permit? = null) {
        fun header(name: String): String? = headers.firstOrNull { it.first.equals(name, ignoreCase = true) }?.second
    }

    /** One request, read whole, on the network pool; `done` runs there (null response + message on failure).
     *  `stream(status, url, headers)`, once the response's headers are in: a sink that sees each part of the body as it
     *  is read (`bytes[0 ..< count]`, a buffer reused afterwards), or null (a route payload's snapshots: NNRouteRequest). */
    fun request(method: String, url: String, headers: List<Pair<String, String>>, body: ByteArray?, followRedirects: Boolean = true,
                stream: ((Int, String, List<Pair<String, String>>) -> ((ByteArray, Int) -> Unit)?)? = null,
                page: Boolean = false, launch: Boolean = false, done: (Response?, String?) -> Unit) {
        cookies
        pool.execute {
            var c: HttpURLConnection? = null
            // `page`: one of the requests Next's router makes with the window's fetch (route payloads, Server Actions):
            // through a page script's window.fetch first (js/NNPageFetch)
            val (sent, pageId) = if (page) dev.nextnative.js.NNPageFetch.decorate(method, url, headers) else headers to null
            var answered = false
            try {
                c = open(url)
                // Check after decoration. A page's fetch wrapper can add arbitrary credentials.
                var started = if (launch) NNLastLaunch.cache?.begin() else null
                if (launch && (pageId != null || CookieHandler.getDefault() !is Jar ||
                        !NNLaunchCache.anonymous(c.url, sent) || !NNLastLaunch.anonymous())) {
                    NNLastLaunch.cache?.invalidate()
                    started = null
                }
                c.requestMethod = method
                c.instanceFollowRedirects = followRedirects
                c.waitLikeChrome() // no idle timeout, TCP's connect bound (model/NNIdleTimeout.kt)
                c.useCaches = false
                for ((k, v) in sent) c.setRequestProperty(k, v)
                if (body != null) {
                    c.doOutput = true
                    c.setFixedLengthStreamingMode(body.size)
                    c.outputStream.use { it.write(body) }
                }
                val status = c.responseCode
                val input: InputStream? = if (status >= 400) c.errorStream else c.inputStream
                val head = headerList(c)
                val permit = started?.let { NNLaunchCache.permit(status, head, it) }
                if (launch && permit == null) NNLastLaunch.cache?.invalidate()
                answered = true
                dev.nextnative.js.NNPageFetch.answered(pageId, status, c.url.toString(), head)
                val sink = stream?.invoke(status, c.url.toString(), head)
                val bytes = input?.use { read(it, sink) } ?: ByteArray(0)
                done(Response(status, c.url.toString(), head, bytes, permit), null)
            } catch (e: Exception) {
                if (!answered) dev.nextnative.js.NNPageFetch.answered(pageId, 0, url, emptyList())
                done(null, e.message ?: e.toString())
            } finally {
                c?.disconnect()
            }
        }
    }

    fun headerList(c: HttpURLConnection): List<Pair<String, String>> {
        val out = ArrayList<Pair<String, String>>()
        for ((k, vs) in c.headerFields) if (k != null) for (v in vs) out.add(k to v)
        return out
    }

    fun read(s: InputStream, sink: ((ByteArray, Int) -> Unit)? = null): ByteArray {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(16384)
        while (true) {
            val n = s.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            sink?.invoke(buf, n)
        }
        return out.toByteArray()
    }

    /** The HTTP cache of fetch() and images (cacheDir/nn-http, 20 MB): the twin of iOS's URLCache.shared, which honours
     *  Cache-Control / ETag as Chrome's does. Installed as the process's ResponseCache on first use, before the request's
     *  connection opens (a connection takes the ResponseCache it is created with); route payloads, Server Actions, OTA and
     *  web islands' requests set `useCaches = false` (their own rules). */
    val httpCache: Unit by lazy {
        if (android.net.http.HttpResponseCache.getInstalled() == null) try {
            app?.let { android.net.http.HttpResponseCache.install(java.io.File(it.cacheDir, "nn-http"), 20L shl 20) }
        } catch (e: java.io.IOException) {}
    }

    /** `scheme://host[:port]`, what a browser sends as `Origin`. */
    fun originOf(url: String): String {
        val m = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*://[^/?#]+)").find(url) ?: return url
        return m.groupValues[1]
    }

    /** The path of `url` (no query, no fragment). */
    fun pathOf(url: String): String = url.substringBefore('#').substringBefore('?').removePrefix(originOf(url))

    /** `ref` against `base` (a route against the origin). */
    fun resolve(base: String, ref: String): String = try { URL(URL(base), ref).toString() } catch (e: Exception) { base.trimEnd('/') + ref }
}

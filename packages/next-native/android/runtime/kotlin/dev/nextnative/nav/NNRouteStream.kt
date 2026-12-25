// One live route request (SPEC §4.2), the twin of ios/Runtime/Navigation/NNRouteStream.swift:
// `GET <origin><path>?_rsc` with `RSC: 1` (+ `Next-HMR-Refresh: 1` in dev) over HttpURLConnection, never cached, parsed
// as the bytes stream in (the network on a net thread, the Flight parser on nn-core, as
// all Flight parsing is). Suspense fallbacks and loading.tsx show from the first rows, and pending rows fill in as they
// arrive. HTTP redirects (next.config, proxy) are not followed: the caller opens their target. A response cut short (it
// ends inside a row or before rows it references, or the connection dropped) is never rendered and is asked once more,
// as release's app/NNRouteRequest and iOS do (Next's MPA fallback); a second failure is the outcome (flight-resilience).
//
// B2 uses it for dev (live payloads from `next dev`); the router of phase C (C1) builds on it for release (OTA).

package dev.nextnative.nav

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import dev.nextnative.app.NNCore
import dev.nextnative.flight.FlightDataBytes
import dev.nextnative.flight.FlightStreamParser
import dev.nextnative.flight.NNModuleMap
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.waitLikeChrome
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

class NNRouteStream private constructor(
    private val url: String,
    moduleMap: NNModuleMap?,
    private val partial: ((NNRoutePayload) -> Unit)?,
    private val done: (Result<Outcome>) -> Unit,
    /** Dev inspector: the shell's session and this request's id (`debugIds`); the parser keeps `$nnDebug` for it. */
    private val debug: Pair<String, String>?,
) {
    sealed class Outcome {
        /** The complete payload and its bytes (a 404 is a payload too: it carries the not-found UI). */
        class Payload(val payload: NNRoutePayload, val data: ByteArray, val status: Int) : Outcome()
        /** 3xx: the `Location` (as sent, may carry `_rsc`). */
        class Redirect(val location: String) : Outcome()
    }

    class Failure(message: String) : Exception(message)

    // nn-core
    private val moduleMap = moduleMap
    private var parser = FlightStreamParser(moduleMap, debug?.second)
    /** The response was cut short once and is asked again (its snapshots are not shown: the rows of the first one are). */
    @Volatile private var retried = false
    private var finished = false
    private var lastPartial = 0L
    private var partialScheduled = false
    @Volatile private var cancelled = false
    @Volatile private var connection: HttpURLConnection? = null
    /** Milliseconds from start to the response headers and to the last byte (timings for the dev log). */
    @Volatile var headersMs = 0.0
        private set
    @Volatile var bodyMs = 0.0
        private set
    /** The page the server rendered when the app's proxy rewrote the request (`x-nextjs-rewritten-path`, a route), as
     *  iOS NNRouteStream.rewrittenPath: the dev client teaches the route table (a launch on a proxy-rewritten `/`). */
    @Volatile var rewrittenPath: String? = null
        private set
    private val t0 = SystemClock.elapsedRealtimeNanos()
    @Volatile private var devRoute: String? = null
    private fun answered() { devRoute?.let { devRoute = null; devWait?.invoke(it, false) } }

    /** Stops delivering anything (a newer request for the same page went out). */
    fun cancel() {
        cancelled = true
        try { connection?.disconnect() } catch (e: Exception) {}
    }

    private fun run(hmr: Boolean) {
        val c = try {
            dev.nextnative.app.NNHttp.open(url)
        } catch (e: Exception) {
            answered()
            return finish(Result.failure(e))
        }
        connection = c
        try {
            c.instanceFollowRedirects = false
            c.useCaches = false
            c.waitLikeChrome() // no idle timeout, TCP's connect bound (model/NNIdleTimeout.kt)
            // as release route requests (app/NNRouteRequest via NNHttp) and iOS's session: Chrome's form of the UA and
            // x-nn-runtime, so `headers()` / `userAgent()` read the same in dev
            c.setRequestProperty("User-Agent", dev.nextnative.app.NNHttp.userAgent)
            for ((k, v) in dev.nextnative.app.NNRuntime.serverHeaders) c.setRequestProperty(k, v)
            c.setRequestProperty("RSC", "1")
            c.setRequestProperty("Accept", "text/x-component")
            if (hmr) c.setRequestProperty("Next-HMR-Refresh", "1")
            // dev inspector: next dev sends this request's React debug rows to the shell's HMR socket (dev/NNDebugChannel)
            debug?.let { c.setRequestProperty("x-nextjs-html-request-id", it.first); c.setRequestProperty("x-nextjs-request-id", it.second) }
            // through a page script's window.fetch first, as Next's router fetches it in Chrome (js/NNPageFetch)
            val (sent, page) = dev.nextnative.js.NNPageFetch.decorate("GET", url, c.requestProperties.flatMap { (k, vs) -> vs.map { k to it } })
            if (page != null) for ((k, v) in sent) c.setRequestProperty(k, v)
            val status = try { c.responseCode } catch (e: Exception) { dev.nextnative.js.NNPageFetch.answered(page, 0, url, emptyList()); throw e }
            dev.nextnative.js.NNPageFetch.answered(page, status, url, dev.nextnative.app.NNHttp.headerList(c))
            headersMs = ms()
            rewrittenPath = c.getHeaderField("x-nextjs-rewritten-path")?.let { NNBasePath.routeIfBelow(it) }
            answered()
            if (status in 300..399) {
                val location = c.getHeaderField("Location")
                if (location != null) return finish(Result.success(Outcome.Redirect(location)))
            }
            val isFlight = NNPrefetchProtocol.isPayload(status, c.contentType, export = false) // (forbidden() / unauthorized(): 403 / 401 pages)
            val stream = (if (status >= 400) c.errorStream else c.inputStream) ?: throw Failure("GET $url → $status")
            val all = ByteArrayOutputStream(64 * 1024)
            val buf = ByteArray(32 * 1024)
            stream.use { input ->
                while (!cancelled) {
                    val n = input.read(buf)
                    if (n < 0) break
                    all.write(buf, 0, n)
                    if (isFlight && partial != null && !retried) {
                        val chunk = buf.copyOf(n)
                        NNCore.post { feed(chunk) }
                    }
                }
            }
            bodyMs = ms()
            if (cancelled) return
            val data = all.toByteArray()
            if (!isFlight) throw Failure("GET $url → $status\n${String(data, 0, minOf(400, data.size), Charsets.UTF_8)}")
            NNCore.post {
                if (cancelled) return@post
                try {
                    if (partial == null || retried) parser.feed(data)
                    parser.finish()
                    val payload = parser.finalPayload(FlightDataBytes(data), response = true)
                    finish(Result.success(Outcome.Payload(payload, data, status)))
                } catch (e: dev.nextnative.flight.FlightPayloadError.Truncated) {
                    again(hmr, e)
                } catch (e: Exception) {
                    finish(Result.failure(e))
                }
            }
        } catch (e: java.io.IOException) { // dropped: reset, EOF inside a chunked body, a timeout, refused for a moment
            if (!cancelled) NNCore.post { again(hmr, e) }
        } catch (e: Exception) {
            if (!cancelled) finish(Result.failure(e))
        } finally {
            answered()
            c.disconnect()
        }
    }

    // nn-core: the parser, partial snapshots (right away, then at most every 50 ms, always including the rows before a
    // pause), the outcome

    private fun feed(chunk: ByteArray) {
        if (finished || cancelled) return
        parser.feed(chunk)
        if (partialScheduled) return
        partialScheduled = true
        val wait = maxOf(0L, lastPartial + 50 - SystemClock.uptimeMillis())
        core.postDelayed({ deliverPartial() }, wait)
    }

    private fun deliverPartial() {
        partialScheduled = false
        if (finished || cancelled) return
        lastPartial = SystemClock.uptimeMillis()
        val snapshot = parser.snapshot()
        if (snapshot.tree.isNotEmpty()) partial?.invoke(snapshot)
    }

    /** nn-core: a cut or dropped response is asked once more (a fresh parser; the first one's rows stay shown). */
    private fun again(hmr: Boolean, e: Exception) {
        if (cancelled || finished) return
        if (retried) return finish(Result.failure(e))
        retried = true
        android.util.Log.w("next-native", "${URL(url).path}: the response was cut short (${e.message ?: e.javaClass.simpleName}): asked once more")
        parser = FlightStreamParser(moduleMap, debug?.second)
        net.execute { run(hmr) }
    }

    private fun finish(r: Result<Outcome>) {
        if (cancelled) return
        if (!NNCore.isCurrent) return NNCore.post { finish(r) }
        if (finished) return
        finished = true
        done(r)
    }

    private fun ms() = (SystemClock.elapsedRealtimeNanos() - t0) / 1e6

    companion object {
        /** Route streams block a thread for the response's lifetime (Suspense holes can take seconds): not the io pool. */
        private val net: ExecutorService = Executors.newCachedThreadPool { r -> Thread(r, "nn-net").apply { isDaemon = true } }
        private val core: Handler by lazy { Handler(Looper.myLooper()!!) } // first used on nn-core
        /** Dev inspector (SPEC §13.3): the shell's session and a new request id for the next `hmr` request (set by the
         *  dev client; release builds never set it). */
        @Volatile var debugIds: (() -> Pair<String, String>)? = null
        /** Dev: a request to next dev waits for its answer's headers (`true`: sent; `false`: they came, or it failed):
         *  the dev client says `Compiling <route>…` meanwhile while next dev builds, and the CLI's prewarmer holds off
         *  (any thread; release builds never set it). iOS: NNRouteStream.devWait. */
        @Volatile var devWait: ((route: String, waiting: Boolean) -> Unit)? = null

        /**
         * Requests the payload of `route` (path with an optional query) from `origin` now. With `partial`, snapshots of
         * the rows received so far are delivered on nn-core while the response streams; `done` gets the outcome on
         * nn-core. Call on nn-core.
         */
        fun start(route: String, origin: String, hmr: Boolean, moduleMap: NNModuleMap?, partial: ((NNRoutePayload) -> Unit)?,
                  done: (Result<Outcome>) -> Unit): NNRouteStream {
            core // created on nn-core
            // (below next.config basePath: NNBasePath, as iOS's NNRouteStream.start)
            val url = origin.trimEnd('/') + NNBasePath.server(route + (if (route.contains('?')) "&_rsc" else "?_rsc"))
            val s = NNRouteStream(url, moduleMap, partial, done, if (hmr) debugIds?.invoke() else null)
            if (hmr) devWait?.let { s.devRoute = route; it(route, true) }
            net.execute { s.run(hmr) }
            return s
        }

        /** A redirect `Location` of an RSC request keeps Next's `_rsc` cache-busting param: drop it. */
        fun withoutRSCQuery(location: String): String {
            val q = location.indexOf('?')
            if (q < 0) return location
            val kept = location.substring(q + 1).split('&').filter { it.isNotEmpty() && it != "_rsc" && !it.startsWith("_rsc=") }
            return location.substring(0, q) + if (kept.isEmpty()) "" else "?" + kept.joinToString("&")
        }
    }
}

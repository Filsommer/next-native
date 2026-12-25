// One live route payload (SPEC §4.2): `GET <server><route>?_rsc` with `RSC: 1`, for the pages the navigator pushes
// that the bundle does not have (dynamic routes such as /guestbook) and for refreshes after Server Actions. The twin of
// the request half of ios/Runtime/Navigation/NNRouteStream.swift: with `stream` (a page that shows nothing, its loading
// state or a shell with holes: nav/NNStreamSnapshots), snapshots of the rows received so far are delivered on nn-core
// while the answer streams (right away, then at most every 50 ms, always including the rows before a pause), so a
// dynamic page's loading.tsx / Suspense fallbacks show from its first rows; the complete answer comes from the same
// parser. Without it the answer is read whole. Release: the
// request is pinned to the deployment the app runs, and a payload that does not name it is never rendered (SPEC §15.1,
// NNDeployments.other): the caller gets the deployment it names instead. A response cut short (it ends inside a row:
// React ends every row; or the connection dropped) is never rendered and is asked once more, as Next's client turns a
// failed RSC fetch into a full load of the URL (fetch-server-response.js's MPA fallback); a second failure is the
// caller's (an error page with a retry) (flight-resilience).

package dev.nextnative.app

import android.util.Log
import dev.nextnative.flight.Flight
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.nav.NNStreamSnapshots

object NNRouteRequest {
    /** Try again replaced this navigation. Ignore its answer, including redirects, retries and cache writes. */
    class Attempt {
        @Volatile var superseded = false
    }

    /** `done(payload, error, other)` on the network pool: the parsed payload, or why there is none; `other`: the payload
     *  another deployment rendered (not given: SPEC §15.1). `nextUrl`: a modal route's request (`Next-Url`: the server
     *  answers with the interception route's tree, `bundleRoute` its prerender). HTTP redirects to the server's origin
     *  are followed here (`landed`: the page moves to where it landed); with `leave`, an answer that is no page goes there
     *  instead of `done` (a navigation's: Next's client loads it as a new document, NNNavigator.leave): a redirect to
     *  another origin (a hosted sign-in page) as its URL (response null), a 2xx that is no route payload (a route
     *  handler's JSON / CSV, a public file, HTML from a fallback rewrite, the proxy's own `Response`) with the response
     *  (iOS NNRouteStream.Outcome.document, NNRouter.follow). */
    fun fetch(bundle: NNBundle, route: String, nextUrl: String? = null, bundleRoute: String? = null,
              stream: NNStreamSnapshots? = null, partial: ((NNRoutePayload) -> Unit)? = null,
              leave: ((String, NNHttp.Response?) -> Unit)? = null, segmentTree: String? = null, segmentDepth: Int = 0,
              inline: (() -> Boolean)? = null, navigation: Attempt? = null, done: (NNRoutePayload?, String?, NNDeployments.Other?) -> Unit) {
        val origin = NNHttp.origin(bundle)
        if (origin == null) {
            // no server: a bundled route renders again from the bundle; a bundled public/ document opens via `leave`
            val bytes = bundle.payload(bundleRoute ?: route)
            val payload = bytes?.let { try { Flight.parse(it, bundle.payloadMap) } catch (e: Exception) { null } }
            if (payload == null && leave != null) {
                val doc = bundle.readPublicDocument(dev.nextnative.nav.NNBasePath.server(route))
                val type = doc?.header("Content-Type")?.lowercase() ?: ""
                if (doc != null && (type.startsWith("text/") || type.contains("json") || type.contains("xml"))) {
                    leave(doc.url, doc)
                    return
                }
            }
            done(payload, if (payload == null) "It is not in this app's bundle, and the app has no server (serverUrl) to load it from." else null, null)
            return
        }
        val requestedAt = NNNavigator.clock()
        val running = NNDeployments.running(bundle)
        val launch = segmentTree == null && nextUrl == null && NNLastLaunch.keeps(bundle, route)
        // `_rsc` is Next's cache-busting hash of the router headers: a request with router headers and the wrong one is
        // redirected to the right one (nav/NNPrefetchProtocol). Native asks whole routes: the router state tree that
        // refetches from the root (as the full prefetch; the server's answer is the same bytes as without it), so the
        // URL carries a hash as every navigation of Next's router does (iOS: the tree from the swapped segment).
        // `segmentTree`: a navigation's tree that starts below segments the app holds (NNNavigator.fetch), at
        // `segmentDepth`, whose answer is that segment and below: no route tree to learn; the navigation cache keeps it
        // at that depth (iOS NNRouter; not one that starts elsewhere, a proxy's rewrite: asked again whole)
        val tree = segmentTree ?: dev.nextnative.nav.NNPrefetchProtocol.wholeRouteStateTree
        val rsc = "=" + dev.nextnative.nav.NNPrefetchProtocol.cacheBustingParam(null, null, tree, nextUrl)
        // a static export's host (next.config `output: 'export'`): the page's `.txt` file, as Next's client requests it
        // (and takes as a payload: NNPrefetchProtocol.isPayload)
        val export = dev.nextnative.model.NNJSON.asObject(bundle.manifest["staticExport"])
        // (below next.config basePath: nav/NNBasePath)
        val url = NNHttp.resolve(origin, dev.nextnative.nav.NNBasePath.server(if (export != null) exportPath(route, export["trailingSlash"] == true)
            else route + (if (route.contains('?')) "&_rsc" else "?_rsc") + rsc))
        val headers = listOf("RSC" to "1", "Accept" to "text/x-component", "Next-Router-State-Tree" to tree) +
            (nextUrl?.let { listOf("Next-Url" to it) } ?: emptyList()) + NNRuntime.serverHeaders // SPEC §15
        // `start`: the URL asked (with a new `_nnc` once a shared cache answered with another deployment)
        fun attempt(retried: Boolean, start: String = url, at: String = start, hops: Int = 0) {
            // (the first answer only: a cut one's retry is read whole, its snapshots not shown, as iOS)
            var feeder: Feeder? = null
            val sink = if (stream == null || partial == null || retried) null else { status: Int, at: String, head: List<Pair<String, String>> ->
                val type = head.firstOrNull { it.first.equals("Content-Type", ignoreCase = true) }?.second
                // (a redirect's target: the page moves to it before its rows show, NNNavigator.adoptRedirect)
                if (!dev.nextnative.nav.NNPrefetchProtocol.isPayload(status, type, export != null) || export == null && landed(route, at) != null) null
                else Feeder(stream, head.firstOrNull { it.first.equals("x-nextjs-deployment-id", ignoreCase = true) }?.second, running, partial, inline)
                    .also { feeder = it }.let { f -> { bytes: ByteArray, n: Int -> f.feed(bytes, n) } }
            }
            // (a redirect to another path: the whole route's tree, `segmentTree` names this route's segments)
            val sent = if (segmentTree == null || NNHttp.pathOf(at) == NNHttp.pathOf(url)) headers
                else headers.map { if (it.first == "Next-Router-State-Tree") it.first to dev.nextnative.nav.NNPrefetchProtocol.wholeRouteStateTree else it }
            NNHttp.request("GET", at, sent, null, followRedirects = false, stream = sink, page = true, launch = launch && hops == 0) { res, error ->
                if (navigation?.superseded == true) { feeder?.ended = true; return@request }
                // cut short (the connection dropped, or the payload ends inside a row): asked once more
                val again = { why: String -> Log.w("next-native", "$route: the response was cut short ($why): asked once more"); attempt(true, start) }
                fun answered(res: NNHttp.Response, parsed: Any) {
                    if (navigation?.superseded == true) return // streamed completion can be queued on nn-core
                    if (parsed === dev.nextnative.flight.FlightPayloadError.Truncated && !retried) return again("it ends inside a row or before rows it references")
                    val payload = parsed as? NNRoutePayload
                        ?: return done(null, (parsed as? dev.nextnative.flight.FlightPayloadError.Truncated)?.message ?: "unreadable payload", null)
                    // Reject skew before learning even a rewrite or a static stage under the running deployment's key.
                    val other = NNDeployments.other(res.header("x-nextjs-deployment-id"), payload, running)
                    if (other != null) {
                        val past = dev.nextnative.ota.NNOTAStore.staleCopyRetry(start, res.header("Cache-Control"))
                            ?: return done(null, "answered by another deployment (${other.key ?: "none named"})", other)
                        Log.w("next-native", "$route: answered by another deployment (Cache-Control: ${res.header("Cache-Control")}): asked once more past a cache")
                        return attempt(true, past)
                    }
                    if (nextUrl == null) {
                        learn(bundle, res)
                        payload.proxyChoseAnotherPage = proxyChoseAnotherPage(bundle, res)
                    }
                    if (export == null) payload.redirectedTo = landed(route, res.url)
                    // the route tree it carries predicts other URLs of its pattern (Next's discoverKnownRoute; iOS NNRouter): an
                    // answer from a segment down too when every level carries its hints, without the App Shell its bytes
                    // would seed (they start at that segment)
                    val tree = payload.routeTree?.takeIf { segmentTree == null }
                    val learned = tree ?: payload.takeIf { it.routeTreeHasHints }?.routeTree?.withSubtreeHints
                    if (learned != null && nextUrl == null && export == null) NNPrefetch.learn(bundle, payload.redirectedTo ?: route, route, learned, res.body.takeIf { segmentTree == null },
                        res.header("Vary")?.lowercase()?.contains("next-url") == true,
                        res.header("x-nextjs-rewritten-path")?.let { dev.nextnative.nav.NNBasePath.routeIfBelow(it) })
                    // (a whole route's answer to a segment request, a fully static page's prerender: the whole route's entry)
                    val top = if (segmentTree == null) 0 else dev.nextnative.nav.NNRoutes.topDepth(payload.tree)
                        ?: if (dev.nextnative.nav.NNIntercepts.slotNode(payload.tree, "children", segmentDepth) != null) 0 else null
                    val depth = top?.takeIf { it == 0 || it == segmentDepth }
                    // (not an answer the proxy served as another page: what it shows depends on the request, a session
                    // cookie set since; Edge's `/`, the landing before sign-in; iOS NNRouter)
                    if ((tree != null || segmentTree != null) && depth != null && nextUrl == null && export == null && !payload.proxyChoseAnotherPage)
                        NNPrefetch.cacheNavigation(bundle, payload.redirectedTo ?: route, route, payload, res.body,
                            res.header("Vary")?.lowercase()?.contains("next-url") == true, res.header("x-nextjs-rewritten-path") != null, depth, requestedAt)
                    if (launch) NNLastLaunch.answered(bundle, route, res.body, payload, res.publicLaunch)
                    done(payload, null, null)
                }
                val f = feeder
                val location = res?.header("Location")?.takeIf { res.status in 300..399 }?.let { NNHttp.resolve(at, it) }
                when {
                    res == null -> { f?.ended = true; if (retried) done(null, error, null) else again(error ?: "no response") }
                    // (another origin: never asked with the app's headers; a chain of more than 10: as the HTTP layer gave up)
                    location != null && NNHttp.originOf(location) == NNHttp.originOf(url) && hops < 10 -> attempt(retried, start, location, hops + 1)
                    location != null && leave != null && NNHttp.originOf(location) != NNHttp.originOf(url) -> leave(location, null)
                    !dev.nextnative.nav.NNPrefetchProtocol.isPayload(res.status, res.header("Content-Type"), export != null) ->
                        if (leave != null && dev.nextnative.nav.NNPrefetchProtocol.isDocument(res.status, res.header("Content-Type"), export != null)) leave(res.url, res)
                        else done(null, "HTTP ${res.status}" + (res.header("Content-Type")?.let { " ($it)" } ?: "") + ": not a route payload", null)
                    // the streamed answer: its parser has every row (nn-core, after the parts it was fed)
                    // (during the launch's hold on the network thread: nn-core waits for it, Feeder.inline)
                    f != null -> Runnable { f.ended = true; answered(res, try { f.stream.finish(res.body) } catch (e: Exception) { e }) }
                        .let { if (f.inline?.invoke() == true) it.run() else NNCore.post(it) }
                    else -> answered(res, try { Flight.parseResponse(res.body, bundle.moduleMap) } catch (e: Exception) { e })
                }
            }
        }
        attempt(false)
    }

    /** The parts of a streaming answer, fed to its snapshots on nn-core; a snapshot right away, then at most every
     *  50 ms (always including the rows before a pause), none from another deployment (iOS NNRouteStream.deliverPartial).
     *  While `inline` says so (the launch's first-frame hold, NNLaunch.Held: nn-core waits for these rows), each part is
     *  fed on the network thread, as is the complete answer, and the snapshots, paced the same, are taken on a thread of
     *  their own (NNStreamSnapshots.Paced); the network thread is the only one that feeds, so the parts stay in order
     *  when it hands over to nn-core. */
    private class Feeder(val stream: NNStreamSnapshots, val deployment: String?, val running: Pair<String, Boolean>?,
                         val partial: (NNRoutePayload) -> Unit, val inline: (() -> Boolean)? = null) {
        @Volatile var ended = false
            set(value) { field = value; if (value) paced?.stop() }
        // nn-core
        private var scheduled = false
        private var last = 0L
        private val paced = inline?.let { NNStreamSnapshots.Paced(stream) { p -> if (NNDeployments.other(deployment, p, running) == null) partial(p) } }

        /** Network thread: `bytes[0 ..< n]` (a buffer reused afterwards). */
        fun feed(bytes: ByteArray, n: Int) {
            val part = bytes.copyOf(n)
            if (inline?.invoke() == true) return paced!!.feed(part)
            // (after the hold: nn-core's snapshots include the rows a paced one still waited for)
            paced?.stop()
            NNCore.post {
                if (ended) return@post
                stream.feed(part)
                if (scheduled) return@post
                scheduled = true
                NNCore.postDelayed(Runnable { deliver() }, maxOf(0L, last + 50 - android.os.SystemClock.uptimeMillis()))
            }
        }

        private fun deliver() {
            scheduled = false
            if (ended || stream.finished) return
            last = android.os.SystemClock.uptimeMillis()
            val snapshot = stream.snapshot() ?: return // (a tree comes with row 0, and so with its build id)
            if (NNDeployments.other(deployment, snapshot, running) == null) partial(snapshot)
        }
    }

    /** The path (and query) an HTTP redirect answered `route`'s request from (`res`'s URL without `_rsc`, nor the `_nnc`
     *  of a request asked past a cache), or null when the request was not redirected. */
    fun landed(route: String, url: String): String? {
        val u = try { java.net.URI(url) } catch (e: Exception) { return null }
        val query = u.rawQuery?.split('&')?.filter { it != "_rsc" && !it.startsWith("_rsc=") && !it.startsWith("_nnc=") }?.joinToString("&")
        // (a route: next.config basePath off, nav/NNBasePath; a landing outside it stays a path)
        val path = dev.nextnative.nav.NNBasePath.routeIfBelow((u.rawPath?.ifEmpty { "/" } ?: return null) + (if (query.isNullOrEmpty()) "" else "?$query"))
        // (a trailingSlash app's 308 from `/x` to `/x/`: the same route)
        return dev.nextnative.nav.NNBasePath.withoutTrailingSlash(path).let { if (it == route.substringBefore('#')) null else it }
    }

    /** A static export's payload file of `route` as Next's client requests it (fetch-server-response.js): `/b` →
     *  `/b.txt`, `/` and `/b/` → `index.txt` inside (`trailingSlash` adds the slash, as Next's links do); the query
     *  stays (iOS NNRouteStream.exportPath). */
    fun exportPath(route: String, trailingSlash: Boolean): String = dev.nextnative.ota.NNOTAStore.exportPath(route, trailingSlash)

    /** The app's proxy (middleware) rewrote the request (`x-nextjs-rewritten-path`), or did not: the route table learns
     *  it (an i18n proxy's `/en` prefix predicts the other routes; a path answered without a rewrite unlearns a wrong
     *  prediction), so next/navigation's hooks get the rewritten route's params (`[locale]` = `en`), as in the browser
     *  and on iOS (NNRouter.learn). The path is the one that answered (after redirects). */
    private fun learn(bundle: NNBundle, res: NNHttp.Response) {
        // (routes: next.config basePath off, nav/NNBasePath)
        val path = try { java.net.URI(res.url).rawPath?.ifEmpty { "/" } } catch (e: Exception) { null }?.let { dev.nextnative.nav.NNBasePath.routeIfBelow(it) } ?: return
        learn(bundle, path, res.header("x-nextjs-rewritten-path")?.let { dev.nextnative.nav.NNBasePath.routeIfBelow(it) })
    }

    /** The proxy served the answered path, a static page of the app, as another page (NNRoutes.proxyChoseAnotherPage). */
    private fun proxyChoseAnotherPage(bundle: NNBundle, res: NNHttp.Response): Boolean {
        val rewritten = res.header("x-nextjs-rewritten-path")?.let { dev.nextnative.nav.NNBasePath.routeIfBelow(it) } ?: return false
        if (dev.nextnative.nav.NNIntercepts.isInterceptionPath(rewritten)) return false
        val path = try { java.net.URI(res.url).rawPath?.ifEmpty { "/" } } catch (e: Exception) { null }?.let { dev.nextnative.nav.NNBasePath.routeIfBelow(it) } ?: return false
        return dev.nextnative.nav.NNRoutes.of(bundle.manifest).proxyChoseAnotherPage(path, rewritten)
    }

    /** `path`'s answer came with the page of `rewritten` (the proxy's rewrite, a route), or without one (null). Also the
     *  dev client's (dev/NNDevClient: its launch and refreshes; iOS's router learns from its every route request). */
    fun learn(bundle: NNBundle, path: String, rewritten: String?) {
        val table = dev.nextnative.nav.NNRoutes.of(bundle.manifest)
        if (rewritten == null) table.learnNoProxyRewrite(path)
        else if (!dev.nextnative.nav.NNIntercepts.isInterceptionPath(rewritten)) table.learnProxyRewrite(path, rewritten.substringBefore('?'))
    }

    /** Release: the client components of `payload` this build cannot render, neither built-ins nor in the bundle's
     *  module map (and so not in its islands). A payload from another deployment can reference them: version skew,
     *  SPEC §4.1 (iOS NNRouteFetch.isCompatible). Dev bundles reload their module map instead. */
    fun missingClientModules(bundle: NNBundle, payload: NNRoutePayload): List<String> =
        if (bundle.manifest["mode"] == "dev") emptyList()
        else payload.clientModules.filter { it.builtin == null && it.modulePath == null }.map { it.id }

    private val skewed = java.util.Collections.synchronizedSet(HashSet<String>())

    /** A server payload about to show needs client components this build lacks: it shows without them, which is said
     *  once per route (iOS NNRouteFetch.noteSkew). */
    fun noteSkew(bundle: NNBundle, route: String, payload: NNRoutePayload) {
        val missing = missingClientModules(bundle, payload)
        if (missing.isEmpty() || !skewed.add(route)) return
        Log.w("next-native", "$route shows without client components this build lacks (${missing.joinToString(", ")}): " +
            "the server runs another deployment than this app was built from (version skew, SPEC §4.1)")
    }
}

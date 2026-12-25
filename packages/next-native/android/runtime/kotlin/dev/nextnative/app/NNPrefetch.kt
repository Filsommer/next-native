// Link prefetch on Android (Partial Prefetching, Next 16.4 with `cacheComponents`), the twin of
// ios/Runtime/Navigation/NNPrefetch.swift: what the browser router requests for a link before it is followed, and the
// cache whose payloads a navigation shows in its first frame (SPEC §4.1, bake "launch": every page the bundle does not
// embed comes from the server, and links prefetch it as next/link does).
//
// For a link that comes into view (NNScreen's link scan), is pressed, or `router.prefetch()`:
// 1. Route tree: `GET <route>?_rsc=<hash>` with `RSC: 1`, `Next-Router-Prefetch: 1`, `Next-Router-Segment-Prefetch: /_tree`
//    and `Next-Url` (the current page's path): the route's segments with Next's prefetch hints.
// 2. Content. A default link prefetches the route's App Shell; `<Link prefetch>` (`router.prefetch(href, {kind: "full"})`)
//    also its URL's cached content. When the hints allow a static request, one static request per segment request key
//    (Next's segment cache: kept by request key and the params the response read, shared with other URLs and routes,
//    the route's payload composed from them: flight/Flight.compose; segment-cache-stage-2-per-segment); otherwise (without Partial Prefetching on the route:
//    `Next-Router-Prefetch: 1`, or no prefetch header per link) a runtime prefetch (`Next-Router-Prefetch: 3` for the App
//    Shell, `2` per link) whose router state tree asks for the whole route (Android shows whole routes: one screen per
//    page). On a Partial Prefetching route a per-link prefetch runs Next's two phases, the App Shell then the link's own
//    (iOS NNPrefetch.swift); a static response that is an ISR fallback, or says a runtime request returns more, is
//    followed by the runtime one (nav/NNPrefetchProtocol.kt has the protocol).
// A route the bundle embeds is not prefetched while the app runs the deployment that built it (NNBundle.prefetched): the
// navigation reads the bundle; a URL the app's proxy or a conditional next.config rule answers (NNRoutes.serverDecides)
// asks its route tree, and nothing more when that names a bundled page. Entries are whole routes (per current
// page when the response varies on `Next-Url`: interception routes), expire after the response's staleTime
// (nav/NNClientCache.kt: `s`, else `x-nextjs-stale-time`, else `staleTimes.static`; at least 30 s), and are kept
// least recently used first under a byte budget (2 MB, `--ei NNPrefetchBytes <n>`), as Next's segment cache does
// (segment-cache/lru.ts). Server Actions that revalidate and router.refresh() clear them all (visible links prefetch
// again). At most 4 run at once; a press or router.prefetch() jumps the queue. Off in dev (Next prefetches only in
// production) and with `--ez NNPrefetch false`. State lives on main; requests and parsing on the network pool.

package dev.nextnative.app

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import dev.nextnative.flight.Flight
import dev.nextnative.flight.compose
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.NNRouteTree
import dev.nextnative.model.NNValue
import dev.nextnative.nav.NNPrefetchProtocol as P
import dev.nextnative.nav.NNBasePath
import dev.nextnative.nav.NNFullPrefetch
import dev.nextnative.nav.NNClientCache
import dev.nextnative.nav.NNIntercepts
import dev.nextnative.nav.NNRoutes
import java.net.HttpURLConnection

object NNPrefetch {
    /** What a link asks for (next/link `prefetch`): AUTO the App Shell, FULL also its URL's cached content, OFF nothing;
     *  NAVIGATION (Next 16.5) a full prefetch at the Navigation stage: its static attempt under
     *  ShouldAttemptStaticNavigation, its runtime request `Next-Router-Prefetch: 4`, satisfied only by an answer whose
     *  whole `u` is false (a 16.4 deployment: FULL; iOS NNLinkPrefetch). */
    enum class Kind { AUTO, FULL, NAVIGATION, OFF;
        /** A per-link prefetch (FULL or NAVIGATION). */
        val isFull: Boolean get() = this == FULL || this == NAVIGATION
        companion object {
            /** From a link's `prefetch` prop: `false` off, `true` full, anything else (null, "auto", absent) auto. Next
             *  16.5's per-link kinds (link.js): "shell" is auto, "prefetch" is true, "navigation" navigation (iOS). */
            fun of(v: NNValue?): Kind = when (v) {
                is NNValue.Bool -> if (v.value) FULL else OFF
                is NNValue.Str -> of(v.value)
                else -> AUTO
            }

            /** From `router.prefetch(href, {kind})` (and a link's `prefetch` string): "full" (16.4's PrefetchKind.FULL)
             *  and "prefetch" (16.5) full, "navigation" (16.5) navigation, anything else ("auto", "shell", none) auto
             *  (iOS NNLinkPrefetch). */
            fun of(kind: String?): Kind = when (kind) { "full", "prefetch" -> FULL; "navigation" -> NAVIGATION; else -> AUTO }
        }
    }

    /** A route's prefetched payload (main), of the deployment that rendered it (`deployment`: the asking bundle's key;
     *  SPEC §15 rule 2: a navigation on another deployment never shows it, also before a switch's invalidate ran). */
    class Entry internal constructor(val route: String, internal var kind: Kind, val deployment: String?) {
        @Volatile var payload: NNRoutePayload? = null
            internal set
        internal var bytes = 0
        internal var expires = 0L
        internal var publicUntil = 0L // wall clock ms, only for a whole prerender
        internal var isLoading = true
        /** Referring Next-Url and destination of this exact route-tree redirect. */
        internal var redirect: Pair<String, String>? = null
        internal var waiting = ArrayList<(Entry) -> Unit>()
        /** A full prefetch's dynamic response has started (its headers came): Next's entry is no longer pending, its
         *  stream renders. `waitingStart`: navigations waiting for that ([whenReady] `full`), called then or when it
         *  ends. iOS twin. */
        internal var started = false
        internal var waitingStart = ArrayList<(Entry) -> Unit>()
        /** How it was fetched ("static <key>", "runtime-shell", "runtime"): the tap probe's NNNav line. */
        val how = ArrayList<String>()
        internal var used = 0
        /** The route pattern and the URL's params (`?`: its query) when the route tree is predictable ([pattern]). */
        internal var pattern: Pair<String, Map<String, String>>? = null
        /** The App Shell its response holds, which other URLs of the pattern share when it read none of the params they
         *  differ in (Next's vary paths): the payload (a static response's: its bytes before the shell boundary, parsed
         *  when shared) and the params the shell read. */
        internal var shell: Shell? = null
        internal var pageShell: NNRoutePayload? = null
        internal var shellParsed: NNRoutePayload? = null
        /** A per-link prefetch's runtime answer (`2`): the params it read, so other URLs of the pattern that agree on them
         *  take it ([sharedRuntime]; iOS twin). */
        internal var runtimeVaries: Set<String>? = null
        /** The route depth its payload starts at: 0, or an answer from a segment down, which serves navigations at that depth
         *  or below ([ready] `depth`, laid over the page shown's layouts: NNNavigator.laid): a navigation's (a link's
         *  prefetch still runs) or a link's runtime prefetch (`linked`: live for links on pages that share the layouts
         *  above; iOS twin). */
        var depth = 0
            internal set
        internal var linked = false

        /** Nothing left for a navigation to fetch: no dynamic holes, not a fallback shell. */
        val isComplete: Boolean get() = payload?.let { it.isComplete && it.isPartial != true && !it.isFallback } ?: false
    }

    /** `rendered`: the URL the server renders when its proxy rewrote this one (NNClientCache.renderedURL; not for
     *  interception routes; iOS twin). */
    private class RouteTree(val tree: NNRouteTree, val expires: Long, val couldBeIntercepted: Boolean, val rewritten: Boolean = false,
                            val rendered: String? = null, val path: String? = null)
    /** `viewport`: a link in view asked for it (canceled when the link leaves); `canceled`: no further request (requests
     *  already sent finish), as Next's canceled task; `urgent` (a press, router.prefetch): starts past MAX_CONCURRENT, up to 12
     *  requests in flight (Next's Intent priority, the most recently hovered link). */
    private class Job(val bundle: NNBundle, val route: String, val kind: Kind, val nextUrl: String, @Volatile var viewport: Boolean, @Volatile var urgent: Boolean = false,
                      val base: Base? = null) {
        @Volatile var canceled = false
        @Volatile var redirect: String? = null
        /** Set by the whole-route request on its network thread, consumed by finish on main. */
        var publicUntil = 0L
        /** Its place in the order its next request goes out ([turns]; main sets it before it runs, negative: intent). */
        var turn = 0
        var batch = 0
        /** Its entry (set on main before it runs): told when its dynamic response starts. */
        @Volatile var entry: Entry? = null
        /** A full prefetch's: what an auto link's loading-boundary prefetch (`1`) of the URL got, which it replaces
         *  ([pump]; iOS twin). */
        @Volatile var prior: NNRoutePayload? = null
    }
    /** What a runtime prefetch leaves out (Next's runtime request tree, scheduler.ts pingRuntimePrefetches /
     *  pingRouteTreeAndIncludeDynamicData: a segment its cache holds gets no `refetch` marker): the segments above `depth`
     *  that the page shown (NNNavigator.prefetchBase) shares with the link's route (`match`). The request's tree refetches
     *  from `depth`, where its answer's entry starts ([Entry.depth]). iOS NNPrefetcher.Base. */
    class Base(val match: NNRoutes.Match, val depth: Int)
    /** `depth`: where it starts ([Entry.depth]). */
    internal class Shell(val payload: NNRoutePayload?, val prefix: ByteArray?, val bytes: Int, val varies: Set<String>, val depth: Int = 0)
    /** One static segment response (Next's segment cache entry; iOS NNPrefetcher.Segment): it serves URLs whose params
     *  agree with the URL it was fetched for in every param it read (`varies`; until it says: all of them;
     *  NNClientCache.segmentServes). Written once
     *  by the thread that fetches it, before `done`. */
    private class Segment(val params: Map<String, String>, /** the deployment that answered it (SPEC §15.1, Q20) */ val deployment: String?) {
        @Volatile var payload: NNRoutePayload? = null
        @Volatile var varies: Set<String>? = null
        @Volatile var bytes = 0
        /** The response (a static App Shell's prefix is cut from it), kept only when it has a shell boundary. */
        @Volatile var body: ByteArray? = null
        @Volatile var expires = Long.MAX_VALUE
        @Volatile var used = 0
        val done = java.util.concurrent.CountDownLatch(1)
        fun serves(p: Map<String, String>, now: Long, deployment: String?): Boolean {
            if (now >= expires || deployment != this.deployment) return false
            return NNClientCache.segmentServes(params, p, if (payload == null) null else varies)
        }

        /** Its App Shell parsed once ([shellPart]). */
        @Volatile private var shell: Pair<NNRoutePayload, Int>? = null

        /** Its App Shell (the response's bytes before its shell boundary) for another URL's Shell phase, when the shell
         *  read none of the params they differ in: Next keys it without the params (vary-path.ts, StaticShell). iOS twin. */
        fun shellPart(p: Map<String, String>, now: Long, bundle: NNBundle): Pair<NNRoutePayload, Int>? {
            val mine = payload ?: return null
            val all = body ?: return null
            val boundary = mine.shellBoundary ?: return null
            if (now >= expires || deployment != bundle.key || mine.isFallback || !NNClientCache.segmentServes(params, p, mine.shellVaryParams)) return null
            shell?.let { return it }
            val n = minOf(boundary, all.size)
            return try { Flight.parse(dev.nextnative.flight.FlightDataBytes(all.copyOf(n)), bundle.moduleMap, varyParams = true) to n } catch (e: Exception) { null }?.also { shell = it }
        }

        /** [shown]'s App Shell, with the answer's `u`. */
        @Volatile private var cut: NNRoutePayload? = null

        /** What a route takes of it. Next 16.5 (writeResponsePayloadsIntoCache) keeps a static answer that a runtime
         *  request completes even at its prefetch stage (`u` as of `a[1]`) as its App Shell, the bytes before `a[0]` (the
         *  more complete entry wins over the deeper one). Whole: a 16.4 deployment's, an ISR fallback, an answer that is all
         *  shell or needs no runtime request. iOS twin. */
        fun shown(bundle: NNBundle): NNRoutePayload? {
            val mine = payload ?: return null
            val all = body ?: return mine
            val boundary = mine.shellBoundary ?: return mine
            // NEXT-16.4-ONLY: the hints164 condition (16.4's prefetch rules)
            if (bundle.moduleMap?.hints164 == true || mine.isFallback || mine.needsRuntimeRequest != true || mine.prefetchNeedsRuntime == false || boundary >= all.size) return mine
            cut?.let { return it }
            return try {
                Flight.parse(dev.nextnative.flight.FlightDataBytes(all.copyOf(boundary)), bundle.moduleMap, varyParams = true)
                    .also { it.needsRuntimeRequest = true; it.prefetchNeedsRuntime = mine.prefetchNeedsRuntime; cut = it }
            } catch (e: Exception) { mine }
        }
    }

    private const val TAG = "next-native"
    private const val MAX_CONCURRENT = 4
    /** Prefetch requests in flight (Next's hasNetworkBandwidth: 4, an urgent job's 12, every request counted): a page's
     *  prefetches go out a few at a time as answers come back, as Chrome's do (iOS NNPrefetcher.acquire). Its lock. */
    private var inFlight = 0
    private val bandwidth = Object()
    /** The running jobs that have not sent a request past their route tree yet, by `Job.turn` (the order they started:
     *  document order for links entering the viewport together): such a request of a later job waits until the earlier
     *  ones have theirs on an open connection (at most [ORDER_WAIT_MS]), so the segment requests start in document order
     *  (Next's scheduler sends them from one thread; the pool's threads would wake in any order; iOS's jobs run on the main
     *  actor). They still leave about 1 ms apart on separate connections, each written inside its own `responseCode`, so
     *  two of them can swap on the wire (a pooled connection's `connect()` is no margin); waiting for an earlier one's
     *  answer would hold every later prefetch a round trip. The route trees themselves go out at once, as Next's. Not an
     *  urgent job's (a press, router.prefetch: Next's Intent priority). Guarded by `bandwidth`.
     *  (§8) */
    private val turns = java.util.TreeSet<Int>()
    private var intentTurn = 0
    private var viewportBatch = 0
    private var lastTurn = 0 // main
    /** As the link scan's wait before a viewport prefetch's request ([isCanceled]). */
    private const val ORDER_WAIT_MS = 250L
    /** Next's STATIC_STALETIME_MS: `staleTimes.static`, at least 30 s. */
    private fun staleMs(bundle: NNBundle): Long = (NNClientCache.staticStaleTime(NNClientCache.configured(bundle.manifest, "static")) * 1000).toLong()
    /** A prefetch that got no payload (an error, a redirect, a 404, prefetching disabled by the route) is not retried
     *  sooner (Next's REJECTION_BACKOFF_MS). */
    private const val BACKOFF_MS = 10_000L

    private val main = Handler(Looper.getMainLooper())
    private val entries = HashMap<String, Entry>() // main
    private val fullPrefetch = NNFullPrefetch<Entry>()
    /** The full prefetches by the URL the server rendered for them (`RouteTree.rendered`, else their own; not for
     *  interception routes): written on main, read by run on the pool. */
    private val renderedFull = java.util.concurrent.ConcurrentHashMap<String, Entry>()
    private val trees = HashMap<String, RouteTree>() // main
    /** Route trees by route pattern (Next's optimistic routes): another URL of a pattern a `/_tree` answered for uses it
     *  without a request. */
    private val patterns = HashMap<String, RouteTree>() // main
    /** Patterns a response showed a rewrite on (a predicted tree whose answer rendered other params: Next's
     *  hasDynamicRewrite): never predicted again (main). */
    private val mispredicted = HashSet<String>()
    /** Entries that hold an App Shell, by route pattern. */
    private val shells = HashMap<String, ArrayList<Entry>>() // main
    /** Static segment responses by segment request key (the head's: its page's key + `/_head`); guarded by itself (main
     *  and the network pool). */
    private val segments = HashMap<String, ArrayList<Segment>>()
    /** The deployment whose launch page's layouts were written into `segments` (main; [keepLayouts]). */
    private var launchKept: String? = null
    private val queue = ArrayList<Job>() // main
    /** The jobs whose requests run (main; at most MAX_CONCURRENT). */
    private val active = ArrayList<Job>()
    /** Main: how many run (NNTestScript). */
    val running: Int get() = active.size
    /** Jobs whose ISR fallback retry loop runs (main; after they left `active`): a cancel still stops it. */
    private val retrying = ArrayList<Job>()
    private var generation = 0
    /** The LRU's clock: route entries (main) and segments (the network pool) alike. */
    private val clock = java.util.concurrent.atomic.AtomicInteger()
    /** Called on main after the cache was cleared: the top screen prefetches its visible links again. */
    var onInvalidate: (() -> Unit)? = null
    /** Called on main before a viewport prefetch's next request: the top screen's pending link scan runs (it may cancel
     *  the job), then its argument (main). */
    @Volatile var beforeRequest: ((() -> Unit) -> Unit)? = null

    /** Network pool: whether `job` was canceled, after the pending link scan ran on main (at most 250 ms of waiting). */
    private fun isCanceled(job: Job): Boolean {
        val scan = beforeRequest
        if (job.viewport && !job.canceled && scan != null) {
            val done = java.util.concurrent.CountDownLatch(1)
            main.post { try { scan(done::countDown) } catch (e: Exception) { done.countDown(); throw e } }
            done.await(250, java.util.concurrent.TimeUnit.MILLISECONDS)
        }
        return job.canceled
    }
    /** The pages navigations loaded (Next's BFCache, `staleTimes.dynamic`): cleared with the prefetches. Also in dev. */
    val visits = NNClientCache()

    /** The bytes of responses kept (Next's browser cache: 50 MB; an app's, as iOS: 2 MB). Set from the launch extras. */
    @Volatile var maxBytes = 2 shl 20
    /** Dev: a link on the screen (what a release build would prefetch): the dev client tells the CLI's prewarmer (main;
     *  release builds never set it). iOS: NNPrefetcher.devLink. */
    @Volatile var devLink: ((String) -> Unit)? = null
    /** `--ez NNPrefetch false`: no link prefetch (measurements compare both). */
    @Volatile var disabled = false

    fun isEnabled(bundle: NNBundle): Boolean =
        !disabled && bundle.manifest["mode"] != "dev" && NNDevHooks.load == null && NNHttp.origin(bundle) != null

    /** Links prefetch (next-native.config.json `prefetch.links`, default on): off, every link is `prefetch={false}` and a
     *  page's data comes on the tap; `router.prefetch()` still asks (iOS NNRouter.prefetchesLinks). */
    fun linksOn(bundle: NNBundle): Boolean = isEnabled(bundle) && bundle.prefetchesLinks

    /** `prefetch.tabs` (default off, beyond Next on the web): the tabs not visited yet are made ahead (NNNavigator.prepareTab). */
    fun tabsAhead(bundle: NNBundle): Boolean = isEnabled(bundle) && bundle.preparesTabs

    private fun now() = NNClientCache.testNow?.let { (it * 1000).toLong() } ?: SystemClock.uptimeMillis()
    private fun key(route: String, nextUrl: String) = route + "\u0000" + nextUrl
    private fun entry(route: String, nextUrl: String): Entry? = entries[key(route, nextUrl)] ?: entries[route]
    private fun entry(route: String, nextUrl: String, bundle: NNBundle): Entry? = entry(route, nextUrl)?.takeIf { it.deployment == bundle.key }
    private fun touch(e: Entry) { e.used = clock.incrementAndGet() }

    /** The route pattern of `route` and its params when its tree is predictable from another URL's (Next's optimistic
     *  routes): the route table matches it as it is (no rewrite; static siblings first) and no intercepting route
     *  catches it from `nextUrl` (iOS NNPrefetcher.pattern). */
    private fun pattern(bundle: NNBundle, route: String, nextUrl: String): Pair<String, Map<String, String>>? {
        if (dev.nextnative.nav.NNIntercepts.intercept(bundle.manifest, route, nextUrl) != null) return null
        val m = NNRoutes.of(bundle.manifest).match(route) ?: return null
        if (m.path != route.substringBefore('?') || m.page.page in mispredicted) return null
        val params = HashMap<String, String>()
        for ((k, v) in m.params) params[k] = if (v is List<*>) v.joinToString("/") else v.toString()
        params["?"] = if (route.contains('?')) route.substringAfter('?') else ""
        return m.page.page to params
    }

    /** A tree predicted from `key`'s pattern was contradicted by its answer (a rewrite that keeps the URL's shape): no
     *  tree or App Shell of the pattern is used for another URL again (Next marks the known route part hasDynamicRewrite;
     *  iOS twin). */
    private fun mispredict(key: String) {
        mispredicted.add(key)
        patterns.remove(key)
        shells.remove(key)
    }

    /** The route tree a navigation's (or the launch's) answer carried (Next's discoverKnownRoute): kept for `route` as a
     *  `/_tree` answer is, and for its route pattern when the tree fits the URL as the route table matches it (no
     *  rewrite) and the answer was not rewritten nor varies on `Next-Url`; never trees with closed params, nor hints the
     *  server marks stale (InliningHintsStale). On a Partial Prefetching route the answer's App Shell (its bytes before
     *  `a`, as a static prefetch's) is also the pattern's (Next writes a navigation's static stage into its segment
     *  cache): parsed with its vary params once per pattern, on the network pool. `rewritten`: the path the server rendered
     *  instead (a proxy's rewrite): the pattern is that path's and only its App Shell is learned (Next keys segments by the
     *  params the server rendered; the URL predicts no route). Any thread (iOS NNPrefetcher.learn). */
    fun learn(bundle: NNBundle, route: String, from: String, tree: NNRouteTree, body: ByteArray?, couldBeIntercepted: Boolean, rewritten: String?) {
        if (Looper.myLooper() != Looper.getMainLooper()) { main.post { learn(bundle, route, from, tree, body, couldBeIntercepted, rewritten) }; return }
        if (!isEnabled(bundle) || tree.segment.isNotEmpty() || tree.hints and P.INLINING_HINTS_STALE != 0) return
        val nextUrl = from.substringBefore('?')
        val rendered = if (couldBeIntercepted) null else NNClientCache.renderedURL(route, rewritten, null)
        val known = RouteTree(tree, now() + staleMs(bundle), couldBeIntercepted, rewritten != null, rendered, route.substringBefore('?'))
        trees[if (couldBeIntercepted) key(route, nextUrl) else route] = known
        if (couldBeIntercepted || tree.hasClosedParams) return
        val pattern = pattern(bundle, rendered ?: route, nextUrl) ?: return
        // (an answer that does not fit only does not teach: Next marks a pattern only when a prediction from it was
        // contradicted, in finish)
        if (!P.fits(tree, pattern.second)) return
        if (rendered == null) patterns[pattern.first] = known
        val key = "\u0001shell " + pattern.first // (no URL's entry: only the pattern's shell)
        if (tree.hints and P.SUBTREE_HAS_PARTIAL_PREFETCHING == 0 || body == null || sharedShell(pattern, 0) != null || entries.containsKey(key)) return
        val seed = Entry(route, Kind.AUTO, bundle.key)
        seed.pattern = pattern
        seed.how.add("navigation")
        entries[key] = seed
        val gen = generation
        NNHttp.pool.execute {
            fun parse(b: ByteArray) = try { Flight.parse(dev.nextnative.flight.FlightDataBytes(b), bundle.moduleMap, varyParams = true) } catch (e: Exception) { null }
            var parsed = parse(body)
            // (Next 16.5 says a navigation answer's vary params only in the runtime prefetch it embeds, `p`: its App Shell)
            val shellBody = parsed?.takeIf { it.shellVaryParams == null }?.runtimePrefetchPayload ?: body
            if (shellBody !== body) parsed = parse(shellBody)
            main.post {
                if (gen != generation || entries[key] !== seed) return@post
                seed.isLoading = false
                val boundary = parsed?.shellBoundary
                val varies = parsed?.shellVaryParams
                if (parsed == null || boundary == null || varies == null) { entries.remove(key); return@post }
                val n = minOf(boundary, shellBody.size)
                seed.shell = Shell(null, shellBody.copyOf(n), n, varies)
                seed.bytes = n
                seed.expires = now() + (NNClientCache.prefetchStaleTime(parsed.staleTime, NNClientCache.configured(bundle.manifest, "static")) * 1000).toLong()
                touch(seed)
                shells.getOrPut(pattern.first) { ArrayList() }.add(seed)
            }
        }
    }

    /** Next 16.4's cached navigations (`experimental.cachedNavigations`; iOS NNPrefetcher.cacheNavigation): a navigation's
     *  (or the launch's) answer is written into the cache as the URL's entry, which the next navigation to it shows at
     *  once until the stale time the answer gives (`s`): a complete answer (`#`) as it is, with no request then; a staged
     *  one's static stage (its bytes before `l`), with the holes the navigation's request fills; the runtime prefetch
     *  the answer embeds (`p`, a `prefetch = 'partial'` route), in its place. The static stage also
     *  serves the other URLs of its route pattern that differ only in params it did not read (its vary params), as an App
     *  Shell does. Not over a fresh entry a link's prefetch left, nor for an answer that varies on `Next-Url` or was
     *  rewritten. */
    fun cacheNavigation(bundle: NNBundle, route: String, from: String, payload: NNRoutePayload, body: ByteArray?, couldBeIntercepted: Boolean, rewritten: Boolean,
                        depth: Int = 0, requestedAt: Double? = null) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post { cacheNavigation(bundle, route, from, payload, body, couldBeIntercepted, rewritten, depth, requestedAt) }
            return
        }
        fullPrefetch.clear()
        if (!isEnabled(bundle)) return
        if (requestedAt != null && bundle.manifest["cacheComponents"] != true && bundle.moduleMap?.hints164 != true &&
            !couldBeIntercepted && !rewritten && payload.isComplete && !payload.isFallback && payload.isPartial != true &&
            body != null && body.size <= maxBytes / 4 && !NNRoutes.of(bundle.manifest).serverDecides(NNBasePath.server(route.substringBefore('?')))) {
            val e = Entry(route, Kind.FULL, bundle.key)
            e.payload = payload
            e.bytes = body.size
            e.depth = depth
            e.isLoading = false
            e.linked = true
            e.how.add("bfcache")
            fullPrefetch.remember(route, depth, requestedAt, staleMs(bundle) / 1000.0, e)
        }
        val runtime = payload.runtimePrefetch
        val stage = if (runtime != null) 0 else payload.cachedStage ?: 0
        // (Next 16.5 writes only an answer with `p` or a complete one; 16.4 also a partial answer's static stage; iOS)
        // NEXT-16.4-ONLY: `stage == MAX_VALUE || …hints164 != true` (then: `payload.isPartial != false`)
        if (body == null || couldBeIntercepted || runtime == null && (stage <= 0 || payload.isPartial != false && (stage == Int.MAX_VALUE || bundle.moduleMap?.hints164 != true))) return
        val old = entries[route]
        // (nor over a fresh navigation entry of the URL from a segment above: Next writes per segment and keeps those
        // above, which a navigation from a page that shares fewer of them still reads; iOS twin)
        if (old != null && (old.how != listOf("navigation") || old.depth < depth) && (old.isLoading || now() < old.expires)) return
        val entry = Entry(route, Kind.AUTO, bundle.key)
        entry.how.add("navigation")
        entry.depth = depth
        entries[route] = entry
        val pattern = if (rewritten) null else pattern(bundle, route, from.substringBefore('?'))
        val ready = { parsed: NNRoutePayload, n: Int ->
            parsed.fromNavigationCache = true
            entry.payload = parsed
            entry.bytes = n
            entry.isLoading = false
            entry.expires = now() + (NNClientCache.prefetchStaleTime(parsed.staleTime ?: payload.staleTime, NNClientCache.configured(bundle.manifest, "static")) * 1000).toLong()
            touch(entry)
            val varies = parsed.varyParams
            val tree = payload.routeTree
            if (depth == 0 && pattern != null && tree != null && P.fits(tree, pattern.second)) keepLayouts(bundle, route, parsed)
            if (pattern != null && varies != null && tree != null && P.fits(tree, pattern.second)) {
                entry.pattern = pattern
                entry.shell = Shell(parsed, null, n, varies, depth)
                shells.getOrPut(pattern.first) { ArrayList() }.add(entry)
            }
        }
        if (stage == Int.MAX_VALUE) return ready(payload, body.size)
        val marker = if (body.isNotEmpty() && (body[0] == '~'.code.toByte() || body[0] == '#'.code.toByte())) 1 else 0
        val prefix = runtime ?: body.copyOf(minOf(marker + stage, body.size))
        val gen = generation
        NNHttp.pool.execute {
            val parsed = try { Flight.parse(dev.nextnative.flight.FlightDataBytes(prefix), bundle.moduleMap, varyParams = true) } catch (e: Exception) { null }
            val end = parsed?.shellBoundary
            val page = if (end != null && end in 1 until prefix.size && parsed.layoutVaryParams != null && parsed.layoutVaryParams != parsed.varyParams) {
                try { Flight.pageShell(prefix, end, bundle.moduleMap) } catch (e: Exception) { null }
            } else null
            main.post {
                if (gen != generation || entries[route] !== entry) return@post
                entry.pageShell = page
                if (parsed == null) { entries.remove(route); return@post }
                if (parsed.isPartial == null) parsed.isPartial = true // (Next: a navigation answer without a marker has holes)
                ready(parsed, prefix.size)
            }
        }
    }

    /** Main. Next writes the segments of the page it starts on into its segment cache (create-initial-router-state.ts, and a
     *  navigation's static stage: spawnStaticStageCacheWrite): the layouts of a complete page that opened from the
     *  server's static answer or the bundle's, so a link that shares them asks only for what is below. Not of a staged
     *  answer (`l`: what comes after its static stage is this request's own; Next cuts there), nor of one the server rewrote
     *  (its route tree does not fit the URL). Until the answer's stale time, or an invalidation. iOS twin. */
    private fun keepLayouts(bundle: NNBundle, route: String, payload: NNRoutePayload) {
        if (!payload.isComplete || payload.isPartial == true || payload.isFallback || payload.staleTime == null ||
            (payload.cachedStage ?: Int.MAX_VALUE) != Int.MAX_VALUE) return
        // 16.5: the launch page only when Next would write it (a complete page of a Cache Components app; iOS)
        // NEXT-16.4-ONLY: `hints164 != true &&`
        if (bundle.moduleMap?.hints164 != true && !payload.fromNavigationCache && bundle.manifest["cacheComponents"] != true) return
        val pattern = pattern(bundle, route, route.substringBefore('?')) ?: return
        var node = payload.routeTree?.takeIf { it.segment.isEmpty() && P.fits(it, pattern.second) } ?: return
        val t = now()
        var key = ""
        var depth = -1
        while (true) {
            val child = node.slots.firstOrNull { it.key == "children" }?.node ?: return
            val at = key
            key += "/" + P.requestKeyPart(child)
            node = child
            depth++
            val part = NNRoutes.layoutPart(payload, depth) ?: continue
            val k = at.ifEmpty { "/_index" }
            val params = NNClientCache.ownParams(k, pattern.second, P::safeName)
            synchronized(segments) {
                if (segments[k]?.any { it.serves(params, t, bundle.key) } == true) return@synchronized
                val kept = Segment(params, bundle.key)
                kept.varies = params.keys
                kept.payload = part
                kept.expires = t + (NNClientCache.prefetchStaleTime(payload.staleTime, NNClientCache.configured(bundle.manifest, "static")) * 1000).toLong()
                kept.done.countDown()
                segments.getOrPut(k) { ArrayList() }.add(kept)
            }
        }
    }

    /** A live entry holding an App Shell of `pattern` that read none of the params in which its URL and this one differ.
     *  `reach`: one that starts at the root or, a link's, at that depth or above; null: any (a navigation checks its depth). */
    private fun sharedShell(pattern: Pair<String, Map<String, String>>, reach: Int?): Entry? {
        val t = now()
        return shells[pattern.first]?.lastOrNull { e ->
            val shell = e.shell; val theirs = e.pattern?.second
            shell != null && theirs != null && t < e.expires &&
                (reach == null || shell.depth == 0 || e.linked && shell.depth <= reach) && shell.varies.all { theirs[it] == pattern.second[it] }
        }
    }

    /** Main: what a navigation cached ([cacheNavigation]) of a URL of `pattern` that differs only in params it did not read,
     *  from the root or a segment the page shown shares (`below`: the first it does not). iOS twin. */
    private fun sharedNavigation(pattern: Pair<String, Map<String, String>>, below: Int): Entry? {
        val t = now()
        return shells[pattern.first]?.lastOrNull { e ->
            val varies = e.shell?.varies; val theirs = e.pattern?.second
            e.how == listOf("navigation") && e.payload?.isFallback == false && e.depth <= below && t < e.expires &&
                varies != null && theirs != null && varies.all { theirs[it] == pattern.second[it] }
        }
    }

    /** Main: a live per-link prefetch of `pattern` (another URL) whose runtime answer read none of the params in which
     *  its URL and this one differ ([Entry.runtimeVaries]), and that starts at `reach` or above (iOS NNPrefetcher.sharedRuntime). */
    private fun sharedRuntime(pattern: Pair<String, Map<String, String>>, except: Entry, reach: Int): Entry? {
        val t = now()
        return entries.values.firstOrNull { e ->
            val varies = e.runtimeVaries; val theirs = e.pattern
            e !== except && e.kind.isFull && !e.isLoading && e.depth <= reach && t < e.expires && e.payload != null && varies != null &&
                theirs != null && theirs.first == pattern.first && varies.all { theirs.second[it] == pattern.second[it] }
        }
    }

    // MARK: API (main)

    // Only the latest intent can exceed the viewport limit. Change the priority
    // of an already running tree request in place, before it asks for segments.
    private fun promote(route: String, kind: Kind): Boolean {
        val running = active.firstOrNull { it.route == route && (kind == Kind.AUTO || it.kind == kind) }
        synchronized(bandwidth) {
            for (job in active + queue) job.urgent = false
            if (running != null) {
                turns.remove(running.turn)
                running.turn = --intentTurn
                turns.add(running.turn)
                running.urgent = true
                running.viewport = false
                running.canceled = false
            }
            bandwidth.notifyAll()
        }
        return running != null
    }

    /** Prefetches `route` (`/path?query`) for a link on the page `screen`. `urgent` (a press, router.prefetch) jumps the
     *  queue; `viewport`: a link in view asks ([linksInView] cancels it when it leaves). Every link in view asks at every
     *  link scan: the page's payload is walked (NNNavigator.prefetchBase) only when a job is made. */
    fun prefetch(screen: NNScreen, route: String, kind: Kind, urgent: Boolean = false, viewport: Boolean = false) {
        val bundle = screen.bundle
        if (bundle.manifest["mode"] == "dev") devLink?.invoke(route) // dev: no prefetch, the CLI's prewarmer compiles it first
        if (kind == Kind.OFF || !isEnabled(bundle)) return
        // a static export's host (next.config `output: 'export'`) serves files only: a prefetch's `?_rsc` got the HTML
        // (client-only-apps); a navigation fetches the page's `.txt` (NNRouteRequest), a baked page needs nothing
        if (bundle.manifest["staticExport"] != null) return
        if (launchKept != (bundle.key ?: "")) { // the launch page's, once (an adopted deployment's page again)
            launchKept = bundle.key ?: ""
            NNNavigator.top?.let { top -> // ("none" with a payload: the first frame's, NNLaunch)
                val p = top.payload
                if (p != null && top.interception == null && top.renderedBy == bundle.key && (top.source == "none" || top.source == "bundle" || top.source == "server")) keepLayouts(bundle, top.route, p)
            }
        }
        // a page a navigation loaded within its dynamic stale time: a navigation shows that (Next's prefetch reads its
        // BFCache and the route tree the navigation taught it: no request; iOS twin)
        if (visits.visit(route, NNNavigator.clock()) != null) return
        // the bundle has it: the navigation reads it (a route of the launch, a loading state's page, bake "all"; not on
        // an adopted deployment, whose page the server renders); a `prefetch={true}` link to a shell asks for the rest
        val nextUrl = screen.nextUrl.substringBefore('?')
        if (bundled(bundle, route, nextUrl, kind.isFull) && !NNRoutes.of(bundle.manifest).serverDecides(NNBasePath.server(route.substringBefore('?')))) return
        if (urgent && promote(route, kind)) return
        // a canceled prefetch still running goes on (Next's reschedulePrefetchTask un-cancels the task)
        (active + retrying).firstOrNull { it.route == route && it.canceled && (kind == Kind.AUTO || it.kind.isFull) }?.let {
            it.canceled = false
            it.viewport = it.viewport && viewport
            return
        }
        entry(route, nextUrl, bundle)?.let { e ->
            if ((e.depth == 0 || e.linked && e.depth <= NNNavigator.prefetchReach(screen, route)) && (e.kind.isFull && kind != Kind.NAVIGATION || e.kind == kind || kind == Kind.AUTO)) { if (e.isLoading || now() < e.expires) { touch(e); return } }
        }
        if (kind == Kind.FULL && entry(route, nextUrl, bundle)?.isLoading != true) {
            val saved = fullPrefetch.take(route, NNNavigator.clock()) { NNNavigator.prefetchReach(screen, route) }
            if (saved != null && saved.first.deployment == bundle.key) {
                val e = saved.first
                e.expires = (saved.second * 1000).toLong()
                entries[route] = e
                touch(e)
                evict()
                return
            }
        }
        val i = queue.indexOfFirst { it.route == route }
        if (i >= 0) {
            if (!viewport) queue[i].viewport = false
            if (!urgent && !kind.isFull) return
            queue.removeAt(i)
        }
        val job = Job(bundle, route, kind, nextUrl, viewport, urgent, NNNavigator.prefetchBase(screen, route))
        job.batch = viewportBatch
        // New viewport batches precede older ones, preserving document order within each.
        val before = if (viewport) queue.indexOfFirst { it.viewport && it.batch < job.batch } else -1
        if (urgent) queue.add(0, job) else if (before >= 0) queue.add(before, job) else queue.add(job)
        pump()
    }

    /** Whether the bundle holds the page a link to `route` from the page whose `Next-Url` is `nextUrl` opens, and the app runs
     *  the deployment that built it: an intercepting route's prerender (`/(.)photos/1`), else the page the route table
     *  matches; not an interception outside a slot (another page). `full`: a `prefetch={true}` link's, which a static
     *  shell with holes (`~`, bake "shells") does not answer: it asks the server for the rest. Any thread (iOS
     *  NNPrefetcher.bundledMarker, `marker != "~"`). */
    fun bundled(bundle: NNBundle, route: String, nextUrl: String, full: Boolean): Boolean {
        if (bundle.key != bundle.embeddedKey || NNIntercepts.intercept(bundle.manifest, route, nextUrl, inPlace = true) != null) return false
        val path = NNIntercepts.intercept(bundle.manifest, route, nextUrl)?.destination
            ?: NNRoutes.of(bundle.manifest).match(route)?.path ?: route.substringBefore('?')
        if (!bundle.prefetched(path)) return false
        return !full || bundle.payload(path)?.takeIf { it.count > 0 }?.read(0, 1)?.get(0) != '~'.code.toByte()
    }

    /** Main. Only use a temporary redirect with a fresh answer for its destination (iOS NNPrefetcher.redirect). */
    fun redirect(route: String, screen: NNScreen): String? {
        val nextUrl = screen.nextUrl
        val source = entry(route, nextUrl, screen.bundle) ?: return null
        val (from, target) = source.redirect ?: return null
        val t = now()
        if (from != nextUrl || t >= source.expires) return null
        return target.takeIf { entry(it, nextUrl, screen.bundle)?.let { e -> e.payload != null && t < e.expires } == true }
    }

    /** A fresh prefetch of `route` with a payload, opened from the page whose `Next-Url` is `from`, on `bundle`'s
     *  deployment. `depth`: a navigation that swaps the segment at that depth, which also takes a navigation's answer
     *  from a segment at or above it down ([Entry.depth]; iOS NNRouter.refresh `entry.depth <= depth`). */
    fun ready(route: String, from: String, bundle: NNBundle, depth: Int = 0): Entry? {
        val nextUrl = from.substringBefore('?')
        val e = entry(route, nextUrl, bundle)
        if (e == null || e.payload == null || now() >= e.expires)
            return (composedEntry(bundle, route, nextUrl) ?: sharedEntry(bundle, route, nextUrl))?.takeIf { it.depth <= depth }
        if (e.depth > depth) return null
        touch(e)
        return e
    }

    /** The payload of a fresh prefetch of another URL of `route`'s path (another query) opened from the page whose
     *  `Next-Url` is `from`, on `bundle`'s deployment: the same layouts, so its loading state is this URL's
     *  (NNRoutes.loadingState; iOS NNPrefetcher.samePath). */
    fun samePath(route: String, from: String, bundle: NNBundle): NNRoutePayload? {
        val nextUrl = from.substringBefore('?')
        val path = route.substringBefore('?')
        val t = now()
        return entries.entries.firstOrNull { (k, e) ->
            e.route != route && (k == e.route || k == key(e.route, nextUrl)) && e.deployment == bundle.key && e.payload != null
                && e.depth == 0 && t < e.expires && e.route.substringBefore('?') == path
        }?.value?.payload
    }

    /** What a segment response of `route` may be shared on: its pattern's params (`?` the query), else the URL; the current
     *  page too when the route tree varies on it (interception routes). iOS twin. */
    private fun segmentParams(route: String, pattern: Pair<String, Map<String, String>>?, tree: RouteTree, nextUrl: String): Map<String, String> {
        val params = HashMap(pattern?.second ?: mapOf("\u0000url" to route))
        if (tree.couldBeIntercepted) params["\u0000next"] = nextUrl
        return params
    }

    /** The route tree another URL of `pattern` taught (Next's optimistic routes), when it stands in for `route`'s
     *  (NNClientCache.predicts: next.config `experimental.optimisticRouting`; iOS NNPrefetcher.predictedTree). */
    private fun predicted(bundle: NNBundle, pattern: Pair<String, Map<String, String>>?, route: String, prefetch: Boolean): RouteTree? {
        val tree = pattern?.let { patterns[it.first] } ?: return null
        return tree.takeIf { NNClientCache.predicts(NNRoutes.of(bundle.manifest).optimisticRouting, it.path, route, prefetch) }
    }

    /** A URL no link prefetched whose route tree is known (or predicted) and whose every segment the segment cache serves:
     *  the route composed from them (iOS twin). */
    private fun composedEntry(bundle: NNBundle, route: String, nextUrl: String): Entry? {
        if (!isEnabled(bundle)) return null
        val t = now()
        val pattern = pattern(bundle, route, nextUrl)
        // (a pattern's tree is never one with closed params: finish does not learn those; iOS twin)
        val tree = (trees[key(route, nextUrl)] ?: trees[route] ?: predicted(bundle, pattern, route, prefetch = false))?.takeIf { t < it.expires } ?: return null
        val params = segmentParams(route, pattern, tree, nextUrl)
        val parts = ArrayList<NNRoutePayload>()
        val keys = P.staticKeys(tree.tree)
        var expires = Long.MAX_VALUE
        synchronized(segments) {
            if (segments.isEmpty()) return null
            for (k in keys) {
                val own = NNClientCache.ownParams(k, params, P::safeName)
                val s = segments[k]?.lastOrNull { it.payload != null && it.serves(own, t, bundle.key) }
                // An inlined static page can share the body even when its head
                // varies. Discard the old metadata before showing that body.
                val body = if (s == null && keys.size == 1 && pattern != null) segments[k]?.lastOrNull { part ->
                    val p = part.payload
                    val varies = p?.bodyVaryParams
                    t < part.expires && part.deployment == bundle.key && p != null && p.isComplete && !p.isFallback &&
                        p.isPartial != true && p.needsRuntimeRequest == false && varies != null && NNClientCache.segmentServes(part.params, own, varies)
                } else null
                if (body != null) {
                    parts.add(body.payload!!.copy(metadata = dev.nextnative.model.NNRouteMetadata(), isComplete = false).also { it.needsHead = true })
                    expires = minOf(expires, body.expires)
                    continue
                }
                val usable = s ?: segments[k]?.lastOrNull { it.shellPart(own, t, bundle) != null } ?: return null
                parts.add((if (s != null) s.shown(bundle) else usable.shellPart(own, t, bundle)?.first) ?: return null)
                expires = minOf(expires, usable.expires)
            }
        }
        val payload = Flight.compose(parts, keys) ?: return null
        val e = Entry(route, Kind.AUTO, bundle.key)
        e.payload = payload
        e.isLoading = false
        e.expires = expires
        e.pattern = pattern
        e.how.add("segments")
        entries[route] = e
        touch(e)
        return e
    }

    /** A URL no link prefetched: the App Shell another URL of its route pattern holds, when it read none of the params
     *  they differ in (Next's vary paths), shown while the navigation's request is pending (iOS twin). */
    private fun sharedEntry(bundle: NNBundle, route: String, nextUrl: String): Entry? {
        if (!isEnabled(bundle)) return null
        val pattern = pattern(bundle, route, nextUrl) ?: return null
        if (!NNRoutes.of(bundle.manifest).optimisticRouting && predicted(bundle, pattern, route, prefetch = false) == null) return null
        val e = Entry(route, Kind.AUTO, bundle.key)
        val whole = sharedShell(pattern, null)?.takeIf { it.deployment == bundle.key }
        val source: Entry
        // A pattern's generic prefix (learn) may still be waiting for
        // layouts that a navigation has already resolved for these params.
        val t = now()
        val resolved = if (whole?.payload == null) shells[pattern.first]?.lastOrNull { candidate ->
            val theirs = candidate.pattern?.second
            val varies = candidate.payload?.layoutVaryParams
            candidate.deployment == bundle.key && t < candidate.expires && candidate.pageShell != null &&
                theirs != null && varies != null && varies.all { theirs[it] == pattern.second[it] }
        } else null
        val page = resolved?.pageShell
        val layout = resolved?.payload
        val depth = page?.let { NNRoutes.topDepth(it.tree) }
        val mixed = if (page != null && layout != null && depth != null)
            NNRoutes.graft(page, layout, depth, boundaries = false) else null
        if (resolved != null && mixed != null) {
            mixed.isComplete = false
            mixed.isPartial = true
            mixed.fromNavigationCache = true
            mixed.varyParams = layout?.layoutVaryParams
            source = resolved
            e.payload = mixed
        } else {
            source = whole ?: return null
            e.payload = shellPayload(source, bundle) ?: return null
        }
        e.depth = source.shell?.depth ?: 0
        e.linked = source.linked
        e.isLoading = false
        e.expires = source.expires
        e.pattern = pattern
        e.how.add("shell of ${source.route}")
        entries[route] = e
        touch(e)
        return e
    }

    /** The App Shell `source` holds as a payload of its own: a runtime shell as it is, a static response's bytes before
     *  its shell boundary parsed once (a few rows). */
    private fun shellPayload(source: Entry, bundle: NNBundle): NNRoutePayload? {
        val shell = source.shell ?: return null
        shell.payload?.let { return it }
        source.shellParsed?.let { return it }
        val parsed = try { Flight.parse(shell.prefix!!, bundle.moduleMap) } catch (e: Exception) { return null }
        source.shellParsed = parsed
        return parsed
    }

    /** The routes of the links in view on the top screen (main; its link scan, a navigation: the route it opens): a
     *  viewport prefetch whose link left is canceled, from the queue or at its next request (Next's cancelPrefetchTask; a
     *  request already sent finishes), and scheduled again when the link comes back (iOS twin). */
    fun linksInView(routes: Set<String>) {
        viewportBatch++
        queue.removeAll { it.viewport && it.route !in routes }
        for (job in active + retrying) if (job.viewport && job.route !in routes) job.canceled = true
    }

    /** Runs `action` (main) when the prefetch of `route` that is running finishes (its `payload` null when it failed or
     *  was discarded); false if none runs. `full`: only a full prefetch (`<Link prefetch>`) whose dynamic response has
     *  not started, and `action` runs when it starts (`isLoading` still true) or ends, whichever comes first (Next's
     *  navigation waits for a pending entry only; iOS twin). */
    fun whenReady(route: String, from: String, bundle: NNBundle, full: Boolean = false, action: (Entry) -> Unit): Boolean {
        val e = entry(route, from.substringBefore('?'), bundle) ?: return false
        if (!e.isLoading || full && (!e.kind.isFull || e.started)) return false
        (if (full) e.waitingStart else e.waiting).add(action)
        return true
    }

    /** Main: `e`'s dynamic response started: the navigations waiting for that go on (NNNavigator.awaitFull). */
    private fun started(e: Entry) {
        if (!e.isLoading || e.started) return
        e.started = true
        val waiting = e.waitingStart
        e.waitingStart = ArrayList()
        waiting.forEach { it(e) }
    }

    /** Main: the waiters of `e`, which ended (its waiters for the start too). */
    private fun ended(e: Entry) {
        val waiting = e.waitingStart + e.waiting
        e.waiting = ArrayList()
        e.waitingStart = ArrayList()
        waiting.forEach { it(e) }
    }

    /** Server Action revalidation, router.refresh(): every entry is dropped, running prefetches are discarded when they
     *  finish, and visible links prefetch again. `keepRouteTrees` (router.refresh(): Next's refresh-reducer invalidates
     *  only the segment cache): the route trees stay (iOS). Any thread. */
    fun invalidate(keepRouteTrees: Boolean = false, held: Boolean = true, hardPush: Boolean = false) {
        visits.clear() // at once: a navigation on nn-core must not show a page loaded before the action
        // (what back / forward would show again, before a traversal queued after this; once: a second bump from main
        // would come after the action's own render, which forward() then asks for again)
        if (held) NNNavigator.dropHeld()
        if (Looper.myLooper() != Looper.getMainLooper()) { main.post { invalidate(keepRouteTrees, held = false, hardPush = hardPush) }; return }
        fullPrefetch.clear()
        NNNavigator.dropPrepared()
        dev.nextnative.js.NNIslands.prefetchInvalidated() // router.prefetch's onInvalidate (Next: once per prefetch)
        val hadSegments = synchronized(segments) { segments.isNotEmpty().also { segments.clear() } }
        if (entries.isEmpty() && trees.isEmpty() && queue.isEmpty() && !hadSegments) return
        generation++
        val bundle = NNNavigator.bundle
        if (hardPush && bundle != null) {
            // Carry only a fresh public prerender of this exact URL across documents.
            // Neither the old document's layouts nor its runtime answers can follow it.
            val now = now()
            val wall = System.currentTimeMillis()
            entries.entries.removeAll { (key, entry) ->
                if (entry.publicUntil <= wall || entry.isLoading || !entry.isComplete || entry.depth != 0 ||
                    key != entry.route || entry.expires <= now || entry.deployment != bundle.key ||
                    NNRoutes.of(bundle.manifest).serverDecides(NNBasePath.server(key.substringBefore('?'))) ||
                    bundle.bypassesPrerender(key)) return@removeAll true
                entry.expires = minOf(entry.expires, now + (entry.publicUntil - wall))
                false
            }
        } else entries.clear()
        renderedFull.clear()
        if (!keepRouteTrees) {
            trees.clear()
            patterns.clear()
        }
        shells.clear()
        queue.clear()
        if (!hardPush) onInvalidate?.invoke() // a hard navigation is leaving these links behind
    }

    // MARK: queue (main)

    /** Drops expired entries and, over `maxBytes`, the least recently used ones down to 90 % (lru.ts), with their route
     *  trees. Running prefetches stay. */
    private fun evict() {
        val t = now()
        entries.entries.removeAll { !it.value.isLoading && t >= it.value.expires }
        trees.entries.removeAll { t >= it.value.expires }
        patterns.entries.removeAll { t >= it.value.expires }
        evictLru()
        val live = entries.values.toHashSet()
        shells.values.forEach { list -> list.removeAll { it !in live } }
        shells.entries.removeAll { it.value.isEmpty() }
        renderedFull.values.removeAll { it !in live } // (what the cache dropped is not shared either)
    }

    private fun evictLru(): Unit = synchronized(segments) {
        val t = now()
        segments.values.forEach { list -> list.removeAll { it.done.count == 0L && t >= it.expires } }
        segments.entries.removeAll { it.value.isEmpty() }
        var total = entries.values.sumOf { it.bytes } + segments.values.sumOf { list -> list.sumOf { it.bytes } }
        if (total <= maxBytes) return
        // least recently used first, route entries and segments alike (a composed entry's bytes are its segments'; iOS twin)
        val lru = ArrayList<Pair<Int, () -> Int>>()
        for ((k, e) in entries) if (!e.isLoading) lru.add(e.used to { entries.remove(k); trees.remove(e.route); e.bytes })
        for ((k, list) in segments) for (s in list) if (s.done.count == 0L) lru.add(s.used to { segments[k]?.remove(s); s.bytes })
        for ((_, drop) in lru.sortedBy { it.first }) {
            total -= drop()
            if (total <= maxBytes / 10 * 9) break
        }
    }

    private fun pump() {
        // (an urgent job has bandwidth of its own: up to 12 at once, Next's hasNetworkBandwidth for the Intent priority)
        while (queue.isNotEmpty() && active.size < (if (queue[0].urgent) 12 else MAX_CONCURRENT)) {
            val job = queue.removeAt(0)
            val fresh = Entry(job.route, job.kind, job.bundle.key)
            fresh.linked = true
            val reach = job.base?.depth ?: 0
            val old = entry(job.route, job.nextUrl, job.bundle)
            if (old != null && old.isLoading) { // a full prefetch replaces an App Shell one
                fresh.waiting = old.waiting
                fresh.waitingStart = old.waitingStart
                old.waiting = ArrayList()
                old.waitingStart = ArrayList()
            } else if (old != null && job.kind.isFull && !old.kind.isFull && old.depth == 0 && old.how.lastOrNull() == "loading-boundary" && now() < old.expires) {
                job.prior = old.payload
            }
            job.entry = fresh
            entries[job.route] = fresh
            touch(fresh)
            active.add(job)
            job.turn = if (job.urgent) --intentTurn else ++lastTurn
            hold(job)
            val gen = generation
            val cached = (trees[key(job.route, job.nextUrl)] ?: trees[job.route])?.takeIf { now() < it.expires }
            // (a rewritten URL's segments are keyed by the params the server rendered: what another URL of that page shares; iOS)
            fresh.pattern = cached?.rendered?.let { pattern(job.bundle, it, job.nextUrl)?.takeIf { p -> P.fits(cached.tree, p.second) } }
                ?: if (cached?.rendered == null) pattern(job.bundle, job.route, job.nextUrl) else null
            val predicted = if (cached == null) predicted(job.bundle, fresh.pattern, job.route, prefetch = true)?.takeIf { now() < it.expires } else null
            val shared = fresh.pattern?.let { sharedShell(it, reach) }
            val sharedRun = if (job.kind.isFull) fresh.pattern?.let { sharedRuntime(it, fresh, reach) } else null
            val sharedNav = if (job.kind == Kind.AUTO) fresh.pattern?.let { sharedNavigation(it, job.base?.depth ?: 1) } else null
            NNHttp.pool.execute {
                val result = try { run(job, cached ?: predicted, predicted != null, shared, fresh.pattern, gen, sharedRun, sharedNav) } catch (e: Exception) {
                    Log.w(TAG, "prefetch of ${job.route} failed: ${e.message ?: e}")
                    null
                } finally { sent(job); forgetLast() }
                main.post { finish(job, fresh, gen, result) }
            }
        }
    }

    private class Result(val tree: RouteTree?, val payload: NNRoutePayload?, val bytes: Int, val how: List<String>,
                         val shell: Shell? = null, val sharedFrom: Entry? = null, val runtimeVaries: Set<String>? = null, val depth: Int = 0,
                         val again: Boolean = false)

    private fun finish(job: Job, entry: Entry, gen: Int, r: Result?) {
        active.remove(job)
        if (gen != generation) { // discarded (an invalidate): a navigation waiting for it requests its page
            ended(entry)
            return pump()
        }
        // (a predicted tree is the pattern's, not this URL's answer: not kept for the URL, as iOS)
        val tree = r?.tree?.takeIf { !r.how.contains("predicted tree") }
        if (tree != null) {
            if (tree.couldBeIntercepted) { entries[key(job.route, job.nextUrl)] = entry; if (entries[job.route] === entry) entries.remove(job.route) }
            trees[if (tree.couldBeIntercepted) key(job.route, job.nextUrl) else job.route] = tree // per page when intercepted
            if (tree.tree.hasClosedParams) entry.pattern = null // the server decides which URLs exist: no shell shared
            // learned for the pattern unless the server rewrote the URL (a proxy) or the tree does not fit it (this URL's
            // own route only, as Next's handleMismatchDueToRewrite: the pattern stays predictable), or the answer varies
            // on the current page
            entry.pattern?.let {
                if (tree.couldBeIntercepted) Unit
                else if (if (tree.rewritten) tree.rendered == null else !P.fits(tree.tree, it.second)) entry.pattern = null
                else if (tree.rewritten) Unit // (the rendered URL's: shells, no prediction)
                else patterns[it.first] = tree
            }
        }
        if (r?.again == true && !job.canceled) { // (the entry, still loading, hands its waiters to the new one)
            queue.add(0, job)
            return pump()
        }
        // a predicted tree whose answer rendered other params (a rewrite that keeps the URL's shape): the pattern is not
        // predicted again and this URL's route resolved by the server (Next: hasDynamicRewrite, a new task; iOS twin).
        // Not another URL's App Shell an auto link takes (`sharedFrom`): its tree is that URL's params, no answer for this
        // one (iOS returns before the check; checked, it cleared the pattern and the link asked its own `/_tree`)
        val rendered = r?.payload?.routeTree
        val pattern = entry.pattern
        if (r != null && r.sharedFrom == null && r.how.contains("predicted tree") && pattern != null && rendered != null && !P.fits(rendered, pattern.second, whole = false)) {
            mispredict(pattern.first)
            entry.how.add("mispredicted")
            queue.add(0, job) // (the entry, still loading, hands its waiters to the new one)
            return pump()
        }
        entry.how.addAll(r?.how ?: emptyList())
        val payload = r?.payload
        entry.isLoading = false
        val from = r?.sharedFrom
        if (payload != null) entry.depth = r.depth
        if (payload != null && from != null) { // another URL's App Shell or full answer ("rendered as"): lives as long as it
            entry.payload = payload
            if (job.kind.isFull) entry.bytes = r.bytes
            entry.expires = from.expires
            if (from.payload === payload && from.how == listOf("navigation")) { // (what a navigation cached: a navigation's entry; iOS)
                entry.depth = from.depth
                entry.linked = false
                entry.how.clear()
                entry.how.add("navigation")
            }
        } else if (payload != null) {
            entry.payload = payload
            entry.bytes = r.bytes
            entry.publicUntil = job.publicUntil
            entry.expires = now() + (NNClientCache.prefetchStaleTime(payload.staleTime, NNClientCache.configured(job.bundle.manifest, "static")) * 1000).toLong()
            r.shell?.let { sh -> entry.shell = sh; entry.pattern?.let { shells.getOrPut(it.first) { ArrayList() }.add(entry) } }
            if (entry.pattern != null) entry.runtimeVaries = r.runtimeVaries
            // (a predicted tree is another URL's: this one's own URL)
            if (job.kind.isFull) (if (r.how.contains("predicted tree")) job.route else r.tree?.takeIf { !it.couldBeIntercepted }?.let { it.rendered ?: job.route })
                ?.let { if (renderedFull[it]?.takeIf { e -> now() < e.expires } == null) renderedFull[it] = entry }
        } else if (job.canceled) {
            entries.values.removeAll { it === entry } // canceled: scheduled again when its link returns
        } else {
            entry.expires = now() + (if (r?.how?.contains("bundle") == true) staleMs(job.bundle) else BACKOFF_MS) // (else retried later)
            // One hop from a proxy-only URL to a concrete app page. Its own job builds fresh headers and
            // keeps the payload under the destination, never under the redirecting URL.
            val location = job.redirect
            val screen = NNNavigator.top
            if (location != null && screen != null && screen.bundle === job.bundle && screen.nextUrl == job.nextUrl &&
                entry(job.route, job.nextUrl) === entry) {
                val table = NNRoutes.of(job.bundle.manifest)
                val target = NNClientCache.prefetchRedirect(location, job.route, table, NNBasePath.path)
                if (target != null && NNIntercepts.intercept(job.bundle.manifest, target, job.nextUrl) == null) {
                    entry.redirect = job.nextUrl to target
                    prefetch(screen, target, job.kind, urgent = job.urgent)
                }
            }
        }
        ended(entry) // (without a payload: a navigation waiting for it requests its page)
        evict()
        pump()
    }

    // MARK: requests (network pool)

    private fun run(job: Job, cached: RouteTree?, predicted: Boolean, sharedFrom: Entry?, pattern: Pair<String, Map<String, String>>?, gen: Int,
                    sharedRun: Entry? = null, sharedNav: Entry? = null): Result? {
        val origin = NNHttp.origin(job.bundle) ?: return null
        lastBody.set(null)
        val how = ArrayList<String>()
        val reach = job.base?.depth ?: 0
        if (predicted) how.add("predicted tree")
        val route = cached ?: run {
            val res = get(job, origin, P.cacheBustingParam("1", "/_tree", null, job.nextUrl),
                listOf("Next-Router-Prefetch" to "1", "Next-Router-Segment-Prefetch" to "/_tree"), ordered = false) ?: return null
            val tree = res.first.routeTree ?: return null
            RouteTree(tree, now() + staleMs(job.bundle), res.third, lastRewritten.get() == true, lastRendered.get().takeIf { !res.third },
                job.route.substringBefore('?'))
        }
        if (isCanceled(job)) return Result(route, null, 0, how)
        if (cached == null && route.rendered != null) return Result(route, null, 0, how, again = true) // (its pattern is the rendered URL's: pump)
        // a URL the proxy rewrote to the page and query another link's full prefetch rendered: that answer is this URL's
        // too, no request (Next keys a full prefetch by the rendered pathname and search its route tree gives; iOS twin)
        if (job.kind.isFull && !predicted) route.rendered?.let { renderedFull[it] }?.takeIf { it.payload != null && it.depth <= reach && now() < it.expires && it.deployment == job.bundle.key }
            ?.let { other -> return Result(route, other.payload, other.bytes, how + "rendered as ${other.route}", null, other, depth = other.depth) }
        if (P.leaves(route.tree).any { it.hints and P.PREFETCH_DISABLED != 0 }) return Result(route, null, 0, how) // prefetch = 'force-disabled'
        val full = job.kind.isFull
        // Next 16.5's stages (a 16.4 deployment keeps 16.4's rules): NAVIGATION asks for the Navigation stage (iOS)
        // NEXT-16.4-ONLY: rules165 (true on 16.5: its three uses below go)
        val rules165 = job.bundle.moduleMap?.hints164 != true
        val navigation = rules165 && job.kind == Kind.NAVIGATION
        val speculativeHint = if (navigation) dev.nextnative.model.NNPrefetchHint.SHOULD_ATTEMPT_STATIC_NAVIGATION else P.SHOULD_ATTEMPT_STATIC_PREFETCH
        val attemptStatic = route.tree.hints and (if (full) speculativeHint else P.SHOULD_ATTEMPT_STATIC_SHELL) != 0
        // the tree named a page the bundle has (a URL the server decides, asked for that: `prefetch`): nothing more to ask;
        // a shell still needs a `prefetch={true}` link's own (iOS NNPrefetcher.run)
        if (attemptStatic && bundled(job.bundle, job.route, job.nextUrl, full)) return Result(route, null, 0, how + "bundle")
        var result: Pair<NNRoutePayload, Int>? = null
        var runtimeFrom = 0 // the depth the last runtime answer starts at
        // one static request per segment request key the segment cache does not serve yet (concurrently, as Next), the
        // route composed from the segments' responses (iOS twin)
        // closed params: the server decides which URLs exist, no pattern (finish drops it from the entry; iOS twin)
        val params = segmentParams(job.route, pattern.takeUnless { route.tree.hasClosedParams }, route, job.nextUrl)
        var staticBody: ByteArray? = null // a single response's bytes (its App Shell prefix)
        var fallback = false // a static answer was an ISR fallback
        var afterRetry = false // 16.5: the per-link runtime request waits for the fallback's retries
        /** `retry`: an ISR fallback's retry (below), past the cache; its segments are kept only when the answer is not one. */
        fun static(retry: Boolean = false): Pair<NNRoutePayload, Int>? {
            if (isCanceled(job)) return null
            val t = now()
            val mine = ArrayList<Pair<String, Segment>>()
            val keys = P.staticKeys(route.tree)
            fun own(k: String) = NNClientCache.ownParams(k, params, P::safeName)
            fun start(k: String) = Segment(own(k), job.bundle.key).also { it.used = clock.incrementAndGet(); synchronized(segments) { segments.getOrPut(k) { ArrayList() }.add(it) }; mine.add(k to it); how.add(if (retry) "retry $k" else "static $k") }
            // a Shell phase (a Partial Prefetching route's auto link) waits for another URL's request of the segment and
            // takes its App Shell (Next's shell entries have no params); its own request only when that has none for it
            val shellPhase = !retry && !full && route.tree.hints and P.SUBTREE_HAS_PARTIAL_PREFETCHING != 0 && "\u0000url" !in params
            val others = HashSet<Int>()
            val started = keys.mapIndexed { i, k ->
                synchronized(segments) {
                    (if (retry) null else segments[k]?.lastOrNull { it.serves(own(k), t, job.bundle.key) }?.also { it.used = clock.incrementAndGet(); how.add("cached $k") })
                        ?: (if (!shellPhase) null else segments[k]?.lastOrNull { it.done.count > 0 && it.deployment == job.bundle.key && "\u0000url" !in it.params }
                            ?: segments[k]?.lastOrNull { it.shellPart(own(k), t, job.bundle) != null })?.also { others.add(i) }
                        ?: start(k)
                }
            }
            if (mine.isEmpty()) sent(job) // (nothing to send: it waits for other jobs' answers)
            for ((k, seg) in mine.dropLast(1)) NNHttp.pool.execute { fetchSegment(job, origin, k, seg) }
            mine.lastOrNull()?.let { (k, seg) -> fetchSegment(job, origin, k, seg) }
            val parts = ArrayList<NNRoutePayload>()
            for ((i, seg) in started.withIndex()) {
                seg.done.await(30, java.util.concurrent.TimeUnit.SECONDS)
                if (i !in others) { seg.shown(job.bundle)?.let { parts.add(it) }; continue }
                val k = keys[i]
                val shellOf = if (seg.payload != null && seg.serves(own(k), now(), job.bundle.key)) seg.shown(job.bundle) else seg.shellPart(own(k), now(), job.bundle)?.first
                if (shellOf != null) { how.add("shell of $k"); parts.add(shellOf); continue }
                if (isCanceled(job)) return null
                val again = start(k)
                fetchSegment(job, origin, k, again)
                again.shown(job.bundle)?.let { parts.add(it) }
            }
            val got = if (parts.size < started.size) null else if (started.size == 1) parts[0] to started[0].bytes
                else Flight.compose(parts, keys)?.let { it to 0 } // (its bytes are its segments')
            if (retry) { // the fallback's segments give way to the rendered page's; a fallback again is dropped
                val rendered = got?.first?.isFallback == false
                synchronized(segments) { for ((k, s) in mine) segments[k]?.removeAll { if (rendered) it !== s && it.params == s.params else it === s } }
            } else if (got?.first?.isFallback == true) fallback = true
            if (got != null && started.size == 1 && others.isEmpty()) staticBody = started[0].body
            return got
        }
        val ppf = route.tree.hints and P.SUBTREE_HAS_PARTIAL_PREFETCHING != 0
        fun runtime(prefetch: String?, whole: Boolean = false, over: Pair<Base, NNRoutePayload>? = null): Pair<NNRoutePayload, Int>? {
            if (isCanceled(job)) return null
            // a runtime prefetch on a Partial Prefetching route asks from the first segment the page shown lacks (Base; iOS);
            // `over`: a prefetch of the URL in its place, the answer laid over it (the whole route's: depth 0)
            val base = if (whole) null else over?.first ?: job.base?.takeIf { ppf && (prefetch == "2" || prefetch == "3" || prefetch == "4") && P.onChildrenChain(route.tree, it.depth) }
            val tree = base?.let { P.routerStateTree(it.match, it.depth) } ?: P.wholeRouteStateTree
            how.add(when (prefetch) { "2" -> "runtime"; "3" -> "runtime-shell"; "4" -> "runtime-navigation"; "1" -> "loading-boundary"; else -> "full" } + (base?.let { " from ${it.depth}" } ?: ""))
            val got = content(get(job, origin, P.cacheBustingParam(prefetch, null, tree, job.nextUrl),
                listOfNotNull(prefetch?.let { "Next-Router-Prefetch" to it }, "Next-Router-State-Tree" to tree), started = true))
            runtimeFrom = 0
            if (base != null || ppf || route.rewritten || route.couldBeIntercepted) job.publicUntil = 0
            if (got == null || base == null) return got
            // the answer from that segment down: the entry starts there ([Entry.depth]), so that a navigation which brings
            // the layouts above it in asks for them (Next caches the segments the answer holds: the layouts' dynamic data
            // is the page's that shows it). A whole route's answer is one; one that starts elsewhere (a rewrite to other
            // segments): the whole route is asked instead (iOS)
            val p = got.first
            val top = NNRoutes.topDepth(p.tree)
            if (NNIntercepts.slotNode(p.tree, "children", base.depth) == null || top != null && top != base.depth) { how.add("not from ${base.depth}"); return runtime(prefetch, whole = true) }
            if (top == null) return got
            if (over != null) return NNRoutes.graft(p, over.second, base.depth, boundaries = false)?.let { it to got.second }
                ?: run { how.add("not from ${base.depth}"); runtime(prefetch, whole = true) }
            runtimeFrom = base.depth
            // the shown layouts' params are part of what it shows: another URL of the pattern shares it only with them
            p.varyParams = p.varyParams?.let { v -> v + base.match.page.segments.take(base.depth - 1).filter { it.startsWith("[") }
                .map { it.trim('[', ']').removePrefix("...") } }
            return got
        }
        // a static answer leaves the per-link prefetch nothing to add unless it says a runtime request returns more (`u`;
        // an ISR fallback says so unless `ensureStatic = "prefetch"` forbids runtime prefetches), or, without that
        // verdict, it is an ISR fallback. Next 16.5: the Prefetch stage reads `u` as of `a[1]`, the Navigation stage the
        // whole answer's (iOS twin)
        fun needsRuntime(p: NNRoutePayload): Boolean {
            if (p.isComplete) return false
            val u = p.needsRuntimeRequest ?: p.isFallback
            return if (rules165 && !navigation && !p.isFallback) u && p.prefetchNeedsRuntime != false else u
        }
        var shell: Shell? = null
        // another URL's per-link prefetch whose runtime answer read none of the params this URL differs in: its answer is
        // this URL's too, no request (Next writes a runtime prefetch's segments under their vary paths; iOS twin)
        if (ppf && full && sharedRun != null && pattern != null && !route.tree.hasClosedParams)
            sharedRun.payload?.let { return Result(route, it, sharedRun.bytes, how + "runtime of ${sharedRun.route}", null, sharedRun, depth = sharedRun.depth) }
        var runtimeVaries: Set<String>? = null
        var depth = 0 // `result`'s
        // another URL of the pattern holds an App Shell that read none of the params this URL differs in: it is this
        // URL's too (Next's vary paths), no request; a per-link prefetch still makes its own (iOS twin)
        val sharedShell = sharedFrom?.shell?.takeIf { ppf }
        var shared: Pair<NNRoutePayload, Int>? = null
        if (sharedShell != null) {
            shared = (sharedShell.payload ?: Flight.parse(sharedShell.prefix!!, job.bundle.moduleMap)) to sharedShell.bytes
            how.add("shell of ${sharedFrom.route}")
            if (!full) return Result(route, shared.first, shared.second, how, null, sharedFrom, depth = sharedShell.depth)
        }
        if (ppf) {
            // Next's scheduler on a Partial Prefetching route: the Shell phase (static when the hints allow, else a runtime
            // shell `3`), then for `prefetch={true}` the Speculative phase (a static attempt where the shell was a runtime
            // one and the hints allow, then `2` unless a static answer is all there is), as iOS
            val staticShellHint = route.tree.hints and P.SHOULD_ATTEMPT_STATIC_SHELL != 0
            val staticPrefetchHint = route.tree.hints and speculativeHint != 0
            result = if (staticShellHint && shared == null) static() else null
            val shellWasStatic = result != null
            if (result == null && shared == null && !(full && staticShellHint)) result = runtime("3")
            if (!shellWasStatic && result != null) depth = runtimeFrom
            result?.let { r -> // what other URLs of the pattern may share: a static response's part before its shell boundary, a runtime shell whole
                val boundary = if (shellWasStatic) r.first.shellBoundary else null
                val varies = if (shellWasStatic) r.first.shellVaryParams else r.first.varyParams
                val body = staticBody
                if (pattern != null && varies != null && (boundary == null || body != null)) {
                    shell = if (boundary == null) Shell(r.first, null, r.second, varies, depth) else Shell(null, body!!.copyOf(minOf(boundary, body.size)), minOf(boundary, body.size), varies)
                }
            }
            lastBody.set(null)
            // a complete App Shell (a runtime one without holes: `#`) is the whole page: nothing left to prefetch (iOS twin)
            val shellComplete = result?.first?.let { it.isComplete && it.isPartial != true && !it.isFallback } ?: false
            if (full && !shellComplete) {
                var speculative: Pair<NNRoutePayload, Int>? = null
                // the static bytes stand for the link's own prefetch only where its hint allows a static one
                var needs = if (shellWasStatic && staticPrefetchHint) result?.let { needsRuntime(it.first) } ?: true else true
                if (!shellWasStatic && staticPrefetchHint) {
                    static()?.let { speculative = it; depth = 0; needs = needsRuntime(it.first) }
                }
                // 16.5: after an ISR fallback the retries come first (Next's pending revalidation entries block the
                // runtime batch); the runtime request follows them ([retryFallback]'s `then`)
                if (needs && rules165 && fallback) { needs = false; afterRetry = true }
                if (needs) runtime(if (navigation) "4" else "2")?.let { speculative = it; depth = runtimeFrom; runtimeVaries = it.first.varyParams.takeIf { _ -> !it.first.isFallback } }
                speculative?.let { result = it } ?: run { if (result == null) { result = shared; depth = sharedShell?.depth ?: 0 } }
            }
        } else {
            // (a `prefetch={true}` link here is Next's Full strategy, one dynamic request: static requests are an auto
            // link's, as Next attempts them only on Partial Prefetching routes; iOS twin)
            // (what a navigation, or the launch, cached of another URL of the pattern that agrees in the params it read:
            // Next's static walk finds those segments under their vary paths, the request tree starting where theirs did; iOS)
            if (attemptStatic && !full && sharedNav != null) return Result(route, sharedNav.payload, sharedNav.bytes, how, null, sharedNav)
            if (attemptStatic && !full) result = static()
            // a `prefetch={true}` link to a URL an auto link prefetched to its loading boundary asks from the first segment
            // that answer lacks and lays its answer over it (Next's pingRouteTreeAndIncludeDynamicData: no `refetch` marker
            // on a segment its cache holds; the server leaves out the layouts: force-stale; iOS twin)
            val prior = job.prior
            val match = if (full && prior != null) NNRoutes.of(job.bundle.manifest).match(job.route) else null
            if (prior != null && match != null) NNRoutes.refetchDepth(prior, 1, match.page.segments.size + 1)?.takeIf { P.onChildrenChain(route.tree, it) }
                ?.let { from -> result = runtime(null, over = Base(match, from) to prior) }
            // without Partial Prefetching on the route (Next's scheduler: no SubtreeHasPartialPrefetching hint) a link
            // prefetches to its loading boundary (`1`) and `prefetch={true}` the whole page (no prefetch header): a
            // server without runtime prefetching answers `2` / `3` with nothing (commerce G15), as iOS
            if (result == null) result = runtime(if (full) null else "1")
        }
        if (fallback) retryFallback(job, gen, { static(retry = true) }, if (!afterRetry) null else { rendered ->
            // Next 16.5: the per-link prefetch's runtime request, once the retries gave up or the page they got still
            // needs one (es-prefetch's does not; iOS)
            if (rendered != null && !needsRuntime(rendered)) null else runtime(if (navigation) "4" else "2")?.let { it to runtimeFrom }
        })
        return Result(route, result?.first, result?.second ?: 0, how, shell, runtimeVaries = runtimeVaries, depth = depth)
    }

    /** `block` on main after `seconds` on the clock the cache reads ([now]): a test script's fixed clock moves only with
     *  its steps, as Next's timers run on Playwright's fake clock (prefetch-fallback-retry). iOS NNPrefetcher.sleep. */
    private fun afterClock(seconds: Double, block: () -> Unit) {
        val start = NNClientCache.testNow ?: return run { main.postDelayed({ block() }, (seconds * 1000).toLong()) }
        main.postDelayed(object : Runnable {
            override fun run() { val t = NNClientCache.testNow; if (t != null && t < start + seconds) main.postDelayed(this, 50) else block() }
        }, 50)
    }

    /** An ISR fallback (the param was not prerendered): the same static request again every 2 s, up to 3 times, until
     *  the server has rendered the page (Next's retryUpgradeableFallbackPrefetch); the rendered segments replace the
     *  fallback's, and the link's entry when it holds the fallback (not a runtime prefetch's page). Its link leaving the
     *  viewport (a navigation, an unmount) stops it, as Next's task.isCanceled check. iOS twin. */
    private fun retryFallback(job: Job, gen: Int, request: () -> Pair<NNRoutePayload, Int>?,
                              then: ((NNRoutePayload?) -> Pair<Pair<NNRoutePayload, Int>, Int>?)? = null) {
        main.post { retrying.add(job) } // (before finish takes the job out of `active`: posted after this)
        /** 16.5's runtime request after the retries (`then`, a pool thread): the rendered page, or null when they gave up. */
        fun after(rendered: NNRoutePayload?) {
            val then = then ?: return
            if (gen != generation || job.canceled) return
            NNHttp.pool.execute {
                val got = try { then(rendered) } catch (e: Exception) { null } finally { forgetLast() }
                main.post {
                    val (r, depth) = got ?: return@post
                    if (gen != generation) return@post
                    val e = entries.values.firstOrNull { it.route == job.route && it.kind.isFull } ?: return@post
                    e.payload = r.first
                    e.bytes = r.second
                    e.depth = depth
                    e.expires = now() + (NNClientCache.prefetchStaleTime(r.first.staleTime, NNClientCache.configured(job.bundle.manifest, "static")) * 1000).toLong()
                    e.runtimeVaries = if (e.pattern == null || r.first.isFallback) null else r.first.varyParams
                }
            }
        }
        fun attempt(n: Int) {
            afterClock(2.0) {
                if (gen != generation || job.canceled) { retrying.remove(job); return@afterClock }
                NNHttp.pool.execute {
                    val got = try { request() } catch (e: Exception) { null } finally { forgetLast() }
                    main.post {
                        if (got == null || got.first.isFallback) { if (n < 2) attempt(n + 1) else { retrying.remove(job); after(null) }; return@post }
                        retrying.remove(job)
                        after(got.first)
                        val e = entries.values.firstOrNull { it.route == job.route && it.payload?.isFallback == true } ?: return@post
                        e.payload = got.first
                        e.bytes = got.second
                        e.depth = 0
                        e.expires = now() + (NNClientCache.prefetchStaleTime(got.first.staleTime, NNClientCache.configured(job.bundle.manifest, "static")) * 1000).toLong()
                    }
                }
            }
        }
        attempt(0)
    }

    /** Fetches one segment's static response into `seg` (any thread). */
    private fun fetchSegment(job: Job, origin: String, k: String, seg: Segment) {
        try {
            val header = if (k.endsWith("/_head")) "/_head" else k
            val res = get(job, origin, P.cacheBustingParam("1", header, null, job.nextUrl),
                listOf("Next-Router-Prefetch" to "1", "Next-Router-Segment-Prefetch" to header))
            val r = if (header == "/_head") res?.let { it.first to it.second } else content(res) // (the head's response has no segment tree)
            if (r != null) {
                seg.body = if (r.first.shellBoundary != null) lastBody.get() else null
                seg.bytes = r.second
                seg.varies = r.first.varyParams
                seg.payload = r.first
                seg.expires = now() + (NNClientCache.prefetchStaleTime(r.first.staleTime, NNClientCache.configured(job.bundle.manifest, "static")) * 1000).toLong()
            } else seg.expires = now() + BACKOFF_MS
        } catch (e: Exception) {
            Log.w(TAG, "prefetch of $k for ${job.route} failed: ${e.message ?: e}")
            seg.expires = now() + BACKOFF_MS
        } finally {
            forgetLast()
            seg.done.countDown()
        }
    }

    /** The body and the rewrite header of the last response [get] read on this thread (the shell's bytes, the route
     *  tree's rewrite): network pool threads, one job at a time each. */
    private val lastBody = ThreadLocal<ByteArray?>()
    private val lastRewritten = ThreadLocal<Boolean?>()
    private val lastRendered = ThreadLocal<String?>()

    /** A request's work on this thread is over: the pool thread keeps no response (one body per network thread stayed
     *  until the thread's next prefetch or its idle end; the pool serves fetch() and route requests too). */
    private fun forgetLast() { lastBody.remove(); lastRewritten.remove(); lastRendered.remove() }

    /** A content response: one with a tree to show. */
    private fun content(r: Triple<NNRoutePayload, Int, Boolean>?): Pair<NNRoutePayload, Int>? = r?.takeIf { it.first.tree.isNotEmpty() }?.let { it.first to it.second }

    /** One prefetch request (read whole; redirects are not followed, as the browser drops such prefetches), parsed: null
     *  unless it is a 200 Flight response with a tree. The payload, its size and whether it varies on `Next-Url`.
     *  `started`: its job's entry is told when the response's headers come ([started]). */
    private fun get(job: Job, origin: String, hash: String, headers: List<Pair<String, String>>, started: Boolean = false,
                    ordered: Boolean = true): Triple<NNRoutePayload, Int, Boolean>? {
        synchronized(bandwidth) {
            val until = SystemClock.uptimeMillis() + ORDER_WAIT_MS
            while (true) {
                // a Server Action in flight, or Next's cooldown after one that revalidated: no request (any priority)
                val held = actionHold.waitMs()
                if (held != 0L) { bandwidth.wait(if (held > 0) held else 1000); continue }
                val ahead = ordered && job.turn != 0 && turns.isNotEmpty() && turns.first() < job.turn
                val left = until - SystemClock.uptimeMillis()
                if (inFlight < (if (job.urgent) 12 else MAX_CONCURRENT) && (!ahead || left <= 0)) break
                if (ahead && left > 0) bandwidth.wait(left) else bandwidth.wait()
            }
            inFlight++
        }
        try { return request(job, origin, hash, headers, started, ordered) } finally { synchronized(bandwidth) { inFlight--; bandwidth.notifyAll() } }
    }

    /** Server Actions hold every prefetch request (a job's first and its later ones, any priority, as Next's
     *  hasNetworkBandwidth) while they run and Next's 300 ms after one that revalidated (nav/NNActionHold). The request
     *  of an action is registered before it is sent, so no prefetch sent after it carries cookies from before its
     *  answer. Any thread; [bandwidth]'s lock. */
    private val actionHold = dev.nextnative.nav.NNActionHold { SystemClock.uptimeMillis() }
    fun actionStarted() = synchronized(bandwidth) { actionHold.started() }
    fun actionSettled(revalidated: Boolean) = synchronized(bandwidth) { actionHold.settled(revalidated); bandwidth.notifyAll() }

    /** `job` started: it has its turn ([turns]). */
    private fun hold(job: Job) { if (job.turn != 0) synchronized(bandwidth) { turns.add(job.turn) } }
    /** `job` sent a request past its route tree (its connection is open: the next job's starts after it, though the two
     *  writes can still swap), or has nothing to send ([turns]). */
    private fun sent(job: Job) = synchronized(bandwidth) { if (turns.remove(job.turn)) bandwidth.notifyAll() }

    private fun request(job: Job, origin: String, hash: String, headers: List<Pair<String, String>>, started: Boolean,
                        ordered: Boolean): Triple<NNRoutePayload, Int, Boolean>? {
        NNHttp.cookies // the shared cookie store (CookieHandler) is installed
        val url = NNHttp.resolve(origin, dev.nextnative.nav.NNBasePath.server(job.route + (if (job.route.contains('?')) "&" else "?") + "_rsc=" + hash))
        val c = NNHttp.open(url)
        try {
            c.instanceFollowRedirects = false
            c.useCaches = false
            c.connectTimeout = 15_000
            c.readTimeout = 15_000 // a tap waits only for a response not started yet, then requests the page (iOS NNPrefetcher.get)
            // through a page script's window.fetch first, as Next's router prefetches with it in Chrome (js/NNPageFetch)
            val (all, page) = dev.nextnative.js.NNPageFetch.decorate("GET", url, listOf("RSC" to "1", "Next-Url" to job.nextUrl) + headers + NNRuntime.serverHeaders)
            for ((k, v) in all) c.setRequestProperty(k, v)
            val sentAt = if (started) System.currentTimeMillis() else 0
            val code = try {
                try { c.connect() } finally { if (ordered) sent(job) } // (the request itself is written by responseCode, right after)
                c.responseCode.also { dev.nextnative.js.NNPageFetch.answered(page, it, url, NNHttp.headerList(c)) }
            } catch (e: Exception) { dev.nextnative.js.NNPageFetch.answered(page, 0, url, emptyList()); throw e }
            if ((code == 307 || code == 308) && headers.any { it.first == "Next-Router-Segment-Prefetch" && it.second == "/_tree" } &&
                c.getHeaderField("Set-Cookie") == null && c.getHeaderField("Cache-Control") == null && c.getHeaderField("Vary") == null) {
                job.redirect = c.getHeaderField("Location")
            }
            // it streams: its body still incomplete 100 ms after its headers (one that comes whole, as a held one
            // router-act fulfils, is not a stream: a navigation waits for it; iOS NNPrefetchRequest)
            val whole = java.util.concurrent.atomic.AtomicBoolean(false)
            if (started) job.entry?.let { e -> main.postDelayed({ if (!whole.get()) started(e) }, 100) }
            if (code != 200 || c.contentType?.contains("text/x-component") != true) return null
            val body = c.inputStream.use { NNHttp.read(it) } // an exact-size copy: what the entry keeps
            whole.set(true)
            lastBody.set(body)
            lastRewritten.set(c.getHeaderField("x-nextjs-rewritten-path") != null || c.getHeaderField("x-nextjs-rewritten-query") != null)
            lastRendered.set(NNClientCache.renderedURL(job.route, c.getHeaderField("x-nextjs-rewritten-path")?.let { dev.nextnative.nav.NNBasePath.routeIfBelow(it) },
                c.getHeaderField("x-nextjs-rewritten-query")))
            // the app's proxy rewrote the URL: the route table learns it before a navigation shows this answer, so
            // next/navigation reports the rendered page's params from the first frame (iOS NNPrefetcher.get)
            c.getHeaderField("x-nextjs-rewritten-path")?.let { dev.nextnative.nav.NNBasePath.routeIfBelow(it) }
                ?.takeIf { !dev.nextnative.nav.NNIntercepts.isInterceptionPath(it) }
                ?.let { NNRoutes.of(job.bundle.manifest).learnProxyRewrite(job.route.substringBefore('?'), it.substringBefore('?')) }
            val payload = Flight.parse(dev.nextnative.flight.FlightDataBytes(body), job.bundle.moduleMap, varyParams = true)
            if (payload.staleTime == null) payload.staleTime = NNClientCache.headerStaleTime(c.getHeaderField("x-nextjs-stale-time"))
            // another deployment's payload is never kept for a navigation to show (SPEC §15.1)
            if (NNDeployments.other(c.getHeaderField("x-nextjs-deployment-id"), payload, NNDeployments.running(job.bundle)) != null) return null
            val vary = c.getHeaderField("Vary")?.lowercase() ?: ""
            if (started) job.publicUntil = if (payload.kind == NNRoutePayload.Kind.INITIAL && lastRewritten.get() != true)
                NNLaunchCache.sharedUntil(code, NNHttp.headerList(c), sentAt, prefetch = true) ?: 0 else 0
            return Triple(payload, body.size, vary.contains("next-url"))
        } finally {
            c.disconnect()
        }
    }
}

// Next's client router cache (Next 16.4 segment-cache/bfcache.ts, render-tree.ts; next.config `staleTimes`, cacheLife's
// `stale`; SPEC §4.1), the twin of ios/Runtime/Navigation/NNClientCache.swift. Pure (tests/kotlin/RoutesTests.kt).
//
// * A page a navigation loaded is reused by later navigations to its URL, without a request, for
//   `staleTimes.dynamic` seconds from the request (Next's default 0: never), or the page's own
//   `unstable_dynamicStaleTime` (the response's `d`, authoritative when present). Back shows what the stack kept at any
//   age (the native stacks keep their pages, as the browser's BFCache read ignores staleness).
// * A prefetch is kept for its response's staleTime (`s`, cacheLife's `stale`), else the `x-nextjs-stale-time` header,
//   else `staleTimes.static` (default 300 s); at least 30 s either way (getStaleTimeMs).
// * Server Actions that revalidate or refresh (`x-action-revalidated`), router.refresh() and a server edit in dev (HMR
//   refresh) clear the whole cache (invalidateBfCache), as a switch to another deployment does.
// * No prefetch request starts while a Server Action is in flight, nor for 300 ms after one that revalidated settled
//   (NNActionHold; iOS twin).

package dev.nextnative.nav

import dev.nextnative.model.NNRoutePayload

class NNClientCache {
    /** A page's response (Android shows whole routes), reusable until `staleAt` (seconds, the caller's clock). */
    class Visit(val payload: NNRoutePayload, val staleAt: Double)

    private val visits = HashMap<String, Visit>()

    /** A complete response for `route`, requested at `requestedAt`: kept while its dynamic stale time (`d`, else
     *  `staleTimes.dynamic`: the manifest's, null 0) runs. Any thread. */
    @Synchronized fun store(route: String, payload: NNRoutePayload, requestedAt: Double, now: Double, dynamic: Double?) {
        val seconds = payload.dynamicStaleTime ?: dynamic ?: 0.0
        if (seconds <= 0 || !payload.isComplete || payload.isPartial == true || payload.isFallback || requestedAt + seconds <= now) {
            visits.remove(route)
            return
        }
        visits.entries.removeAll { it.value.staleAt <= now }
        if (visits.size >= MAX_VISITS) visits.entries.minByOrNull { it.value.staleAt }?.let { visits.remove(it.key) }
        visits[route] = Visit(payload, requestedAt + seconds)
    }

    /** The fresh response a navigation to `route` shows instead of asking the server, if any. Any thread. */
    @Synchronized fun visit(route: String, now: Double): Visit? {
        val v = visits[route] ?: return null
        if (now >= v.staleAt) { visits.remove(route); return null }
        return v
    }

    private val loadings = HashMap<String, Pair<NNRoutePayload, String?>>()

    /** Per route pattern (the route table's `page`), the loading state the last page of it a navigation showed has, cut
     *  at its route's `sharedLoading` depth (NNRoutes.loadingState), with the deployment that rendered it: every other URL
     *  of the route shows it at once while its own request runs (NNNavigator.loadingState). Its layouts carry
     *  server-rendered data (the signed-in user a layout shows), so [clear] (invalidate: an action that revalidates,
     *  router.refresh(), another deployment) drops them with the visits, as Next drops its cache; another deployment's is
     *  never shown. iOS twin. Any thread. */
    @Synchronized fun keepLoadingState(page: String, payload: NNRoutePayload, deployment: String?) { loadings[page] = payload to deployment }
    @Synchronized fun loadingState(page: String, deployment: String?): NNRoutePayload? =
        loadings[page]?.takeIf { it.second == deployment }?.first

    @Synchronized fun clear() { visits.clear(); loadings.clear() }
    @Synchronized fun isEmpty(): Boolean = visits.isEmpty()

    companion object {
        /** One local route-tree redirect. Match NNClientCache.prefetchRedirect on iOS. */
        fun prefetchRedirect(location: String, route: String, table: NNRoutes, base: String): String? {
            if (!location.startsWith('/') || '#' in location || '\\' in location || location.any { it <= ' ' || it.code == 127 }) return null
            val target = NNBasePath.route(location, base) ?: return null
            val path = target.substringBefore('?')
            // Match both paths as the prefetch requests send them, even when Location omits the slash.
            val trailingSlash = NNBasePath.trailingSlash
            if (!table.serverDecides(NNBasePath.server(route.substringBefore('?'), base, trailingSlash), unknown = false) ||
                table.match(route) != null || table.match(target) == null || table.redirect(target) != null ||
                table.serverDecides(NNBasePath.server(path, base, trailingSlash)) || NNLinkRules.normalized(path) != path ||
                target.substringAfter('?', "").split('&').any { NNPrefetchProtocol.decodeURIComponent(it.substringBefore('=')) == "_rsc" }) return null
            return target
        }

        /** A test script's fixed clock (seconds, uptime's: NNTestScript `clock`, Playwright's page.clock in
         *), null otherwise; NNNavigator.clock and NNPrefetch read it. */
        @Volatile @JvmStatic var testNow: Double? = null

        /** Next's bfcache shares the segment cache's LRU; a count here (expired entries go first). */
        const val MAX_VISITS = 50

        /** `staleTimes.static` (the manifest's; null: 300 s) as Next's client uses it (STATIC_STALETIME_MS): ≥ 30 s. */
        fun staticStaleTime(configured: Double?): Double = maxOf(configured ?: 300.0, 30.0)

        /** How long a prefetch response is kept: its staleTime (`s`, else its `x-nextjs-stale-time`: NNPrefetch.get), else
         *  the static stale time; at least 30 s. */
        fun prefetchStaleTime(staleTime: Double?, static: Double?): Double = staleTime?.let { maxOf(it, 30.0) } ?: staticStaleTime(static)

        /** Whether a static segment response fetched for a URL with `params` serves a URL with `url`'s (NNPrefetch's segment
         *  cache: the route pattern's params, `"\u0000url" to route` for a URL without one): equal params always; else, once
         *  the response said which params it read (`varies`), agreement on each of them, a value on both sides (a rewritten
         *  or intercepted URL knows no param: it shares only what read none). iOS twin. */
        fun segmentServes(params: Map<String, String>, url: Map<String, String>, varies: Set<String>?): Boolean =
            url == params || varies?.all { name -> url[name]?.let { it == params[name] } == true } == true

        /** The params the response of static segment request `key` may depend on, known before it comes (Next's vary
         *  paths, vary-path.ts getSegmentVaryPathForRequest): those of the key's own dynamic segments (a layout never
         *  reads a param below it) and never the query (a static response has none); a URL without a pattern
         *  (`\u0000url`) and the current page of an interception route (`\u0000next`) stay. So two routes ask for a layout
         *  they share once, also while its request is on the way. iOS twin. */
        fun ownParams(key: String, params: Map<String, String>, name: (String) -> String): Map<String, String> {
            val own = key.split('/').filter { it.startsWith("$") }.map { it.drop(1).substringAfter('$') }.toSet()
            return params.filterKeys { it.startsWith("\u0000") || name(it) in own }
        }

        /** The URL the server rendered for `route` when the app's proxy rewrote it: `x-nextjs-rewritten-path` (else the
         *  URL's path) with `x-nextjs-rewritten-query` (else the URL's query); null without either header. Next keys a full
         *  prefetch by it, so two URLs rewritten to one page and query share one answer. iOS twin. */
        fun renderedURL(route: String, rewrittenPath: String?, rewrittenQuery: String?): String? {
            if (rewrittenPath == null && rewrittenQuery == null) return null
            val query = rewrittenQuery ?: route.substringAfter('?', "")
            return (rewrittenPath ?: route.substringBefore('?')) + (if (query.isEmpty()) "" else "?$query")
        }

        /** Whether a route tree that another URL (`taughtBy`: its path) of `route`'s pattern taught stands in for `route`'s
         *  (Next's optimistic routes): always, unless next.config sets `experimental.optimisticRouting: false`; then only
         *  for a navigation to another search of the same path (Next's deprecated search-params prediction), never for a
         *  prefetch, which asks for the URL's own `/_tree`. iOS twin. */
        fun predicts(optimisticRouting: Boolean, taughtBy: String?, route: String, prefetch: Boolean): Boolean =
            optimisticRouting || !prefetch && taughtBy == route.substringBefore('?')

        /** `x-nextjs-stale-time` (Next's getStaleAtFromHeader: parseInt), null when absent or not a number. */
        fun headerStaleTime(value: String?): Double? = value?.trim()?.toIntOrNull()?.toDouble()

        /** The manifest's `staleTimes` member (`dynamic`, `static`), null when unset. */
        fun configured(manifest: Map<String, Any?>, member: String): Double? =
            ((manifest["staleTimes"] as? Map<*, *>)?.get(member) as? Number)?.toDouble()
    }
}

/** When prefetch requests may start around Server Actions: Next's revalidation cooldown (segment-cache/scheduler.ts:
 *  no prefetch request for REVALIDATION_COOLDOWN_MS = 300 after an action that revalidated, its cookies too, restarted by
 *  each such action), and none while an action is in flight. Next's client applies an action's answer in a few ms and
 *  the next action of a chain (`await a(); await b()`) starts at once, so its cooldown covers the chain; native renders
 *  the action's tree before the call settles (hundreds of ms on a phone), and the links the re-render shows would
 *  prefetch in between, as would the later requests of a prefetch begun before. Such a request carries the cookies
 *  from before the next action, and a proxy that echoes a cookie on every answer (`Set-Cookie: lang=en`) undoes that
 *  action's when it answers last: Vela's EAPdemo login set `lang=pt` and the Home came up English
 *. `now` in ms; the caller locks (app/NNPrefetch's bandwidth lock). iOS:
 *  NNActionHold in NNClientCache.swift. */
class NNActionHold(private val now: () -> Long) {
    private var pending = 0
    private var startedAt = 0L
    private var until = 0L

    fun started() { pending++; startedAt = now() }

    fun settled(revalidated: Boolean) {
        if (pending > 0) pending--
        if (revalidated) until = now() + COOLDOWN_MS
    }

    /** 0: prefetch requests may start; > 0: the ms the cooldown still runs; -1: an action is in flight (its settle lets
     *  them go). A call that never settled holds them MAX_HOLD_MS at most. */
    fun waitMs(): Long {
        val t = now()
        if (pending > 0 && t - startedAt < MAX_HOLD_MS) return -1
        return maxOf(0L, until - t)
    }

    companion object {
        const val COOLDOWN_MS = 300L
        const val MAX_HOLD_MS = 30_000L
    }
}

/** Next 16.5 attemptToFulfillDynamicSegmentFromBFCache (iOS NNFullPrefetch).
 *  Only legacy full prefetch can promote the last navigation, using the static deadline. */
class NNFullPrefetch<T> {
    private class Last<T>(val route: String, val depth: Int, val expires: Double, val value: T)
    private var last: Last<T>? = null

    fun remember(route: String, depth: Int, requestedAt: Double, lifetime: Double, value: T) {
        last = Last(route, depth, requestedAt + lifetime, value)
    }

    fun take(route: String, now: Double, reach: () -> Int): Pair<T, Double>? {
        val v = last ?: return null
        if (now >= v.expires) { clear(); return null }
        if (v.route != route || v.depth != 0 && v.depth > reach()) return null
        clear()
        return v.value to v.expires
    }

    fun clear() { last = null }
}

// Next's client router cache (Next 16.4 segment-cache/bfcache.ts, render-tree.ts; next.config `staleTimes`, cacheLife's
// `stale`; SPEC §4.1), the rules both routers apply (Android nav/NNClientCache.kt). Foundation only: ios/Tests/Routing
// runs it.
//
// * A page a navigation loaded is reused by later navigations to its URL, without a request, for
//   `staleTimes.dynamic` seconds from the request (Next's default 0: never), or the page's own
//   `unstable_dynamicStaleTime` (the response's `d`, authoritative when present). Back and forward show what the stack
//   kept at any age (the native stacks keep their pages, as the browser's BFCache read ignores staleness).
// * A prefetch is kept for its response's staleTime (`s`, cacheLife's `stale`), else the `x-nextjs-stale-time` header,
//   else `staleTimes.static` (default 300 s); at least 30 s either way (getStaleTimeMs).
// * Server Actions that revalidate or refresh (`x-action-revalidated`), router.refresh() and a server edit in dev (HMR
//   refresh) clear the whole cache (invalidateBfCache), as a switch to another deployment does.
// * No prefetch request starts while a Server Action is in flight, nor for 300 ms after one that revalidated settled
//   (NNActionHold; Android twin).

import Foundation

final class NNClientCache {
    /// A page's response, reusable until `staleAt` (CACurrentMediaTime's clock). `depth`: the segment it starts at (a
    /// navigation response holds the entry's segment and below; 0 the whole route).
    struct Visit {
        let payload: NNRoutePayload
        let bytes: FlightPayloadBytes?
        let depth: Int
        let staleAt: Double
    }

    private var visits: [String: Visit] = [:]
    /// A test script's fixed clock (NNTestScript `clock`: Playwright's page.clock), nil otherwise.
    nonisolated(unsafe) static var testNow: Double?
    /// The clock staleness is read on: `real` (CACurrentMediaTime) unless a test script fixed it.
    static func now(_ real: @autoclosure () -> Double) -> Double { testNow ?? real() }
    /// Next's bfcache shares the segment cache's LRU; a count here (expired entries go first).
    static let maxVisits = 50

    /// `staleTimes.static` (the manifest's; nil: 300 s) as Next's client uses it (STATIC_STALETIME_MS): at least 30 s.
    static func staticStaleTime(_ configured: Double?) -> Double { max(configured ?? 300, 30) }

    /// How long a prefetch response is kept: its staleTime (`s`, else its `x-nextjs-stale-time`: NNPrefetcher.get), else
    /// the static stale time; at least 30 s.
    static func prefetchStaleTime(_ staleTime: Double?, static configured: Double?) -> Double {
        staleTime.map { max($0, 30) } ?? staticStaleTime(configured)
    }

    /// Whether a static segment response fetched for a URL with `params` serves a URL with `url`'s (NNPrefetcher's segment
    /// cache: the route pattern's params, `["\u{0}url": route]` for a URL without one): equal params always; else, once
    /// the response said which params it read (`varies`), agreement on each of them, a value on both sides (a rewritten
    /// or intercepted URL knows no param: it shares only what read none).
    static func segmentServes(_ params: [String: String], url: [String: String], varies: Set<String>?) -> Bool {
        if url == params { return true }
        return varies?.allSatisfy { name in url[name].map { $0 == params[name] } ?? false } ?? false
    }

    /// The params the response of static segment request `key` may depend on, known before it comes (Next's vary paths,
    /// vary-path.ts getSegmentVaryPathForRequest): those of the key's own dynamic segments (a layout never reads a param
    /// below it) and never the query (a static response has none); a URL without a pattern (`\u{0}url`) and the current
    /// page of an interception route (`\u{0}next`) stay. So two routes ask for a layout they share once, also while its
    /// request is on the way. Android twin.
    static func ownParams(_ key: String, _ params: [String: String], name: (String) -> String) -> [String: String] {
        let own = Set(key.split(separator: "/").compactMap { $0.hasPrefix("$") ? $0.split(separator: "$", maxSplits: 1).last.map(String.init) : nil })
        return params.filter { $0.key.hasPrefix("\u{0}") || own.contains(name($0.key)) }
    }

    /// One local route-tree redirect. Never resolve a Location against another host, carry a transport
    /// query into history, or change the URL by normalizing it across a basePath boundary.
    static func prefetchRedirect(_ location: String, from route: String, table: NNRouteTable, base: String) -> String? {
        guard location.hasPrefix("/"), !location.contains("#"), !location.contains("\\"),
              !location.utf8.contains(where: { $0 <= 32 || $0 == 127 }),
              let target = NNBasePath.route(location, base: base) else { return nil }
        let parts = NNRouteTable.split(target)
        // Match both paths as the prefetch requests send them, even when Location omits the slash.
        let trailingSlash = NNBasePath.app.trailingSlash
        // Only a proxy-only source and a concrete, independently routable destination. A
        // destination cannot itself be a source, even if its response redirects again.
        guard table.serverDecides(NNBasePath.server(NNRouteTable.split(route).path, base: base, trailingSlash: trailingSlash), unknown: false),
              table.match(route) == nil, table.match(target) != nil, table.redirect(target) == nil,
              !table.serverDecides(NNBasePath.server(parts.path, base: base, trailingSlash: trailingSlash)),
              NNLinkRules.normalized(parts.path) == parts.path,
              parts.query?.split(separator: "&").contains(where: { $0.prefix(while: { $0 != "=" }).removingPercentEncoding == "_rsc" }) != true else { return nil }
        return target
    }

    /// The URL the server rendered for `route` when the app's proxy rewrote it: `x-nextjs-rewritten-path` (else the URL's
    /// path) with `x-nextjs-rewritten-query` (else the URL's query); nil without either header. Next keys a full prefetch
    /// by it (getRenderedPathname / getRenderedSearch), so two URLs rewritten to one page and query share one answer.
    static func renderedURL(_ route: String, rewrittenPath: String?, rewrittenQuery: String?) -> String? {
        guard rewrittenPath != nil || rewrittenQuery != nil else { return nil }
        let q = route.firstIndex(of: "?")
        let query = rewrittenQuery ?? q.map { String(route[route.index(after: $0)...]) } ?? ""
        return (rewrittenPath ?? String(route[..<(q ?? route.endIndex)])) + (query.isEmpty ? "" : "?" + query)
    }

    /// Whether a route tree that another URL (`taughtBy`: its path) of `route`'s pattern taught stands in for `route`'s
    /// (Next's optimistic routes): always, unless next.config sets `experimental.optimisticRouting: false`; then only for a
    /// navigation to another search of the same path (Next's deprecated search-params prediction, app-router-state.ts),
    /// never for a prefetch, which asks for the URL's own `/_tree` (Next keys route trees by the whole URL).
    static func predicts(optimisticRouting: Bool, taughtBy: String?, route: String, prefetch: Bool) -> Bool {
        optimisticRouting || !prefetch && taughtBy == NNRouteTable.split(route).path
    }

    /// `x-nextjs-stale-time` (Next's getStaleAtFromHeader: parseInt), nil when absent or not a number.
    static func headerStaleTime(_ value: String?) -> Double? {
        value.flatMap { Int($0.trimmingCharacters(in: .whitespaces)) }.map(Double.init)
    }

    /// A complete response for `route` from `depth` down, requested at `requestedAt`: kept while its dynamic stale time
    /// (`d`, else `staleTimes.dynamic`: the manifest's, nil 0) runs.
    func store(_ route: String, _ payload: NNRoutePayload, bytes: FlightPayloadBytes?, depth: Int, requestedAt: Double, now: Double,
               dynamic configured: Double?) {
        let seconds = payload.dynamicStaleTime ?? configured ?? 0
        guard seconds > 0, payload.isComplete, payload.isPartial != true, !payload.isFallback, requestedAt + seconds > now else {
            visits[route] = nil
            return
        }
        visits = visits.filter { $0.value.staleAt > now }
        if visits.count >= Self.maxVisits, let oldest = visits.min(by: { $0.value.staleAt < $1.value.staleAt })?.key { visits[oldest] = nil }
        visits[route] = Visit(payload: payload, bytes: bytes, depth: depth, staleAt: requestedAt + seconds)
    }

    /// The fresh response a navigation to `route` shows instead of asking the server, if any.
    func visit(_ route: String, now: Double) -> Visit? {
        guard let v = visits[route] else { return nil }
        guard now < v.staleAt else { visits[route] = nil; return nil }
        return v
    }

    /// Per route pattern (the route table's `page`), the loading state the last page of it a navigation showed has, cut
    /// at its route's `sharedLoading` depth (NNSegments.loadingState), with the deployment that rendered it: every other
    /// URL of the route shows it at once while its own request runs (NNRouter.load), not the generic spinner. Its layouts
    /// carry server-rendered data (the signed-in user a layout shows), so `clear()` (invalidate: an action that revalidates,
    /// router.refresh(), another deployment) drops them with the visits, as Next drops its cache; another deployment's is
    /// never shown.
    private var loadings: [String: (payload: NNRoutePayload, deployment: String?)] = [:]
    func keepLoadingState(_ page: String, _ payload: NNRoutePayload, deployment: String?) { loadings[page] = (payload, deployment) }
    func loadingState(_ page: String, deployment: String?) -> NNRoutePayload? {
        loadings[page].flatMap { $0.deployment == deployment ? $0.payload : nil }
    }

    func clear() { visits = [:]; loadings = [:] }
    var isEmpty: Bool { visits.isEmpty }

    /// Whether `payload`, what an entry showed, is what a history traversal to that entry (forward) shows again without a
    /// request at `depth`: Next's traversal reads its back/forward cache whatever the data's age (restore-reducer,
    /// bfcache.ts readFromBFCache), unlike a navigation (`visit`: staleTimes.dynamic); only data that came whole (no
    /// fallback shell, nothing pending at the entry's segment). NNRouter.forward; Android: a segment entry's
    /// NNScreen.heldPayloads (NNNavigator.holdShown).
    static func traversalServes(_ payload: NNRoutePayload, depth: Int, slot: String = "children") -> Bool {
        guard !payload.isFallback, payload.isPartial != true else { return false }
        guard depth > 0 else { return payload.isComplete }
        return NNSegments.content(payload, depth: depth, slot: slot).map { NNSegments.pendingCount($0) == 0 } ?? false
    }
}

/// When prefetch requests may start around Server Actions: Next's revalidation cooldown (segment-cache/scheduler.ts: no
/// prefetch request for REVALIDATION_COOLDOWN_MS = 300 after an action that revalidated, its cookies too, restarted by
/// each such action), and none while an action is in flight. Next's client applies an action's answer in a few ms and
/// the next action of a chain (`await a(); await b()`) starts at once, so its cooldown covers the chain; native renders
/// the action's tree before the call settles, and the links the re-render shows would prefetch in between, as would the
/// later requests of a prefetch begun before. Such a request carries the cookies from before the next action, and a proxy that echoes a cookie on every answer
/// (`Set-Cookie: lang=en`) undoes that action's when it answers last: Vela's EAPdemo login set `lang=pt` and the Home
/// came up English. `now` in seconds. Android: NNActionHold in nav/NNClientCache.kt.
struct NNActionHold {
    static let cooldown: Double = 0.3
    static let maxHold: Double = 30
    private var pending = 0
    private var startedAt = 0.0
    private var until = -Double.infinity

    mutating func started(now: Double) { pending += 1; startedAt = now }

    mutating func settled(revalidated: Bool, now: Double) {
        if pending > 0 { pending -= 1 }
        if revalidated { until = now + Self.cooldown }
    }

    /// 0: prefetch requests may start; > 0: the seconds the cooldown still runs; -1: an action is in flight (its settle
    /// lets them go). A call that never settled holds them `maxHold` at most.
    func wait(now: Double) -> Double {
        if pending > 0, now - startedAt < Self.maxHold { return -1 }
        return max(0, until - now)
    }
}

/// Next 16.5 attemptToFulfillDynamicSegmentFromBFCache: a legacy full prefetch may use
/// navigation data for staleTimes.static from the request, independent of staleTimes.dynamic.
/// Keep only the most recent response, separate from ordinary navigation reads.
final class NNFullPrefetch<Value> {
    private var last: (route: String, depth: Int, expires: Double, value: Value)?

    func remember(_ route: String, depth: Int, requestedAt: Double, lifetime: Double, value: Value) {
        last = (route, depth, requestedAt + lifetime, value)
    }

    func take(_ route: String, now: Double, reach: @autoclosure () -> Int) -> (value: Value, expires: Double)? {
        guard let last else { return nil }
        guard now < last.expires else { clear(); return nil }
        guard last.route == route, last.depth == 0 || last.depth <= reach() else { return nil }
        clear()
        return (last.value, last.expires)
    }

    func clear() { last = nil }
}

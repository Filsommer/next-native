// Partial Prefetching (Next 16.4 with `cacheComponents` + `partialPrefetching`):
// the requests the browser router makes for a link before it is followed, and the cache whose payloads a navigation
// draws in the first frame of its push.
//
// For a link that comes into view (or is pressed, or `router.prefetch()`), as the browser's segment cache does:
// 1. Route tree: `GET <route>?_rsc=<hash>` with `RSC: 1`, `Next-Router-Prefetch: 1`, `Next-Router-Segment-Prefetch: /_tree`
//    and `Next-Url` (the current page's path): the route's segments with Next's prefetch hints, and the build id.
// 2. Content. A default link prefetches the route's App Shell; `<Link prefetch>` (or `router.prefetch(href, {kind:
//    "full"})`) also the cached content that depends on the URL (a per-link prefetch). When the hints allow a static
//    request (ShouldAttemptStaticShell / ShouldAttemptStaticPrefetch), one static request per segment request key (a
//    segment not inlined into its child, every page, the head when the route outlines it: `Next-Router-Segment-Prefetch:
//    /blog/$d$slug/__PAGE__`), each served from the prerender as a spine from the root layout down to its segment, and
//    each kept on its own (below). Otherwise a runtime prefetch (`Next-Router-Prefetch: 3`
//    for the App Shell, `2` per link) whose router state tree asks for the whole route; on a route without Partial
//    Prefetching, `Next-Router-Prefetch: 1` (to the loading boundary) or, per link, the whole page without it. On a
//    Partial Prefetching route a per-link prefetch runs Next's two phases: the App Shell first (static or `3`), then the
//    link's own (a static attempt after a runtime shell, then `2`); a static response that is an ISR fallback, or says a
//    runtime request would return more (`u`), is followed by the runtime one, any other static one is all there is.
// `_rsc` is Next's cache-busting hash of those headers (the server redirects requests whose hash does not match).
//
// Static segment responses are Next's segment cache (segment-cache-stage-2-per-segment): kept by request key and the
// params the response read (its vary params), so another URL that differs only in params a segment did not read (or a
// route sharing a layout) reuses it without a request, and a route's payload is composed from its segments
// (Flight.compose) for the link's entry and for a navigation to a URL no link prefetched. Entries are routes, and a
// route whose prerendered payload is in the app bundle, while the app runs the deployment that built it, is that
// prerender without any request, as a native app's own screens (`bundled`; a URL the app's proxy or a conditional
// next.config rule answers asks its route tree first: NNRouteTable.serverDecides). Only the deployment the app runs is prefetched from: a response another one rendered is
// dropped (SPEC §15.1; the navigation finds out and adopts that deployment). Entries expire after the response's
// staleTime (NNClientCache.prefetchStaleTime: `s`, else `x-nextjs-stale-time`, else `staleTimes.static`; ≥ 30 s);
// Server Actions that revalidate, router.refresh() and a switch to another deployment clear them all (visible
// links prefetch again). Like the browser's cache (segment-cache/lru.ts), the entries are kept least recently used first
// under a byte budget (`maxBytes`), and expired ones are dropped. Off in dev (Next prefetches only in production) and
// with `-NNPrefetch NO`.

import CryptoKit
import QuartzCore
import UIKit

/// What a link asks for (next/link `prefetch`): `auto` the App Shell, `full` also its URL's cached content, `off` nothing;
/// `navigation` (Next 16.5) a full prefetch at the Navigation stage: its static attempt under ShouldAttemptStaticNavigation,
/// its runtime request `Next-Router-Prefetch: 4`, satisfied only by an answer whose whole `u` is false (a 16.4
/// deployment: `full`).
public enum NNLinkPrefetch: Sendable {
    case auto, full, navigation, off

    /// A per-link prefetch (`full` or `navigation`).
    var isFull: Bool { self == .full || self == .navigation }

    /// From a link's `prefetch` prop: `false` off, `true` full, anything else (null, "auto", absent) auto. Next 16.5's
    /// per-link kinds (link.js): "shell" is auto, "prefetch" is true, "navigation" navigation (`kind`).
    public init(_ value: NNValue?) {
        switch value {
        case .bool(false)?: self = .off
        case .bool(true)?: self = .full
        case .string(let kind)?: self = Self(kind: kind)
        default: self = .auto
        }
    }

    /// From `router.prefetch(href, {kind})` (and a link's `prefetch` string): "full" (16.4's PrefetchKind.FULL) and
    /// "prefetch" (16.5) full, "navigation" (16.5) navigation, anything else ("auto", "shell", none) auto.
    public init(kind: String?) {
        self = kind == "full" || kind == "prefetch" ? .full : kind == "navigation" ? .navigation : .auto
    }
}

@MainActor
final class NNPrefetcher {
    /// A route's prefetched payload, or the word that the bundle has it.
    final class Entry {
        let route: String
        fileprivate(set) var kind: NNLinkPrefetch
        /// Parsed when it came from the server; nil for the bundle's (parsed when the navigation shows it).
        fileprivate(set) var payload: NNRoutePayload?
        fileprivate(set) var bytes: FlightPayloadBytes?
        /// The bundle's prerender is the server build's static response (true: complete, false: a static shell).
        fileprivate(set) var bundled: Bool?
        /// `.prefetch` (from the server) or `.embedded` (the bundle's prerender for the server's build).
        fileprivate(set) var source = NNPage.Source.prefetch
        fileprivate(set) var expires: CFTimeInterval = 0
        fileprivate var publicUntil: Int64 = 0 // wall clock ms, only for a whole prerender
        /// The route depth its payload starts at: 0, or an answer from a segment down, which serves navigations at that depth
        /// or below: a navigation's (a link's prefetch still runs) or a link's runtime prefetch (`linked`: the layouts above
        /// are the page's it was asked from, their data never shown again; live for links on pages that share them).
        fileprivate(set) var depth = 0
        fileprivate var linked = false
        fileprivate(set) var isLoading = true
        fileprivate var waiting: [(Entry) -> Void] = []
        /// A full prefetch's dynamic response has started (its headers came): Next's entry is no longer pending, its
        /// stream renders. `waitingStart`: navigations waiting for that (`whenReady(full:)`), called then or when it ends.
        fileprivate var started = false
        fileprivate var waitingStart: [(Entry) -> Void] = []
        /// How it was fetched (navigation timings): "bundle", "static <key>", "runtime-shell", "runtime".
        fileprivate(set) var how: [String] = []
        /// When a link or a navigation last asked for it (the LRU's order).
        fileprivate var used = 0
        /// The route pattern and the URL's params (`?`: its query) when the route tree is predictable (`patternOf`).
        fileprivate var pattern: (key: String, params: [String: String])?
        /// The App Shell its response holds, which other URLs of the pattern share when it read none of the params
        /// they differ in (Next keys segments by the params they read: vary paths): the response, the shell's end in
        /// it (static responses), the params the shell read, the depth it starts at.
        fileprivate var shell: (payload: NNRoutePayload, bytes: FlightPayloadBytes, boundary: Int?, varies: Set<String>, depth: Int)?
        fileprivate var pageShell: NNRoutePayload?
        fileprivate var shellParsed: (payload: NNRoutePayload, bytes: FlightPayloadBytes)?
        /// A per-link prefetch's runtime answer (`2`): the params it read, so other URLs of the pattern that agree on them
        /// take it (`sharedRuntime`).
        fileprivate var runtimeVaries: Set<String>?
        /// The URL the server renders for it: its route tree's `RouteTree.rendered`, else its own (not for interception routes).
        fileprivate var rendered: String?
        /// Only for this exact source URL and referring page. The destination owns its own payload.
        fileprivate var redirect: (from: String, target: String)?

        fileprivate init(route: String, kind: NNLinkPrefetch) { self.route = route; self.kind = kind }

        /// Nothing left for a navigation to fetch: no dynamic holes, not a fallback shell.
        var isComplete: Bool { payload.map { $0.isComplete && $0.isPartial != true && !$0.isFallback } ?? bundled ?? false }

        var isReady: Bool { payload != nil || bundled != nil }
    }

    /// One static segment response (Next's segment cache entry): it serves URLs whose params agree with the URL it was
    /// fetched for in every param it read (`varies`, the response's vary params; until it says: all of them;
    /// NNClientCache.segmentServes).
    private final class Segment {
        let params: [String: String]
        /// The deployment that answered it: a route composed for another one never takes it (SPEC §15.1, Q20).
        let deployment: String?
        var varies: Set<String>?
        var result: (payload: NNRoutePayload, bytes: FlightPayloadBytes)?
        var expires: CFTimeInterval = .infinity
        var task: Task<Void, Never>?
        var used = 0
        /// Its App Shell parsed once (`shellPart`).
        private var shell: (payload: NNRoutePayload, bytes: FlightPayloadBytes)?
        /// `shown`'s App Shell, with the answer's `u`.
        private var cut: (payload: NNRoutePayload, bytes: FlightPayloadBytes)?

        init(params: [String: String], deployment: String?) { self.params = params; self.deployment = deployment }

        func serves(_ params: [String: String], at now: CFTimeInterval, deployment: String?) -> Bool {
            guard now < expires, deployment == self.deployment else { return false }
            return NNClientCache.segmentServes(self.params, url: params, varies: result == nil ? nil : varies)
        }

        /// Its App Shell (the response's bytes before its shell boundary) for another URL's Shell phase, when the shell
        /// read none of the params they differ in: Next keys it without the params (vary-path.ts, StaticShell).
        func shellPart(for params: [String: String], at now: CFTimeInterval, deployment: String?, _ moduleMap: NNModuleMap?) -> (payload: NNRoutePayload, bytes: FlightPayloadBytes)? {
            guard now < expires, deployment == self.deployment, let result, !result.payload.isFallback, let boundary = result.payload.shellBoundary,
                  NNClientCache.segmentServes(self.params, url: params, varies: result.payload.shellVaryParams) else { return nil }
            if shell == nil {
                let bytes = FlightDataBytes(Data(result.bytes.read(0..<min(boundary, result.bytes.count))))
                shell = (try? Flight.parse(bytes, moduleMap: moduleMap, varyParams: true)).map { ($0, bytes) }
            }
            return shell
        }

        /// What a route takes of it. Next 16.5 (writeResponsePayloadsIntoCache) keeps a static answer that a runtime
        /// request completes even at its prefetch stage (`u` as of `a[1]`) as its App Shell, the bytes before `a[0]` (the
        /// more complete entry wins over the deeper one): a navigation shows the shell's loading states, not content the
        /// prefetch rendered without the request's cookies. Whole: a 16.4 deployment's, an ISR fallback, an answer that is
        /// all shell or needs no runtime request.
        func shown(_ moduleMap: NNModuleMap?) -> (payload: NNRoutePayload, bytes: FlightPayloadBytes)? {
            // NEXT-16.4-ONLY: the hints164 condition (16.4's prefetch rules)
            guard let result, moduleMap?.hints164 != true, !result.payload.isFallback, result.payload.needsRuntimeRequest == true,
                  result.payload.prefetchNeedsRuntime != false, let boundary = result.payload.shellBoundary, boundary < result.bytes.count else { return result }
            if cut == nil {
                let bytes = FlightDataBytes(Data(result.bytes.read(0..<boundary)))
                cut = (try? Flight.parse(bytes, moduleMap: moduleMap, varyParams: true)).map { shell in
                    var shell = shell
                    shell.needsRuntimeRequest = true
                    shell.prefetchNeedsRuntime = result.payload.prefetchNeedsRuntime
                    return (shell, bytes)
                }
            }
            return cut ?? result
        }
    }

    private struct RouteTree {
        let tree: NNRouteTree
        let expires: CFTimeInterval
        /// The response varies on `Next-Url` (interception routes): entries are kept per current page.
        let couldBeIntercepted: Bool
        /// The URL the server renders when its proxy rewrote this one (NNClientCache.renderedURL; not for interception routes).
        var rendered: String? = nil
        /// The path of the URL that taught it (predictedTree).
        var path: String? = nil
    }

    private final class Job {
        let route: String
        var redirect: String?
        let kind: NNLinkPrefetch
        let nextUrl: String
        /// A link in view asked for it (not a press, router.prefetch or a navigation): canceled when the link leaves.
        var viewport: Bool
        /// Its link left the viewport: no further request (requests already sent finish), as Next's canceled task.
        var canceled = false
        /// A press or router.prefetch: starts past `maxConcurrent` (Next's Intent priority, the most recently hovered link).
        var urgent: Bool
        var batch = 0
        var planned = false
        var awaitingTurn: CheckedContinuation<Void, Never>?
        var intent = 0
        /// The page shown when it was asked (Next's `renderTreeAtTimeOfPrefetch`; `base(for:)`).
        let base: Base?
        /// A full prefetch's: what an auto link's loading-boundary prefetch (`1`) of the URL got, which it replaces (`pump`).
        var prior: NNRoutePayload?

        init(route: String, kind: NNLinkPrefetch, nextUrl: String, viewport: Bool, urgent: Bool, base: Base?) {
            self.route = route; self.kind = kind; self.nextUrl = nextUrl; self.viewport = viewport; self.urgent = urgent; self.base = base
        }
    }

    /// What a runtime prefetch leaves out (Next's runtime request tree, scheduler.ts pingRuntimePrefetches /
    /// pingRouteTreeAndIncludeDynamicData: a segment its cache holds gets no `refetch` marker, so the server renders
    /// from the first one it lacks): the segments above `depth` that the page shown shares with the link's route (same
    /// position and params: the navigation keeps them, and Next's cache holds them from that page's render). The
    /// request's tree is `segments`' with `refetch` at `depth`, its answer laid over `payload` (NNSegments.graft).
    struct Base {
        let payload: NNRoutePayload
        let segments: NNSegmentPath
        let depth: Int
    }

    weak var router: NNRouter?
    private var entries: [String: Entry] = [:]
    private let fullPrefetch = NNFullPrefetch<Entry>()
    private var trees: [String: RouteTree] = [:]
    /// Route trees by route pattern (Next's optimistic routes): another URL of a pattern a `/_tree` answered for uses
    /// it without a request.
    private var patterns: [String: RouteTree] = [:]
    /// Patterns a response showed a rewrite on (a predicted tree whose answer rendered other params: Next's
    /// hasDynamicRewrite): never predicted again.
    private var mispredicted: Set<String> = []
    /// Entries that hold an App Shell, by route pattern.
    private var shells: [String: [Entry]] = [:]
    /// Static segment responses by segment request key (the head's: its page's key + `/_head`).
    private var segments: [String: [Segment]] = [:]
    /// The deployment whose launch page's layouts were written into `segments` (keepLayouts).
    private var launchKept: String?
    private var queue: [Job] = []
    /// The jobs whose requests run (at most `maxConcurrent`).
    private var active: [Job] = []
    /// Jobs whose ISR fallback retry loop runs (after they left `active`): a cancel still stops it.
    private var retrying: [Job] = []
    /// Prefetch requests in flight and those waiting for room (Next's hasNetworkBandwidth: 4, an urgent job's 12).
    private var inFlight = 0
    private var viewportBatch = 0
    private var lastIntent = 0
    private var waitingForBandwidth: [(job: Job, go: CheckedContinuation<Void, Never>)] = []
    private var generation = 0
    private var clock = 0
    /// Called after the cache was cleared: screens prefetch their visible links again.
    var onInvalidate: (() -> Void)?
    /// Called before a viewport prefetch's next request: the screen's pending link scan runs (it may cancel the job).
    var beforeRequest: (() -> Void)?
    /// The pages navigations loaded (Next's BFCache, `staleTimes.dynamic`): cleared with the prefetches. Also in dev.
    let visits = NNClientCache()

    static let maxConcurrent = 4
    /// Next's STATIC_STALETIME_MS: `staleTimes.static`, at least 30 s.
    private var staticStaleTime: CFTimeInterval { NNClientCache.staticStaleTime(router?.bundle?.manifest.staleTimes?.static) }
    /// A prefetch that got no payload (an error, a redirect, a 404, prefetching disabled by the route) is not retried
    /// sooner (Next's REJECTION_BACKOFF_MS).
    static let rejectionBackoff: CFTimeInterval = 10
    /// The bytes of responses kept (Next's browser cache: 50 MB, "chosen somewhat arbitrarily"). An app's: scrolling one
    /// of the Shop's 417-row categories to its end prefetches every product page, 5.8 MB of responses and +14 MB of
    /// malloc with their parsed trees. `-NNPrefetchBytes <n>` for measurements.
    static let maxBytes: Int = { let n = UserDefaults.standard.integer(forKey: "NNPrefetchBytes"); return n > 0 ? n : 2 << 20 }()
    /// `-NNPrefetch NO` turns prefetching off (measurements compare both).
    #if DEBUG
    /// Dev: a link on the screen (what a release build would prefetch): the dev client tells the CLI's prewarmer.
    static var devLink: ((String) -> Void)?
    #endif
    static let isDisabled = UserDefaults.standard.object(forKey: "NNPrefetch") != nil && !UserDefaults.standard.bool(forKey: "NNPrefetch")

    var isEnabled: Bool {
        guard !Self.isDisabled, let router, router.dev == nil, router.bundle?.origin != nil else { return false }
        return true
    }

    // MARK: - API

    /// Prefetches `route` for a link on the page at `current`. `urgent` (a press, router.prefetch) jumps the queue;
    /// `viewport`: a link in view asks (linksInView cancels it when the link leaves).
    func prefetch(_ route: String, kind: NNLinkPrefetch, from current: String, urgent: Bool = false, viewport: Bool = false) {
        #if DEBUG
        if router?.dev != nil { Self.devLink?(route) } // dev: no prefetch, the CLI's prewarmer compiles it first
        #endif
        guard kind != .off, isEnabled else { return }
        // a static export's host (next.config `output: 'export'`) serves files only: a prefetch's `?_rsc` got the HTML
        // (client-only-apps); a navigation fetches the page's `.txt` (NNRouteStream), a baked page needs nothing
        if router?.bundle?.manifest.staticExport != nil { return }
        if launchKept != router?.bundle?.key ?? "" { // the launch page's, once (an adopted deployment's page again)
            launchKept = router?.bundle?.key ?? ""
            if let top = router?.top, let payload = top.payload, top.depth == 0, top.interception == nil, !top.isModal,
               top.source == .cache || top.source == .live || top.source == .embedded && router?.bundle?.key == router?.bundle?.embeddedKey { keepLayouts(top.requestPath ?? top.route, payload) }
        }
        // a page a navigation loaded within its dynamic stale time: a navigation shows that (Next's prefetch reads its
        // BFCache and the route tree the navigation taught it: no request)
        if visits.visit(route, now: NNClientCache.now(CACurrentMediaTime())) != nil { return }
        let nextUrl = NNRouteTable.split(current).path
        if urgent {
            // Reserve extra bandwidth for the latest intent, even if its route tree
            // was already requested. Keep the previous intent ahead of ordinary links.
            lastIntent += 1
            for job in active + queue { job.urgent = false }
            if let job = active.first(where: { $0.route == route && (kind == .auto || $0.kind == kind) }) {
                job.urgent = true
                job.intent = lastIntent
                job.viewport = false
                job.canceled = false
                resumeTurn(job)
                resumeWaiting()
                return
            }
        }
        // a canceled prefetch still running goes on (Next's reschedulePrefetchTask un-cancels the task)
        if let job = (active + retrying).first(where: { $0.route == route && $0.canceled }), kind == .auto || job.kind.isFull {
            job.canceled = false
            job.viewport = job.viewport && viewport
            return
        }
        if let entry = entry(route, nextUrl: nextUrl), entry.kind.isFull && kind != .navigation || entry.kind == kind || kind == .auto,
           entry.depth == 0 || entry.linked && entry.depth <= reach(route) {
            if entry.isLoading || NNClientCache.now(CACurrentMediaTime()) < entry.expires { touch(entry); return }
        }
        if kind == .full, entry(route, nextUrl: nextUrl)?.isLoading != true,
           let saved = fullPrefetch.take(route, now: NNClientCache.now(CACurrentMediaTime()), reach: reach(route)) {
            let entry = saved.value
            entry.expires = saved.expires
            entries[route] = entry
            touch(entry)
            evict()
            return
        }
        // the bundle has its page: no request (Android NNPrefetch.prefetch)
        if let marker = bundledMarker(route, nextUrl: nextUrl), kind == .auto || marker != UInt8(ascii: "~"),
           bundle?.routeTable?.serverDecides(NNBasePath.server(NNRouteTable.split(route).path)) == false {
            let entry = Entry(route: route, kind: kind)
            entry.linked = true
            entry.isLoading = false
            found(marker, entry)
            entries[bundle?.routeTable?.couldBeIntercepted(route) == true ? Self.key(route, nextUrl) : route] = entry
            return touch(entry)
        }
        if let i = queue.firstIndex(where: { $0.route == route }) {
            if !viewport { queue[i].viewport = false }
            guard urgent || kind.isFull else { return }
            queue.remove(at: i)
        }
        let job = Job(route: route, kind: kind, nextUrl: nextUrl, viewport: viewport, urgent: urgent, base: base(for: route))
        job.batch = viewportBatch
        if urgent { job.intent = lastIntent; queue.insert(job, at: 0) }
        else if viewport, let i = queue.firstIndex(where: { $0.viewport && $0.batch < job.batch }) { queue.insert(job, at: i) }
        else { queue.append(job) }
        pump()
    }

    private var bundle: NNBundle? { router?.bundle }

    /// The bundled page a link to `route` from the page at `nextUrl` opens: an intercepting route's prerender
    /// (`/(.)photos/1`), else the page the route table matches; nil for an interception outside a slot (another page).
    private func bundleKey(_ route: String, nextUrl: String) -> String? {
        let table = bundle?.routeTable
        if let caught = table?.intercept(route, nextUrl: nextUrl) { return caught.slot == "children" ? nil : caught.destination }
        return table?.match(route)?.path ?? route
    }

    /// The first byte of the bundle's prerender for a link to `route`, while the app runs the deployment that built it
    /// (`#` complete, `~` a shell with holes, anything else a complete page without Cache Components); nil: none.
    private func bundledMarker(_ route: String, nextUrl: String) -> UInt8? {
        guard let bundle, bundle.key == bundle.embeddedKey, let key = bundleKey(route, nextUrl: nextUrl) else { return nil }
        return bundle.payload(route: key).flatMap { $0.read(0..<min(1, $0.count)).first }
    }

    /// `entry` is the bundle's prerender: what a static prefetch would get (the stress routes are megabytes), not parsed ahead.
    private func found(_ marker: UInt8, _ entry: Entry) {
        entry.bundled = marker == UInt8(ascii: "#")
        entry.source = .embedded
        entry.how.append("bundle")
        entry.expires = NNClientCache.now(CACurrentMediaTime()) + staticStaleTime
    }

    /// The page shown as `route`'s runtime prefetch base (`Base`): a page of the `children` chain with its payload, no
    /// modal, interception or filled slot on screen (those ask for the whole route, as navigations do), sharing at
    /// least the root layout with `route`, without holes in the layouts above the first segment it does not share
    /// (Next would ask for a partial segment again: its rows belong to that page's response) and no user template.tsx
    /// around that segment (only the layout above renders it: app-router-conformance-19-fix), and that segment no root
    /// layout (a root param's other value: the answer is another document, asked whole).
    private func base(for route: String) -> Base? {
        guard let router, let top = router.top, let payload = top.payload, let shown = top.segments, top.slot == "children",
              top.interception == nil, router.screen?.filledSlots().isEmpty != false, !payload.isFallback,
              let segments = NNSegmentPath(route: route, table: router.bundle?.routeTable),
              let depth = segments.divergence(from: shown), depth >= 1, depth <= segments.segments.count,
              let marker = NNSegments.marker(in: payload.tree, depth: depth), !NNSegments.hasTemplate(marker), // (a request never
              NNSegments.topDepth([marker]) == depth, // starts below a template.tsx, nor at a root layout: another root's answer
              NNSegments.pendingCount(payload.tree) == NNSegments.pendingCount([marker]) else { return nil } // is a document)
        return Base(payload: payload, segments: segments, depth: depth)
    }

    /// The depth of the first segment of `route` the page shown does not share: a link's entry that starts there or above
    /// serves the navigation from it.
    private func reach(_ route: String) -> Int {
        guard let top = router?.top, let shown = top.segments, top.slot == "children", top.interception == nil,
              router?.bundle?.routeTable?.awaitsServer(route) != true, // (a locale switch: only the server places it)
              let segments = NNSegmentPath(route: route, table: router?.bundle?.routeTable) else { return 0 }
        return segments.divergence(from: shown) ?? 0
    }

    /// The route tree a navigation's (or the launch's) answer carried (Next's discoverKnownRoute): kept for `route` as a
    /// `/_tree` answer is, and for its route pattern when the tree fits the URL as the route table matches it (its param
    /// values are the URL's: no rewrite) and the answer was not rewritten nor varies on `Next-Url`; never trees with
    /// closed params, nor hints the server marks stale (InliningHintsStale: a build-time page's initial payload).
    /// On a Partial Prefetching route the answer's App Shell (its bytes before `a`, as a static prefetch's) is also the
    /// pattern's, for URLs that differ only in params it did not read (Next writes a navigation's static stage into its
    /// segment cache): parsed with its vary params once per pattern, in the background.
    /// `rewritten`: the path the server rendered instead (a proxy's rewrite): the pattern is that path's and only its App
    /// Shell is learned (Next keys segments by the params the server rendered; the URL predicts no route).
    func learn(_ route: String, from current: String, tree: NNRouteTree, bytes: FlightPayloadBytes?, couldBeIntercepted: Bool, rewritten: String?) {
        guard isEnabled, tree.segment.isEmpty, tree.hints & NNPrefetchHint.inliningHintsStale == 0 else { return }
        let nextUrl = NNRouteTable.split(current).path
        let rendered = couldBeIntercepted ? nil : NNClientCache.renderedURL(route, rewrittenPath: rewritten, rewrittenQuery: nil)
        let known = RouteTree(tree: tree, expires: NNClientCache.now(CACurrentMediaTime()) + staticStaleTime, couldBeIntercepted: couldBeIntercepted,
                              rendered: rendered, path: NNRouteTable.split(route).path)
        trees[couldBeIntercepted ? Self.key(route, nextUrl) : route] = known
        guard !couldBeIntercepted, !tree.hasClosedParams, let pattern = self.pattern(of: rendered ?? route, nextUrl: nextUrl) else { return }
        // (an answer that does not fit only does not teach: Next marks a pattern only when a prediction from it was
        // contradicted, below in run)
        guard Self.fits(tree, pattern.params) else { return }
        if rendered == nil { patterns[pattern.key] = known }
        let key = "\u{1}shell " + pattern.key // (no URL's entry: only the pattern's shell)
        guard tree.hints & NNPrefetchHint.subtreeHasPartialPrefetching != 0, let bytes, sharedShell(pattern, upTo: 0) == nil, entries[key] == nil,
              let bundle = router?.bundle else { return }
        let seed = Entry(route: route, kind: .auto)
        seed.pattern = pattern
        seed.how = ["navigation"]
        entries[key] = seed
        let generation = generation
        Task { @MainActor in
            var parsed = try? await Self.parse(bytes, bundle.moduleMap), bytes = bytes
            // (Next 16.5 says a navigation answer's vary params only in the runtime prefetch it embeds, `p`: its App Shell)
            if parsed?.shellVaryParams == nil, let p = parsed?.runtimePrefetchPayload {
                bytes = FlightDataBytes(Data(p))
                parsed = try? await Self.parse(bytes, bundle.moduleMap)
            }
            guard generation == self.generation, entries[key] === seed else { return }
            seed.isLoading = false
            guard let parsed, let boundary = parsed.shellBoundary, let varies = parsed.shellVaryParams else { entries[key] = nil; return }
            seed.shell = (parsed, bytes, boundary, varies, 0)
            seed.bytes = bytes
            seed.expires = NNClientCache.now(CACurrentMediaTime()) + NNClientCache.prefetchStaleTime(parsed.staleTime, static: bundle.manifest.staleTimes?.static)
            touch(seed)
            shells[pattern.key, default: []].append(seed)
        }
    }

    /// Next 16.4's cached navigations (`experimental.cachedNavigations`): a navigation's (or the launch's) answer is
    /// written into the cache as the URL's entry, which the next navigation to it shows at once until the stale time
    /// the answer gives (`s`): a complete answer (`#`) as it is, with no request then; a staged one's static stage (its
    /// bytes before `l`), with the holes the navigation's request fills (render-tree.ts spawnStaticStageCacheWrite); the
    /// runtime prefetch the answer embeds (`p`, a `prefetch = 'partial'` route), in its place (Next's runtime write
    /// replaces the static one: writeRuntimePrefetchStreamIntoCache).
    /// The static stage also serves the other URLs of its route pattern that differ only in params it did not read (its
    /// vary params; a fallback param is read in the runtime stage), as an App Shell does. Not over a fresh entry a
    /// link's prefetch left, nor for an answer that varies on `Next-Url` or was rewritten.
    func cacheNavigation(_ route: String, from current: String, _ payload: NNRoutePayload, bytes: FlightPayloadBytes, depth: Int,
                         couldBeIntercepted: Bool, rewritten: Bool, requestedAt: Double? = nil) {
        fullPrefetch.clear()
        // Only a concrete, non-intercepted answer on a route decided by the build.
        // Partial Prefetching has its own stage and vary rules below.
        if let requestedAt, isEnabled, let bundle = router?.bundle, bundle.manifest.cacheComponents != true,
           bundle.moduleMap?.hints164 != true, !couldBeIntercepted, !rewritten, payload.isComplete,
           !payload.isFallback, payload.isPartial != true, bytes.count <= Self.maxBytes / 4,
           bundle.routeTable?.serverDecides(NNBasePath.server(NNRouteTable.split(route).path)) == false {
            let entry = Entry(route: route, kind: .full)
            entry.payload = payload
            entry.bytes = bytes
            entry.depth = depth
            entry.isLoading = false
            entry.linked = true
            entry.how = ["bfcache"]
            fullPrefetch.remember(route, depth: depth, requestedAt: requestedAt, lifetime: staticStaleTime, value: entry)
        }
        let stage = payload.runtimePrefetch != nil ? 0 : payload.cachedStage ?? 0
        // (Next 16.5 writes only an answer with `p` or a complete one, bufferAndWriteNavigationResponse; 16.4 also a
        // partial answer's static stage, spawnStaticStageCacheWrite)
        guard isEnabled, !couldBeIntercepted, let bundle = router?.bundle,
              // NEXT-16.4-ONLY: `|| stage < .max && …hints164 == true` (a partial answer's static stage)
              payload.runtimePrefetch != nil || stage > 0 && (payload.isPartial == false || stage < .max && bundle.moduleMap?.hints164 == true) else { return }
        let now = NNClientCache.now(CACurrentMediaTime())
        // (nor over a fresh navigation entry of the URL from a segment above: Next writes per segment and keeps those
        // above, which a navigation from a page that shares fewer of them still reads)
        if let old = entries[route], old.bundled != false, old.how != ["navigation"] || old.depth < depth, old.isLoading || now < old.expires { return }
        let entry = Entry(route: route, kind: .auto)
        entry.how = ["navigation"]
        entry.depth = depth
        entries[route] = entry
        let pattern = rewritten ? nil : self.pattern(of: route, nextUrl: NNRouteTable.split(current).path)
        let ready = { (parsed: NNRoutePayload, bytes: FlightPayloadBytes) in
            var parsed = parsed
            parsed.fromNavigationCache = true
            entry.payload = parsed
            entry.bytes = bytes
            entry.isLoading = false
            entry.expires = NNClientCache.now(CACurrentMediaTime()) + NNClientCache.prefetchStaleTime(parsed.staleTime ?? payload.staleTime, static: bundle.manifest.staleTimes?.static)
            self.touch(entry)
            if depth == 0, pattern != nil, let tree = payload.routeTree, Self.fits(tree, pattern?.params ?? [:]) { self.keepLayouts(route, parsed) }
            if let pattern, let varies = parsed.varyParams, let tree = payload.routeTree, Self.fits(tree, pattern.params) {
                entry.pattern = pattern
                entry.shell = (parsed, bytes, nil, varies, depth)
                self.shells[pattern.key, default: []].append(entry)
            }
        }
        guard stage < .max else { return ready(payload, bytes) }
        let marker = bytes.read(0..<min(1, bytes.count)).first.map { $0 == UInt8(ascii: "~") || $0 == UInt8(ascii: "#") } == true ? 1 : 0
        let prefix = FlightDataBytes(payload.runtimePrefetch.map { Data($0) } ?? Data(bytes.read(0..<min(marker + stage, bytes.count))))
        let generation = generation
        Task { @MainActor in
            let parsed = try? await Self.parse(prefix, bundle.moduleMap)
            if let parsed, let end = parsed.shellBoundary, end > 0, end < prefix.count,
               let layouts = parsed.layoutVaryParams, layouts != parsed.varyParams {
                let map = bundle.moduleMap
                entry.pageShell = await Task.detached(priority: .utility) {
                    try? Flight.pageShell(prefix.read(0..<(end + 1)), length: end, moduleMap: map)
                }.value
            }
            guard generation == self.generation, entries[route] === entry else { return }
            guard var parsed else { entries[route] = nil; return }
            if parsed.isPartial == nil { parsed.isPartial = true } // (Next: a navigation answer without a marker has holes)
            ready(parsed, prefix)
        }
    }

    /// Next writes the segments of the page it starts on into its segment cache (create-initial-router-state.ts, and a
    /// navigation's static stage: spawnStaticStageCacheWrite): the layouts of a complete page that opened from the
    /// server's static answer or the bundle's, so a link that shares them asks only for what is below. Not of a staged
    /// answer (`l`: what comes after its static stage is this request's own; Next cuts there), nor of one the server rewrote
    /// (its route tree does not fit the URL). Until the answer's stale time, or an invalidation. Android twin.
    private func keepLayouts(_ route: String, _ payload: NNRoutePayload) {
        guard payload.isComplete, payload.isPartial != true, !payload.isFallback, payload.staleTime != nil,
              payload.cachedStage ?? .max == .max, let bundle = router?.bundle,
              // 16.5: the launch page only when Next would write it (bufferAndWriteNavigationResponse: a complete page of
              // a Cache Components app; the bundle's has no `s`)
              // NEXT-16.4-ONLY: `hints164 == true ||`
              bundle.moduleMap?.hints164 == true || payload.fromNavigationCache || bundle.manifest.cacheComponents == true, var node = payload.routeTree, node.segment.isEmpty,
              let pattern = pattern(of: route, nextUrl: NNRouteTable.split(route).path), Self.fits(node, pattern.params) else { return }
        let now = NNClientCache.now(CACurrentMediaTime())
        var key = "", depth = 0
        while let child = node.slots.first(where: { $0.key == "children" })?.node {
            defer { node = child; key += "/" + Self.requestKeyPart(child); depth += 1 }
            guard let part = NNSegments.layoutPart(payload, depth: depth) else { continue }
            let k = key.isEmpty ? "/_index" : key, params = NNClientCache.ownParams(k, pattern.params, name: Self.safeName)
            if segments[k]?.contains(where: { $0.serves(params, at: now, deployment: bundle.key) }) == true { continue }
            let kept = Segment(params: params, deployment: bundle.key)
            kept.result = (part, FlightDataBytes(Data()))
            kept.varies = Set(params.keys)
            kept.expires = now + NNClientCache.prefetchStaleTime(payload.staleTime, static: bundle.manifest.staleTimes?.static)
            segments[k, default: []].append(kept)
        }
    }

    /// `Self.pattern`, unless a response showed the pattern rewritten.
    private func pattern(of route: String, nextUrl: String) -> (key: String, params: [String: String])? {
        Self.pattern(of: route, nextUrl: nextUrl, in: router?.bundle?.routeTable).flatMap { mispredicted.contains($0.key) ? nil : $0 }
    }

    /// The route tree another URL of `pattern` taught (Next's optimistic routes), when it stands in for `route`'s
    /// (NNClientCache.predicts: next.config `experimental.optimisticRouting`). Android: NNPrefetch.predicted.
    private func predictedTree(_ pattern: (key: String, params: [String: String])?, for route: String, prefetch: Bool) -> RouteTree? {
        guard let pattern, let tree = patterns[pattern.key] else { return nil }
        let optimistic = router?.bundle?.routeTable?.optimisticRouting != false
        return NNClientCache.predicts(optimisticRouting: optimistic, taughtBy: tree.path, route: route, prefetch: prefetch) ? tree : nil
    }

    /// A tree predicted from `key`'s pattern was contradicted by its answer (a rewrite that keeps the URL's shape): no
    /// tree or App Shell of the pattern is used for another URL again (Next marks the known route part hasDynamicRewrite).
    private func mispredict(_ key: String) {
        mispredicted.insert(key)
        patterns[key] = nil
        shells[key] = nil
    }

    /// Whether `tree`'s dynamic segments are the pattern's params with the values the URL gives them (Next's
    /// discoverKnownRoutePart: a rendered value that is not the URL's, canonicalized as Next's client does, is a rewrite).
    /// Values a response leaves out (prefetches) are not compared; `whole: false` for a part of the route (a segment's
    /// spine): its values only.
    /// An optional catch-all the URL leaves empty is no param in the route table's match and `""` in the tree.
    static func fits(_ tree: NNRouteTree, _ params: [String: String], whole: Bool = true) -> Bool {
        var names = Set<String>()
        func walk(_ node: NNRouteTree) -> Bool {
            if let type = node.paramType {
                let url = (params[node.segment] ?? (type == "oc" ? "" : nil)).map(NNRouteTable.canonicalParam)
                if params[node.segment] != nil { names.insert(node.segment) }
                if let value = node.paramValue, url != value { return false }
                if whole, url == nil { return false }
            }
            return node.slots.allSatisfy { walk($0.node) }
        }
        return walk(tree) && (!whole || names == Set(params.keys).subtracting(["?"]))
    }

    /// Which deployment answers (NNDeployments' latest check, SPEC §15): its key; no answer (offline, a network error);
    /// or an answer without one (a redirect, an error page, a server without route trees), which only the page itself
    /// can tell about.
    enum DeploymentCheck: Equatable { case build(String), unreachable, unknown }

    /// A temporary redirect lives only for the original entry's short backoff. An unconfirmed target,
    /// another referrer or an expired prefetch leaves the navigation to the server.
    func redirect(_ route: String, from nextUrl: String) -> String? {
        let now = NNClientCache.now(CACurrentMediaTime())
        guard let source = entry(route, nextUrl: nextUrl), now < source.expires,
              let redirect = source.redirect, redirect.from == nextUrl,
              let target = entry(redirect.target, nextUrl: nextUrl), now < target.expires,
              target.payload != nil else { return nil }
        return redirect.target
    }

    /// A fresh prefetch of `route` (opened from the page at `current`): a payload, or the bundle's.
    func ready(_ route: String, from current: String) -> Entry? {
        let nextUrl = NNRouteTable.split(current).path
        guard let entry = entry(route, nextUrl: nextUrl), entry.isReady,
              NNClientCache.now(CACurrentMediaTime()) < entry.expires else { return composedEntry(route, nextUrl: nextUrl) ?? sharedEntry(route, nextUrl: nextUrl) }
        // An embedded partial route is the fallback. Its placeholder must not
        // mask a later segment response or another URL's reusable App Shell.
        if entry.bundled == false, let staged = composedEntry(route, nextUrl: nextUrl) ?? sharedEntry(route, nextUrl: nextUrl) {
            return staged
        }
        touch(entry)
        return entry
    }

    /// The payload of a fresh whole-route entry (a prefetch, a navigation's) of another URL of `route`'s path (another
    /// query) opened from `current`'s page: the same layouts, so its loading state is this URL's (NNSegments.loadingState).
    /// One with a payload only: a prefetch on its way or refused never hides a ready one (Android NNPrefetch.samePath).
    func samePath(_ route: String, from current: String) -> NNRoutePayload? {
        let nextUrl = NNRouteTable.split(current).path, path = NNRouteTable.split(route).path, now = NNClientCache.now(CACurrentMediaTime())
        return entries.first { key, e in
            e.route != route && (key == e.route || key == Self.key(e.route, nextUrl)) && e.payload != nil && e.depth == 0
                && now < e.expires && NNRouteTable.split(e.route).path == path
        }?.value.payload
    }

    /// A URL no link prefetched whose route tree is known (or predicted) and whose every segment the segment cache serves:
    /// the route composed from them (Next reads each segment of a navigation from its own entry).
    private func composedEntry(_ route: String, nextUrl: String) -> Entry? {
        let now = NNClientCache.now(CACurrentMediaTime())
        guard isEnabled, !segments.isEmpty else { return nil }
        let pattern = self.pattern(of: route, nextUrl: nextUrl)
        // (a pattern's tree is never one with closed params: routeTree does not learn those)
        guard let tree = trees[Self.key(route, nextUrl)] ?? trees[route] ?? predictedTree(pattern, for: route, prefetch: false), now < tree.expires else { return nil }
        let params = Self.segmentParams(route, pattern, tree, nextUrl)
        var parts: [NNRoutePayload] = [], expires = CFTimeInterval.infinity
        let keys = Self.staticKeys(tree.tree)
        for key in keys {
            let own = NNClientCache.ownParams(key, params, name: Self.safeName), deployment = router?.bundle?.key
            if let s = segments[key]?.last(where: { $0.serves(own, at: now, deployment: deployment) && $0.result != nil }), let r = s.shown(router?.bundle?.moduleMap) {
                parts.append(r.payload)
                expires = min(expires, s.expires)
            } else if keys.count == 1, pattern != nil, let s = segments[key]?.last(where: { s in
                guard now < s.expires, deployment == s.deployment, let p = s.result?.payload, p.isComplete,
                      !p.isFallback, p.isPartial != true, p.needsRuntimeRequest == false, let body = p.bodyVaryParams else { return false }
                return NNClientCache.segmentServes(s.params, url: own, varies: body)
            }), var body = s.result?.payload {
                // Inlined static page with a head that read more params than the
                // body. Never present the previous URL's metadata.
                body.head = []
                body.metadata = NNRouteMetadata()
                body.needsHead = true
                body.isComplete = false
                parts.append(body)
                expires = min(expires, s.expires)
            } else if let (s, r) = shellPart(key, own, now) { // (another URL's App Shell, as sharedEntry's)
                parts.append(r.payload)
                expires = min(expires, s.expires)
            } else { return nil }
        }
        guard let payload = Flight.compose(parts, keys: keys) else { return nil }
        let entry = Entry(route: route, kind: .auto)
        entry.payload = payload
        entry.isLoading = false
        entry.expires = expires
        entry.pattern = pattern
        entry.how = ["segments"]
        entries[route] = entry
        touch(entry)
        return entry
    }

    /// A URL no link prefetched: the App Shell another URL of its route pattern holds, when it read none of the params
    /// they differ in (Next's vary paths), shown while the navigation's request is pending.
    private func sharedEntry(_ route: String, nextUrl: String) -> Entry? {
        guard isEnabled, let pattern = self.pattern(of: route, nextUrl: nextUrl),
              router?.bundle?.routeTable?.optimisticRouting != false || predictedTree(pattern, for: route, prefetch: false) != nil else { return nil }
        let entry = Entry(route: route, kind: .auto)
        let source: Entry
        // A pattern's generic prefix (learn) may still be waiting for
        // layouts already resolved by a navigation with these params.
        let whole = sharedShell(pattern, upTo: nil)
        let now = NNClientCache.now(CACurrentMediaTime())
        if whole?.payload == nil, let match = shells[pattern.key]?.last(where: { e in
            guard now < e.expires, e.pageShell != nil, let varies = e.payload?.layoutVaryParams,
                  let theirs = e.pattern?.params else { return false }
            return varies.allSatisfy { theirs[$0] == pattern.params[$0] }
        }), let page = match.pageShell, let layout = match.payload, let depth = NNSegments.topDepth(page.tree),
              var mixed = NNSegments.graft(page, into: layout, depth: depth, boundaries: false) {
            mixed.isComplete = false
            mixed.isPartial = true
            mixed.fromNavigationCache = true
            mixed.varyParams = layout.layoutVaryParams
            source = match
            entry.payload = mixed
        } else {
            guard let match = whole, let shell = shellPayload(match) else { return nil }
            source = match
            entry.payload = shell.payload
            entry.bytes = shell.bytes
        }
        entry.isLoading = false
        entry.expires = source.expires
        entry.pattern = pattern
        entry.how = ["shell of \(source.route)"]
        entry.depth = source.shell?.depth ?? 0
        entry.linked = source.linked
        entries[route] = entry
        touch(entry)
        return entry
    }

    /// The App Shell part of another URL's response for segment `key` (Segment.shellPart).
    private func shellPart(_ key: String, _ own: [String: String], _ now: CFTimeInterval) -> (Segment, (payload: NNRoutePayload, bytes: FlightPayloadBytes))? {
        for s in (segments[key] ?? []).reversed() {
            if let r = s.shellPart(for: own, at: now, deployment: router?.bundle?.key, router?.bundle?.moduleMap) { return (s, r) }
        }
        return nil
    }

    /// The App Shell `source` holds as a payload of its own: a runtime shell as it is, a static response's bytes before
    /// its shell boundary parsed once (a few rows).
    private func shellPayload(_ source: Entry) -> (payload: NNRoutePayload, bytes: FlightPayloadBytes)? {
        guard let shell = source.shell else { return nil }
        guard let boundary = shell.boundary else { return (shell.payload, shell.bytes) }
        if let parsed = source.shellParsed { return parsed }
        let bytes = FlightDataBytes(Data(shell.bytes.read(0..<min(boundary, shell.bytes.count))))
        guard let payload = try? Flight.parse(bytes, moduleMap: router?.bundle?.moduleMap) else { return nil }
        source.shellParsed = (payload, bytes)
        return source.shellParsed
    }

    /// The routes of the links in view on the page shown (its link scan; a navigation: the route it opens): a viewport
    /// prefetch whose link left is canceled, from the queue or at its next request (Next's cancelPrefetchTask; a request
    /// already sent finishes), and is scheduled again when the link comes back.
    /// Room for one more prefetch request (Next's scheduler: at most 4 in flight, 12 for the most recent intent), so a
    /// page's prefetches go out a few at a time as answers come back, as Chrome's do; `release()` after it. The jobs run on
    /// the main actor, so requests leave in the order their jobs ask (links entering the viewport together: document
    /// order); Android's network-pool threads start them in that order with `NNPrefetch.turns` (their writes can still swap).
    private func acquire(_ job: Job, tree: Bool = false) async {
        if !tree { finishPlanning(job) }
        // a Server Action in flight, or Next's cooldown after one that revalidated: no request (any priority)
        while case let held = actionHold.wait(now: CACurrentMediaTime()), held != 0 {
            try? await Task.sleep(nanoseconds: UInt64((held > 0 ? held : 0.05) * 1e9))
        }
        if inFlight < (job.urgent ? 12 : 4) { inFlight += 1; return }
        await withCheckedContinuation { waitingForBandwidth.append((job, $0)) }
    }

    /// Server Actions hold every prefetch request (a job's first and its later ones, any priority, as Next's
    /// hasNetworkBandwidth) while they run and Next's 300 ms after one that revalidated (NNActionHold). The request of an
    /// action is registered before it is sent, so no prefetch sent after it carries cookies from before its answer.
    private var actionHold = NNActionHold()
    func actionStarted() { actionHold.started(now: CACurrentMediaTime()) }
    func actionSettled(revalidated: Bool) { actionHold.settled(revalidated: revalidated, now: CACurrentMediaTime()) }

    private func release() {
        inFlight -= 1
        resumeWaiting()
    }

    private func resumeWaiting() {
        guard let i = waitingForBandwidth.indices.max(by: { waitingForBandwidth[$0].job.intent < waitingForBandwidth[$1].job.intent }),
              inFlight < (waitingForBandwidth[i].job.urgent ? 12 : 4) else { return }
        inFlight += 1
        waitingForBandwidth.remove(at: i).go.resume()
    }

    // A route tree reply can race a higher-priority one. As in Android's
    // NNPrefetch.turns, let newer intents plan first, then viewport links in
    // document order. Bound this wait so one slow tree cannot stall the rest.
    private func resumeTurn(_ job: Job) {
        job.awaitingTurn?.resume()
        job.awaitingTurn = nil
    }

    private func finishPlanning(_ job: Job) {
        guard !job.planned else { return }
        job.planned = true
        for next in active where next.awaitingTurn != nil && !hasEarlierJob(next) {
            resumeTurn(next)
        }
    }

    private func hasEarlierJob(_ job: Job) -> Bool {
        guard job.viewport || job.intent > 0 else { return false }
        if active.contains(where: { !$0.canceled && !$0.planned && $0.intent > job.intent }) { return true }
        return job.viewport && active.prefix(while: { $0 !== job }).contains(where: {
            $0.viewport && !$0.canceled && !$0.planned && $0.batch == job.batch
        })
    }

    private func planInOrder(_ job: Job) async {
        if hasEarlierJob(job) {
            await withCheckedContinuation { go in
                job.awaitingTurn = go
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { self.resumeTurn(job) }
            }
        }
    }

    private func isCanceled(_ job: Job) -> Bool {
        if job.viewport, !job.canceled { beforeRequest?() }
        return job.canceled
    }

    func linksInView(_ routes: Set<String>) {
        viewportBatch += 1
        queue.removeAll { $0.viewport && !routes.contains($0.route) }
        for job in active + retrying where job.viewport && !routes.contains(job.route) { job.canceled = true }
    }

    /// Runs `action` when the prefetch of `route` that is running finishes (its `payload` nil when it failed or was
    /// discarded); false if none is running. `full`: only a full prefetch (`<Link prefetch>`) whose dynamic response
    /// has not started, and `action` runs when it starts (`isLoading` still true) or ends, whichever comes first (Next's
    /// navigation waits for a pending entry only).
    func whenReady(_ route: String, from current: String, full: Bool = false, _ action: @escaping (Entry) -> Void) -> Bool {
        guard let entry = entry(route, nextUrl: NNRouteTable.split(current).path), entry.isLoading,
              !full || entry.kind.isFull && !entry.started else { return false }
        if full { entry.waitingStart.append(action) } else { entry.waiting.append(action) }
        return true
    }

    /// `entry`'s dynamic response started: the navigations waiting for that go on (NNRouter.load).
    private func started(_ entry: Entry) {
        guard entry.isLoading, !entry.started else { return }
        entry.started = true
        let waiting = entry.waitingStart
        entry.waitingStart = []
        waiting.forEach { $0(entry) }
    }

    /// Server Action revalidation, router.refresh(), a switch to another deployment: every entry is dropped, running prefetches are
    /// discarded when they finish, and visible links prefetch again. `keepRouteTrees` (router.refresh(): Next's
    /// refresh-reducer invalidates only the segment cache, invalidateSegmentCacheEntries): the route trees stay.
    func invalidate(keepRouteTrees: Bool = false, hardPush: Bool = false) {
        visits.clear()
        fullPrefetch.clear()
        router?.dropPreparedTabs()
        NNIslandsRuntime.shared.prefetchInvalidated() // router.prefetch's onInvalidate (Next: once per prefetch)
        guard !entries.isEmpty || !trees.isEmpty || !queue.isEmpty || !segments.isEmpty else { return }
        generation += 1
        if hardPush, let bundle {
            // Carry only a fresh public prerender of this exact URL across documents.
            // Neither the old document's layouts nor its runtime answers can follow it.
            let now = NNClientCache.now(CACurrentMediaTime()), wall = Int64(Date().timeIntervalSince1970 * 1000)
            entries = entries.filter { key, entry in
                guard entry.publicUntil > wall, !entry.isLoading, entry.isComplete, entry.depth == 0,
                      key == entry.route, entry.rendered == key, entry.expires > now,
                      bundle.routeTable?.serverDecides(NNBasePath.server(NNRouteTable.split(key).path)) == false,
                      !bundle.bypassesPrerender(key) else { return false }
                entry.expires = min(entry.expires, now + Double(entry.publicUntil - wall) / 1000)
                return true
            }
        } else { entries = [:] }
        segments = [:]
        if !keepRouteTrees {
            trees = [:]
            patterns = [:]
        }
        shells = [:]
        queue = []
        if !hardPush { onInvalidate?() } // a hard navigation is leaving these links behind
    }

    // MARK: - Queue

    private func entry(_ route: String, nextUrl: String) -> Entry? {
        entries[Self.key(route, nextUrl)] ?? entries[route]
    }

    private static func key(_ route: String, _ nextUrl: String) -> String { route + "\u{0}" + nextUrl }

    /// The route pattern of `route` and its params when its tree is predictable from another URL's (Next's optimistic
    /// routes): the build's route table matches it as it is (no rewrite; static siblings match first) and no
    /// intercepting route catches it from `nextUrl`.
    static func pattern(of route: String, nextUrl: String, in table: NNRouteTable?) -> (key: String, params: [String: String])? {
        guard let table, table.intercept(route, nextUrl: nextUrl) == nil, let m = table.match(route),
              m.path == NNRouteTable.split(route).path else { return nil }
        var params = m.params.mapValues { p -> String in if case .many(let a) = p { a.joined(separator: "/") } else if case .one(let v) = p { v } else { "" } }
        params["?"] = NNRouteTable.split(route).query ?? ""
        return (m.page.page, params)
    }

    /// A live entry holding an App Shell of `pattern` that read none of the params in which its URL and this one differ.
    /// `upTo`: one that starts at the root or, a link's, at that depth or above; nil: any (a navigation checks its depth).
    private func sharedShell(_ pattern: (key: String, params: [String: String]), upTo reach: Int?) -> Entry? {
        let now = NNClientCache.now(CACurrentMediaTime())
        return shells[pattern.key]?.last { e in
            guard let shell = e.shell, let theirs = e.pattern?.params, now < e.expires,
                  reach.map({ shell.depth == 0 || e.linked && shell.depth <= $0 }) ?? true else { return false }
            return shell.varies.allSatisfy { theirs[$0] == pattern.params[$0] }
        }
    }

    /// What a navigation cached (`cacheNavigation`) of a URL of `pattern` that differs only in params it did not read, from
    /// the root or a segment the page shown shares (`below`: the first it does not).
    private func sharedNavigation(_ pattern: (key: String, params: [String: String]), below depth: Int) -> Entry? {
        let now = NNClientCache.now(CACurrentMediaTime())
        return shells[pattern.key]?.last { e in
            guard e.how == ["navigation"], let payload = e.payload, !payload.isFallback, e.depth <= depth, now < e.expires,
                  let varies = e.shell?.varies, let theirs = e.pattern?.params else { return false }
            return varies.allSatisfy { theirs[$0] == pattern.params[$0] }
        }
    }

    /// A live per-link prefetch of `pattern` (another URL) whose runtime answer read none of the params in which its
    /// URL and this one differ (`Entry.runtimeVaries`), and that starts at `reach` or above.
    private func sharedRuntime(_ pattern: (key: String, params: [String: String]), except entry: Entry, upTo reach: Int) -> Entry? {
        let now = NNClientCache.now(CACurrentMediaTime())
        return entries.values.first { e in
            guard e !== entry, e.kind.isFull, !e.isLoading, e.depth <= reach, now < e.expires, e.payload != nil, let varies = e.runtimeVaries,
                  let theirs = e.pattern, theirs.key == pattern.key else { return false }
            return varies.allSatisfy { theirs.params[$0] == pattern.params[$0] }
        }
    }

    private func touch(_ entry: Entry) {
        clock += 1
        entry.used = clock
    }

    /// Drops what a read would not use (Next evicts expired entries when it reads them) and, over `maxBytes`, the least
    /// recently used entries down to 90 % (lru.ts), with their route trees. Running prefetches stay.
    private func evict() {
        let now = NNClientCache.now(CACurrentMediaTime())
        entries = entries.filter { $0.value.isLoading || now < $0.value.expires }
        trees = trees.filter { now < $0.value.expires }
        patterns = patterns.filter { now < $0.value.expires }
        segments = segments.compactMapValues { list in let kept = list.filter { $0.task != nil || now < $0.expires }; return kept.isEmpty ? nil : kept }
        defer { shells = shells.compactMapValues { list in let kept = list.filter { e in entries.values.contains { $0 === e } }; return kept.isEmpty ? nil : kept } }
        var total = entries.values.reduce(0) { $0 + ($1.bytes?.count ?? 0) }
            + segments.values.joined().reduce(0) { $0 + ($1.result?.bytes.count ?? 0) }
        guard total > Self.maxBytes else { return }
        // least recently used first, route entries and segments alike (a composed entry's bytes are its segments')
        var lru: [(used: Int, entry: String?, segment: (key: String, value: Segment)?)] = []
        for (key, entry) in entries where !entry.isLoading { lru.append((entry.used, key, nil)) }
        for (key, list) in segments { for s in list where s.task == nil { lru.append((s.used, nil, (key, s))) } }
        for item in lru.sorted(by: { $0.used < $1.used }) {
            if let key = item.entry, let entry = entries.removeValue(forKey: key) {
                trees[entry.route] = nil
                total -= entry.bytes?.count ?? 0
            } else if let seg = item.segment {
                segments[seg.key]?.removeAll { $0 === seg.value }
                total -= seg.value.result?.bytes.count ?? 0
            }
            if total <= Self.maxBytes / 10 * 9 { break }
        }
    }

    private func pump() {
        // (an urgent job has bandwidth of its own: up to 12 at once, Next's hasNetworkBandwidth for the Intent priority)
        while let next = queue.first, active.count < (next.urgent ? 12 : Self.maxConcurrent) {
            let job = queue.removeFirst()
            let fresh = Entry(route: job.route, kind: job.kind)
            fresh.linked = true
            if let old = entry(job.route, nextUrl: job.nextUrl), old.isLoading { // a full prefetch replaces an App Shell one
                (fresh.waiting, fresh.waitingStart) = (old.waiting, old.waitingStart)
                (old.waiting, old.waitingStart) = ([], [])
            } else if job.kind.isFull, let old = entry(job.route, nextUrl: job.nextUrl), !old.kind.isFull, old.depth == 0, old.how.last == "loading-boundary",
                      NNClientCache.now(CACurrentMediaTime()) < old.expires {
                job.prior = old.payload
            }
            entries[job.route] = fresh
            touch(fresh)
            active.append(job)
            let generation = generation
            Task { @MainActor in
                await self.run(job, fresh)
                self.active.removeAll { $0 === job }
                self.finishPlanning(job)
                guard generation == self.generation else {
                    // discarded (an invalidate): a navigation waiting for it requests its page
                    fresh.payload = nil
                    let waiting = fresh.waitingStart + fresh.waiting
                    (fresh.waiting, fresh.waitingStart) = ([], [])
                    waiting.forEach { $0(fresh) }
                    return self.pump()
                }
                fresh.isLoading = false
                if !fresh.isReady, job.canceled {
                    self.entries = self.entries.filter { $0.value !== fresh } // canceled: scheduled again when its link returns
                } else if !fresh.isReady {
                    fresh.expires = NNClientCache.now(CACurrentMediaTime()) + Self.rejectionBackoff // retried later
                    // A proxy-only URL can redirect to a page. Schedule that page normally, including its
                    // own tree and query. Never follow a second hop or forward request headers to a Location.
                    if let location = job.redirect, let table = self.bundle?.routeTable,
                       self.entry(job.route, nextUrl: job.nextUrl) === fresh, self.router?.top?.nextUrl == job.nextUrl,
                       let target = NNClientCache.prefetchRedirect(location, from: job.route, table: table, base: NNBasePath.app.path),
                       table.intercept(target, nextUrl: job.nextUrl) == nil {
                        fresh.redirect = (job.nextUrl, target)
                        self.prefetch(target, kind: job.kind, from: job.nextUrl, urgent: job.urgent)
                    }
                }
                if fresh.shell != nil, let key = fresh.pattern?.key { self.shells[key, default: []].append(fresh) }
                let waiting = fresh.waitingStart + fresh.waiting
                (fresh.waiting, fresh.waitingStart) = ([], [])
                waiting.forEach { $0(fresh) } // (without a payload: a navigation waiting for it requests its page)
                self.evict()
                self.pump()
            }
        }
    }

    // MARK: - Requests

    private func run(_ job: Job, _ entry: Entry) async {
        guard let router, let bundle = router.bundle, let origin = bundle.origin else { return }
        let moduleMap = bundle.moduleMap, running = router.deployment, reach = job.base?.depth ?? 0
        entry.pattern = pattern(of: job.route, nextUrl: job.nextUrl)
        do {
            guard let route = try await routeTree(job, entry, origin: origin, moduleMap: moduleMap, running: running), !isCanceled(job) else { return }
            await planInOrder(job)
            guard !job.canceled else { return }
            // (a rewritten URL's segments are keyed by the params the server rendered: what another URL of that page shares)
            if let rendered = route.rendered { entry.pattern = pattern(of: rendered, nextUrl: job.nextUrl).flatMap { Self.fits(route.tree, $0.params) ? $0 : nil } }
            if route.tree.hasClosedParams { entry.pattern = nil } // the server decides which URLs exist: no shell shared
            if route.couldBeIntercepted { entries[Self.key(job.route, job.nextUrl)] = entry; entries[job.route] = nil }
            // a URL the proxy rewrote to the page and query another link's full prefetch rendered: that answer is this
            // URL's too, no request (Next keys a full prefetch by the rendered pathname and search its route tree gives)
            entry.rendered = route.rendered ?? (route.couldBeIntercepted ? nil : job.route)
            if job.kind.isFull, let rendered = route.rendered, let other = entries.values.first(where: {
                $0 !== entry && $0.kind.isFull && $0.rendered == rendered && $0.payload != nil && $0.depth <= reach && NNClientCache.now(CACurrentMediaTime()) < $0.expires
            }) {
                entry.payload = other.payload
                entry.bytes = other.bytes
                entry.depth = other.depth
                entry.expires = other.expires
                entry.how.append("rendered as \(other.route)")
                return
            }
            let pages = Self.leaves(route.tree)
            if pages.contains(where: { $0.hints & NNPrefetchHint.prefetchDisabled != 0 }) { return } // prefetch = 'force-disabled'
            let full = job.kind.isFull
            // Next 16.5's stages (a 16.4 deployment keeps 16.4's rules): `navigation` asks for the Navigation stage
            // NEXT-16.4-ONLY: rules165 (true on 16.5: its three uses below go)
            let rules165 = moduleMap?.hints164 != true, navigation = rules165 && job.kind == .navigation
            let speculativeHint = navigation ? NNPrefetchHint.shouldAttemptStaticNavigation : NNPrefetchHint.shouldAttemptStaticPrefetch
            let attemptStatic = route.tree.hints & (full ? speculativeHint : NNPrefetchHint.shouldAttemptStaticShell) != 0
            var result: Got?
            // the tree named a page the bundle has (a URL the server decides, asked for that: `prefetch`): nothing more to
            // ask; a shell still needs the runtime prefetch of a per-link one
            if attemptStatic, let marker = bundledMarker(job.route, nextUrl: job.nextUrl), !full || marker != UInt8(ascii: "~") { return found(marker, entry) }
            let ppf = route.tree.hints & NNPrefetchHint.subtreeHasPartialPrefetching != 0
            // one static request per segment request key the segment cache does not serve yet (Next: concurrently), the
            // route composed from the segments' responses
            let params = Self.segmentParams(job.route, entry.pattern, route, job.nextUrl)
            var fallback = false // a static answer was an ISR fallback
            var afterRetry = false // 16.5: the per-link runtime request waits for the fallback's retries
            /// `retry`: an ISR fallback's retry (below), past the cache; its segments are kept only when the answer is not one.
            func staticRequest(retry: Bool = false) async -> Got? {
                guard !isCanceled(job) else { return nil }
                let now = NNClientCache.now(CACurrentMediaTime())
                var fetched: [(key: String, segment: Segment)] = []
                let keys = Self.staticKeys(route.tree)
                func start(_ key: String) -> Segment {
                    entry.how.append(retry ? "retry \(key)" : "static \(key)")
                    let s = Segment(params: NNClientCache.ownParams(key, params, name: Self.safeName), deployment: bundle.key)
                    fetched.append((key, s))
                    clock += 1
                    s.used = clock
                    segments[key, default: []].append(s)
                    let header = key.hasSuffix("/_head") ? "/_head" : key, staleTimes = bundle.manifest.staleTimes?.static
                    s.task = Task { @MainActor in
                        let headers = ["Next-Router-Prefetch": "1", "Next-Router-Segment-Prefetch": header, "Next-Url": job.nextUrl]
                        var got: (payload: NNRoutePayload, bytes: FlightPayloadBytes)?
                        if header == "/_head" { // (the head's response has no segment tree)
                            await self.acquire(job)
                            defer { self.release() }
                            if let r = try? await Self.get(job.route, origin: origin, headers: headers, moduleMap: moduleMap, running: running) { got = (r.payload, r.bytes) }
                        } else {
                            got = try? await self.fetch(job, origin: origin, moduleMap: moduleMap, running: running, headers: headers)
                        }
                        s.result = got
                        s.varies = got?.payload.varyParams
                        s.expires = NNClientCache.now(CACurrentMediaTime())
                            + (got.map { NNClientCache.prefetchStaleTime($0.payload.staleTime, static: staleTimes) } ?? Self.rejectionBackoff)
                        s.task = nil
                    }
                    return s
                }
                // a Shell phase (a Partial Prefetching route's auto link) waits for another URL's request of the segment and
                // takes its App Shell (Next's shell entries have no params); its own request only when that has none for it
                let shellPhase = ppf && !full && !retry
                var started: [(segment: Segment, others: Bool)] = []
                for key in keys {
                    let own = NNClientCache.ownParams(key, params, name: Self.safeName)
                    if !retry, let hit = segments[key]?.last(where: { $0.serves(own, at: now, deployment: bundle.key) }) {
                        entry.how.append("cached \(key)")
                        clock += 1
                        hit.used = clock
                        started.append((hit, false))
                    } else if shellPhase, entry.pattern != nil, let other = segments[key]?.last(where: { $0.task != nil && $0.deployment == bundle.key && $0.params["\u{0}url"] == nil })
                                ?? shellPart(key, own, now)?.0 {
                        started.append((other, true))
                    } else {
                        started.append((start(key), false))
                    }
                }
                var parts: [(payload: NNRoutePayload, bytes: FlightPayloadBytes)] = []
                for (i, (s, others)) in started.enumerated() {
                    await s.task?.value
                    guard others else { if let r = s.shown(moduleMap) { parts.append(r) }; continue }
                    let own = NNClientCache.ownParams(keys[i], params, name: Self.safeName), later = NNClientCache.now(CACurrentMediaTime())
                    if s.serves(own, at: later, deployment: bundle.key), let r = s.shown(moduleMap) {
                        entry.how.append("cached \(keys[i])")
                        parts.append(r)
                    } else if let r = s.shellPart(for: own, at: later, deployment: bundle.key, moduleMap) {
                        entry.how.append("shell of \(keys[i])")
                        entry.source = .prefetch
                        parts.append(r)
                    } else {
                        guard !isCanceled(job) else { return nil }
                        let mine = start(keys[i])
                        await mine.task?.value
                        if let r = mine.shown(moduleMap) { parts.append(r) }
                    }
                }
                let got: Got? = parts.count < started.count ? nil
                    : parts.count == 1 ? (parts[0].payload, parts[0].bytes, 0) : Flight.compose(parts.map(\.payload), keys: keys).map { ($0, nil, 0) }
                if retry { // the fallback's segments give way to the rendered page's; a fallback again is dropped
                    let rendered = got.map { !$0.payload.isFallback } ?? false
                    for (key, s) in fetched { segments[key]?.removeAll { rendered ? $0 !== s && $0.params == s.params : $0 === s } }
                } else if got?.payload.isFallback == true {
                    fallback = true
                }
                return got
            }
            func runtimeRequest(_ prefetch: String?, whole: Bool = false, over prior: Base? = nil) async throws -> Got? {
                guard !isCanceled(job) else { return nil }
                // a runtime prefetch on a Partial Prefetching route asks from the first segment the page shown lacks (`Base`);
                // `prior`: a prefetch of the URL in its place (the answer laid over it is the whole route's: depth 0)
                let base = whole ? nil : prior ?? (ppf && (prefetch == "2" || prefetch == "3" || prefetch == "4") ? job.base.flatMap { NNSegments.onChildrenChain(route.tree, above: $0.depth) ? $0 : nil } : nil)
                var headers = ["Next-Router-State-Tree": base.map { $0.segments.routerStateTree(refetchAt: $0.depth) } ?? Self.wholeRouteStateTree,
                               "Next-Url": job.nextUrl]
                if let prefetch { headers["Next-Router-Prefetch"] = prefetch }
                entry.source = .prefetch
                entry.how.append((["2": "runtime", "3": "runtime-shell", "4": "runtime-navigation", "1": "loading-boundary"][prefetch ?? ""] ?? "full") + (base.map { " from \($0.depth)" } ?? ""))
                guard var got = try await fetch(job, origin: origin, moduleMap: moduleMap, running: running, headers: headers,
                                                whole: base == nil && !ppf && route.rendered == nil && !route.couldBeIntercepted ? entry : nil,
                                                started: { [weak self, weak entry] in if let entry { self?.started(entry) } }) else { return nil }
                // the answer from that segment down: the entry starts there (`Entry.depth`), so that a navigation which brings
                // the layouts above it in asks for them (Next caches the segments the answer holds: the layouts' dynamic
                // data is the page's that shows it). Laid over them for the boundary it goes in (its loading.tsx), its own
                // route data kept. A whole route's answer is one; one that starts elsewhere (a rewrite to other segments):
                // the whole route is asked instead
                guard let base, !NNSegments.holdsWhole(got.payload, depth: base.depth) else { return (got.payload, got.bytes, 0) }
                guard let laid = NNSegments.graft(got.payload, into: base.payload, depth: base.depth, boundaries: false) else {
                    entry.how.append("not from \(base.depth)")
                    return try await runtimeRequest(prefetch, whole: true)
                }
                got.payload.tree = laid.tree
                got.payload.head = laid.head
                got.payload.resources = laid.resources
                got.payload.clientModules = laid.clientModules
                // the shown layouts' params are part of what it shows: another URL of the pattern shares it only with them
                if got.payload.varyParams != nil {
                    got.payload.varyParams?.formUnion(base.segments.segments.prefix(base.depth - 1).compactMap { $0.type == nil ? nil : $0.name })
                }
                return (got.payload, got.bytes, prior == nil ? base.depth : 0)
            }
            // Another URL's per-link prefetch whose runtime answer read none of the params this URL differs in: its answer is
            // this URL's too, no request (Next writes a runtime prefetch's segments under their vary paths, cache.ts
            // writeSeedDataIntoCache; a later link's walk finds every segment Fulfilled and spawns nothing)
            if ppf, full, let pattern = entry.pattern, let other = sharedRuntime(pattern, except: entry, upTo: reach), let payload = other.payload {
                entry.payload = payload
                entry.bytes = other.bytes
                entry.depth = other.depth
                entry.expires = other.expires
                entry.source = .prefetch
                entry.how.append("runtime of \(other.route)")
                return
            }
            // Another URL of the pattern holds an App Shell that read none of the params this URL differs in: it is this
            // URL's too (Next's vary paths), no request; a per-link prefetch still makes its own.
            var shared: Got?
            if ppf, let pattern = entry.pattern, let source = sharedShell(pattern, upTo: reach), let shell = shellPayload(source) {
                shared = (shell.payload, shell.bytes, source.shell?.depth ?? 0)
                entry.how.append("shell of \(source.route)")
                entry.source = .prefetch
                if !full {
                    entry.payload = shell.payload
                    entry.bytes = shell.bytes
                    entry.depth = source.shell?.depth ?? 0
                    entry.expires = source.expires
                    return
                }
            }
            let sharesShell = shared != nil
            /// A static answer leaves the per-link prefetch nothing to add unless it says a runtime request returns more
            /// (`u`; an ISR fallback says so unless `ensureStatic = "prefetch"` forbids runtime prefetches), or, without
            /// that verdict, it is an ISR fallback. Next 16.5: the Prefetch stage reads `u` as of `a[1]` (an answer whose
            /// runtime part comes after it satisfies `prefetch={true}`: Completeness CacheComplete), the Navigation stage
            /// the whole answer's.
            func needsRuntime(_ p: NNRoutePayload) -> Bool {
                guard !p.isComplete else { return false }
                let u = p.needsRuntimeRequest ?? p.isFallback
                return rules165 && !navigation && !p.isFallback ? u && p.prefetchNeedsRuntime != false : u
            }
            if ppf {
                // Next's scheduler on a Partial Prefetching route: the Shell phase (the App Shell: static when the hints
                // allow, else a runtime shell `3`), then for `prefetch={true}` the Speculative phase (the link's own: a
                // static attempt where the shell was a runtime one and the hints allow, then a runtime prefetch `2`
                // unless a static answer is all there is). Both responses are requests Chrome makes.
                let staticShellHint = route.tree.hints & NNPrefetchHint.shouldAttemptStaticShell != 0
                let staticPrefetchHint = route.tree.hints & speculativeHint != 0
                result = staticShellHint && !sharesShell ? await staticRequest() : nil
                let shellWasStatic = result != nil
                if result == nil, !sharesShell, !(full && staticShellHint) { result = try await runtimeRequest("3") }
                if let r = result, let bytes = r.bytes, entry.pattern != nil {
                    // what other URLs of the pattern may share: a static response's part before its shell boundary, a
                    // runtime shell whole
                    let boundary = shellWasStatic ? r.payload.shellBoundary : nil
                    if let varies = shellWasStatic ? r.payload.shellVaryParams : r.payload.varyParams {
                        entry.shell = (r.payload, bytes, boundary, varies, r.depth)
                    }
                }
                // a complete App Shell (a runtime one without holes: `#`) is the whole page: nothing left to prefetch
                let shellComplete = result.map { $0.payload.isComplete && $0.payload.isPartial != true && !$0.payload.isFallback } ?? false
                if full, !shellComplete {
                    var speculative: Got?
                    // the static bytes stand for the link's own prefetch only where its hint allows a static one
                    var needs = shellWasStatic && staticPrefetchHint ? result.map { needsRuntime($0.payload) } ?? true : true
                    if !shellWasStatic, staticPrefetchHint, let s = await staticRequest() {
                        speculative = s
                        needs = needsRuntime(s.payload)
                    }
                    // 16.5: after an ISR fallback the retries come first (Next's pending revalidation entries block the
                    // runtime batch); the runtime request follows them, below
                    if needs, rules165, fallback { needs = false; afterRetry = true }
                    if needs, let r = try await runtimeRequest(navigation ? "4" : "2") {
                        speculative = r
                        entry.runtimeVaries = entry.pattern == nil || r.payload.isFallback ? nil : r.payload.varyParams
                    }
                    if let speculative { result = speculative } else if result == nil { result = shared }
                }
            } else {
                // (a `prefetch={true}` link here is Next's Full strategy, one dynamic request: static requests are an auto
                // link's, as Next attempts them only on Partial Prefetching routes; a static attempt for it was served by
                // another URL's cached segment and made no request: optimistic-routing's rewrite detection (prefetch))
                // (what a navigation, or the launch, cached of another URL of the pattern that agrees in the params it read:
                // Next's static walk finds those segments under their vary paths, the request tree starting where theirs did)
                if attemptStatic, !full, let pattern = entry.pattern, let other = sharedNavigation(pattern, below: job.base?.depth ?? 1) {
                    entry.payload = other.payload
                    entry.bytes = other.bytes
                    entry.depth = other.depth
                    entry.linked = false
                    entry.expires = other.expires
                    entry.how = other.how
                    return
                }
                if attemptStatic, !full { result = await staticRequest() }
                // a `prefetch={true}` link to a URL an auto link prefetched to its loading boundary asks from the first
                // segment that answer lacks and lays its answer over it (Next's pingRouteTreeAndIncludeDynamicData: no
                // `refetch` marker on a segment its cache holds; the server leaves out the layouts: force-stale)
                if full, let prior = job.prior, let segments = NNSegmentPath(route: job.route, table: router.bundle?.routeTable),
                   let from = NNSegments.refetchDepth(prior, from: 1, page: segments.segments.count), NNSegments.onChildrenChain(route.tree, above: from) {
                    result = try await runtimeRequest(nil, over: Base(payload: prior, segments: segments, depth: from))
                }
                // Without Partial Prefetching on the route (Next's scheduler: no SubtreeHasPartialPrefetching hint) a link
                // prefetches to its loading boundary (`1`) and `prefetch={true}` the whole page (no prefetch header): a
                // server without runtime prefetching answers `2` / `3` with nothing (commerce G15)
                if result == nil { result = try await runtimeRequest(full ? nil : "1") }
            }
            guard let result else { return }
            // a predicted tree whose answer rendered other params (a rewrite that keeps the URL's shape): the pattern is
            // not predicted again and this URL's route resolved by the server (Next: hasDynamicRewrite, a new task)
            if entry.how.contains("predicted tree"), let pattern = entry.pattern, let rendered = result.payload.routeTree,
               !Self.fits(rendered, pattern.params, whole: false) {
                mispredict(pattern.key)
                entry.how = ["mispredicted"]
                entry.payload = nil
                entry.shell = nil
                return await run(job, entry)
            }
            if !NNRouteFetch.isCompatible(result.payload), let bundled = bundleKey(job.route, nextUrl: job.nextUrl).flatMap({ bundle.payload(route: $0) }) {
                // version skew (SPEC §4.1): the deployment's page needs client components this build lacks, so the
                // bundle's copy shows, as NNRouter.refresh keeps it
                entry.bundled = bundled.read(0..<min(1, bundled.count)) == [UInt8(ascii: "#")]
                entry.source = .embedded
                entry.how.append("bundle: the server's page needs client components this build lacks")
                entry.expires = NNClientCache.now(CACurrentMediaTime()) + staticStaleTime
                return
            }
            entry.payload = result.payload
            entry.bytes = result.bytes
            entry.depth = result.depth
            entry.expires = NNClientCache.now(CACurrentMediaTime()) + NNClientCache.prefetchStaleTime(result.payload.staleTime, static: bundle.manifest.staleTimes?.static)
            guard fallback else { return }
            // An ISR fallback (the param was not prerendered): the same static request again every 2 s, up to 3 times,
            // until the server has rendered the page (Next's retryUpgradeableFallbackPrefetch); the rendered segments
            // replace the fallback's, and the link's entry when it holds the fallback (not a runtime prefetch's page).
            // Its link leaving the viewport (a navigation, an unmount) stops it, as Next's task.isCanceled check.
            let generation = generation
            retrying.append(job)
            Task { @MainActor in
                defer { self.retrying.removeAll { $0 === job } }
                var rendered: Got?
                for _ in 0..<3 {
                    await Self.sleep(2)
                    guard generation == self.generation, !job.canceled else { return }
                    guard let got = await staticRequest(retry: true), !got.payload.isFallback else { continue }
                    if entry.payload?.isFallback == true, self.entries.values.contains(where: { $0 === entry }) {
                        entry.payload = got.payload
                        entry.bytes = got.bytes
                        entry.depth = 0
                        entry.expires = NNClientCache.now(CACurrentMediaTime()) + NNClientCache.prefetchStaleTime(got.payload.staleTime, static: bundle.manifest.staleTimes?.static)
                    }
                    rendered = got
                    break
                }
                // Next 16.5: the per-link prefetch's runtime request, once the retries gave up or the page they got still
                // needs one (es-prefetch's does not)
                guard afterRetry, generation == self.generation, !job.canceled, rendered.map({ needsRuntime($0.payload) }) ?? true,
                      let r = try? await runtimeRequest(navigation ? "4" : "2"), self.entries.values.contains(where: { $0 === entry }) else { return }
                entry.payload = r.payload
                entry.bytes = r.bytes
                entry.depth = r.depth
                entry.expires = NNClientCache.now(CACurrentMediaTime()) + NNClientCache.prefetchStaleTime(r.payload.staleTime, static: bundle.manifest.staleTimes?.static)
                entry.runtimeVaries = entry.pattern == nil || r.payload.isFallback ? nil : r.payload.varyParams
            }
        } catch {
            NSLog("next-native: prefetch of %@ failed: %@", NNRouteFetch.logged(job.route), error.localizedDescription)
        }
    }

    /// The route's tree (cached for the static stale time). Nil when the server answers with a redirect or an error,
    /// or from another deployment. A safe local redirect can schedule a separate destination job.
    private func routeTree(_ job: Job, _ entry: Entry, origin: URL, moduleMap: NNModuleMap?, running: NNRouteFetch.Running?) async throws -> RouteTree? {
        let now = NNClientCache.now(CACurrentMediaTime())
        if let cached = trees[Self.key(job.route, job.nextUrl)] ?? trees[job.route], now < cached.expires { return cached }
        if var predicted = predictedTree(entry.pattern, for: job.route, prefetch: true), now < predicted.expires {
            entry.how.append("predicted tree")
            predicted.rendered = nil // (another URL's rewrite: this one's is not known)
            return predicted
        }
        let headers = ["Next-Router-Prefetch": "1", "Next-Router-Segment-Prefetch": "/_tree", "Next-Url": job.nextUrl]
        await acquire(job, tree: true)
        defer { release() }
        guard let (payload, _, response) = try await Self.get(job.route, origin: origin, headers: headers, moduleMap: moduleMap, running: running, treeJob: job),
              let tree = payload.routeTree else { return nil }
        let vary = response.value(forHTTPHeaderField: "Vary")?.lowercased() ?? ""
        var route = RouteTree(tree: tree, expires: NNClientCache.now(CACurrentMediaTime()) + staticStaleTime, couldBeIntercepted: vary.contains("next-url"),
                              path: NNRouteTable.split(job.route).path)
        if !route.couldBeIntercepted {
            route.rendered = NNClientCache.renderedURL(job.route, rewrittenPath: response.value(forHTTPHeaderField: "x-nextjs-rewritten-path")
                .map { NNBasePath.routeIfBelow($0, base: NNBasePath.app.path) }, rewrittenQuery: response.value(forHTTPHeaderField: "x-nextjs-rewritten-query"))
        }
        trees[route.couldBeIntercepted ? Self.key(job.route, job.nextUrl) : job.route] = route // per page when intercepted
        // learned for the pattern unless the server rewrote the URL (a proxy) or the tree does not fit it (this URL's own
        // route only, as Next's handleMismatchDueToRewrite: the pattern stays predictable), the answer varies on the
        // current page or the route has closed params
        if let pattern = entry.pattern, !route.couldBeIntercepted, !tree.hasClosedParams {
            if route.rendered != nil || !Self.fits(tree, pattern.params) {
                entry.pattern = nil
            } else {
                patterns[pattern.key] = route
            }
        }
        return route
    }

    private func fetch(_ job: Job, origin: URL, moduleMap: NNModuleMap?, running: NNRouteFetch.Running?, headers: [String: String],
                       whole: Entry? = nil, started: (@MainActor @Sendable () -> Void)? = nil) async throws -> (payload: NNRoutePayload, bytes: FlightPayloadBytes)? {
        await acquire(job)
        defer { release() }
        guard let (payload, bytes, _) = try await Self.get(job.route, origin: origin, headers: headers, moduleMap: moduleMap,
                                                         running: running, whole: whole, started: started),
              !payload.tree.isEmpty else { return nil }
        return (payload, bytes)
    }

    /// A prefetch's payload, its response's bytes (nil: composed from several responses) and the depth it starts at.
    private typealias Got = (payload: NNRoutePayload, bytes: FlightPayloadBytes?, depth: Int)

    /// The segment cache's keys a static prefetch of `tree` requests: its segment request keys and, when no page carries
    /// the head (`HeadOutlined`, or no `HeadInlinedIntoSelf` page: prefetch inlining off), the head's (its page's key +
    /// `/_head`; Next's getHeadRequestKey; the request asks for `/_head`).
    static func staticKeys(_ tree: NNRouteTree) -> [String] {
        let keys = segmentRequestKeys(tree)
        guard tree.hints & NNPrefetchHint.headOutlined != 0 || !leaves(tree).contains(where: { $0.hints & NNPrefetchHint.headInlinedIntoSelf != 0 }),
              let page = keys.first(where: { $0.hasSuffix("__PAGE__") }) ?? keys.last else { return keys }
        return keys + [page + "/_head"]
    }

    /// What a segment response of `route` may be shared on: its pattern's params (`?` the query), else the URL; the
    /// current page too when the route tree varies on it (interception routes).
    private static func segmentParams(_ route: String, _ pattern: (key: String, params: [String: String])?, _ tree: RouteTree, _ nextUrl: String) -> [String: String] {
        var params = pattern?.params ?? ["\u{0}url": route]
        if tree.couldBeIntercepted { params["\u{0}next"] = nextUrl }
        return params
    }

    // MARK: - Protocol

    /// The router state tree of a request for the whole route (the root segment refetches; `prepareFlightRouterStateForRequest`).
    static let wholeRouteStateTree = encodeURIComponent(#"["",{"children":["__PAGE__",{}]},null,"refetch"]"#)

    /// Next's `_rsc` value: SHA-256 of the router headers, 96 bits, base64url (`computeCacheBustingSearchParam`).
    nonisolated static func cacheBustingParam(_ headers: [String: String]) -> String {
        let prefetch = headers["Next-Router-Prefetch"], segment = headers["Next-Router-Segment-Prefetch"]
        let tree = headers["Next-Router-State-Tree"], nextUrl = headers["Next-Url"]
        if prefetch == nil || prefetch == "0", segment == nil, tree == nil, nextUrl == nil { return "" }
        let input = [prefetch ?? "0", segment ?? "0", tree ?? "0", nextUrl ?? "0"].joined(separator: ",")
        return base64url(Data(SHA256.hash(data: Data(input.utf8)).prefix(12)))
    }

    /// The `Next-Router-Segment-Prefetch` keys a static prefetch of `tree` requests: every segment not inlined into
    /// its child, pages always (`createSegmentRequestKeyPart`, `appendSegmentRequestKeyPart`; the root is `/_index`).
    static func segmentRequestKeys(_ tree: NNRouteTree) -> [String] {
        var keys: [String] = []
        func walk(_ node: NNRouteTree, _ key: String) {
            if node.slots.isEmpty || node.hints & NNPrefetchHint.inlinedIntoChild == 0 { keys.append(key.isEmpty ? "/_index" : key) }
            for slot in node.slots {
                let part = requestKeyPart(slot.node)
                walk(slot.node, key + "/" + (slot.key == "children" ? part : "@\(safeName(slot.key))/\(part)"))
            }
        }
        walk(tree, "")
        return keys
    }

    static func requestKeyPart(_ node: NNRouteTree) -> String {
        if let type = node.paramType { return "$\(type)$\(safeName(node.segment))" }
        return node.segment == "/_not-found" ? "_not-found" : safeName(node.segment)
    }

    /// `encodeToFilesystemAndURLSafeString`: simple names as they are, others `!` + base64url.
    private static func safeName(_ value: String) -> String {
        let simple = !value.isEmpty && value.unicodeScalars.allSatisfy { ($0.isASCII && ($0.properties.isAlphabetic || ("0"..."9").contains($0))) || "-_@".unicodeScalars.contains($0) }
        return simple ? value : "!" + base64url(Data(value.utf8))
    }

    nonisolated private static func base64url(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// JavaScript's encodeURIComponent.
    private static func encodeURIComponent(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")) ?? s
    }

    private static func leaves(_ node: NNRouteTree) -> [NNRouteTree] {
        node.slots.isEmpty ? [node] : node.slots.flatMap { leaves($0.node) }
    }

    private static func isFlight(_ response: HTTPURLResponse) -> Bool {
        response.value(forHTTPHeaderField: "Content-Type")?.contains("text/x-component") == true
    }

    /// One prefetch request (buffered, like the browser's; redirects are not followed), parsed: nil unless it is a 200
    /// Flight response that names the deployment the app runs (`running`, `NNRouteFetch.other`). `started`: called (main)
    /// when its response's headers come.
    private static func get(_ route: String, origin: URL, headers: [String: String], moduleMap: NNModuleMap?, running: NNRouteFetch.Running?,
                            treeJob: Job? = nil, whole: Entry? = nil, started: (@MainActor @Sendable () -> Void)? = nil) async throws
        -> (payload: NNRoutePayload, bytes: FlightPayloadBytes, response: HTTPURLResponse)? {
        let hash = cacheBustingParam(headers)
        guard let url = URL(string: NNBasePath.server(route + (route.contains("?") ? "&" : "?") + "_rsc=" + hash), relativeTo: origin) else {
            throw NNRouteFetch.Failure(message: "invalid route \(route)")
        }
        var request = URLRequest(url: url.absoluteURL)
        request.timeoutInterval = 15 // a tap waits only for a response not started yet, then requests the page (Android NNPrefetch)
        request.setValue("1", forHTTPHeaderField: "RSC")
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        NNDeployments.pin(&request)
        let page: Int?
        (request, page) = await NNPageFetch.decorated(request) // through a page script's window.fetch, as in Chrome
        let sent = whole == nil ? nil : Int64(Date().timeIntervalSince1970 * 1000)
        let data: Data, response: URLResponse
        do { (data, response) = try await NNPrefetchRequest.load(request, started: started) } catch { NNPageFetch.answered(page, nil); throw error }
        NNPageFetch.answered(page, response)
        guard let http = response as? HTTPURLResponse else { throw NNRouteFetch.Failure(message: "GET \(url): no HTTP response") }
        NNScriptCookies.received(http)
        if let treeJob, [307, 308].contains(http.statusCode), let location = http.value(forHTTPHeaderField: "Location"),
           http.value(forHTTPHeaderField: "Set-Cookie") == nil, http.value(forHTTPHeaderField: "Cache-Control") == nil,
           http.value(forHTTPHeaderField: "Vary") == nil {
            treeJob.redirect = location
        }
        guard http.statusCode == 200, isFlight(http) else { return nil }
        // the app's proxy rewrote the URL: the route table learns it before a navigation shows this answer, so
        // next/navigation reports the rendered page's params from the first frame (NNRouter.learn)
        if let rewritten = http.value(forHTTPHeaderField: "x-nextjs-rewritten-path").map({ NNBasePath.routeIfBelow($0, base: NNBasePath.app.path) }),
           !NNRouteTable.isInterceptionPath(rewritten) {
            NNAppShell.router?.bundle?.routeTable?.learnProxyRewrite(path: route, to: rewritten)
        }
        // Kept for the entry's life: a copy of its own size (the body grew by appending; a Data of the connection's
        // receive buffers, dispatch data ~20 KB each, kept 9.3 MB for 1.2 MB of payloads on the Shop's tour).
        let bytes = FlightDataBytes(data.withUnsafeBytes { Data($0) })
        // Parse the HTTP freshness deadline alongside Flight, off the main thread.
        let (parsed, until) = try await Task.detached(priority: .utility) { () -> (NNRoutePayload, Int64) in
            let payload = try Flight.parse(bytes, moduleMap: moduleMap, varyParams: true)
            guard let sent, payload.kind == .initial, http.value(forHTTPHeaderField: "x-nextjs-rewritten-path") == nil,
                  http.value(forHTTPHeaderField: "x-nextjs-rewritten-query") == nil else { return (payload, 0) }
            return (payload, NNLaunchCache.sharedUntil(http, sent: sent, prefetch: true) ?? 0)
        }.value
        var payload = parsed
        payload.staleTime = payload.staleTime ?? NNClientCache.headerStaleTime(http.value(forHTTPHeaderField: "x-nextjs-stale-time"))
        guard NNRouteFetch.other(http.value(forHTTPHeaderField: "x-nextjs-deployment-id"), payload, running: running) == nil else { return nil }
        whole?.publicUntil = until
        return (payload, bytes, http)
    }

    /// `seconds` on the clock the cache reads (NNClientCache.now): a test script's fixed clock moves only with its steps,
    /// as Next's timers run on Playwright's fake clock (prefetch-fallback-retry's fast-forwarded retries). Android twin.
    private static func sleep(_ seconds: Double) async {
        guard let start = NNClientCache.testNow else { try? await Task.sleep(nanoseconds: UInt64(seconds * 1e9)); return }
        while let now = NNClientCache.testNow, now < start + seconds { try? await Task.sleep(nanoseconds: 50_000_000) }
    }

    private static func parse(_ bytes: FlightPayloadBytes, _ moduleMap: NNModuleMap?) async throws -> NNRoutePayload {
        try await Task.detached(priority: .utility) { try Flight.parse(bytes, moduleMap: moduleMap, varyParams: true) }.value
    }
}

/// One prefetch request's whole body (redirects not followed; `data(for:)` tells nothing before the end), `started`
/// called when it streams: its body still incomplete 100 ms after its first bytes (a response that comes whole, as a
/// held one router-act fulfils, is not a stream: a navigation waits for it; Android NNPrefetch.request).
/// Its callbacks come one at a time on the session's queue; the continuation and the outcome are under `lock`: a task
/// cancelled before its request started completes on that queue, possibly before `wait` installs the continuation
/// (stability-native ios §4).
final class NNPrefetchRequest: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private var data = Data(), response: URLResponse?
    private let started: (@MainActor @Sendable () -> Void)?
    private let lock = NSLock()
    /// Under `lock`: the waiting continuation, or the outcome when it came first.
    private var done: CheckedContinuation<(Data, URLResponse), Error>?
    private var outcome: Result<(Data, URLResponse), Error>?

    init(_ started: (@MainActor @Sendable () -> Void)?) { self.started = started }

    static func load(_ request: URLRequest, started: (@MainActor @Sendable () -> Void)?) async throws -> (Data, URLResponse) {
        let delegate = NNPrefetchRequest(started), task = NNRouteFetch.session.dataTask(with: request)
        task.delegate = delegate
        return try await withTaskCancellationHandler { try await delegate.wait(task) } onCancel: { task.cancel() }
    }

    /// Starts `task` and returns its outcome (at once when it already completed: cancelled before it started).
    func wait(_ task: URLSessionTask) async throws -> (Data, URLResponse) {
        try await withCheckedThrowingContinuation { continuation in
            let came: Result<(Data, URLResponse), Error>? = lock.withLock {
                if outcome == nil { done = continuation }
                return outcome
            }
            if let came { continuation.resume(with: came) } else { task.resume() }
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? {
        nil
    }

    // (the completion-handler form: on the session's queue, as the other callbacks; an async one runs on the
    // concurrency pool)
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        self.response = response
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        if self.data.isEmpty, let started {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [self] in
                if lock.withLock({ outcome == nil }) { MainActor.assumeIsolated { started() } }
            }
        }
        self.data.append(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let result: Result<(Data, URLResponse), Error> = if let error { .failure(error) } else if let response { .success((data, response)) }
            else { .failure(URLError(.badServerResponse)) }
        let continuation: CheckedContinuation<(Data, URLResponse), Error>? = lock.withLock {
            guard outcome == nil else { return nil }
            outcome = result
            defer { done = nil }
            return done
        }
        continuation?.resume(with: result)
    }
}

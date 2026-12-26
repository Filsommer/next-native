// App shell around the first screen: navigation stack, dev client, OTA refresh, agent automation (DEBUG builds).
// NNLaunch asks it where the first screen comes from and hands over that screen's payload.

import UIKit

@MainActor
enum NNAppShell {
    /// The running navigation stack (automation and deep links reach the app through it).
    private(set) static var router: NNRouter?
    private static var started = false

    /// Bundle of the first screen. A dev session with a companion can start without one.
    nonisolated static var launchBundleRoot: URL? {
        #if DEBUG
        if let dev = NNDevConfig.current {
            return dev.launchBundleRoot(cached: NNDevCache.bundleRoot, embedded: NNBundle.embeddedRoot)
        }
        #endif
        return NNBundle.embeddedRoot
    }

    nonisolated static func initialRoute(_ bundle: NNBundle) -> String {
        #if DEBUG
        if let route = NNDevConfig.current?.initialRoute { return route }
        #endif
        // `-NNInitialRoute /path` (release too): screenshots and benchmarks of one page without a deep link's prompt
        // (a server path below next.config basePath too: `/docs/x` is `/x`)
        if let route = UserDefaults.standard.string(forKey: "NNInitialRoute"), route.hasPrefix("/"), !route.hasPrefix("//") { return NNBasePath.routeIfBelow(route, base: NNBasePath.app.path) }
        return bundle.manifest.initialRoute
    }

    /// Payload shown without network, and the module map of its Flight ids: the initial payload of a deployment adopted
    /// over the air (SPEC §15), or the prerendered route (the embedded deployment's). Dev: none (the dev cache keeps the
    /// bundle, not pages): the route streams from `next dev` like Chrome's reload, its loading state first.
    nonisolated static func instantPayload(route: String, bundle: NNBundle) -> (bytes: FlightPayloadBytes, source: NNPage.Source, map: NNModuleMap?)? {
        if let data = NNDeployments.initialPayload(route: route, bundle: bundle) { return (FlightDataBytes(data), .cache, bundle.moduleMap) }
        return bundle.payload(route: route).map { ($0, .embedded, bundle.payloadMap) }
    }

    /// A release launch whose first frame has nothing to draw: the launch route is not in the bundle (no prerender, no
    /// adopted shell) and comes from the app's server. The splash stays until it paints (NNSplash.holdsPaint). Dev
    /// shows its own overlays.
    static var launchAwaitsServer: Bool {
        #if DEBUG
        if NNDevConfig.current != nil { return false }
        #endif
        guard let router, router.dev == nil, router.bundle?.origin != nil, let top = router.top else { return false }
        return top.payload == nil
    }

    /// Root controller for a launch with a bundle. Without an initial payload the page loads it after the first frame.
    /// `fragment`: a deep link's `#…`, the page opens scrolled to it (NNPage.opens(at:), before anything shows).
    static func rootController(route: String, bundle: NNBundle,
                               initial: (payload: NNRoutePayload, bytes: FlightPayloadBytes, source: NNPage.Source)?, fragment: String? = nil) -> UIViewController {
        NNScreenMarks.configure(bundle)
        let page = NNPage(route: route, segments: bundle.routeTable.map { NNSegmentPath(route: route, table: $0) ?? .notFound }, depth: 0, entry: .initial)
        if let fragment { page.opens(at: fragment) }
        launchRoute = route
        let router = install(NNRouter(first: page, bundle: bundle))
        if let initial { page.show(initial.payload, bytes: initial.bytes, source: initial.source) }
        if let server = testArgument("NNServerUrl") { bundle.origin = URL(string: server) } // testing OTA
        if initial == nil { NNFirstFrame.after(didShowFirstFrame) }
        return router
    }

    /// A launch argument that steers the server, the update gate or adoption (`-NNServerUrl`, `-NNStoreLookup`,
    /// `-NNResumeMinutes`): DEBUG and NN_TEST_HOOKS builds only, as Android reads those extras only when debuggable
    /// (security-review F1; launch arguments reach a release app only from Xcode / simctl / devicectl).
    nonisolated static func testArgument(_ key: String) -> String? {
        #if DEBUG || NN_TEST_HOOKS
        UserDefaults.standard.string(forKey: key)
        #else
        nil
        #endif
    }

    /// Root controller when the shell has no bundle yet (dev shell before it connects), or nil to show the default
    /// message.
    static func rootControllerWithoutBundle(route: String?) -> UIViewController? {
        #if DEBUG
        guard let config = NNDevConfig.current else { return NNGo.enabled ? NNGo.home() : nil } // Next Native Go: its home
        let page = NNPage(route: route ?? config.initialRoute ?? "/", segments: nil, depth: 0, entry: .initial)
        let router = install(NNRouter(first: page, bundle: nil))
        page.showLoading()
        NNFirstFrame.after(didShowFirstFrame)
        return router
        #else
        return nil
        #endif
    }

    #if DEBUG
    /// Next Native Go opens a project (NNGo.start): a first screen for its dev config, as at a launch.
    static func restartForGo() -> UIViewController? {
        started = false
        firstFrameWork = []
        return rootControllerWithoutBundle(route: nil)
    }

    /// Next Native Go's "Go home": the project's navigation stack goes.
    static func leaveForGo() {
        router = nil
        started = false
    }
    #endif

    /// Runs `action` after the first layout of the first page's content (the launch probe's content-ready mark). A
    /// launch route the bundle lacks (`bake: "none"`, a dynamic route) streams in: its snapshots and loading state are
    /// not its content yet, as for NNScreenMarks.
    static func afterFirstContentLayout(_ action: @escaping () -> Void) {
        func wait(_ page: NNPage?) { page?.onNextLayout = { [weak page] in page?.source == .loading ? wait(page) : action() } }
        wait(router?.top)
    }

    /// After the first frame (never before it): connect the dev client, or refresh the route from the server (OTA).
    /// Work that must not delay the first frame (an iPad screen taking the hardware keyboard's commands): now if the
    /// first frame is on screen, else right after it.
    static func afterFirstFrame(_ action: @escaping () -> Void) {
        if started { action() } else { firstFrameWork.append(action) }
    }

    private static var firstFrameWork: [() -> Void] = []
    /// The route the launch opened: a launch redirect moves the page shown before the first frame's latest check.
    private static var launchRoute: String?

    static func didShowFirstFrame() {
        guard !started, let router, let top = router.top else { return }
        started = true
        NNSplash.firstFrame()
        let work = firstFrameWork
        firstFrameWork = []
        work.forEach { $0() }
        #if DEBUG
        if let config = NNDevConfig.current {
            NNDevClient.start(config: config, router: router)
            return
        }
        #endif
        let shown = top.payload != nil
        if !shown { router.load(top) }
        NNDeployments.shared.launched(router, route: launchRoute ?? top.route) // SPEC §15: the latest check, after the first frame
        // (after it: the bundled page's revalidation shares that check; asked before `launched` registered the router,
        // NNDeployments answered "unreachable" at once and a page the server renders anew kept the build's copy)
        if shown, router.bundle?.origin != nil { router.revalidateBundled(top) }
        NNNavBench.startIfRequested(router)
        NNKeyboardTrace.startIfRequested(router) // Render/NNKeyboardTrace.swift (bench / tests)
        NNTabBench.startIfRequested(router) // Navigation/NNNavTimings.swift
        NNOverlayBench.startIfRequested(router) // Presentation/
        NNScreenTour.startIfRequested(router) // App/NNScreenMarks.swift
    }

    /// The deep links a cold launch opens, before the first screen exists: the route the first screen shows, if one
    /// is linked.
    static func launchRoute(opening links: [URL]) -> String? {
        links.lazy.compactMap(NNDeepLink.route).first
    }

    /// A deep link while running: `nn-<bundle id>://<route>` opens the route (in the tab it belongs to, as a cold launch
    /// does: NNRouter.openDeepLink).
    static func open(_ url: URL) {
        #if DEBUG
        if NNGo.link(url) { return } // Next Native Go: a session's QR code
        #endif
        if let route = NNDeepLink.route(url) { router?.openDeepLink(route) }
    }

    private static func install(_ router: NNRouter) -> NNRouter {
        self.router = router
        if let route = NNAppLinks.takePending() { DispatchQueue.main.async { router.openDeepLink(route) } } // opened after NNLaunch took its route
        NNIslandsRuntime.shared.onNavigate = { [weak router] _, path, replace, scroll, origin in
            router?.navigate(path, replace: replace, origin: origin, scroll: scroll, kind: .next) // Next's router
        }
        // router.back() / forward(): history traversals, which the page's navigate listeners may cancel (web/navigation.js)
        NNIslandsRuntime.shared.onBack = { [weak router] _ in router?.traverseGuarded(-1, user: false) { router?.back() } }
        NNIslandsRuntime.shared.onForward = { [weak router] in router?.traverseGuarded(1, user: false) { router?.forward() } }
        NNIslandsRuntime.shared.onNavigationStarted = { [weak router] id in router?.navigationStarted(id) }
        NNIslandsRuntime.shared.onNavigationFrom = { [weak router] island, nested in router?.navigationFrom(island: island, nested: nested) }
        NNIslandsRuntime.shared.onHoldsChanged = { [weak router] in router?.holdsChanged() }
        NNIslandsRuntime.shared.routeState = { [weak router] route in router?.navigationState(route) ?? [:] }
        NNIslandsRuntime.shared.routeTab = { [weak router] in router?.currentTab }
        NNIslandsRuntime.shared.onRefresh = { [weak router] _, done in
            router?.invalidatePrefetches(keepRouteTrees: true) // router.refresh() clears the router's segment cache in Next too
            router?.renewKept() // and its back/forward cache: the entries kept for back get new bfcacheIds
            guard let page = router?.top else { done?(); return }
            router?.refresh(page, done: done)
            router?.refreshUnder(page) // in a modal route: the page under it too, at once
        }
        NNIslandsRuntime.shared.onPrefetch = { [weak router] screen, href, kind, link in router?.prefetch(href, kind: kind, from: screen, link: link) }
        return router
    }
}

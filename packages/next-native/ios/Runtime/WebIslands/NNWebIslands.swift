// Web islands (SPEC §12): client components that need a DOM render in a WKWebView hosted in their `nn-web` element's
// box (NNWebIslandView). Every page comes from one configuration: the `nn-web://app/` scheme serves the bundle's web/
// files (index.html, islands.js with React DOM and the web island modules, islands.css = the app's CSS as Next built
// it), fonts and public assets, then the server origin. WebKit gives every WKWebView its own web content process, so
// islands after the first open their page with `window.open` from a live one (the host): related pages share the
// host's process. With manifest `web.preload` "idle" one page loads after the launch screen's islands are on screen.
// WebKit itself is loaded on first use (NNWebKit).

import AVFAudio
import UIKit

@MainActor
final class NNWebIslands: NSObject {
    static let shared = NNWebIslands()
    static let pagePath = "/__nn/web/index.html"
    /// The page's own URL: it loads again by it, never by reload(), as its document shows the screen's URL in its history
    /// entry (webview/next-navigation.js showScreenURL: `location` reads the screen's path; reload() would ask for it).
    static let pageURL = URL(string: "nn-web://app" + pagePath)!

    override init() {
        super.init()
        // native JS's window events and localStorage writes (NNWebHost) for the pages: JS runs on main, but the islands
        // engine's preload evaluates the bundle on its own thread, and a module may write localStorage as it loads
        // (Vela: a trap at launch); those reach the pages from main, after
        NNWebHost.windowEvent = { json in Self.onMain { NNWebIslands.shared.windowEvent(json, from: nil) } }
        NNWebHost.localStorageWritten = { key, json in Self.onMain { NNWebIslands.shared.nativeStorageWritten(key, json) } }
        NNWebHost.sessionStorageWritten = { key in Self.onMain { NNWebIslands.shared.sendSession(key) } }
    }
    static func onMain(_ body: @escaping @MainActor @Sendable () -> Void) {
        NNBridgeThread.onMain { MainActor.assumeIsolated(body) } // (in order with the other hops: the launch hold runs them first)
    }

    /// The bundle whose web islands run: the islands runtime's (dev: also after a manifest change). Dev pages that changed
    /// reload on the companion's `web` message (reloadPages).
    var bundle: NNBundle?
    /// Dev: where `/__nn/web/*` comes from when the bundle has no web/ files (the companion).
    var devOrigin: URL?
    /// Dev on a phone: the companion's session token (NNDevConfig.companionToken).
    var devToken: String?
    /// A loaded page waiting for an island.
    private var spare: UIView?
    /// Dev: pages that were loading when the page's CSS changed (reloadCss): they may have read the islands.css from
    /// before, so they take the new one once ready (the spare, an island's page loading or loading again, a page opened
    /// from the host). Edge's /login came up unstyled: its island's page loaded again for a new module as the route's
    /// first compile brought its CSS.
    private var cssMissed: Set<ObjectIdentifier> = []
    /// Dev: modules the spare page may lack (a `web` push with `changed` or `modules` came while it loaded or waited: a
    /// route's first compile adds client deps right as the first island mounts): the island that takes it loads the page
    /// again only if it renders one, else keeps them as `outdated`, as a live island would (dev-island-latency fix).
    private var spareLacks: Set<String> = []
    /// Dev: the first web island's render was told (devFirstRender).
    private var toldVisible = false
    /// WebKit was asked for (its processes are starting or running).
    private var started = false
    /// The page new islands are opened from; islands waiting for it to load, and for their window.open.
    private weak var host: UIView?
    private var waiting: [Waiter] = []
    private var opening: [Waiter] = []
    /// Pages opened from the host that have not loaded yet; those of islands near the screen until the island rendered.
    private var loading: Set<ObjectIdentifier> = []
    private var nearShowing: Set<ObjectIdentifier> = []
    private var ready: Set<ObjectIdentifier> = []
    private var islands: [ObjectIdentifier: Weak] = [:]
    /// Last content height per module: a web island reserves it while its page loads (no layout jump on revisits).
    var heights: [String: CGFloat] = [:]
    /// What a web island's content does in its parent (src/runtime/webview/island.js `islandMetrics`), per module's last.
    struct Metrics: Equatable { var width: CGFloat; var fillsWidth: Bool; var maxWidth: Double = 0; var fillsHeight: Double; var grow: Double; var minHeight: Double = 0; var empty: Bool; var margins: [Double] = [0, 0]
        /// A whole-page island's page: its <body> margin [top, right, bottom, left] and background color, CSS text
        /// (island.js `body`, `bodyBackground`).
        var body: [Double]? = nil; var bodyBackground: String? = nil }
    var metrics: [String: Metrics] = [:]
    let timings = NNWebTimings()
    /// The island whose page reported a focused element last (focus.js), until it reports none.
    private(set) weak var focusedIsland: NNWebIslandView?

    func focused(_ view: NNWebIslandView, _ on: Bool) {
        if on { focusedIsland = view } else if focusedIsland === view { focusedIsland = nil }
    }

    /// A click on native content (NNDocument.click) or a native field's focus (NNForms.focusChanged): the focused island
    /// page's element blurs (SPEC §12: one page's focus rule, as a tap outside a field in Safari / Chrome).
    func nativeClick() {
        focusedIsland?.blurPage()
        focusedIsland = nil
    }

    private struct Weak { weak var view: NNWebIslandView? }
    /// An island waiting for a page; one whose view is gone (re-keyed, swapped: shadcn's Sidebar on useIsMobile) gets none:
    /// a page made for it would have no owner, WebKit would close it, and as the host it would leave the others waiting.
    private struct Waiter { weak var view: NNWebIslandView?; let deliver: (UIView) -> Void; var near = false }
    private var openScheduled = false

    /// (Not private: the DOM suite drives it, ios/Tests/DOM.)
    lazy var schemeHandler = NNWebSchemeHandler(islands: self)
    private lazy var configuration = NNWebKit.configuration(scheme: "nn-web", schemeHandler: schemeHandler,
                                                            messageHandler: NNWeakMessageHandler(self), name: "nn",
                                                            pullHandler: NNWeakPullHandler(self))

    /// After launch (the launch screen's islands on screen, or its first frame without any), in an app with web
    /// islands: manifest `web.preload` "idle" loads a page (preloadIfIdle); otherwise WebKit's cold start is paid once a
    /// page with a web island is near (`near`: a link to it is in view, as Next prefetches it; the launch page itself),
    /// instead of in the push that shows the first web island: WebKit and ScreenTime
    /// are dlopened off main, then, once main is idle (not while a scroll tracks), the first page's WKWebView is made
    /// without a page (its pool, its web content / GPU / networking processes) and moved through the window once
    /// (WebKit's lazy ScreenTime and interaction setup); the first island takes it. ~30 MiB of WebKit processes that
    /// stay for the session whether an island shows or not (releasing the view does not end them). `-NNWebWarm off`:
    /// none (measurements).
    func warmAfterLaunch() {
        guard !launched, let web = bundle?.manifest.web else { return }
        launched = true
        if web.preload == "idle" { return preloadIfIdle() }
        // no list of pages, or no link scans (prefetching is off: an app without a server): at once
        let router = NNAppShell.router
        if pageNear || web.pages == nil || router?.prefetchesLinks != true { return warm() }
        router?.top.map { near($0.route) }
    }

    /// A link to `route` is in view or pressed (NNRouter), or it is the launch page.
    func near(_ route: String) {
        guard !started, !warmed, let pages = bundle?.manifest.web?.pages,
              let page = bundle?.routeTable?.match(route)?.page.page, pages.contains(page) else { return }
        pageNear = true
        if launched { warm() }
    }

    private func warm() {
        guard !started, !warmed, bundle?.manifest.web?.preload != "idle" else { return }
        warmed = true
        guard UserDefaults.standard.string(forKey: "NNWebWarm") != "off" else { return }
        timings.mark("warmStart")
        NNWebKit.load(also: NNWebKit.screenTime) { [self] ok in
            guard ok else { return }
            RunLoop.main.perform(inModes: [.default]) { MainActor.assumeIsolated { [self] in
                guard !started, warmView == nil else { return }
                let t0 = CACurrentMediaTime(), view = configure(NNWebKit.webView(configuration: configuration, uiDelegate: self))
                if let window = UIApplication.shared.connectedScenes.lazy.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first {
                    Self.passThrough(window, view)
                }
                warmView = view
                timings.set("warmViewMs", (CACurrentMediaTime() - t0) * 1000)
            } }
        }
    }
    /// The warm's pass of a page-less web view through the window, hidden (no frame of it shows); it leaves the view
    /// visible again: the first island shows this view, and a hidden view is never composited (its page runs on unseen:
    /// the first island of a session drew nothing, maplibre's maps blank; maplibre-island-blank-ios).
    static func passThrough(_ window: UIView, _ view: UIView) {
        view.isHidden = true
        window.insertSubview(view, at: 0)
        view.removeFromSuperview()
        view.isHidden = false
    }
    private var warmed = false
    /// `warmAfterLaunch` ran; `near` found a page before it.
    private var launched = false, pageNear = false
    /// The warm's page-less web view, until the first page takes it.
    private var warmView: UIView?

    /// Loads one page off the launch path, if the app has web islands, asks for it, and none has been shown yet.
    /// `dev`: whatever `web.preload` says, as soon as the dev client has a bundle with web islands (its start on a cached
    /// one, a bundle check that brought one): the page loads while the islands download and run, and the first island
    /// takes it, instead of WebKit and the page starting once it mounted (seconds on a first `dev` run; dev-island-latency).
    func preloadIfIdle(dev: Bool = false) {
        guard !started, let web = bundle?.manifest.web, dev || web.preload == "idle" else { return }
        started = true
        timings.mark("preloadStart")
        NNWebKit.load { [self] ok in
            timings.mark("webKitLoaded")
            if ok, spare == nil, host == nil { spare = newPage() }
        }
    }

    /// A web view for `view`: the preloaded page, a page opened from the host (its process), or a new one. `ready`:
    /// its page has loaded.
    func webView(for view: NNWebIslandView, _ done: @escaping (UIView, _ ready: Bool) -> Void) {
        started = true
        let deliver = { [weak self, weak view] (webView: UIView) in
            guard let self, let view else { return }
            islands[ObjectIdentifier(webView)] = Weak(view: view)
            done(webView, ready.contains(ObjectIdentifier(webView)))
        }
        NNWebKit.load { [self, weak view] ok in
            guard ok, view != nil else { return } // gone while WebKit loaded (up to 2 s cold): no page for it
            if let spare {
                self.spare = nil
                timings.set("preloadUsed", true)
                #if DEBUG
                if !spareLacks.isEmpty, let view {
                    let lacking = view.renders(spareLacks) // its page would run without them: loads the new one
                    if lacking { reloadSpare(spare) }
                    else { view.outdated.formUnion(spareLacks) }
                    timings.set("spareLacked", lacking ? "reloaded" : "kept")
                    spareLacks = []
                }
                #endif
                return deliver(spare)
            }
            guard host != nil else { return deliver(newPage()) }
            waiting.append(Waiter(view: view, deliver: deliver))
            openSoon()
        }
    }

    /// openWaiting a main-queue turn later, once for all the islands made in this one: an island asks for its page from
    /// its init, before its view is laid out and in a window; after a navigation the host is ready by then, and ordered
    /// at once every new island was "far" (∞), the first 4 in document order opened first.
    private func openSoon() {
        guard !openScheduled else { return }
        openScheduled = true
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated { self?.openScheduled = false; self?.openWaiting() }
        }
    }

    /// Pages of islands near the screen loading at once. Every page loads in the host's one web content process, and
    /// ~120 opened together (a docs page of demos) are all ready only at the end (the first at 4-7 s, when one alone
    /// takes ~1 s): the islands within a screen of the viewport get theirs first, nearest first, then in the order their
    /// views were made (document order), a few at a time, so the first screen's come at about one page's load; the
    /// others' open together once those islands rendered (their mount and render would wait behind ~100 page loads in
    /// the same process), so the last is about one page later.
    /// `-NNWebPagesAtOnce <n>` (0: no cap, every page at once).
    static let pagesAtOnce: Int = {
        let d = UserDefaults.standard, n = d.integer(forKey: "NNWebPagesAtOnce")
        return d.object(forKey: "NNWebPagesAtOnce") == nil ? 4 : n > 0 ? n : .max
    }()

    /// Android's page pool (NNWebIslands.kt `MAX_PAGES`, corpus-islands-overlays §4): islands on screen always have a
    /// page; the others, nearest first, only up to this many pages in all; the rest wait until they come near (a
    /// scroll, their view entering the window) and a page more than a screen away goes back for an island on screen.
    /// Every page is a document with the whole web islands bundle: ~55 of base-ui-docs /select's were loaded at launch
    /// for islands out of the window.
    static let maxPages = 12
    /// Scroll views around waiting islands: a scroll may bring one near (one observation each, while islands wait).
    private var scrollWatch: [ObjectIdentifier: Watched] = [:]
    private struct Watched { weak var scroll: UIScrollView?; let observation: NSKeyValueObservation }

    /// An island's view left the window: its page goes if it is still out after this long (NNWebIslandView.releaseAway;
    /// a back swipe's peek or a view moved between parents keeps it).
    static let awaySeconds: Double = 3
    /// How long a released page stays (hidden) in the window before it closes (NNWebIslandView.releaseAway).
    static let closeAwakeSeconds: Double = 0.5
    func away(_ view: NNWebIslandView) {
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.awaySeconds) { [weak view] in
            MainActor.assumeIsolated { view?.releaseAway() }
        }
    }

    /// An island's page went (releaseAway, closed awake: its process ends) and no page is left: a fresh one loads as the
    /// spare (~19 MiB), so the island mounts at once when it is back rather than starting a process (~4 s at load 900).
    func spareAfterRelease() {
        guard spare == nil, host == nil, bundle?.manifest.web != nil else { return }
        spare = newPage()
    }

    /// An island's view entered a window, or a scroll moved: the waiting islands' distances changed.
    func islandMoved() {
        if !waiting.isEmpty { openSoon() }
    }

    private func openWaiting() {
        guard let host, ready.contains(ObjectIdentifier(host)) else { return }
        waiting.removeAll { $0.view == nil }
        defer { watchScrolls() }
        guard !waiting.isEmpty else { return }
        let screen = waiting.lazy.compactMap { $0.view?.window?.bounds.height }.first ?? UIScreen.main.bounds.height
        releaseFar(screen: screen)
        var room = Self.pagesAtOnce - loading.count - opening.count
        guard room > 0 else { return }
        let distance = waiting.map { $0.view?.distanceToScreen ?? .infinity }
        let order = waiting.indices.sorted { a, b in distance[a] != distance[b] ? distance[a] < distance[b] : a < b }
        var pages = pageCount
        var nearPending = !nearShowing.isEmpty || opening.contains { $0.near }
        var opened = IndexSet()
        for i in order where room > 0 {
            var waiter = waiting[i]
            // the pool: on screen always; else in a window and while the pool has room (nearest first); a full pool
            // still gives one page at a time (no near page pending) to an island at the screen of no height yet, its
            // module's not known (13+ distinct islands on a screen would wait for ever)
            let unsized = distance[i] == 0 && !nearPending && waiter.view.map { $0.bounds.height <= 1 } == true
            guard waiter.view?.onScreen == true || distance[i].isFinite && (pages < Self.maxPages || unsized) else { continue }
            pages += 1
            waiter.near = distance[i] <= screen
            if !waiter.near { // the rest: together, once the screen's pages are in
                if nearPending { break }
                room = .max
            }
            nearPending = nearPending || waiter.near
            room -= 1
            opened.insert(i)
            opening.append(waiter)
            if timings.enabled, let view = waiter.view { // per page opened: when, its island's distance (-1: ∞), its island made at
                timings.append("openedAt", NNBenchMarker.msSinceProcessStart())
                timings.append("openedDistance", distance[i].isFinite ? distance[i] : -1)
                timings.append("openedMade", view.created)
            }
            NNWebKit.call(host, "window.open", Self.pagePath)
        }
        waiting = waiting.indices.filter { !opened.contains($0) }.map { waiting[$0] }
    }

    /// A page reported its module's height: islands of it waiting for a page take it (Android's reserveHeight), so
    /// those at the screen are on screen (a page of 20 islands of one module: 8 on screen waited for ever).
    func reserveHeights(_ module: String) {
        for case let view? in (waiting + opening).map(\.view) where view.module == module { view.reserveHeight() }
    }

    /// Islands with a page (loaded or loading) and pages being opened for one.
    private var pageCount: Int { islands.values.count { $0.view?.webView != nil } + opening.count }

    /// Android's rebalance: the islands on screen and then the nearest up to maxPages keep (or get) pages; a page of
    /// another island more than a screen away goes back, and nearer ones too while islands on screen lack one. Pages
    /// of islands out of the window (a parked screen's: ∞) rank farthest, so a pushed screen's islands get theirs.
    private func releaseFar(screen: CGFloat) {
        let paged = islands.values.compactMap(\.view).filter { $0.webView != nil }.map { ($0, $0.distanceToScreen) }
        let ranked = (paged + waiting.compactMap(\.view).map { ($0, $0.distanceToScreen) }.filter { $0.1.isFinite }).sorted { $0.1 < $1.1 }
        let onScreenWaiting = waiting.count { $0.view?.onScreen == true }
        guard ranked.count > Self.maxPages || onScreenWaiting > 0 && pageCount >= Self.maxPages else { return }
        var room = Self.maxPages - ranked.count { $0.0.onScreen }
        var keep = Set<ObjectIdentifier>()
        for (v, _) in ranked where v.onScreen || room > 0 {
            if !v.onScreen { room -= 1 }
            keep.insert(ObjectIdentifier(v))
        }
        var short = onScreenWaiting - (Self.maxPages - pageCount)
        for (v, d) in ranked.reversed() where v.webView != nil && v.webView !== host && !keep.contains(ObjectIdentifier(v)) && d > 0 {
            if d <= screen { guard short > 0 else { continue }; short -= 1 }
            _ = v.releasePage()
        }
    }

    /// While islands wait: the scroll views around them tell when a scroll may bring one near.
    private func watchScrolls() {
        guard !waiting.isEmpty else { return scrollWatch.removeAll() }
        for case let view? in waiting.map(\.view) {
            var p = view.superview
            while let cur = p {
                if let scroll = cur as? UIScrollView, scrollWatch[ObjectIdentifier(scroll)]?.scroll !== scroll {
                    scrollWatch[ObjectIdentifier(scroll)] = Watched(scroll: scroll, observation: scroll.observe(\.contentOffset) { [weak self] _, _ in
                        MainActor.assumeIsolated { self?.islandMoved() }
                    })
                }
                p = cur.superview
            }
        }
    }

    /// A web view loading the page in a new web content process; it becomes the host.
    private func newPage() -> UIView {
        let t0 = CACurrentMediaTime()
        let webView = warmView ?? configure(NNWebKit.webView(configuration: configuration, uiDelegate: self))
        timings.set("firstPageViewMs", (CACurrentMediaTime() - t0) * 1000)
        timings.set("firstPageWarmView", warmView != nil)
        warmView = nil
        NNWebKit.load(webView, Self.pageURL)
        timings.set("firstPageLoadCallMs", (CACurrentMediaTime() - t0) * 1000)
        timings.mark("firstPageStart")
        host = webView
        return webView
    }

    private func configure(_ webView: UIView) -> UIView {
        webView.frame = CGRect(x: 0, y: 0, width: 320, height: 1)
        webView.isOpaque = false
        webView.backgroundColor = .clear
        let scrollView = NNWebKit.scrollView(of: webView)
        scrollView.backgroundColor = .clear
        scrollView.isScrollEnabled = false // the island is as tall as its content; the page scrolls
        scrollView.bounces = false
        scrollView.contentInsetAdjustmentBehavior = .never
        scrollView.pinchGestureRecognizer?.isEnabled = false
        return webView
    }

    // MARK: - WKUIDelegate

    /// The host's window.open: the waiting island's web view, related to the host (WebKit loads the page into it).
    /// An island page's own window.open (or a `target=_blank` link WebKit let through): nothing opens, the URL is
    /// followed as a link of the page (`leave`), as window.js does on native pages.
    @objc(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:)
    func createWebView(_ webView: UIView, configuration: NSObject, action: NSObject, features: NSObject) -> UIView? {
        let url = NNWebKit.navigation(action).request?.url
        // only the host's own window.open of the island page (openWaiting), from its admitted document
        guard !opening.isEmpty, webView === host, admits(webView), let url, Self.isPage(url) else {
            if let url, url.absoluteString != "about:blank", !Self.isPage(url) { MainActor.assumeIsolated { Self.leave(url) } }
            return nil
        }
        let child = configure(NNWebKit.webView(configuration: configuration, uiDelegate: self))
        let waiter = opening.removeFirst()
        loading.insert(ObjectIdentifier(child))
        if waiter.near { nearShowing.insert(ObjectIdentifier(child)) }
        waiter.deliver(child)
        return child
    }

    /// An island page's getUserMedia: the microphone for the app's own page once the app holds the record permission
    /// (iOS's prompt, with `permissions.microphone`'s NSMicrophoneUsageDescription; WebKit's own second prompt is never
    /// shown). The camera, another frame, an app without the usage text or a denial: NotAllowedError, as Safari's "Don't
    /// Allow". WKMediaCaptureType 1 = microphone; WKPermissionDecision 1 grant, 2 deny.
    @objc(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:)
    func mediaCapture(_ webView: UIView, origin: NSObject, frame: NSObject, type: Int, decisionHandler: @escaping @convention(block) (Int) -> Void) {
        guard type == 1, NNWebKit.isPage(frame), admits(webView), Bundle.main.object(forInfoDictionaryKey: "NSMicrophoneUsageDescription") != nil else {
            if type != 0, Bundle.main.object(forInfoDictionaryKey: "NSMicrophoneUsageDescription") == nil {
                NSLog("next-native: getUserMedia({audio}) in a web island needs \"permissions\": {\"microphone\": \"<why the app records>\"} in next-native.config.json (no NSMicrophoneUsageDescription: NotAllowedError)")
            }
            return decisionHandler(2)
        }
        switch AVAudioApplication.shared.recordPermission {
        case .granted: decisionHandler(1)
        case .undetermined: AVAudioApplication.requestRecordPermission { ok in DispatchQueue.main.async { decisionHandler(ok ? 1 : 2) } }
        default: decisionHandler(2)
        }
    }

    // MARK: - WKNavigationDelegate

    /// Island pages stay on `nn-web://app`: a navigation of their main frame elsewhere is followed by the app (`leave`;
    /// iframes load as usual; they cannot reach the bridge, NNWebKit.message). A GET navigation the page's main frame
    /// starts is told to the scheme handler first: only those go to the server as the page's (a frame's look the same there).
    @objc(webView:decidePolicyForNavigationAction:decisionHandler:)
    func decidePolicy(_ webView: UIView, action: NSObject, decisionHandler: @escaping @convention(block) (Int) -> Void) {
        let (request, mainFrame, byPage) = NNWebKit.navigation(action)
        if byPage, admits(webView), let request { schemeHandler.pageNavigates(webView, request) } // the island page's own only
        let url = request?.url
        // a link to another path of the app navigates the app (as Android's shell does), the island page stays
        // (GET only: Android's shell sees no POST navigation either; a form's POST loads in the island, as it did, cut off
        // from the bridge: committed)
        if mainFrame, let url, url.scheme == "nn-web", !url.path.hasPrefix("/__nn/"), (request?.httpMethod ?? "GET") == "GET" {
            decisionHandler(0)
            return MainActor.assumeIsolated { Self.leave(url) }
        }
        guard mainFrame, let url, url.scheme != "nn-web", url.absoluteString != "about:blank" else { return decisionHandler(1) } // allow
        decisionHandler(0) // cancel
        MainActor.assumeIsolated { Self.leave(url) }
    }

    /// Where an island page's link, `location` assignment, window.open or GET form goes, as a browser tab follows it: the
    /// app's URLs (a path of `nn-web://app`, an absolute URL on the app's origin: Auth.js's signOut()) navigate the app,
    /// to the page on screen it loads again (a new document on the web: what a sign-out's redirect shows); another
    /// origin goes where the app's own links send it (NNRouter.openExternal: the auth sheet for a sign-in flow that
    /// returns to the app, NNAuthSheet, else the system); mailto / tel / sms to the system.
    @MainActor static func leave(_ url: URL) {
        let scheme = url.scheme?.lowercased() ?? ""
        guard let router = NNAppShell.router, scheme == "nn-web" || scheme == "http" || scheme == "https" else {
            if ["http", "https", "mailto", "tel", "sms"].contains(scheme) { UIApplication.shared.open(url) }
            return
        }
        let href = scheme == "nn-web" ? NNRouteTable.appPath(url) : url.absoluteString
        if url.fragment == nil, let page = router.top, router.appRoute(href, from: page.route) == page.route {
            router.invalidatePrefetches()
            router.markStale(except: page)
            router.refresh(page)
            return NNWebIslands.shared.reloadShownPages()
        }
        router.navigate(href)
    }

    /// iOS ended the web content process (memory pressure): the pages it showed reload and their islands mount again.
    @objc(webViewWebContentProcessDidTerminate:)
    func processDidTerminate(_ webView: UIView) {
        let id = ObjectIdentifier(webView)
        ready.remove(id)
        endCalls(id)
        if webView === spare { spare = nil; spareLacks = []; return }
        islands[id]?.view?.pageWillReload()
        NNWebKit.load(webView, Self.pageURL) // the island page (not whatever replaced it: a form's answer)
    }

    /// The page's document did not load (dev: the companion's answer failed while it built a cold first bundle, Vela's
    /// first `dev ios android`; NSURLErrorFileDoesNotExist from the scheme handler, also for its HTTP error): it loads again a second later, up
    /// to 5 times, rather than leaving every island of the session unmounted. Android: NNWebIslands.pageFailed
    /// (vela-readme-replay).
    @objc(webView:didFailProvisionalNavigation:withError:)
    func provisionalFailed(_ webView: UIView, _ navigation: NSObject?, _ error: NSError) {
        let id = ObjectIdentifier(webView), tries = pageRetries[id, default: 0]
        guard error.code != NSURLErrorCancelled, let url = error.userInfo[NSURLErrorFailingURLErrorKey] as? URL,
              url.scheme == "nn-web", url.path == Self.pagePath, tries < 5 else { return }
        pageRetries[id] = tries + 1
        NSLog("next-native: web islands: the page did not load (%@); loading it again", error.localizedDescription)
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self, weak webView] in
            MainActor.assumeIsolated {
                guard let self, let webView else { return }
                self.ready.remove(id)
                self.islands[id]?.view?.pageWillReload()
                NNWebKit.load(webView, Self.pageURL)
            }
        }
    }
    private var pageRetries: [ObjectIdentifier: Int] = [:]

    // MARK: - Bridge authorization

    /// Web views whose main frame shows the island page's own document: the framework's, served from the bundle (dev:
    /// the companion), never from the app's server (NNWebSchemeHandler: `/__nn/` paths). Only these documents reach
    /// native (SPEC §12 "Bridge"): granted when such a document commits, revoked when any other commits in the web view
    /// (a form's POST answer, the page a redirect or `location` sent it to, a history step to another document). Its
    /// island stops (pageWillReload) and the page it showed stops being the host; a reload or a process restart loads
    /// the island page again. Android: NNWebIslands.kt `granted`.
    private var granted: Set<ObjectIdentifier> = []

    /// `url` is the island page (`nn-web://app/__nn/web/index.html`, no port, user or query).
    static func isPage(_ url: URL) -> Bool {
        url.scheme == "nn-web" && url.host == "app" && url.port == nil && url.user == nil && url.password == nil
            && url.path == pagePath && url.query == nil
    }

    /// Native may call into `webView`'s document (NNWebKit.call: props, replies, cookies, storage, window events).
    func admits(_ webView: UIView) -> Bool { granted.contains(ObjectIdentifier(webView)) }

    /// The one check every message from a page passes before anything native acts on it (module calls, function props,
    /// cookies, request bodies, storage, layout): document identity (the web view's committed document is the island
    /// page's, `granted`), its main frame (an iframe of it, even a same-origin one, posts as itself: refused; a same-origin
    /// frame reaching the page's own functions is the page's, as on the web), and a JSON object body.
    private func admit(_ message: NSObject) -> (UIView, [String: Any])? {
        let (body, webView, mainFrame) = NNWebKit.message(message)
        guard let webView, mainFrame, admits(webView), let body = body as? [String: Any] else { return nil }
        return (webView, body)
    }

    /// A document committed in an island page's main frame (WKNavigationDelegate).
    @objc(webView:didCommitNavigation:)
    func didCommit(_ webView: UIView, _ navigation: NSObject?) {
        let id = ObjectIdentifier(webView)
        endCalls(id) // the calls for the document before (its pull, if WebKit still delivers it, goes to that document)
        if let url = NNWebKit.url(of: webView), Self.isPage(url) { granted.insert(id); return }
        guard granted.remove(id) != nil else { return }
        NSLog("next-native: web islands: the island page was replaced by another document (%@): it no longer reaches native", NNWebKit.url(of: webView)?.path ?? "?")
        ready.remove(id)
        loading.remove(id)
        nearShowing.remove(id)
        islands[id]?.view?.pageWillReload()
        if webView === spare { spare = nil; spareLacks = [] }
        guard webView === host else { return }
        // other islands' pages open from another ready page (forget's)
        waiting = (opening + waiting).filter { $0.view != nil }
        opening = []
        host = islands.values.lazy.compactMap { $0.view?.webView }.first { self.ready.contains(ObjectIdentifier($0)) }
        if host != nil { openWaiting() } else if !waiting.isEmpty { waiting.removeFirst().deliver(newPage()) }
    }

    // MARK: - Calls into pages

    /// native → page (NNWebKit.call): a granted page's calls wait for its document's pull (island.js `bridge`: a
    /// `nnPull` message whose reply WebKit hands to the promise of the document that posted it, and drops when that
    /// document is gone). A script evaluated in the web view ran in its document *then*: a call sent while a form's
    /// navigation was under way (a module reply, a cookie push) ran in the answer that committed meanwhile, which could
    /// define `__nnWebIsland` (the skeptic's /race: evil-reply lines with the SecureStore secret). The calls of one main
    /// run loop turn go together, in order.
    /// A page of content from before this channel (an update over the air built by an older next-native: its `ready`
    /// has no `calls`) gets its calls evaluated, as then, rather than none.
    private var pulls: [ObjectIdentifier: (Any?, String?) -> Void] = [:]
    private var outbox: [ObjectIdentifier: [[Any]]] = [:]
    private var flushing: Set<ObjectIdentifier> = []
    private var legacy: Set<ObjectIdentifier> = []

    func send(_ webView: UIView, _ function: String, _ arguments: [Any]) {
        let id = ObjectIdentifier(webView)
        guard granted.contains(id) else { return }
        let call: [Any] = [function, arguments]
        guard JSONSerialization.isValidJSONObject(call) else { return NSLog("next-native: web islands: %@'s arguments are not JSON", function) }
        if legacy.contains(id) { return NNWebKit.evaluate(webView, "\(function)(...\(String(decoding: try! JSONSerialization.data(withJSONObject: arguments), as: UTF8.self)))") } // legacy page
        outbox[id, default: []].append(call)
        flushSoon(id)
    }

    private func flushSoon(_ id: ObjectIdentifier) {
        guard pulls[id] != nil, outbox[id] != nil, flushing.insert(id).inserted else { return }
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.flushing.remove(id)
                guard let calls = self.outbox[id], let reply = self.pulls.removeValue(forKey: id) else { return }
                self.outbox[id] = nil
                reply((try? JSONSerialization.data(withJSONObject: calls)).flatMap { String(data: $0, encoding: .utf8) } ?? "[]", nil)
            }
        }
    }

    /// The page's document asks for its calls (one pull at a time); a document the bridge does not admit gets null.
    fileprivate func pulled(_ message: NSObject, _ reply: @escaping (Any?, String?) -> Void) {
        guard let (webView, _) = admit(message) else { return reply(nil, nil) }
        let id = ObjectIdentifier(webView)
        pulls.updateValue(reply, forKey: id)?(nil, nil)
        flushSoon(id)
    }

    /// The web view's document changed or went: its calls are dropped and its pull answered (WebKit requires every
    /// reply handler to be called; null: the page stops pulling).
    private func endCalls(_ id: ObjectIdentifier) {
        outbox[id] = nil
        legacy.remove(id)
        pulls.removeValue(forKey: id)?(nil, nil)
    }

    // MARK: - Script messages

    fileprivate func received(_ message: NSObject) {
        guard let (webView, body) = admit(message) else { return }
        if body["type"] as? String == "body" { return schemeHandler.stash(body) } // a request's body (bodies.js)
        if body["type"] as? String == "cookie" { return pageWroteCookie(webView, body) } // document.cookie = … (cookies.js)
        let id = ObjectIdentifier(webView)
        if body["type"] as? String == "ready" {
            ready.insert(id)
            if body["calls"] == nil { legacy.insert(id) } // content from before the call channel (send)
            pageRetries[id] = nil
            sendStorageWrites() // before its island mounts
            sendSessionArea(to: webView)
            sendCookies(to: webView)
            if webView === spare { timings.mark("preloadReady") }
            if cssMissed.remove(id) != nil { NNWebKit.call(webView, "__nnWebIsland.css") } // dev: CSS came while it loaded
            timings.mark("firstPageReady")
            if loading.remove(id) != nil || webView === host { openWaiting() } // the next waiting page
            if nearShowing.contains(id) { // an island that does not render soon (no width yet) holds the others no longer
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self, weak webView] in
                    MainActor.assumeIsolated { if let self, let webView { self.rendered(webView) } }
                }
            }
        }
        islands[id]?.view?.received(body)
    }

    /// The island of a page rendered (NNWebIslandView): an island near the screen holds the far ones' pages no longer.
    func rendered(_ webView: UIView) {
        if nearShowing.remove(ObjectIdentifier(webView)) != nil { openWaiting() }
    }

    /// Dev: the web islands page changed (companion `web`). Live islands load it again and remount with their props;
    /// the spare page loads it again (reloadSpare).
    func reloadPages() {
        reloadSpare()
        for view in islands.values.compactMap(\.view) { reload(view) }
    }

    /// A new document of the page on screen (a sign-in flow's hand-back, NNAuthSheet; an island's `location` to that
    /// page, `leave`): the islands on screen load their pages again and mount again with their props, their client
    /// state (a session read once) started over, as everything is on the web's new document.
    func reloadShownPages() {
        for view in islands.values.compactMap(\.view) where view.window != nil { reload(view) }
    }

    /// Dev: the page changed: the spare page loads it again in its web view (warm, its web content process running)
    /// rather than going: dev preloads it before next dev's first compile of the route, whose client modules may
    /// rebuild the page (dev-island-latency). Android: NNWebIslands.reloadSpares.
    private func reloadSpare(_ page: UIView? = nil) {
        guard let spare = page ?? spare else { return }
        ready.remove(ObjectIdentifier(spare))
        cssMissed.remove(ObjectIdentifier(spare)) // (it loads the current file)
        spareLacks = []
        timings.append("spareReloads", NNBenchMarker.msSinceProcessStart())
        NNWebKit.load(spare, Self.pageURL)
    }

    private func reload(_ view: NNWebIslandView) {
        guard let webView = view.webView else { return }
        ready.remove(ObjectIdentifier(webView))
        view.pageWillReload()
        NNWebKit.load(webView, Self.pageURL)
    }

    /// NNDocument.setRootTheme: every mounted island's page takes <html>'s new theme.
    func rootThemeChanged() {
        for island in islands.values { island.view?.rootThemeChanged() }
    }

    /// A window event (src/runtime/window-events.js) of a page, or of native JS (`from` nil): native JS and the other
    /// ready pages dispatch it, in the order sent.
    func windowEvent(_ json: String, from source: NNWebIslandView?) {
        if source != nil { NNWebHost.current?.call("__nnWebEvent", ["island", json]) }
        for view in islands.values.compactMap(\.view) where view !== source {
            if let page = view.webView, ready.contains(ObjectIdentifier(page)) { NNWebKit.call(page, "__nnWebIsland.event", json) }
        }
    }

    /// Native JS's localStorage writes ({key, value}) for the pages' storage, which they share: one ready page takes
    /// them (the others get WebKit's `storage` event); kept, the last per key, until a page is ready.
    private var storageWrites: [(key: String?, json: String)] = []
    func nativeStorageWritten(_ key: String?, _ json: String) {
        guard bundle?.manifest.web != nil else { return } // no web islands
        if key == nil { storageWrites = [] } else { storageWrites.removeAll { $0.key == key } }
        storageWrites.append((key, json))
        sendStorageWrites()
    }
    private func sendStorageWrites() {
        let pages = [spare] + islands.values.map { $0.view?.webView }
        guard !storageWrites.isEmpty, let page = pages.lazy.compactMap({ $0 }).first(where: { self.ready.contains(ObjectIdentifier($0)) }) else { return }
        for w in storageWrites { NNWebKit.call(page, "__nnWebIsland.storage", w.json) }
        storageWrites = []
    }

    // MARK: - sessionStorage (src/runtime/webview/window-events.js; edge-logged-in)

    /// A page's sessionStorage write ({area: "session", key, oldValue, newValue, n}, key null: clear()). Chrome has one
    /// sessionStorage per tab, for every script of the page; here each island has a page of its own, so the app's one
    /// area (NNWebStorage.session, native JS's sessionStorage) takes it in the order it comes, native JS reads it (no
    /// event: one document in Chrome), and every ready page gets the change, the writer as its own (n): it keeps writes
    /// native has not taken yet (window-events.js).
    func pageWroteSession(_ body: [String: Any], from page: UIView?) {
        let key = body["key"] as? String, value = body["newValue"] as? String
        if let key { NNWebStorage.session.set(key, value) } else { NNWebStorage.session.clear() }
        let write: [String: Any] = ["area": "session", "key": key ?? NSNull(), "oldValue": body["oldValue"] ?? NSNull(), "newValue": value ?? NSNull()]
        if let data = try? JSONSerialization.data(withJSONObject: write) { NNWebHost.current?.call("__nnWebEvent", ["storage", String(decoding: data, as: UTF8.self)]) }
        sendSession(key, own: page.map { ($0, (body["n"] as? NSNumber)?.intValue ?? 0) })
    }

    /// A change to the app's session area (key nil: clear()) to every ready page, {key, value} with the area's value now
    /// (native JS writes on its thread: the last one taken wins in every page), `own`'s page with own: n.
    func sendSession(_ key: String?, own: (page: UIView, n: Int)? = nil) {
        guard bundle?.manifest.web != nil else { return }
        let value: Any = key.flatMap { NNWebStorage.session.value($0) } ?? NSNull()
        func json(_ own: Int?) -> String {
            var m: [String: Any] = ["key": key ?? NSNull(), "value": value]
            if let own { m["own"] = own }
            return (try? JSONSerialization.data(withJSONObject: m)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        }
        let other = json(nil)
        for page in readyPages() { NNWebKit.call(page, "__nnWebIsland.session", page === own?.page ? json(own!.n) : other) }
    }

    /// The whole area ([[key, value], …]) to a page that is ready: before its island mounts; its own copy is its
    /// opener's at window.open.
    func sendSessionArea(to page: UIView) {
        guard bundle?.manifest.web != nil else { return }
        let entries = NNWebStorage.session.load(pairs: true)
        NNWebKit.call(page, "__nnWebIsland.session", entries.isEmpty ? "[]" : entries)
    }

    private func readyPages() -> [UIView] {
        var seen = Set<ObjectIdentifier>()
        return ([spare, host] + islands.values.map { $0.view?.webView }).compactMap { $0 }.filter {
            let id = ObjectIdentifier($0)
            return ready.contains(id) && seen.insert(id).inserted
        }
    }

    // MARK: - document.cookie (src/runtime/webview/cookies.js)

    /// The copy of the app's cookies every ready page has for document.cookie (NNScriptCookies.visible for the server's
    /// origin, as a native island reads), and when its soonest cookie expires (sent again then). An app without a
    /// server (serverUrl null) has no such store: the copy is null and the page keeps its own jar (cookies.js;
    /// `nn-web://app` has none, as before island-cookies).
    private var cookiesSent: String?
    private var cookiesExpire: Date?

    private func cookies() -> Any { bundle?.origin.map { NNScriptCookies.visible(origin: $0) } ?? NSNull() }

    /// A page is ready: its copy, before its island mounts; the store's changes from now on.
    private func sendCookies(to page: UIView) {
        if NNScriptCookies.onChange == nil {
            NNScriptCookies.onChange = { NNWebIslands.shared.cookiesChanged() }
            NotificationCenter.default.addObserver(forName: .NSHTTPCookieManagerCookiesChanged, object: HTTPCookieStorage.shared, queue: .main) { _ in
                MainActor.assumeIsolated { NNWebIslands.shared.cookiesChanged() }
            }
        }
        NNWebKit.call(page, "__nnWebIsland.cookies", cookies(), 0)
        cookiesChanged()
    }

    /// A page's `document.cookie = value`: stored as a native island's (a script cookie's checks), and the page's
    /// copy as the store has it now is the answer to that write (`seq`). Only an `nn-web://app` page's main frame
    /// gets here (NNWebKit.message): a frame keeps its own jar.
    private func pageWroteCookie(_ page: UIView, _ body: [String: Any]) {
        if let value = body["value"] as? String, let origin = bundle?.origin { NNScriptCookies.set(value, origin: origin) }
        NNWebKit.call(page, "__nnWebIsland.cookies", cookies(), (body["seq"] as? NSNumber)?.intValue ?? 0)
    }

    /// The store changed (NNScriptCookies.onChange, its notification) or a cookie of the copy expired: every ready
    /// page gets the copy, when it differs from the last sent.
    func cookiesChanged() {
        guard let now = cookies() as? String else { return }
        let soonest = bundle?.origin.flatMap { HTTPCookieStorage.shared.cookies(for: $0) }?.compactMap(\.expiresDate).filter { $0 > Date() }.min()
        if let soonest, soonest != cookiesExpire, soonest.timeIntervalSinceNow < 86_400 {
            cookiesExpire = soonest
            DispatchQueue.main.asyncAfter(deadline: .now() + soonest.timeIntervalSinceNow + 0.1) { [weak self] in
                MainActor.assumeIsolated { self?.cookiesExpire = nil; self?.cookiesChanged() }
            }
        }
        guard now != cookiesSent else { return }
        cookiesSent = now
        for page in ([spare] + islands.values.map { $0.view?.webView }).compactMap({ $0 }) where ready.contains(ObjectIdentifier(page)) {
            NNWebKit.call(page, "__nnWebIsland.cookies", now, 0)
        }
    }

    /// `reuse` false: an island out of sight released it (NNWebIslandView.releaseAway): it closes awake and a fresh
    /// spare loads (spareAfterRelease), as reusing its process keeps its page's memory (the probe: 70 MiB kept vs 19).
    func forget(_ webView: UIView, reuse: Bool = true) {
        ready.remove(ObjectIdentifier(webView))
        granted.remove(ObjectIdentifier(webView))
        endCalls(ObjectIdentifier(webView))
        islands.removeValue(forKey: ObjectIdentifier(webView))
        let wasLoading = [loading.remove(ObjectIdentifier(webView)), nearShowing.remove(ObjectIdentifier(webView))].contains { $0 != nil }
        guard webView === host || host == nil else { return wasLoading ? openWaiting() : () }
        let hostBefore = host
        waiting = (opening + waiting).filter { $0.view != nil } // the pages it was opening will not come
        opening = []
        host = islands.values.lazy.compactMap { $0.view?.webView }.first { self.ready.contains(ObjectIdentifier($0)) }
        if host != nil { openWaiting() }
        else if !waiting.isEmpty { waiting.removeFirst().deliver(newPage()) } // nothing left to open from: a new process
        else if reuse, webView === hostBefore, spare == nil {
            // the last island page went: its web content process outlives every page (WebKit keeps it: shutdown-
            // preventing scopes left at 0 pages), so a new page in a new process each time an island page comes back
            // grew WebKit's memory by ~30-45 MiB per visit for the session. The page
            // reloads empty in that process and is the spare: the next island takes it, its others open from it.
            webView.removeFromSuperview() // (forgotten from its island's deinit: still its subview)
            spare = webView
            host = webView
            reloadSpare(webView)
        }
    }
}

/// The pages' `nnPull` (NNWebIslands.pulled), a WKScriptMessageHandlerWithReply. Retained as NNWeakMessageHandler.
private final class NNWeakPullHandler: NSObject {
    private weak var target: NNWebIslands?
    init(_ target: NNWebIslands) { self.target = target }

    @objc(userContentController:didReceiveScriptMessage:replyHandler:)
    func didReceive(_ controller: NSObject, message: NSObject, replyHandler: @escaping @convention(block) (Any?, String?) -> Void) {
        MainActor.assumeIsolated {
            guard let target else { return replyHandler(nil, nil) }
            target.pulled(message) { replyHandler($0, $1) }
        }
    }
}

/// `WKUserContentController` retains its handlers.
private final class NNWeakMessageHandler: NSObject {
    private weak var target: NNWebIslands?
    init(_ target: NNWebIslands) { self.target = target }

    @objc(userContentController:didReceiveScriptMessage:)
    func didReceive(_ controller: NSObject, message: NSObject) {
        MainActor.assumeIsolated { target?.received(message) }
    }
}

/// `nn-web://app/<path>`: `/__nn/web/*` → the bundle's `web/` (dev: the companion), Next font URLs → its
/// `fonts/`, other paths → its `public/`, else the server origin (API routes, images), like the web app's own URLs.
/// Requests to the server go through the app's cookie store (HTTPCookieStorage.shared, which fetch() and the route
/// requests use; WebKit's own task requests do not handle cookies) with the server's origin as `Origin`. A request's
/// body comes over the bridge (src/runtime/webview/bodies.js: WebKit gives scheme tasks no Blob, File or stream body,
/// and an empty one for FormData with files), keyed by its `x-nn-body` header or a form's `__nnBody` param; a task
/// waits for it (up to 10 s), as the twin on Android (NNWebIslands.kt) does. Only the page's own requests go as the
/// page's: a frame (an embed; a sandboxed frame or document: `null`) reaches the server as a browser sends a site that
/// is not its own, its Origin, no cookies (CSRF checks, SameSite; WebKit blocks third-party cookies), no body of the
/// page's; its subresources are blocked (NNWebKit's content rules: WebKit does not say which frame a task is for), its
/// GET navigations told by who started them (the navigation delegate), any other method the page's only with the body
/// key its main frame handed over. A redirect to another origin is not served (its document would be nn-web://app)
/// (§10).
final class NNWebSchemeHandler: NSObject {
    private weak var islands: NNWebIslands?
    private var tasks: [ObjectIdentifier: URLSessionDataTask] = [:]
    /// Bodies the pages posted (bytes, content type), by key, until their request takes them (a minute at most);
    /// `page`: posted by a page (false: never came, the request goes without it).
    private var bodies: [String: (data: Data, type: String?, at: Date, page: Bool)] = [:]
    /// Tasks whose body has not come yet, by its key.
    private var parked: [String: (webView: UIView, task: NSObject)] = [:]
    /// GET navigations to `nn-web://app` a page's main frame started (its navigation delegate decides before the task
    /// starts), by web view and URL, until their task takes them (10 s at most). WebKit sends any frame's navigation as
    /// it sends these, without Origin and Referer: a navigation without an Origin is the page's only when it is here.
    private var pageNavigations: [(webView: ObjectIdentifier, url: Substring, at: Date)] = []
    static let bodyHeader = "x-nn-body", formParam = "__nnBody", pageOrigin = "nn-web://app"

    init(islands: NNWebIslands) { self.islands = islands }

    @MainActor
    func pageNavigates(_ webView: UIView, _ request: URLRequest) {
        guard let url = request.url, url.scheme == "nn-web", url.host == "app", (request.httpMethod ?? "GET") == "GET" else { return }
        let now = Date()
        pageNavigations.removeAll { now.timeIntervalSince($0.at) > 10 }
        pageNavigations.append((ObjectIdentifier(webView), Self.withoutFragment(url), now))
    }

    /// Takes the page's navigation of `webView` to `url`, if its main frame started one.
    @MainActor
    private func takePageNavigation(_ webView: UIView, _ url: URL) -> Bool {
        let id = ObjectIdentifier(webView), key = Self.withoutFragment(url), now = Date()
        guard let i = pageNavigations.firstIndex(where: { $0.webView == id && $0.url == key && now.timeIntervalSince($0.at) <= 10 }) else { return false }
        pageNavigations.remove(at: i)
        return true
    }

    private static func withoutFragment(_ url: URL) -> Substring { url.absoluteString.prefix { $0 != "#" } }

    /// `{type: "body", key, body (base64), contentType}` from a page.
    @MainActor
    func stash(_ message: [String: Any]) {
        guard let key = message["key"] as? String, let data = Data(base64Encoded: message["body"] as? String ?? "") else { return }
        let now = Date()
        bodies = bodies.filter { now.timeIntervalSince($0.value.at) < 60 }
        bodies[key] = (data, message["contentType"] as? String, now, true)
        if let waiting = parked.removeValue(forKey: key) { start(waiting.webView, task: waiting.task) }
    }

    @objc(webView:startURLSchemeTask:)
    func start(_ webView: UIView, task: NSObject) {
        MainActor.assumeIsolated {
            guard var request = NNWebKit.request(of: task), let url = request.url, let bundle = islands?.bundle else { return fail(task) }
            // `nn-web://app/…` only: another host (`nn-web://other/api` from a frame: no content rule matched it), a port
            // or a user would otherwise reach the server's same path as the page, with the user's cookies
            guard url.host == "app", url.port == nil, url.user == nil, url.password == nil else { return fail(task) }
            // the page's own requests: its form navigations (Origin nn-web://app and a body key), GET navigations its main frame started
            // (pageNavigates), other GET/HEAD without an Origin and with the page's Referer or none (its images and
            // fetch/XHR GETs), and fetch/XHR with a body its main frame handed over (WebKit sends them without an Origin,
            // a frame's too: bodies.js keys every one of the page's, an empty body too); a frame's: anything else (Origin
            // null or another, Referer about:srcdoc or another page's, a navigation the page did not start: WebKit sends
            // a sandboxed frame's without Origin and Referer, as the page's own frames'). A frame's subresources never get
            // here (NNWebKit's content rules block them); its navigations do (they carry Upgrade-Insecure-Requests).
            let incoming = request.value(forHTTPHeaderField: "Origin")
            let referer = request.value(forHTTPHeaderField: "Referer")
            let navigation = request.value(forHTTPHeaderField: "Upgrade-Insecure-Requests") == "1"
            let framed = (incoming != nil && incoming != Self.pageOrigin)
                || (referer.map { $0 != Self.pageOrigin && !$0.hasPrefix(Self.pageOrigin + "/") } ?? false) // about:srcdoc, an embed's
                || (navigation && incoming == nil && !takePageNavigation(webView, url))
            // any other method is the page's only with a body its main frame handed over (bodies.js keys every one, form
            // navigations too): an app page nested in an embed has the page's Origin, not its bridge
            let unsafe = !["GET", "HEAD"].contains(request.httpMethod ?? "GET")
            var foreign = framed || unsafe
            // a body the page posts over the bridge: the task waits for it
            var body: (data: Data, type: String?)?
            var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
            let formKey = components?.queryItems?.first { $0.name == Self.formParam }?.value
            if let key = request.value(forHTTPHeaderField: Self.bodyHeader) ?? formKey, !framed {
                guard let found = bodies.removeValue(forKey: key) else {
                    let id = ObjectIdentifier(task), what = (request.httpMethod ?? "") + " " + url.path
                    parked[key] = (webView, task)
                    DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
                        MainActor.assumeIsolated {
                            guard let self, let waiting = self.parked[key], ObjectIdentifier(waiting.task) == id else { return }
                            self.parked[key] = nil
                            NSLog("next-native: web islands: %@: its body never came over the bridge; sent without one", what)
                            self.bodies[key] = (Data(), nil, Date(), false)
                            self.start(waiting.webView, task: waiting.task)
                        }
                    }
                    return
                }
                if found.page { foreign = false }
                if !foreign { body = (found.data, found.type) }
                request.setValue(nil, forHTTPHeaderField: Self.bodyHeader)
                if formKey != nil, !foreign {
                    let kept = components?.queryItems?.filter { $0.name != Self.formParam } ?? []
                    components?.queryItems = kept.isEmpty ? nil : kept
                }
            }
            let path = url.path // percent-decoded: `..%2F` is a `../` here
            guard !path.split(separator: "/").contains("..") else { return fail(task) } // nothing outside the bundle
            // a release page's chunks: from its islands.pack (NNWebPack)
            if path.hasPrefix(NNWebPack.prefix), let data = chunk(bundle, path.dropFirst(NNWebPack.prefix.count)) {
                return respond(task, url: url, data: data, type: Self.mimeType("js"))
            }
            // the deployment's files (SPEC §15: blobs once the app runs a deployment adopted over the air)
            let local = if path.hasPrefix("/__nn/web/") {
                bundle.file("web/" + String(path.dropFirst(10)))
            } else if (path.hasPrefix("/_next/static/media/") || path.hasPrefix("/_next/static/immutable/media/")),
                      Self.mimeType(url.pathExtension).hasPrefix("font/") {
                // Next emits imported images in this same directory. Those use public/ below.
                bundle.file("fonts/" + url.lastPathComponent)
            } else if bundle.usesEmbeddedPublic {
                bundle.staticHandler(path) ?? bundle.root.appendingPathComponent("public").appendingPathComponent(String(path.dropFirst()))
            } else {
                nil as URL?
            }
            if let local, let data = try? Data(contentsOf: local) {
                return respond(task, url: url, data: data, type: Self.mimeType(local.pathExtension))
            }
            // dev: only the island page's own files come from the companion (never its agent or log routes)
            if path.hasPrefix("/__nn/"), !path.hasPrefix("/__nn/web/") || request.httpMethod != "GET" { return fail(task) }
            let origin = path.hasPrefix("/__nn/") ? islands?.devOrigin : bundle.origin
            guard let origin, var remote = URLComponents(url: origin, resolvingAgainstBaseURL: false) else { return fail(task) }
            remote.path = path
            remote.percentEncodedQuery = components?.percentEncodedQuery
            var forwarded = request
            forwarded.url = remote.url
            // the app's cookie store, shared with fetch() and route requests (WebKit's task request handles none, and its
            // main document is nn-web://app, whose domain a cookie store accepting the main document's only would refuse);
            // none for a foreign frame
            forwarded.httpShouldHandleCookies = !foreign
            if path.hasPrefix("/__nn/"), let token = islands?.devToken { forwarded.setValue(token, forHTTPHeaderField: "X-NN-Token") }
            forwarded.mainDocumentURL = nil
            if let body {
                forwarded.httpBody = body.data // (it replaces any body stream: they are exclusive)
                if let type = body.type { forwarded.setValue(type, forHTTPHeaderField: "Content-Type") }
            }
            // the page's: same-origin, as the website's page (CSRF checks such as better-auth's); a foreign frame's kept
            if !foreign, incoming != nil || unsafe, let scheme = origin.scheme, let host = origin.host {
                forwarded.setValue("\(scheme)://\(host)" + (origin.port.map { ":\($0)" } ?? ""), forHTTPHeaderField: "Origin")
            } else if foreign, incoming == nil, unsafe {
                forwarded.setValue("null", forHTTPHeaderField: "Origin") // a frame's fetch/XHR (WebKit sends none): as a browser sends an opaque origin's (a GET: none)
            }
            NNDeployments.decorate(&forwarded) // SPEC §15: x-nn-runtime and the pin, as every request to the app's server
            let dataTask = session.dataTask(with: NNWebFetch.withoutSniffing(forwarded)) // a text/plain stream as it comes
            forwards[dataTask.taskIdentifier] = Forward(task: task, url: url, origin: origin)
            tasks[ObjectIdentifier(task)] = dataTask
            dataTask.resume()
        }
    }

    /// A request forwarded to the server: its scheme task, the page's URL for it, the server's origin, and whether
    /// WebKit has its response yet.
    private final class Forward {
        let task: NSObject, url: URL, origin: URL
        var started = false
        init(task: NSObject, url: URL, origin: URL) { self.task = task; self.url = url; self.origin = origin }
    }
    /// By URLSessionTask.taskIdentifier, until the task completes or WebKit stops it.
    private var forwards: [Int: Forward] = [:]
    /// The server's answers stream into their scheme tasks as they come (an AI chat's stream, EventSource, a streamed
    /// route handler: a browser reads them as they come), with the server's headers; no idle timeout, as Chrome and
    /// every other request to the app's server (NNWebFetch.noIdleTimeout). Android: NNWebIslands.kt's
    /// WebResourceResponse over the connection's stream. One session for the process (NNWebIslands.shared).
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.default
        config.httpCookieStorage = .shared // fetch() and the route requests use it too
        config.timeoutIntervalForRequest = NNWebFetch.noIdleTimeout
        config.protocolClasses = Self.protocolClasses + (config.protocolClasses ?? [])
        return URLSession(configuration: config, delegate: NNWebForwardRelay(self), delegateQueue: .main)
    }()
    /// URLProtocols the forward session asks first (a session of its own does not see `URLProtocol.registerClass`'s):
    /// ios/Tests/DOM's NNFrameCapture. Set before the first forwarded request.
    nonisolated(unsafe) static var protocolClasses: [AnyClass] = []

    /// The server's response: WebKit gets its status and headers (but Set-Cookie, which the cookie store took, and the
    /// transfer framing URLSession undid: Content-Encoding, Transfer-Encoding, and then Content-Length), as the page's URL.
    @MainActor
    fileprivate func received(_ dataTask: URLSessionTask, _ response: URLResponse) -> Bool {
        guard let f = forwards[dataTask.taskIdentifier] else { return false }
        // a redirect to another origin is never served as nn-web://app (its document would be the page's)
        guard let http = response as? HTTPURLResponse, let final = http.url,
              final.scheme == f.origin.scheme, final.host == f.origin.host, final.port == f.origin.port else {
            NSLog("next-native: web islands: %@ redirected to another origin: not served", f.url.path)
            end(dataTask, URLError(.badServerResponse))
            return false
        }
        // the islands page's own HTTP error (dev: the companion's 500 while its first bundle failed or builds, its 404
        // with no page file yet) fails its load, so provisionalFailed loads it again; WebKit would show the answer as the
        // page (no provisional failure, no retry). Android: onReceivedHttpError (twin-small-leftovers)
        if http.statusCode >= 400, f.url.path == NNWebIslands.pagePath {
            end(dataTask, URLError(.badServerResponse))
            return false
        }
        var headers: [String: String] = [:]
        let decoded = http.value(forHTTPHeaderField: "Content-Encoding") != nil
        for case let (name as String, value as String) in http.allHeaderFields {
            switch name.lowercased() {
            case "set-cookie", "content-encoding", "transfer-encoding": continue
            case "content-length" where decoded: continue
            default: headers[name] = value
            }
        }
        if http.value(forHTTPHeaderField: "Content-Type") == nil { headers["Content-Type"] = "application/octet-stream" }
        if http.value(forHTTPHeaderField: "Cache-Control") == nil { headers["Cache-Control"] = "no-cache" }
        f.started = true
        NNWebKit.head(f.task, HTTPURLResponse(url: f.url, statusCode: http.statusCode, httpVersion: "HTTP/1.1", headerFields: headers)!)
        return true
    }

    /// A redirect of a forwarded request: followed within the server's origin only (Android's forward checks each hop
    /// too). URLSession followed any before (the page's headers, the dev token and the app's cookie store went to the
    /// other host, an https answer could go on over http) and only the last hop's origin was checked.
    @MainActor
    fileprivate func redirects(_ task: URLSessionTask, to request: URLRequest) -> Bool {
        guard let f = forwards[task.taskIdentifier] else { return false }
        guard let next = request.url, next.scheme == f.origin.scheme, next.host == f.origin.host, next.port == f.origin.port else {
            NSLog("next-native: web islands: %@ redirected to another origin: not served", f.url.path)
            end(task, URLError(.badServerResponse))
            return false
        }
        return true
    }

    @MainActor
    fileprivate func received(_ dataTask: URLSessionTask, _ data: Data) {
        if let f = forwards[dataTask.taskIdentifier], f.started { NNWebKit.body(f.task, data) }
    }

    /// The forwarded request ended (`error`: failed or cut; no answer yet: a network error for the page's fetch, as a
    /// browser's; mid-body: the body errors, as a browser's). A chunked body the server drops (no last chunk) ends
    /// without an error from URLSession, so the page reads it as complete (Chrome: a network error; docs/LIMITS.md).
    @MainActor
    fileprivate func end(_ dataTask: URLSessionTask, _ error: Error?) {
        guard let f = forwards.removeValue(forKey: dataTask.taskIdentifier) else { return } // stopped
        tasks[ObjectIdentifier(f.task)] = nil
        if let error {
            if f.url.path == NNWebIslands.pagePath { NSLog("next-native: web islands: the page's document from %@ failed: %@", f.origin.absoluteString, "\(error)") }
            return NNWebKit.fail(f.task, f.started ? error : URLError(.fileDoesNotExist))
        }
        if !f.started { return fail(f.task) }
        NNWebKit.finish(f.task)
    }

    /// The last bundle's pack (its file's URL: an adopted deployment's differs), opened on its first chunk request.
    private var pack: (url: URL?, pack: NNWebPack?)?

    @MainActor
    private func chunk(_ bundle: NNBundle, _ name: Substring) -> Data? {
        let url = bundle.file(NNWebPack.file)
        if pack == nil || pack?.url != url { pack = (url, NNWebPack(bundle)) }
        return pack?.pack?.chunk(name)
    }

    @objc(webView:stopURLSchemeTask:)
    func stop(_ webView: UIView, task: NSObject) {
        MainActor.assumeIsolated {
            if let dataTask = tasks.removeValue(forKey: ObjectIdentifier(task)) {
                forwards[dataTask.taskIdentifier] = nil
                dataTask.cancel()
            }
            if let key = parked.first(where: { $0.value.task === task })?.key { parked[key] = nil }
        }
    }

    @MainActor
    private func respond(_ task: NSObject, url: URL, data: Data, type: String, status: Int = 200) {
        let headers = ["Content-Type": type, "Content-Length": String(data.count), "Cache-Control": "no-cache"]
        NNWebKit.respond(task, HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!, data)
    }

    @MainActor
    private func fail(_ task: NSObject) {
        NNWebKit.fail(task, URLError(.fileDoesNotExist))
    }

    private static func mimeType(_ ext: String) -> String {
        switch ext.lowercased() {
        case "html": "text/html; charset=utf-8"
        case "js", "mjs": "text/javascript; charset=utf-8"
        case "css": "text/css; charset=utf-8"
        case "json": "application/json"
        case "svg": "image/svg+xml"
        case "png": "image/png"
        case "jpg", "jpeg": "image/jpeg"
        case "webp": "image/webp"
        case "gif": "image/gif"
        case "avif": "image/avif"
        case "ico": "image/x-icon"
        case "bmp": "image/bmp"
        case "ttf": "font/ttf"
        case "otf": "font/otf"
        case "woff": "font/woff"
        case "woff2": "font/woff2"
        case "wasm": "application/wasm" // WebAssembly.instantiateStreaming of an island's asset (web-islands.ts ASSETS_DIR)
        default: "application/octet-stream"
        }
    }
}

/// Web island milestones and bridge latencies (ms since process start), written to Documents/nn-web.json when
/// launched with `-NNWebTimings YES` ( reads it).
#if !NN_STRIP_DIAGNOSTICS
@MainActor
final class NNWebTimings {
    let enabled = UserDefaults.standard.bool(forKey: "NNWebTimings")
    private var values: [String: Any] = [:]
    private var scheduled = false

    func mark(_ name: String) { set(name, NNBenchMarker.msSinceProcessStart()) }

    func set(_ name: String, _ value: Any) {
        guard enabled else { return }
        if values[name] == nil { values[name] = (value as? Double).map { ($0 * 10).rounded() / 10 } ?? value }
        save()
    }

    func append(_ name: String, _ ms: Double) {
        guard enabled else { return }
        values[name] = (values[name] as? [Double] ?? []) + [(ms * 10).rounded() / 10]
        save()
    }

    private func save() {
        guard !scheduled else { return }
        scheduled = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [self] in
            MainActor.assumeIsolated {
                scheduled = false
                var json = values
                json["pid"] = Int(getpid())
                guard let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first,
                      let data = try? JSONSerialization.data(withJSONObject: json, options: [.sortedKeys]) else { return }
                try? data.write(to: dir.appendingPathComponent("nn-web.json"), options: .atomic)
            }
        }
    }
}
#else
// NN_STRIP_DIAGNOSTICS (plain release builds, build-direct.sh): no timings, the call sites stay
@MainActor
final class NNWebTimings {
    var enabled: Bool { false }
    @inline(__always) func mark(_ name: String) {}
    @inline(__always) func set(_ name: String, _ value: Any) {}
    @inline(__always) func append(_ name: String, _ ms: Double) {}
}
#endif

/// A release page's chunks (compiler web-islands.ts packChunks): `web/islands.pack`, their bytes in zlib blocks
/// (memory-mapped: NNPayloadFile), and `web/islands.index`, a line `name\toffset\tlength` each. One file in place of
/// thousands: each its own compression and 4 KB block in the .app (web-island-bundles §9.1). The page's URLs stay
/// `/__nn/web/islands/<name>`, as Rolldown wrote its imports.
final class NNWebPack {
    static let prefix = "/__nn/web/islands/", file = "web/islands.pack"
    /// Decoded 64 KiB blocks kept (≤ 4 MiB): a chunk is ~5 KB of a block, and every pooled page loads its islands'
    /// chunks on its own, so without them each page decodes the same blocks again (island-chunk-packing §4).
    static let cacheBlocks = 64
    private let data: NNPayloadFile
    private let index: [Substring: Range<Int>]

    init?(_ bundle: NNBundle) {
        guard let url = bundle.file(Self.file), let data = NNPayloadFile(url: url, cacheBlocks: Self.cacheBlocks), let indexURL = bundle.file("web/islands.index"),
              let text = try? String(contentsOf: indexURL, encoding: .utf8) else { return nil }
        var index: [Substring: Range<Int>] = [:]
        for line in text.split(separator: "\n") {
            let f = line.split(separator: "\t")
            guard f.count == 3, let at = Int(f[1]), let n = Int(f[2]), at >= 0, n >= 0, at <= data.count, n <= data.count - at else { return nil } // (no `at + n`: it traps on overflow)
            index[f[0]] = at..<at + n
        }
        self.data = data
        self.index = index
    }

    func chunk(_ name: Substring) -> Data? { index[name].map { Data(data.read($0)) } }
}

#if DEBUG
extension NNWebIslands {
    /// Dev: the web islands page gained these modules (companion `web` with `modules`: a new web island came as an
    /// islands patch). The spare page keeps its page, lacking them (spareLacks); only those modules' islands load the page
    /// again, the others keep theirs and their state. Android: NNWebIslands.reloadPages(modules).
    func reloadPages(of modules: Set<String>) {
        if spare != nil { spareLacks.formUnion(modules) }
        for view in islands.values.compactMap(\.view) where modules.contains(view.module) { reload(view) }
    }

    /// Dev: a save changed these of the page's modules (companion `web` with `changed`; also a route's first compile adding
    /// client deps: companion depsAdded). The spare keeps its page, lacking them (spareLacks: a reload here made the first
    /// island of a dev run wait for a whole page load again, the demo's `/client`); an island
    /// loads the page again when it is one of them or its props name one (a server child, a component passed as a value,
    /// a provider re-created around it: web-proxy.js); the others keep their page and state until props naming one
    /// come (NNWebIslandView.update). Returns how many loaded again. Android: NNWebIslands.reloadChanged.
    @discardableResult func reloadPages(changed: Set<String>) -> Int {
        if spare != nil { spareLacks.formUnion(changed) }
        var reloaded = 0
        for view in islands.values.compactMap(\.view) {
            if view.renders(changed) { reload(view); reloaded += 1 } else { view.outdated.formUnion(changed) }
        }
        return reloaded
    }

    func reloadPage(_ view: NNWebIslandView) { reload(view) }

    /// Dev: the session's first web island's first render (its content drawn, in its box or the overlay layer), in the dev log (and the CLI's terminal): how long after its
    /// mount, when since process start (dev-island-latency). Android: NNWebIslands.devFirstRender.
    func devFirstRender(_ module: String, mount: Double, at: Double) {
        guard devOrigin != nil, !toldVisible else { return }
        toldVisible = true
        NNDevLog.shared.add("info", String(format: "next-native: web island %@ rendered %.0f ms after its mount (%.0f ms since process start)", module, at - mount, at))
    }

    /// Dev: the page's CSS changed (companion `web` with `css`): live pages take the new islands.css in place (island.js
    /// `css`) and keep their islands' state, the spare page too. Android: NNWebIslands.reloadCss.
    func reloadCss() {
        // the spare keeps its page (dev preloads it as soon as the bundle names web islands, and the first route's CSS
        // comes right after); a page still loading takes the CSS once ready (cssMissed)
        for webView in islands.values.compactMap(\.view?.webView) + [spare].compactMap({ $0 }) {
            let id = ObjectIdentifier(webView)
            if ready.contains(id) { NNWebKit.call(webView, "__nnWebIsland.css") } else { cssMissed.insert(id) }
        }
        cssMissed.formUnion(loading) // pages opened from the host for waiting islands
    }
}
#endif

/// URLSession's delegate for NNWebSchemeHandler's forwarded requests (the session retains its delegate: this holds the
/// handler weakly). Callbacks arrive on the main queue.
private final class NNWebForwardRelay: NSObject, URLSessionDataDelegate {
    private weak var handler: NNWebSchemeHandler?
    init(_ handler: NNWebSchemeHandler) { self.handler = handler }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        let go = MainActor.assumeIsolated { handler?.received(dataTask, response) ?? false }
        completionHandler(go ? .allow : .cancel)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        MainActor.assumeIsolated { handler?.received(dataTask, data) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        let follow = MainActor.assumeIsolated { handler?.redirects(task, to: request) ?? false }
        if !follow { task.cancel() }
        completionHandler(follow ? request : nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        MainActor.assumeIsolated { handler?.end(task, error) }
    }
}

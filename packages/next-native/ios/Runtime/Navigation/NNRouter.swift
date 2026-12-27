// Navigation (SPEC §10.4): layouts persist like on the web. The app has one screen; the first route renders its whole
// tree, and every navigation after it swaps the content of one route segment only: the first segment the new route
// does not share with the current one (NNSegments.swift). The layouts above it, their fixed chrome (a tab bar) and their
// islands stay as they are; usePathname in them follows the route. What a navigation replaced is parked with its
// islands (NNPage.below) and comes back with going back.
//
// How a navigation looks follows from where it comes from, with no app changes:
//   * a link in page content or router.push() adds a Back step. When the layouts only wrap the page, UIKit handles
//     the push, pop and swipe (NNDocumentStack). Shared chrome defaults to a swap with button Back only.
//   * a link in a layout, outside the segment it replaces (a tab bar, a section nav) → switch: in place, no slide;
//   * router.replace(), redirect() and HTTP redirects → replace the entry: the same page (other search params) in place,
//     another page with the push animation and no back step (`slidesReplace`); back / router.back() → the previous entry.
//
// next-native/tab-bar (SPEC §10.0 item 5, NNTabBar.swift): with app tab mechanics (`navigationStyle="app"`, the native
// default) every tab keeps its own history: `pages` is the shown tab's stack, the others wait in `tabs` with their
// content parked. Tapping a tab shows its last screen at once (no request), tapping the current tab goes back to its
// first screen (or scrolls to the top there); any other navigation to a tab's first page selects that tab (never a
// push inside another tab), and a deep link opens in the tab its route belongs to. `native-tabbar` shows the system tab
// bar (NNSystemTabBar.swift) in place of the app's tab bar markup, in the launch's first frame.
//
// Modal routes (NNRouter+Slots.swift): a soft navigation an intercepting route catches
// (`@modal/(.)photos/[id]`, from the current page's `nextUrl`) is a `.modal` entry that swaps the parallel slot's content
// over the page, shown in a native sheet (Presentation/NNRouteSheet); back restores the slot. Hard navigations (cold
// launch, deep links) show the full page.
//
// Routes resolve through the bundle's route table (next.config redirects and rewrites, dynamic segments, 404s).
// Payloads come from the bundle (prerendered paths, static shells, the 404 page, a route's loading state), the prefetch
// cache (links in view or pressed: NNPrefetch.swift) first, then live from `bundle.origin` (dynamic routes and holes,
// OTA refresh, dev server: never a stored page, so dev shows loading states and fresh data as Chrome does), streamed. A navigation request sends Next's router state tree with the
// `refetch` marker on the swapped segment, as the browser router does: the server renders that segment and below.

import Network
import UIKit

/// The dev client's side of the router (error overlay, Next's dev request header).
@MainActor
protocol NNRouterDevHooks: AnyObject {
    /// A live payload was rendered.
    func router(_ router: NNRouter, didLoad payload: NNRoutePayload, for route: String)
    func router(_ router: NNRouter, didFail error: Error, for route: String)
    /// The bottom tab bar laid out (dev views stay above it).
    func routerDidLayoutTabBar(_ router: NNRouter)
    /// A pushed entry held with nothing to show (NNPage.heldMount, the spinner over the page left) got its first payload:
    /// a long wait on a route without a loading.tsx is the dev button's hint (V0 item 2).
    func router(_ router: NNRouter, heldPage page: NNPage, since: CFTimeInterval)
    /// A held push's payload (NNPage.heldMount) links stylesheets the dev style table has not converted, or uses client
    /// modules the loaded islands lack (both are asked for now): true keeps the push held, the page left and the dev
    /// button's progress showing, until they are in or a module failed (`retryHeld`), as Chrome keeps the old page until
    /// the new one can render. Else that page showed its layouts' backgrounds alone, its client components pending, for
    /// as long as the islands rebuilt (Edge's /login: 18 s, white for 4 of them:).
    func router(_ router: NNRouter, isMissingPartsOf payload: NNRoutePayload) -> Bool
    /// A complete prefetch was shown without a live fetch (the dev client looks for a server component's error in it).
    func router(_ router: NNRouter, didShowPrefetched payload: NNRoutePayload, for route: String)
    /// The top page rendered a payload (its rows so far or the whole route).
    func routerDidRender(_ router: NNRouter)
    /// What a failed load says on the page: the cause and the fix when a dev server is unreachable, else nil (the
    /// system's text; release builds always show that).
    func describe(_ error: Error) -> String?
}

final class NNRouter: UIViewController, NNNavigator, UIGestureRecognizerDelegate {
    /// Bundle for the screen (`apply(_:)` restyles it).
    var bundle: NNBundle? {
        didSet { // an entry made before any bundle (the first dev session's launch page): the segments its routes share now
            for p in allPages where p.segments == nil && !p.isModal { p.segments = segments(of: p.route) }
        }
    }
    weak var dev: NNRouterDevHooks?
    /// The deployment whose payloads this router renders (SPEC §15.1, `NNRouteFetch.other`): the bundle's; nil in dev
    /// (the dev server's payloads).
    var deployment: NNRouteFetch.Running? { dev == nil ? bundle.flatMap { b in b.key.map { ($0, b.pinnable) } } : nil }

    /// The app's one screen (nil until the dev shell has a bundle).
    private(set) var screen: NNScreenController?
    /// The history: the first entry, then one per navigation; the last one is on screen. With app tab mechanics, the
    /// shown tab's stack (`allPages`: every tab's).
    private(set) var pages: [NNPage] {
        didSet { if swipe == nil, oldValue.last !== pages.last { actionVersion &+= 1 } }
    }
    /// A submission stays discarded after returning to its page. A blocked link or a dialog closing does not count.
    private(set) var actionVersion = 0
    var top: NNPage? { pages.last }

    /// Every entry the router keeps: the shown stack's and, with app tab mechanics, the other tabs' (the entries below a
    /// tab section are in every stack, listed once).
    var allPages: [NNPage] {
        guard let stacks = tabs?.stacks, !stacks.isEmpty else { return pages }
        var seen = Set(pages.map(ObjectIdentifier.init))
        return pages + stacks.values.flatMap(\.pages).filter { seen.insert(ObjectIdentifier($0)).inserted }
    }

    /// The server's data changed (a revalidating Server Action, a dev server edit): every entry but `page` loads its
    /// payload again when it is shown again, the screens the other tabs keep included.
    func markStale(except page: NNPage?) {
        for p in allPages where p !== page { p.isStale = true }
    }
    /// The entries `navigate` opens while set load their whole route first (NNPage.refreshesAll): a Server Action's
    /// redirect after it revalidated.
    var opensRefreshingAll = false
    /// The navigation being started is router.experimental_gesturePush's (NNIslandsRuntime): its page shows what the
    /// cache holds and asks for nothing (NNPage.isGesture).
    static var pendingGesture = false
    /// A Server Action's redirect answered with the target's payload (Next's createRedirectRenderResult streams an
    /// app-relative target's RSC in the action's response): the navigation to that route shows it without a request of
    /// its own, as server-action-reducer renders the redirect's flight data (one round trip). Taken by the next `load`.
    var handedPayload: (route: String, payload: NNRoutePayload, bytes: FlightPayloadBytes)?
    /// The push or pop animation that runs.
    private var transition: NNSegmentTransition? {
        didSet { if transition == nil, oldValue != nil { screen?.document.overlays.navigationEnded() } }
    }
    /// A push or pop animation is running.
    var isTransitioning: Bool { transition != nil }
    private var fetchGeneration: [ObjectIdentifier: Int] = [:]
    /// Navigations started (links, router calls, back / forward, history.go): a Server Action answered after the count
    /// moved was discarded by a navigation, as Next's action queue discards it (NNServerActions).
    private(set) var navigationsStarted = 0
    /// Outcomes of `revalidateBundled` ("same build", "new build", "unreachable", "no build id"): agent tree.
    private(set) var revalidations: [String: Int] = [:]
    /// Entries left by going back (route, how it was opened), most recent last: forward() opens them again the same way;
    /// a new navigation clears them.
    private var forwardRoutes: [NNTabs.Forward] = []
    /// Content going back left, kept while Next's back/forward cache keeps its React state (`cacheComponents`): forward
    /// or a link to the same page shows it again (NNBackForwardCache, SPEC §10.4).
    private(set) lazy var keptPages: NNBackForwardCache<NNKeptPage> = {
        let cache = NNBackForwardCache<NNKeptPage>(cacheComponents: bundle?.manifest.cacheComponents == true)
        cache.onEvict = { $0.screen?.free($0.content) }
        return cache
    }()
    /// Presented routes' boundaries made so far (their slot names, `$nn-present-<n>`).
    private var presentedSlots = 0
    /// The page's content under the presented routes on top, its islands frozen on the page's route meanwhile.
    private weak var frozenUnder: NNElement?
    /// Partial Prefetching: payloads of links in view or pressed, for the first frame of their navigation.
    let prefetcher = NNPrefetcher()
    /// The document's next-native/tab-bar and, with app tab mechanics, the stacks of the tabs not shown.
    private(set) var tabs: NNTabs?
    /// The system tab bar (`native-tabbar`), while the document's tab bar asks for it: a standalone bar (iPhones).
    private(set) var systemTabBar: NNSystemTabBar?
    /// The system tab bar on an iPad or a vertical-bar display (the iPhone Duo): a tab bar controller that shows the
    /// screen in its selected tab (NNTabBarHost). Made once, at the first system tab bar; hidden, not removed, after.
    private(set) var tabHost: NNTabBarHost?
    /// Whether this device gets the tab bar controller (NNTabBarHost.wanted: an iPad, the Duo, a bar that minimizes on
    /// scroll), decided at the first system tab bar.
    private var tabHostWanted: Bool?
    private func usesTabHost(_ bar: NNTabBar) -> Bool {
        if let tabHostWanted { return tabHostWanted }
        let wanted = NNTabBarHost.wanted(view.window?.windowScene?.traitCollection ?? traitCollection, minimizes: bar.minimize != .never)
        tabHostWanted = wanted
        return wanted
    }
    /// A picture of the controller's bottom bar that a navigation out of the tabs' layout carries with the outgoing
    /// content (and back with the page below), as the standalone bar itself is carried (`showHostBar`); `hostBarComing`
    /// while it comes back (the bar shows when that animation ends).
    private var hostBarPicture: (view: UIView, frame: CGRect)?
    private var hostBarComing = false
    /// The room of the app's own accessory above the bar (NNTabBarHost.accessoryRoom) at the last layout.
    private var accessoryRoom: CGFloat = 0
    /// The vertical bar's frame in the window at the last layout (`sideTabBar`).
    private var sideColumn: CGRect = .zero
    /// The system tab bar on screen at the bottom (the deployment prompt sits above it), nil when it is elsewhere.
    var bottomTabBar: UIView? {
        if let host = tabHost { return host.placement == "bottom" ? host.bottomView : nil }
        return systemTabBar?.tabBar
    }
    /// The controller's vertical bar on screen at the trailing edge (the iPhone Duo), nil when it is elsewhere.
    var sideTabBar: UIView? { tabHost.flatMap { $0.placement == "side" ? $0.tabBar : nil } }
    /// The pushes that open a document of their own (NNPage.opensDocument) in a real UINavigationController: one view
    /// controller per document, UIKit draws their push, pop and back swipe (NNDocumentStack). `-NNDocumentStack NO`:
    /// NNSegmentTransition's slide for them too (measurements).
    private(set) var documents: NNDocumentStack?
    private static let documentPushes = UserDefaults.standard.object(forKey: "NNDocumentStack") == nil || UserDefaults.standard.bool(forKey: "NNDocumentStack")
    /// `-NNNavAnimations NO`: navigations swap without animating (measurements of the swap alone).
    private static let navAnimations = UserDefaults.standard.object(forKey: "NNNavAnimations") == nil || UserDefaults.standard.bool(forKey: "NNNavAnimations")
    /// Push / pop slides: not while glimm's curtain covers the screen (the route swaps under it: Presentation/NNGlimmBand)
    static var animates: Bool { navAnimations && !NNGlimmBand.covers }
    /// How long a push's transition waits for the islands of what comes in to mount (`entered`; Android ISLANDS_WAIT_MS).
    static let islandsWait: CFTimeInterval = 1

    init(first page: NNPage, bundle: NNBundle?) {
        self.bundle = bundle
        pages = [page]
        super.init(nibName: nil, bundle: nil)
        page.router = self
        prefetcher.router = self
        prefetcher.onInvalidate = { [weak self] in self?.screen?.prefetchVisibleLinks(force: true) }
        prefetcher.beforeRequest = { [weak self] in self?.screen?.scanLinksNow() }
        keptPages.shown(page.route) // (the launch's page: Next's lists start with it)
        if let bundle { setScreen(Self.makeScreen(route: page.route, bundle: bundle)) }
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func didReceiveMemoryWarning() {
        super.didReceiveMemoryWarning()
        keptPages.clear() // (Next's back/forward cache: what going back left)
        dropPreparedTabs()
    }

    /// The screen picks the status bar's style (light text on a dark `themeColor` strip, SPEC §10.5).
    /// (the splash's while it covers the screen: NNSplash.statusBarStyle)
    override var childForStatusBarStyle: UIViewController? { NNSplash.statusBarStyle != nil ? nil : tabHost ?? documents?.nav ?? screen }
    override var preferredStatusBarStyle: UIStatusBarStyle { NNSplash.statusBarStyle ?? .default }

    override func viewDidLoad() {
        super.viewDidLoad()
        updateBackdrop()
        if Self.documentPushes {
            let stack = NNDocumentStack()
            documents = stack
            addChild(stack.nav)
            stack.nav.view.frame = view.bounds
            stack.nav.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            view.insertSubview(stack.nav.view, at: 0)
            stack.nav.didMove(toParent: self)
            stack.gestureDelegate = self
            stack.attachGestures()
            stack.onSwipeBegan = { [weak self] in self?.documentSwipeBegan() }
            stack.onSettle = { [weak self] in self?.syncDocuments() }
        }
        if let screen { embed(screen) }
        let edge = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(backSwipe(_:)))
        edge.edges = .left
        edge.delegate = self
        view.addGestureRecognizer(edge)
        let content = UIPanGestureRecognizer(target: self, action: #selector(backSwipe(_:)))
        content.delegate = self
        // a trackpad's two-finger swipe (an iPad's, an iOS app's on a Mac) is scroll input, not a touch: a pan ignores it
        // unless asked
        content.allowedScrollTypesMask = .continuous
        view.addGestureRecognizer(content)
        contentPan = content
    }

    private weak var contentPan: UIPanGestureRecognizer?

    // UIKit rounds both documents during a push or pop (including a back swipe). Their transparent
    // navigation container exposes this view at the corners. Follow the screen's resolved CSS canvas
    // after layout, keeping the launch backing until then and under translucent paint (don't tint twice).
    private func updateBackdrop() {
        guard let view = viewIfLoaded else { return }
        let canvas = screen?.viewIfLoaded?.backgroundColor
        let color = canvas.flatMap { $0.cgColor.alpha == 1 ? $0 : nil } ?? NNSplash.canvas
        if view.backgroundColor != color { view.backgroundColor = color }
    }

    private func setScreen(_ screen: NNScreenController) {
        keptPages.clear() // (another deployment's document: what the old one kept goes with it)
        self.screen = screen
        screen.navigator = self
        screen.onLayout = { [weak self] _ in
            self?.updateBackdrop()
            self?.top?.screenDidLayout()
            self?.syncTabs()
        }
        screen.document.isCurrentTab = { [weak self] href, match, tabs in self?.isCurrentTab(href, match: match, among: tabs) ?? false }
        screen.document.routeSheets.onDismiss = { [weak self] element in self?.dismissModal(element) }
        // SPEC §10.6a: a route sheet's style is its entry's; an entry with `navigate` listeners keeps its sheet up
        screen.document.routeSheets.presentationOf = { [weak self] key in self?.pages.last { $0.isModal && "\($0.slot)@\($0.depth)" == key }?.presentation }
        screen.document.routeSheets.asksBeforeDismiss = { [weak self] element in self?.modalAsks(element) ?? false }
        screen.document.routeSheets.onDismissAttempt = { [weak self] element in self?.modalDismissAttempted(element) }
        // a persistent sheet rests above the system tab bar at the bottom, the standalone one or the controller's
        // (NNOverlayController.barOverlap)
        screen.document.overlays.bottomBar = { [weak self] in self?.bottomTabBar }
        screen.document.overlays.sideBar = { [weak self] in self?.sideTabBar }
        screen.document.overlays.keepBarAbove = { [weak self] container in
            self?.barAbove = container
            self?.placeSystemTabBar()
        }
        screen.document.overlays.navigating = { [weak self] in self?.transition != nil || self?.swipe != nil }
        if let documents, isViewLoaded { return documents.host(screen) }
        addChild(screen)
        if isViewLoaded { embed(screen) }
        screen.didMove(toParent: self)
    }

    private func embed(_ screen: NNScreenController) {
        if let documents { return documents.host(screen) } // (the view controller on top)
        screen.view.frame = view.bounds
        screen.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.insertSubview(screen.view, at: 0)
    }

    /// The screen for `route` with islands attached (attached before its first render).
    static func makeScreen(route: String, bundle: NNBundle) -> NNScreenController {
        NNRootTheme.restore(bundle.key) // the process's first one
        var env = NNStyleEnv(dark: false, width: 0, height: 0)
        if #available(iOS 26, *) { env.liquidGlass = true } // before the first render: <html data-nn-glass> (NNTreeRenderer)
        env.reduceTransparency = UIAccessibility.isReduceTransparencyEnabled // (no glass drawn under it)
        let document = NNDocument(styles: bundle.styles, fonts: bundle.fonts, env: env)
        document.inputModality = NNApplication.inputModality
        document.resolveAsset = bundle.resolveAsset
        document.images = bundle.manifest.images
        let screen = NNScreenController(route: route, document: document, overrides: nnGeneratedOverrides)
        NNIslandsRuntime.shared.attach(to: screen, bundle: bundle)
        return screen
    }

    // MARK: - Navigation

    /// Opens an href: an in-app route (after next.config redirects) swaps the content of the segment it does not share
    /// with the current route, pushed or switched as `origin` (the element the navigation comes from) says; `replace`
    /// replaces the current entry; the current route does nothing and the route below goes back; other origins open in
    /// the system. `scroll: false` keeps the scroll position.
    /// `hard`: a new document on the web (a deep link): no interception, the full page with its slots' defaults.
    /// `document`: a new document as a GET form's submission loads (Android pushes a new screen): a pushed entry whose
    /// page renders from scratch below the root layout (its client state reset), also for the URL shown.
    /// `kind`: what a `#fragment` on the URL shown does (a link's, `location`'s: `.link`; Next's router: `.next`).
    /// `server`: `href` is a server path (an element's `href`, a `Location`; NNBasePath), not a route.
    func navigate(_ href: String, replace: Bool = false, origin: NNElement? = nil, scroll: Bool = true, hard: Bool = false, document: Bool = false,
                  kind: SameDocument = .link, server: Bool = false) {
        navigationsStarted &+= 1
        // an island's transition types (NNIslandsRuntime) are this navigation's only, whichever way it goes
        defer { NNViewTransition.pendingTypes = nil }
        if blockedNavigation(href) { return }
        releaseHeldTab()
        // (against the URL shown, as a browser's base URL: a pushState / replaceState may have moved it off the route; the
        // page below a held entry while that waits: `?tab=2` of the page shown is that page's)
        let shown = (top?.heldMount != nil && pages.count > 1 ? pages[pages.count - 2] : top).map { Self.withoutHash($0.url) } ?? "/"
        switch destination(href, from: shown, server: server) {
        case .route(let requested)?:
            let softLink = kind == .next || (origin?.closest({ $0.tag == "a" }) != nil && !Self.plainLink(origin))
            let route = softLink && !hard && !document && Self.hash(href) == nil
                ? prefetcher.redirect(requested, from: top?.nextUrl ?? "/") ?? requested : requested
            // Hand off before changing the stack, including the fragment (the route itself has none).
            if !hard, !document, let p = requestedPresentation(for: route, origin: origin), p.style == .browser,
               let url = p.browserURL(route + (Self.hash(href).map { "#" + $0 } ?? ""), origin: bundle?.origin) {
                return NNOpenOutside.open(url)
            }
            if let top, route != top.route { supersedeHeld(top) }
            // the page opened (pushed by go / open) scrolls to `hash` once it shows the element
            func openedAt(_ hash: String, below top: NNPage) {
                guard let page = self.top, page !== top else { return }
                page.documentEntries[0].url = route + "#" + hash
                page.fragment = Self.decoded(hash)
                page.fragmentSetsTarget = kind == .link
                page.scrollToPendingFragment()
                // (shown already: JS hears the URL with its fragment)
                NotificationCenter.default.post(name: Self.didChangeDocument, object: page, userInfo: ["op": "replace", "events": false])
            }
            // `#…`: on the URL shown, a same-document navigation (a history entry, the fragment's scroll, `:target`);
            // another page scrolls to it once it shows the element
            if !document, let hash = Self.hash(href), let top {
                // (`/blog/x/` shown, `#a` resolved to `/blog/x`: the same page in a trailingSlash app)
                if route == shown || route == Self.route(shown, from: "/") {
                    // (next/link or Next's router to the URL shown, its fragment too: Next refreshes the page; another fragment scrolls)
                    if kind == .next || origin?.closest({ $0.tag == "a" && $0.isClientLink }) != nil, !replace, top.url == shown + "#" + hash, top.route == shown { return go(route, replace: false, origin: origin, scroll: false) }
                    return sameDocument(shown + "#" + hash, kind: kind, replace: replace, scroll: scroll)
                }
                if route == top.route || route == Self.route(top.route, from: "/") { // (the page's route, shown off it)
                    return sameDocument(route + "#" + hash, kind: kind, replace: replace, scroll: scroll)
                }
                if !replace { top.dropForwardDocumentEntries() }
                opensFragment = true
                go(route, replace: replace, origin: origin, scroll: scroll, hard: hard)
                opensFragment = false
                return openedAt(hash, below: top)
            }
            if !replace { top?.dropForwardDocumentEntries() }
            if !replace, tabs?.isApp == true, let tab = tabItem(origin)?.href { return selectTab(tab) }
            if document, !replace, let top, !top.isModal {
                finishTransition()
                forwardRoutes = []
                let segments = segments(of: route)
                // (a GET form's action keeps its #fragment: the new document opens scrolled to it, as Chrome; Android too)
                let hash = Self.hash(href)
                if hash != nil { opensFragment = true }
                open(route, segments: segments, depth: screen?.availableDepth(upTo: 1) ?? 1, entry: .push, scroll: scroll, hard: true)
                opensFragment = false
                if let hash { openedAt(hash, below: top) }
                return
            }
            go(route, replace: replace, origin: origin, scroll: scroll, hard: hard)
        case .external(let url)?: openExternal(url)
        case nil: break
        }
    }

    /// VoiceOver's escape (the two-finger scrub): an open modal dialog or overlay closes (as Escape on a keyboard), else
    /// back one entry when there is a page below, as Safari's Back; presented overlays answer for themselves first
    /// (NNOverlayController). Android: TalkBack's back gesture is the system back (NNNavigator.back).
    override func accessibilityPerformEscape() -> Bool {
        if let d = screen?.document, d.topLayer.closeRequest() || d.overlays.escape() { return true }
        guard pages.count > 1 else { return super.accessibilityPerformEscape() }
        traverseGuarded(-1, user: true) { [weak self] in self?.back() }
        return true
    }

    /// Back one history entry: the top page's previous same-document entry (a fragment's), else the entry below.
    func back() {
        navigationsStarted &+= 1
        dropWaitingReplace()
        if traverseDocument(-1) { return }
        popPage()
    }

    /// Back to the entry below, as it was left (its content, islands and scroll position), with a pop animation when
    /// the top one was pushed. `link`: a navigation to the route below (a Link, router.push) with its transition types:
    /// a navigation, so its view transition plays, as Chrome plays it (a history back plays none: `-NNVTBack`).
    func popPage(link types: [String]? = nil) {
        navigationsStarted &+= 1
        dropWaitingReplace()
        guard pages.count > 1, let top, let screen else { return }
        if let tabs, tabs.outer > 0, pages.count == tabs.outer + 1 { return leaveTabSection() } // a tab's first page
        finishTransition()
        // going back is a navigation too (Next's popstate transition, without types): its boundaries animate instead
        // of the pop slide
        if types != nil || NNViewTransition.animatesBack, top.slotSwaps.isEmpty, !top.isModal, view.window != nil,
           let vt = NNViewTransition.begin(document: screen.document, host: screen.view, leaving: screen.segment(at: top.depth, slot: top.slot),
                                           incoming: nil, entering: top.below, types: types ?? []) {
            pop(top, keep: false)
            vt.run(entering: screen.segment(at: top.depth, slot: top.slot))
            return
        }
        let transition = top.entry == .push && Self.animates && view.window != nil
            ? segmentTransition(.pop, leaving: screen.segment(at: top.depth), screen: screen, opensDocument: top.opensDocument) : nil
        guard let transition = top.opensDocument ? documentTransition(transition, level: documentLevel - 1) : transition else {
            pop(top, keep: false)
            return
        }
        let canKeep = keepable(top)
        self.transition = transition // the system tab bar the change hides or shows moves with it (embed, hideSystemTabBar)
        // the leaving content's views slide out with the animation: it is freed when the animation ends
        let taken = pop(top, keep: true)
        fetchGeneration[ObjectIdentifier(top)] = nil
        forwardRoutes.append(.init(top))
        start(transition, entering: screen.segment(at: top.depth)) { [weak self, weak screen] in
            if let taken, let screen { self?.leave(taken, of: top, screen: screen, keepable: canKeep) ?? screen.free(taken) }
        }
    }

    /// Back to the first entry of the history (of the shown tab's stack): the content at the shallowest depth the later
    /// entries swapped is put back in one step, their own content freed; `animated`: with a pop animation (a tap on the
    /// current tab). NNScreenTour's `home` too.
    func popToRoot(animated: Bool = false, keeping kept: Int = 1) {
        dropWaitingReplace()
        guard pages.count > kept, kept >= 1, let screen, let top else { return }
        let root = pages[kept - 1]
        finishTransition()
        guard swipe == nil else { return }
        if pages.dropFirst(kept).contains(where: { $0.isModal || !$0.slotSwaps.isEmpty }) {
            // modal routes' entries restore their slots as going back does, one entry at a time
            popHoldingSheets(to: kept)
            forwardRoutes = []
            return
        }
        let popped = Array(pages.dropFirst(kept))
        let depth = popped.map(\.depth).min() ?? 1
        // the first entry at that depth parked the first entry's content there; the entries before it (deeper) changed
        // parts of that content, the ones after it parked content that leaves with them. A first entry that never showed
        // (a tab's anchor below a cold launch's page) parked nothing: it is rendered from its payload.
        guard let k = popped.firstIndex(where: { $0.depth == depth }), popped[..<k].allSatisfy({ $0.below != nil }),
              popped[k].below != nil || (k == 0 && !root.isMounted) else {
            NNIslandsRuntime.shared.passOver(true)
            while pages.count > kept, let top = self.top { pop(top, keep: false) } // an entry that never showed content
            return NNIslandsRuntime.shared.passOver(false)
        }
        let content = popped[k].below
        if content == nil { prepare(root) }
        let wantsSlide = animated && Self.animates && view.window != nil
        let popsDocument = popped.contains(where: \.opensDocument)
        var transition = wantsSlide ? segmentTransition(.pop, leaving: screen.segment(at: depth), screen: screen, opensDocument: popsDocument) : nil
        if popsDocument { // (UIKit's pop to the first entry's document)
            transition = documentTransition(transition, level: pages.prefix(kept).filter(\.opensDocument).count)
        }
        let animates = transition != nil
        if let transition { self.transition = transition } // the system tab bar the change hides or shows moves with it
        top.scrollOffset = screen.scrollView.contentOffset
        if NNNavTimings.isEnabled {
            root.timing = NNNavTimings(route: root.route, transition: "pop-to-root", prefetched: "restored")
            root.timing?.willRestore()
        }
        pages = Array(pages.prefix(kept))
        forwardRoutes = []
        screen.route = root.route
        screen.document.showSheets(root.sheets)
        let keeps = content != nil && popped.count == 1 && keptPages.entries > 1 && keepable(top) // (as `pop`: NNBackForwardCache)
        var taken = content.map { screen.restoreSegment($0, depth: depth, payload: root.payload, disposal: animates || keeps ? .park : .free, parkedRoute: top.route) }
            ?? showFirstTime(root, depth: depth, disposal: animates ? .park : .free, parkedRoute: top.route)
        if keeps, let left = taken { leave(left, of: top, screen: screen, keepable: true); taken = nil }
        for page in popped[..<k].reversed() {
            if let below = page.below { screen.restoreSegment(below, depth: page.depth, payload: nil, disposal: .free) }
        }
        for page in popped {
            if page !== popped[k], !popped[..<k].contains(where: { $0 === page }), let below = page.below { screen.free(below) }
            page.below = nil
            fetchGeneration[ObjectIdentifier(page)] = nil
        }
        restoreScroll(root.scrollOffset)
        root.restored()
        didShow(root, pop: true)
        root.didBecomeTop()
        reloadIfStale(root)
        start(transition, entering: screen.segment(at: depth)) { [weak screen] in
            if let taken { screen?.free(taken) }
        }
    }

    /// router.forward(): the route last left by going back.
    func forward() {
        navigationsStarted &+= 1
        if traverseDocument(1) { return }
        guard let ahead = forwardRoutes.popLast() else { return }
        let route = ahead.route
        forwarding = ahead
        defer { forwarding = nil }
        // An in-place entry shows its held payload without a request.
        if let held = ahead.held, let top, route != top.route, Self.showsInPlace(route, over: top, hard: false) {
            return showInPlace(route, push: true, scroll: true, held: held)
        }
        let from = top
        go(route, replace: false, origin: nil, keepForward: true, entry: ahead.entry == .initial ? nil : ahead.entry,
           remembered: .some(ahead.presentation))
        if let top, top !== from, top.heldMount != nil { top.forwarded = true }
    }

    /// Install the document history before mount so the islands and the traversal event see the same URL.
    private var forwarding: NNTabs.Forward?
    private func restoreDocuments(_ page: NNPage) {
        guard let ahead = forwarding, ahead.route == page.route else { return }
        page.documentEntries = ahead.documents
        page.fragment = Self.hash(page.url).map(Self.decoded)
        page.fragmentSetsTarget = ahead.setsTarget
    }

    /// `history.go(delta)`: `delta` entries through the pages' same-document entries (a page left shows its last one),
    /// a page at a time; a delta out of the history's range does nothing (HTML).
    func traverse(_ delta: Int) {
        navigationsStarted &+= 1
        dropWaitingReplace()
        guard documentSwipe == nil, reaches(delta) else { return }
        NNIslandsRuntime.shared.passOver(true)
        defer { NNIslandsRuntime.shared.passOver(false) }
        var left = delta
        while left != 0, let page = self.top, !traverseDocument(left) {
            if left < 0 {
                left += page.documentIndex + 1
                passing = left != 0 // (a page on the way: Chrome fires one popstate, for the destination entry)
                popPage()
                passing = false
            } else {
                left -= page.documentEntries.count - page.documentIndex
                passing = true // (its entries on the way: its last one, then the page ahead)
                _ = traverseDocument(page.documentEntries.count - 1 - page.documentIndex)
                passing = left != 0
                forward()
                passing = false
            }
            if self.top === page { return } // (nowhere to go: a tab's first page)
        }
    }

    /// `traverse` pops (forward: opens) a page or shows an entry on the way to its destination entry: shown without
    /// popstate (location.js keeps the URL the traversal left for the destination's popstate and hashchange; Android
    /// NNNavigator.passing).
    private var passing = false

    /// Whether an entry `delta` away exists: behind, the pages' same-document entries; ahead, the top page's, then the
    /// pages a back left (Android NNNavigator.behind / ahead).
    func reaches(_ delta: Int) -> Bool {
        guard let top, delta != 0 else { return false }
        let behind = pages.dropLast().reduce(top.documentIndex) { $0 + $1.documentEntries.count }
        let ahead = top.documentEntries.count - 1 - top.documentIndex + forwardRoutes.reduce(0) { $0 + $1.documents.count }
        return delta < 0 ? -delta <= behind : delta <= ahead
    }

    /// What next/navigation's hooks report for `route`: pathname, search, params and segments.
    func navigationState(_ route: String) -> [String: Any] {
        let (path, query) = NNRouteTable.split(route)
        let match = bundle?.routeTable?.match(route)
        var segments = match?.segments ?? []
        var params = match?.params.mapValues(\.json) ?? [:]
        // a modal route's entry: the `children` chain is still the page under it (the slot shows the intercepting route)
        if let top, top.isModal, !top.isPresented, top.route == route, let under = pages.last(where: { !$0.isModal }) {
            segments = bundle?.routeTable?.match(under.route)?.segments ?? []
        } else if let top, top.route == route, let chain = top.interception?.segments?.segments {
            // an interception in place of the page: the interception route's tree (Next's getSelectedParams over it)
            let shown = chain.dropLast() // (`__PAGE__`)
            segments = shown.map { $0.param ?? $0.name }
            params = [:]
            for s in shown where s.type != nil {
                guard let value = s.param else { continue }
                if s.type!.hasPrefix("c") || s.type == "oc" { if !value.isEmpty { params[s.name] = value.split(separator: "/").map(String.init) } }
                else { params[s.name] = value }
            }
        }
        var state: [String: Any] = ["pathname": NNBasePath.pathname(path), "search": query.map { "?" + $0 } ?? "", "params": params,
                                    "segments": segments, "tab": currentTab ?? NSNull()]
        // a page opened at a `#fragment` (a deep link's at launch, NNPage.opens(at:)): its entries, as the "route" event
        // brings them, since its islands may mount before that event (Android NNIslands.routeState)
        if let top, top.route == route {
            state["historyKey"] = top.historyKey
            state["urls"] = top.documentEntries.map(\.url); state["index"] = top.documentIndex
        }
        return state
    }

    /// One iOS screen renders many history pages. JS keeps their structured-cloned state
    /// until neither a traversal nor a tab switch can restore the page.
    var historyKeys: [String] {
        var keys = pages.map(\.historyKey) + forwardRoutes.map { $0.documents[0].id }
        if let tabs {
            for stack in tabs.stacks.values {
                keys += stack.pages.map(\.historyKey)
                keys += stack.forward.map { $0.documents[0].id }
            }
        }
        return keys
    }

    /// The tab whose stack is shown (app tab mechanics), what islands' TabBar.Tab parts mark as current; nil otherwise
    /// (they match the pathname, as on the web).
    var currentTab: String? { tabs?.isApp == true ? tabs?.active : nil }

    private enum Destination { case route(String), external(URL) }

    /// `href` as a route of the app (after next.config redirects; an absolute URL on the app's origin too), nil for
    /// another origin: what a redirect's target is compared with. `server`: a root-relative href is a server path
    /// (below next.config basePath: NNBasePath), as a `Location` or a page's `<a href>` is.
    func appRoute(_ href: String, from base: String, server: Bool = false) -> String? {
        if case .route(let route)? = destination(href, from: base, server: server) { return route }
        return nil
    }

    /// Another origin: a sign-in flow that returns to the app opens in the auth sheet (NNAuthSheet), anything else in
    /// the system (Safari, another app).
    func openExternal(_ url: URL) {
        if NNAuthSheet.open(url, router: self) { return }
        NNOpenOutside.open(url)
    }

    // A server-rendered Link or Server Action can navigate without the JS router.
    // Report the same error to the console without exposing the URL or starting JS.
    private func blockedNavigation(_ href: String) -> Bool {
        guard NNBasePath.isJavaScriptURL(href) else { return false }
        let message = "Next.js has blocked a javascript: URL as a security precaution."
        NSLog("%@", message)
        NNIslandsRuntime.shared.log(3, message)
        return true
    }

    /// Where `href` leads from `base`: an in-app route (relative, root-relative, or absolute on the app's origin)
    /// after the route table's redirects, or another origin. An absolute URL's path is a server path, and so is a
    /// root-relative href with `server` (an element's `href`, a `Location`): next.config basePath comes off, and a path
    /// outside it is not the app's (a new document on the web: the system opens it). Routes (next/link's and the
    /// router's calls, `redirect()`) have none.
    private func destination(_ href: String, from base: String, server: Bool = false) -> Destination? {
        var href = href, server = server
        for _ in 0..<10 { // redirect chains, like a browser follows them (the route table's rules give routes)
            defer { server = false }
            if let url = URL(string: href), url.scheme != nil {
                guard let origin = bundle?.origin, Self.sameOrigin(url, origin) else { return .external(url) }
                guard let below = NNBasePath.route(of: url) else { return .external(url) }
                href = Self.withoutRSCQuery(below)
            } else if server, href.hasPrefix("/"), !href.hasPrefix("//") {
                guard let below = NNBasePath.route(href) else { return bundle?.origin.flatMap { URL(string: href, relativeTo: $0)?.absoluteURL }.map { .external($0) } }
                href = below
            }
            guard let route = Self.route(href, from: base) else { return nil }
            guard let redirect = bundle?.routeTable?.redirect(route) else { return .route(route) }
            href = redirect.location
        }
        return nil
    }

    /// `origin` is a plain `<a>` (not next/link's), whose tap the browser loads as a new document. Android:
    /// NNNavigator.navigate `plainLink`.
    static func plainLink(_ origin: NNElement?) -> Bool {
        guard let a = origin?.closest({ $0.tag == "a" && $0.href != nil }) else { return false }
        return !a.isClientLink && a.props["$nnLink"] != .bool(true)
    }

    private func go(_ route: String, replace: Bool, origin: NNElement?, scroll: Bool = true, keepForward: Bool = false,
                    entry forced: NNPage.Entry? = nil, animated: Bool = true, hard: Bool = false, remembered: NNRoutePresentation?? = nil) {
        releaseHeldTab()
        // (a deep link to the URL a modal route shows: the full page, as a reload of it is on the web)
        guard let top, route != top.route || (hard && top.isModal) else {
            // a new document of the URL shown (a deep link to it, the harness's reload, a plain `<a>` to it: the browser
            // loads it as a new document, HTML's same-URL navigation replacing the entry: shadcn's chatbot template's
            // `<a href="/">` New Chat starts an empty chat, chatbot-template-compat): the page reloads; a next/link /
            // router.push / replace to it: Next renders it again in the same entry (HistoryUpdater's replaceState)
            // (Next's router refreshes the page segments only, the layouts stay: the request starts at the page)
            if let top {
                if hard || Self.plainLink(origin) { reload(top) } else { let base = pageOnlyBase(top); refresh(top, navigation: base != nil, base: base) }
            }
            return
        }
        if top.heldMount != nil { // (forward(), a deep link, a tab: navigate superseded it already for links and the router)
            supersedeHeld(top)
            return go(route, replace: replace, origin: origin, scroll: scroll, keepForward: keepForward, entry: forced, animated: animated, hard: hard,
                      remembered: remembered)
        }
        prefetcher.linksInView([route]) // the page's links unmount: their viewport prefetches are canceled (Next), not this route's
        if NNViewTransition.pendingTypes == nil { NNViewTransition.pendingTypes = Self.transitionTypes(origin) }
        defer { NNViewTransition.pendingTypes = nil } // this navigation's only (open() takes them; the other paths drop them)
        if !replace, forced == nil, let tabs, tabs.isApp, let tab = tabRoot(of: route) {
            // a tab's first page is the root of that tab's stack, never a page pushed in another tab (app tab mechanics)
            if tab != tabs.active { return showTab(tab, at: route) }
            if pages.count > tabs.outer + 1, pages[tabs.outer].route == route { return popToRoot(animated: true, keeping: tabs.outer + 1) }
        }
        if !keepForward { forwardRoutes = [] }
        // the entry on top was pushed by a navigation that has not committed (its page has shown nothing, or a client
        // page of it waits outside every Suspense boundary): Next never wrote that entry's history, the new navigation
        // supersedes it: a push takes its place, a replace replaces the entry under it (history.length as on the web). An
        // in-place entry (other search params of the page shown) is the page itself, never superseded: a later
        // navigation leaves it there, its wait ends with that navigation's.
        if top.awaitsCommit, top.inPlace { top.awaitsCommit = false }
        if top.awaitsCommit, top.entry == .push, !top.isModal, pages.count > 1, forced == nil {
            // (one that replaces the entry below it, which still shows: the new navigation starts from that one; one that
            // took its place already: the new one goes there)
            if !replace && top.replaces == nil || top.tookPlace { return self.replace(top, with: route, entry: .push, scroll: scroll) }
            superseding = true // (the waiting navigations end with the one that replaces it)
            pop(top, keep: false, forward: false)
            superseding = false
            return go(route, replace: replace, origin: origin, scroll: scroll, animated: animated, hard: hard)
        }
        if replace { return replaceTop(top, with: route, origin: origin, scroll: scroll, animated: animated, hard: hard) }
        // (before the route-below shortcut: the shared photo's full page below the gallery is not where the web goes;
        // forward reopens a full page as one)
        if !hard, !keepForward || forced == .modal, let interception = interception(route, from: top) {
            // (Next's @modal keeps its page sheet unless the config or the link names the route: then that style)
            return open(route, segments: top.shownSegments, depth: interception.depth, entry: .modal, scroll: scroll, animated: animated,
                        interception: interception, traversal: keepForward, presentation: remembered ?? presentation(for: route, origin: origin))
        }
        // a route the config (`routes`) or the link (`data-native-presentation`) presents (SPEC §10.6a)
        if !hard, let presentation = remembered ?? presentation(for: route, origin: origin),
           present(route, presentation, scroll: scroll, animated: animated) { return }
        // an interception outside a slot: the interception route's segments in place of the page (a normal entry)
        let inPlace = hard ? nil : interceptionInPlace(route, from: top)
        // (from a modal, a link to the page under it is a navigation: the web keeps the modal over it; with parallel
        // slots too: the new entry keeps what the slots show now, the one below shows what they showed then; not from a
        // later same-document entry of the page (pushState, a fragment): the pop would drop those
        // entries, which the web's new entry keeps behind it, back returns to them; nor to a page the proxy served as
        // another page: a signed-out landing at the URL of the signed-in page a login's router.push("/") asks for is
        // what that request got, not what this one gets: as on the web the page shown stays until the answer)
        if !hard, inPlace == nil, pages.count > 1,
           NNRoutePresentation.linkReturns(to: route, below: pages[pages.count - 2].route, url: pages[pages.count - 2].url),
           !pages[pages.count - 2].proxyChoseAnotherPage,
           !top.isModal || top.isPresented, top.documentIndex == 0,
           bundle?.routeTable?.hasSlots != true, !linkBackWaits(pages[pages.count - 2], route: route, from: top.nextUrl) {
            popPage(link: NNViewTransition.pendingTypes ?? [])
            // a fresh navigation in Next (a new bfcacheId) that shows the page below again: its islands' ids are new
            if let screen, let shown = screen.segment(at: top.depth) { NNIslandsRuntime.shared.renewBfcache(screen, under: shown) }
            // and its data is the navigation's: asked again while what was kept shows, unless a navigation loaded it
            // within its dynamic stale time, a complete entry holds it or the bundle has its complete prerender (as
            // `load`; partial-prefetching-config, app-router-conformance-20; Android NNNavigator.askAgain); the page
            // segments only, as for a link to the URL shown: Next's navigation sends its state tree, the layouts it
            // shares stay (app-router-conformance-20 skeptic); a complete prefetch is what the navigation shows (Next reads
            // its cache: a router.refresh() since then left the prefetch newer than what was kept)
            if let page = self.top, page.route == route, let bundle, bundle.origin != nil,
               prefetcher.visits.visit(page.requestPath ?? route, now: NNClientCache.now(CACurrentMediaTime())) == nil {
                let entry = prefetcher.ready(route, from: top.nextUrl)
                // (one that starts below the page's segment, at the one that swapped at most: over the layouts the page shows)
                if let entry, entry.isComplete, entry.depth <= max(top.depth, page.depth), entry.depth <= page.depth || page.payload != nil {
                    let payload = entry.depth <= page.depth ? entry.payload
                        : entry.payload.flatMap { p in page.payload.flatMap { NNSegments.relay(p, into: $0, depth: entry.depth) } }
                    if let payload { page.show(payload, bytes: entry.bytes, source: entry.source) }
                } else if let entry, entry.depth <= page.depth, let cached = entry.payload, cached.fromNavigationCache, let kept = page.payload,
                          let content = NNSegments.content(cached, depth: page.depth, slot: page.slot), !Self.hasPendingOutsideSuspense(content) {
                    // what a navigation cached of it (its static stage): that shows, its holes in their fallbacks, and the
                    // request fills them, as for a kept page (`mount`, with its client state); no answer: the page as it
                    // was. A hole outside every Suspense boundary shows nothing (React keeps what shows): the kept page
                    page.restoredState = true
                    page.keptStateInBoundaries = NNNode.holdsStateInBoundaries(NNSegments.content(kept, depth: page.depth) ?? kept.tree,
                                                                              pending: NNSuspense.pendingFallbacks(cached.tree))
                    page.keptPayload = kept
                    refresh(page, showing: true, navigation: true, base: (cached, page.depth))
                    page.show(cached, bytes: entry.bytes, source: entry.source)
                } else if !isCompleteBundled(route, bundle: bundle) {
                    let base = pageOnlyBase(page)
                    refresh(page, navigation: base != nil, base: base)
                }
            }
            return
        }
        if inPlace == nil, forced == nil || forced == .search, Self.showsInPlace(route, over: top, hard: hard) { return showInPlace(route, push: true, scroll: scroll) }
        let segments = inPlace?.segments ?? segments(of: route)
        var depth = depth(to: segments, from: top)
        // below a layout whose parallel slots navigate on their own (`@team/members`): that layout's segment, its slots
        // with it, in place (a slot's link changes the slot, as on the web)
        let host = slotHost(route, depth: depth)
        if let host { depth = screen?.availableDepth(upTo: host) ?? host }
        let follows = host == nil && slotsFollow(route, depth: depth)
        // the same page with other search params (filters, `?q=`): in place, as a history entry (back returns to the
        // previous params, as on the web); router.replace() replaces
        let entry = forced.flatMap { $0 == .modal ? nil : $0 }
            ?? (Self.samePath(route, top.route) ? .search : host != nil || follows ? .switch : entry(for: origin, depth: depth))
        open(route, segments: segments, depth: depth, entry: entry, scroll: scroll, animated: animated, interception: inPlace, hard: hard, slotsFollow: follows)
    }

    /// A held entry (`page` on top, NNPage.heldMount: nothing of it shows, the page below does) that another navigation
    /// supersedes goes first, as Next's router drops a navigation that has not committed: the new one starts from the
    /// page shown (its URL, its segments, its layouts), never from the entry that waits
    /// (segment-cache-stage-3-prediction-skeptic §2.2).
    private func supersedeHeld(_ page: NNPage) {
        guard page === top, page.heldMount != nil, pages.count > 1, let screen else { return }
        pages[pages.count - 2].scrollOffset = screen.scrollView.contentOffset // (scrolled meanwhile: it stays there)
        superseding = true // (the waiting navigations end with the one that supersedes it)
        pop(page, keep: false, notify: false, forward: false)
        superseding = false
    }

    /// Going back, or to a tab, while a router.replace() waits for its answer: that navigation ends (it never committed),
    /// and the entry it was to replace, which still shows, is the one left, as in a browser.
    private func dropWaitingReplace() {
        if let top, top.replaces != nil { supersedeHeld(top) }
    }

    /// The same path, the query and the fragment aside.
    static func samePath(_ a: String, _ b: String) -> Bool { NNTabMatch.pathOf(a) == NNTabMatch.pathOf(b) }

    /// A link to the entry right below (`below`) whose data a navigation would ask again, where what a navigation cached of
    /// it (its static stage) leaves a hole outside every Suspense boundary: Next's navigation renders in a transition
    /// (app-router-instance.js `startTransition(() => setState(…))`) and a segment whose data is missing suspends
    /// (layout-router.js `use(rsc)`), so the page shown stays until the answer: a new entry, as on the web, not the page as
    /// it was left below (cached-navigations' sync-IO revisit). So does one with nothing cached at all (a `prefetch={false}`
    /// link, a static stage the server marked empty: `l` 0 after sync IO) unless the bundle has its complete prerender:
    /// Next reuses no dynamic data within staleTimes.dynamic 0 (`visits`), its navigation has nothing to show and the
    /// transition keeps the page shown (cached-navigations-sync-io's uncached time, app-router-conformance-25). Only in
    /// a `cacheComponents` app whose links prefetch (not a dev session): elsewhere "nothing cached" is the usual case (a
    /// dynamic page without loading.tsx, every dev link) and the link pops as SPEC §10.4 (app-router-conformance-25 fix).
    /// Android NNNavigator.linkBackWaits.
    private func linkBackWaits(_ below: NNPage, route: String, from: String) -> Bool {
        guard below.route == route, let bundle, bundle.origin != nil,
              prefetcher.visits.visit(below.requestPath ?? route, now: NNClientCache.now(CACurrentMediaTime())) == nil else { return false }
        guard let entry = prefetcher.ready(route, from: from) else {
            return bundle.manifest.cacheComponents == true && prefetcher.isEnabled && !isCompleteBundled(route, bundle: bundle)
        }
        guard !entry.isComplete, entry.depth <= below.depth, let cached = entry.payload,
              cached.fromNavigationCache, let content = NNSegments.content(cached, depth: below.depth, slot: below.slot) else { return false }
        // A cached stage can paint immediately, but the new visit still needs its own
        // dynamic response and history entry. Back must return to the page we left.
        return bundle.manifest.cacheComponents == true || Self.hasPendingOutsideSuspense(content)
    }

    /// A navigation from `top` to `route` that Next renders into the same page: the same path (other search params), not
    /// a hard navigation (a deep link: a new document), and not from a modal route's entry or one that took slots down.
    private static func showsInPlace(_ route: String, over top: NNPage, hard: Bool) -> Bool {
        !hard && !top.isModal && top.interception == nil && (top.slotSwaps.isEmpty || top.slotsFollow) && samePath(route, top.route)
    }

    /// The page shown, at another URL of the same page (other search params: a search field, a filter, a sort, a page of
    /// results): Next keeps the page's client components mounted (its segment's React key has no search params), so the
    /// entry's content stays as it is until the answer arrives, which then renders in its place with the islands adopted
    /// (state kept; `NNPage.inPlace`). `push`: a new history entry (back re-renders the previous URL's payload in place),
    /// else the entry is replaced (`router.replace()`). `held`: the payload to render (forward to an entry left).
    private func showInPlace(_ route: String, push: Bool, scroll: Bool, held: NNPage.Held? = nil) {
        guard let screen, let current = top else { return }
        finishTransition()
        let page = NNPage(route: route, segments: segments(of: route), depth: current.depth, entry: push ? .search : current.entry)
        page.router = self
        restoreDocuments(page)
        if held == nil { awaitCommit(page) }
        page.inPlace = true
        page.orientation = current.orientation // (the same page: its screen.orientation lock stays)
        page.slotsFollow = current.slotsFollow
        page.screenMark = NNScreenMarks.start(route)
        if push {
            current.scrollOffset = screen.scrollView.contentOffset
            current.sheets = screen.document.shownSheets
            pages.append(page)
        } else { // the entry's place in the history, and what it parked
            page.opensDocument = current.opensDocument
            page.slidesInPlace = current.slidesInPlace
            page.backSwipe = current.backSwipe
            page.below = current.below // (a pushed entry's parked content: back and the swipe still bring it back)
            current.below = nil
            page.slotSwaps = current.slotSwaps
            current.slotSwaps = []
            fetchGeneration[ObjectIdentifier(current)] = nil
            pages[pages.count - 1] = page
        }
        screen.route = route
        page.autoscroll = scroll && !opensFragment && page.fragment == nil // (once its payload rendered: what shows until then is the URL left's)
        if let held { page.show(held.payload, bytes: held.bytes, source: .visited) } else { load(page) }
        didShow(page, pop: false)
        page.scrollToPendingFragment()
    }

    /// A deep link while the app runs (`nn-<bundle id>://<route>`): with app tab mechanics the route opens in the tab it
    /// belongs to (its href or `match`), as a cold launch opens it: a tab's first page shows that tab at its first screen,
    /// a page below one is pushed on that tab's stack. Otherwise, or for a route no tab covers, a navigation without an
    /// origin (a push). A `#fragment`: the page opened scrolls to its element (as a link's).
    func openDeepLink(_ href: String) {
        guard let hash = Self.hash(href) else { return openDeepLinkRoute(href) }
        opensFragment = true // (to the top, then the element: no segment scroll)
        openDeepLinkRoute(Self.withoutHash(href))
        opensFragment = false
        guard let page = top else { return }
        page.opens(at: hash)
        page.scrollToPendingFragment()
        NotificationCenter.default.post(name: Self.didChangeDocument, object: page, userInfo: ["op": "replace", "events": false]) // (JS hears the fragment)
    }

    private func openDeepLinkRoute(_ href: String) {
        guard case .route(let route)? = destination(href, from: top?.route ?? "/") else { return navigate(href, hard: true) }
        // a route presented `overInitial` (SPEC §10.6a): presented over the page shown, as a soft navigation
        if NNRoutePresentation.configured(route, rules: bundle?.manifest.routePresentations)?.overInitial == true { return navigate(route) }
        guard let tabs, tabs.isApp, let bar = tabs.bar, let tab = bar.tab(for: route)?.href else { return navigate(route, hard: true) }
        if let root = tabRoot(of: route) { return showTab(root, at: route) }
        let switched = tab != tabs.active
        if switched { switchTab(to: tab) }
        guard self.tabs?.active == tab else { return navigate(route, hard: true) }
        go(route, replace: false, origin: nil, entry: .push, animated: !switched, hard: true)
    }

    /// The tab whose first page `route` is, by path (app tab mechanics, the document shows the tab bar).
    private func tabRoot(of route: String) -> String? {
        guard let bar = tabs?.bar else { return nil }
        let path = NNTabMatch.tabPath(route)
        return bar.tabs.first { $0.href.map(NNTabMatch.tabPath) == path }?.href
    }

    /// A navigation to the first page of the tab `tab` (`route`: its href, or the same page with other search params)
    /// from a link anywhere, router.push() or a deep link: that tab, at its first screen. Another tab shows as a tap on it
    /// would (its kept screens, no request) and goes back to its first screen in the same step; a first screen of another
    /// route (other params) is replaced by `route`.
    private func showTab(_ tab: String, at route: String) {
        guard let tabs else { return }
        let switching = tabs.active != tab
        if switching { switchTab(to: tab, opening: route) }
        guard let tabs = self.tabs, tabs.active == tab, pages.count > tabs.outer else { return } // not a tab switch after all
        if pages.count > tabs.outer + 1 { popToRoot(animated: !switching, keeping: tabs.outer + 1) }
        if let root = top, pages.count == tabs.outer + 1, root.route != route { replaceTabRoot(root, with: route) }
    }

    /// The shown tab's first page `root` becomes an entry of `route` (the same page with other search params): its
    /// content at the tabs' depth is replaced in place and freed, as a tab not opened yet opens its first page.
    private func replaceTabRoot(_ root: NNPage, with route: String) {
        guard let tabs, let screen, root !== tabs.base, screen.segment(at: tabs.depth) != nil else {
            return go(route, replace: false, origin: nil, entry: .push) // a section's first page (its `below` is the section's)
        }
        finishTransition()
        let segments = segments(of: route)
        let page = NNPage(route: route, segments: segments, depth: tabs.depth, entry: .tab)
        page.router = self
        page.parkedRoute = root.route
        page.parksInto = { [weak screen] parked in if let parked { screen?.free(parked) } }
        page.screenMark = NNScreenMarks.start(route)
        fetchGeneration[ObjectIdentifier(root)] = nil
        pages[pages.count - 1] = page
        forwardRoutes = []
        screen.route = route
        load(page)
        if !page.isMounted { mount(page, NNRoutePayload.empty(segments: segments, depth: tabs.depth)) }
        scrollToTop()
        didShow(page, pop: false)
    }

    // MARK: Anchors (a tab's first page below a cold launch's page)

    /// A launch (cold, or the first route of a dev session) on a page below a tab's first page (`/product/2`, which
    /// Home's `match` covers): that tab's first page goes below it, as Expo Router's anchors do, so going back (the back
    /// swipe, router.back(), a back button that checks `history.length`) and a tap on the current tab lead to it, and
    /// the page becomes a pushed entry. Nothing is rendered for it until it shows: its payload is prepared from a
    /// prefetch or the bundle after the launch (`prepare`), and going back renders it (`showFirstTime`). Waits while the
    /// first page still streams its first payload (its whole tree renders until then).
    private func insertTabAnchor(_ tabs: NNTabs, _ bar: NNTabBar) {
        guard !tabs.anchorChecked, let top, let screen else { return }
        // the first payload, or the bar's later tabs, still stream: next layout
        guard top.source != .loading, top.payload != nil, bar.complete else { return }
        tabs.anchorChecked = true
        guard tabs.isApp, pages.count == 1, tabs.outer == 0, tabs.stacks.isEmpty, top.entry == .initial || top.entry == .tab,
              let tab = bar.tab(for: top.route)?.href, tabRoot(of: top.route) == nil,
              let segments = segments(of: tab), let current = top.segments,
              let depth = segments.divergence(from: current), depth >= tabs.depth, screen.segment(at: depth) != nil else { return }
        let anchor = NNPage(route: tab, segments: segments, depth: depth, entry: top.entry)
        anchor.router = self
        top.depth = depth
        top.entry = .push
        // A cold launch has no preceding UIKit controller. Allow the router's slide for a whole screen.
        top.slidesInPlace = opensDocument(depth: depth, entry: .push) ||
            segmentMotion(leaving: screen.segment(at: depth), screen: screen, opensDocument: false) == .slide
        top.backSwipe = backSwipe(for: screen.segment(at: depth), screen: screen)
        pages = [anchor, top]
        // its payload, once the launch is on screen and settled (a parse of the bundled page, or a request)
        NNFirstFrame.after { [weak self, weak anchor] in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { if let anchor { self?.prepare(anchor) } }
        }
    }

    /// The payload of an entry that has not shown yet (a tab's anchor), kept for when it shows: a prefetch's or the
    /// bundle's at once, then the server's when that is not complete (or there is none). Never renders (`page` is not
    /// the top entry).
    private func prepare(_ page: NNPage) {
        guard !page.isMounted, page.payload == nil, page !== top, let bundle, screen != nil else { return }
        if let entry = prefetcher.ready(page.route, from: top?.route ?? page.route), entry.depth <= page.depth, let payload = entry.payload {
            page.show(payload, bytes: entry.bytes, source: entry.source)
            if entry.source == .prefetch, entry.isComplete || Self.isComplete(payload, depth: page.depth) { return }
        } else if let instant = instantPayload(page.route, bundle: bundle), NNSegments.content(instant.payload, depth: page.depth) != nil {
            page.show(instant.payload, bytes: instant.bytes, source: instant.source)
            if instant.source == .embedded, Self.isComplete(instant.payload, depth: page.depth) { return revalidateBundled(page, complete: true) }
        }
        refresh(page, showing: page.payload != nil, navigation: true)
    }

    /// Renders `page` (the entry below the one being popped, never shown: a tab's anchor) at `depth` in place of what is
    /// there, from its payload, or its segment's empty boundary while that loads; returns what it replaced (`disposal`).
    private func showFirstTime(_ page: NNPage, depth: Int, disposal: NNScreenController.Disposal, parkedRoute: String) -> NNElement? {
        guard let screen else { return nil }
        let payload = page.payload ?? NNRoutePayload.empty(segments: page.segments, depth: depth)
        let taken = screen.swapSegment(depth: depth, payload: payload, disposal: disposal, parkedRoute: parkedRoute)
        page.didRenderFirstTime()
        return taken
    }

    /// The route's segments (route table); a route no page matches is the not-found page; none (unknown: the server
    /// tells) for a route only the server can resolve (NNRouteTable.awaitsServer: a locale switch through the proxy).
    private func segments(of route: String) -> NNSegmentPath? {
        guard let table = bundle?.routeTable, !table.awaitsServer(route) else { return nil }
        return NNSegmentPath(route: route, table: table) ?? .notFound
    }

    /// The depth of the segment a navigation from `page` to a route with `segments` swaps: the first one they do not
    /// share (unknown segments: the root layout's child), or a shallower one whose boundary the document has when that
    /// segment has no place yet (`NNScreenController.availableDepth`).
    private func depth(to segments: NNSegmentPath?, from page: NNPage) -> Int {
        let depth: Int
        if let segments, let current = page.shownSegments {
            depth = segments.divergence(from: current) ?? max(segments.segments.count, 1)
        } else {
            depth = 1
        }
        return screen?.availableDepth(upTo: depth) ?? depth
    }

    /// The depth of the layout above the segment at `depth` when that layout's parallel slots have pages of their own
    /// (route table `slots`): a navigation there swaps the layout's segment, so that every slot shows the new route's
    /// content, or keeps what it shows (NNPage.keepsSlotsOf). Nil otherwise.
    private func slotHost(_ route: String, depth: Int) -> Int? {
        guard depth >= 1, let table = bundle?.routeTable, table.hasSlots, let dirs = table.match(route)?.page.segments,
              depth - 1 <= dirs.count, table.hostsSlots(dirs.prefix(depth - 1)) else { return nil }
        return depth - 1
    }

    /// Whether a layout further up than `depth` has a slot with a page for the route (a catch-all slot page,
    /// `@slot/[...catchAll]`, follows every segment below its layout: Next's server renders a slot again whenever its
    /// segment in the router state changed): that slot is swapped with the segment (`swapSlots`), its layout stays.
    private func slotsFollow(_ route: String, depth: Int) -> Bool {
        guard depth >= 1, let table = bundle?.routeTable, table.hasSlots, let dirs = table.match(route)?.page.segments else { return false }
        return (0..<min(depth - 1, dirs.count + 1)).contains { table.hostsSlots(dirs.prefix($0)) && table.slotPageMatches(route, host: dirs.prefix($0)) }
    }

    /// The `transitionTypes` of the link a navigation comes from (next/link's prop, on the native `a`).
    private static func transitionTypes(_ origin: NNElement?) -> [String] {
        origin?.closest { $0.tag == "a" && $0.isClientLink }?.props["transitionTypes"]?.array?.compactMap(\.string) ?? []
    }

    /// Push or switch (SPEC §10.4): a navigation from inside the content it replaces (a link in the page, an island's
    /// handler there) pushes; one from outside it (a link in a layout: a tab, a section nav) switches in place. Without
    /// an origin (router.push() outside an event, a deep link) it pushes. A link inside a modal (an intercepting route's
    /// content, in its slot) is page content too: it pushes (Android's: inside a page segment).
    private func entry(for origin: NNElement?, depth: Int) -> NNPage.Entry {
        guard let origin, depth > 0, let replaced = screen?.segment(at: depth) else { return .push }
        return origin.closest { $0 === replaced || ($0.tag == NNSegments.tag && (NNSegments.isInterception($0.props)
            || NNRoutePresentation.isSlot($0.props["slot"]?.string ?? ""))) } != nil ? .push : .switch
    }

    /// A new entry for `route` whose content goes in at `depth`: the current content there is parked, the new one shows
    /// what is available at once (prefetch, bundle, loading state; else nothing and a spinner), then its payload loads.
    /// `interception`: a modal route's entry (its slot's content goes in at `depth`, over the page under it).
    /// `traversal`: forward() (Next restores the entry, `restoredNextUrl`).
    /// `replaced`: router.replace()'s entry (popped already), whose `nextUrl` the navigation sends as Next does.
    /// `replacing`: router.replace()'s entry that shows: this one slides in over it and takes its place (NNPage.replaces).
    private func open(_ route: String, segments: NNSegmentPath?, depth: Int, entry: NNPage.Entry, scroll: Bool, animated: Bool = true,
                      interception: NNRouteTable.Interception? = nil, hard: Bool = false, traversal: Bool = false, replaced: NNPage? = nil,
                      scrollFrom: CGPoint? = nil, presentation: NNRoutePresentation? = nil, presentedSlot: String? = nil, under: NNPage? = nil,
                      slotsFollow: Bool = false, replacing: NNPage? = nil) {
        guard let screen, let current = top else { return }
        finishTransition()
        let page = NNPage(route: route, segments: segments, depth: depth, entry: entry)
        page.router = self
        page.slotsFollow = slotsFollow
        page.replaces = replacing
        page.afterMount = []
        restoreDocuments(page)
        awaitCommit(page)
        let modal = interception.map { $0.slot != "children" } ?? (presentedSlot != nil)
        if let presentedSlot { // a presented route (`present`): its own content in its own boundary, over the page under it
            page.slot = presentedSlot
            page.under = under
            page.presentation = presentation
        } else if modal { page.presentation = presentation }
        // a normal entry opened from a presented one: the presented routes go down (parked, back brings them back)
        if presentedSlot == nil, !modal, current.isPresented { page.slotSwaps = parkPresented() }
        // A new document must not reuse responses made with the old document's cookies.
        if hard { prefetcher.invalidate(hardPush: true) }
        page.isHard = hard
        page.opensDocument = !modal && presentedSlot == nil && interception == nil && opensDocument(depth: depth, entry: entry)
        page.refreshesAll = opensRefreshingAll
        page.isGesture = Self.pendingGesture
        if !hard, !modal, !current.isModal, bundle?.routeTable?.hasSlots == true { page.keepsSlotsOf = current.payload }
        if let replaced { page.referringNextUrl = replaced.nextUrl }
        if let interception, !modal { // an interception in place of the page (interceptionInPlace)
            interceptInPlace(page, interception, from: replaced ?? current)
        } else if let interception {
            page.slot = interception.slot
            page.interception = interception
            page.referringNextUrl = current.nextUrl
            page.nextUrl = modalNextUrl(interception, under: current)
            if traversal { restoredNextUrl(page) }
        }
        if NNNavTimings.isEnabled {
            let prefetched = prefetcher.ready(route, from: current.nextUrl)
            page.timing = NNNavTimings(route: route, transition: entry.rawValue,
                                       prefetched: prefetched.map { $0.isComplete ? "complete" : "partial" } ?? "none", how: prefetched?.how ?? [])
        }
        page.screenMark = NNScreenMarks.start(route)
        // The push animation's picture of the leaving content is taken right before the document changes, after the
        // navigation's request went out (a snapshot costs a few ms on the main thread, 10+ in the simulator).
        var transition: NNSegmentTransition?
        let animates = animated && entry == .push && Self.animates && view.window != nil
        let leaving = screen.segment(at: depth, slot: page.slot)
        if entry == .push { page.backSwipe = backSwipe(for: leaving, screen: screen) }
        if entry == .push, !page.opensDocument {
            page.slidesInPlace = segmentMotion(leaving: leaving, screen: screen, opensDocument: false) == .slide
        }
        // a navigation is a transition (as Next's): the <ViewTransition> boundaries it changes animate instead of the
        // push slide (NNViewTransition), with the types of the link (or router.push) that started it
        let types = NNViewTransition.pendingTypes ?? []
        NNViewTransition.pendingTypes = nil
        var viewTransition: NNViewTransition?, checked = false
        let prepare = { (payload: NNRoutePayload?) in
            if !checked, interception == nil, presentedSlot == nil, self.view.window != nil {
                checked = true
                viewTransition = NNViewTransition.begin(document: screen.document, host: screen.view, leaving: leaving,
                                                        incoming: payload.flatMap { NNSegments.content($0, depth: depth, slot: page.slot) } ?? [],
                                                        entering: nil, types: types)
            }
            if animates, transition == nil, viewTransition == nil {
                transition = self.segmentTransition(.push, leaving: leaving, screen: screen, opensDocument: page.opensDocument)
                if page.opensDocument, self.pages.last === page { transition = self.documentTransition(transition, level: self.documentLevel) }
                self.transition = transition // the system tab bar the change hides or shows moves with it
            }
            self.leaveReplaced(page)
        }
        current.scrollOffset = screen.scrollView.contentOffset
        let from = scrollFrom ?? current.scrollOffset // (before an empty payload's mount shortens the document)
        current.sheets = screen.document.shownSheets
        pages.append(page)
        screen.route = route
        load(page, beforeShowing: prepare)
        let entered = { [weak self, weak page, weak screen] in
            guard let self, let page, let screen else { return }
            page.hasEntered = true
            let left = self.settleReplaced(page)
            defer { if left.passed { NNIslandsRuntime.shared.passOver(false) } }
            // (a whole-screen push, layout-push-variants B: the new screen starts at its top, its layouts' markup shown
            // again, as a pushed view controller does; Next's rule would keep an in-flow header scrolled away)
            if page.opensDocument, let segment = screen.segment(at: page.depth), NNSegmentTransition.pushesScreen(segment) {
                self.scrollToTop()
            } else if !modal { self.beginSegmentScroll(page, from: from, keep: !scroll) }
            if let viewTransition {
                page.viewTransitioned = true
                viewTransition.run(entering: screen.segment(at: page.depth, slot: page.slot))
            }
            let free = { [weak screen] in if let content = left.content { screen?.free(content) } }
            if transition == nil { free() } else {
                // (what comes in moves with its islands: mounted, at most `islandsWait`, none waiting outside every
                // Suspense boundary; as commitWhenShown)
                let since = CACurrentMediaTime()
                transition?.waits = { [weak page, weak screen] in
                    guard let page, let screen else { return false }
                    return NNIslandsRuntime.shared.mountsPending(screen) && CACurrentMediaTime() - since < Self.islandsWait
                        || NNIslandsRuntime.shared.holds(since: page.holdMark)
                }
                self.start(transition, entering: screen.segment(at: left.depth), then: free)
            }
            self.didShow(page, pop: false)
            let pending = page.afterMount
            page.afterMount = nil
            page.scrollToPendingFragment()
            pending?.forEach(NNEventLoop.afterEvent)
        }
        if !page.isMounted, interception == nil, presentedSlot == nil, !hard, !traversal, replaced?.awaitsCommit != false, depth > 0, entry != .initial {
            // nothing to show yet: what shows stays until the first payload (NNPage.heldMount), as Chrome keeps the old
            // page, and so the route next/navigation reports. Not when it replaces a page that showed (router.replace():
            // that page is popped already, what would stay is the one below it): its empty page, as before the hold; an
            // entry that never committed (superseded) leaves the page it was opened from, which stays
            page.heldMount = ({ prepare($0) }, entered) // (the payload that commits it: what it brings pairs with what leaves)
            page.heldSince = CACurrentMediaTime()
        } else {
            if !page.isMounted {
                prepare(nil)
                mount(page, NNRoutePayload.empty(segments: segments, depth: depth, slot: page.slot))
            }
            entered()
        }
        if page.lostInterception { showFullPage(page) } // (`render`: the first answer was the URL's full page)
        syncPresentedFreeze()
    }

    /// Swaps `page` (the top entry) for an entry of `route` without an animation (router.replace, redirects that do not
    /// slide, `slidesReplace`). It goes
    /// back the way `page` did (`entry`: as another kind). `scroll` false (`router.replace(x, {scroll: false})`): the
    /// offset stays, as a push's.
    /// As Next's router, the request sends the replaced entry's `Next-Url` (`referringNextUrl`): an interception outside
    /// a slot that catches `route` from it shows the interception route's tree (next-conformance-2 skeptic).
    /// An entry that never showed (a push whose answer is a redirect, or that another push supersedes): the page it was
    /// opened from still shows, the target slides in over that one.
    private func replace(_ page: NNPage, with route: String, entry: NNPage.Entry? = nil, scroll: Bool = true) {
        guard route != page.route, let screen else { return }
        finishTransition()
        if page.replaces != nil, pages.count > 1 { // (its navigation never committed: the target replaces the entry it was to replace)
            superseding = true
            pop(page, keep: false, notify: false, forward: false)
            superseding = false
            // A redirect back to the page still on screen refreshes it without opening another entry.
            defer { settleNavigations() }
            return go(route, replace: true, origin: nil, scroll: scroll)
        }
        let slides = !page.hasEntered && !page.isMounted && (entry ?? page.entry) == .push
        let from = screen.scrollView.contentOffset // (the replaced page's: Next's rule starts there)
        let inPlace = interceptionInPlace(route, from: page)
        let segments = inPlace?.segments ?? segments(of: route)
        guard pages.count > 1 else {
            // the first entry: its content from the first segment the routes do not share is replaced
            let next = NNPage(route: route, segments: segments, depth: depth(to: segments, from: page), entry: page.entry == .tab ? .tab : .initial)
            next.router = self
            awaitCommit(next)
            next.referringNextUrl = page.nextUrl
            if let inPlace { interceptInPlace(next, inPlace, from: page) }
            next.screenMark = NNScreenMarks.start(route)
            pages = [next]
            screen.route = route
            fetchGeneration[ObjectIdentifier(page)] = nil
            load(next)
            if !next.isMounted { mount(next, NNRoutePayload.empty(segments: segments, depth: next.depth)) }
            beginSegmentScroll(next, from: from, keep: !scroll)
            return didShow(next, pop: false)
        }
        NNIslandsRuntime.shared.passOver(true) // (the page below is passed over: no effect of it runs)
        defer { NNIslandsRuntime.shared.passOver(false) }
        pop(page, keep: false, notify: false, forward: false)
        guard let below = top else { return }
        if inPlace == nil, let interception = interception(route, from: below) { // router.replace() inside a modal: the modal's content
            return open(route, segments: below.segments, depth: interception.depth, entry: .modal, scroll: scroll, animated: false,
                        interception: interception)
        }
        open(route, segments: segments, depth: depth(to: segments, from: below), entry: entry.flatMap { $0 == .modal ? nil : $0 } ?? (page.isModal ? .push : page.entry),
             scroll: scroll, animated: slides, interception: inPlace, replaced: page, scrollFrom: from)
    }

    /// router.replace(), a `<Link replace>` or a redirect of `top`, the page shown, to `route`: the same page (other
    /// search params) in place, another page with the push animation, no back step left (`slidesReplace`), what is left in
    /// place without one (`replace`). Android: NNNavigator.open, `slidesReplace`.
    /// `answer`: a redirect of what `top` showed first (its loading state, its first rows), which slid in already: that
    /// stays until the target's first payload, then the target shows in its place without a second slide.
    private func replaceTop(_ top: NNPage, with route: String, origin: NNElement?, scroll: Bool = true, animated: Bool = true, hard: Bool = false,
                            answer: Bool = false) {
        // (a URL an interception outside a slot catches: replace() puts the interception route's tree in its place)
        let inPlace = interceptionInPlace(route, from: top)
        if inPlace == nil, Self.showsInPlace(route, over: top, hard: hard) { return showInPlace(route, push: false, scroll: scroll) }
        let segments = inPlace?.segments ?? segments(of: route)
        let depth = depth(to: segments, from: top)
        guard animated, !hard, slidesReplace(top, with: route, depth: depth, origin: origin, answer: answer) else { return replace(top, with: route, scroll: scroll) }
        open(route, segments: segments, depth: depth, entry: answer && top.entry != .push ? .switch : .push, scroll: scroll, animated: !answer,
             interception: inPlace, replacing: top)
    }

    /// Whether `route` in `top`'s place is another page taking the place of one the user sees: it comes in as a push
    /// (React Navigation's `replace`; UINavigationController.setViewControllers(_:animated:)). Not from a layout's link
    /// (a section nav switches in place), to a tab's first page (a tab switch never slides), from a page that shows only
    /// its loading state or an error (the navigation that brought it is still arriving), in a modal or a presented page
    /// (its sheet's content changes, or the sheet goes), nor where a parallel slot changes.
    private func slidesReplace(_ top: NNPage, with route: String, depth: Int, origin: NNElement?, answer: Bool) -> Bool {
        guard Self.animates, view.window != nil, !top.isModal, top.isMounted, answer ? top.source != .error : top.showsContent, !top.awaitsCommit, !Self.samePath(route, top.route),
              !(tabs?.isApp == true && tabRoot(of: route) != nil), entry(for: origin, depth: depth) == .push,
              slotHost(route, depth: depth) == nil, !slotsFollow(route, depth: depth) else { return false }
        return pages.count < 2 || interception(route, from: pages[pages.count - 2]) == nil
    }

    /// `page`'s first payload is about to go in (its animation's pictures are taken): the entry it replaces leaves the
    /// history first, as `setViewControllers` drops it, so `page`'s own mount parks the content of the entry below that one.
    private func leaveReplaced(_ page: NNPage) {
        guard let old = page.replaces, page === top, let screen, pages.count > 1 else { return }
        page.replaces = nil
        page.tookPlace = true
        fetchGeneration[ObjectIdentifier(old)] = nil
        let i = pages.count - 2, tabs = tabs
        let outer = tabs?.outer ?? 0
        if i == 0 || old.entry == .tab && outer == i && page.depth >= (tabs?.depth ?? 0) {
            // the first entry (the app's, or a tab's): nothing below to go back to
            pages.remove(at: i)
            page.entry = old.entry == .tab ? .tab : .initial
            page.opensDocument = false
            page.replaced = .root(old)
        } else if page.depth > old.depth {
            // below a layout the replaced entry brought and both share: that layout stays, with what the entry covered
            pages.remove(at: i)
            page.opensDocument = old.opensDocument
            page.slidesInPlace = old.slidesInPlace
            page.backSwipe = old.backSwipe
            page.replaced = .under(old)
        } else {
            NNIslandsRuntime.shared.passOver(true) // (the page below is passed over: no effect of it runs; `entered` ends it)
            pages.removeLast()
            var taken: NNElement?
            if let tabs, old.entry == .tab, outer == i, let base = tabs.base, let content = base.below {
                // the first page of another tab of a tab section: the whole section goes (`leaveTabSection`)
                base.below = nil
                endTabSection(tabs)
                pages = Array(pages.prefix(outer))
                taken = screen.restoreSegment(content, depth: base.depth, payload: top?.payload, disposal: .park, parkedRoute: old.route)
                if let top { screen.document.showSheets(top.sheets); restoreScroll(top.scrollOffset) }
            } else {
                taken = pop(old, keep: true, notify: false, forward: false)
            }
            pages.append(page)
            screen.route = page.route
            page.replaced = .content(taken)
        }
        if tabs?.base === old { tabs?.base = page }
    }

    /// After `page`'s first mount: takes over what the entry it replaced covered. Returns the replaced content (freed when
    /// the animation ended), the depth whose content the animation brings in, and whether a page was passed over.
    private func settleReplaced(_ page: NNPage) -> (content: NNElement?, depth: Int, passed: Bool) {
        let depth = page.depth
        guard let replaced = page.replaced else { return (nil, depth, false) }
        page.replaced = nil
        if case .content(let taken) = replaced { return (taken, depth, true) }
        let left = page.below
        page.below = nil
        if case .under(let old) = replaced {
            page.below = old.below
            old.below = nil
            page.slotSwaps = old.slotSwaps + page.slotSwaps
            old.slotSwaps = []
            page.depth = old.depth
        }
        return (left, depth, false)
    }

    /// `page` shows the interception route's tree in place of its URL's page (interceptionInPlace), a navigation from
    /// `from`: refreshes send `from`'s `Next-Url` again; its own is the host's path (computeChangedPath).
    private func interceptInPlace(_ page: NNPage, _ interception: NNRouteTable.Interception, from: NNPage) {
        page.interception = interception
        page.referringNextUrl = from.nextUrl
        page.nextUrl = interception.segments?.path(upTo: interception.depth - 1) ?? page.nextUrl
    }

    /// Takes `page` (the top entry) off the history: its parked `below` content comes back at its depth, and its own
    /// content is freed, or parked and returned (`keep`: an interactive pop that may be cancelled). `forward`: the
    /// route can be opened again with forward().
    /// `notify` false: the entry below is passed over (a run popped at once, a replace): it is not reloaded now.
    @discardableResult
    func pop(_ page: NNPage, keep: Bool, notify: Bool = true, forward: Bool = true) -> NNElement? {
        guard let screen, pages.count > 1, pages.last === page else { return nil }
        releaseHeldTab() // (its content goes back over the tab section's entry below, not the tab it left)
        page.replaces = nil // (it never committed: the entry it was to replace stays)
        if page.below == nil, let below = pages.dropLast().last, !below.isMounted { prepare(below) } // while it is not on top
        // (a modal route's entry below that becomes its URL's full page: its old modal coming back is never presented)
        let sheets = screen.document.routeSheets, held = sheets.isHeld
        let holds = notify && pages.dropLast().last?.lostInterception == true
        if holds { sheets.isHeld = true }
        defer { if holds { sheets.isHeld = held; screen.document.setNeedsFlush() } }
        pages.removeLast()
        guard let previous = top else { return nil }
        if forward { restoredNextUrl(previous) } // going back (not a replace)
        page.scrollOffset = screen.scrollView.contentOffset
        page.sheets = screen.document.shownSheets // an interactive pop may be cancelled (unpop)
        screen.document.showSheets(previous.sheets)
        screen.route = previous.route
        var taken: NNElement?
        let keeps = keep || forward && keptPages.entries > 1 && keepable(page) // (kept for forward: NNBackForwardCache)
        if let below = page.below {
            taken = screen.restoreSegment(below, depth: page.depth, slot: page.slot, payload: previous.payload, disposal: keeps ? .park : .free,
                                          parkedRoute: page.route)
            page.below = nil
            // a presented route's own boundary, empty again (its first entry's placeholder): out of the document
            if page.isPresented, !keep, !below.children.contains(where: { !$0.isText }), below.props["segment"]?.string == "(__SLOT__)" {
                screen.document.remove(below)
            }
        } else if page.heldMount != nil {
            // never mounted (it waited for its first payload): what shows is the previous entry's
        } else if !page.isModal, let kept = takeKept(previous.route, depth: page.depth) { // (its content went to a later entry)
            taken = screen.restoreSegment(kept.content, depth: page.depth, payload: previous.payload, disposal: keeps ? .park : .free, parkedRoute: page.route)
        } else if page.isModal {
            // a modal route's entry that never showed its slot's content: nothing to put back
        } else if !previous.isMounted { // never shown (a tab's anchor): rendered from its payload now
            taken = showFirstTime(previous, depth: page.depth, disposal: keep ? .park : .free, parkedRoute: page.route)
        } else if let payload = previous.payload { // nothing was parked (the entry never showed content, or showed it in place): render again
            taken = screen.swapSegment(depth: page.depth, payload: payload, disposal: keep ? .park : page.inPlace ? .replace : .free, parkedRoute: page.route,
                                       keepFields: page.inPlace)
        }
        // the parallel slots it swapped (a catch-all page, a deep link's defaults; presented routes it opened over): after
        // its own content, which may hold their places (a presented route's boundary inside the segment it replaced)
        for swap in page.slotSwaps.reversed() {
            screen.restoreSegment(swap.below, depth: swap.depth, slot: swap.slot, payload: nil, disposal: .free)
        }
        page.slotSwaps = []
        if !keep {
            fetchGeneration[ObjectIdentifier(page)] = nil
            if forward { forwardRoutes.append(.init(page)) }
            if keeps, let left = taken { leave(left, of: page, screen: screen, keepable: true); taken = nil }
        }
        restoreScroll(previous.scrollOffset)
        previous.restored()
        syncPresentedFreeze()
        if notify { didShow(previous, pop: true) }
        previous.didBecomeTop()
        if notify { reloadIfStale(previous) }
        return taken
    }

    /// An interactive pop was cancelled: `page` and its content (`taken`, parked when the swipe began) are back on top.
    private func unpop(_ page: NNPage, content taken: NNElement?) {
        guard let screen, let previous = top else { return }
        previous.scrollOffset = screen.scrollView.contentOffset
        previous.sheets = screen.document.shownSheets
        screen.document.showSheets(page.sheets)
        pages.append(page)
        screen.route = page.route
        if let taken { page.below = screen.restoreSegment(taken, depth: page.depth, slot: page.slot, payload: page.payload, disposal: .park, parkedRoute: previous.route) }
        restoreScroll(page.scrollOffset)
        page.restored()
        didShow(page, pop: false)
    }

    /// Renders a payload of the top entry. The first one swaps the entry's content in at its depth, whatever the payload
    /// holds above it (a prerender's or a prefetch's layouts: the app shows its own), and parks the content there as
    /// the entry's `below`. Later ones replace what they hold, its islands keeping their state: a navigation response
    /// (it starts with the boundary of the segment the request refetched) that segment; a whole route's payload the
    /// entry's segment (`scope` .segment: a prefetch or a loading state that arrived late) or the whole tree, layouts
    /// included (.route: refresh, Server Action, a new build; a cart count in a tab bar changes too).
    func render(_ page: NNPage, _ payload: NNRoutePayload, scope: NNPage.Scope = .segment) {
        guard let screen, page === top || isUnderTopModals(page) else { return }
        if page !== top { // refreshUnder: the page under the modal entries, its whole tree, their slots kept
            screen.render(payload, keepSlots: true, keepFields: true)
            return
        }
        if dev == nil { NNRouteFetch.noteSkew(page.route, payload) }
        // a modal route's entry the server (or a prefetch) answered with its URL's full page: the server no longer
        // intercepts it from the page under it (its rules changed): that full page (`showFullPage`; a first answer: once
        // `open` has the entry in place), never an empty slot or the slot's default over the page
        if page.isModal, !page.isPresented, page.source != .loading, !NNSegments.showsInterception(payload, depth: page.depth, slot: page.slot) {
            page.lostInterception = true
            if page.isMounted { showFullPage(page) }
            return
        }
        // a redirect() to another page never shows (Chrome keeps the old page, or the loading state, until the target):
        // the held entry is not mounted, what a mounted one shows stays (a launch's first payload has nothing to keep)
        if !page.isModal, page.isMounted || page.heldMount != nil, let redirect = Self.redirect(in: payload.tree),
           case .route(let route)? = destination(redirect.url, from: page.route), route != page.route {
            let shown = page.isMounted && page.hadContent
            DispatchQueue.main.async { [weak self, weak page] in
                guard let self, let page else { return }
                if page === self.top { self.redirected(page, to: redirect.url, push: redirect.push, shown: shown) }
                else { page.isStale = true } // (followed when it is shown again: `redirectLater`)
            }
            return
        }
        guard page.isMounted else {
            if page.heldMount != nil, dev?.router(self, isMissingPartsOf: payload) == true { page.awaitsParts = scope; return }
            page.awaitsParts = nil
            let held = page.heldMount
            page.heldMount = nil
            if held != nil, let since = page.heldSince { dev?.router(self, heldPage: page, since: since) }
            page.heldSince = nil
            held?.before(payload)
            mount(page, payload)
            // an entry a revalidating action's redirect opened (NNPage.refreshesAll), its first answer the whole route: the
            // layouts it shares with the page left render it too (Next's FreshnessPolicy.RefreshAll), not only its segment
            // (a loading state's or prefetch's first frame is `.segment`; Android NNNavigator.show, lockstep)
            if scope == .route, page.refreshesAll, page.isMounted, page.depth > 0, NNSegments.topDepth(payload.tree) == nil {
                screen.render(payload, keepSlots: !page.isHard, keepFields: true)
            }
            held?.after()
            return
        }
        if page.isModal { return renderSlot(page, payload) }
        if page.restoredState { // (mount: a kept page waits for a complete payload, or what a navigation cached: Next shows
            // it; when its kept content holds client state in a boundary (NNPage.keptStateInBoundaries), the boundaries it
            // leaves pending show their fallback over the kept content instead, which the complete payload renders over)
            if !payload.isComplete, payload.fromNavigationCache, page.keptStateInBoundaries {
                if screen.holdKept(NNSuspense.pendingFallbacks(payload.tree)) { screen.document.flush() }
                return
            }
            guard payload.isComplete || payload.fromNavigationCache else { return }
            page.restoredState = !payload.isComplete
            if payload.isComplete { screen.releaseKept(); page.keptPayload = nil }
        }
        guard let depth = NNSegments.topDepth(payload.tree) else {
            // a whole route's payload: the entry's segment (navigation sources) or the whole tree (a refresh; a modal
            // route's sheet over it stays where the tree's slot is the default, as Next keeps it)
            if scope == .segment, page.depth > 0, NNSegments.marker(in: payload.tree, depth: page.depth) != nil,
               screen.segment(at: page.depth) != nil {
                let vt = NNViewTransition.beginReplace(document: screen.document, host: screen.view, current: screen.segment(at: page.depth),
                                                       incoming: NNSegments.content(payload, depth: page.depth))
                screen.swapSegment(depth: page.depth, payload: payload, disposal: .replace, keepFields: true)
                vt?.run(entering: screen.segment(at: page.depth))
                swapSlots(page, payload)
            } else {
                screen.render(payload, keepSlots: !page.isHard, fresh: page.reloads, keepFields: true) // (a new document's slots show their defaults)
                page.reloads = false
            }
            return
        }
        guard screen.canSwap(depth: depth, payload: payload) else {
            // the document has no place for that segment any more (it changed meanwhile): the whole route
            NSLog("next-native: %@: no place for the segment at depth %d, loading the whole route", NNRouteFetch.logged(page.route), depth)
            return refresh(page)
        }
        let vt = NNViewTransition.beginReplace(document: screen.document, host: screen.view, current: screen.segment(at: depth),
                                               incoming: NNSegments.content(payload, depth: depth))
        screen.swapSegment(depth: depth, payload: payload, disposal: .replace, keepFields: true)
        vt?.run(entering: screen.segment(at: depth))
    }

    /// Dev: the style table or the islands changed (converted stylesheets, new client modules, a module failed): a held
    /// push waiting on them shows its payload now, or goes on waiting (`isMissingPartsOf`).
    func retryHeld() {
        guard let top, let scope = top.awaitsParts, top.heldMount != nil, let payload = top.payload else { return }
        render(top, payload, scope: scope)
        commitWhenShown(top)
    }

    /// A held entry (NNPage.heldMount) that will get no payload to show (an error): its own empty page goes in.
    func mountHeld(_ page: NNPage) {
        guard page.heldMount != nil, page === top else { return }
        render(page, NNRoutePayload.empty(segments: page.segments, depth: page.depth, slot: page.slot))
    }

    private func mount(_ page: NNPage, _ payload: NNRoutePayload) {
        guard let screen else { return }
        guard screen.canSwap(depth: page.depth, slot: page.slot, payload: payload) else {
            if page.isModal { // not the interception route's tree (the server did not intercept): its empty slot meanwhile
                NSLog("next-native: %@: no @%@ content in the payload", NNRouteFetch.logged(page.route), page.slot)
                return mount(page, NNRoutePayload.empty(segments: nil, depth: page.depth, slot: page.slot))
            }
            // a segment-only payload for another depth (a dev cache entry, a late response): the entry's empty boundary
            if NNSegments.topDepth(payload.tree) != page.depth || page.depth == 0 {
                NSLog("next-native: %@: a payload for another segment, loading the whole route", NNRouteFetch.logged(page.route))
                mount(page, NNRoutePayload.empty(segments: page.segments, depth: page.depth))
                return refresh(page)
            }
            return
        }
        page.isMounted = true
        if let parksInto = page.parksInto { // a tab's first page: what it replaced is the previous tab's content
            page.parksInto = nil
            let parked = screen.swapSegment(depth: page.depth, payload: payload, disposal: .park, parkedRoute: page.parkedRoute)
            if let parked, parked.tag != NNSegments.tag { page.depth = 0 }
            return parksInto(parked)
        }
        // (`inPlace`: other search params of the page shown, whose DOM React keeps: the user's fields too, as a refresh)
        guard page.depth > 0 || pages.count > 1 else { screen.render(payload, keepFields: page.inPlace); return } // the first page: the whole tree
        if pages.count > 1, !page.isHard, keepable(page), let kept = takeKept(page.route, depth: page.depth, lending: true) {
            // Next's back/forward cache: the page's content as it was left (its islands' state), then this navigation's
            // payload in its place with the islands adopted (`render`); incomplete ones (a loading state, a streamed
            // snapshot) would drop islands still pending in them: they wait for the complete one
            NNIslandsRuntime.shared.renewBfcache(screen, under: kept.content) // (a fresh navigation: new bfcacheIds)
            page.below = screen.restoreSegment(kept.content, depth: page.depth, payload: kept.payload, disposal: .park, parkedRoute: page.parkedBelow)
            page.restoredState = true
            // Only a boundary still pending in this stage needs its old islands
            // protected. A resolved outer boundary can contain fresh inner holes.
            let pending = payload.fromNavigationCache ? NNSuspense.pendingFallbacks(payload.tree) : nil
            page.keptStateInBoundaries = kept.payload.map {
                NNNode.holdsStateInBoundaries(NNSegments.content($0, depth: page.depth) ?? $0.tree, pending: pending)
            } ?? true
            if payload.isComplete || payload.fromNavigationCache, !payload.tree.isEmpty { render(page, payload) }
            return
        }
        let parked = screen.swapSegment(depth: page.depth, slot: page.slot, payload: payload,
                                        disposal: page.inPlace ? .replace : pages.count == 1 && page.replaced == nil ? .free : .park,
                                        parkedRoute: page.parkedBelow, keepFields: page.inPlace)
        if pages.count > 1 || page.replaced != nil, !page.inPlace { page.below = parked }
        if page.isModal { page.slotContent = screen.segment(at: page.depth, slot: page.slot) }
        if let parked, parked.tag != NNSegments.tag { page.depth = 0 } // the whole tree was swapped (another root layout)
        if pages.count > 1 { swapSlots(page, payload) }
    }

    private func didShow(_ page: NNPage, pop: Bool) {
        guard let screen else { return }
        syncDocuments()
        NNDocument.scrollLocked = false // a scroll lock belongs to the page that took it (runtime/web/document.js)
        NNOrientation.update() // so does an orientation lock: the page shown's, or the default
        keptPages.shown(page.route)
        syncTabs(force: true)
        NNIslandsRuntime.shared.routeChanged(screen)
        if pop { screen.document.setTarget(Self.hash(page.url).flatMap { Self.element(Self.decoded($0), in: screen.document.root) }) }
        screen.prefetchVisibleLinks(force: true)
        // (`traverse`: forward() showed the page: a traversal for location.js, as a pop)
        let traverse = forwarding != nil || page.forwarded
        page.forwarded = false
        NotificationCenter.default.post(name: Self.didShowPage, object: page, userInfo: ["events": !passing, "traverse": traverse]) // web location/history (JS/Web)
        settleNavigations()
        if backoff != nil || page.source == .error { backOff() } // (an error page back on top is asked again; one left stops)
    }

    // MARK: - Navigations as transitions

    /// next/navigation's navigations started inside a transition (their ids) that have not ended. They end together once
    /// the entry on top commits (`NNPage.awaitsCommit`), or as soon as a navigation leaves no such entry on top (a pop,
    /// a same-document one, a tab, nothing to do): JS keeps the callers' transitions pending until then (isPending), as
    /// Next's router transition, which a later navigation supersedes.
    private var waitingNavigations: [Int] = []
    private var onSettled: [() -> Void] = []
    private var superseding = false

    func navigationStarted(_ id: Int) {
        waitingNavigations.append(id)
        settleNavigations()
    }

    /// `action` runs once the entry on top committed (now when it did). Android: NNNavigator.whenSettled.
    func whenSettled(_ action: @escaping () -> Void) {
        onSettled.append(action)
        settleNavigations()
    }

    /// Ends the waiting navigations unless the entry on top has not committed.
    func settleNavigations() {
        guard top?.awaitsCommit != true, !superseding else { return }
        let settled = onSettled
        onSettled = []
        settled.forEach { $0() }
        guard let last = waitingNavigations.last else { return }
        waitingNavigations = []
        NNIslandsRuntime.shared.navigationDone(last)
    }

    private func awaitCommit(_ page: NNPage) {
        page.awaitsCommit = true
        page.holdMark = NNIslandsRuntime.shared.holdCount
        page.islandMark = NNIslandsRuntime.shared.lastHandle
    }

    /// next/navigation called from `island` (its JS handle), before the navigation goes: an island mounted since the
    /// entry on top opened, while that entry has not committed, is that page's own (a guard's effect, a client redirect()
    /// while it renders, a push from an effect): React rendered it, and Next commits a page before its effects run, so
    /// the entry commits now and the navigation goes on from it. Only calls from the page below (Next's push-then-replace)
    /// and native input supersede an entry that has not committed (`go`).
    /// A page mounted under a retained client layout shares the layout's existing handle.
    func navigationFrom(island: Int, nested: Bool) {
        guard let top, top.awaitsCommit, !top.inPlace, island > top.islandMark || (nested && top.isMounted) else { return }
        top.awaitsCommit = false
        settleNavigations()
    }

    /// `page` rendered a payload (NNPage.show): it commits with the next frame once its islands mounted (`frames`: at most
    /// that many frames for them) unless an island mounted since it opened waits outside every Suspense boundary (then
    /// when that one commits: `holdsChanged`).
    func commitWhenShown(_ page: NNPage, frames: Int = 300) {
        // A redirect can arrive before the first mount. A display tick before its queued
        // replacement must not commit an unseen page. A dev retry checks again after render.
        guard page.awaitsCommit, page.heldMount == nil else { return }
        NNFirstFrame.after { [weak self, weak page] in
            guard let self, let page, page.awaitsCommit else { return }
            if frames > 0, let screen, NNIslandsRuntime.shared.mountsPending(screen) { return commitWhenShown(page, frames: frames - 1) }
            guard !NNIslandsRuntime.shared.holds(since: page.holdMark) else { return }
            page.awaitsCommit = false
            self.settleNavigations()
        }
    }

    /// An island's wait began or ended (NNIslandsRuntime.holds): the entry on top commits if it showed a payload.
    func holdsChanged() {
        if let top, top.awaitsCommit, top.payload != nil { commitWhenShown(top) }
    }

    private func scrollToTop(animated: Bool = false) {
        guard let scroll = screen?.scrollView else { return }
        scroll.setContentOffset(CGPoint(x: -scroll.adjustedContentInset.left, y: -scroll.adjustedContentInset.top), animated: animated)
    }

    /// A navigation to a `#fragment` is going (`navigate`): the page scrolls to that element once it shows (NNPage.fragment).
    private var opensFragment = false

    /// Next's scroll after a navigation (SPEC §10.4; Next 16.4's layout router): the page stays where it is until what
    /// the navigation rendered has a box (the prefetched or bundled page, a loading state, an island's content), then
    /// `segmentScroll`, tried again after each layout (NNPage.screenDidLayout). Meanwhile the offset stays within the
    /// document's new range, as a browser clamps it; `from` (the offset the navigation left: an empty payload's mount
    /// may have shortened the document already) is where the rule starts once it has a box, and all of it with `keep`
    /// (`scroll: false`). A navigation to a `#fragment` goes to the top, then to that element.
    private func beginSegmentScroll(_ page: NNPage, from: CGPoint?, keep: Bool = false) {
        guard !opensFragment, page.fragment == nil else { return keep ? () : scrollToTop() }
        page.autoscroll = true
        page.autoscrollFrom = from
        page.autoscrollKeeps = keep
        guard let scroll = screen?.scrollView, !segmentScroll(page, flush: true), page.autoscroll else { return }
        let maxY = max(scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.bounds.height, -scroll.adjustedContentInset.top)
        if scroll.contentOffset.y > maxY { scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: maxY), animated: false) }
    }

    /// The top entry's pending scroll (NNPage.autoscroll) by Next's rule (NNFormsBridge.segmentScroll) on the segment it
    /// rendered; true once done. An entry of the page shown with other search params waits for its own payload.
    @discardableResult
    func segmentScroll(_ page: NNPage, flush: Bool = false) -> Bool {
        guard page.autoscroll, page === top, let screen, !(page.inPlace && page.payload == nil) else { return false }
        if flush { screen.document.flushForRead() } // (its layout may have taken the scroll already: screenDidLayout)
        guard page.autoscroll, let segment = screen.segment(at: page.depth, slot: page.slot) ?? screen.document.root,
              NNFormsBridge.segmentScroll(segment, in: screen.document, page: screen.scrollView, startY: page.autoscrollFrom?.y,
                                          keep: page.autoscrollKeeps) else { return false }
        page.autoscroll = false
        return true
    }

    private func restoreScroll(_ offset: CGPoint?) {
        guard let scroll = screen?.scrollView else { return }
        guard let offset else { return scrollToTop() }
        let maxY = max(scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.bounds.height, -scroll.adjustedContentInset.top)
        scroll.setContentOffset(CGPoint(x: offset.x, y: min(max(offset.y, -scroll.adjustedContentInset.top), maxY)), animated: false)
    }

    private func start(_ transition: NNSegmentTransition?, entering: NNElement?, then: (() -> Void)? = nil) {
        guard let transition else { return }
        self.transition = transition
        transition.onEnd = { [weak self, weak transition] _ in
            if self?.transition === transition { self?.transition = nil }
            then?()
        }
        transition.run(entering: entering)
    }

    /// Ends a running push or pop animation at once (a navigation during one).
    func finishTransition() {
        // a view transition too: the views it borrowed go back before the document changes again (a back while a
        // navigation's morph runs would otherwise get them back later, in stale places: Android endTransitions)
        NNViewTransition.running?.finish()
        guard let transition, !transition.isInteractive else { return }
        transition.complete()
        self.transition = nil
    }

    // MARK: - Tabs (next-native/tab-bar, SPEC §10.0 item 5)

    /// The agent tree's `tabs`: the bar's items, how tabs navigate, the system tab bar, the current tab and the stacks.
    func tabsInfo(_ tabs: NNTabs) -> [String: Any] {
        var info: [String: Any] = ["current": tabs.current(route: top?.route ?? "/") ?? NSNull(), "depth": tabs.depth,
                                   "stacks": tabs.stacks.mapValues { $0.pages.map(\.route) }]
        // the standalone system tab bar on screen (in the router's view: not while a transition carries it)
        if tabHost == nil { info["shown"] = systemTabBar.map(barPlaced) == true }
        if let bar = tabs.bar {
            info["style"] = bar.style.rawValue
            info["system"] = bar.system
            if bar.system { info["host"] = tabHost.map { ["placement": $0.placement, "mode": bar.sidebar ? "sidebar" : "tabBar"] as [String: Any] } ?? "standalone" }
            info["items"] = bar.items.map { item -> [String: Any] in
                var o: [String: Any] = ["label": item.label, "kind": item.isAction ? "action" : "tab"]
                if let href = item.href { o["href"] = href }
                if let symbol = item.symbol { o["symbol"] = symbol }
                if let badge = item.badge { o["badge"] = badge }
                if item.icon != nil { o["icon"] = "svg" }
                return o
            }
        }
        return info
    }

    /// The tab or action of the document's tab bar that `el` is inside of.
    private func tabItem(_ el: NNElement?) -> NNTabBar.Item? {
        guard let el, let bar = tabs?.bar, el.closest({ $0 === bar.root }) != nil else { return nil }
        return bar.item(containing: el)
    }

    /// Whether the tab `href` is the current one, as native renders a TabBar.Tab: the tab whose stack is shown (app
    /// tab mechanics), else the route's tab among the bar's `tabs` (the most specific href or `match`; also before the
    /// tab bar was read once, so the launch's first frame marks the right tab).
    private func isCurrentTab(_ href: String, match: [String]?, among tabs: [(href: String, match: [String]?)]) -> Bool {
        let tab = Self.route(href, from: "/") ?? href
        if let state = self.tabs, state.isApp, let active = state.active { return active == tab }
        let route = top?.route ?? "/"
        let candidates = tabs.contains { NNTabMatch.tabPath($0.href) == NNTabMatch.tabPath(tab) } ? tabs : tabs + [(tab, match)]
        guard let i = NNTabMatch.current(route, among: candidates) else { return false }
        return NNTabMatch.tabPath(candidates[i].href) == NNTabMatch.tabPath(tab)
    }

    /// A tap on a tab (app tab mechanics): another tab shows its last screen; the current one goes back to its first
    /// screen, or scrolls to the top when it shows it already.
    func selectTab(_ href: String) {
        dropWaitingReplace()
        guard let tabs, tabs.isApp, top != nil, screen != nil else { return }
        guard tabs.active != href else {
            if pages.count > tabs.outer + 1 { popToRoot(animated: true, keeping: tabs.outer + 1) } else { scrollToTop(animated: true) }
            return
        }
        switchTab(to: href, animated: true)
    }

    /// Shows the tab `href`: the shown tab's stack and content are parked, the other's come back as they were left
    /// (content, islands with their state, scroll position: no request); a tab not opened yet opens its first page
    /// (`opening`: that page with other search params), in place of the content (prefetched or bundled: in the first
    /// frame).
    /// `animated`: a tap on the bar (its `--native-tabbar-transition`); links, router.push and deep links switch at once
    /// (as Android's NNNavigator.selectTab).
    private func switchTab(to href: String, opening first: String? = nil, animated: Bool = false) {
        releaseHeldTab()
        guard let tabs, let screen, let current = top else { return }
        let interrupted = transition?.onScreen() // (a tab switch running: the next one starts from what it shows)
        finishTransition()
        guard swipe == nil else { return }
        let depth = tabs.depth
        guard screen.segment(at: depth) != nil else {
            // the tab bar's layout is not where its tabs' content goes (a page outside it): an ordinary navigation
            return go(first ?? href, replace: false, origin: nil, entry: .switch)
        }
        let from = tabs.active
        current.scrollOffset = screen.scrollView.contentOffset
        if let from {
            // a modal this tab opened in the tab bar's layout goes with it (its sheet does not stay over the other tab)
            tabs.stacks[from] = NNTabs.Stack(pages: pages, forward: forwardRoutes, content: nil, slots: parkTabSlots(depth: depth, outer: tabs.outer))
        }
        tabs.choose(href)
        let stack = tabs.stacks.removeValue(forKey: href)
        if let stack, let content = stack.content, let target = stack.pages.last {
            pages = stack.pages
            forwardRoutes = stack.forward
            screen.route = target.route
            if NNNavTimings.isEnabled {
                target.timing = NNNavTimings(route: target.route, transition: "tab", prefetched: "restored")
                target.timing?.willRestore()
            }
            let page = stack.pages.last { !$0.isModal } ?? target // the payload of the page, not of a modal over it
            // (a modal route's entry that becomes its URL's full page: its old modal coming back is never presented)
            let holds = target.lostInterception
            if holds { screen.document.routeSheets.isHeld = true }
            let animation = animated ? tabTransition(from: from, to: href, depth: depth, interrupted: interrupted) : nil
            let taken = screen.restoreSegment(content, depth: depth, payload: page.payload, disposal: .park, parkedRoute: current.route)
            if let from { tabs.stacks[from]?.content = taken }
            restoreTabSlots(stack.slots)
            restoreScroll(target.scrollOffset)
            start(animation, entering: screen.segment(at: depth))
            target.restored()
            if target.route == href { NNScreenMarks.restored(href) } // the tab's own page (not a page pushed in it)
            didShow(target, pop: false)
            target.didBecomeTop()
            reloadIfStale(target)
            if holds { screen.document.routeSheets.isHeld = false; screen.document.setNeedsFlush() }
            return
        }
        for s in stack?.slots ?? [] { screen.free(s.content) } // (a stack without content: none to come back over)
        let route = first ?? href
        let segments = segments(of: route)
        let page = NNPage(route: route, segments: segments, depth: depth, entry: .tab)
        page.router = self
        page.parkedRoute = current.route
        page.parksInto = { [weak self] parked in if let from { self?.tabs?.stacks[from]?.content = parked } }
        if NNNavTimings.isEnabled {
            let prefetched = prefetcher.ready(route, from: current.route)
            page.timing = NNNavTimings(route: route, transition: "tab", prefetched: prefetched.map { $0.isComplete ? "complete" : "partial" } ?? "none",
                                       how: prefetched?.how ?? [])
        }
        page.screenMark = NNScreenMarks.start(route)
        pages = Array(pages.prefix(tabs.outer)) + [page] // the entries below the tab section are every tab's
        forwardRoutes = []
        screen.route = route
        // the fade or slide takes the leaving content before the document changes: now in release builds (the tab's page
        // shows in this turn: prefetched, bundled, a loading state or its empty page), in dev right before its first payload
        // (a held tab: what shows stays until next dev compiled it); a later payload replacing what showed has none
        var animation: NNSegmentTransition?, made = false, left = interrupted
        let prepare = { [weak self] (_: NNRoutePayload?) in
            guard !made, let self else { return }
            made = true
            animation = animated ? self.tabTransition(from: from, to: href, depth: depth, interrupted: left) : nil
        }
        if dev == nil { prepare(nil) }
        if let ahead = takePrepared(href, route: route) {
            prepare(nil)
            page.show(ahead.payload, bytes: ahead.bytes, source: .live)
        } else {
            load(page, beforeShowing: prepare)
        }
        if !page.isMounted, dev != nil {
            // dev, nothing to show yet (next dev compiles the tab's page; release builds have it prefetched or bundled):
            // the tab shown stays until the first payload, the bar marks the new tab at once, as Android's (NNNavigator
            // .openFirst) and Chrome's (Next keeps the page while a navigation's page compiles). Any other navigation
            // meanwhile mounts it first (releaseHeldTab).
            left = nil // (what an interrupted switch showed is long gone when the payload comes)
            page.heldMount = ({ prepare($0) }, { [weak self, weak page] in
                guard let self, let page else { return }
                self.scrollToTop()
                self.start(animation, entering: screen.segment(at: depth))
                self.didShow(page, pop: false)
            })
            return syncTabs(force: true)
        }
        if !page.isMounted { prepare(nil); mount(page, NNRoutePayload.empty(segments: segments, depth: depth)) }
        made = true
        scrollToTop()
        start(animation, entering: screen.segment(at: depth))
        didShow(page, pop: false)
    }

    /// The fade or slide of a tab switch (`--native-tabbar-transition`, NNTabBar.transition), nil for none: made before
    /// the document changes (it takes the leaving tab's content), run after it (`start`). Reduce Motion: the fade
    /// without its growth, a slide as that fade (Apple's rule for motion: a dissolve instead).
    private func tabTransition(from: String?, to: String, depth: Int, interrupted: NNSegmentTransition.Interrupted?) -> NNSegmentTransition? {
        // (the bar the shown document has: none on a page outside the tabs' layout, which leaves at once as before)
        guard Self.animates, view.window != nil, let screen, let bar = NNTabBar.scan(screen.document), bar.transition != .none,
              let leaving = screen.segment(at: depth) else { interrupted?.picture?.removeFromSuperview(); return nil }
        let order = { (href: String?) in bar.tabs.firstIndex { $0.href == href } ?? 0 }
        let kind: NNSegmentTransition.Kind = UIAccessibility.isReduceMotionEnabled ? .fade(scales: false)
            : bar.transition == .slide ? .slide(forward: order(to) >= order(from)) : .fade(scales: true)
        let transition = NNSegmentTransition(screen: screen, kind: kind, leaving: leaving)
        transition.interrupted = interrupted
        self.transition = transition
        return transition
    }

    /// A tab held for its first payload (dev: switchTab) shows its own empty page now: another navigation starts from it.
    private func releaseHeldTab() {
        guard let top, top.entry == .tab, top.heldMount != nil else { return }
        mountHeld(top)
    }

    /// After a layout or a navigation: reads the document's tab bar again when the document changed, marks the current
    /// tab on the tabs native rendered (`aria-current`, `data-active`; an island's tabs follow the route state's `tab`),
    /// and shows, updates or hides the system tab bar.
    func syncTabs(force: Bool = false) {
        guard let screen, let top else { return }
        let document = screen.document
        if !force, let tabs, let synced = tabs.synced, synced.mutations == document.mutations, synced.restyles == document.restyles, synced.active == tabs.active { return }
        guard let bar = NNTabBar.scan(document) else {
            hideSystemTabBar()
            guard let tabs else { return }
            if swipe == nil, let base = tabs.base, !pages.contains(where: { $0 === base }) {
                endTabSection(tabs) // the tab section was left (its first page popped): its stacks go
            } else {
                tabs.bar = nil // a page outside the tab bar's layout, pushed from a tab: its stack continues
                tabs.synced = (document.mutations, document.restyles, tabs.active, nil)
            }
            return
        }
        let tabs: NNTabs
        if let existing = self.tabs {
            tabs = existing
            tabs.bar = bar
        } else {
            tabs = NNTabs(bar: bar, active: nil)
            // a tab bar in a layout a navigation brought (a pushed section): the entries below it are every tab's. Modal
            // and presented entries bring no layout: the section's page is the one under them (a cold launch's
            // `overInitial` route is presented before the bar is first read)
            if let base = pages.lastIndex(where: { !$0.isModal }), base > 0 { tabs.outer = base; tabs.base = pages[base] }
            self.tabs = tabs
        }
        // the shown stack's tab, derived from its first page until a tab navigation chooses one, and again when the bar's
        // tabs change: a launch whose page streams in can render the bar before the rows of its later tabs (Account's on
        // /account), and the first tab is only the guess while they are missing (NNTabs.follow)
        if tabs.follow(bar, stack: pages.count > tabs.outer ? pages[tabs.outer].route : nil, top: top.route), tabs.synced != nil {
            DispatchQueue.main.async { [weak self] in // islands' TabBar parts follow the route state's `tab`
                if let screen = self?.screen { NNIslandsRuntime.shared.routeChanged(screen) }
            }
        }
        insertTabAnchor(tabs, bar)
        let current = tabs.current(route: top.route)
        var changed = false
        for item in bar.tabs where item.element.id < 0 {
            let on = item.href == current
            guard (item.element.props["aria-current"] != nil) != on else { continue }
            document.setProps(item.element, ["aria-current": on ? .string("page") : nil, "data-active": on ? .string("") : nil])
            changed = true
        }
        // the bar's tint, the current tab's color: none while its restyle is pending (a layout's sync marked it
        // `aria-current` and didShow's forced sync runs before the next flush): its inactive color would tint the bar,
        // and the restyle's layout syncs again (`pending`; MAIN recorded the stale read as synced: the selected item
        // stayed grey until a second tap)
        let tab = bar.tabs.first { $0.href == current }?.element
        let pending = tab.map(Self.restylePending) ?? false
        let tint = pending ? nil : tab?.style?[.color].color?.uiColor
        if !tabs.preparing, tabs.isApp, prefetcher.isEnabled, bundle?.manifest.preparesTabs == true { // (whether links prefetch or not)
            tabs.preparing = true
            NNFirstFrame.after { [weak self] in self?.prepareTabLater(after: 2) }
        }
        if bar.system {
            if !bar.root.isHidden { document.setHidden(bar.root, true); changed = true }
            // a bar whose later tabs are still streaming in is not shown (nor prefetched): it would show without them,
            // another tab than the page's selected (React holds a subtree back while a row outside Suspense is missing)
            guard bar.complete || !top.isStreaming else {
                if changed, force { document.flush() }
                return
            }
            if usesTabHost(bar) {
                guard bar.settled || tabHost?.isTabBarShown != true else { return }
                let made = tabHost?.isTabBarShown != true && !hostBarComing
                let marking = NNLaunch.isRecording && made
                if marking { NNLaunch.mark("tabHostStart") }
                let host = tabHost ?? makeTabHost()
                if marking { NNLaunch.mark("tabHostMade") }
                host.update(bar, selected: bar.index(of: current), tint: tint, sidebar: bar.sidebar)
                if marking { NNLaunch.mark("tabHostItems") }
                if made { showHostBar(host, true) }
                if marking { NNLaunch.mark("tabHostShown") }
                if made { NNFirstFrame.after { [weak self] in self?.prefetchTabs(bar) } } else { prefetchTabs(bar) }
                tabs.synced = (changed || pending ? -1 : document.mutations, document.restyles, tabs.active, ObjectIdentifier(bar.root))
                if changed, force { document.flush() }
                return
            }
            guard bar.settled || systemTabBar == nil else { return } // the items an island renders come back next layout
            // At launch the bar is built in the first layout, so the first frame shows it with the content (as a tab bar
            // controller's app does): a standalone UITabBar (no controller, no child view controllers), its symbol images
            // made off the main thread (`prewarmSymbols`), its items set before it joins the window.
            let made = systemTabBar == nil
            let marking = NNLaunch.isRecording && made
            if marking { NNLaunch.mark("tabBarStart") }
            let system = systemTabBar ?? makeSystemTabBar()
            if marking { NNLaunch.mark("tabBarMade") }
            system.update(bar, selected: bar.index(of: current), tint: tint)
            if marking { NNLaunch.mark("tabBarItems") }
            if !barPlaced(system) { embed(system) }
            if marking { NNLaunch.mark("tabBarEmbedded") }
            // the bar's tabs are prefetched as the app look's tab links are (next/link prefetches links in view, after the
            // layout that shows them): after the frame that shows a new bar, so the launch's first frame does not start
            // the prefetches' requests and tasks before it is on screen
            if made { NNFirstFrame.after { [weak self] in self?.prefetchTabs(bar) } } else { prefetchTabs(bar) }
        } else {
            if bar.root.isHidden, !bar.system { document.setHidden(bar.root, false); changed = true }
            hideSystemTabBar()
        }
        // the tint is the current tab's color, which its new aria-current / data-active styles once restyled: synced
        // again after the layout they bring (a link to another tab tinted the bar with the tab's inactive color)
        tabs.synced = (changed || pending ? -1 : document.mutations, document.restyles, tabs.active, ObjectIdentifier(bar.root))
        if changed, force { document.flush() }
    }

    /// Whether `el`'s computed style waits for the next flush (it or an ancestor, whose color it may inherit, changed).
    private static func restylePending(_ el: NNElement) -> Bool {
        var e: NNElement? = el
        while let x = e {
            if x.styleDirty { return true }
            e = x.parent
        }
        return false
    }

    /// Back from a tab's first page in a tab section a navigation brought (a tab bar in a nested layout): the section
    /// goes, as a tab bar controller pushed on a navigation stack does. The content the section replaced comes back (with
    /// a pop animation when it was pushed), every tab's content and stack is freed.
    private func leaveTabSection() {
        guard let tabs, let base = tabs.base, let content = base.below, let screen, let top, tabs.outer >= 1 else {
            if let tabs { endTabSection(tabs) }
            return
        }
        finishTransition()
        let previous = pages[tabs.outer - 1]
        let depth = base.depth
        let wantsSlide = base.entry == .push && Self.animates && view.window != nil
        let popsDocument = pages.dropFirst(tabs.outer).contains(where: \.opensDocument)
        var transition = wantsSlide ? segmentTransition(.pop, leaving: screen.segment(at: depth), screen: screen, opensDocument: popsDocument) : nil
        if popsDocument { // (UIKit's pop)
            transition = documentTransition(transition, level: pages.prefix(tabs.outer).filter(\.opensDocument).count)
        }
        let animates = transition != nil
        if let transition { self.transition = transition } // the system tab bar the change hides or shows moves with it
        top.scrollOffset = screen.scrollView.contentOffset
        base.below = nil
        endTabSection(tabs)
        for page in pages.dropFirst(tabs.outer) { fetchGeneration[ObjectIdentifier(page)] = nil }
        pages = Array(pages.prefix(tabs.outer))
        forwardRoutes = []
        screen.route = previous.route
        let taken = screen.restoreSegment(content, depth: depth, payload: previous.payload, disposal: animates ? .park : .free, parkedRoute: top.route)
        restoreScroll(previous.scrollOffset)
        previous.restored()
        didShow(previous, pop: true)
        previous.didBecomeTop()
        reloadIfStale(previous)
        start(transition, entering: screen.segment(at: depth)) { [weak screen] in
            if let taken { screen?.free(taken) }
        }
    }

    /// The tab section is gone: the tabs not shown free their content and the content their entries parked.
    private func endTabSection(_ tabs: NNTabs) {
        if let screen {
            for stack in tabs.stacks.values {
                if let content = stack.content { screen.free(content) }
                for s in stack.slots { screen.free(s.content) }
                for page in stack.pages.dropFirst(tabs.outer) {
                    if let below = page.below { screen.free(below) }
                    page.below = nil
                    fetchGeneration[ObjectIdentifier(page)] = nil
                }
            }
        }
        tabs.stacks = [:]
        if self.tabs === tabs { self.tabs = nil }
        hideSystemTabBar()
    }

    /// The system tab bar hides the app's markup, so its tabs never scroll into view: their first pages are prefetched
    /// as the visible tabs of the app's look are (next/link prefetches links in view).
    private func prefetchTabs(_ bar: NNTabBar) {
        guard let screen, prefetchesLinks else { return }
        for item in bar.tabs {
            guard let href = item.href, tabs?.stacks[href] == nil, href != tabs?.active,
                  case .route(let route)? = destination(href, from: screen.route, server: true), route != screen.route else { continue }
            NNWebIslands.shared.near(route)
            // not a viewport prefetch: the bar hides the markup, so no link scan sees these links (it would cancel them)
            prefetcher.prefetch(route, kind: NNLinkPrefetch(item.element.props["prefetch"]), from: top?.nextUrl ?? screen.route)
        }
    }

    // Tabs made ready ahead (Android NNNavigator.prepareTab): once the launch settled
    // and no touch tracks, one tab at a time: the client modules of each tab not visited yet evaluate, and a page the app
    // does not hold whole (a shell with holes, no prerender) is asked, as its visit would ask. The visit shows that answer
    // without a request while it is younger than the static stale time (`staleTimes.static`, 5 min: what Next keeps a full
    // prefetch) and nothing invalidated it (an action that revalidates, router.refresh()). Nothing renders ahead here.
    // Not: tabs whose link sets its own `prefetch`, pages with web islands, in Low Power Mode, with prefetching off; and
    // not unless the app opts in (next-native.config.json `"prefetch": { "tabs": true }`: beyond Next on the web).

    private func prepareTabLater(after seconds: Double = 0.5, tries: Int = 30) {
        guard tries > 0 else { return }
        let timer = Timer(timeInterval: seconds, repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.prepareTab(tries) } }
        RunLoop.main.add(timer, forMode: .default) // (not while a finger scrolls)
    }

    private func prepareTab(_ tries: Int) {
        guard prefetcher.isEnabled, bundle?.manifest.preparesTabs == true, !ProcessInfo.processInfo.isLowPowerModeEnabled, let bundle, let tabs,
              tabs.outer == 0 else { return }
        guard let top, let screen, let bar = tabs.bar, bar.complete, swipe == nil, top.showsContent, UIApplication.shared.applicationState == .active,
              CACurrentMediaTime() - NNOverlayTiming.lastTouchEnd > 0.5 else { return prepareTabLater(tries: tries - 1) }
        for item in bar.tabs {
            guard let href = item.href, href != tabs.active, tabs.stacks[href] == nil, tabs.askedAhead.insert(href).inserted else { continue }
            switch item.element.props["prefetch"] {
            case .bool(false)?, .string("auto")?, .string("shell")?: continue
            default: break
            }
            guard case .route(let route)? = destination(href, from: screen.route, server: true), let match = bundle.routeTable?.match(route),
                  bundle.manifest.web.map({ $0.pages?.contains(match.page.page) == false }) ?? true,
                  bundle.routeTable?.intercept(route, nextUrl: top.nextUrl) == nil else { continue }
            if let modules = match.page.modules { NNIslandsRuntime.shared.prefetch(modules) }
            if bundle.key != bundle.embeddedKey || !isCompleteBundled(route, bundle: bundle), prefetcher.ready(route, from: top.nextUrl)?.isComplete != true,
               screen.segment(at: tabs.depth) != nil {
                let page = NNPage(route: route, segments: segments(of: route), depth: tabs.depth, entry: .tab)
                page.router = self
                page.referringNextUrl = top.nextUrl
                tabs.ahead[href] = (page, CACurrentMediaTime())
                prepare(page)
            }
            return prepareTabLater()
        }
    }

    /// The tab's whole page, sent ahead; nil when there is none, it is still on its way or too old (the visit loads it).
    private func takePrepared(_ href: String, route: String) -> (payload: NNRoutePayload, bytes: FlightPayloadBytes?)? {
        guard let ahead = tabs?.ahead.removeValue(forKey: href), ahead.page.route == route, ahead.page.depth == tabs?.depth, let payload = ahead.page.payload,
              ahead.page.source == .live, ahead.page.completes(payload, source: .live),
              CACurrentMediaTime() - ahead.at < NNClientCache.staticStaleTime(bundle?.manifest.staleTimes?.static) else { return nil }
        return (payload, ahead.page.payloadBytes)
    }

    /// An invalidation, memory pressure: the next visit of those tabs loads them.
    func dropPreparedTabs() { tabs?.ahead = [:] }

    /// The tab bar controller (an iPad, the iPhone Duo): it takes the router's place over the whole view, and the screen
    /// moves into its selected tab (NNTabBarHost.content).
    private func makeTabHost() -> NNTabBarHost {
        let host = NNTabBarHost()
        host.onSelect = { [weak self] i in self?.systemTabSelected(i) }
        host.onAction = { [weak self] i in self?.systemActionTapped(i) }
        host.onLayout = { [weak self] in self?.updateTabBarInsets() }
        // (the navigation controller of the documents with the screen in it, or the screen)
        if let content: UIViewController = documents?.nav ?? screen {
            content.willMove(toParent: nil)
            content.view.removeFromSuperview()
            content.removeFromParent()
            host.content = content
        }
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.insertSubview(host.view, at: 0)
        host.didMove(toParent: self)
        tabHost = host
        setNeedsStatusBarAppearanceUpdate()
        return host
    }

    /// The system tab bar, not in the view hierarchy yet (`embed`).
    private func makeSystemTabBar() -> NNSystemTabBar {
        let system = NNSystemTabBar()
        system.onSelect = { [weak self] i in self?.systemTabSelected(i) }
        system.onAction = { [weak self] i in self?.systemActionTapped(i) }
        system.onLayout = { [weak self] in self?.updateTabBarInsets() }
        systemTabBar = system
        return system
    }

    /// The system tab bar joins the router's view, above the screen, at its bottom.
    private func embed(_ system: NNSystemTabBar, carried: Bool = true) {
        if carried, let transition, transition.carries(system.tabBar) { return }
        view.addSubview(system.tabBar)
        placeSystemTabBar()
        system.layout(in: view) // its height includes the bottom safe area once it is in the window
        screen?.document.overlays.barMoved() // a persistent sheet up meanwhile rests above it (and keeps it above)
        // a navigation into the tabs' layout (back to a tab, a pushed tab section): the bar comes with the incoming
        // content, and joins the router's view when the animation ended (unless it was hidden meanwhile)
        guard carried, let transition else { return }
        transition.carry(system.tabBar, leaving: false) { [weak self, weak system] in
            guard let self, let system, self.systemTabBar === system else { return }
            self.embed(system, carried: false)
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        if let system = systemTabBar, barPlaced(system) { system.layout(in: view) }
    }

    /// A persistent sheet's container (NNOverlays.keepBarAbove): the system tab bar stays above it, in the window, so it
    /// keeps working under the sheet's lower edge (a navigation's transition carries the bar meanwhile: placed when it
    /// lands, `embed`).
    private weak var barAbove: UIView?

    /// The system tab bar is where it rests: in the router's view, or in the window above a persistent sheet.
    private func barPlaced(_ system: NNSystemTabBar) -> Bool {
        system.tabBar.superview === view || (system.tabBar.superview != nil && system.tabBar.superview === view.window)
    }

    private func placeSystemTabBar() {
        if let host = tabHost { return host.keepBar(above: host.placement == "bottom" ? barAbove : nil) }
        guard let system = systemTabBar, barPlaced(system) else { return }
        let bar = system.tabBar
        if let container = barAbove, let window = view.window, container.superview === window {
            guard bar.superview !== window || window.subviews.firstIndex(of: bar)! < window.subviews.firstIndex(of: container)! else { return }
            window.insertSubview(bar, aboveSubview: container)
        } else if bar.superview !== view {
            view.addSubview(bar)
        } else { return }
        system.layout(in: view)
    }

    private func hideSystemTabBar() {
        if let host = tabHost, host.isTabBarShown || hostBarComing {
            showHostBar(host, false)
            screen?.additionalSafeAreaInsets.bottom = 0
        }
        guard let system = systemTabBar else { return }
        // a navigation out of the tabs' layout: the bar leaves with the outgoing content (hidesBottomBarWhenPushed)
        if let transition { transition.carry(system.tabBar, leaving: true) } else { system.tabBar.removeFromSuperview() }
        systemTabBar = nil
        if let screen {
            screen.additionalSafeAreaInsets.bottom = 0
            screen.scrollView.verticalScrollIndicatorInsets.bottom = 0
        }
    }

    /// The controller's bottom bar shows (`shown`) or hides. During a navigation out of the tabs' layout the bar belongs
    /// to the controller and cannot move with the outgoing content, so a picture of it leaves with that content (the
    /// window's pixels there as last shown, no forced commit: the glass and items are drawn outside the UITabBar view,
    /// whose own picture holds only the selected item's platter) while the bar hides; back into the layout, the same
    /// picture comes with the page below and the bar shows when the animation ends. Without
    /// a transition, or for the iPad's floating bar, it shows or hides in place.
    private func showHostBar(_ host: NNTabBarHost, _ shown: Bool) {
        if shown {
            guard !hostBarComing else { return }
            if let transition, let picture = hostBarPicture {
                hostBarComing = true
                view.addSubview(picture.view)
                picture.view.frame = picture.frame
                transition.carry(picture.view, leaving: false) { [weak self, weak host] in
                    guard let self, self.hostBarComing else { return }
                    self.hostBarComing = false
                    host?.showTabBar(true)
                }
            } else {
                host.showTabBar(true)
            }
            return
        }
        if hostBarComing { // hidden again while it comes back (the animation's end does not show it)
            hostBarComing = false
            hostBarPicture?.view.removeFromSuperview()
            return
        }
        guard host.isTabBarShown else { return }
        hostBarPicture = nil // (none for a bar elsewhere than at the bottom, or without an animation)
        if let transition, host.placement == "bottom", let window = view.window {
            let inWindow = host.barRect()
            if let picture = window.resizableSnapshotView(from: inWindow, afterScreenUpdates: false, withCapInsets: .zero) {
                hostBarPicture = (picture, view.convert(inWindow, from: nil))
                view.addSubview(picture)
                picture.frame = view.convert(inWindow, from: nil)
                transition.carry(picture, leaving: true)
            }
        }
        host.showTabBar(false) // the screen stays in the selected tab; its safe area loses the bar's room
    }

    /// NNTabBench: a tap on a tab (nil: the current one) of the bar on screen: the system tab bar's item, as its delegate
    /// reports it, or the app's tab link like a finger (press, click 80 ms later).
    func benchTapTab(_ href: String?) async {
        guard let bar = tabs?.bar, let screen else { return }
        let target = href.map { Self.route($0, from: "/") ?? $0 } ?? tabs?.current(route: top?.route ?? "/")
        guard let index = bar.index(of: target) else { return NSLog("next-native: tab bench: no tab %@", target ?? "-") }
        if bar.system, let host = tabHost {
            host.select(index: index)
            return systemTabSelected(index)
        }
        if bar.system, let system = systemTabBar {
            system.select(index: index) // what UIKit does before it tells the delegate
            return systemTabSelected(index)
        }
        let el = bar.items[index].element
        screen.document.setPressed(el, true)
        try? await Task.sleep(for: .milliseconds(80))
        screen.document.setPressed(el, false)
        screen.document.click(el)
    }

    /// A tap on a tab of the system tab bar.
    private func systemTabSelected(_ index: Int) {
        guard let bar = tabs?.bar, index < bar.items.count, let href = bar.items[index].href else { return }
        if tabs?.isApp == true {
            selectTab(href)
        } else {
            navigate(href, origin: bar.items[index].element) // web style: the tab's link
        }
        syncTabs(force: true) // the bar's selection follows what the router did
    }

    /// A tap on an action of the system tab bar: its element gets the click (the cart sheet's trigger opens it).
    private func systemActionTapped(_ index: Int) {
        guard let screen, let bar = tabs?.bar, index < bar.items.count else { return }
        NNOverlayTiming.lastTouchEnd = CACurrentMediaTime()
        screen.document.click(bar.items[index].element)
    }

    /// Return / Space on a system tab bar item with keyboard focus (DOM/NNFocus.systemTabItems): what a tap on it does.
    func systemTabActivate(_ el: NNElement) -> Bool {
        guard let bar = tabs?.bar, bar.system, let i = bar.items.firstIndex(where: { $0.element === el }) else { return false }
        if bar.items[i].isAction { systemActionTapped(i); return true }
        if let host = tabHost { host.select(index: i) } else { systemTabBar?.select(index: i) }
        systemTabSelected(i)
        return true
    }

    /// Keyboard focus moved onto (`el`) or off a system tab bar item: a focus ring around the bar's item (the view holding
    /// its title) and VoiceOver there.
    private var tabFocusRing: UIView?
    func systemTabFocused(_ el: NNElement?) {
        tabFocusRing?.removeFromSuperview()
        tabFocusRing = nil
        guard let el, let bar = tabs?.bar, bar.system, let i = bar.items.firstIndex(where: { $0.element === el }),
              let container = tabHost?.view ?? systemTabBar?.tabBar else { return }
        // the item's view: the one holding its title label (UITabBar's button, the iPad floating bar's item, the sidebar's
        // cell); UIKit's item views are private, their labels' text is not
        let title = (tabHost?.title(at: i) ?? bar.items[i].label).trimmingCharacters(in: .whitespacesAndNewlines)
        func find(_ v: UIView) -> UILabel? {
            guard v !== screen?.view, !v.isHidden, v.alpha > 0 else { return nil }
            if let l = v as? UILabel, l.text?.trimmingCharacters(in: .whitespacesAndNewlines) == title, l.window != nil { return l }
            for c in v.subviews { if let f = find(c) { return f } }
            return nil
        }
        guard let label = find(container), let item = label.superview else { return }
        let ring = UIView(frame: item.bounds.insetBy(dx: -4, dy: -3))
        ring.isUserInteractionEnabled = false
        ring.layer.borderWidth = 2
        ring.layer.borderColor = item.tintColor.cgColor
        ring.layer.cornerRadius = min(14, ring.bounds.height / 2)
        item.addSubview(ring)
        tabFocusRing = ring
        if UIAccessibility.isVoiceOverRunning { UIAccessibility.post(notification: .layoutChanged, argument: item) }
    }

    /// The system tab bar floats over the page. When the app's own tab bar is `position: fixed` its pages keep room for
    /// it in their CSS (on the web it covers them too), and the system bar takes that room: the page is not inset
    /// further, only its scroll indicator. A tab bar in the flow of the page took its own room: the system bar's height
    /// becomes safe area (as for a UITabBarController's children), so the page ends above it.
    private func updateTabBarInsets() {
        dev?.routerDidLayoutTabBar(self)
        if let host = tabHost { return updateHostInsets(host) }
        guard let screen, let system = systemTabBar, let bar = tabs?.bar, bar.system else { return }
        let barTop = system.tabBar.convert(system.tabBar.bounds, to: view).minY
        let height = max(0, view.bounds.maxY - view.safeAreaInsets.bottom - barTop)
        let keepsRoom = bar.root.style?[.position].keyword == "fixed"
        let inset = keepsRoom ? 0 : height
        if screen.additionalSafeAreaInsets.bottom != inset { screen.additionalSafeAreaInsets.bottom = inset }
        let indicator = height - inset
        if screen.scrollView.verticalScrollIndicatorInsets.bottom != indicator { screen.scrollView.verticalScrollIndicatorInsets.bottom = indicator }
    }

    /// With the tab bar controller the bar's room is the screen's safe area (UIKit's: the top bar's on the iPad, the
    /// vertical bar's on the Duo, a bottom bar's in compact widths). A bottom bar takes the room a fixed app tab bar keeps
    /// in the page's CSS, as the standalone bar does: that part of the safe area goes back (only the scroll indicator
    /// keeps clear of it).
    private func updateHostInsets(_ host: NNTabBarHost) {
        guard let screen else { return }
        let fixed = tabs?.bar?.root.style?[.position].keyword == "fixed"
        var room: CGFloat = 0
        if fixed, host.isTabBarShown, host.placement == "bottom", let slot = (documents?.nav ?? screen).parent {
            room = max(0, slot.view.safeAreaInsets.bottom - view.safeAreaInsets.bottom) - host.accessoryRoom
        }
        let accessory = host.isTabBarShown ? host.accessoryRoom : 0
        if accessory != accessoryRoom { // a persistent sheet rests above it
            accessoryRoom = accessory
            screen.document.overlays.barMoved(resized: true)
        }
        if screen.additionalSafeAreaInsets.bottom != -room { screen.additionalSafeAreaInsets.bottom = -room }
        let indicator = max(0, room)
        if screen.scrollView.verticalScrollIndicatorInsets.bottom != indicator { screen.scrollView.verticalScrollIndicatorInsets.bottom = indicator }
        // the vertical bar's room (the Duo's): the page's scroll indicator stays inside the content area, beside the bar,
        // as a UIKit scroll view's in the tab (the page under `viewportFit: 'cover'` spans the screen, under the bar)
        // (without cover UIKit insets it by the safe area itself). UIKit's automatic indicator adjustment adds the safe
        // area again once an inset is set (the indicator drew 2 x 84 pt from the edge, over the page), so it is off here.
        let beside = host.isTabBarShown && host.placement == "side" && screen.scrollView.contentInsetAdjustmentBehavior == .never
        let side = beside ? screen.view.safeAreaInsets : .zero
        if screen.scrollView.automaticallyAdjustsScrollIndicatorInsets == beside { screen.scrollView.automaticallyAdjustsScrollIndicatorInsets = !beside }
        // a persistent sheet beside the vertical bar follows its column (a fold: NNOverlayController.placeBesideBar)
        let column = sideTabBar.map { $0.convert($0.bounds, to: nil) } ?? .zero
        if column != sideColumn { sideColumn = column; screen.document.overlays.barMoved() }
        if screen.scrollView.verticalScrollIndicatorInsets.right != side.right { screen.scrollView.verticalScrollIndicatorInsets.right = side.right }
        if screen.scrollView.verticalScrollIndicatorInsets.left != side.left { screen.scrollView.verticalScrollIndicatorInsets.left = side.left }
    }

    // MARK: - Back swipe

    /// A page that slid in can swipe back from the left edge or with a rightward pan anywhere (iOS 26).
    /// A query-only push stays in place. Back restores the previous query and its page’s gesture policy.
    private var swipe: (page: NNPage, taken: NNElement?)?

    /// A POST can finish while the finger is still down. Check its entry after the preview settles.
    func waitForBackSwipe() async {
        while swipe != nil, let transition, transition.isInteractive {
            await withCheckedContinuation { done in
                let end = transition.onEnd
                transition.onEnd = { completed in
                    end?(completed)
                    done.resume()
                }
            }
        }
    }

    @objc private func backSwipe(_ gesture: UIPanGestureRecognizer) {
        switch gesture.state {
        case .began: swipeBegan()
        case .changed: swipeMoved(gesture.translation(in: view).x / max(swipe == nil ? view.bounds.width : transition?.travel ?? view.bounds.width, 1))
        case .ended, .cancelled, .failed: swipeEnded(velocity: gesture.state == .ended ? gesture.velocity(in: view).x : -1000)
        default: break
        }
    }

    #if DEBUG
    /// Next Native Go (NNGo.start pushes the project on Go's navigation stack): nothing of the project to go back to here,
    /// so UIKit's back swipes of Go's navigation controller may pop the project (NNGoBackGate); the router's own swipes
    /// and its document stack's go first.
    var atRoot: Bool {
        pages.count <= 1 && (top?.documentIndex ?? 0) == 0 && transition == nil && swipe == nil && documentSwipe == nil && presentedViewController == nil &&
            !modalBlocksBackSwipe
    }
    #endif

    /// The back swipe's steps (DEBUG: NNTestScript drives them as a finger would): it starts, the finger is at `fraction`
    /// of the width, it lifts (`velocity` > 0 completes a swipe past the middle).
    func swipeBegan() {
        guard canSwipeBack || canSwipeDocument else { return }
        dropWaitingReplace()
        if canSwipeDocument, let top { return documentSwipeBegan(top) }
        guard let screen, let top, canSwipeBack else { return }
        // an entry a view transition brought: the swipe goes back with the reverse transition, not a scrubbed slide
        // (a finger-driven morph: phase 2)
        if top.viewTransitioned, NNViewTransition.animatesBack { return popPage() }
        // an entry that took a filled slot down (a deep link's full page over a modal: its `slotSwaps`): back brings the
        // slot (its sheet) back, which a scrubbed slide of the page cannot show: the swipe goes back as back() does
        if !top.slotSwaps.isEmpty { return popPage() }
        // the same page at another URL (`inPlace`): nothing is parked below to slide in; back re-renders in place
        if top.inPlace, top.below == nil { return popPage() }
        finishTransition()
        let leaving = top.depth > 0 ? screen.segment(at: top.depth) : screen.document.root
        beginInteractivePop(top, NNSegmentTransition(screen: screen, kind: .pop, leaving: leaving), screen: screen)
    }

    /// UIKit's back swipe began on a document's entry (NNDocumentStack): the entry goes as the router's own swipe pops
    /// it, UIKit moves the views.
    private func documentSwipeBegan() {
        guard let screen, let top, let documents, top.opensDocument, swipe == nil else { return }
        finishTransition()
        let transition = NNSegmentTransition(screen: screen, kind: .pop, leaving: screen.segment(at: top.depth))
        transition.document = (documents, documentLevel - 1)
        beginInteractivePop(top, transition, screen: screen)
    }

    private func beginInteractivePop(_ top: NNPage, _ transition: NNSegmentTransition, screen: NNScreenController) {
        let canKeep = keepable(top)
        self.transition = transition // before the change: the system tab bar it hides or shows moves with the swipe
        NNIslandsRuntime.shared.holdRoute(true) // until the swipe ends: a cancelled one shows no other page (Chrome, Safari)
        // The preview and its undo both change pages. Only a completed swipe leaves the submitted entry.
        swipe = (top, nil)
        let taken = pop(top, keep: true)
        swipe = (top, taken)
        transition.onEnd = { [weak self, weak transition] completed in
            defer { NNIslandsRuntime.shared.holdRoute(false) } // (after unpop)
            guard let self else { return }
            if self.transition === transition { self.transition = nil }
            guard let (page, taken) = self.swipe else { return }
            if completed {
                self.swipe = nil
                self.actionVersion &+= 1
                if let taken { self.leave(taken, of: page, screen: screen, keepable: canKeep) }
                self.fetchGeneration[ObjectIdentifier(page)] = nil
                self.forwardRoutes.append(.init(page))
                self.syncTabs(force: true) // a swipe that left a tab section: its stacks go now
            } else {
                self.unpop(page, content: taken)
                self.swipe = nil
            }
        }
        transition.run(entering: top.depth > 0 ? screen.segment(at: top.depth) : screen.document.root, interactive: true)
        screen.scrollView.panGestureRecognizer.isEnabled = false // the swipe owns the touch
        screen.scrollView.panGestureRecognizer.isEnabled = true
    }

    func swipeMoved(_ fraction: CGFloat) {
        if let shot = documentSwipe?.shot { shot.transform = CGAffineTransform(translationX: max(fraction, 0) * view.bounds.width, y: 0) }
        if swipe != nil { transition?.update(fraction) }
    }

    func swipeEnded(velocity: CGFloat) {
        if documentSwipe != nil { documentSwipeEnded(velocity: velocity) }
        if swipe != nil { transition?.finish(velocity: velocity) }
    }

    /// The content column the top entry slides in (NNSegmentTransition.column: beside a layout's sidebar), nil: the screen.
    private var swipeColumn: ClosedRange<CGFloat>? {
        guard let screen, let top, top.depth > 0, !top.opensDocument, let segment = screen.segment(at: top.depth) else { return nil }
        return NNSegmentTransition.column(beside: segment, in: screen)
    }

    /// The swipe back pops a document's entry with UIKit's swipe: the top entry opened a document, nothing of the
    /// same document is swiped first (a fragment's entry), and the swipe is a slide (not a view transition's, a slot's).
    private var swipesDocument: Bool {
        guard let documents, documents.level > 0, let top, top.opensDocument, canSwipeBack, !canSwipeDocument else { return false }
        return !(top.viewTransitioned && NNViewTransition.animatesBack) && top.slotSwaps.isEmpty && !(top.inPlace && top.below == nil)
    }

    /// The agent tree's and test snapshots' `documents`: the navigation controller's view controllers, the entries that
    /// opened a document, whether the screen is in the top one and the system tab bar where it rests (nil without one).
    var documentsInfo: [String: Any]? {
        guard let documents else { return nil }
        return ["controllers": documents.nav.viewControllers.count, "level": documentLevel,
                "opened": pages.filter(\.opensDocument).map(\.route), "screenOnTop": screen?.parent === documents.top,
                "bar": systemTabBar.map { barPlaced($0) } ?? NSNull(), "running": documents.running]
    }

    /// How many documents the history shows above the first one (NNDocumentStack's level).
    private var documentLevel: Int { pages.filter(\.opensDocument).count }

    private func backSwipe(for leaving: NNElement?, screen: NNScreenController) -> Bool? {
        NNSegmentTransition.backSwipe(leaving, whole: leaving.map {
            $0 === screen.document.root || NNSegmentTransition.pushesScreen($0) || NNSegmentTransition.showsOnly($0, in: screen)
        } ?? true)
    }

    private func segmentMotion(leaving: NNElement?, screen: NNScreenController,
                               opensDocument: Bool) -> NNSegmentTransition.Motion {
        let motion = NNSegmentTransition.motion(of: leaving, styles: screen.document.styles)
        // Use the entry's original decision on Back, even if a shared header changed while scrolling.
        let whole = opensDocument || leaving == nil || leaving === screen.document.root ||
            (documents == nil && leaving.map { NNSegmentTransition.pushesScreen($0) || NNSegmentTransition.showsOnly($0, in: screen) } == true)
        return motion.tapMotion(wholeScreen: whole)
    }

    private func segmentTransition(_ kind: NNSegmentTransition.Kind, leaving: NNElement?, screen: NNScreenController,
                                   opensDocument: Bool) -> NNSegmentTransition? {
        switch segmentMotion(leaving: leaving, screen: screen, opensDocument: opensDocument) {
        case .slide: return NNSegmentTransition(screen: screen, kind: kind, leaving: leaving)
        case .fade: return NNSegmentTransition(screen: screen, kind: .crossFade, leaving: leaving)
        case .automatic, .none: return nil
        }
    }

    /// UIKit animates between documents unless its previous transition is still running. In that case the
    /// history changes at once and syncDocuments updates the stack when UIKit finishes.
    private func documentTransition(_ transition: NNSegmentTransition?, level: Int) -> NNSegmentTransition? {
        guard let transition, let documents else { return transition }
        if documents.running { transition.release(); return nil } // (the views it took go back: no animation)
        transition.document = (documents, level)
        return transition
    }

    /// Brings the navigation controller in line with the history (not while a document's push or pop is on its way).
    private func syncDocuments() {
        guard let documents, transition?.document == nil else { return }
        documents.sync(level: documentLevel, screen: screen)
    }

    /// A push to `depth` opens a document of its own (NNPage.opensDocument): the layouts above the segment it swaps (the
    /// root layout's child or a deeper one: Halo's holding detail inside the tabs' layout) show nothing outside that
    /// segment (no in-flow, sticky or fixed box of their own: a header, a sidebar, a section nav; no text or inline
    /// content a wrapper draws beside `{children}`: a `← Back` link) that would have to stay
    /// still while a view controller's view moves. The system tab bar is not one (UIKit's, outside the stack: it stays
    /// for a push inside its tab, it leaves with the page below as `hidesBottomBarWhenPushed` for one out of the tabs).
    /// Decided per push from what the layouts draw then: one that shows a header later swaps in place from the next
    /// push on.
    func opensDocument(depth: Int, entry: NNPage.Entry) -> Bool {
        guard documents != nil, depth >= 1, entry == .push, let screen, let segment = screen.segment(at: depth),
              NNSegmentTransition.motion(of: segment, styles: screen.document.styles).tapMotion(wholeScreen: true) == .slide else { return false }
        return NNSegmentTransition.showsOnly(segment, in: screen) || NNSegmentTransition.pushesScreen(segment)
    }

    /// A page swipe must not move the document behind a modal. An app can keep a
    /// fixed dialog mounted (and aria-modal set) while it slides out of the viewport.
    /// Inspect only fixed boxes, using their transformed bounds in the fixed layer.
    private var modalBlocksBackSwipe: Bool {
        guard let document = screen?.document else { return false }
        if document.overlays.hasPresentation || document.routeSheets.hasPresentation || document.topLayer.hasModal { return true }
        let layer = document.fixedView
        return document.positioning.fixed.contains { box in
            guard let el = box.owner, NNAccessibility.isTrue(el.props["aria-modal"]) else { return false }
            let role = el.props["role"]?.string ?? (el.tag == "dialog" ? "dialog" : "")
            guard role == "dialog" || role == "alertdialog" else { return false }
            let view = box.view
            guard !view.isHidden, !view.visibilityHidesOwn, view.alpha > 0.01,
                  view.isDescendant(of: layer) else { return false }
            return !view.convert(view.bounds, to: layer).intersection(layer.bounds).isEmpty
        }
    }

    private var canSwipeBack: Bool {
        // Check the visible entry before either recognizer can consume a drag, cancel a waiting replacement,
        // or pop a UIKit screen underneath an in-place swap.
        guard pages.count > 1, let top, (top.replaces ?? top).swipesBack, transition == nil, swipe == nil else { return false }
        // (an entry below that becomes its URL's full page when shown: only where that page goes in inside what the swipe
        // brings back, which an unfinished swipe parks again under the top entry)
        if let below = pages.dropLast().last, below.lostInterception, fullPageDepth(below) < top.depth { return false }
        return !modalBlocksBackSwipe
    }

    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        if canSwipeBack { dropWaitingReplace() }
        guard canSwipeBack || canSwipeDocument else { return false }
        // a document's entry goes back with UIKit's own swipe (NNDocumentStack), every other one with the router's
        let uikit = documents?.isSwipe(gesture) == true
        if uikit != swipesDocument { return false }
        if uikit, documents?.nav.transitionCoordinator != nil || documents?.running == true { return false }
        // beside a sidebar a swipe starts in the content column (its leading edge or anywhere in it), as in a navigation
        // controller beside one; from the sidebar or the screen's edge none (measured: ipad-split-column-slide.md §2)
        if !uikit, let column = swipeColumn, let pan = gesture as? UIPanGestureRecognizer,
           !column.contains(pan.location(in: view).x - pan.translation(in: view).x) { return false }
        if !(gesture is UIScreenEdgePanGestureRecognizer) {
            guard let pan = gesture as? UIPanGestureRecognizer else { return false }
            let v = pan.velocity(in: view)
            guard v.x > 0 && abs(v.x) > abs(v.y) * 1.5 else { return false }
            // scroll input has no touch for shouldReceive(touch:): the same check at the pointer
            if pan === contentPan, pan.numberOfTouches == 0, !contentSwipeTakes(view.hitTest(pan.location(in: view), with: nil), at: pan.location(in: view)) { return false }
        }
        // a drag the page holds (a lifted card, a dnd-kit sensor: its first touchmove prevented, NNDocumentView.keepsTouch)
        // keeps the touch, as the page's own scroll does not take it (the edge swipe still goes back)
        if gesture === contentPan || documents?.isContentSwipe(gesture) == true, !columnEdgeTouch, let pan = gesture as? UIPanGestureRecognizer,
           pan.numberOfTouches > 0, case let (p, d) = (pan.location(in: view), pan.translation(in: view)),
           case let start = CGPoint(x: p.x - d.x, y: p.y - d.y), let hit = view.hitTest(start, with: nil),
           !NNTouchAction.lets(hit, (vertical: false, dir: -1)) || !contentSwipeTakes(hit, at: start) { return false }
        // a page whose navigate listeners may cancel it: the swipe does not move, the page asks (back() if it lets go);
        // a second recognizer of the same touch does not ask again
        if navigateGuard.swipeBegins(), top?.navigateListeners.isEmpty == false { return false }
        return !guardTraversal(-1, user: true) { [weak self] in self?.back() }
    }

    /// The content swipe leaves horizontal scrollers that can scroll back (a carousel past its start) and controls that
    /// drag (sliders) their touches.
    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        receives(gesture, hit: touch.view, at: touch.location(in: view))
    }

    /// Whether a back swipe takes a touch that began on `hit` at `point` (the router's view). (Without a UITouch: the
    /// DOM suite asks it for UIKit's content pop over a web island, island-pointerup-ios.)
    func receives(_ gesture: UIGestureRecognizer, hit: UIView?, at point: CGPoint) -> Bool {
        if let bar = systemTabBar?.tabBar, hit?.isDescendant(of: bar) == true { return false } // dragging across tabs
        // the tab bar controller's bar and sidebar (outside the screen) keep their touches
        if tabHost != nil, let screen, hit?.isDescendant(of: screen.view) != true { return false }
        if gesture === contentPan { columnEdgeTouch = canSwipeBack && swipeColumn.map { $0.lowerBound > 1 && (0...20).contains(point.x - $0.lowerBound) } == true }
        if gesture === contentPan, columnEdgeTouch { return true }
        // (UIKit's content pop, iOS 26, is an edge pan recognizer's subclass but a swipe from anywhere: these rules are its
        // too, else it took a drag handle's rightward drag: ui-sdk-resizable-native)
        let content = gesture === contentPan || documents?.isContentSwipe(gesture) == true
        guard content || (documents?.isSwipe(gesture) == true && !(gesture is UIScreenEdgePanGestureRecognizer)) else { return true }
        // a box whose touch-action rules out the finger moving right (touch-none, touch-pan-y: a signature pad, a drag
        // handle) keeps the drag, as in Chrome (pointer events to the lift); the edge swipe still goes back
        if let hit, NNTouchAction.pans(from: hit) & 1 == 0 { return false }
        return contentSwipeTakes(hit, at: point)
    }

    /// The content swipe's touch is on the content column's leading edge: the edge swipe there (the screen edge's is under
    /// the sidebar), so it takes the touch over a carousel or a web island too.
    private var columnEdgeTouch = false

    /// Whether the content swipe may start over `hit` (at `point`, in the router's view): not over a horizontal scroller
    /// (at its start too: a strip of cards swiped right or a card dragged in it stays on the page, as iOS 26's content pop
    /// leaves a horizontal scroll view and Safari a horizontal scroller; the edge swipe still goes back), a slider, or
    /// where a web island's page holds the touch.
    func contentSwipeTakes(_ hit: UIView?, at point: CGPoint) -> Bool {
        var v = hit
        while let cur = v, cur !== view {
            // over a web island the same rule as over native boxes, from what its page reports ahead (island.js
            // watchSwipeHolds: touch-action, horizontal scrollers, range inputs, its own touch drags: a map's `touch-none`
            // keeps its drags; a claim the page sends at touchstart came after the swipe had begun under load:
            //). Before, no content swipe started over any web island: a page that is
            // mostly one (Edge's /login) went back only from the screen's first 2-3 pt (edge-appshell-and-island-geometry)
            if let island = cur as? NNWebIslandView {
                if !island.letsSwipe(at: view.convert(point, to: island)) { return false }
                v = cur.superview
                continue
            }
            // (one the finger scrolls sideways: not an `overflow-x: hidden` box, NNScrollLatch.pans; its content size
            // keeps the content's full width, so an app shell's main with a full-bleed child refused every content swipe)
            if let scroll = cur as? UIScrollView, scroll !== screen?.scrollView, scroll.isScrollEnabled,
               scroll.contentSize.width > scroll.bounds.width + 1, NNScrollLatch.pans(scroll, vertical: false) { return false }
            if cur is UISlider || cur is UISwitch { return false }
            v = cur.superview
        }
        return true
    }

    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        other === screen?.scrollView.panGestureRecognizer
    }

    /// A horizontal scroller in the page (a product gallery, a carousel) waits for the edge swipe to fail, as a
    /// navigation controller's content does; not for the content swipe, which does not start over it (contentSwipeTakes).
    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        guard let scroll = other.view as? UIScrollView, other === scroll.panGestureRecognizer, scroll !== screen?.scrollView,
              scroll.contentSize.width > scroll.bounds.width + 1, NNScrollLatch.pans(scroll, vertical: false) else { return false }
        // (UIKit's content pop is an edge pan recognizer's subclass too: a content swipe, else every pager waited for it
        // to fail, ~45 pt of the finger, on every page: twelve-transitions §4)
        let content = gesture === contentPan || documents?.isContentSwipe(gesture) == true
        return (gesture is UIScreenEdgePanGestureRecognizer && !content) || (gesture === contentPan && columnEdgeTouch)
    }

    // MARK: - The Navigation API's navigate event (web/navigation.js, NNNavigateGuard)

    let navigateGuard: NNNavigateGuard = {
        let g = NNNavigateGuard()
        g.send = { args in NNEventLoop.afterEvent { _ = NNIslandsRuntime.shared.engine?.call("__nnNavigate", args) } }
        return g
    }()

    /// A JS `navigate` listener added (to the entry on top) or removed.
    func navigateListen(_ token: Int, on: Bool) {
        if on { top?.navigateListeners.insert(token) } else { for page in allPages { page.navigateListeners.remove(token) } }
    }

    /// A traversal by `delta` from the entry on top (`user`: the UI's, else script's): true when it is held for its
    /// navigate listeners' answer (`go` runs if they let it go), false when it goes on now.
    func guardTraversal(_ delta: Int, user: Bool, url: String? = nil, _ go: @escaping () -> Void) -> Bool {
        // nothing `delta` entries away (history.go(-9), router.back() / forward() at the history's end): HTML's traverse
        // does nothing and fires no navigate event (twin-parity-audit; Android NNNavigator.guardTraversal)
        guard let top, reaches(delta) else { return false }
        return navigateGuard.traversal(listeners: top.navigateListeners, delta: delta, user: user, url: url ?? self.url(at: delta) ?? "", go: go)
    }

    /// The URL of the entry `delta` away, as `traverse` reaches it: the navigate event's destination (HTML; Android
    /// NNNavigator.urlAt). Behind: a page below shows its current entry, then steps through its own; ahead: the top
    /// page's entries, then the pages a back left.
    private func url(at delta: Int) -> String? {
        guard var i = pages.indices.last else { return nil }
        var at = pages[i].documentIndex + delta
        if delta > 0 {
            if at < pages[i].documentEntries.count { return pages[i].documentEntries[at].url }
            at -= pages[i].documentEntries.count
            for ahead in forwardRoutes.reversed() {
                if at < ahead.documents.count { return ahead.documents[at].url }
                at -= ahead.documents.count
            }
            return nil
        }
        while at < 0 {
            i -= 1
            guard i >= 0 else { return nil }
            at += pages[i].documentIndex + 1
        }
        return pages[i].documentEntries[at].url
    }

    func traverseGuarded(_ delta: Int, user: Bool, _ go: @escaping () -> Void) {
        if !guardTraversal(delta, user: user, go) { go() }
    }

    // MARK: - NNNavigator

    func screen(_ screen: NNScreenController, navigate path: String, from link: NNElement) {
        // a download link (`<a download>`, a server <Link download>): the file to the share sheet, as a client Link's
        // (shims/next-link.js; the browser downloads it and stays on the page)
        // (`download={false}` / `{null}`: React renders no attribute, the browser navigates)
        if link.tag == "a", let download = link.props["download"], download != .null, download != .undefined, download != .bool(false) {
            let name = if case .string(let s) = download { s } else { "" }
            let base = bundle?.origin.flatMap { URL(string: top?.url ?? "/", relativeTo: $0) }
            // Only stage files resolved by the bundle. Keep absolute web, blob and data downloads
            // working without a server, and never hand a page-supplied file: URL to the sheet.
            if base == nil, let route = NNBasePath.resolve(path, from: NNBasePath.server(top?.url ?? "/")),
               let doc = bundle?.publicDocument(route),
               let file = NNWebPlatformIOS.stageDownload(doc.data, name: name.isEmpty ? doc.url.lastPathComponent : name) {
                NNWebPlatformIOS.presentShare([file]) { _ in }
            } else if let href = URL(string: path, relativeTo: base)?.absoluteURL,
                      let file = NNWebPlatformIOS.downloadFile(href.absoluteString, name: name) {
                NNWebPlatformIOS.presentShare([file]) { _ in }
            }
            return
        }
        // next/link's and next/form's own element (a server <Link replace scroll={false}>, <Form replace>) says how it
        // navigates; a plain GET form (NNForms.submit) loads a new document, as the browser's form submission, also of
        // the same URL; next/form's is a soft navigation (Next's onFormSubmit: router.push / replace)
        let form = link.tag == "form"
        let own = form ? link : link.closest { $0.tag == "a" }
        // an error page's "Try again" (NNSegments.errorPayload): the page asked anew in place ("busy": on its way)
        if !form, let mark = own?.props[NNSegments.retryAttribute], let page = top, page.source == .error, page.errorShown != nil {
            if mark.string != "busy" { retry(page) }
            return
        }
        let replace = own?.isClientLink == true && own?.props["replace"]?.bool == true, scroll = own?.props["scroll"]?.bool != false
        // glimm's <InterceptLinks> sweeps a link of the app (not `data-glimm-skip`, not one presented as a sheet:
        // data-native-presentation): it navigates from JS (Presentation/NNGlimmBand)
        if !form, own?.props["data-glimm-skip"] == nil, own?.props["data-native-presentation"] == nil,
           let json = try? JSONSerialization.data(withJSONObject: ["href": path, "replace": replace, "scroll": scroll]),
           NNIslandsRuntime.shared.glimmLink(String(decoding: json, as: UTF8.self)) { return }
        // useLinkStatus in the islands inside the link: pending until the navigation ends (NNIslandsRuntime)
        let nav = !form && link.isClientLink ? NNIslandsRuntime.shared.linkNavigation(link, in: screen) : 0 // (next/link's own `a`)
        navigate(path, replace: replace, origin: link,
                 scroll: scroll, document: form && !link.isClientLink, server: true) // (an element's href / action: a server path)
        if nav > 0 { navigationStarted(nav) }
    }

    /// A link came into view, or a press began on it: its route's payload is prefetched (Partial Prefetching, unless
    /// the link says `prefetch={false}`), and on a press the client modules of the page it opens evaluate before the
    /// tap ends, so opening it does not wait for them (release route tables list each page's modules).
    func screen(_ screen: NNScreenController, prefetch path: String, mode: NNLinkPrefetch, pressed: Bool) {
        guard case .route(let route)? = destination(path, from: screen.route, server: true) else { return }
        NNWebIslands.shared.near(route)
        // (not the page shown: Next's cache holds it from the page's own render; a tap on it refreshes the page)
        // (`.off` when the app turned links off: still told to dev's prewarmer)
        if route != screen.route { prefetcher.prefetch(route, kind: prefetchesLinks ? mode : .off, from: top?.nextUrl ?? screen.route, urgent: pressed, viewport: !pressed) }
        if pressed, let modules = bundle?.routeTable?.match(route)?.page.modules { NNIslandsRuntime.shared.prefetch(modules) }
    }

    /// Links prefetch (next-native.config.json `prefetch.links`, default on): off, every link is `prefetch={false}` and a
    /// page's data comes on the tap; `router.prefetch()` still asks (Android NNPrefetch.linksOn).
    var prefetchesLinks: Bool { prefetcher.isEnabled && bundle?.manifest.prefetchesLinks != false }

    func screen(_ screen: NNScreenController, linksInView paths: Set<String>) {
        guard screen === self.screen else { return }
        var routes = Set<String>()
        for path in paths { if case .route(let route)? = destination(path, from: screen.route, server: true) { routes.insert(route) } }
        prefetcher.linksInView(routes)
    }

    /// `router.prefetch(href, options)` from an island: `{kind: "full"}` asks for the per-link prefetch (NNLinkPrefetch(kind:)).
    /// `link`: a web island's next/link in view, none when the app turned links off (`prefetchesLinks`).
    func prefetch(_ href: String, kind: NNLinkPrefetch, from screen: NNScreenController, link: Bool = false) {
        guard case .route(let route)? = destination(href, from: screen.route) else { return }
        NNWebIslands.shared.near(route)
        prefetcher.prefetch(route, kind: link && !prefetchesLinks ? .off : kind == .off ? .auto : kind, from: top?.nextUrl ?? screen.route, urgent: true)
    }

    /// Next's currentBfCacheVersion: what a page showed before the last invalidation is not shown again by forward()
    /// (NNPage.heldPayload), also when the page is left after it (marked stale or refreshing, its answer not there yet).
    private(set) var heldVersion = 0
    /// Server Actions that revalidate and router.refresh() make every prefetched payload stale (as in Next's router);
    /// `keepRouteTrees`: router.refresh() (NNPrefetcher.invalidate). The payloads forward() would show again go too (every
    /// tab's): Next evicts its back/forward cache there (invalidateBfCache in refresh-reducer and server-action-reducer;
    /// readFromBFCache reads the current version only), so forward() asks again. Android: NNNavigator.dropHeld.
    func invalidatePrefetches(keepRouteTrees: Bool = false) {
        prefetcher.invalidate(keepRouteTrees: keepRouteTrees)
        heldVersion &+= 1
        let unheld = { (ahead: [NNTabs.Forward]) in ahead.map { var item = $0; item.held = nil; return item } }
        forwardRoutes = unheld(forwardRoutes)
        if let tabs { for (key, stack) in tabs.stacks { tabs.stacks[key]?.forward = unheld(stack.forward) } }
    }

    func screen(_ screen: NNScreenController, open url: URL) -> Bool {
        if blockedNavigation(url.absoluteString) { return true }
        guard let origin = bundle?.origin, Self.sameOrigin(url, origin) else { return NNAuthSheet.open(url, router: self) }
        navigate(url.absoluteString)
        return true
    }

    /// `redirect()` in the top entry's payload: replace the entry with the target (Next's default), or for a push
    /// redirect let the target take its place as a pushed entry (the redirecting page showed nothing: going back skips it).
    /// (A Server Action's push redirect is a navigation: NNServerActions.)
    func screen(_ screen: NNScreenController, redirect url: String, push: Bool) {
        guard let page = top else { return }
        redirected(page, to: url, push: push, shown: page.isMounted && page.hadContent)
    }

    /// `shown`: the page showed content of its own before the payload that redirects: another page in its place slides in.
    private func redirected(_ page: NNPage, to url: String, push: Bool, shown: Bool) {
        if blockedNavigation(url) { return }
        finishTransition()
        switch destination(url, from: page.route) {
        case .route(let route)? where page.isMounted && route != page.route: replaceTop(page, with: route, origin: nil, answer: !shown)
        case .route(let route)?: replace(page, with: route, entry: push && pages.count > 1 ? .push : nil)
        case .external(let url)?: openExternal(url)
        case nil: break
        }
    }

    /// The first `redirect()` of `nodes`, as the renderer finds it (NNTreeRenderer).
    static func redirect(in nodes: [NNNode]) -> (url: String, push: Bool)? {
        for node in nodes {
            switch node {
            case .redirect(let url, let mode, _): return (url, mode == "push")
            case .element(_, _, _, let children), .client(_, _, _, let children), .suspense(_, let children):
                if let found = redirect(in: children) { return found }
            default: break
            }
        }
        return nil
    }

    /// The page below the top whose payload redirects (a tab's first page under a deep link's page) loads again when it
    /// is shown again, and its redirect then replaces it, as the browser runs a page's redirect only while it shows it.
    func screen(_ screen: NNScreenController, redirectLater route: String) {
        allPages.last { $0.route == route && $0 !== top }?.isStale = true
    }

    /// An HTTP redirect answered a page's request (next.config redirects, proxy): show its target in the page's place.
    private func follow(_ location: String, from page: NNPage) {
        let target = Self.withoutRSCQuery(location)
        switch destination(target, from: page.route, server: true) {
        case .route(let route)? where route == page.route:
            // the same route in another form (a trailing slash): fetch it from the URL as sent, once
            guard let url = URL(string: target, relativeTo: bundle?.origin), case let path = NNBasePath.route(of: url) ?? route, path != page.requestPath else {
                if page.awaitsPayload { showError(page, "\(page.route) redirects to itself (\(location)).", retry: false) }
                return
            }
            page.requestPath = path
            refresh(page)
        case .route(let route)? where page === top && pages.count >= 2 && pages[pages.count - 2].route == route && poppable(page):
            // to the page below (a proxy sending a signed-out user back to the page they came from): the fetch follows the
            // redirect to the URL shown and Next's HistoryUpdater replaces that entry (NAV-1): no entry of its own, the
            // page below stays as it was (Chrome: the same render) (Android NNNavigator.returnsBelow)
            finishTransition()
            pop(page, keep: false, forward: false)
        case .route(let route)?:
            if page === top { replace(page, with: route) }
        case .external(let url)?:
            leave(page, note: "Opened \(url.absoluteString) in the browser.") { openExternal(url) }
        case nil: break
        }
    }

    /// The navigation's entry on top shows nothing of its own yet and is not a tab's first page (nor the launch's):
    /// an answer that is no page of its own takes it away (`leave`, `follow`).
    private func poppable(_ page: NNPage) -> Bool {
        page.awaitsPayload && page === top && pages.count > (tabs?.outer ?? 0) + 1
    }

    private static func showPublicDocument(_ doc: (data: Data, contentType: String, url: URL)) {
        if let response = HTTPURLResponse(url: doc.url, statusCode: 200, httpVersion: nil,
                                          headerFields: ["Content-Type": doc.contentType]) {
            NNFormResponseSheet.show(doc.data, response: response, url: doc.url)
        } else {
            NNFormResponseSheet.show(doc.data, type: doc.contentType.split(separator: ";").first.map(String.init),
                                     encoding: "utf-8", url: doc.url)
        }
    }

    /// A navigation answered by something that is no page of the app (a document of the app's server: `.document`; a
    /// redirect to another origin): Next's client loads it as a new document. The entry the navigation pushed, while it
    /// shows nothing of its own, goes (Back from that document returns to the page before), then `open` shows the
    /// document; an entry that cannot go (the launch's) says `note` instead (Android NNNavigator.leave).
    private func leave(_ page: NNPage, note: String, open: () -> Void) {
        if poppable(page) {
            finishTransition()
            pop(page, keep: false, forward: false)
        } else if page.awaitsPayload {
            showError(page, note, retry: false)
        }
        open()
    }

    /// The fragment of `href` as written (after the first `#`; "" for a bare `#`), nil when it has none.
    static func hash(_ href: String) -> String? {
        href.firstIndex(of: "#").map { String(href[href.index(after: $0)...]) }
    }

    /// `href` without its `#fragment`.
    static func withoutHash(_ href: String) -> String { href.firstIndex(of: "#").map { String(href[..<$0]) } ?? href }

    /// A fragment percent-decoded, as an element id.
    static func decoded(_ hash: String) -> String { hash.removingPercentEncoding ?? hash }

    /// A fragment navigation (a browser's same-document one, Next's layout router after a navigation with a hash): HTML's
    /// indicated part of the document, the element whose id is `fragment` (else the first named so), scrolls to the top
    /// of the page (its scroll-margin, the container's `scroll-behavior`); "" and "top" are the top of the document.
    /// `target`: that element becomes `:target` (none for a fragment that names nothing). False when the shown page has
    /// no such element (yet).
    @discardableResult
    func scrollToFragment(_ fragment: String, target: Bool = true) -> Bool {
        guard let screen else { return false }
        // (a server list's row not built yet has no element: the list builds it, virtual-lists-on-demand)
        let el = Self.element(fragment, in: screen.document.root) ?? (fragment.isEmpty ? nil : screen.document.revealServerRow(withID: fragment))
        if target { screen.document.setTarget(el) }
        guard el != nil || fragment.isEmpty || fragment.lowercased() == "top" else { return false }
        screen.document.anchoring.didNavigateToFragment()
        if let el { NNFormsBridge.scrollIntoView(el, in: screen.document) }
        else { scrollToTop(animated: NNFormsBridge.scrollsSmoothly(screen.document.root)) }
        return true
    }

    /// `:target` on the element `fragment` names now (NNPage.targetUntilLive).
    func retarget(_ fragment: String) {
        guard let screen else { return }
        screen.document.setTarget(Self.element(fragment, in: screen.document.root))
    }

    // MARK: - Same-document entries

    /// What a same-document navigation does besides its history entry.
    enum SameDocument {
        /// A fragment link, `location.hash`: the scroll to the fragment, `:target`, popstate then hashchange (Chrome).
        case link
        /// Next's router (`router.push('#x')`, next/link): its pushState and its scroll to the fragment; no events, and
        /// `:target` stays.
        case next
        /// `history.pushState` / `replaceState`: the URL only.
        case state
    }

    /// A same-document entry of `object` (an NNPage) was added, replaced or shown again: userInfo `op` ("push" |
    /// "replace" | "traverse") and `events` (popstate + hashchange), for web/location.js (JS/Web).
    static let didChangeDocument = Notification.Name("NNRouterDidChangeDocument")

    /// A same-document navigation of the top entry to `url` (its route with `#fragment`, or pushState's URL): a history
    /// entry carrying the scroll position it leaves (a link to the URL shown replaces it, as Chrome does), then what
    /// `kind` does. `notify`: JS hears it (location.js already changed its own history for the ones it made). `scroll:
    /// false` (next/link's `scroll={false}`, `router.push(…, {scroll: false})`): no scroll to the fragment (Next applies
    /// the hash scroll only when the navigation should scroll).
    func sameDocument(_ url: String, kind: SameDocument, replace: Bool = false, notify: Bool = true, scroll: Bool = true) {
        guard let top, let screen else { return }
        finishTransition()
        top.fragment = nil
        top.targetUntilLive = nil
        if kind == .state { actionVersion &+= 1 }
        let replace = replace || (kind == .link && url == top.url)
        top.documentEntries[top.documentIndex].scroll = screen.scrollView.contentOffset
        if replace { top.documentEntries[top.documentIndex].url = url }
        else {
            top.dropForwardDocumentEntries()
            top.documentEntries.append(.init(url: url, scroll: nil))
            top.documentIndex += 1
            forwardRoutes = []
        }
        if kind != .state, scroll, let hash = Self.hash(url) { scrollToFragment(Self.decoded(hash), target: kind == .link) }
        if notify { NotificationCenter.default.post(name: Self.didChangeDocument, object: top, userInfo: ["op": replace ? "replace" : "push", "events": kind == .link]) }
    }

    /// Back (-1) or forward (1) between the top entry's same-document entries: that entry's URL and scroll position, the
    /// `:target` of its fragment, popstate + hashchange; no new screen, no fetch. False when `delta` leaves them.
    @discardableResult
    func traverseDocument(_ delta: Int) -> Bool {
        guard let top, let screen, documentSwipe == nil, top.documentEntries.indices.contains(top.documentIndex + delta) else { return false }
        finishTransition()
        top.documentEntries[top.documentIndex].scroll = screen.scrollView.contentOffset
        top.documentIndex += delta
        restoreScroll(top.documentEntries[top.documentIndex].scroll)
        documentShown(top)
        return true
    }

    private func documentShown(_ page: NNPage) {
        actionVersion &+= 1
        guard let screen else { return }
        page.fragment = nil
        page.targetUntilLive = nil
        screen.document.setTarget(Self.hash(page.url).flatMap { Self.element(Self.decoded($0), in: screen.document.root) })
        NotificationCenter.default.post(name: Self.didChangeDocument, object: page, userInfo: ["op": "traverse", "events": !passing])
    }

    /// The back swipe over a same-document entry (Safari's: one step per entry): a snapshot of the page as it is slides
    /// away with the finger over the page at the previous entry's scroll position; a cancelled swipe scrolls back.
    private var documentSwipe: (page: NNPage, shot: UIView, left: CGPoint)?

    private var canSwipeDocument: Bool {
        guard let top, top.documentIndex > 0, transition == nil, swipe == nil, documentSwipe == nil else { return false }
        return !modalBlocksBackSwipe
    }

    private func documentSwipeBegan(_ page: NNPage) {
        guard let screen, let host = screen.view.superview, let shot = screen.view.snapshotView(afterScreenUpdates: false) else { return }
        shot.frame = screen.view.frame
        shot.layer.shadowOpacity = 0.15
        shot.layer.shadowRadius = 8
        host.insertSubview(shot, aboveSubview: screen.view)
        documentSwipe = (page, shot, screen.scrollView.contentOffset)
        restoreScroll(page.documentEntries[page.documentIndex - 1].scroll)
        screen.scrollView.panGestureRecognizer.isEnabled = false // the swipe owns the touch
        screen.scrollView.panGestureRecognizer.isEnabled = true
    }

    private func documentSwipeEnded(velocity: CGFloat) {
        guard let (page, shot, left) = documentSwipe else { return }
        let fraction = shot.transform.tx / max(view.bounds.width, 1)
        let complete = velocity > 300 || (fraction > 0.5 && velocity > -300)
        UIView.animate(withDuration: 0.25, delay: 0, options: [.curveEaseOut, .beginFromCurrentState]) {
            shot.transform = complete ? CGAffineTransform(translationX: self.view.bounds.width, y: 0) : .identity
        } completion: { [weak self] _ in
            shot.removeFromSuperview()
            guard let self else { return }
            self.documentSwipe = nil
            guard self.top === page, page.documentIndex > 0 else { return }
            if complete {
                page.documentEntries[page.documentIndex].scroll = left
                page.documentIndex -= 1
                self.documentShown(page)
            } else {
                self.restoreScroll(left)
            }
        }
    }

    private static func element(_ id: String, in root: NNElement?) -> NNElement? {
        guard let root else { return nil }
        var named: NNElement?
        var stack = [root]
        while let el = stack.popLast() {
            if el.props["id"]?.string == id { return el }
            if named == nil, el.props["name"]?.string == id { named = el }
            stack.append(contentsOf: el.children.reversed().filter { !$0.isText })
        }
        return named
    }

    /// `href` resolved against the current route → `/path[?query]` (no fragment), nil for other origins.
    static func route(_ href: String, from current: String) -> String? { NNBasePath.resolve(href, from: current) }

    static func isSameOrigin(_ a: URL, _ b: URL) -> Bool { sameOrigin(a, b) }

    private static func sameOrigin(_ a: URL, _ b: URL) -> Bool {
        let port = { (u: URL) in u.port ?? (u.scheme == "https" ? 443 : 80) }
        return a.scheme?.lowercased() == b.scheme?.lowercased() && a.host?.lowercased() == b.host?.lowercased() && port(a) == port(b)
    }

    /// A redirect `Location` of an RSC request keeps Next's `_rsc` cache-busting param: drop it.
    static func withoutRSCQuery(_ location: String) -> String {
        guard var c = URLComponents(string: location), let items = c.queryItems else { return location }
        let kept = items.filter { $0.name != "_rsc" }
        c.queryItems = kept.isEmpty ? nil : kept
        return c.string ?? location
    }

    // MARK: - Payloads

    /// Shows what is available instantly (prefetched payload, prerendered payload or static shell, 404 page, loading
    /// state, dev cache), then fetches the live payload, unless what shows is complete: a prefetch with the complete
    /// page (the browser's router makes no request then either), or a bundled prerender whose content at the entry's
    /// depth has no hole (only the deployment's build id is checked: OTA).
    /// `beforeShowing` runs right before the first payload changes the document (after the navigation's request went out).
    func load(_ page: NNPage, beforeShowing: ((NNRoutePayload?) -> Void)? = nil) {
        guard let bundle, screen != nil else { return page.showLoading() } // dev: the bundle is still downloading
        if let handed = handedPayload, page.payload == nil {
            handedPayload = nil
            if handed.route == page.route, page.interception == nil {
                beforeShowing?(handed.payload)
                // (as a visit: the content at its depth; after an action that revalidated, the whole route: `render`)
                return page.show(handed.payload, bytes: handed.bytes, source: .live, scope: page.refreshesAll ? .route : .segment)
            }
        }
        let from = page.referringNextUrl ?? pages.dropLast().last?.nextUrl ?? "/"
        let depth = page.depth, slot = page.slot
        var instant: (payload: NNRoutePayload, bytes: FlightPayloadBytes?, source: NNPage.Source)?
        var prefetched = false // (instant: a prefetch of the URL, whose segments the request need not ask for again)
        // (a hard navigation, a deep link: a new document on the web, no `Next-Url`; a prefetch from `from` may be the
        // interception route's)
        // (nor a full page an interception rule would catch from `from`: a forward to a deep link's full page)
        let keyed = !page.isHard && (page.interception != nil || bundle.routeTable?.intercept(page.route, nextUrl: from) == nil)
        // forward(): what the entry showed (Next's back/forward cache, read at any age): no request
        if let ahead = forwarding, ahead.route == page.route, let held = ahead.held, page.payload == nil, keyed, page.interception == nil,
           NNClientCache.traversalServes(held.payload, depth: depth, slot: slot) {
            forwarding?.held = nil
            beforeShowing?(held.payload)
            return page.show(held.payload, bytes: held.bytes, source: .visited)
        }
        // a page a navigation loaded within its dynamic stale time (Next's BFCache, NNClientCache): no request
        if page.payload == nil, keyed, page.interception == nil, let visit = prefetcher.visits.visit(page.requestPath ?? page.route, now: NNClientCache.now(CACurrentMediaTime())),
           visit.depth <= depth, depth == 0 || NNSegments.content(visit.payload, depth: depth, slot: slot) != nil,
           page.completes(visit.payload, source: .visited) {
            beforeShowing?(visit.payload)
            page.show(visit.payload, bytes: visit.bytes, source: .visited)
            return
        }
        if page.payload == nil, keyed, let entry = prefetcher.ready(page.route, from: from), entry.depth <= depth, let payload = entry.payload {
            if entry.source == .prefetch, !payload.needsHead, entry.isComplete || (depth > 0 && Self.isComplete(payload, depth: depth, slot: slot)) {
                beforeShowing?(payload)
                page.show(payload, bytes: entry.bytes, source: entry.source)
                dev?.router(self, didShowPrefetched: payload, for: page.route)
                return
            }
            instant = (payload, entry.bytes, entry.source)
            prefetched = true
        } else if page.payload == nil {
            instant = instantPayload(page.route, bundle: bundle, interception: page.interception) // also what a prefetch found in the bundle
        }
        // nothing else: the loading state of another URL of the path (another query) a prefetch holds, its layouts this
        // URL's (Next reuses a same-path entry's segments: search params aliasing; Android NNNavigator.load)
        if instant == nil, page.payload == nil, keyed, page.interception == nil, bundle.origin != nil,
           let depth = bundle.routeTable?.match(page.route)?.page.loading, let other = prefetcher.samePath(page.route, from: from),
           let payload = NNSegments.loadingState(other, depth: depth) {
            instant = (payload, nil, .loading)
        }
        // nor that: the loading state another URL of the route showed (no layout down to its loading.tsx reads params:
        // `sharedLoading`), at once, as a link's prefetch shows it, not the spinner (Android NNNavigator.loadingState)
        if instant == nil, page.payload == nil, keyed, page.interception == nil, bundle.origin != nil,
           let match = bundle.routeTable?.match(page.route), match.page.sharedLoading != nil,
           let payload = prefetcher.visits.loadingState(match.page.page, deployment: bundle.key) {
            instant = (payload, nil, .loading)
        }
        // another URL of the page shown (`inPlace`): what shows stays until the answer, as Next's transition keeps it (the
        // page segment's React key has no search params), not the route's loading state, fallback shell or a link's
        // partial prefetch (a complete one showed above; Android NNNavigator.load `keepShown`)
        if page.inPlace, instant?.source == .loading || instant?.source == .prefetch { instant = nil }
        let navigation = !page.isMounted && !page.refreshesAll && bundle.routeTable?.match(page.route) != nil
        // a full prefetch of the URL whose response is not streaming yet (`<Link prefetch>`): its answer is the page's, no
        // request of its own (Next's navigation waits for the pending entry); one that fails or has holes is completed by
        // the page's request, and once its response streams the page requests its own as for any URL (Next renders the
        // prefetch's stream; a wait for the whole of it hid the loading state: app-router-conformance-18-fix; Android
        // NNNavigator.awaitFull)
        if page.payload == nil, instant == nil, keyed, !page.inPlace, page.interception == nil,
           prefetcher.whenReady(page.route, from: from, full: true, { [weak self, weak page] entry in
               guard let self, let page, page.awaitsPayload else { return }
               guard let payload = entry.payload, !entry.isLoading, entry.depth <= depth else { return self.refresh(page, navigation: navigation) }
               if !entry.isComplete { self.refresh(page, showing: true, navigation: navigation) }
               beforeShowing?(payload)
               page.show(payload, bytes: entry.bytes, source: entry.source)
           }) {
            return streamsLoadingState(page) ? () : page.showLoading()
        }
        if page.payload == nil, instant == nil, keyed, !page.inPlace {
            // a prefetch still running: its shell shows if it arrives before the live payload's first rows
            _ = prefetcher.whenReady(page.route, from: from) { [weak page] entry in
                // (never over an error page: only an answer replaces it)
                guard let page, page.payload == nil || page.source == .loading, entry.depth <= depth, let payload = entry.payload,
                      page.payload.map({ Self.pendingCount($0, depth: depth, slot: slot) > Self.pendingCount(payload, depth: depth, slot: slot) }) ?? true
                else { return }
                page.show(payload, bytes: entry.bytes, source: .loading, rows: true)
            }
        }
        if let payload = instant?.payload, NNSegments.content(payload, depth: depth, slot: slot) == nil {
            instant = nil // a segment-only payload of another segment: nothing for this one
        }
        // (no page matches: the whole route, no router state tree of a page it is not)
        guard let instant else { return refresh(page, navigation: navigation) }
        if instant.source == .embedded,
           depth > 0 ? Self.isComplete(instant.payload, depth: depth, slot: slot) : isCompleteBundled(page.route, bundle: bundle) {
            beforeShowing?(instant.payload)
            page.show(instant.payload, bytes: instant.bytes, source: instant.source)
            return revalidateBundled(page, complete: true)
        }
        // A retained subtree includes the dynamic data of its previous visit. Once
        // the cached stage expires, mounting a partial bundle over that subtree
        // would reveal the old data until the answer arrives (see mount).
        if !prefetched, !page.isGesture, !page.isMounted, !page.isHard, pages.count > 1, keepable(page),
           bundle.manifest.cacheComponents == true, prefetcher.isEnabled,
           keptPages.isKept(NNBackForwardCache<NNKeptPage>.key(page.route)) {
            return refresh(page, navigation: navigation)
        }
        // A prefetch or what a navigation cached whose page holds a hole outside every Suspense boundary: React commits
        // nothing of such a tree (Next renders the navigation in a transition, layout-router.js `use(rsc)` suspends), what
        // shows stays until the answer (NNPage.heldMount; Android NNNavigator.load). So for the bundle's shell a segment
        // navigation would show (`depth` > 0): a `[locale]` whose layout is dynamic showed a blank page until the
        // answer (racketshop C-194)
        if prefetched || depth > 0, !page.isGesture, !page.isMounted, let content = NNSegments.content(instant.payload, depth: depth, slot: slot),
           Self.hasPendingOutsideSuspense(content) {
            return refresh(page, navigation: navigation, base: prefetched ? (instant.payload, depth) : nil)
        }
        // The request goes out first, then the instant payload renders for the navigation's first frame: the holes are
        // on their way while it renders. A gesture's page asks for nothing (Next's FreshnessPolicy.Gesture): the
        // gesture's router.push of its URL does.
        if !page.isGesture {
            refresh(page, showing: true, navigation: !page.isMounted && !page.refreshesAll, base: prefetched ? (instant.payload, depth) : nil)
        }
        beforeShowing?(instant.payload)
        page.show(instant.payload, bytes: instant.bytes, source: instant.source)
    }

    /// Whether the first rows of a navigation's answer show a loading.tsx (the route's deepest one, `loading`, wraps the
    /// segment the entry swaps in or one above it): no generic spinner meanwhile, what shows stays until they arrive, as
    /// Chrome keeps the page a push leaves (the spinner, after its delay, only for a route without such a boundary, a
    /// launch or a deep link; Android shows none).
    private func streamsLoadingState(_ page: NNPage) -> Bool {
        guard page.depth > 0, !page.isHard, page.interception == nil,
              let loading = bundle?.routeTable?.match(page.route)?.page.loading else { return false }
        return loading >= page.depth - 1
    }

    /// A page `route` showed from the server: its loading state (cut at the route's `sharedLoading`) is the one every other
    /// URL of the route shows at once (NNClientCache.keepLoadingState; Android NNNavigator.visited).
    private func keepLoadingState(_ route: String, _ payload: NNRoutePayload, bundle: NNBundle) {
        guard let match = bundle.routeTable?.match(route), let depth = match.page.sharedLoading,
              let cut = NNSegments.loadingState(payload, depth: depth) else { return }
        prefetcher.visits.keepLoadingState(match.page.page, cut, deployment: bundle.key)
    }

    /// Whether what `payload` shows at `depth` is complete: no pending row (a static shell's holes are pending rows),
    /// not an ISR fallback shell.
    static func isComplete(_ payload: NNRoutePayload, depth: Int, slot: String = "children") -> Bool {
        guard !payload.isFallback, let content = NNSegments.content(payload, depth: depth, slot: slot) else { return false }
        return NNSegments.pendingCount(content) == 0
    }

    /// Whether the bundle has `route`'s complete prerender (Next's `#` marker: no dynamic holes, no fallback shell).
    private func isCompleteBundled(_ route: String, bundle: NNBundle) -> Bool {
        guard bundle.manifest.buildId != nil,
              let bytes = bundle.payload(route: bundle.routeTable?.match(route)?.path ?? route) else { return false }
        return bytes.read(0..<min(1, bytes.count)) == [UInt8(ascii: "#")]
    }

    /// OTA for a page shown from the bundle's complete prerender, or from the stored initial shell of the deployment the
    /// app runs when it has no hole (release, with a server; a shell with holes is completed like the bundle's: `refresh`,
    /// SPEC §15): the server would send the same bytes unless another deployment answers,
    /// so the deployment that answers this app's requests decides (SPEC §15: the pinned one, else the route tree's key, a
    /// few hundred bytes or the one checked within the static stale time), and only another deployment downloads the
    /// page (a stress route is megabytes). When the app runs that deployment, the page is refetched from it; when it does
    /// not (a host without pinning moved on), the page stays as it is and NNDeployments adopts that deployment at a safe
    /// point (its payload's Flight ids are another build's). Offline nothing is downloaded either; a server whose answer
    /// has no key gets the full request, as before. `revalidations` counts the outcomes (agent tree, measurements).
    /// `complete`: the caller found the content complete at the page's depth (a static shell's holes may all be in the
    /// layouts, which the navigation keeps).
    func revalidateBundled(_ page: NNPage, complete: Bool? = nil) {
        let stored = page.source == .cache // release: a deployment's initial shell (NNAppShell.instantPayload)
        let shown = stored ? bundle?.key : bundle?.embeddedKey // the deployment that rendered what shows
        guard dev == nil, let bundle, bundle.origin != nil, let ours = shown else { return refresh(page) }
        // At launch we already decoded the page. A complete prerender without Cache Components
        // has no '#' marker (Android completeLive). Partial shells still need a live request.
        let ready = complete ?? page.payload.map { payload in
            if stored { return Self.isComplete(payload, depth: page.depth) }
            return bundle.manifest.buildId != nil && payload.isComplete && payload.isPartial != true && !payload.isFallback
        } ?? false
        guard ready else { return refresh(page) }
        NNDeployments.shared.answering(route: page.route) { [weak self, weak page] check in
            guard let self, let page else { return }
            switch check {
            case .build(ours) where bundle.routeTable?.match(page.route)?.page.revalidate == true
                || bundle.routeTable?.serverDecides(NNBasePath.server(NNRouteTable.split(page.route).path), unknown: false) == true
                || (complete == nil && bundle.bypassesPrerender(page.route)):
                // the same deployment can render it anew (ISR, revalidatePath, draft mode), or answers the URL per request
                // (a proxy, also where a rewrite it once made names another page): the server's page, as a browser's
                // document request would get it
                self.revalidations["same build, refetched", default: 0] += 1
                self.refresh(page)
            case .build(ours):
                self.revalidations["same build", default: 0] += 1
            case .unreachable:
                self.revalidations["unreachable", default: 0] += 1
            case .build(let theirs) where theirs == self.bundle?.key:
                self.revalidations["new build", default: 0] += 1
                NSLog("next-native: %@: the app runs deployment %@ (the page shown is %@'s): loading the page", NNRouteFetch.logged(page.route), theirs, ours)
                self.refresh(page)
            case .build(let theirs):
                self.revalidations["other deployment", default: 0] += 1
                NSLog("next-native: %@: the server runs deployment %@, the app %@: kept until the app adopts it", NNRouteFetch.logged(page.route), theirs, self.bundle?.key ?? "?")
            case .unknown:
                self.revalidations["no build id", default: 0] += 1
                self.refresh(page)
            }
        }
    }

    /// What `route` shows before the server answers: the stored shell of an adopted deployment's initial
    /// route, the prerendered payload, the app's 404 page (no route matches, or params a `dynamicParams = false` route
    /// did not prerender), or the route's loading state. A modal route's (`interception`): the interception route's
    /// prerender (`/(.)photos/1`) or its fallback shell.
    private func instantPayload(_ route: String, bundle: NNBundle, interception: NNRouteTable.Interception? = nil)
        -> (payload: NNRoutePayload, bytes: FlightPayloadBytes?, source: NNPage.Source)? {
        // prerendered payloads have the Flight ids of the deployment that built them (SPEC §15)
        let parse = { (bytes: FlightPayloadBytes) in try? Flight.parse(bytes, moduleMap: bundle.payloadMap) }
        if let interception {
            if let bytes = bundle.payload(route: interception.destination), let payload = parse(bytes) { return (payload, bytes, .embedded) }
            if let bytes = bundle.payload(route: interception.page), let payload = parse(bytes) { return (payload, nil, .loading) }
            return nil
        }
        if let data = NNDeployments.initialPayload(route: route, bundle: bundle), let payload = try? Flight.parse(FlightDataBytes(data), moduleMap: bundle.moduleMap) {
            return (payload, FlightDataBytes(data), .cache) // a deployment adopted over the air: its initial route's shell
        }
        let match = bundle.routeTable?.match(route)
        if let bytes = bundle.payload(route: match?.path ?? route), let payload = parse(bytes) { return (payload, bytes, .embedded) }
        // (a path no page matches: the server's answer, with a server: a route handler, a public or metadata file, a
        // path the app's proxy answers or rewrites; its 404 page otherwise, except bundled public/ documents offline)
        if bundle.routeTable != nil, match == nil && bundle.origin == nil || match?.page.dynamicParams == false,
           !(bundle.origin == nil && bundle.publicDocumentURL(NNBasePath.server(route)) != nil),
           let bytes = bundle.payload(route: "/_not-found"), let payload = parse(bytes) {
            return (payload, bytes, .embedded)
        }
        // Cache Components: the route's fallback shell (its App Shell for params that were not prerendered)
        if let page = match?.page.page, page != match?.path, let bytes = bundle.payload(route: page), let payload = parse(bytes) {
            return (payload, nil, .loading)
        }
        if bundle.origin != nil, let state = match?.page.loadingState, let bytes = bundle.payload(route: state.from),
           let payload = try? Flight.parseLoadingState(bytes, moduleMap: bundle.payloadMap, depth: state.depth) {
            return (payload, nil, .loading)
        }
        return nil
    }

    /// Fetches the page's payload from `bundle.origin` and re-renders it if it changed; a page with nothing or only a
    /// loading state shows the rows as they stream in. `navigation`: the first request of a navigation, which sends the
    /// router state tree (the server renders the entry's segment and below only); otherwise (refresh, Server Actions,
    /// dev reloads, a new build) the whole route. Release (SPEC §15.1): a payload another deployment rendered is never
    /// shown, nor any part of it; the page keeps what it shows and that deployment is adopted first (`NNDeployments.
    /// answered`: then the page loads again from it), else the page without content shows an error. A payload that
    /// passes that check and still references client components missing from the bundle (version skew, SPEC §4.1: a host
    /// without deployment ids whose builds share a build id) never replaces content that is already shown and whose
    /// client components the bundle has; otherwise it shows without them (`render` says so).
    /// `location.reload()` and a hard navigation to the URL shown: the page as a new document, as a browser reloads it
    /// (Next's default global error's Reload, a reload after a soft navigation): the whole route fetched again and
    /// rendered from the root, its parallel slots showing what this URL matches (their defaults, not what earlier soft
    /// navigations left there), client components mounted afresh, the history as it is. Android: NNNavigator.reload.
    func reload(_ page: NNPage) {
        guard page === top, !page.isModal else { return refresh(page) }
        page.isHard = true
        page.keepsSlotsOf = nil
        page.reloads = true
        prefetcher.invalidate() // a new document: none of the old one's prefetches (runtime ones read its cookies)
        refresh(page)
    }

    /// What a request for the page segments only lays its answer over: the complete payload shown, from the page's
    /// depth (a link to the URL shown or to the page right below: Next's router asks from the page, the layouts stay);
    /// nil: the whole route (Android NNNavigator.refresh `pageOnly`).
    private func pageOnlyBase(_ page: NNPage) -> (payload: NNRoutePayload, from: Int)? {
        guard let shown = page.payload, !page.awaitsPayload, page.interception == nil, !page.isModal,
              let n = page.segments?.segments.count, NNSegments.laysPage(shown, depth: n) else { return nil }
        return (shown, n)
    }

    /// What a navigation to a page only a slot has (`NNSegmentPath.slotRequest`) is laid over: the page left, whole, with
    /// the same host layout and no other slot beside that one (a request tree that leaves one out renders it too).
    private func slotBase(_ page: NNPage, _ bundle: NNBundle) -> (payload: NNRoutePayload, depth: Int, slot: String, tree: String)? {
        guard let left = page.keepsSlotsOf, left.isComplete, let request = NNSegmentPath.slotRequest(page.route, table: bundle.routeTable),
              page.depth < request.depth, let segments = page.segments?.segments,
              NNSegments.path(of: left.tree).prefix(request.depth - 1).elementsEqual(segments.prefix(request.depth - 1)) else { return nil }
        let slots = NNSegments.slots(in: left.tree).filter { $0.depth == request.depth }
        guard !slots.isEmpty, slots.allSatisfy({ $0.slot == request.slot }) else { return nil }
        return (left, request.depth, request.slot, request.tree)
    }

    /// `done`: once the answer shows, or the request ended without one (a pull-to-refresh's spinner, SPEC §10.10).
    /// `base`: what the navigation shows at once (a prefetch, the page shown) with the depth its request may start at:
    /// the request asks from the first segment `base` lacks (NNSegments.refetchDepth), and its answer is laid over
    /// `base` (Next's router asks only for what its cache lacks). Android NNNavigator.fetch.
    func refresh(_ page: NNPage, showing: Bool = false, navigation: Bool = false, base: (payload: NNRoutePayload, from: Int)? = nil,
                 done: (() -> Void)? = nil) {
        guard let bundle, let origin = bundle.origin else {
            if page.payload == nil, !showing {
                if let doc = bundle?.publicDocument(NNBasePath.server(page.route)) {
                    DispatchQueue.main.async { [weak self, weak page] in
                        guard let self, let page else { return }
                        self.leave(page, note: "\(page.route) is a document, not a page: shown in a sheet.") {
                            Self.showPublicDocument(doc)
                        }
                    }
                } else {
                    showError(page, "It is not in this app's bundle, and the app has no server (serverUrl) to load it from.", retry: false)
                }
            }
            done?()
            return
        }
        if page.payload == nil, !showing, !page.inPlace, page.heldMount == nil, !streamsLoadingState(page) { page.showLoading() }
        let key = ObjectIdentifier(page)
        let generation = (fetchGeneration[key] ?? 0) + 1
        fetchGeneration[key] = generation
        let isCurrent = { [weak self] in self?.fetchGeneration[key] == generation }
        let hmr = dev != nil
        let depth = page.depth, slot = page.slot
        let requestedAt = NNClientCache.now(CACurrentMediaTime())
        // (where the request starts: the swapped segment, or the first one `base` lacks; `lay` puts its answer over `base`)
        let segments = page.segments.flatMap { $0.segments.count >= max(depth, base?.from ?? 0) ? $0 : nil }
        var start = base?.from ?? depth
        if navigation, slot == "children", let base, let segments,
           let r = NNSegments.refetchDepth(base.payload, from: start, page: segments.segments.count) { start = r }
        // a page only a slot has: from that slot's segment, laid over the page left (Next's request tree has the slot's
        // keys; only where the host layout's one other slot is that one, the rest of the page left stays as it is)
        let slotBase = navigation && !page.isHard && page.interception == nil && screen?.filledSlots().isEmpty != false
            ? slotBase(page, bundle) : nil
        // (nil: an answer that does not start there, a proxy's rewrite to other segments: the page asks again without `base`)
        let headOnly = navigation && slotBase == nil && slot == "children" && page.interception == nil && base?.payload.needsHead == true
        let lay = { (answer: NNRoutePayload) -> NNRoutePayload? in
            if headOnly, let base {
                guard answer.tree.isEmpty else { return NNSegments.topDepth(answer.tree) == nil ? answer : nil }
                guard answer.routeTree != nil else { return nil }
                var merged = answer
                merged.tree = base.payload.tree
                merged.clientModules = base.payload.clientModules
                merged.resources = base.payload.resources
                return merged
            }
            if let slotBase { return NNSegments.graft(answer, into: slotBase.payload, depth: slotBase.depth, slot: slotBase.slot) }
            guard let base, start > depth || base.from > depth else { return answer }
            return NNSegments.graft(answer, into: base.payload, depth: start)
        }
        if page.isModal, !navigation, page === top { // router.refresh(), a new build: the page under it reloads when shown again
            for below in pages.dropLast().reversed() { below.isStale = true; if !below.isModal { break } }
        }
        var headers: [String: String] = [:]
        if (page.isModal && !page.isPresented) || (page.interception != nil && !navigation) {
            // the interception route's tree (its slot's content, or the page an interception in place shows), as the
            // server answers the browser with `Next-Url` (a refresh sends the one its navigation was made with)
            headers["Next-Url"] = page.referringNextUrl ?? page.nextUrl
        } else if let slotBase {
            headers["Next-Url"] = page.referringNextUrl ?? pages.dropLast().last?.nextUrl ?? "/"
            headers["Next-Router-State-Tree"] = slotBase.tree
        } else if headOnly {
            headers["Next-Router-State-Tree"] = NNSegmentPath.encodeURIComponent(#"["",{},null,"metadata-only"]"#)
        } else if navigation, start > 0, let segments {
            if !page.isHard { headers["Next-Url"] = page.referringNextUrl ?? pages.dropLast().last?.nextUrl ?? "/" }
            // while a modal route shows, the whole route (its slots decide whether the modal stays)
            // (so when a slot's catch-all page follows the route: NNPage.slotsFollow)
            if screen?.filledSlots().isEmpty != false, !page.slotsFollow { headers["Next-Router-State-Tree"] = segments.routerStateTree(refetchAt: start) }
        }
        let wholeRoute = headers["Next-Router-State-Tree"] == nil
        // notFound() / forbidden() / unauthorized() thrown below the segments a navigation response holds, or (an answer
        // from a segment down) redirect() or an error that the answer laid over what shows leaves unhandled: in the
        // browser the boundaries of the LayoutRouter above them catch it (its redirect, not-found.tsx, error.tsx, else
        // Next's); natively the whole route is loaded, whose layouts carry them (FlightTreeBuilder;
        // app-router-conformance-19 / -20 skeptics)
        let needsWholeRoute = { (laid: NNRoutePayload) -> Bool in
            navigation && (FlightTreeBuilder.routerErrorDigest(in: laid.tree)?.hasPrefix("NEXT_HTTP_ERROR_FALLBACK;") == true
                || !wholeRoute && FlightTreeBuilder.unhandledError(in: laid.tree))
        }
        // Snapshots of the response as it streams, decided by what is on screen when each arrives: this response's
        // earlier rows → every snapshot; nothing → a snapshot that renders everything outside Suspense boundaries; a
        // loading state or a static shell from the bundle or a prefetch → such a snapshot that fills more holes or
        // shows more (NNSegments.fillsMore);
        // complete content → none; never a snapshot without an outstanding row (the complete payload follows) (Android
        // NNStreamSnapshots).
        // What is shown gets its frame before the response replaces it (`afterOnScreen`); snapshots that arrive meanwhile
        // are coalesced, and none shows once the response is complete.
        let state = NNStreamState()
        var partial: (@MainActor (NNRoutePayload) -> Void)?
        // (an entry in place keeps what shows until its answer is complete, as Next's transition keeps the old page)
        if !page.inPlace || page.isMounted, showing || page.awaitsPayload || page.payload?.isComplete == false {
            // A segment-only response omits the retained parent and its loading.tsx. Read the
            // boundary from the entry that mounted the layout, without refetching that layout.
            let fallback: [NNNode]? = {
                guard navigation, !wholeRoute, start == depth, depth > 0, slot == "children", slotBase == nil,
                      !page.isHard, !page.inPlace, page.interception == nil, page === top,
                      bundle.routeTable?.match(page.route)?.page.loading == depth - 1,
                      let parent = pages.dropLast().reversed().first(where: { $0.depth < depth }),
                      let layout = parent.payload, let segments, let shared = parent.shownSegments,
                      shared.segments.prefix(depth - 1).elementsEqual(segments.segments.prefix(depth - 1)) else { return nil }
                return NNSegments.retainedLoading(in: layout, at: depth)
            }()
            partial = { [weak page] (answer: NNRoutePayload) in
                guard isCurrent(), let page else { return }
                // next dev's staged render: nothing of the response before its `_revealAfter` row (as Next's client;
                // a snapshot would commit the Suspense fallback of content the shell's stage still flushes)
                if answer.awaitsReveal { return }
                guard let laid = lay(answer) else { return }
                if needsWholeRoute(laid) { return } // (see below)
                let scheduled = state.latest != nil
                state.latest = fallback.map { NNSegments.covering(laid, at: depth, with: $0) } ?? laid
                if scheduled { return }
                page.afterOnScreen { [weak page] in
                    guard let page, let payload = state.latest, isCurrent(), !state.finished else { return }
                    state.latest = nil
                    // no row outstanding (the parser's `isComplete`; rows that are no node of the tree count: streamed
                    // metadata, a promise a client component gets): the response is all there and its payload replaces
                    // what shows next (shown too, the page would render twice; Android NNStreamSnapshots.shows)
                    if payload.isComplete { return }
                    if !state.streamed {
                        // a hole outside every Suspense boundary: React commits nothing of such a tree (Chrome keeps
                        // what shows), so not over nothing either: a page without Suspense renders once (Android
                        // NNStreamSnapshots.shows)
                        guard !Self.hasPendingOutsideSuspense(NNSegments.content(payload, depth: depth, slot: slot) ?? [.pending(chunk: "")]) else { return }
                        if let current = page.payload {
                            guard page.source == .loading || page.source == .error || !Self.isComplete(current, depth: depth, slot: slot),
                                  let shown = NNSegments.content(payload, depth: depth, slot: slot),
                                  NNSegments.content(current, depth: depth, slot: slot).map({ NNSegments.fillsMore(shown, than: $0) }) ?? true else { return }
                        }
                    }
                    state.streamed = true
                    page.show(payload, bytes: nil, source: .loading, rows: true)
                }
            }
        }
        let launch = wholeRoute && headers["Next-Url"] == nil && NNLastLaunch.keeps(bundle, route: page.requestPath ?? page.route)
        let stream = Result { try NNRouteStream.start(page.requestPath ?? page.route, origin: origin, hmr: hmr, moduleMap: bundle.moduleMap, launch: launch,
                                                      running: deployment, headers: headers, staticExport: bundle.manifest.staticExport, partial: partial) }
        Task { @MainActor [weak self, weak page] in
            var finish = done
            defer { finish?() }
            do {
                let outcome = try await stream.get().outcome()
                guard let self, let page, isCurrent() else { return }
                state.finished = true
                if let rewritten = try? stream.get().rewrittenPath {
                    if NNRouteTable.isInterceptionPath(rewritten) {
                        // the server intercepted a navigation the route table did not predict (its rules changed): the
                        // full page, as a hard navigation
                        if page.interception == nil, navigation { return refresh(page, showing: true) }
                    } else {
                        learn(page, rewrittenTo: rewritten)
                        page.proxyChoseAnotherPage = bundle.routeTable?.proxyChoseAnotherPage(path: page.requestPath ?? page.route, rewritten: rewritten) == true
                    }
                } else if case .payload = outcome { learn(page, rewrittenTo: nil); page.proxyChoseAnotherPage = false }
                switch outcome {
                case .redirect(let location):
                    follow(location, from: page)
                case .document(let response, let data):
                    leave(page, note: "\(page.route) is a document, not a page: shown in a sheet.") {
                        NNFormResponseSheet.show(data, response: response, url: response.url ?? origin)
                    }
                case .otherDeployment(let key, let pinnable):
                    NSLog("next-native: %@: answered by deployment %@, the app runs %@: not rendered, that deployment is adopted first",
                          NNRouteFetch.logged(page.route), key ?? "(none named)", deployment?.key ?? "?")
                    let failed = { [weak self, weak page] in
                        // content stays as it is; a shell with holes (a Cache Components launch page) would wait forever
                        guard let self, let page, isCurrent(), !page.showsContent || page.payload.map({ !$0.isComplete || $0.isPartial == true }) == true else { return }
                        showError(page, NNServerHints.unadoptable(key, origin: NNServerHints.origin(origin), app: deployment?.key,
                                                                  refused: NNDeployments.shared.refusal(key)))
                    }
                    // `next dev` (its payloads' build id): no deployment to adopt, a release build never renders it
                    if key == Self.devBuildId { failed() } else {
                        NNDeployments.shared.answered(by: key, pinnable: pinnable, page: page, router: self, failed: failed)
                    }
                    if isCurrent() { openFullPage(insteadOf: page) }
                case .payload(let answer, let data):
                    guard let payload = wholeRoute ? answer : lay(answer) else { return refresh(page, showing: true, navigation: navigation && slotBase == nil) }
                    if needsWholeRoute(payload) {
                        refresh(page, showing: true)
                        return
                    }
                    page.timing?.arrived()
                    if launch { NNLastLaunch.answered(bundle, route: page.requestPath ?? page.route, data: data, payload: payload, permit: try stream.get().publicLaunch) }
                    // the route tree it carries predicts other URLs of its pattern (Next's discoverKnownRoute); an answer
                    // from the swapped segment down (a router state tree sent) too when every level carries its hints
                    // (Next reads the levels above that segment as they come, `node.h ?? baseHints`, their subtree hints from
                    // the levels below), without the App
                    // Shell its bytes would seed (they start at that segment)
                    if page.interception == nil, !page.isModal, slotBase == nil, wholeRoute || answer.routeTreeHasHints, let tree = answer.routeTree,
                       let s = try? stream.get() {
                        prefetcher.learn(page.requestPath ?? page.route, from: page.referringNextUrl ?? pages.dropLast().last?.nextUrl ?? page.route,
                                         tree: wholeRoute ? tree : tree.withSubtreeHints, bytes: wholeRoute ? FlightDataBytes(data) : nil, couldBeIntercepted: s.variesOnNextUrl, rewritten: s.rewrittenPath)
                    }
                    // (Next writes a navigation's answer into its cache segment by segment: an answer from the swapped
                    // segment down serves navigations at that depth or below; the answer as it came, its bytes')
                    // (not an answer the proxy served as another page: what it shows depends on the request, a session
                    // cookie set since; Edge's `/`, the landing before sign-in; Android NNRouteRequest)
                    if !headOnly, page.interception == nil, !page.isModal, slotBase == nil, !page.proxyChoseAnotherPage, let s = try? stream.get() {
                        prefetcher.cacheNavigation(page.requestPath ?? page.route, from: page.referringNextUrl ?? pages.dropLast().last?.nextUrl ?? page.route,
                                                   answer, bytes: FlightDataBytes(data), depth: wholeRoute || NNSegments.holdsWhole(answer, depth: start) ? 0 : start,
                                                   couldBeIntercepted: s.variesOnNextUrl, rewritten: s.rewrittenPath != nil, requestedAt: requestedAt)
                    }
                    finish = nil // (once it shows)
                    page.afterOnScreen { [weak self, weak page] in
                        defer { done?() }
                        guard let self, let page, isCurrent(), !page.isShowing(data) else { return }
                        if !hmr, !NNRouteFetch.isCompatible(payload), let shown = page.payload, !page.awaitsPayload,
                           NNRouteFetch.isCompatible(shown) {
                            NSLog("next-native: kept the %@ %@: the server's payload needs client components this build lacks",
                                  page.source == .embedded ? "bundled" : "shown", NNRouteFetch.logged(page.route))
                            return
                        }
                        page.show(payload, bytes: headOnly ? nil : FlightDataBytes(data), source: .live, scope: navigation ? .segment : .route)
                        if page.interception == nil { // (an interception's tree is not the URL's page: Next keys it by Next-Url)
                            keepLoadingState(page.route, payload, bundle: bundle)
                            prefetcher.visits.store(page.requestPath ?? page.route, payload, bytes: FlightDataBytes(data), depth: navigation ? depth : 0,
                                                    requestedAt: requestedAt, now: NNClientCache.now(CACurrentMediaTime()), dynamic: bundle.manifest.staleTimes?.dynamic)
                        }
                        dev?.router(self, didLoad: payload, for: page.interception?.destination ?? page.route)
                    }
                }
            } catch {
                guard let self, let page, isCurrent() else { return }
                // a bundled static shell (or an adopted deployment's initial shell) whose holes this request was to fill:
                // nothing of the server's shows, so offline it is an error page with a retry as for a loading state
                // (E1, skew-lab-decisions §1.3.6), never a shell left waiting for good
                let pendingShell = (page.source == .embedded || page.source == .cache) && page.waitsForContent
                if page.awaitsPayload, bundle.routeTable.map({ $0.match(page.route) == nil }) == true,
                   let bytes = bundle.payload(route: "/_not-found"), let payload = try? Flight.parse(bytes, moduleMap: bundle.payloadMap) {
                    page.show(payload, bytes: bytes, source: .embedded) // (no page matches, the server unreachable: its 404 page)
                } else if page.awaitsPayload || pendingShell, page.entry == .initial, page.depth == 0, page.interception == nil, !page.isModal,
                          let stored = NNLastLaunch.payload(bundle, route: page.requestPath ?? page.route) {
                    // the launch route offline: the page an earlier session got, stale until the network is back
                    NSLog("next-native: %@: %@: the page an earlier session got", NNRouteFetch.logged(page.route), error.localizedDescription)
                    page.show(stored.payload, bytes: FlightDataBytes(stored.data), source: .stored, scope: .route)
                    watchNetwork()
                } else if page.showsPrefetchHoles, let kept = page.keptPayload { // (a link to the entry below: the page as it was left)
                    page.keptPayload = nil
                    page.show(kept, bytes: nil, source: .visited)
                } else if page.awaitsPayload || page.showsPrefetchHoles || pendingShell {
                    showError(page, dev?.describe(error) ?? NNServerHints.network(error, server: origin) ?? NNServerHints.connectivity(error) ?? error.localizedDescription)
                    if page === top { syncTabs(force: true) } // the rows streamed so far are all there is: a bar held back shows
                }
                dev?.router(self, didFail: error, for: page.route)
            }
        }
    }

    /// `page`'s error page (SPEC §4.1: NNSegments.errorPayload, Android NNNavigator.showError): in its loading state's
    /// layouts; an entry below the root layout at its own segment, the layouts on screen kept; else in the layouts of
    /// a page it shares them with (`errorLayouts`), else alone. Its "Try again" and the network's return retry it
    /// (`retry`; `retrying`: the error page shown while that request is on its way). A modal route's sheet: the screen's
    /// message (NNScreenController.showError).
    func showError(_ page: NNPage, _ message: String, retry: Bool = true, retrying: Bool = false) {
        if !retrying { page.retryInFlight = false } // (a request's failure: the next retry may ask; `retry` sets it again)
        guard let bundle, !page.isModal, page.interception == nil else {
            return page.showError("Could not load \(page.route).\n\(message)", retry: retry ? { [weak self, weak page] in if let page { self?.refresh(page) } } : nil)
        }
        var shell: NNRoutePayload?, depth = page.depth
        if page.source == .error, let shown = page.errorShown, let payload = page.payload { // (the error again: in the same place)
            shell = payload; depth = shown.depth
        } else if page.showsLoadingState, let payload = page.payload, let match = bundle.routeTable?.match(page.route),
                  // (where its loading boundary is: the bundled loading state's, the route's deepest, a shared one's)
                  let d = [match.page.loadingState?.depth, match.page.loading, match.page.sharedLoading, page.depth].compactMap({ $0 })
                    .first(where: { $0 > 0 && NNSegments.marker(in: payload.tree, depth: $0) != nil }) {
            shell = payload; depth = d
        } else if page.depth > 0 {
            shell = NNRoutePayload.empty(segments: page.segments, depth: page.depth)
        } else if let (payload, d) = errorLayouts(page.route, bundle: bundle) {
            shell = payload; depth = d
        } else {
            depth = 0
        }
        let cover = shell?.metadata.viewport?.split(separator: ",").contains { $0.replacingOccurrences(of: " ", with: "").lowercased() == "viewport-fit=cover" } == true
        let payload = NNSegments.errorPayload(route: page.route, message: message, shell: shell, depth: depth,
                                              top: cover ? Double(screen?.view.safeAreaInsets.top ?? 0) : 0, retry: retry, retrying: retrying,
                                              colors: NNSplash.errorColors)
        page.errorShown = (message, depth, retry)
        page.show(payload, bytes: nil, source: .error, scope: depth < page.depth ? .route : .segment)
        if retry {
            watchNetwork()
            backOff()
        }
    }

    /// The launch route's server has not answered within the splash's deadline (NNSplash.paintDeadline): its error page,
    /// retried as any: the launch's request still running is that retry (its answer replaces the page; a server that
    /// answers in 75 s still shows at 75 s), the backoff asks again once it failed. Android NNNavigator.launchTimedOut.
    func launchTimedOut(_ page: NNPage) {
        NSLog("next-native: %@: no answer in %.0f s: its error page", NNRouteFetch.logged(page.route), NNSplash.paintDeadline)
        showError(page, NNServerHints.slow)
        page.retryInFlight = true // (until the request ends: NNPage.show, or its failure's error page)
    }

    /// The app's layouts for an error page of `route` and the depth of its first segment they do not share
    /// (NNRouteTable.errorShell): from a page in the stack that shows this deployment's own whole output (its server's),
    /// else from a prerender the bundle renders as built; nil when there is none. Android NNNavigator.layouts.
    private func errorLayouts(_ route: String, bundle: NNBundle) -> (NNRoutePayload, Int)? {
        var own: [String: NNRoutePayload] = [:]
        var order: [String] = []
        for p in allPages where p.interception == nil && !p.isModal && p.depth == 0 && [.live, .visited, .stored].contains(p.source) {
            guard let payload = p.payload, payload.isComplete, payload.isPartial != true else { continue }
            let r = NNRouteTable.split(p.route).path
            if own[r] == nil { own[r] = payload; order.append(r) }
        }
        let bundled = bundle.manifest.routes.keys.sorted()
        guard let (from, depth) = bundle.routeTable?.errorShell(route, bundled: order + bundled.filter { own[$0] == nil }) else { return nil }
        if let payload = own[from] { return (payload, depth) }
        return bundle.payload(route: from).flatMap { try? Flight.parse($0, moduleMap: bundle.payloadMap) }.map { ($0, depth) }
    }

    /// "Try again" on `page`'s error page (NNSegments.retryAttribute), and the automatic retries (`retryErrorPages`,
    /// `backOff`): the page asked anew in place (an entry below the root layout: its segment, as its navigation asked),
    /// its error page dimmed meanwhile; a failure shows the error again (a stored page stays). Android NNNavigator.retry.
    func retry(_ page: NNPage) {
        guard page.source == .error || page.source == .stored else { return }
        if page.source == .error, let shown = page.errorShown { showError(page, shown.message, retry: shown.retry, retrying: true) }
        page.retryInFlight = true
        refresh(page, navigation: page.depth > 0 && !page.isHard) { [weak page] in page?.retryInFlight = false }
    }

    /// The network path (NWPathMonitor) and the return to the foreground, watched from the first error page on: both
    /// retry the error pages and stored pages (`retryErrorPages`). `online`: the last path's state (nil before the
    /// first, which is no change).
    private var network: NWPathMonitor?
    private var online: Bool?

    private func watchNetwork() {
        guard network == nil else { return }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let up = path.status == .satisfied
            MainActor.assumeIsolated { self?.networkChanged(online: up) }
        }
        monitor.start(queue: .main)
        network = monitor
        // a server that came back while the app was away (the device's own network never went down: no path change)
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.retryErrorPages()
                self?.backOff()
            }
        }
    }

    /// The network path changed (`watchNetwork`; NNTestScript's `network` step fakes it): back online, every error page
    /// and stored page is asked again.
    func networkChanged(online up: Bool) {
        defer { online = up }
        guard up, online == false else { return }
        retryErrorPages()
    }

    /// Every error page with a retry and every stored launch page asked again, but one whose retry is on its way.
    private func retryErrorPages() {
        for page in allPages where (page.source == .error && page.errorShown?.retry == true || page.source == .stored) && !page.retryInFlight {
            retry(page)
        }
    }

    /// The error page on top asked again while the app is in the foreground, 2 s, 5 s, 15 s, 30 s after it showed, then
    /// every 60 s (one route request each, none while a retry is on its way): a server that comes back is found without
    /// a network change or a tap. Over when another page is on top, the page loads or the app leaves the foreground (its
    /// return starts it again).
    private var backoff: (page: NNPage, step: Int, timer: Timer)? // (a page popped meanwhile: freed at the next tick)

    private func backOff() {
        guard let page = top, page.source == .error, page.errorShown?.retry == true, UIApplication.shared.applicationState != .background else {
            backoff?.timer.invalidate()
            backoff = nil
            return
        }
        if backoff?.page === page { return } // (its failed retry: the steps go on)
        backoff?.timer.invalidate()
        backoff = nil
        scheduleRetry(page, step: 0)
    }

    private func scheduleRetry(_ page: NNPage, step: Int) {
        let delays: [TimeInterval] = [2, 5, 15, 30]
        let timer = Timer.scheduledTimer(withTimeInterval: step < delays.count ? delays[step] : 60, repeats: false) { [weak self, weak page] _ in
            MainActor.assumeIsolated {
                guard let self, let page, self.backoff?.page === page else { return }
                // (inactive: Control Center, a system alert. No request, the steps go on: willEnterForeground does not
                // come back from there, so stopping here would stop for good)
                let state = UIApplication.shared.applicationState
                guard page === self.top, page.source == .error, page.errorShown?.retry == true, state != .background else { self.backoff = nil; return }
                if state == .active && !page.retryInFlight { self.retry(page) }
                self.scheduleRetry(page, step: step + 1)
            }
        }
        backoff = (page, step, timer)
    }

    /// The build id of `next dev`'s payloads.
    static let devBuildId = NNServerHints.devBuildId

    /// The app's proxy (middleware) rewrote `page`'s request (or did not: nil): the route table learns it (an i18n
    /// proxy's `/en` prefix predicts the other routes; a path answered without a rewrite unlearns a wrong prediction),
    /// and the entries' segments follow, so navigations send the server's segments (`[locale]` = `en`) and hooks get
    /// the rewritten route's params, as in the browser.
    private func learn(_ page: NNPage, rewrittenTo rewritten: String?) {
        guard let table = bundle?.routeTable else { return }
        let path = page.requestPath ?? page.route
        if let rewritten { table.learnProxyRewrite(path: path, to: rewritten) }
        else if !table.learnNoProxyRewrite(path: path) { return }
        for entry in pages + [page] where !entry.isModal { // a modal route's are the page's under it
            let segments = segments(of: entry.route)
            if segments != entry.segments { entry.segments = segments }
        }
    }

    /// Rows still pending in what `payload` shows at `depth` (Suspense children and fallbacks included).
    static func pendingCount(_ payload: NNRoutePayload, depth: Int, slot: String = "children") -> Int {
        NNSegments.content(payload, depth: depth, slot: slot).map(NNSegments.pendingCount) ?? .max
    }

    /// Rows still pending anywhere in `nodes` (Suspense children and fallbacks included).
    static func pendingCount(_ nodes: [NNNode]) -> Int { NNSegments.pendingCount(nodes) }

    /// Whether a pending row would leave a hole outside every Suspense boundary (rendered, it would show nothing).
    static func hasPendingOutsideSuspense(_ nodes: [NNNode]) -> Bool { NNSegments.hasPendingOutsideSuspense(nodes) }

    /// Another deployment at a safe point (SPEC §15, NNDeployments): its style table and fonts, a new JS context with its
    /// islands, the top page from its payload (`top`, else refetched from it); the other entries load again when shown
    /// (their island state is gone, as a browser's history entries after a reload). Responses still on their way from
    /// the old deployment are dropped (their fetch generation is over). What the process keeps across screens and was
    /// made from the old deployment's files is reset here, on the main thread, and nowhere else: the prefetches, the
    /// decoded pictures (a public file can change under its URL), the web islands' pages, the overlays' configuration
    /// (`reload`); NNCSSText's memo is not, since it depends on its text alone (NNStyleTable.finish).
    /// `clientChanged(entry)`: the new deployment changed the client files of what the entry's screen shows (its page's
    /// chunks and all they require, its layouts' too, the runtime, the style table; a modal route's intercepting route and
    /// the page under it: `shownPages`), so what the old one rendered never stays up with the new code (Q20): the top
    /// page's whole screen, layouts included, is replaced by what a launch on the new deployment shows for the route (its
    /// shell, a prerender it renders as built, else the loading state) until the refetch arrives; the other entries show
    /// their loading state when they are shown again (`reloadIfStale`).
    /// `rebuild` (Reload, the web's hard navigation to the URL shown): the screen a cold launch of the route shows, its
    /// slots' defaults: the modal routes' entries on top leave first, their URL's full page takes their place.
    func adopt(_ new: NNBundle, top payload: (NNRoutePayload, Data)?, clientChanged: (NNPage) -> Bool = { _ in false }, rebuild: Bool = false) {
        if rebuild { for page in pages { page.isStale = false } } // (`markStale` below: no request from the old deployment now)
        let modal = rebuild ? leaveModals() : nil // (before anything is the new deployment's: nothing of theirs is rendered)
        for page in allPages { fetchGeneration[ObjectIdentifier(page), default: 0] += 1 }
        apply(new)
        NNIslandsRuntime.shared.reload(bundle: new)
        NNWebIslands.shared.reloadPages()
        NNImageView.purgeCache()
        NNScreenMarks.configure(new)
        invalidatePrefetches()
        if let modal { openHard(modal) } // (before the marks: the entry it is opened from gets them too)
        markStale(except: top)
        for page in allPages where page !== top { page.clientChanged = clientChanged(page) }
        // a modal route's entry this deployment no longer intercepts from its page (its intercepting route removed, moved
        // to another page or slot): shown again, its URL's full page, as the server answers it (`showFullPage`)
        for page in allPages {
            guard page.isModal, let i = page.interception else { continue }
            page.lostInterception = !NNDeploymentPolicy.keepsInterception(i, route: page.route, nextUrl: page.referringNextUrl ?? page.nextUrl,
                                                                          table: new.routeTable)
        }
        guard let top else { return }
        if rebuild { top.isHard = true } // a new document's slots: their defaults
        if let (payload, data) = payload, NNSegments.content(payload, depth: top.depth) != nil {
            top.show(payload, bytes: FlightDataBytes(data), source: .live, scope: .route)
            return
        }
        if clientChanged(top) {
            if let instant = instantPayload(top.route, bundle: new), NNSegments.content(instant.payload, depth: top.depth) != nil {
                top.show(instant.payload, bytes: instant.bytes, source: instant.source, scope: .route)
            } else { // the whole tree's loading state: the layouts render client components too
                top.show(NNRoutePayload.empty(segments: top.segments, depth: 0), bytes: nil, source: .loading, scope: .route)
                top.showLoading()
            }
        }
        refresh(top)
    }

    /// The modal routes' entries on top (a photo opened from another inside the sheet too) leave at once, their sheets
    /// held meanwhile; returns the URL shown (Reload's rebuild, a modal navigation another deployment answered).
    private func leaveModals() -> String? {
        guard let top, top.isModal, pages.count > 1 else { return nil }
        finishTransition()
        let sheets = screen?.document.routeSheets
        sheets?.isHeld = true
        while let modal = self.top, modal.isModal, pages.count > 1 { pop(modal, keep: false, notify: false, forward: false) }
        sheets?.isHeld = false
        return top.route
    }

    /// The full page of `route` (a hard entry: no interception, its slots' defaults) over the top entry, from nothing:
    /// Reload's in place of the modal routes' entries `leaveModals` took off (`adopt` then renders the whole tree).
    private func openHard(_ route: String) {
        guard let screen, let below = top else { return }
        let segments = segments(of: route)
        let page = NNPage(route: route, segments: segments, depth: depth(to: segments, from: below), entry: .push)
        page.router = self
        page.isHard = true
        page.screenMark = NNScreenMarks.start(route)
        below.scrollOffset = screen.scrollView.contentOffset
        below.sheets = screen.document.shownSheets
        pages.append(page)
        screen.route = route
        mount(page, NNRoutePayload.empty(segments: segments, depth: page.depth))
        didShow(page, pop: false)
    }

    /// A modal route's entry that another deployment answered while it shows nothing of its own (its payload is never
    /// rendered, SPEC §15.1): the full page of its URL takes the place of the modal entries on top, with that page's
    /// loading state, as the web's hard navigation to the URL would show the page (Reload shows it), a pushed entry the
    /// back swipe and router.back() take down. A modal that shows something (a bundled prerender, its loading.tsx) keeps
    /// it, in its sheet.
    private func openFullPage(insteadOf page: NNPage) {
        guard page === top, page.isModal, !page.showsContent, page.slotContent.flatMap(NNRouteSheets.contentRoot) == nil,
              let route = leaveModals(), let below = top else { return }
        let segments = segments(of: route)
        open(route, segments: segments, depth: depth(to: segments, from: below), entry: .push, scroll: true, hard: true)
    }

    /// A modal route's entry on top whose URL is no longer intercepted from the page under it (`lostInterception`: a
    /// switch to a deployment that removed its intercepting route or moved it to another page or slot, or the server
    /// answered with the URL's full page): that full page takes the place of the modal entries on top (their slots show
    /// what they did before them), as the server answers the URL and a hard navigation to it shows it: a pushed entry,
    /// what a launch shows for the route until the whole route arrives (the layouts on screen may be what an entry above
    /// parked from the old deployment).
    private func showFullPage(_ modal: NNPage) {
        guard modal === top, modal.isModal, let bundle, let route = leaveModals() else { return }
        openHard(route)
        guard let page = top, page.route == route else { return }
        scrollToTop()
        if let instant = instantPayload(route, bundle: bundle), NNSegments.content(instant.payload, depth: page.depth) != nil {
            page.show(instant.payload, bytes: instant.bytes, source: instant.source)
        }
        refresh(page)
    }

    /// The full page a modal route's entry becomes (`showFullPage`) goes in at this depth (the first segment its URL
    /// does not share with the page under its modal entries).
    private func fullPageDepth(_ modal: NNPage) -> Int {
        guard let i = pages.firstIndex(where: { $0 === modal }), let under = pages[..<i].last(where: { !$0.isModal }),
              let segments = segments(of: modal.route), let current = under.segments else { return 1 }
        return segments.divergence(from: current) ?? max(segments.segments.count, 1)
    }

    /// An entry shown again (going back, a tab): loaded again if the server's data or the deployment changed meanwhile
    /// (`markStale`); after a switch to a deployment with other client files for its page, its loading state replaces
    /// its parked content (the old deployment's server output) first, which never shows with the new code (Q20). A modal
    /// route's entry whose URL is no longer intercepted from its page (`lostInterception`) is its URL's full page.
    private func reloadIfStale(_ page: NNPage) {
        if page.lostInterception { return showFullPage(page) }
        guard page.isStale else { return }
        if page.clientChanged {
            page.clientChanged = false
            // a modal route's entry: its slot, and the page under it when that changed too (its old content came back with
            // the entry: a pop, a tab), until the page under is shown again; only where the modal renders (its slot's place)
            if page.isModal, let under = pages.prefix(while: { $0 !== page }).last(where: { !$0.isModal }), under.clientChanged,
               screen?.segment(at: page.depth) != nil, screen?.segment(at: page.depth, slot: page.slot) != nil {
                screen?.swapSegment(depth: page.depth, payload: .empty(segments: page.segments, depth: page.depth), disposal: .replace)
            }
            page.show(NNRoutePayload.empty(segments: page.segments, depth: page.depth, slot: page.slot), bytes: nil, source: .loading,
                      scope: page.depth == 0 ? .route : .segment)
        }
        refresh(page)
    }

    /// Dev: a new style table and fonts. The screen restyles in place, so islands keep their state; a shell started
    /// before it had a bundle gets its screen now.
    func apply(_ new: NNBundle) {
        bundle = new
        if let document = screen?.document {
            document.resolveAsset = new.resolveAsset
            document.images = new.manifest.images
            document.setStyles(new.styles, fonts: new.fonts)
        } else if let top {
            setScreen(Self.makeScreen(route: top.route, bundle: new))
        }
    }
}

/// What going back took off the screen, kept for forward or a link back (NNRouter.keptPages).
struct NNKeptPage {
    let content: NNElement
    let depth: Int
    let payload: NNRoutePayload?
    weak var screen: NNScreenController?
}

extension NNRouter {
    /// An entry whose content Next's back/forward cache can keep: a page in the `children` chain (not a modal route's
    /// slot, not one that took slots down, not another URL of the page below).
    func keepable(_ page: NNPage) -> Bool { !page.isModal && page.slot == "children" && page.slotSwaps.isEmpty && !page.inPlace }

    /// `taken`, the content of `page` that going back took off the screen: kept while Next keeps its state, else freed.
    /// `keepable`: the entry's, before going back took its slots down.
    func leave(_ taken: NNElement, of page: NNPage, screen: NNScreenController, keepable: Bool) {
        let kept = NNKeptPage(content: taken, depth: page.depth, payload: page.payload, screen: screen)
        if !keepable || !keptPages.keep(page.route, kept) { screen.free(taken) }
    }

    /// The content kept for `route` at `depth`, out of the cache; `lending`: else the content an entry below parked for it
    /// while Next still keeps its state (a link from page 4 to page 2: one React state per page, wherever the history
    /// has it; going back to that entry later takes it from the cache, or renders it again).
    func takeKept(_ route: String, depth: Int, lending: Bool = false) -> NNKeptPage? {
        if let kept = keptPages.take(route, where: { $0.depth == depth && $0.screen === screen }) { return kept }
        let key = NNBackForwardCache<NNKeptPage>.key(route)
        guard lending, keptPages.entries > 1, keptPages.isKept(key), pages.count > 2 else { return nil }
        for j in pages.indices.dropLast(2).reversed() where NNBackForwardCache<NNKeptPage>.key(pages[j].route) == key {
            let next = pages[j + 1]
            guard next.depth == depth, keepable(next), let content = next.below else { continue }
            next.below = nil
            return NNKeptPage(content: content, depth: depth, payload: pages[j].payload, screen: screen)
        }
        return nil
    }
}

extension NNScreenController {
    /// Frees a subtree a navigation parked (an interactive pop completed): its overlays close, its islands unmount.
    func free(_ el: NNElement) {
        document.overlays.subtreeWillDisappear(el)
        islandHost?.screen(self, willFree: el)
        document.remove(el)
    }
}

extension NNRoutePayload {
    /// What a navigation shows before anything for its route is there: the segment's empty boundary at `depth`.
    static func empty(segments: NNSegmentPath?, depth: Int, slot: String = "children") -> NNRoutePayload {
        var props: NNObject = ["slot": .string(slot), "depth": .number(Double(depth))]
        if slot != "children" {
            props["segment"] = .string("(__SLOT__)") // a modal route's slot while its content loads
        } else if let segments, depth >= 1, depth <= segments.segments.count {
            let s = segments.segments[depth - 1]
            props["segment"] = .string(s.name)
            if let param = s.param { props["param"] = .string(param) }
            if let type = s.type { props["type"] = .string(type) }
        }
        let tree: [NNNode] = depth > 0 ? [.element(tag: NNSegments.tag, key: nil, props: props, children: [])] : []
        return NNRoutePayload(kind: .unknown, buildId: nil, canonicalUrl: nil, tree: tree, metadata: NNRouteMetadata(),
                              resources: NNRouteResources(), clientModules: [], isComplete: false)
    }
}

/// One route request's progress, shared by its snapshot and completion handlers (main actor).
@MainActor
private final class NNStreamState {
    /// A snapshot waiting for the frame of what is shown.
    var latest: NNRoutePayload?
    /// A snapshot of this response is on screen.
    var streamed = false
    /// The response is complete: its payload replaces whatever snapshot still waits.
    var finished = false
}

// MARK: - Route presentation styles (SPEC §10.6a, NNRoutePresentation.swift)

extension NNRouter {
    /// How a soft navigation from `origin` shows `route`: the link's `data-native-presentation` (`push`: a normal
    /// navigation), else next-native.config.json `routes`; nil: a normal navigation.
    /// The link's only for the link's own navigation: a router.push from a handler inside it (a card's button) to
    /// another path is a bare push, the config's (Android NNNavigator.leadsTo).
    func presentation(for route: String, origin: NNElement?) -> NNRoutePresentation? {
        let p = requestedPresentation(for: route, origin: origin)
        return p?.style == .browser ? nil : p
    }

    private func requestedPresentation(for route: String, origin: NNElement?) -> NNRoutePresentation? {
        if let link = origin?.closest({ $0.tag == "a" }), leads(link, to: route), let own = NNRoutePresentation.of(link: link.props) { return own }
        return NNRoutePresentation.configured(route, rules: bundle?.manifest.routePresentations)
    }

    /// `link`'s href (resolved against the URL shown, as navigate's) is where `route` goes (NNRoutePresentation.leads).
    private func leads(_ link: NNElement, to route: String) -> Bool {
        guard let href = link.props["href"]?.string else { return false }
        return NNRoutePresentation.leads(appRoute(href, from: top.map { Self.withoutHash($0.url) } ?? "/", server: true), to: route)
    }

    /// Opens `route` presented (`.modal` entry): its segment where it leaves the page shown (what a push would slide in)
    /// goes into a boundary of its own next to that page's segment, which NNRouteSheets presents in `presentation`'s
    /// style; the page under it stays as it is, its islands on its route. From a presented entry of the same style
    /// whose content starts at the same depth (a link inside it to another route of its kind), the same container shows
    /// the new content (cross-faded, as a modal route's other photo). False: not presentable (another root layout), a
    /// normal navigation.
    fileprivate func present(_ route: String, _ presentation: NNRoutePresentation, scroll: Bool, animated: Bool) -> Bool {
        guard let screen, let top else { return false }
        let under = pages.last { !$0.isModal } ?? top
        let segments = segments(of: route)
        let depth = depth(to: segments, from: top)
        guard depth >= 1, let host = screen.segment(at: depth), let parent = host.parent else { return false }
        let same = top.isPresented && top.presentation == presentation && top.depth == depth
        let slot: String
        if same {
            slot = top.slot
        } else {
            presentedSlots += 1
            slot = NNRoutePresentation.slotPrefix + String(presentedSlots)
            let placeholder = screen.document.createElement(NNSegments.tag, props: ["slot": .string(slot), "depth": .number(Double(depth)),
                                                                                   "segment": .string("(__SLOT__)")])
            let next = parent.children.firstIndex { $0 === host }.flatMap { $0 + 1 < parent.children.count ? parent.children[$0 + 1] : nil }
            screen.document.insert(placeholder, into: parent, before: next)
        }
        open(route, segments: segments, depth: depth, entry: .modal, scroll: scroll, animated: animated,
             presentation: presentation, presentedSlot: slot, under: under)
        return true
    }

    /// A normal entry opened from presented ones: their boundaries' content is parked (their containers go down) as the
    /// entry's `slotSwaps`, which going back restores.
    fileprivate func parkPresented() -> [(slot: String, depth: Int, below: NNElement)] {
        guard let screen else { return [] }
        var seen = Set<String>(), out: [(slot: String, depth: Int, below: NNElement)] = []
        for p in pages.reversed() {
            guard p.isPresented else { break }
            guard seen.insert(p.slot).inserted,
                  let parked = screen.swapSegment(depth: p.depth, slot: p.slot, payload: .empty(segments: nil, depth: p.depth, slot: p.slot),
                                                  disposal: .park, parkedRoute: p.route) else { continue }
            out.append((p.slot, p.depth, parked))
        }
        return out
    }

    /// While presented routes are on top, the page's content under them keeps its islands on the page's route (on the
    /// web that page is gone; here it shows under the presentation): frozen at the shallowest presented depth, thawed
    /// when none is on top.
    fileprivate func syncPresentedFreeze() {
        guard let screen else { return }
        let run = pages.reversed().prefix { $0.isPresented }
        let el = run.map(\.depth).min().flatMap { screen.segment(at: $0) }
        guard el !== frozenUnder else { return }
        if let old = frozenUnder { NNIslandsRuntime.shared.freezeRoute(screen, under: old, route: nil) }
        frozenUnder = el
        if let el, let under = run.last?.under { NNIslandsRuntime.shared.freezeRoute(screen, under: el, route: under.route) }
    }
}

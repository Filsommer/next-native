// One entry of the navigation history (SPEC §10.4). All entries share the router's one screen: the first renders the
// route's whole tree; a later one swapped the content of one route segment (`depth`) and keeps what it replaced
// (`below`, parked with its islands) for going back. An entry's payloads render into the screen while it is the top
// one; a payload that arrives while it is parked waits until it is shown again.

import UIKit

@MainActor
final class NNPage {
    /// `loading`: a route's loading state (instant, or the rows streamed so far) until its payload is complete.
    /// `prefetch`: a payload the prefetcher fetched before the navigation (NNPrefetch.swift).
    /// `visited`: a page a navigation loaded, reused within its dynamic stale time (NNClientCache).
    /// `error`: the page's error page (NNSegments.errorPayload), not content: its retry or the network's return asks again.
    /// `stored`: the launch route's page an earlier session got, shown offline (NNLastLaunch), stale until asked again.
    enum Source: String { case none, embedded, cache, live, loading, prefetch, visited, error, stored }

    /// What a whole route's payload replaces: the entry's own segment (what a navigation shows: a prefetch, a bundled
    /// prerender, a loading state, streamed rows), or the whole tree, layouts included (a refresh, a Server Action, a new
    /// build: a cart count in a tab bar changes too). A segment-only payload (a navigation response) replaces its segment.
    enum Scope { case segment, route }

    /// How the entry was opened, which decides how going back from it looks.
    enum Entry: String {
        /// The first page (or one that replaced the whole tree after it).
        case initial
        /// A link inside page content or router.push(). Adds a history entry even when the layout swaps in place.
        case push
        /// A link in a layout, outside the segment it replaces (a tab, a section of a nav): in place, no slide.
        case `switch`
        /// The first page of a next-native/tab-bar tab's stack (app tab mechanics, SPEC §10.0 item 5): shown in place;
        /// the content it replaced belongs to the tab that was shown, not to this entry.
        case tab
        /// A query-only push (filters, `?q=`) updates the page in place. A Back button restores the previous
        /// params. The page gesture stays disabled until that history step is gone.
        case search
        /// A route an intercepting route caught (`@modal/(.)photos/[id]`): the slot's content
        /// swapped over the page, shown in the slot's sheet (NNRouteSheet); going back restores the slot (the sheet goes
        /// down, or shows the previous photo).
        case modal
    }

    let route: String
    /// The JS `navigate` listeners added while this entry was on top (their web/navigation.js tokens): a traversal away
    /// from it asks them first (NNRouter.guardTraversal).
    var navigateListeners = Set<Int>()
    /// Where the server serves `route` when that differs from the route's own path: an HTTP redirect to the same route
    /// in another form (`trailingSlash: true` answers `/x` with a 308 to `/x/`). Later fetches go there directly.
    var requestPath: String?
    weak var router: NNRouter?
    /// Its screen.orientation.lock() type, applied while it is shown (App/NNOrientation). The entries one page opened in
    /// place (other search params: NNRouter.showInPlace, a replace or a push) share it, as the page stays mounted: its
    /// effect does not lock again (Android: one segment entry).
    var orientationLock: String? {
        get { orientation.lock }
        set { orientation.lock = newValue }
    }
    final class Orientation { var lock: String? }
    var orientation = Orientation()
    /// The router's screen (shared by all entries).
    var screen: NNScreenController? { router?.screen }
    /// The route's segments (route table), nil when unknown (no route table, a 404). Updated when the route table
    /// learns where the app's proxy rewrites the route.
    var segments: NNSegmentPath?
    /// The depth of the segment this entry swapped in (1 = the root layout's child), 0 for the whole tree.
    var depth: Int
    /// A pushed entry whose layouts above the swapped segment show nothing of their own around it (a page outside the
    /// tabs' layout, or one inside it that draws nothing but the system tab bar): a document of its own, the top view
    /// controller of the router's navigation controller (NNDocumentStack).
    var opensDocument = false
    /// The push used a slide within the current controller (an explicit slide or the full-screen fallback).
    /// Remember the decision even when scrolling or navigating changes the shared layout.
    var slidesInPlace = false
    var backSwipe: Bool?
    var swipesBack: Bool { entry == .push && (backSwipe ?? (opensDocument || slidesInPlace)) }
    /// The slot whose segment at `depth` the entry swapped: `children` (the route's chain), or a parallel slot (`modal`)
    /// for a modal route's entry, whose `segments` are then those of the page under it.
    var slot = "children"
    /// The path Next sends as `Next-Url` for navigations from this entry, which intercepting routes match (Next's
    /// `nextUrl`, `computeChangedPath`): its route's path; for a modal route's entry the path of the layout whose slot
    /// it filled (`/gallery` for `gallery/@modal/(.)photos/2` over `/gallery/people`), or of a deeper layout whose
    /// slot still shows a modal (Next's walk takes the `children` chain first).
    /// (After the app's proxy rewrite, as Next's router derives it from the server's tree: NNRouteTable.proxyPath.)
    var nextUrl: String {
        get { router?.bundle?.routeTable?.proxyPath(ownNextUrl) ?? ownNextUrl }
        set { ownNextUrl = newValue }
    }
    private var ownNextUrl: String
    /// A modal route's entry (or an interception's in place): the `Next-Url` its navigation was made with (the entry
    /// below's `nextUrl`, Next's `previousNextUrl`), which its refreshes and Server Actions send again. router.replace()'s
    /// entry: the replaced entry's `nextUrl` (what its request sends, not the entry below's).
    var referringNextUrl: String?
    /// Where the bundle and the server have the content of a modal route's entry: the interception route's path
    /// (`/(.)photos/1`).
    var interception: NNRouteTable.Interception?
    /// A modal route's entry: the slot boundary showing its content (its sheet's swipe down goes back from this entry).
    weak var slotContent: NNElement?
    /// Parallel slots this entry swapped besides its own segment (a catch-all slot page closing a modal, a hard
    /// navigation's `default.tsx`), with what they showed, restored by going back.
    var slotSwaps: [(slot: String, depth: Int, below: NNElement)] = []
    /// A slot above the entry's segment has a page for its route (a catch-all, breadcrumbs): the entry's payloads are the
    /// whole route's and swap that slot too (NNRouter.slotsFollow).
    var slotsFollow = false
    /// A soft navigation in an app with parallel slots: the payload of the entry it was opened from, whose slots stay
    /// where this entry's payloads have no page for them (`__DEFAULT__`, NNSegments.keepingDefaults), as Next keeps them.
    var keepsSlotsOf: NNRoutePayload?
    /// A hard navigation (a deep link while the app runs): its payload's parallel slots replace what they show, as a new
    /// document's would (`default.tsx` instead of a modal); a soft one keeps a slot its payload has no page for.
    var isHard = false
    /// `NNRouter.reload`: the next answer renders as a new document's even when it is the payload on screen (its
    /// islands mounted afresh, the global error it shows gone), once.
    var reloads = false
    /// Opened by a Server Action's redirect after the action revalidated or called refresh(): its first request is the
    /// whole route, so the layouts it shares with the page left show the new data too (Next's server-action-reducer:
    /// `FreshnessPolicy.RefreshAll`, its response rendered from the root; its first answer too, after the mount at its
    /// depth: NNRouter.render). Android: NNScreen.SegmentSwap.refreshesAll.
    var refreshesAll = false
    /// Opened by router.experimental_gesturePush: shows what the cache holds, with no request of its own (Next's
    /// FreshnessPolicy.Gesture; a push of its URL then asks). Android: NNNavigator.gesture.
    var isGesture = false
    /// A modal route's entry (its swap is in a parallel slot), or a presented route's (its own boundary, `isPresented`).
    var isModal: Bool { slot != "children" }
    /// How its sheet shows (SPEC §10.6a): a presented route's style (config `routes` or the link's), or a modal route's
    /// that the config names; nil: a modal route's page sheet.
    var presentation: NNRoutePresentation?
    /// A presented route's entry (NNRouter.present): its route's segment at `depth` in a boundary of its own
    /// (`slot` "$nn-present-<n>") next to the page's, presented as `presentation` says; `segments` are its route's.
    var isPresented: Bool { NNRoutePresentation.isSlot(slot) }
    /// A presented route's entry: the entry whose page the document's `children` chain shows under it.
    weak var under: NNPage?
    /// The segments the document's `children` chain shows while this entry is on top: a presented route's are the page's
    /// under it (its own content is in its boundary), a modal route's are already.
    var shownSegments: NNSegmentPath? { under?.shownSegments ?? segments }
    /// How the entry was opened (a tab's anchor makes a cold launch's first page a pushed entry above it).
    var entry: Entry
    /// The content this entry replaced at `depth` (the previous entry's), parked with its islands while this entry is
    /// shown; going back puts it back. Nil for the first entry.
    var below: NNElement?
    /// Its navigation played a view transition (NNViewTransition): a back swipe goes back with one too.
    var viewTransitioned = false
    /// Its content is in the document (or parked under a later entry): its first render swapped it in.
    var isMounted = false
    /// A navigation opened it and it has not committed yet: Next's navigation is a transition that commits when the
    /// destination renders (its content or its own loading state); here its first frame with a payload, with no island it
    /// mounted waiting outside every Suspense boundary (`holdMark`: NNIslandsRuntime.holdCount when it opened). Until
    /// then next/navigation's pending transitions wait (NNRouter.navigationStarted) and a later navigation supersedes it,
    /// unless an island mounted since it opened made it (`islandMark`: NNIslandsRuntime.lastHandle then; the page's own
    /// call commits it first: NNRouter.navigationFrom), or it is an in-place entry (`inPlace`: never superseded).
    var awaitsCommit = false
    var holdMark = 0
    var islandMark = 0
    /// Shows content Next's back/forward cache kept (NNRouter.mount): only a complete payload renders over it, or what a
    /// navigation cached (its static stage, holes pending) when `keptStateInBoundaries` is false.
    var restoredState = false
    /// The kept content holds client state inside a `<Suspense>` boundary (NNNode.holdsStateInBoundaries): a payload with
    /// pending holes would drop it (Chrome keeps it), so the page waits for the complete one.
    var keptStateInBoundaries = true
    /// What a link to the entry below found here (NNRouter.go showed what a navigation cached instead): shown again when
    /// the request for its holes fails.
    var keptPayload: NNRoutePayload?
    /// The same page as the entry it followed, at another URL (other search params; NNRouter.showInPlace): its renders
    /// replace that entry's content in place, islands adopted (they keep their state, as Next keeps the page's client
    /// components mounted); nothing is parked under it, so going back re-renders the previous entry's payload in place.
    var inPlace = false
    /// A tab's first page (`.tab`): its first render hands the content it replaced (the tab shown before, parked with
    /// its islands on `parkedRoute`) to that tab's stack.
    var parksInto: ((NNElement?) -> Void)?
    var parkedRoute: String?
    /// A pushed entry with nothing to show when it opened (no prefetch, App Shell or loading state): what shows stays
    /// until its first payload, as Chrome keeps the old page while a navigation waits (its link's useLinkStatus is
    /// pending meanwhile; Android NNNavigator's prepared swap). `before` runs right before that payload goes in, with it
    /// (the push's picture of the leaving content; the view transition's pairs: the named boundaries it brings), `after`
    /// once it is in (the push animation or view transition, the scroll).
    var heldMount: (before: (NNRoutePayload) -> Void, after: () -> Void)?
    /// Dev: a held push whose payload came before its stylesheets or client modules (NNRouter.retryHeld): its scope.
    var awaitsParts: Scope?
    /// A held entry `forward()` opened: shown as a traversal (NNRouter.didShow `traverse`) when its payload comes.
    var forwarded = false
    /// When a push's hold began (CACurrentMediaTime): its wait goes to the dev client when its payload goes in (a tap
    /// that waited long on a route without a loading.tsx: the dev button's hint).
    var heldSince: CFTimeInterval?
    /// router.replace() to another page (NNRouter.slidesReplace): the entry this one takes the place of. It stays below,
    /// shown, until this one's first payload goes in (Next keeps the page until the navigation commits), and leaves the
    /// history right before that (NNRouter.leaveReplaced), so the push animation leaves no entry of it behind.
    var replaces: NNPage?
    /// How the replaced entry left, for this one's first mount and `settleReplaced` after it: `content`: the entry below
    /// is back in the document, what the replaced one showed freed when the animation ended; `root`: there is none below;
    /// `under`: in a layout both share, this one takes over what the replaced one covered.
    enum Replaced { case content(NNElement?), root(NNPage), under(NNPage) }
    var replaced: Replaced?
    /// It took a replaced entry's place: a later navigation before it commits takes its place, never the entry's below.
    var tookPlace = false
    /// The route of the content its first mount parks: the replaced entry's, else the entry's below.
    var parkedBelow: String? {
        switch replaced {
        case .root(let old)?, .under(let old)?: return old.route
        default: return router?.pages.dropLast().last?.route
        }
    }
    /// Its content was on screen once (its navigation's animation began): a redirect before that is the navigation's own
    /// answer, the page it was opened from still shows.
    var hasEntered = false
    /// Navigations from client children while the first segment mounts. The route event goes first.
    var afterMount: [() -> Void]?
    /// It showed its whole content before the payload it got last (a redirect() in that one: of a page the user saw; false:
    /// of a navigation whose loading state or first rows show, which slid in already).
    private(set) var hadContent = false
    /// The scroll offset to restore when the entry is shown again (saved when a later entry covers it).
    var scrollOffset: CGPoint?
    /// The route-scoped sheets the document showed this entry with, recorded when another entry went over it: going back
    /// puts them back (NNDocument.showSheets; another root layout's page may have started a new set meanwhile).
    var sheets: NNDocument.ShownSheets?
    /// Next's scroll after the navigation that opened this entry is still to come (NNRouter.segmentScroll): what it
    /// rendered has no box yet.
    var autoscroll = false
    /// That scroll's start: the page offset the navigation left (nil: where it is), and `scroll: false` (only that).
    var autoscrollFrom: CGPoint?
    var autoscrollKeeps = false
    /// Dev: the server changed while this page was not on top; refetch when it shows again.
    var isStale = false
    /// The proxy served this page's URL as another page (NNRouteTable.proxyChoseAnotherPage: a signed-out landing for a
    /// signed-in page): what it shows is that request's, not the URL's.
    var proxyChoseAnotherPage = false
    /// OTA: the app switched to a deployment with other client files for this page while it was not on top (Q20): its
    /// parked content and a payload that waited for it are the old deployment's, never shown with the new code.
    var clientChanged = false
    /// A modal route's entry whose URL is no longer intercepted from the page under it (SPEC §15.7): the app switched to
    /// a deployment without its intercepting route there (removed, moved to another page or slot), or the server answered
    /// with the URL's full page. Shown again (or now, when it is on top), it is that full page (NNRouter.showFullPage).
    var lostInterception = false
    /// One-shot: runs after the next layout pass with content (the launch marks content-ready from it).
    var onNextLayout: (() -> Void)?
    /// `-NNNavTimings YES`: the navigation that opened this page, timed to its first and its complete content.
    var timing: NNNavTimings?
    /// next-native.config.json `bench`: the navigation's screen mark (NNScreenMarks).
    var screenMark: NNScreenMarks.PageMark?
    #if DEBUG
    /// When the current content reached the screen (ms since 1970, first frame after its layout); for automation.
    private(set) var renderedAt: Double?
    #endif

    private(set) var payload: NNRoutePayload?
    private(set) var source: Source = .none
    /// The `.loading` payload shown is rows a response streamed (or a prefetched shell), not the route's loading state.
    private var rows = false
    /// Bytes of the payload on screen (a refetch with identical bytes is not re-rendered, `isShowing`).
    private(set) var payloadBytes: FlightPayloadBytes?
    typealias Held = (payload: NNRoutePayload, bytes: FlightPayloadBytes?)
    /// The entry's complete payload (shown, not a loading state): what forward() to it renders again without a request,
    /// as Next's history traversal reads its back/forward cache at any age (bfcache.ts readFromBFCache; NNRouter.forward;
    /// Android NNScreen.heldPayloads). An in-place entry's: the whole page's; another's: complete at its depth. None
    /// shown before the last invalidation (`payloadVersion`; Next reads its current bfcache version only).
    var heldPayload: Held? {
        guard let payload, source != .loading, source != .error, let router, payloadVersion == router.heldVersion else { return nil }
        guard inPlace ? payload.isComplete && payload.isPartial != true : NNClientCache.traversalServes(payload, depth: depth, slot: slot) else { return nil }
        return (payload, payloadBytes)
    }
    /// The router's `heldVersion` when the payload was shown (Next's currentBfCacheVersion at its write).
    private var payloadVersion = 0
    /// A payload that arrived while the entry was parked: rendered when it is shown again.
    private var waiting: (payload: NNRoutePayload, bytes: FlightPayloadBytes?, source: Source, scope: Scope, rows: Bool)?
    /// When the current payload was rendered (`afterOnScreen`).
    private var shownAt: CFTimeInterval = 0
    /// The entry's status while it has no content: loading, or an error with its retry.
    private var status: (error: String, retry: (() -> Void)?, button: String)?
    private var loading = false

    init(route: String, segments: NNSegmentPath?, depth: Int, entry: Entry) {
        self.route = route
        self.segments = segments
        self.depth = depth
        self.entry = entry
        ownNextUrl = NNRouteTable.split(route).path
    }

    /// The entry is the one on screen.
    var isTop: Bool { router?.top === self }

    /// It shows content of its own, which the user may be using: anything but nothing or the route's loading state
    /// (rows a response streamed and a prefetched shell count). A page another deployment answered keeps it; one without
    /// gets an error with a retry when that deployment cannot be adopted (SPEC §15.1).
    var showsContent: Bool { payload != nil && (source != .loading || rows) && source != .error }

    /// It shows its route's loading state (not rows a response streamed, nor a prefetched shell).
    var showsLoadingState: Bool { payload != nil && source == .loading && !rows }

    /// It shows nothing yet, its loading state or rows so far, or its error page: what a failed request replaces with
    /// the error page (NNRouter.showError).
    var awaitsPayload: Bool { payload == nil || source == .loading || source == .error }

    /// It shows a prefetched shell whose segment still has holes (a dynamic page's loading.tsx from a prefetch): a failed
    /// request shows the error page in its place, as for a loading state (never a loading state left for good).
    var showsPrefetchHoles: Bool {
        source == .prefetch && payload.map { !NNRouter.isComplete($0, depth: depth, slot: slot) } == true
    }

    /// The error page's message, the depth of the segment it shows in and whether it has a retry (NNRouter.showError):
    /// shown again, dimmed, while a retry's request is on its way.
    var errorShown: (message: String, depth: Int, retry: Bool)?
    /// A retry's request is on its way (NNRouter.retry): the automatic retries wait for it.
    var retryInFlight = false

    /// It shows nothing complete of its own (nothing, a loading state, rows so far, a shell with holes, its error page):
    /// an answer from another deployment leaves it waiting (NNDeployments: G2 / G1).
    var waitsForContent: Bool { payload.map { !completes($0, source: source) } ?? true }

    /// What the entry shows is a loading state or the rows streamed so far, and its request has not failed.
    var isStreaming: Bool { source == .loading && status == nil }

    /// Renders a payload into the screen if the entry is shown (scroll position kept), else keeps it for later; a loading
    /// state has no `bytes`. `rows`: a `.loading` payload that is rows a response streamed or a prefetched shell.
    func show(_ payload: NNRoutePayload, bytes: FlightPayloadBytes?, source: Source, scope: Scope = .segment, rows: Bool = false) {
        var payload = payload
        if let old = keepsSlotsOf { payload.tree = NNSegments.keepingDefaults(payload.tree, from: old.tree) }
        isStale = false
        payloadVersion = router?.heldVersion ?? 0
        guard isTop || router?.isUnderTopModals(self) == true, let router, router.screen != nil else {
            if let earlier = waiting, earlier.scope == .route, scope == .segment {
                waiting = (payload, bytes, source, .route, rows) // a refresh waited: the whole tree still renders
            } else {
                waiting = (payload, bytes, source, scope, rows)
            }
            self.payload = payload
            self.source = source
            self.rows = rows
            payloadBytes = bytes
            return
        }
        hideStatus()
        waiting = nil
        if source != .error, source != .stored { retryInFlight = false } // (an answer: no retry is waited for)
        hadContent = showsContent && self.payload.map { NNRouter.isComplete($0, depth: depth, slot: slot) } == true
        payloadBytes = bytes
        self.payload = payload
        self.source = source
        self.rows = rows
        let complete = completes(payload, source: source)
        if complete, NNSplash.waitsForContent { NNFirstFrame.after { [weak self] in NNSplash.contentShown(self) } } // until: content
        timing?.willShow(payload, source: source, complete: complete)
        screenMark?.willShow(payload, source: source, complete: complete)
        let renderStart = CACurrentMediaTime()
        router.render(self, payload, scope: scope)
        if NNSplash.holdsPaint { NNSplash.painted(self, payload) } // a launch's splash, until its route paints
        timing?.rendered((CACurrentMediaTime() - renderStart) * 1000)
        shownAt = CACurrentMediaTime()
        router.dev?.routerDidRender(router)
        router.commitWhenShown(self)
    }

    /// Whether `payload` completes what this entry shows: not a loading state or an ISR fallback, and no hole left in
    /// what it shows: the entry's segment (a navigation keeps the app's own layouts, so a static shell whose holes are all
    /// in the layouts, such as a cart count, is complete for it), or for the whole tree a complete, non-partial payload.
    func completes(_ payload: NNRoutePayload, source: Source) -> Bool {
        guard source != .loading, source != .error, !payload.isFallback else { return false }
        if depth > 0, NNSegments.content(payload, depth: depth, slot: slot) != nil { return NNRouter.isComplete(payload, depth: depth, slot: slot) }
        return payload.isComplete && payload.isPartial != true
    }

    /// The entry is the top one again (going back): a payload that arrived meanwhile renders now, its status shows; an
    /// entry without one hides the status the screen shows (the spinner of an entry popped while it loaded: a document's
    /// navigation, NNRouter.leave; Back during a load).
    func didBecomeTop() {
        if clientChanged { waiting = nil }
        if let (payload, bytes, source, scope, rows) = waiting { return show(payload, bytes: bytes, source: source, scope: scope, rows: rows) }
        if let status { screen?.showError(status.error, button: status.button, retry: status.retry) } else if loading { screen?.showLoading() } else { screen?.hideStatus() }
    }

    /// Records what the screen shows for this entry after a restore (going back put its parked content back).
    func restored() {
        shownAt = CACurrentMediaTime()
    }

    /// The router rendered this entry's payload itself, the first time it shows (a tab's anchor, shown by going back to
    /// it): it is mounted, and the payload that waited for it is what shows now.
    func didRenderFirstTime() {
        isMounted = true
        waiting = nil
        shownAt = CACurrentMediaTime()
    }

    /// Runs `action` (which replaces what the page shows) once the payload rendered last has been on screen: at the next
    /// display-link tick if it was rendered moments ago (a shell shown on the tap, then the response a few ms later),
    /// else right away. Each payload shown gets at least one frame.
    func afterOnScreen(_ action: @escaping () -> Void) {
        if held != nil { held?.append(action); return }
        if CACurrentMediaTime() - shownAt > 0.05 { return action() }
        NNFirstFrame.after(action)
    }

    /// Dev: what the router's responses bring for this page waits here while set (a launch from the dev cache, until
    /// the bundle check: NNDevClient), then `release` renders it.
    var held: [() -> Void]?

    func release() {
        let actions = held ?? []
        held = nil
        actions.forEach(afterOnScreen)
    }

    /// Whether `data` is the payload on screen, byte for byte (a compressed bundle payload is decoded to compare).
    func isShowing(_ data: Data) -> Bool {
        guard !reloads, screen?.showsIslandError != true, let bytes = payloadBytes, bytes.count == data.count else { return false }
        if let plain = bytes as? FlightDataBytes { return plain.data == data }
        return bytes.read(0..<bytes.count).elementsEqual(data)
    }

    /// Spinner, shown only if loading takes long enough to notice.
    func showLoading() {
        loading = true
        status = nil
        if isTop { screen?.showLoading() }
    }

    /// A message over the (empty) page, which also hides a loading state; tapping it or its `button` calls `retry`.
    func showError(_ message: String, button: String = "Try again", retry: (() -> Void)?) {
        if heldMount != nil { router?.mountHeld(self) } // (over the entry's own empty page, not the one it left)
        loading = false
        status = (message, retry, button)
        if isTop { screen?.showError(message, button: button, retry: retry) }
        if awaitsCommit { awaitsCommit = false; router?.settleNavigations() } // (an error ends its navigation, as an error.tsx would)
    }

    private func hideStatus() {
        loading = false
        status = nil
        screen?.hideStatus()
    }

    /// A navigation's `#id`: scrolled to once the page shows that element (NNRouter.scrollToFragment).
    var fragment: String?

    /// One same-document history entry of this page (NNRouter+Fragments): a fragment link, `location.hash`,
    /// `router.push('#x')` or `history.pushState` adds one over the page, without a new screen or a fetch. `url`: the
    /// route with its fragment (pushState's URL); `scroll`: where the page was when the entry was left.
    struct DocumentEntry { var url: String; var scroll: CGPoint?; let id = UUID().uuidString }
    // The first entry survives a forward traversal, even though its NNPage is new.
    var historyKey: String { documentEntries[0].id }
    /// This page's same-document entries (one: the page as it was opened) and the one shown.
    lazy var documentEntries = [DocumentEntry(url: route, scroll: nil)]
    var documentIndex = 0
    /// The shown entry's URL: the route, with the fragment the page was opened or scrolled to.
    var url: String { documentEntries[documentIndex].url }
    /// `fragment` comes from a link (its element becomes `:target`), not from Next's router.
    var fragmentSetsTarget = true
    /// The fragment whose element became `:target` before the live payload: that payload's elements replace the
    /// prefetched or bundled ones (the scroll stays), so `:target` moves to the new element on the layouts until then.
    var targetUntilLive: String?

    /// The entry shown is at `#hash` (a deep link's fragment): the URL carries it and the page scrolls to its element once
    /// a layout shows it (screenDidLayout), `:target` as for a link.
    func opens(at hash: String) {
        documentEntries[documentIndex].url = NNRouter.withoutHash(documentEntries[documentIndex].url) + "#" + hash
        fragment = NNRouter.decoded(hash)
        fragmentSetsTarget = true
    }

    /// A navigation to a new URL drops the entries forward of the one shown (as a browser's history does).
    func dropForwardDocumentEntries() {
        if documentIndex + 1 < documentEntries.count { documentEntries.removeSubrange((documentIndex + 1)...) }
    }

    /// A cached page can finish layout synchronously, before the navigation resets the offset.
    /// Try again after entry even when there will be no further layout. A held mount waits for its own content.
    func scrollToPendingFragment() {
        guard fragment != nil, isMounted, afterMount == nil else { return }
        screen?.document.flushForRead()
        applyFragment()
    }

    private func applyFragment() {
        guard afterMount == nil else { return }
        let final = source == .live || source == .visited
        if let f = fragment, router?.scrollToFragment(f, target: fragmentSetsTarget) == true || final {
            fragment = nil
            if fragmentSetsTarget, !final { targetUntilLive = f }
        } else if let f = targetUntilLive {
            router?.retarget(f)
            if final { targetUntilLive = nil }
        }
    }

    /// The screen laid out what this entry shows (the router calls it for the top entry).
    func screenDidLayout() {
        timing?.didLayout()
        applyFragment()
        router?.segmentScroll(self)
        screenMark?.didLayout(screen)
        if NNSplash.pendingRoot != nil { NNSplash.liftRoot() } // a Splash.Root of the first page: over everything
        if let action = onNextLayout {
            onNextLayout = nil
            action()
        }
        #if DEBUG
        NNFirstFrame.after { [weak self] in self?.renderedAt = Date().timeIntervalSince1970 * 1000 }
        #endif
    }
}

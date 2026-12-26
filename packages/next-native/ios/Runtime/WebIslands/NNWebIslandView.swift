// The native view of an `nn-web` element (src/runtime/web-proxy.js renders it for a web island): a transparent
// WKWebView whose box stands in for the component's root element(s) (the page's metrics, island.js `islandMetrics`): the
// content's max-content width, or the available width when it fills it; the height its content reports through a
// ResizeObserver, or a percentage of the parent's (`h-full`); no box when nothing is in flow. Portals and fixed boxes on
// screen move the page to an overlay layer over the screen's viewport (NNWebOverlayHost) until they are gone. Props arrive as JSON in the element's `props`; the page gets the root's `html`/`body` classes and
// the element's inherited text style (at mount, and again when a theme change restyles it), so the island looks like
// the native page around it. Function props called on the web side become `webCall` events of the element ({fn, args,
// callId}); JS answers with `__nn.webReply`.

import os
import UIKit
import yoga

final class NNWebIslandView: UIView, NNHostedElementView, NNKeyboardField {
    private weak var element: NNElement?
    private weak var document: NNDocument?
    /// Arrives asynchronously when the page is opened from another island's (NNWebIslands).
    private(set) var webView: UIView?
    let module: String
    private var ready = false
    private var mounted = false
    private var sentProps: String?
    /// The inherited text style the page's container has (inheritedCSS): sent at mount and whenever it changes.
    private var sentStyle: String?
    /// What `html:has(…)` rules find in the app's document, as the page mirrors it (rootHas, as JSON).
    private var sentRootHas = "[]"
    /// The ancestors' attributes the page has (ancestors, as JSON): sent at mount, and again when one changed.
    private var sentAncestors: String?
    /// The style table's island queries the page answers (`queries`), as sent at mount.
    private var sentQueries: [String] = []
    /// <html>'s theme as the page has it (rootTheme, sent at mount and on every change): for the automation tree.
    private var sentTheme: [String: Any] = [:]
    /// The screen's CSS viewport the page last got ([width, height]: island.js / viewport.js `setViewport`).
    private var sentViewport: [CGFloat] = []
    private var style: NNComputedStyle?
    private var contentHeight: CGFloat
    /// What the page's content does in the parent (island.js `islandMetrics`); the module's last until the page reports.
    private(set) var metrics: NNWebIslands.Metrics?
    /// The overlay layer the page is in while its portals or fixed boxes are on screen.
    private var overlayHost: NNWebOverlayHost?
    private weak var promotionSnapshot: UIView?
    private var fixedZ: CGFloat?
    private var sentOverlayBox: CGRect?
    /// The scroll views around the island while its page is in the overlay layer: a scroll moves its box there.
    private var overlayScrolls: [NSKeyValueObservation] = []
    /// The page draws portals or fixed boxes while the island is out of the window (didMoveToWindow).
    private var overlayAway = false
    /// How far the page's in-flow content draws outside the box (island.js `outset`: a carousel's `-left-12` buttons): the
    /// page is that much larger around it, and the rects there (the box's coordinates) take touches.
    private var ink: UIEdgeInsets = .zero
    private var inkRects: [CGRect] = []
    /// While a popup's trigger is pressed (overlays.js `reach`): the page grows down to the screen's bottom in place (a
    /// move during the touch would cancel it), so its popup is first positioned with the room below its anchor.
    private var reach: CGFloat = 0
    /// The box size the page last got (island.js `box`): a filled container (`h-full`) takes its height, the container
    /// grown by the ink its width, not WebKit's viewport, which follows the frame late or not at all (zero: not sent yet).
    private var sentBox: CGSize = .zero
    private var rendered = false
    /** The current page rendered the island once (a new page reports its empty container first). */
    private var pageRendered = false
    private var scriptIndicator: UIActivityIndicatorView?
    private var revealed = false
    /// ms since process start of the last props update sent, until the page reports it rendered
    private var updateSent: Double?
    /// The page's focused field ([x, y, w, h] in its CSS px; fields.js `field`), nil while none has focus.
    private var pageField: CGRect?
    /// The focused field in the island's coordinates: what NNKeyboard keeps above the keyboard.
    var fieldRect: CGRect? { pageField.flatMap { r in webView.map { $0.convert(r, to: self) } } }
    /// Scroll views around the island whose panning a touch in the page claimed (island.js `claimTouches`).
    private var heldScrollViews: [UIGestureRecognizer] = []
    /// The page's boxes a back swipe does not start over (island.js `watchSwipeHolds`: `touch-action` without pan-x, a
    /// horizontal scroller, a range input, its own touch drag), in the page's CSS px.
    private var swipeHolds: [CGRect] = []
    /// The page claimed the touch under way (island.js `claimTouches`), until it ends.
    private var touchClaimed = false

    /// Whether the content back swipe may start at `p` (this view's coordinates): not where the page holds the touch, as
    /// over native boxes (NNRouter.contentSwipeTakes), nor once the page claimed the touch (a prevented touchstart).
    func letsSwipe(at p: CGPoint) -> Bool {
        guard !touchClaimed else { return false }
        let q = convert(p, to: webView ?? self) // (the page's viewport is the web view's bounds)
        return !swipeHolds.contains { $0.contains(q) }
    }
    /// ms since process start: element created (the island's mount), for time-to-visible
    let created = NNBenchMarker.msSinceProcessStart()

    static func make(for el: NNElement, document: NNDocument) -> NNWebIslandView? {
        el.tag == "nn-web" ? MainActor.assumeIsolated { NNWebIslandView(element: el, document: document) } : nil
    }

    private init(element: NNElement, document: NNDocument) {
        self.element = element
        self.document = document
        module = element.props["module"]?.string ?? ""
        contentHeight = NNWebIslands.shared.heights[module] ?? 0
        // another instance's metrics, but not "nothing in flow": an absent island is 0 × 0 and would never mount to
        // report its own (base-ui docs' Demo islands, one per demo: one rendering nothing hid every later one on iOS)
        metrics = NNWebIslands.shared.metrics[module].flatMap { $0.empty ? nil : $0 }
        super.init(frame: .zero)
        NotificationCenter.default.addObserver(self, selector: #selector(rootThemeChanged), name: NNRuntime.deviceChanged, object: nil)
        isOpaque = false
        NNWebIslands.shared.timings.append("createdAt", created)
        requestPage()
        #if DEBUG
        Self.live.add(self)
        #endif
    }

    /// A page from NNWebIslands: at once, or when the island comes near the screen (its pool: NNWebIslands.openWaiting).
    private func requestPage() {
        NNWebIslands.shared.webView(for: self) { [weak self] webView, ready in
            guard let self else { return }
            self.webView = webView
            self.ready = ready
            sizeWebView()
            addSubview(webView)
            mountIfReady()
        }
    }

    /// NNWebIslands' pool: the page goes back (more than a screen away, for an island nearer the screen) and the island
    /// waits for one again; its box keeps its height, and it mounts again, with its props, when it comes near: its own
    /// state starts over, as a virtualized list's rows (Android's releaseToPool). False: its page is in the overlay layer.
    /// `again` false: no page is asked for until the island is in a window again (releaseAway).
    func releasePage(again: Bool = true) -> Bool {
        guard let webView, overlayHost == nil, !overlayAway else { return false }
        if scrollingWith != nil { scroll(with: nil) } // (its observers off the page another island may get)
        finishReturn(returnID)
        self.webView = nil
        webView.removeFromSuperview()
        NNWebIslands.shared.forget(webView, reuse: again)
        pageWillReload()
        sentProps = nil
        sentStyle = nil
        sentAncestors = nil
        if again { requestPage() } else { awayReleased = true }
        return true
    }

    /// Its page went while the island was out of sight (releaseAway); it asks for one when it is in a window again.
    private var awayReleased = false
    /// When it last left the window (a timer of an earlier leave does nothing).
    private var awaySince: CFTimeInterval = 0

    /// Out of the window since NNWebIslands.awaySeconds (its screen covered by a push, another tab shown): the page
    /// goes, its memory with it (WebKit ends the web content process with its last page: a map's 100-250 MiB,
    ///), and the island mounts again with its props when it is back (Android's
    /// NNWebIslandView.onVisibilityAggregated). A popped screen's islands go with their elements (deinit). Only when its
    /// screen is away too (screenAway): an island its own shown page hides keeps its page and state, as on the web.
    func releaseAway() {
        guard window == nil, screenAway, CACurrentMediaTime() - awaySince >= NNWebIslands.awaySeconds - 0.1 else { return }
        guard let page = webView, releasePage(again: false) else { return }
        // WebKit suspends the web content process of a page out of a window, and a page closed then leaves its process
        // (and its memory) behind (memory-soak's finding for evicted pages): the page closes hidden in the window, its
        // process awake (passThrough's pass, kept a moment), and the process ends with it
        guard let window = UIApplication.shared.connectedScenes.lazy.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first else { return }
        page.isHidden = true
        window.insertSubview(page, at: 0)
        DispatchQueue.main.asyncAfter(deadline: .now() + NNWebIslands.closeAwakeSeconds) {
            page.removeFromSuperview()
            NNWebIslands.shared.spareAfterRelease()
        }
    }

    /// Its screen is away: the island's element left the document with the segment a navigation parked (a push, a tab
    /// shown in its place: NNRouter swaps segments within one screen), or the screen itself (the document's controller)
    /// is out of the window. Not when only its own box left the window (`display: none`, a collapsed section, a hidden
    /// panel of a shown page: the web keeps that component, its inputs and timers; React's <Activity mode="hidden">
    /// hides with display: none to keep them; juno-map-memory-skeptic §2). Android: NNWebIsland.inDocument + parked.
    private var screenAway: Bool {
        guard let element, let document else { return true }
        var top = element
        while let p = top.parent { top = p }
        if top !== document.root { return true }
        return (document.delegate as? UIViewController).map { $0.viewIfLoaded?.window == nil } ?? true
    }

    #if DEBUG
    /// The DOM suite's page: a plain view standing in for a WKWebView (its command-line binary loads no web pages).
    func adoptPageForTests(_ page: UIView) { webView = page; addSubview(page) }

    /// Its page rendered the island (NNTestScript `islands`).
    var showsContent: Bool { webView?.isHidden == false && pageRendered } // (a hidden page shows nothing: maplibre-island-blank-ios)

    /// In the window and not shown yet (no page, not rendered, or not revealed at its content's height): NNTestScript
    /// `islands` with `wait` answers once none is left (Android: NNWebIslandView.loading).
    var loading: Bool { distanceToScreen == 0 && !(showsContent && (revealed || contentHeight <= 0)) }

    /// The `nn-web` element it stands for (NNTestScript `islands`).
    var hostElement: NNElement? { element }

    /// Dev builds: the island views made (NNDevClient lists those in the window, the screen's, in its notice).
    static let live = NSHashTable<NNWebIslandView>.weakObjects()
    #endif

    /// Out of the window (its page navigated away: the view may live on a while) the overlay layer, which is the
    /// screen's, not under the island, goes too; the page's popup stays open and is in the layer again when the island
    /// is back in a window.
    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil, overlayHost != nil {
            leaveOverlay()
            overlayAway = true
        } else if window != nil, overlayAway {
            overlay([], drawn: true, promoted: false)
        }
        // away (a push): the page keeps its viewport and its scroll, as a browser's page nobody looks at (the mode off, its
        // document went to 0 and its viewport became the whole box: a scroll event and every reveal while away); the
        // observers go (the page scroll view out of a window changes its insets) and come back in sizeWebView
        if window == nil, scrollingWith != nil { pauseScrolling() }
        if window != nil { setNeedsLayout() } // (it may scroll with the page again: sizeWebView)
        if window != nil, webView == nil { NNWebIslands.shared.islandMoved() } // (a virtualized row's island: near now)
        if window == nil, webView != nil { awaySince = CACurrentMediaTime(); NNWebIslands.shared.away(self) }
        if window != nil, awayReleased { awayReleased = false; requestPage() }
        #if DEBUG
        NNDevClient.shared?.webIslandsChanged()
        #endif
    }

    /// pt between the box and the window's bounds (0: on screen); infinite out of a window (NNWebIslands opens the
    /// nearest islands' pages first).
    var distanceToScreen: CGFloat {
        guard let window else { return .infinity }
        let r = convert(bounds, to: window), w = window.bounds
        return max(max(w.minY - r.maxY, r.minY - w.maxY), max(w.minX - r.maxX, r.minX - w.maxX), 0)
    }

    /// On screen, with a height (an island of no height yet, its page not loaded, is not known to be: Android's onScreen).
    var onScreen: Bool { bounds.height > 1 && distanceToScreen == 0 }

    required init?(coder: NSCoder) { fatalError("not used") }

    deinit {
        let held = heldScrollViews
        let webView = webView, host = overlayHost
        MainActor.assumeIsolated {
            host?.removeFromSuperview()
            held.forEach { $0.isEnabled = true }
            if let webView { NNWebIslands.shared.forget(webView) }
        }
    }

    // MARK: - Layout

    /// The content's sizing in the parent: its max-content width (Yoga clamps it to the available width), the available
    /// width when it fills it; the height of the content. Until the page reports: an iframe's (the width it is given, 300
    /// when it has to choose).
    override func sizeThatFits(_ size: CGSize) -> CGSize {
        // an island that rendered nothing in flow (a closed dialog: its content is a portal) takes no room, as the
        // component takes none on the web; the page keeps its last width (sizeWebView) and grows it again with content
        let bounded = size.width.isFinite && size.width < .greatestFiniteMagnitude
        // A previous page may have rendered nothing. Reserve space only while the
        // new page waits, without writing the indicator's height to the module cache.
        if scriptIndicator != nil {
            let width: CGFloat
            if let m = metrics, !m.empty {
                width = m.fillsWidth && bounded ? Self.filled(size.width, m) : m.width
            } else {
                width = bounded ? size.width : 300
            }
            return CGSize(width: width, height: max(36, contentHeight, metrics?.minHeight ?? 0))
        }
        // content that fills the height (`h-full`) where the box's height is not set (adjust): as tall as it is unfilled,
        // CSS's auto, not what the page reports, which is its container's height = this box's, fed back (a box once too
        // tall, too short or 0 px stayed so: shadcn-admin's chart cards, ios-island-chart-collapse)
        if let m = metrics, !m.empty, m.fillsHeight > 0, m.grow == 0, m.minHeight > 0 {
            return CGSize(width: m.fillsWidth && bounded ? Self.filled(size.width, m) : m.width, height: m.minHeight)
        }
        if metrics?.empty == true || rendered && contentHeight == 0 { return .zero }
        guard let m = metrics else { return CGSize(width: bounded ? size.width : 300, height: contentHeight) }
        return CGSize(width: m.fillsWidth && bounded ? Self.filled(size.width, m) : m.width, height: contentHeight)
    }

    /// The width content that fills it takes of `available`: all of it, up to where it stops growing (`maxWidth`).
    static func filled(_ available: CGFloat, _ m: NNWebIslands.Metrics) -> CGFloat {
        m.maxWidth > 0 ? min(available, CGFloat(m.maxWidth)) : available
    }

    /// The UA style of its `nn-web` (NNDocument.resolveStyles): out of flow when nothing is in it (no gap, no room), the
    /// parent's height in the fraction the content fills when it fills it and the parent's height is definite (definiteHeight:
    /// tailadmin's `h-53` map, portfolio's `h-[100px]` grid, a map in a `flex-1` area; elsewhere the content's, as CSS's auto); in a column parent
    /// the roots' flex-grow (chatbot's `flex-1` message list: the column's free height, its content all absolute).
    func adjust(_ s: inout NNComputedStyle) {
        guard let m = metrics else { return }
        if m.empty {
            s[.position] = .keyword("absolute")
            // A page-level absolute root applies its own top in the promoted WebView.
            // Start the empty host at the page origin, not after its preceding siblings.
            if m.body != nil { s[.top] = .number(0) }
        } else if m.grow > 0, s[.flexGrow].number ?? 0 == 0 {
            // the basis: not the content's height, which is the filled container's once it fills (no feedback), but its
            // minimum (island.js `minHeight`, measured unfilled; 0 when it scrolls: `flex-1`'s 0), also its min-height as a
            // flex item's `min-height: auto` (shadcn's NavigationMenu: 0 px in a column of no definite height). Yoga sizes
            // such a column by the bases alone.
            let minimum = s[.minHeight] == .keyword("auto") ? m.minHeight : 0
            s[.flexGrow] = .number(m.grow)
            s[.flexBasis] = .number(minimum)
            if minimum > 0 { s[.minHeight] = .number(minimum) }
        }
        else if m.fillsHeight > 0, s[.height].number == nil, let parent = Self.layoutParent(element), Self.definiteHeight(parent) {
            s[.height] = .percent(m.fillsHeight * 100)
            // in-flow content taller than a parent sized by flex or a percentage keeps its height, as on MAIN (Chrome: the
            // flex item's `min-height: auto` grows it, or the overflow scrolls): only absolute content (minHeight 0) is
            // the parent's height alone. A px parent keeps the root at its height (MAIN's)
            if m.minHeight > 0, s[.minHeight] == .keyword("auto"), parent.style?[.height].number == nil { s[.minHeight] = .number(m.minHeight) }
        }
        else if m.fillsHeight > 0, m.minHeight > 0, s[.minHeight] == .keyword("auto") {
            // in a parent of auto height the content is as tall as it is unfilled (`h-full` of auto is auto), never the
            // box's own height fed back (island.js `minHeight`: a resizable group's `h-full min-h-32` was 0 px)
            s[.minHeight] = .number(m.minHeight)
        }
        // content that fills the width (a `w-full` root) is `width: 100%`, as the root is: a row's flex item takes the row
        // (its flex base size; measured without a width, a row item's basis is the content's max-content width)
        if !m.empty, m.fillsWidth, s[.width] == .keyword("auto") { s[.width] = .percent(100) }
        // where it stops growing (island.js `maxWidth`: `w-full max-w-[384px]`) the box does too, and the parent places it
        // (Edge's login form in a `justify-center` row: centred, not at the row's left edge)
        if !m.empty, m.fillsWidth, m.maxWidth > 0, s[.maxWidth] == .keyword("none") { s[.maxWidth] = .number(m.maxWidth) }
        // the roots' outer margins (island.js `margins`): they collapse with the siblings' as the roots' would
        if !m.empty, m.margins.count == 2 {
            if m.margins[0] > 0, s[.marginTop].number ?? 0 == 0 { s[.marginTop] = .number(m.margins[0]) }
            if m.margins[1] > 0, s[.marginBottom].number ?? 0 == 0 { s[.marginBottom] = .number(m.margins[1]) }
        }
    }

    /// CSS's definite height, which a percentage resolves against (Sizing §4.1, Flexbox §9.8): a length; a percentage
    /// of a definite height (the root's: the viewport's); an absolutely positioned box with both insets; a flex item of a
    /// column container of definite height (its flexed size: a map in a `flex-1` area) or stretched in a single-line
    /// row container of definite height (a `flex h-screen` row). Yoga resolves the island's % against those sizes.
    static func definiteHeight(_ e: NNElement) -> Bool {
        guard let s = e.style else { return false }
        let parent = layoutParent(e)
        switch s[.height] {
        case .number: return true
        case .percent: return parent.map(definiteHeight) ?? true
        default: break
        }
        if ["absolute", "fixed"].contains(s[.position].keyword ?? "") {
            return s[.top].keyword == nil && s[.bottom].keyword == nil
        }
        guard let parent, let p = parent.style, p[.display].keyword?.hasSuffix("flex") == true, definiteHeight(parent) else { return false }
        if p[.flexDirection].keyword?.hasPrefix("column") == true { return true }
        let align = s[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? p[.alignItems].keyword ?? "normal"
        return p[.flexWrap].keyword == "nowrap" && (align == "stretch" || align == "normal")
    }

    /// The element whose box lays it out (wrappers and `display: contents` see through).
    private static func layoutParent(_ element: NNElement?) -> NNElement? {
        var p = element?.parent
        while let cur = p, cur.style?[.display].keyword == "contents" || NNElement.wrapperTags.contains(cur.tag) { p = cur.parent }
        return p
    }

    /// NNWebIslands.reserveHeights: as tall as its module's last page while it waits for one.
    func reserveHeight() {
        guard webView == nil, !rendered, contentHeight == 0, let h = NNWebIslands.shared.heights[module] else { return }
        contentHeight = h
        if let element, let box = element.box, YGNodeHasMeasureFunc(box.yoga) { YGNodeMarkDirty(box.yoga) }
        document?.setNeedsFlush()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        scriptIndicator?.center = CGPoint(x: bounds.midX, y: bounds.midY)
        if webView == nil { NNWebIslands.shared.islandMoved() } // a height now (reserveHeight): on screen maybe
        sizeWebView()
        mountIfReady() // the page lays out at its real width from the start
    }

    /// The page gets the island's box once it has a width: WebKit's scroll view derives its zoom from the width, and a
    /// zero-width frame (an island not laid out yet, or in a shrink-to-fit box) makes it set NaN bounds, which raises.
    private func sizeWebView() {
        if let overlayHost {
            // The first overlay can arrive before the page reports its full height.
            // Re-evaluate the viewport after layout, just as on a warm mount.
            if inDocument, scrollViewport() != nil { return leaveOverlay() }
            return placeOverlay(overlayHost)
        }
        let b = bounds
        guard let webView, b.width > 0, b.width.isFinite, b.height.isFinite else { return }
        // away (didMoveToWindow), or parked by a push that renders into the same screen (its element out of the
        // document's tree, in a window during the transition): kept as it was
        if scrollingWith != nil, window == nil || !inDocument { return }
        if let (viewport, page) = scrollViewport() {
            if scrollingWith !== page || watchedPage !== webView { scroll(with: page) }
            // the viewport's part of the box (at the box's ends: its first / last screen), the document scrolled as far.
            // The offset is known before the frame moves: moving it makes WebKit set the document's offset again, and a
            // pageScrolled against the old offset applied a smooth scroll's step to the native page again (2-9 times)
            let top = min(max(viewport.minY, 0), b.height - viewport.height)
            let frame = CGRect(x: -ink.left, y: top, width: b.width + ink.left + ink.right, height: viewport.height)
            pinnedOffset = top + ink.top
            if webView.frame != frame { setting { webView.frame = frame } }
            scrollPage(to: top + ink.top)
        } else {
            if scrollingWith != nil { scroll(with: nil) }
            webView.frame = b.inset(by: UIEdgeInsets(top: -ink.top, left: -ink.left, bottom: -max(ink.bottom, reach), right: -ink.right))
        }
        sendBox()
    }

    // MARK: - Scrolling with the native page

    /// An island taller than the screen's viewport in the page's scroll view (a whole-page island: a landing page under
    /// an analytics provider) scrolls its page with the native page: its WebView is the viewport's part of the box and
    /// its document is scrolled as far as the native page scrolled past the box's top, so what reads the page's scroll
    /// (scrollY, `scroll` events, IntersectionObserver, `position: sticky`, scroll timelines) behaves as in Safari; the
    /// page's own scrolls (scrollTo, a hash link, focus) scroll the native page. Its portals and fixed boxes draw in that
    /// viewport (no overlay layer). Content that fills the height (`h-full`) is the box's height (overlays.js `place`).
    ///. Android: NNWebIslandView.scrollViewport.
    private func scrollViewport() -> (CGRect, UIScrollView)? {
        guard window != nil, let document, let page = document.view.superview as? UIScrollView else { return nil }
        var v = superview
        while let cur = v, !(cur is UIScrollView) { v = cur.superview }
        guard v === page else { return nil } // (in a box that scrolls itself, a carousel: the box, as before)
        // only a box at the page's top: under native content its viewport-sized page would sit lower than the screen by
        // that content (fixed boxes and dialogs off the screen, scrollIntoView short) until the box reached the top
        guard convert(CGPoint.zero, to: document.view).y <= 1 else { return nil }
        // the safe-area viewport (sticky boxes stick to its top: NNScreenController.viewportTop), the page's coordinates
        let visible = document.visibleRect.isEmpty
            ? CGRect(x: 0, y: page.contentOffset.y + page.safeAreaInsets.top, width: document.env.width, height: document.env.height)
            : document.visibleRect
        let viewport = convert(visible, from: document.view)
        return viewport.height > 0 && bounds.height > viewport.height + 1 ? (viewport, page) : nil
    }

    /// The page's scroll view the island scrolls with (nil: its WebView is the box).
    private weak var scrollingWith: UIScrollView?
    private var scrollWatch: [NSKeyValueObservation] = []
    private weak var watchedPage: UIView?
    /// The document offset the island set (nil: not scrolling with the page); `settingOffset` while it sets it.
    private var pinnedOffset: CGFloat?
    private var settingOffset = false
    /// The page's last overlay message (`overlay`): not acted on while it scrolls with the page, carried out after.
    private var lastOverlay: (rects: [CGRect], drawn: Bool)?

    private func scroll(with page: UIScrollView?) {
        scrollingWith = page
        pauseScrolling()
        watchedPage = page == nil ? nil : webView
        guard let page, let webView else {
            scrollPage(to: 0)
            pinnedOffset = nil
            if let o = lastOverlay, o.drawn, window != nil { overlay(o.rects, drawn: true, promoted: false) }
            return
        }
        if overlayHost != nil { leaveOverlay() } // (its fixed boxes draw in the viewport now)
        reach = 0
        let own = NNWebKit.scrollView(of: webView)
        scrollWatch = [
            page.observe(\.contentOffset) { [weak self] _, _ in MainActor.assumeIsolated { self?.sizeWebView() } },
            own.observe(\.contentOffset) { [weak self] sv, _ in MainActor.assumeIsolated { self?.pageScrolled(sv) } },
            // the document grew (it may not have been tall enough for the offset yet): scrolled as far again
            own.observe(\.contentSize) { [weak self] _, _ in MainActor.assumeIsolated { if let self, let y = self.pinnedOffset { self.scrollPage(to: y) } } },
        ]
    }

    private func scrollPage(to y: CGFloat) {
        guard let webView else { return }
        pinnedOffset = y
        let own = NNWebKit.scrollView(of: webView)
        guard abs(own.contentOffset.y - y) > 0.25 || own.contentOffset.x != 0 else { return }
        setting { own.contentOffset = CGPoint(x: 0, y: y) }
    }

    /// Runs `change` with the document's offset changes it causes taken as the island's own (nested calls too).
    private func setting(_ change: () -> Void) {
        let was = settingOffset
        settingOffset = true
        change()
        settingOffset = was
    }

    /// Its element is in its document's tree (a push that renders into the same screen parks the old tree out of it).
    private var inDocument: Bool {
        guard let root = document?.root else { return false }
        var e = element
        while let cur = e, cur !== root { e = cur.parent }
        return e != nil
    }

    /// Away from the window: no observers, the viewport and the document's offset kept (sizeWebView observes again).
    private func pauseScrolling() {
        let old = scrollWatch // (this may run in one of their callbacks)
        DispatchQueue.main.async { withExtendedLifetime(old) {} }
        scrollWatch = []
        watchedPage = nil
    }

    /// The page scrolled its document itself (scrollTo, a hash link, a focused field, a smooth scroll's steps): the
    /// native page scrolls as far, which moves the island's viewport there (sizeWebView). WebKit's clamp of a document
    /// that got shorter is not one: the native page follows the box's new height.
    private func pageScrolled(_ own: UIScrollView) {
        guard !settingOffset, pageRendered, let pinned = pinnedOffset, let page = scrollingWith else { return }
        let delta = own.contentOffset.y - pinned
        guard abs(delta) > 0.5 else { return }
        if delta < 0, own.contentOffset.y >= max(0, own.contentSize.height - own.bounds.height) - 0.5 { return }
        let inset = page.adjustedContentInset
        let target = min(max(page.contentOffset.y + delta, -inset.top), max(-inset.top, page.contentSize.height + inset.bottom - page.bounds.height))
        // (the native page's KVO moves the viewport and sets the document's offset: sizeWebView)
        if abs(target - page.contentOffset.y) > 0.25 { setting { page.contentOffset.y = target } } else { scrollPage(to: pinned) }
    }

    /// A point of the page's viewport in the box (the WebView is the viewport's part of the box while it scrolls with the page).
    func boxPoint(_ y: CGFloat) -> CGFloat { scrollingWith != nil ? y + (webView?.frame.minY ?? 0) : y }

    /// The page's filled container takes the box's height from here (island.js `box`), at the mount and on every change.
    private func sendBox() {
        guard mounted, let webView, overlayHost == nil, bounds.height > 0, bounds.size != sentBox else { return }
        sentBox = bounds.size
        NNWebKit.call(webView, "__nnWebIsland.box", Double(sentBox.height), Double(sentBox.width))
    }

    /// Touches on what the page draws outside the box (`inkRects`) are the page's too (NNBoxView hit-tests the island
    /// view outside its box's bounds).
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        let inside = super.point(inside: point, with: event) || overlayHost == nil && inkRects.contains { $0.contains(point) }
        // a touch on the page is a press outside native's open inline overlay (a menu, a popover), as a tap anywhere on
        // the web's one document is (Base UI's outside press): it closes (NNDocument.click does this for native
        // content). The touch goes on to the page, as a non-modal popover's press does in Chrome. Once per touch.
        if inside, let event, event.type == .touches { pressed(at: event.timestamp) }
        return inside
    }
    private var pressAt: TimeInterval = -1
    /// A touch began on the island (`at`: the event's timestamp; UIKit asks more than once per touch).
    func pressed(at timestamp: TimeInterval) {
        guard timestamp != pressAt, let element, let document else { return }
        pressAt = timestamp
        _ = document.overlays.outsidePress(element)
    }

    /// The element's style or props may have changed (every flush of its box).
    func update(style s: NNComputedStyle) {
        style = s
        mountIfReady()
        guard mounted else { return }
        // the text the island inherits changed (a theme toggle, the system appearance): the page's container follows
        let css = Self.containerCSS(s, element)
        if css != sentStyle {
            sentStyle = css
            if let webView { NNWebKit.call(webView, "__nnWebIsland.style", css) }
        }
        // an ancestor's class or attribute changed (a wrapper dropped `invisible`, a `data-state` flipped): the page's
        // copies of the ancestors follow, or its rules through them (`.invisible`: visibility) keep the mount's
        if let element {
            let ancestors = Self.ancestors(element), json = NNModuleRegistry.json(ancestors) ?? "[]"
            if json != sentAncestors {
                sentAncestors = json
                if let webView { NNWebKit.call(webView, "__nnWebIsland.ancestors", ancestors) }
            }
            // what `html:has(…)` rules find in the app's document changed (a page with the launch hero came or went)
            let has = Self.rootHas(document), hasJSON = NNModuleRegistry.json(has) ?? "[]"
            if hasJSON != sentRootHas {
                sentRootHas = hasJSON
                if let webView { NNWebKit.call(webView, "__nnWebIsland.rootHas", has) }
            }
        }
        // the screen's viewport changed (a rotation, a size-class change: NNDocument.invalidate syncs the box): the
        // page's viewport media, matchMedia, innerWidth and vw/vh follow, as a browser window's do (viewport.js)
        if viewport != sentViewport {
            sentViewport = viewport
            if let webView { NNWebKit.call(webView, "__nnWebIsland.viewport", NNModuleRegistry.json(sentViewport) ?? "[]") }
        }
        guard let props = element?.props["props"]?.string, props != sentProps else { return }
        #if DEBUG
        if outdated.contains(where: { props.contains($0) }) { return NNWebIslands.shared.reloadPage(self) } // mounts with them
        #endif
        sentProps = props
        updateSent = NNBenchMarker.msSinceProcessStart()
        if let webView { NNWebKit.call(webView, "__nnWebIsland.update", props) }
    }

    #if DEBUG
    /// Dev: modules the page changed in that this island's props did not name (NNWebIslands.reloadPages(changed:)):
    /// its page still runs their old code, so props that name one load the page again.
    var outdated: Set<String> = []
    /// Dev: the island is one of these modules or its props name one (module keys: web-proxy.js `$nnRef`, `$nnEl`,
    /// `$nnCtx.wrap`).
    func renders(_ modules: Set<String>) -> Bool {
        let props = sentProps ?? element?.props["props"]?.string ?? ""
        return modules.contains(module) || modules.contains(where: { props.contains($0) })
    }
    #endif

    /// Dev: the page loads again (NNWebIslands.reloadPages); its `ready` mounts the island again.
    func pageWillReload() {
        setWaitingForScript(false)
        #if DEBUG
        outdated = []
        #endif
        pageRendered = false
        ready = false
        mounted = false
        sentBox = .zero
        holdScrolling(false)
    }

    private func mountIfReady() {
        // An empty render deliberately collapsed this box. On reload only the new page can report
        // a width again. It keeps its previous viewport (sizeWebView) until the content returns.
        let wasEmpty = rendered && metrics?.empty == true
        guard ready, !mounted, bounds.width > 0 || wasEmpty, let element, let style else { return }
        mounted = true
        let root = document?.root
        sentProps = element.props["props"]?.string ?? "{}"
        sentStyle = Self.containerCSS(style, element)
        let ancestors = Self.ancestors(element)
        sentAncestors = NNModuleRegistry.json(ancestors) ?? "[]"
        sentViewport = viewport
        var mount: [String: Any] = [
            "module": module, "export": element.props["export"]?.string ?? "default", "props": sentProps!,
            "body": root?.children.first { $0.tag == "body" }?.className ?? "", "style": sentStyle!,
            "ancestors": ancestors,
            // the screen's CSS viewport: what the page's viewport media / units / innerWidth read (viewport.js)
            "viewport": viewport,
        ]
        let has = Self.rootHas(document)
        sentRootHas = NNModuleRegistry.json(has) ?? "[]"
        if !has.isEmpty { mount["rootHas"] = has }
        // the table's :has() arguments and sibling relations: the page answers them (`queries`, island.js queries.js)
        sentQueries = document?.styles.islandQueries ?? []
        if !sentQueries.isEmpty { mount["queries"] = sentQueries }
        sentTheme = rootTheme
        mount.merge(sentTheme) { $1 }
        if let webView { NNWebKit.call(webView, "__nnWebIsland.mount", NNModuleRegistry.json(mount) ?? "{}") }
        sentBox = .zero
        sendBox()
    }

    private var viewport: [CGFloat] { document.map { [$0.env.width, $0.env.height] } ?? [] }

    /// The element's ancestors below <body>, outermost first: their tags and the attributes selectors read (class, id,
    /// dir, lang, role, data-*, aria-*), which the page nests its container in (island.js `ancestors`). The runtime's
    /// own wrappers (`nn-*`) are left out.
    static func ancestors(_ element: NNElement) -> [[String: Any]] {
        var out: [[String: Any]] = []
        var p = element.parent
        while let e = p, e.tag != "body", e.tag != "html" {
            p = e.parent
            if e.isText || e.tag.hasPrefix("nn-") { continue }
            out.append(["tag": e.tag, "attrs": selectorAttributes(e)])
        }
        return out.reversed()
    }

    /// The attributes selectors read (class, id, dir, lang, role, data-*, aria-*, and `also`'s names).
    private static func selectorAttributes(_ e: NNElement, also: [String] = []) -> [String: String] {
        var attrs: [String: String] = [:]
        for key in e.props.keys {
            let name = key == "className" ? "class" : key
            guard name == "class" || name == "id" || name == "dir" || name == "lang" || name == "role"
                || name.hasPrefix("data-") || name.hasPrefix("aria-") || also.contains(name), let v = e.styleAttribute(name) else { continue }
            attrs[name] = v
        }
        return attrs
    }

    /// Elements of the app's document that the descendant :has() of `html:has(…)` relations find natively (Racketshop's
    /// `html:has([data-launch-sequence]) [data-site-nav] .text-cork-black` on the burger of its menu island): the page's
    /// <html> holds only the island, so it mirrors them, tag and attributes, in its <head> (island.js `rootHas`), where
    /// those rules then match as in the app's page. Empty (and nothing walked) without such rules. Android:
    /// NNWebIsland.kt rootHas (lockstep).
    static func rootHas(_ document: NNDocument?) -> [[String: Any]] {
        guard let document, let root = document.root, !document.styles.rootHasCompounds.isEmpty else { return [] }
        var out: [[String: Any]] = [], seen = Set<String>()
        for c in document.styles.rootHasCompounds where c.mayMatch(root) {
            for arg in c.descendantHas {
                guard let hit = firstMatch(below: root, arg) else { continue }
                let entry: [String: Any] = ["tag": hit.tag, "attrs": selectorAttributes(hit, also: arg.attributeNames)]
                if seen.insert(NNModuleRegistry.json(entry) ?? "").inserted { out.append(entry) }
            }
        }
        return out
    }

    private static func firstMatch(below root: NNElement, _ c: NNSelector.Compound) -> NNElement? {
        var stack = Array(root.children.reversed())
        while let e = stack.popLast() {
            if e.isText { continue }
            if c.matches(e) { return e }
            stack.append(contentsOf: e.children.reversed())
        }
        return nil
    }

    /// <html>'s class list and theme attributes (NNDocument.setRootTheme: next-themes' class or `data-theme`, and its
    /// `style="color-scheme: …"`, which the page's form controls are drawn by); a static `<html style={{ colorScheme }}>`
    /// (launch-ui) as that style when no theme shim set one, else the route's color-scheme meta (NNStyleEnv.pageScheme)
    /// while the root's computed color-scheme is `normal`: the page's own sheet (`:root { color-scheme: light }`) beats
    /// the meta in Chrome and applies inside the island too, where an inline style would beat it.
    private var rootTheme: [String: Any] { ["device": NNRuntime.device, "html": document?.root?.className ?? "", "attrs": Self.rootAttributes(document?.root, pageScheme: document?.env.pageScheme ?? "")] }

    static func rootAttributes(_ root: NNElement?, pageScheme: String = "") -> [String: String] {
        var attrs = NNElement.rootAttributes
        if attrs["style"] == nil, let scheme = root?.props["style"]?.object?["colorScheme"]?.string
            ?? (pageScheme.isEmpty || (root?.style?[.colorScheme].keyword ?? "normal") != "normal" ? nil : pageScheme) {
            attrs["style"] = "color-scheme: \(scheme)"
        }
        return attrs
    }

    /// The theme on <html> changed (a toggle): a mounted page takes it live; one mounting later reads it then.
    @objc func rootThemeChanged() {
        guard mounted else { return }
        sentTheme = rootTheme
        if let webView { NNWebKit.call(webView, "__nnWebIsland.theme", NNModuleRegistry.json(sentTheme) ?? "{}") }
    }

    /// The page's container: the text the element inherits, and its layout parent's flex context, in which the
    /// component's root elements would be flex items (blockified: a 16 px checkbox on no line box of its own), aligned
    /// by the parent's align-items: a root stretches only where the parent stretches it (a 240 × 80 <canvas> in an
    /// `items-center` column stretched to the column's width, island.js's probe called it filling: 274 × 93, Chrome 242 × 82).
    static func containerCSS(_ s: NNComputedStyle, _ element: NNElement?) -> String {
        guard let ps = layoutParent(element)?.style, let display = ps[.display].keyword, display == "flex" || display == "inline-flex" else { return inheritedCSS(s) }
        let column = (ps[.flexDirection].keyword ?? "row").hasPrefix("column")
        let align = ps[.alignItems].keyword.flatMap { $0 == "stretch" || $0 == "normal" ? nil : ";align-items:" + $0 } ?? ""
        return inheritedCSS(s) + ";display:flex;flex-direction:" + (column ? "column" : "row") + align
    }

    /// Inherited text properties of the element, as CSS for the island's container.
    private static func inheritedCSS(_ s: NNComputedStyle) -> String {
        var css: [String] = []
        if let c = s[.color].color {
            css.append(c.displayP3 ? String(format: "color:color(display-p3 %.4f %.4f %.4f / %.3f)", c.r, c.g, c.b, c.a)
                : String(format: "color:rgba(%.0f,%.0f,%.0f,%.3f)", c.r * 255, c.g * 255, c.b * 255, c.a))
        }
        if let family = s[.fontFamily].keyword { // the native family (NNInlineStyle.fontFamily): system fonts by CSS name
            let generic = ["system": "system-ui", "sans-serif": "sans-serif", "system-mono": "ui-monospace", "monospace": "monospace", "serif": "serif", "standard": "-webkit-standard", "system-serif": "ui-serif", "system-rounded": "ui-rounded"]
            css.append("font-family:" + family.split(separator: ",").map { generic[String($0)] ?? "\"\($0)\"" }.joined(separator: ","))
        }
        if let size = s[.fontSize].number { css.append("font-size:\(size)px") }
        if let weight = s[.fontWeight].number { css.append("font-weight:\(Int(weight))") }
        if let lh = s.lineHeightPx { css.append("line-height:\(lh)px") }
        if s.letterSpacing != 0 { css.append("letter-spacing:\(s.letterSpacing)px") }
        if let align = s[.textAlign].keyword { css.append("text-align:\(align)") }
        return css.joined(separator: ";")
    }

    // MARK: - Messages from the page

    /// Only the island waiting for its own startup scripts shows progress. A parked
    /// page takes its indicator with it, without affecting navigation or other islands.
    private func setWaitingForScript(_ waiting: Bool) {
        guard waiting != (scriptIndicator != nil) else { return }
        if waiting {
            let indicator = UIActivityIndicatorView(style: .medium)
            indicator.isUserInteractionEnabled = false
            addSubview(indicator)
            indicator.startAnimating()
            scriptIndicator = indicator
            setNeedsLayout()
        } else {
            scriptIndicator?.removeFromSuperview()
            scriptIndicator = nil
        }
        if let element, let box = element.box, YGNodeHasMeasureFunc(box.yoga) { YGNodeMarkDirty(box.yoga) }
        document?.setNeedsFlush()
    }

    func received(_ body: [String: Any]) {
        switch body["type"] as? String {
        case "bootWait" where mounted && !pageRendered:
            setWaitingForScript(true)
        case "ready":
            ready = true
            NNWebIslands.shared.timings.set("firstReady", NNBenchMarker.msSinceProcessStart() - created)
            NNWebIslands.shared.timings.append("readyAt", NNBenchMarker.msSinceProcessStart()) // per island: its page loaded
            mountIfReady()
        case "size":
            let height = CGFloat((body["height"] as? NSNumber)?.doubleValue ?? 0)
            // a page's empty container before its first render: the box keeps the height it has (the module's last)
            if height == 0, !pageRendered { return }
            guard height != contentHeight else { return revealIfRendered() }
            contentHeight = height
            NNWebIslands.shared.heights[module] = height
            NNWebIslands.shared.reserveHeights(module)
            if let element, let box = element.box, YGNodeHasMeasureFunc(box.yoga) { YGNodeMarkDirty(box.yoga) }
            document?.setNeedsFlush()
            revealIfRendered()
        case "metrics":
            let m = NNWebIslands.Metrics(width: CGFloat((body["width"] as? NSNumber)?.doubleValue ?? 0),
                                         fillsWidth: body["fillsWidth"] as? Bool == true,
                                         maxWidth: (body["maxWidth"] as? NSNumber)?.doubleValue ?? 0,
                                         fillsHeight: (body["fillsHeight"] as? NSNumber)?.doubleValue ?? 0,
                                         grow: (body["grow"] as? NSNumber)?.doubleValue ?? 0,
                                         minHeight: (body["minHeight"] as? NSNumber)?.doubleValue ?? 0,
                                         empty: body["empty"] as? Bool == true,
                                         margins: (body["margins"] as? [NSNumber])?.map(\.doubleValue) ?? [0, 0],
                                         body: (body["body"] as? [NSNumber]).flatMap { $0.count == 4 ? $0.map(\.doubleValue) : nil },
                                         bodyBackground: body["bodyBackground"] as? String)
            guard m != metrics else { return }
            if m.body != metrics?.body || m.bodyBackground != metrics?.bodyBackground { document?.webIslandBody(m.body, background: m.bodyBackground) }
            metrics = m
            NNWebIslands.shared.metrics[module] = m
            if let element, let box = element.box, YGNodeHasMeasureFunc(box.yoga) { YGNodeMarkDirty(box.yoga) }
            if let element { document?.webIslandChanged(element, absent: m.empty) }
        case "queries": // the page's answers to the island queries (island.js queries.js): :has() / siblings see its content
            let bits = body["answers"] as? [NSNumber] ?? []
            var answers: [String: UInt8] = [:]
            for (q, b) in zip(sentQueries, bits) where b.uint8Value != 0 { answers[q] = b.uint8Value }
            if let element { document?.webIslandQueriesChanged(element, answers) }
        case "overlay":
            let rects = (body["rects"] as? [[NSNumber]] ?? []).compactMap { r in
                r.count == 4 ? CGRect(x: r[0].doubleValue, y: r[1].doubleValue, width: r[2].doubleValue, height: r[3].doubleValue) : nil
            }
            overlayDrawn = body["drawn"] as? Bool ?? !rects.isEmpty
            fixedZ = (body["fixedZ"] as? NSNumber).map { CGFloat($0.doubleValue) }
            overlay(rects, drawn: overlayDrawn, promoted: body["promoted"] as? Bool == true)
        case "inFlow":
            if let id = body["id"] as? Int { finishReturn(id) }
        case "reach":
            let layer = document?.fixedView
            reach = body["on"] as? Bool == true && overlayHost == nil && scrollingWith == nil
                ? max(0, layer.map { $0.convert($0.bounds, to: self).maxY - bounds.maxY } ?? 0) : 0
            sizeWebView()
        case "outset":
            let v = (body["ink"] as? [NSNumber] ?? []).map { CGFloat($0.doubleValue) }
            let next = v.count == 4 ? UIEdgeInsets(top: v[1], left: v[0], bottom: v[3], right: v[2]) : .zero
            inkRects = (body["rects"] as? [[NSNumber]] ?? []).compactMap { r in
                r.count == 4 ? CGRect(x: r[0].doubleValue, y: r[1].doubleValue, width: r[2].doubleValue, height: r[3].doubleValue) : nil
            }
            guard next != ink, let webView else { return }
            ink = next
            NNWebKit.call(webView, "__nnWebIsland.outset", NNModuleRegistry.json([next.left, next.top, next.right, next.bottom].map(Double.init)) ?? "[0,0,0,0]")
            sizeWebView()
        case "rendered":
            setWaitingForScript(false)
            if !pageRendered {
                pageRendered = true
                NNWebIslands.shared.timings.append("renderedAt", NNBenchMarker.msSinceProcessStart()) // per island: first render
                #if DEBUG
                NNWebIslands.shared.devFirstRender(module, mount: created, at: NNBenchMarker.msSinceProcessStart())
                #endif
                if let webView { NNWebIslands.shared.rendered(webView) }
                if (body["height"] as? NSNumber)?.doubleValue == 0 { received(["type": "size", "height": 0]) }
            }
            if !rendered, contentHeight == 0, let element, let box = element.box, YGNodeHasMeasureFunc(box.yoga) {
                YGNodeMarkDirty(box.yoga) // it may take no room now (sizeThatFits)
                document?.setNeedsFlush()
            }
            rendered = true
            if let sent = updateSent {
                NNWebIslands.shared.timings.append("updateToRenderedMs", NNBenchMarker.msSinceProcessStart() - sent)
                updateSent = nil
            }
            revealIfRendered()
        case "call" where mounted: // (NNWebIslands.admit let the page's message through: its island is mounted in it)
            call(body)
        // the app's window event / localStorage write (src/runtime/webview/window-events.js): native JS gets it too
        case "event":
            NNWebIslands.shared.windowEvent(body["event"] as? String ?? "", from: self)
        case "storage": // sessionStorage: the app's one area, every page's (NNWebIslands.pageWroteSession; edge-logged-in)
            if body["area"] as? String == "session" { NNWebIslands.shared.pageWroteSession(body, from: webView) } else { NNWebHost.current?.pageWroteStorage(body) }
        case "module" where mounted: // a native module call (island.js `__nnModules`) from the admitted page (NNWebIslands.admit) of a mounted island: answered as a function prop's call
            let callId = (body["callId"] as? NSNumber)?.intValue ?? 0
            let module = body["module"] as? String ?? ""
            guard NNWebIslands.shared.bundle?.manifest.web?.allows(module: module) ?? true else { // (release: one the page's code names)
                reply(callId: callId, ok: false, json: #"{"code":"E_NO_MODULE","message":"not a module the app's web islands use"}"#)
                return
            }
            let args = (try? JSONSerialization.data(withJSONObject: body["args"] as? [Any] ?? [])).flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
            NNIslandsRuntime.shared.callModule(module, body["method"] as? String ?? "", argsJSON: args) { [weak self] ok, json in
                self?.reply(callId: callId, ok: ok, json: json)
            }
        case "touch":
            touchClaimed = body["claimed"] as? Bool == true
            holdScrolling(touchClaimed)
        case "holds": // where the back swipe must not start over the page (island.js watchSwipeHolds), its CSS px
            swipeHolds = (body["rects"] as? [[NSNumber]] ?? []).compactMap { r in
                r.count == 4 ? CGRect(x: r[0].doubleValue, y: r[1].doubleValue, width: r[2].doubleValue, height: r[3].doubleValue) : nil }
        case "field": // a field of the page has focus (fields.js): shown above the keyboard as a native field is
            let r = (body["rect"] as? [NSNumber])?.map { CGFloat($0.doubleValue) }
            pageField = r.flatMap { $0.count == 4 ? CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) : nil }
            if pageField != nil { NNKeyboard.shared.focused(self) }
        case "focused": // the page has a focused element (focus.js): a tap on native content blurs it (NNWebIslands.nativeClick)
            NNWebIslands.shared.focused(self, body["on"] as? Bool == true)
            if body["on"] as? Bool == true, let element, let document { NNFocus.islandFocused(element, in: document) }
        case "reveal": // Tab focused one of the page's controls (focus.js): scrolled into view, as Chrome's sequential focus
            if let r = (body["rect"] as? [NSNumber])?.map({ CGFloat($0.doubleValue) }), r.count == 4, let element, let document {
                NNFormsBridge.scrollIntoView(element, in: document, block: "nearest", smooth: false, part: CGRect(x: r[0], y: boxPoint(r[1]), width: r[2], height: r[3]))
            }
        case "keyScroll": // a forwarded key the page's focused element left unused (focus.js): the scroll container around the island
            if let key = body["key"] as? String, let element, let document { _ = NNFormsBridge.keyScroll(key, from: element, in: document) }
        case "tabOut": // Tab past the page's last (first) tabbable element: what follows the island in the native order
            NNWebIslands.shared.focused(self, false)
            if let element, let document { NNFocus.leftIsland(element, forward: body["forward"] as? Bool != false, in: document) }
        case "log":
            let level = (body["level"] as? NSNumber)?.intValue ?? 0
            let message = "[web island \(module.replacingOccurrences(of: "[project]/", with: ""))] \(body["message"] as? String ?? "")"
            NNIslandsRuntime.shared.onLog?(level, message)
            #if DEBUG
            NSLog("%@", message)
            #endif
        case "error":
            if body["kind"] as? String == "render" { setWaitingForScript(false) }
            reportError(body)
        default:
            break
        }
    }

    /// A page's error (island.js `fail`: `render` in release builds too; without a dev client it is logged) as the line a native island's error gives (islands.js), so
    /// the dev overlay shows it the same way: a render error nothing in the page caught takes the error.tsx above the
    /// island (`[caught error.tsx]`, the segment swapped in as for a native island's), else global-error.js in place of
    /// the page (`[island <module>]`, Next's overlay in dev), as Next's root boundary in Chrome: a web page has none of
    /// native's own gaps (a module it lacks never throws: props.js shows its children). notFound() / forbidden() /
    /// unauthorized() take their fallback only, a redirect() (the page's router followed it) nothing (islands.js
    /// segmentError). The page's own boundary `[caught <Boundary>]`, a window error `[uncaught]`, a rejection
    /// `[unhandled rejection]`. Android: NNWebIslandView.reportError.
    private func reportError(_ body: [String: Any]) {
        var kind = body["kind"] as? String ?? "uncaught"
        if kind == "rejection" { kind = "unhandled rejection" }
        let digest = body["digest"] as? String ?? ""
        if kind == "render" {
            kind = "island \(module)"
            if let element, let screen = document?.delegate as? NNScreenController, inDocument,
               !digest.hasPrefix("NEXT_") || digest.hasPrefix("NEXT_HTTP_ERROR_FALLBACK;") {
                if screen.errorSegment(above: element, digest: digest.isEmpty ? nil : digest) != nil { kind = "caught error.tsx" }
                let message = body["message"] as? String ?? ""
                // after this message: the swap removes the segment (or the page), this view and its page with it; an
                // island the swap of another one's error removed first shows nothing (not an error of global-error.js)
                screen.showClientErrorAfterCommit { [weak self, weak element] screen in
                    guard let self, let element, inDocument else { return }
                    screen.showClientError(above: element, message: message, digest: digest.isEmpty ? nil : digest, global: true)
                }
            }
        }
        let line = "[\(kind)] \(body["text"] as? String ?? "")"
        if let onLog = NNIslandsRuntime.shared.onLog { return onLog(3, line) }
        // release: the island is empty, say why, as the islands' console (NNJSEngine.emit): <private> on a device, as an
        // error's text may carry a token (antigravity-security M17; scripts/release-logging-check.sh)
        #if DEBUG || NN_TEST_HOOKS
        Self.logger.error("next-native: web island \(line, privacy: .public)")
        #else
        Self.logger.error("next-native: web island \(line, privacy: .private)")
        #endif
    }
    private static let logger = Logger(subsystem: "dev.nextnative", category: "js")

    /// Time to visible: the frame after the page rendered and the box took its content height.
    private func revealIfRendered() {
        guard rendered, !revealed, contentHeight > 0 else { return }
        revealed = true
        let created = created
        NNFirstFrame.after { [weak self] in
            let timings = NNWebIslands.shared.timings
            let now = NNBenchMarker.msSinceProcessStart()
            timings.append("visibleMs", now - created)
            timings.append("visibleAt", now)
            if timings.enabled, let d = self?.distanceToScreen { timings.append("visibleDistance", d.isFinite ? d : -1) }
        }
    }

    // MARK: - Overlays

    /// The page's portals and fixed boxes on screen (`drawn`; `rects`, in its viewport, what takes touches; measured in
    /// the overlay layer once `promoted`): the page moves to the overlay layer over the screen's viewport while they
    /// draw anything, and back.
    private func overlay(_ rects: [CGRect], drawn: Bool, promoted: Bool) {
        guard let webView else { return }
        lastOverlay = (rects, drawn)
        if scrollingWith != nil { return } // (its viewport is the screen's: sizeWebView)
        overlayAway = drawn && window == nil
        leaveOnScreen = false
        if !drawn {
            // out of the screen the page shows nothing either way: back in its box there, what it anchors to its content
            // is in its viewport (the island's box) and drawn again, and it came back to the layer, again and again
            // (base-ui's slider demos after a jump: a card at the screen's top); it leaves once the island is on screen
            let away = distanceToScreen
            if let host = overlayHost, away > 0, away.isFinite { host.rects = []; leaveOnScreen = true; return }
            return leaveOverlay()
        }
        // A full-screen web portal covers the standalone system bar too.
        // Keep anchored popups and explicitly ordered fixed boxes on the screen.
        if promoted, let host = overlayHost, host.fixedZ == nil, rects.contains(where: { $0.contains(host.bounds.insetBy(dx: 1, dy: 1)) }),
           let bar = document?.overlays.bottomBar?() as? NNSystemTabBarView,
           let parent = bar.superview, let screen = document?.fixedView.superview,
           host.superview === screen, screen.isDescendant(of: parent), parent.bounds == screen.bounds {
            parent.insertSubview(host, aboveSubview: bar)
        }
        if let host = overlayHost {
            host.rects = promoted ? rects : nil
            if promoted && host.layer.opacity == 0 {
                // Keyboard focus can pan WebKit's disabled scroll view while
                // it still has the card bounds. The native page scrolls and
                // placeOverlay already accounts for its offset.
                let scroll = NNWebKit.scrollView(of: webView)
                if scroll.contentOffset != .zero { scroll.contentOffset = .zero }
                let layer = scroll.layer
                if let shown = layer.presentation()?.bounds, shown != layer.bounds {
                    layer.removeAnimation(forKey: "bounds.origin")
                    layer.removeAnimation(forKey: "bounds.size")
                }
                host.layer.opacity = 1
                promotionSnapshot?.removeFromSuperview()
            }
            if host.fixedZ != fixedZ { orderOverlay(host); placeOverlay(host) }
            return
        }
        guard !overlayAway else { return }
        guard document?.fixedView.superview != nil else { return }
        finishReturn(returnID)
        let host = NNWebOverlayHost(island: self)
        overlayHost = host
        // Keep receiving layout and input while WebKit commits its new viewport.
        host.layer.opacity = 0
        reach = 0 // the layer is the screen's
        orderOverlay(host)
        // Keep the last composited trigger in the card until the portal is ready.
        // Ink can grow before WebKit commits its new origin. Snapshot in the card's coordinates
        // so the last composited frame stays in place, including the focus ring.
        let crop = paintedBounds
        if host.fixedZ == nil, !bounds.isEmpty,
           let still = resizableSnapshotView(from: crop, afterScreenUpdates: false, withCapInsets: .zero) {
            still.frame = crop
            still.isUserInteractionEnabled = false
            addSubview(still)
            promotionSnapshot = still
        }
        host.addSubview(webView)
        placeOverlay(host)
        // the native page scrolls under the layer: the island's in-flow content goes with it (the page's fixed boxes stay)
        var view = superview
        while let v = view {
            if let scrollView = v as? UIScrollView {
                if let port = v as? NNOverflowScrollView, let screen = document?.fixedView.superview {
                    host.sharePan(of: port, in: screen)
                }
                overlayScrolls.append(scrollView.observe(\.contentOffset) { [weak self] _, _ in
                    MainActor.assumeIsolated { if let self, let host = self.overlayHost { self.placeOverlay(host) } }
                })
            }
            view = v.superview
        }
    }

    /// One explicit CSS level can participate in the fixed root's existing paint and hit order.
    /// Portals and popups keep their own layer above the document.
    private func orderOverlay(_ host: NNWebOverlayHost) {
        guard let document, let screen = document.fixedView.superview else { return }
        host.fixedZ = fixedZ
        guard let z = fixedZ, let element else {
            host.layer.zPosition = 0
            screen.insertSubview(host, aboveSubview: document.fixedView)
            return
        }
        host.layer.zPosition = z < 0 ? z : z + 0.5
        host.source = element
        host.place(in: document.positioning.fixedRoot.view.contentView)
    }

    /// The page reported nothing drawn while its island was out of the screen: it leaves the layer once the island is on
    /// screen (placeOverlay), unless it draws again first.
    private var leaveOnScreen = false

    private var returnID = 0
    private func finishReturn(_ id: Int) {
        guard id == returnID, overlayHost == nil, let still = promotionSnapshot else { return }
        still.removeFromSuperview()
        webView?.layer.opacity = 1
    }

    private var paintedBounds: CGRect {
        bounds.inset(by: UIEdgeInsets(top: -ink.top, left: -ink.left, bottom: -ink.bottom, right: -ink.right))
    }

    /// The page back in the island's box.
    private func leaveOverlay() {
        guard let host = overlayHost, let webView else { return }
        // The page can still be drawing at its screen offset after the move.
        // Keep only the visible card, never a screen-sized copy of the popup.
        // Include the same paint outsets as the returning WebView. Cropping
        // to layout bounds briefly cuts off a still-focused field's ring.
        let box = convert(paintedBounds, to: host).intersection(host.bounds)
        if promotionSnapshot == nil, host.fixedZ == nil, window != nil, !box.isEmpty,
           let still = host.resizableSnapshotView(from: box, afterScreenUpdates: false, withCapInsets: .zero) {
            still.frame = host.convert(box, to: self)
            still.isUserInteractionEnabled = false
            addSubview(still)
            promotionSnapshot = still
        }
        overlayHost = nil
        sentOverlayBox = nil
        leaveOnScreen = false
        overlayScrolls = []
        returnID += 1
        if promotionSnapshot != nil {
            webView.layer.opacity = 0
            // Older bundled pages do not acknowledge the return.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self, returnID] in self?.finishReturn(returnID) }
        }
        NNWebKit.call(webView, "__nnWebIsland.overlay", "null", returnID)
        addSubview(webView)
        host.removeFromSuperview()
        sizeWebView()
    }

    /// The visible region shared by the independent scroll views around the island.
    private func scrollPort(in host: UIView) -> CGRect? {
        var port: CGRect?
        var parent = superview
        while let view = parent, !(view is NNPageScrollView) {
            if view is NNOverflowScrollView {
                let rect = view.convert(view.bounds, to: host)
                port = port?.intersection(rect) ?? rect
            }
            parent = view.superview
        }
        return port?.isNull == true ? .zero : port
    }

    /// The layer over the screen's viewport, the page filling it, its in-flow content at the island's box.
    private func placeOverlay(_ host: NNWebOverlayHost) {
        if leaveOnScreen, distanceToScreen == 0 { return leaveOverlay() }
        guard let layer = document?.fixedView, let webView else { return }
        // Portals cover the system bars. Explicitly ordered fixed controls still
        // share the document's inset fixed root and its coordinates.
        let viewport = host.fixedZ == nil ? (layer.superview?.bounds ?? layer.frame) : layer.bounds
        let resized = host.bounds.size != viewport.size
        host.frame = viewport
        webView.frame = host.bounds
        let box = convert(bounds, to: host)
        let port = scrollPort(in: host)
        guard resized || box != sentOverlayBox || port != host.port else { return }
        sentOverlayBox = box
        host.port = port
        var position: [String: Any] = ["x": box.minX, "y": box.minY, "width": box.width, "height": box.height]
        position["viewport"] = [host.bounds.width, host.bounds.height]
        if let port { position["clip"] = [port.minX, port.minY, port.width, port.height] }
        let json = NNModuleRegistry.json(position) ?? "null"
        NNWebKit.call(webView, "__nnWebIsland.overlay", json)
    }

    /// A touch outside the overlay's boxes went to the native page: the page's outside-press listeners close them.
    fileprivate func pressedOutside() {
        if let webView { NNWebKit.call(webView, "__nnWebIsland.outside") }
    }

    /// Hardware Tab (DOM/NNFocus.move): the island is a stop in the native order once its page rendered. Entering
    /// focuses the page's first (last) tabbable element, Tab inside it the next one (focus.js); the page posts `tabOut`
    /// past its ends and native focuses what follows the island.
    var takesTab: Bool { pageRendered }
    /// The page draws portals or fixed boxes (its last `overlay` message): an island with nothing in flow (a cookie
    /// banner portaled to the body) is still a Tab stop at its place while they show (vela-copy-a11y).
    private(set) var overlayDrawn = false
    var islandElement: NNElement? { element }
    func focusEnter(forward: Bool) {
        guard let webView else { return received(["type": "tabOut", "forward": forward]) } // (gone meanwhile: passed)
        webView.becomeFirstResponder() // its fields' keys go to the page; Tab (and a non-field's keys: focusKey) reach the screen's commands
        NNWebKit.call(webView, "__nnWebIsland.focusEnter", forward)
    }
    /// iOS: a hardware key while the page's focused element is not a field: WebKit delivers none to a script-focused
    /// button or radio, so the screen's key command forwards it (focus.js
    /// `key`: keydown, Chrome's default action, `keyScroll` when unused). False while a field of the page has focus.
    var takesKeys: Bool { pageField == nil }
    func focusKey(_ key: String, shift: Bool) {
        if let webView { NNWebKit.call(webView, "__nnWebIsland.key", key, shift) }
    }
    func focusTab(forward: Bool) {
        if let webView { NNWebKit.call(webView, "__nnWebIsland.tab", forward) } else { received(["type": "tabOut", "forward": forward]) }
    }

    /// A tap on native content: the page's focused element blurs, as a tap outside it does in a browser (focus.js).
    func blurPage() {
        if let webView { NNWebKit.call(webView, "__nnWebIsland.blur") }
    }

    /// A function prop called on the web side: dispatched to the island that rendered the element.
    private func call(_ body: [String: Any]) {
        guard let element, let document else { return }
        let sent = (body["t"] as? NSNumber)?.doubleValue ?? 0 // web Date.now() with sub-ms
        let payload: [String: Any] = ["fn": body["fn"] ?? "", "args": body["args"] ?? [], "callId": body["callId"] ?? 0]
        let result = document.delegate?.document(document, dispatch: "webCall", to: element, payload: payload) ?? []
        if !result.contains(.handled) { reply(callId: (body["callId"] as? NSNumber)?.intValue ?? 0, ok: false, json: "\"no handler\"") }
        guard sent > 0 else { return }
        let timings = NNWebIslands.shared.timings // the island's commit is applied: next frame is the change on screen
        timings.append("callToNativeMs", Date().timeIntervalSince1970 * 1000 - sent)
        NNFirstFrame.after { timings.append("callToFrameMs", Date().timeIntervalSince1970 * 1000 - sent) }
    }

    /// A touch in the page that must not scroll the screen (CSS `touch-action`, or a prevented touchstart): the scroll
    /// views around the island stop panning until it ends; a pan that already began is cancelled.
    private func holdScrolling(_ hold: Bool) {
        heldScrollViews.forEach { $0.isEnabled = true }
        heldScrollViews = []
        guard hold else { return }
        // the pans of the scroll views on the way up; they sit on the views around it (the page's is on the screen's
        // view: Render/NNPageScrollView, so an island in a fixed box holds the page too)
        var view = superview
        while let v = view {
            for g in v.gestureRecognizers ?? [] where g.isEnabled && (g.delegate as? UIScrollView)?.panGestureRecognizer === g {
                g.isEnabled = false
                heldScrollViews.append(g)
            }
            view = v.superview
        }
    }

    /// `__nn.webReply`: the result of a function prop call.
    func reply(callId: Int, ok: Bool, json: String) {
        if let webView { NNWebKit.call(webView, "__nnWebIsland.reply", callId, ok, json) }
    }

    /// For the automation tree: what the island is and its state.
    var automationInfo: [String: Any] {
        ["module": module, "reason": NNWebIslands.shared.bundle?.manifest.web?.modules[module] ?? "", "mounted": mounted,
         "rendered": rendered, "height": contentHeight, "holdsScrolling": !heldScrollViews.isEmpty, "swipeHolds": swipeHolds.map { [$0.minX, $0.minY, $0.width, $0.height] }, "style": sentStyle ?? "",
         "theme": sentTheme, "overlay": overlayHost != nil,
         "metrics": metrics.map { ["width": $0.width, "fillsWidth": $0.fillsWidth, "maxWidth": $0.maxWidth, "fillsHeight": $0.fillsHeight, "grow": $0.grow, "minHeight": $0.minHeight, "empty": $0.empty, "margins": $0.margins] } as Any]
    }
}

/// The overlay layer of a web island whose portals or fixed boxes are on screen: the screen's viewport, above its
/// fixed boxes. Touches on what the page draws there (its rects) and on the island's own box go to the page; others go
/// through to the native page, and are a press outside for the page (a menu closes, as a tap outside it does on the web).
final class NNWebOverlayHost: UIView {
    weak var source: NNElement?
    private struct PanOwner { weak var port: NNOverflowScrollView? }
    private var owners: [PanOwner] = []

    /// A promoted WebView is no longer a descendant of its own scroll views.
    /// Their recognizers and the page's need a common ancestor until it returns.
    func sharePan(of port: NNOverflowScrollView, in screen: UIView) {
        owners.append(PanOwner(port: port))
        if port.promotedPages == 0 { screen.addGestureRecognizer(port.panGestureRecognizer) }
        port.promotedPages += 1
    }

    override func willMove(toSuperview newSuperview: UIView?) {
        if newSuperview == nil {
            for owner in owners {
                guard let port = owner.port else { continue }
                port.promotedPages -= 1
                if port.promotedPages == 0 { port.addGestureRecognizer(port.panGestureRecognizer) }
            }
            owners.removeAll()
        }
        super.willMove(toSuperview: newSuperview)
    }

    /// The in-flow part retains its original scroll chain, fixed controls do not.
    static func panOrigin(_ hit: UIView, at point: CGPoint, in screen: UIView) -> UIView {
        var current: UIView? = hit
        while let view = current, view !== screen {
            if let host = view as? NNWebOverlayHost, let port = host.port, let island = host.island {
                let p = host.convert(point, from: screen)
                if port.contains(p), host.rects?.contains(where: { $0.contains(p) }) == false { return island }
                return hit
            }
            current = view.superview
        }
        return hit
    }


    /// Document order breaks ties even when a sibling changes only its z-index.
    /// Keep that order independently of layer.zPosition.
    func place(in root: UIView) {
        guard let source else { return }
        let next = root.subviews.first { view in
            guard view !== self, let other = (view as? NNBoxView)?.box?.owner ?? (view as? NNWebOverlayHost)?.source else { return false }
            return NNStacking.precedes(source, other)
        }
        if let next { root.insertSubview(self, belowSubview: next) } else { root.addSubview(self) }
    }

    var fixedZ: CGFloat?
    var port: CGRect?
    private weak var island: NNWebIslandView?
    /// What the page draws in the layer (its viewport's coordinates); nil until measured there: every touch is the page's.
    var rects: [CGRect]?
    private var outsideAt: TimeInterval = -1

    init(island: NNWebIslandView) {
        self.island = island
        super.init(frame: .zero)
        backgroundColor = .clear
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        guard let rects, let island else { return super.point(inside: point, with: event) }
        if rects.contains(where: { $0.contains(point) }) || (port?.contains(point) != false && island.convert(island.bounds, to: self).contains(point)) { return true }
        if let event, event.type == .touches, event.timestamp != outsideAt { // once per touch (UIKit asks more than once)
            outsideAt = event.timestamp
            island.pressedOutside()
        }
        return false
    }
}

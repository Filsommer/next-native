// The view controller an overlay (NNOverlays) or a modal route's slot (NNRouteSheets) is presented in: a sheet (UISheetPresentationController with detents
// from the content's height or the Drawer's snap points, grabber, the popup's background color as its surface; Liquid
// Glass only with `native-glass`), an anchored popover (UIPopoverPresentationController, also on phones, in the
// popup's color), or a full-screen container whose CSS backdrop
// and centered popup are drawn as on the web (the modal). Its content is the document's boxes for the overlay's
// parts, in an NNDocumentView (touches press and click elements as on the page) inside a scroll view, which
// NNKeyboard insets so a focused field stays above the keyboard. Escape (hardware keyboard, VoiceOver's two-finger
// scrub) and outside taps ask JS to close it. UIKit handles sheet swipes and taps outside popovers.

import UIKit

/// What an NNOverlayController presents: an overlay's parts (NNOverlay) or a modal route's slot (NNRouteSheet).
protocol NNPresentedContent: AnyObject {
    /// Lays the content out in `container` at `width` (nil: its own) and `height` (nil: its content's); its size.
    func layout(width: CGFloat?, height: CGFloat?, in container: UIView) -> CGSize
    /// A sheet's or popover's surface: the system's glass, or the content's CSS background (nil: the system's).
    var surface: (glass: Bool, color: UIColor?) { get }
    /// An outside tap may take it down. An overlay can set a separate swipe policy.
    var dismissible: Bool { get }
    /// The user took it down (`controller`'s swipe, outside tap).
    func userDismissed(_ controller: NNOverlayController, reason: String)
    /// Where the page stacks it (its parts' highest NNToastLayer.level): at or above the toaster's, it covers the toasts.
    var stackLevel: Int { get }
    /// A swipe or an outside tap asks first (`dismissAttempted`) instead of taking it down: a route sheet whose modal
    /// page has navigate listeners (NNRouteSheets.asksBeforeDismiss).
    var asksBeforeDismiss: Bool { get }
    /// UIKit kept it (`isModalInPresentation`) when the user tried to take it down.
    func dismissAttempted(_ controller: NNOverlayController)
    /// A persistent sheet (Base UI `modal={false}`): never dimmed, the page behind it interactive at every detent, resting
    /// above the system tab bar.
    var nonModal: Bool { get }
}

extension NNPresentedContent {
    var asksBeforeDismiss: Bool { false }
    func dismissAttempted(_ controller: NNOverlayController) {}
    var nonModal: Bool { false }
}

final class NNOverlayController: UIViewController, UISheetPresentationControllerDelegate, UIPopoverPresentationControllerDelegate,
    UIGestureRecognizerDelegate {
    enum Mode: String { case sheet, modal, popover }

    let mode: Mode
    /// A route presentation's style (SPEC §10.6a): a formSheet's detents, grabber and corners (`.sheet`), a full-screen
    /// route (`.modal`, opaque, in from the bottom, its content scrolling) or a transparent one (`.modal`, clear).
    let route: NNRoutePresentation?
    private(set) weak var content: NNPresentedContent?
    /// An overlay's own features: Escape and outside taps ask JS, snap points, the popover's anchor.
    private var overlay: NNOverlay? { content as? NNOverlay }
    private let contentView = NNDocumentView()
    private let scrollView = NNOverlayScrollView()
    private var contentSize: CGSize = .zero
    /// A snapshot shown while the overlay is dismissed after its elements were removed (a route sheet: until its next
    /// content is laid out, `unfreeze`).
    private var frozen: UIView?
    /// `-NNOverlayTimings YES`: tap → presentation → first frame → settled.
    var timing: NNOverlayTiming?
    private static let contentDetent = UISheetPresentationController.Detent.Identifier("nn-content")
    /// A phone's sheet when the page is edge to edge (`viewportFit: 'cover'`, SPEC §10.5): the sheet adds no safe-area inset
    /// of its own, whatever its content: the bottom is the content's CSS, as on the web, where it keeps clear of the home
    /// indicator with env(safe-area-inset-bottom) (the safe area then); content without that runs under it, as in Safari.
    private var cssClearsBottom: Bool {
        overlay != nil && mode == .sheet && modalPresentationStyle == .pageSheet && (contentView.document?.env.safeArea[2] ?? 0) > 0
    }

    init(content: NNPresentedContent, document: NNDocument, mode: Mode, regularWidth: Bool, route: NNRoutePresentation? = nil) {
        self.mode = mode
        self.route = route
        self.content = content
        super.init(nibName: nil, bundle: nil)
        contentView.document = document
        switch mode {
        case .sheet: modalPresentationStyle = regularWidth ? .formSheet : .pageSheet
        case .modal:
            modalPresentationStyle = .overFullScreen
            modalTransitionStyle = route?.style == .fullScreenModal ? .coverVertical : .crossDissolve
        case .popover: modalPresentationStyle = .popover
        }
        presentationController?.delegate = self
        isModalInPresentation = !content.dismissible
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// Also while the content asks before it goes (UIKit then springs a drag back and calls didAttemptToDismiss).
    override var isModalInPresentation: Bool {
        get { super.isModalInPresentation || content?.asksBeforeDismiss == true }
        set { super.isModalInPresentation = newValue }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        applySurface()
        scrollView.frame = view.bounds
        scrollView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        // a popover's arrow is inside its view's safe area (on top when it opens below the trigger)
        scrollView.contentInsetAdjustmentBehavior = mode == .modal || cssClearsBottom ? .never : mode == .popover ? .always : .automatic
        scrollView.keyboardDismissMode = .interactive
        scrollView.addSubview(contentView)
        view.addSubview(scrollView)
        if mode == .modal {
            view.accessibilityViewIsModal = true // the page under it is out of reach, as Base UI's inert outside
            let tap = UITapGestureRecognizer(target: self, action: #selector(tappedOutside))
            tap.cancelsTouchesInView = false
            tap.delegate = self
            view.addGestureRecognizer(tap)
        }
    }

    /// Lays the content out before presenting: a sheet's detent and a popover's size come from it. Returns its height.
    @discardableResult
    func prepare(width: CGFloat) -> CGFloat {
        loadViewIfNeeded()
        guard let content else { return 0 }
        switch mode {
        case .sheet:
            contentSize = content.layout(width: min(width, 700), height: nil, in: contentView)
            configureSheet()
        case .popover:
            contentSize = content.layout(width: nil, height: nil, in: contentView)
            preferredContentSize = popoverSize(contentSize)
        case .modal:
            // laid out at the full-screen size once presented; a route's content first decides whether it shows anything
            if route != nil { contentSize = layoutRoute(in: presentingSize(width: width)) }
        }
        place(contentSize)
        return contentSize.height
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        if sideInset.width > 0 { placeBesideBar() } // (UIKit put the container back at the window's size)
        layoutContent()
    }

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        if overlay?.focusHold != nil { layoutContent() } // in the window now: a focused field's content joins it
        timing?.appearing()
        barMoved() // measured again in the window (prepare may have run while a navigation carried the bar)
        overlay?.screenMark?.appearing()
        overlay?.screenMark = nil
        NNToastLayer.shared.restack() // in its container now: the toasts go below it when the page stacks it above the toaster
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        timing?.appeared()
        timing = nil
        // Overlay sheets and routes with navigation listeners ask before closing on an outside tap.
        if mode == .sheet, dimmedTap == nil, let container = presentationController?.containerView {
            let tap = UITapGestureRecognizer(target: self, action: #selector(dimmedTapped(_:)))
            tap.cancelsTouchesInView = false
            tap.delegate = self
            container.addGestureRecognizer(tap)
            dimmedTap = tap
        }
    }

    private weak var dimmedTap: UITapGestureRecognizer?
    private weak var sheetExit: UIViewPropertyAnimator?

    // Let JS refuse the tap before UIKit starts an exit that would expose the page to a second tap.
    // Only the dimmed area participates (shouldReceive below). Pans still belong to UIKit.
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        mode == .sheet && overlay?.nonModal == false && other is UITapGestureRecognizer
    }

    @objc private func dimmedTapped(_ g: UITapGestureRecognizer) {
        guard overlay != nil || content?.asksBeforeDismiss == true, content?.nonModal != true, !super.isModalInPresentation, let pc = presentationController,
              let container = pc.containerView, !view.convert(view.bounds, to: container).contains(g.location(in: container)) else { return }
        if overlay != nil { tappedOutside() } else { presentationControllerDidAttemptToDismiss(pc) }
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { g === dimmedTap }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if keepsBarAbove, presentingViewController == nil {
            keepsBarAbove = false
            overlay?.overlays?.keepBarAbove?(nil)
        }
        DispatchQueue.main.async { NNToastLayer.shared.restack() } // once UIKit removed its container view
    }

    /// The sheet's or popover's surface: the popup's CSS background color, so it looks like the app's card (an opaque
    /// color also covers the system's glass sheet background on iOS 26); the system's Liquid Glass only when the popup
    /// asks for it with `native-glass` (NNOverlays.surface).
    private var isFullScreenRoute: Bool { route?.style == .fullScreenModal }

    /// The window's size (the presented container's) before it is presented.
    private func presentingSize(width: CGFloat) -> CGSize {
        let window = presentingViewController?.view.window ?? contentView.document?.view.window
        return CGSize(width: width, height: window?.bounds.height ?? UIScreen.main.bounds.height)
    }

    /// A full-screen or transparent route's content at the container's size, the screen as its viewport as a page's is
    /// (its CSS keeps clear of the status bar and home indicator with env(safe-area-inset-*), as on a screen): a
    /// full-screen one scrolls when taller (at least the screen's height: its surface fills it); a transparent one's
    /// viewport-sized backdrop (`fixed inset-0`) reaches the edges.
    private func layoutRoute(in bounds: CGSize) -> CGSize {
        guard let content else { return .zero }
        let viewport = bounds
        let size = content.layout(width: viewport.width, height: viewport.height, in: contentView)
        guard size.height >= 1 else { return size }
        contentView.frame = CGRect(x: 0, y: 0, width: viewport.width, height: max(size.height, viewport.height))
        scrollView.contentSize = contentView.frame.size
        // content that fits does not move, as a page's (NNScreenController.updatePageBounce): no rubber band on a welcome
        // or login screen, but with the keyboard up (a drag takes it down)
        let screen = contentView.document.flatMap { NNScreenController.screen(of: $0.view) }
        let bounces = contentView.document.map(NNScreenController.pageOverscrollY) != "none"
        if scrollView.bounces != bounces { scrollView.bounces = bounces }
        scrollView.alwaysBounceVertical = isFullScreenRoute && bounces && (screen?.keyboardInset ?? 0) > 0
        return contentView.frame.size
    }

    private func applySurface() {
        if mode == .modal, isFullScreenRoute, let content { // opaque: the page's surface (the card's background, the canvas)
            let color = content.surface.color ?? .systemBackground
            if view.backgroundColor != color { view.backgroundColor = color }
            return
        }
        guard mode != .modal, let content else { view.backgroundColor = .clear; return }
        let surface = content.surface
        let color = surface.glass ? UIColor.clear : surface.color ?? .systemBackground
        if view.backgroundColor != color { view.backgroundColor = color }
        if mode == .popover, let popover = popoverPresentationController {
            let tint = surface.glass ? nil : color
            if popover.backgroundColor != tint { popover.backgroundColor = tint }
        }
    }

    /// Lays the content out at the container's current size (the overlay's content or the size changed).
    func layoutContent() {
        guard isViewLoaded, frozen == nil, let content, view.bounds.width > 0 else { return }
        // an overlay's presentation that was replaced (its size class flipped) and is going: the content is the next one's
        if let overlay, overlay.controller !== self { return }
        applySurface()
        isModalInPresentation = !content.dismissible
        switch mode {
        case .sheet:
            let size = content.layout(width: view.bounds.width, height: nil, in: contentView)
            place(size)
            if abs(size.height - contentSize.height) > 0.5 {
                contentSize = size
                // Finish pending content layout in its own animation context. Otherwise
                // animateChanges can grow a newly mounted scroll view's clip from zero.
                contentView.layoutIfNeeded()
                updateDetents(animated: true)
            }
            applySnapPoint(animated: true)
            if overlay?.element?.props["keepsHeight"]?.bool == true { trackInnerScroll() }
        case .popover:
            let size = content.layout(width: nil, height: nil, in: contentView)
            place(size)
            contentSize = size
            let preferred = popoverSize(size)
            if preferred != preferredContentSize { preferredContentSize = preferred }
        case .modal where route != nil:
            contentSize = layoutRoute(in: view.bounds.size)
        case .modal:
            // the page's viewport for fixed boxes (its fixed layer: the safe area, the whole screen with
            // viewport-fit=cover), as a centered dialog or a side Sheet sits on the web
            let viewport = modalViewport()
            _ = content.layout(width: viewport.width, height: viewport.height, in: contentView)
            contentView.frame = viewport
            scrollView.contentSize = view.bounds.size
            scrollView.alwaysBounceVertical = false
            // a viewport-sized backdrop (`fixed inset-0`) reaches the screen's edges: under the status bar and the home
            // indicator too, as the dimming covers the whole screen on the web
            if viewport != view.bounds, let el = overlay?.element, let backdrop = NNOverlays.part("backdrop", in: el)?.boxView,
               let parent = backdrop.superview, abs(backdrop.bounds.width - viewport.width) < 1, abs(backdrop.bounds.height - viewport.height) < 1 {
                backdrop.frame = parent.convert(view.bounds, from: view)
            }
            // Fixed bottom and side panels end at the safe area. Extend their surface
            // under the home indicator as in NNPositioning, keeping controls in place.
            if let popup = overlay?.popup, popup.style?[.position].keyword == "fixed",
               popup.style?[.bottom].number == 0, let box = popup.box, box.parentBox === overlay?.root {
                let frame = box.layoutFrame
                let bleed = abs(frame.maxY - viewport.height) < 0.5 ? contentView.document?.fixedBleed ?? 0 : 0
                box.view.bounds.size.height = frame.height + bleed
                box.view.center.y = frame.midY + bleed / 2
            }
        }
    }

    /// The page's fixed layer in this view's coordinates (the full view while it is not in a window).
    private func modalViewport() -> CGRect {
        guard let fixed = contentView.document?.fixedView, fixed.window != nil, view.window != nil else { return view.bounds }
        let r = fixed.convert(fixed.bounds, to: view)
        return r.width > 0 && r.height > 0 ? r : view.bounds
    }

    private func place(_ size: CGSize) {
        contentView.frame = CGRect(origin: .zero, size: CGSize(width: mode == .popover ? size.width : max(size.width, view.bounds.width), height: size.height))
        // above the tab bar over the sheet's bottom (its home-indicator part is the safe area's, or the CSS's env())
        let barInset = barExtra
        if scrollView.contentInset.bottom != barInset { scrollView.contentInset.bottom = barInset; scrollView.verticalScrollIndicatorInsets.bottom = barInset }
        scrollView.contentSize = contentView.frame.size
        scrollView.alwaysBounceVertical = false
    }

    private func popoverSize(_ size: CGSize) -> CGSize {
        let window = presentingViewController?.view.window?.bounds.size ?? UIScreen.main.bounds.size
        return CGSize(width: min(size.width, window.width - 32), height: min(size.height, window.height * 0.8))
    }

    /// The content's elements are about to leave while it is still on screen: keep what it shows for the dismissal
    /// (or, a route sheet, until its next content: `unfreeze`).
    func freezeContent() {
        guard isViewLoaded, frozen == nil, let snapshot = scrollView.snapshotView(afterScreenUpdates: false) else { return }
        snapshot.frame = scrollView.frame
        view.addSubview(snapshot)
        frozen = snapshot
    }

    /// A route sheet's slot shows new content (another photo): laid out, the picture of the previous one fades out over it.
    func unfreeze() {
        guard let frozen else { return }
        self.frozen = nil
        layoutContent()
        guard NNRouter.animates else { return frozen.removeFromSuperview() }
        UIView.animate(withDuration: 0.2, animations: { frozen.alpha = 0 }, completion: { _ in frozen.removeFromSuperview() })
    }

    /// Takes the presentation down with what it shows (a route sheet's slot reverted), after a presentation that still
    /// runs (UIKit drops a dismissal requested meanwhile).
    func dismissShown(animated: Bool) {
        freezeContent()
        if isBeingPresented, let coordinator = transitionCoordinator {
            coordinator.animate(alongsideTransition: nil) { [weak self] _ in DispatchQueue.main.async { self?.dismissShown(animated: animated) } }
            return
        }
        guard let presenter = presentingViewController, !isBeingDismissed else { return }
        // the controller presenting exactly this one: a full-screen presentation's `presentingViewController` is the one
        // below the presentations it covers (a sheet's presenter), whose dismissal would take that sheet down too
        var owner: UIViewController? = presenter
        while let o = owner, o.presentedViewController !== self { owner = o.presentedViewController }
        (owner ?? presenter).dismiss(animated: animated)
    }

    // MARK: - Sheets

    private func configureSheet() {
        guard let sheet = sheetPresentationController else { return }
        measureBar()
        // (a vaul Drawer's handle is the app's own: `grabber={false}`)
        sheet.prefersGrabberVisible = route?.grabber ?? overlay?.element?.props["grabber"]?.bool ?? true
        // a persistent sheet (Stocks' news, Maps): scrolling its content at a smaller detent drags it up first (UIKit's
        // default, said here)
        sheet.prefersScrollingExpandsWhenScrolledToEdge = true
        if let r = route?.cornerRadius { sheet.preferredCornerRadius = CGFloat(r) }
        sheet.prefersEdgeAttachedInCompactHeight = true
        sheet.widthFollowsPreferredContentSizeWhenEdgeAttached = true
        updateDetents(animated: false)
        applySnapPoint(animated: false)
        if let first = route?.detents.first { sheet.selectedDetentIdentifier = Self.routeDetent(first) } // the first is the initial one
    }

    /// The snap point JS asks for, when it asks for another (vaul's Handle, a controlled `snapPoint` set by the app); a
    /// user's settle that JS answers with that detent changes nothing. Android: NNSheetView.computeGeometry.
    private func applySnapPoint(animated: Bool) {
        guard let sheet = sheetPresentationController, let snap = overlay?.element?.props["snapPoint"]?.string, snap != appliedSnap,
              let i = snapPoints()?.firstIndex(of: snap) else { return }
        appliedSnap = snap
        let id = Self.snapDetent(i)
        guard sheet.selectedDetentIdentifier != id else { return }
        if animated { sheet.animateChanges { sheet.selectedDetentIdentifier = id } } else { sheet.selectedDetentIdentifier = id }
    }
    private var appliedSnap: String?

    /// A vaul Drawer's content keeps its height, its own list scrolls inside it (`keepsHeight`): UIKit's sheet tracks
    /// that list, so a drag down scrolls it back to its top before it pulls the sheet down, as vaul's drawer does (with
    /// the sheet's own scroll view, which does not scroll then, every drag down took the sheet down). Below the highest
    /// snap point every drag moves the sheet, as vaul's (its lists scroll at the last snap point only): the list holds
    /// its scrolling and the sheet's own scroll view, at its top, is the tracked one (a drag on the list scrolled it
    /// inside a 148 pt sheet).
    private func trackInnerScroll() {
        func scrollable(in v: UIView) -> UIScrollView? {
            for sub in v.subviews {
                if let s = sub as? UIScrollView, s.contentSize.height > s.bounds.height + 1 { return s }
                if let s = scrollable(in: sub) { return s }
            }
            return nil
        }
        let inner = scrollable(in: contentView)
        let raised = snapPoints() == nil || sheetPresentationController.map { sheet in // (none selected: UIKit's first)
            (sheet.selectedDetentIdentifier ?? sheet.detents.first?.identifier) == largestDetent(sheet.detents) } ?? true
        // (isScrollEnabled, not its pan: NNScrollLatch then hands the drag to the sheet's scroll view, not to the list)
        if heldInner !== inner, let held = heldInner { held.isScrollEnabled = true; heldInner = nil }
        if let inner, inner.isScrollEnabled != raised { inner.isScrollEnabled = raised; heldInner = raised ? nil : inner }
        let target = raised ? inner ?? scrollView : scrollView
        if contentScrollView(for: .top) !== target { setContentScrollView(target, for: .all) }
    }
    private weak var heldInner: UIScrollView?

    private func snapPoints() -> [String]? {
        overlay?.element?.props["snapPoints"]?.array?.compactMap(\.string).nilIfEmpty
    }

    private static func snapDetent(_ i: Int) -> UISheetPresentationController.Detent.Identifier { .init("nn-snap-\(i)") }

    /// Base UI snap points: fractions of the viewport height (0–1), pixels (numbers above 1, "px"), or "rem" (`rem`: the
    /// document's root font size, as Base UI resolves it; Android NNSheetView.snapHeight).
    static func snapHeight(_ s: String, max: CGFloat, rem: CGFloat) -> CGFloat {
        if s.hasSuffix("px"), let v = Double(s.dropLast(2)) { return min(CGFloat(v), max) }
        if s.hasSuffix("rem"), let v = Double(s.dropLast(3)) { return min(CGFloat(v) * rem, max) }
        guard let v = Double(s) else { return max }
        return v <= 1 ? CGFloat(v) * max : min(CGFloat(v), max)
    }

    private static func routeDetent(_ d: String) -> UISheetPresentationController.Detent.Identifier {
        d == "large" ? .large : d == "fit" ? contentDetent : .init("nn-route-\(d)")
    }

    private func updateDetents(animated: Bool) {
        guard let sheet = sheetPresentationController else { return }
        var detents: [UISheetPresentationController.Detent]
        let clear = cssClearsBottom ? contentView.document?.view.window?.safeAreaInsets.bottom ?? 0 : 0
        if let route, !route.detents.isEmpty {
            // a formSheet's (SPEC §10.6a): fractions of the largest height, the content's height (capped), large
            detents = route.detents.map { d in
                switch d {
                case "large": return .large()
                case "fit": return .custom(identifier: Self.contentDetent) { [weak self] ctx in min(max((self?.contentSize.height ?? 0) - clear, 1), ctx.maximumDetentValue) }
                default:
                    let f = CGFloat(Double(d) ?? 1)
                    return .custom(identifier: Self.routeDetent(d)) { ctx in f * ctx.maximumDetentValue }
                }
            }
        } else if let points = snapPoints() {
            // a persistent sheet's snap points are its part above the tab bar (a detent's height leaves out the bottom
            // safe area, which the bar covers too)
            let rem = CGFloat(contentView.document?.rootRem ?? 16), bar = barExtra
            detents = points.enumerated().map { i, p in
                .custom(identifier: Self.snapDetent(i)) { ctx in min(Self.snapHeight(p, max: ctx.maximumDetentValue - bar, rem: rem) + bar, ctx.maximumDetentValue) }
            }
        } else {
            // a detent's height leaves out the home indicator's area, which the content's own padding covers with
            // `viewportFit: 'cover'` (env(safe-area-inset-bottom), as on the web)
            let bar = barExtra
            detents = [.custom(identifier: Self.contentDetent) { [weak self] ctx in min((self?.contentSize.height ?? 0) - clear + bar, ctx.maximumDetentValue) }]
            let screen = presentingViewController?.view.window?.bounds.height ?? UIScreen.main.bounds.height
            // (not for a vaul Drawer, whose content keeps its max-height: it never grows past it, a drag scrolls its list)
            if contentSize.height > screen * 0.75, overlay?.element?.props["keepsHeight"]?.bool != true { detents.append(.large()) }
        }
        // non-modal: never dimmed, the page behind takes touches and scrolls at every detent; a vaul Drawer's
        // `fadeFromIndex`: not dimmed below that snap point (UIKit: the page there takes touches; vaul's clear overlay
        // closes the drawer on a tap: LIMITS)
        let fade = (overlay?.element?.props["fadeFrom"]?.number).map { Int($0) } ?? 0
        let undimmed = content?.nonModal == true ? largestDetent(detents)
            : fade > 0 && fade < (snapPoints()?.count ?? 0) && route == nil ? Self.snapDetent(fade - 1) : nil
        let apply = {
            sheet.detents = detents
            sheet.largestUndimmedDetentIdentifier = undimmed
            sheet.invalidateDetents()
        }
        if animated { sheet.animateChanges(apply) } else { apply() }
    }

    /// The detent that is the highest on this screen (its height in the window's).
    private func largestDetent(_ detents: [UISheetPresentationController.Detent]) -> UISheetPresentationController.Detent.Identifier? {
        if detents.contains(where: { $0.identifier == .large }) { return .large }
        guard let points = snapPoints(), !points.isEmpty else { return detents.last?.identifier }
        let window = presentingViewController?.view.window ?? contentView.document?.view.window
        return Self.snapDetent(Self.largestSnapIndex(points, max: window?.bounds.height ?? UIScreen.main.bounds.height,
                                                     rem: CGFloat(contentView.document?.rootRem ?? 16)))
    }

    /// The highest of Base UI snap points at `max` (its first when they tie; Android NNSheetView.largestSnap).
    static func largestSnapIndex(_ points: [String], max: CGFloat, rem: CGFloat) -> Int {
        var best = 0
        for (i, p) in points.enumerated() where snapHeight(p, max: max, rem: rem) > snapHeight(points[best], max: max, rem: rem) { best = i }
        return best
    }

    // MARK: - Persistent sheets and the tab bar

    /// How much of a non-modal sheet the system tab bar covers (0: none, or not a persistent sheet). Such a sheet rests
    /// above the bar, which stays on top and tappable, as Find My's: one covering the bar would trap the user in its tab
    /// (Stocks and Maps have no tab bar). UIKit presents every sheet over the whole window, so the router keeps the bar in
    /// the window above this sheet's container while it is up (`keepBarAbove`; presentations opened later, a Dialog's
    /// sheet, still cover it); the detents and the content's bottom inset count the bar (snap points are the part
    /// above it).
    private(set) var barOverlap: CGFloat = 0
    /// The room of a vertical system tab bar (the iPhone Duo's, on its trailing edge): UIKit presents the sheet over the
    /// whole window, where it covered the bar and took its taps; the sheet's container is narrowed to the part beside
    /// the bar instead (`placeBesideBar`), so the sheet sits beside it as the page does (the bar's room is the page's
    /// safe area). `left`: the bar is at the leading edge of an RTL screen.
    private(set) var sideInset: (width: CGFloat, left: Bool) = (0, false)
    private var keepsBarAbove = false
    /// The bar's height above the bottom safe area (which a sheet's detents and safe area already leave out).
    private var barExtra: CGFloat {
        barOverlap > 0 ? max(0, barOverlap - ((view.window ?? contentView.document?.view.window)?.safeAreaInsets.bottom ?? 0)) : 0
    }

    private func measureBar() {
        let persistent = mode == .sheet && content?.nonModal == true
        barOverlap = persistent ? Self.barOverlap(overlay?.overlays?.bottomBar?()) : 0
        sideInset = persistent ? Self.sideInset(overlay?.overlays?.sideBar?()) : (0, false)
    }

    /// How much of the window's width a vertical `bar` takes from its edge (NNOverlays.sideBar), and at which edge.
    static func sideInset(_ bar: UIView?) -> (width: CGFloat, left: Bool) {
        guard let bar, !bar.isHidden, bar.alpha > 0, let window = bar.window else { return (0, false) }
        let f = bar.convert(bar.bounds, to: window)
        return f.midX < window.bounds.midX ? (max(0, f.maxX), true) : (max(0, window.bounds.maxX - f.minX), false)
    }

    /// How much of the window's bottom `bar` (NNOverlays.bottomBar) takes: from its top to the window's bottom.
    static func barOverlap(_ bar: UIView?) -> CGFloat {
        guard let bar, !bar.isHidden, bar.alpha > 0, let window = bar.window else { return 0 }
        return max(0, window.bounds.maxY - bar.convert(bar.bounds, to: window).minY)
    }

    /// The system tab bar is where it rests now (NNRouter.embed: placed again after a navigation carried it): a
    /// persistent sheet measures it again (its detents and bottom inset count it) and keeps it above its container.
    /// `resized`: only its height changed where it rests (an accessory of the app's own code came or went): a sheet
    /// resting on it follows; one still coming in measures and takes its place in viewIsAppearing (a container UIKit has
    /// not put in the window yet cannot have the bar above it).
    func barMoved(resized: Bool = false) {
        guard mode == .sheet, content?.nonModal == true, isViewLoaded, !isBeingDismissed, keepsBarAbove || !resized else { return }
        let old = barOverlap
        measureBar()
        if barOverlap != old {
            updateDetents(animated: presentingViewController != nil)
            place(contentSize)
        }
        placeBesideBar() // (also the first time in the window: no container before)
        if barOverlap > 0, !keepsBarAbove, let container = presentationController?.containerView, container.window != nil {
            keepsBarAbove = true
            overlay?.overlays?.keepBarAbove?(container)
        }
    }

    /// A persistent sheet's container spans the window but a vertical tab bar's column (`sideInset`); UIKit sizes the
    /// container to the window again on a resize (a fold), so this runs at each layout of the sheet too.
    private func placeBesideBar() {
        guard mode == .sheet, content?.nonModal == true, let container = presentationController?.containerView,
              let window = container.window, container.superview === window else { return }
        let beside = sideInset.width > 0 && sideInset.width < window.bounds.width / 2
        guard beside || narrowed else { return } // (otherwise UIKit's own frame, untouched)
        var frame = window.bounds
        if beside {
            frame.size.width -= sideInset.width
            if sideInset.left { frame.origin.x = sideInset.width }
        }
        narrowed = beside
        if container.frame != frame { container.frame = frame }
    }
    private var narrowed = false

    /// A persistent sheet whose page a switch with no animation parks goes at once (NNOverlays.subtreeWillDisappear):
    /// hidden now, before its content leaves; UIKit removes the container with the presentation a frame later.
    func hideContainer() {
        presentationController?.containerView?.isHidden = true
    }

    /// A persistent sheet whose page a navigation parks fades out with it (and back in when a cancelled swipe brings
    /// the page back) without being dismissed (NNOverlays.subtreeWillDisappear); hidden, it takes no touches.
    func fadeContainer(in shown: Bool) {
        guard let container = presentationController?.containerView else { return }
        container.isUserInteractionEnabled = shown
        guard NNRouter.animates else { container.alpha = shown ? 1 : 0; return }
        UIView.animate(withDuration: 0.25, delay: 0, options: [.beginFromCurrentState]) { container.alpha = shown ? 1 : 0 }
    }

    func sheetPresentationControllerDidChangeSelectedDetentIdentifier(_ sheet: UISheetPresentationController) {
        guard let overlay, let raw = sheet.selectedDetentIdentifier?.rawValue, raw.hasPrefix("nn-snap-"),
              let i = Int(raw.dropFirst(8)) else { return }
        if overlay.element?.props["keepsHeight"]?.bool == true { trackInnerScroll() }
        NNHaptics.automatic(.selection, on: overlay.popup, "sheet detent") // a drag settled on another detent (DOM/NNHaptics)
        overlay.overlays?.dispatch(overlay, "snapPointChange", ["index": i, "snapPoint": snapPoints()?[i] ?? ""])
    }

    // MARK: - Popovers

    /// Anchors a popover to the trigger; `side` is Base UI's (where the popup goes): UIKit flips it when it does not fit.
    func anchor(to anchor: (view: UIView, rect: CGRect)?, side: String) {
        guard let popover = popoverPresentationController else { return }
        popover.delegate = self
        if let anchor {
            popover.sourceView = anchor.view
            popover.sourceRect = anchor.rect
        } else if let host = overlay?.overlays?.host?.view {
            popover.sourceView = host
            popover.sourceRect = CGRect(x: host.bounds.midX, y: host.bounds.midY, width: 0, height: 0)
        }
        // Base UI's side when the content fits there, else the opposite one (UIKit then picks among them)
        let size = preferredContentSize
        let window = anchor?.view.window?.bounds ?? UIScreen.main.bounds
        let frame = anchor.map { $0.view.convert($0.rect, to: nil) } ?? .zero
        let room: (UIPopoverArrowDirection) -> Bool = { d in
            switch d {
            case .up: frame.maxY + size.height + 24 < window.maxY
            case .down: frame.minY - size.height - 24 > window.minY + 44
            case .left: frame.maxX + size.width + 16 < window.maxX
            default: frame.minX - size.width - 16 > window.minX
            }
        }
        let (preferred, opposite): (UIPopoverArrowDirection, UIPopoverArrowDirection) = switch side {
        case "top": (.down, .up)
        case "left", "inline-start": (.right, .left)
        case "right", "inline-end": (.left, .right)
        default: (.up, .down)
        }
        popover.permittedArrowDirections = room(preferred) ? preferred : room(opposite) ? opposite : [preferred, opposite]
    }

    /// Popovers stay anchored on compact width (`--native-presentation: popover` on a phone).
    func adaptivePresentationStyle(for controller: UIPresentationController, traitCollection: UITraitCollection) -> UIModalPresentationStyle { .none }

    // MARK: - Dismissal

    func presentationControllerShouldDismiss(_ presentationController: UIPresentationController) -> Bool {
        content?.dismissible ?? true
    }

    // UIKit lets the page receive taps during the exit. Ask JS to close before a tap can open
    // another sheet, but only once the drag has committed. A tap on the dimming view starts
    // non-interactively. Route sheets keep their navigation decision at didDismiss.
    func presentationControllerWillDismiss(_ presentationController: UIPresentationController) {
        guard mode == .sheet, overlay != nil, let coordinator = transitionCoordinator else { return }
        if coordinator.isInteractive {
            coordinator.notifyWhenInteractionChanges { [weak self] context in
                if !context.isInteractive && !context.isCancelled { self?.commitSheetDismissal(in: context.containerView) }
            }
        } else {
            commitSheetDismissal(in: coordinator.containerView, reason: "outside-press")
        }
    }

    func commitSheetDismissal(in container: UIView, reason: String = "swipe") {
        guard let overlay, overlay.controller === self, !overlay.dismissing else { return }
        overlay.dismissing = true
        if let element = overlay.element, NNFocus.isModalOverlay(element) {
            let backdrop = MovingPanel(frame: container.bounds)
            backdrop.panel = view
            backdrop.sheet = self
            backdrop.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            container.insertSubview(backdrop, at: 0)
        }
        overlay.overlays?.dispatch(overlay, "dismiss", ["reason": reason])
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        content?.userDismissed(self, reason: mode == .sheet ? "swipe" : "outside-press")
    }

    func presentationControllerDidAttemptToDismiss(_ presentationController: UIPresentationController) {
        content?.dismissAttempted(self)
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        if gestureRecognizer === dimmedTap, view.bounds.contains(touch.location(in: view)) { return false }
        guard let popup = overlay?.popup?.boxView, popup.window != nil else { return true }
        // A portalled menu can extend past the card. Its own outside-press handling
        // owns the touch, including a press on an option below the dialog.
        if overlay?.root.items.contains(where: {
            $0.owner?.props["$nnPart"]?.string == "positioner" && $0.view.bounds.contains(touch.location(in: $0.view))
        }) == true { return false }
        return !popup.bounds.contains(touch.location(in: popup))
    }

    @objc private func tappedOutside() { requestDismiss("outside-press") }

    override var keyCommands: [UIKeyCommand]? {
        [UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(escape))]
            + NNFocusKeys.commands(contentView.document, tab: #selector(tabPressed(_:)), key: #selector(keyPressed(_:)))
    }

    // Tab and Return/Space in a presented overlay (a field inside it has the keyboard): DOM/NNFocus, as the screen's
    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if !NNFocusKeys.pressed(presses, contentView.document) { super.pressesBegan(presses, with: event) }
    }

    @objc private func tabPressed(_ c: UIKeyCommand) { if let d = contentView.document { NNFocus.move(d, forward: !c.modifierFlags.contains(.shift)) } }
    @objc private func keyPressed(_ c: UIKeyCommand) { if let d = contentView.document { _ = NNFocus.key(NNFocus.keyName(c.input), shift: c.modifierFlags.contains(.shift), in: d) } }

    @objc private func escape() { requestDismiss("escape-key") }

    override func accessibilityPerformEscape() -> Bool {
        guard overlay != nil else { return super.accessibilityPerformEscape() }
        escape()
        return true
    }

    private func requestDismiss(_ reason: String) {
        guard let overlay, overlay.controller === self, !overlay.dismissing else { return }
        overlay.overlays?.requestDismiss(overlay, reason: reason)
    }

    #if DEBUG
    /// For the agent tree: "sheet 402×318".
    var inspection: String {
        "\(mode.rawValue) \(Int(contentSize.width.rounded()))×\(Int(contentSize.height.rounded()))"
    }
    #endif
}

// On iOS 26, UIKit hit-tests the exposed page during a noninteractive dismissal but
// discards the touch before UIApplication.sendEvent. Start interactive, as for a swipe,
// and commit immediately.
extension NNOverlayController: UIViewControllerTransitioningDelegate, UIViewControllerAnimatedTransitioning, UIViewControllerInteractiveTransitioning {
    // UIKit animates each sheet in a joint dismissal. A single noninteractive
    // transition blocks touches for the stack. Leave mixed stacks to UIKit.
    @discardableResult
    func prepareSheetExit() -> Bool {
        guard mode == .sheet, route == nil, content?.nonModal != true else { return false }
        if let above = presentedViewController {
            guard let sheet = above as? NNOverlayController, sheet.prepareSheetExit() else { return false }
        }
        // Committing an interactive exit clears UIKit's dimming in one frame.
        // Fade to the current detent first. Targeting a higher detent can leave
        // the dimming intercepting taps until the end of the dismissal.
        if let sheet = sheetPresentationController,
           let current = sheet.selectedDetentIdentifier ?? sheet.detents.first?.identifier {
            sheet.animateChanges { sheet.largestUndimmedDetentIdentifier = current }
        }
        transitioningDelegate = self
        return true
    }

    func animationController(forDismissed dismissed: UIViewController) -> UIViewControllerAnimatedTransitioning? { self }
    func interactionControllerForDismissal(using animator: UIViewControllerAnimatedTransitioning) -> UIViewControllerInteractiveTransitioning? { self }
    func transitionDuration(using context: UIViewControllerContextTransitioning?) -> TimeInterval { 0.5 }

    func startInteractiveTransition(_ context: UIViewControllerContextTransitioning) {
        context.finishInteractiveTransition()
        animateTransition(using: context)
    }

    // UIKit hit-tests the final frame. Keep taps on the moving panel off the page.
    private final class MovingPanel: UIView {
        weak var panel: UIView?
        weak var sheet: NNOverlayController?

        override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
            guard let panel, let superview, panel.isDescendant(of: superview) else { return false }
            // While JS holds a swiped modal open, cover the dimmed area too. Once
            // accepted (even by unmount), only the visible panel should take taps.
            if let sheet, let overlay = sheet.overlay, overlay.controller === sheet, overlay.dismissing,
               overlay.detachedAt == nil, let element = overlay.element, NNFocus.isModalOverlay(element) {
                return super.point(inside: point, with: event)
            }
            // The sheet can move on an ancestor layer, leaving its own frame at (0, 0).
            guard let moving = panel.layer.presentation(), let here = layer.presentation() else {
                return panel.convert(panel.bounds, to: self).contains(point)
            }
            return moving.convert(moving.bounds, to: here).contains(point)
        }
    }

    func animateTransition(using context: UIViewControllerContextTransitioning) {
        guard let panel = context.view(forKey: .from) else { return context.completeTransition(true) }
        let container = context.containerView
        let shield = MovingPanel(frame: container.bounds)
        shield.panel = panel
        container.addSubview(shield)
        let animator = UIViewPropertyAnimator(duration: transitionDuration(using: context), dampingRatio: 1) {
            if UIAccessibility.prefersCrossFadeTransitions { panel.alpha = 0 }
            else { panel.frame.origin.y = container.bounds.maxY }
        }
        animator.addCompletion { _ in
            shield.removeFromSuperview()
            context.completeTransition(!context.transitionWasCancelled)
        }
        sheetExit = animator
        animator.startAnimation()
    }

    // A replacement is ready. Shorten the exit once so UIKit can present it.
    func finishSheetExit() {
        guard let animator = sheetExit else { return }
        sheetExit = nil
        (presentedViewController as? NNOverlayController)?.finishSheetExit()
        // Let the current flush register the pending presentation before calling its completion.
        DispatchQueue.main.async {
            guard animator.state == .active else { return }
            // Completing removes the dimming with the container. While the panel
            // still has visible travel, give the fade time to catch up.
            animator.pauseAnimation()
            let remaining = 1 - animator.fractionComplete
            if remaining > 0.05 {
                animator.continueAnimation(withTimingParameters: nil, durationFactor: remaining)
                return
            }
            animator.stopAnimation(false)
            animator.finishAnimation(at: .end)
        }
    }
}

/// A tooltip next to its trigger (`--native-presentation: callout`): the popup drawn as CSS styles it, above the
/// trigger (below when there is no room), kept inside the window, in a view that never takes touches.
final class NNCallout {
    let content = UIView()

    init() {
        content.isUserInteractionEnabled = false
        content.alpha = 0
    }

    func show(size: CGSize, anchor: CGRect, in window: UIWindow, side: String, offset: CGFloat) {
        let area = window.bounds.inset(by: window.safeAreaInsets).insetBy(dx: 8, dy: 4)
        let above = CGRect(x: anchor.midX - size.width / 2, y: anchor.minY - offset - size.height, width: size.width, height: size.height)
        let below = CGRect(x: above.minX, y: anchor.maxY + offset, width: size.width, height: size.height)
        var frame = side == "bottom" ? (below.maxY <= area.maxY ? below : above) : (above.minY >= area.minY ? above : below)
        frame.origin.x = min(max(frame.minX, area.minX), area.maxX - frame.width)
        content.frame = frame
        if content.superview !== window { window.addSubview(content) }
        UIView.animate(withDuration: 0.15) { self.content.alpha = 1 }
    }

    func hide(animated: Bool) {
        let view = content
        guard animated else { return view.removeFromSuperview() }
        UIView.animate(withDuration: 0.2, animations: { view.alpha = 0 }, completion: { _ in view.removeFromSuperview() })
    }
}

#if !NN_STRIP_DIAGNOSTICS
/// `-NNOverlayTimings YES`: per presentation, ms from the tap that opened it to the first frame showing its content and
/// to the end of its animation, and the memory footprint before, after and 1 s after. Documents/nn-overlay.json.
final class NNOverlayTiming {
    static let isEnabled = UserDefaults.standard.bool(forKey: "NNOverlayTimings")
    /// The last touch that ended on a document (UITouch.timestamp: the CACurrentMediaTime clock).
    static var lastTouchEnd: CFTimeInterval = 0
    private static var records: [[String: Any]] = []

    private var record: [String: Any]
    private let start: CFTimeInterval

    private init(_ record: [String: Any], start: CFTimeInterval) {
        self.record = record
        self.start = start
    }

    /// `kind`: an overlay's (`dialog`…) or `route-sheet`; `presentation`: how it shows (`sheet`, a route sheet's slot).
    static func start(_ kind: String, _ presentation: String) -> NNOverlayTiming? {
        guard isEnabled else { return nil }
        let now = CACurrentMediaTime()
        let tap = now - lastTouchEnd < 1 ? lastTouchEnd : now
        return NNOverlayTiming(["kind": kind, "presentation": presentation, "tapToPresentMs": ms(now - tap),
                                "footprintBeforeMiB": footprintMiB()], start: tap)
    }

    /// The presented view is in the window: the next frame is the first that shows its content.
    func appearing() {
        MainActor.assumeIsolated {
            NNFirstFrame.after { [self] in record["tapToFirstFrameMs"] = Self.ms(CACurrentMediaTime() - start) }
        }
    }

    func appeared() {
        record["tapToSettledMs"] = Self.ms(CACurrentMediaTime() - start)
        record["footprintAfterMiB"] = Self.footprintMiB()
        var record = self.record
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
            record["footprint1sMiB"] = Self.footprintMiB()
            Self.records.append(record)
            Self.write()
        }
    }

    /// A record of its own (NNOverlayBench's memory with every overlay open).
    static func note(_ record: [String: Any]) {
        records.append(record)
        write()
    }

    private static func ms(_ t: CFTimeInterval) -> Double { (t * 10_000).rounded() / 10 }

    static func footprintMiB() -> Double {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let kr = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
        }
        return kr == KERN_SUCCESS ? (Double(info.phys_footprint) / 1_048_576 * 10).rounded() / 10 : 0
    }

    private static func write() {
        guard let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first,
              let data = try? JSONSerialization.data(withJSONObject: records, options: [.prettyPrinted]) else { return }
        try? data.write(to: dir.appendingPathComponent("nn-overlay.json"))
    }
}
#else
// NN_STRIP_DIAGNOSTICS (plain release builds, build-direct.sh): no timings, the call sites stay
final class NNOverlayTiming {
    static var lastTouchEnd: CFTimeInterval { get { 0 } set {} }
    static func start(_ kind: String, _ presentation: String) -> NNOverlayTiming? { nil }
    func appearing() {}
    func appeared() {}
}
#endif

private extension Array {
    var nilIfEmpty: Self? { isEmpty ? nil : self }
}

/// The overlay's scroll view (a sheet's, popover's or modal's content taller than it): a pan that a box under the finger
/// takes, or keeps at its edge under `overscroll-behavior: contain | none`, is that box's (NNScrollLatch), as on the page
/// (NNPageScrollView); only a pan the latch leaves to the overlay scrolls it (Chrome: the chain ends at a contain box).
final class NNOverlayScrollView: UIScrollView {
    /// Sticky boxes in the content stay in its visible part as it scrolls (NNPositioning.presented).
    override var contentOffset: CGPoint {
        didSet {
            guard contentOffset != oldValue, let d = (subviews.first { $0 is NNDocumentView } as? NNDocumentView)?.document,
                  !d.positioning.presented.isEmpty else { return }
            d.updateSticky()
        }
    }
    override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        guard g === panGestureRecognizer else { return super.gestureRecognizerShouldBegin(g) }
        let p = panGestureRecognizer.location(in: self), t = panGestureRecognizer.translation(in: self)
        if let d = NNScrollLatch.direction(panGestureRecognizer, in: self), let hit = hitTest(CGPoint(x: p.x - t.x, y: p.y - t.y), with: nil) {
            if !NNTouchAction.lets(hit, d) { return false } // the touch's touch-action (NNTouchAction)
            if let taker = NNScrollLatch.taker(from: hit, vertical: d.vertical, dir: d.dir), taker !== self { return false }
        }
        return super.gestureRecognizerShouldBegin(g)
    }
}

#if DEBUG
extension NNOverlayController {
    /// The agent's tap on UIKit's chrome around the content (a sheet's dimming view, outside a popover): what UIKit does
    /// for a finger there, a dismissal the delegate is asked about and told of (Automation/NNAutomation `tap {x, y}`).
    /// At the file's end, so release builds keep the line numbers of the code above (`!` traps carry them).
    func outsideTapped() {
        guard let pc = presentationController else { return }
        if mode == .sheet, overlay != nil { tappedOutside(); return }
        if isModalInPresentation { presentationControllerDidAttemptToDismiss(pc); return } // (UIKit's attempt)
        guard presentationControllerShouldDismiss(pc) else { return }
        presentingViewController?.dismiss(animated: true) { [weak self] in self?.presentationControllerDidDismiss(pc) }
    }
}
#endif

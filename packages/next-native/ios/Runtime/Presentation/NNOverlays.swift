// Overlays of the @base-ui/react shims (SPEC §10.1; the JS half is src/runtime/shims/base-ui/overlay.js). React renders
// an overlay's parts into an `nn-overlay` element that never takes part in the page's layout; this decides how it is
// presented, from the popup's `--native-presentation` (element CSS, then next-native.config.json `presentation`, then
// the platform: NNPresentation.decide), and presents it:
//   sheet    UISheetPresentationController, detents from the content's height (Drawer snap points), grabber; its
//            surface takes the popup's CSS background (Liquid Glass only with `native-glass` on the popup)
//   modal    centered over a full-screen container, drawn as on the web (backdrop and popup surface from CSS)
//   popover  UIKit's popover anchored to the trigger (flips at the screen's edges), its surface in the popup's color
//   callout  a tooltip next to the trigger while it is long-pressed (NNCallout)
//   inline   the app's markup and CSS where Base UI's portal would put it (web-faithful, SPEC §10.0): fixed parts in
//            the page's fixed layer, a Positioner anchored to its trigger as Floating UI places it (side, align,
//            offsets, flip, shift; its CSS vars --transform-origin, --anchor-width, --available-height…), outside
//            presses dismiss; none: not shown
// Inline and modal overlays animate with their CSS (enter/exit keyframes, Base UI's data-starting-style and
// data-ending-style transitions) on Core Animation: a closing overlay stays on screen until its popup's animations
// end, then `closed` lets JS unmount it, as Base UI waits for `getAnimations()` on the web.
// The content is laid out by the document like the page (same elements, styles, events), as a Yoga root of the
// presented container's size; its boxes' views live in that container. Events back to JS are dispatched on the
// nn-overlay element: dismiss {reason}, closed, opened, openChange {open, reason}, snapPointChange {index}.

import UIKit
import yoga

final class NNOverlay {
    enum Kind: String { case dialog, alertDialog = "alert-dialog", drawer, popover, tooltip, menu, contextMenu = "context-menu", select }

    weak var element: NNElement?
    weak var overlays: NNOverlays?
    /// Content root: the boxes of the overlay's parts, laid out at the presented container's size.
    let root = NNBox(kind: .container, owner: nil)
    var decision: (presentation: NNPresentation, reason: String)?
    var controller: NNOverlayController?
    var callout: NNCallout?
    var attachment: NNLongPressAttachment?
    /// A native dismissal (ours or the user's) is in flight: JS's `open = false` must not dismiss again.
    var dismissing = false
    /// next-native.config.json `bench`: the presentation's screen mark (NNScreenMarks).
    var screenMark: NNScreenMarks.OverlayMark?
    // CSS-driven presentations (inline, modal): the open state last seen, hidden after an exit, the pending wait for
    // animations, the order overlays were shown in (the topmost takes outside presses), the anchored placement
    var shownOpen = false
    var cssHidden = false
    /// A persistent sheet whose page a running navigation parked: faded out, still presented (NNOverlays.decide).
    var parkedDuringNavigation = false
    /// A persistent sheet a switch parked with no animation (another tab): presented again without one (NNOverlays.present).
    var returnsAtOnce = false
    var settleToken = 0
    var shownOrder = 0
    var placement: NNAnchoredPlacement?
    /// An inline ContextMenu opened by a long-press: the finger's point in the fixed layer (Base UI's point anchor).
    var anchorPoint: CGPoint?
    /// When the element left the document while alive (the islands runtime moving JS content between renders: parked
    /// for adoption, or in a slot holder waiting for JS); its presentation stays meanwhile.
    var detachedAt: CFTimeInterval?
    /// A presentation waits for a dismissal still running on the stack (it presents when that ends).
    var presentDeferred = false
    /// A Dialog, AlertDialog or Drawer open at the top of a modal route's slot (NNRouteSheet): its popup is the route
    /// sheet's card (presented inline there, without its backdrop and positioning), never a sheet of its own.
    var absorbed = false
    /// The presentation changed with a field in the content focused (a size class flip): the content waits in this
    /// hidden view of the screen, in the window, until the new presentation is (NNOverlays.holdFocus).
    var focusHold: UIView?
    weak var heldControl: NNFormControl?
    /// Each part's stack level in the page (NNToastLayer.level), read before a presentation's adjustments drop it.
    var levels: [String: Int] = [:]

    init(_ element: NNElement) { self.element = element }

    var id: String { element?.props["for"]?.string ?? "" }
    var kind: Kind { Kind(rawValue: element?.props["kind"]?.string ?? "") ?? .dialog }
    var isOpen: Bool { element.map(NNFocus.isOpenOverlay) == true }
    /// JS heard `opened` for this opening: a presentation flip shows it again without opening it again, as the web never
    /// re-opens it (Base UI's onOpenChangeComplete(true) once; Android: NNDocument.overlayEvent). Ends with `closed` or a close.
    var openedSent = false
    var dismissible: Bool { kind != .alertDialog && element?.props["dismissible"]?.bool != false }
    var swipeDismissible: Bool { element?.props["swipeDismissible"]?.bool ?? dismissible }
    var popup: NNElement? { element.flatMap { NNOverlays.part("popup", in: $0) } }
    /// "sheet (auto: compact width)": what the agent tree and the dev log show.
    var summary: String? { decision.map { "\($0.presentation.rawValue) (\($0.reason))" } }
    /// Its parts' highest stack level (a Drawer's backdrop, viewport and popup are `fixed z-50`), 0 without one.
    var stackLevel: Int { levels.values.max() ?? 0 }
}

extension NNOverlay: NNPresentedContent {
    func layout(width: CGFloat?, height: CGFloat?, in container: UIView) -> CGSize {
        overlays?.layoutContent(self, width: width, height: height, in: container) ?? .zero
    }
    var surface: (glass: Bool, color: UIColor?) { overlays?.surface(of: self) ?? (false, nil) }
    func userDismissed(_ c: NNOverlayController, reason: String) {
        if controller === c { overlays?.userDismissed(self, reason: reason) }
    }
    /// A Drawer or Dialog with `modal={false}` presented as a sheet: a persistent sheet (SPEC §10.1). A swipe below its
    /// smallest detent springs back and asks JS (Base UI's swipe dismissal: an app keeping `open` true keeps it up).
    var nonModal: Bool {
        (kind == .drawer || kind == .dialog) && element?.props["modal"]?.bool == false && decision?.presentation == .sheet
    }
    /// A Drawer or Dialog with `modal={false}` that is a persistent sheet, presented or parked with its page (no
    /// decision while parked): part of its page, not over it (back swipes, deployment switches: hasPresentation, hasOpen).
    var persistent: Bool {
        (kind == .drawer || kind == .dialog) && element?.props["modal"]?.bool == false && (decision == nil || decision?.presentation == .sheet)
    }
    // UIKit has one switch for both gestures. Keep a tap-only sheet up and handle the dimmed tap separately.
    var asksBeforeDismiss: Bool { nonModal || (decision?.presentation == .sheet && !swipeDismissible) }
    func dismissAttempted(_ c: NNOverlayController) {
        guard c.mode == .sheet, swipeDismissible, controller === c, !dismissing else { return }
        overlays?.dispatch(self, "dismiss", ["reason": "swipe"])
    }
}

final class NNOverlays {
    /// next-native.config.json `presentation` (from the manifest): the app's default per overlay (popover, dialog,
    /// drawer, tooltip).
    static var configured: [String: String] = [:]

    unowned let document: NNDocument
    /// The screen: overlays are presented from the top of its presentation stack.
    weak var host: UIViewController?
    /// The router's system tab bar at the screen's bottom, and where it goes while a persistent sheet is up: in the
    /// window above that sheet's container (nil: back in the router's view). NNOverlayController.barOverlap.
    var bottomBar: (() -> UIView?)?
    /// The vertical system tab bar beside the page (the iPhone Duo's): a persistent sheet sits beside it
    /// (NNOverlayController.sideInset).
    var sideBar: (() -> UIView?)?
    var keepBarAbove: ((UIView?) -> Void)?
    /// A navigation's animation or back swipe runs (the router's): a persistent sheet of the page coming in waits for it
    /// to land (`navigationEnded`), so it never shows over the page leaving, nor measures the bar a transition carries.
    var navigating: (() -> Bool)?
    private var overlays: [ObjectIdentifier: NNOverlay] = [:]
    /// Trigger elements by the id of the overlay they open (`$nnTrigger`).
    private var triggers: [String: Weak] = [:]
    #if DEBUG
    private static var reported: Set<String> = []
    #endif

    private struct Weak { weak var element: NNElement? }

    init(document: NNDocument) { self.document = document }

    var regularWidth: Bool { (host?.traitCollection.horizontalSizeClass ?? .compact) == .regular }

    // MARK: - Registry (NNDocument.createElement / setProps / forget)

    func created(_ el: NNElement) {
        if el.tag == "nn-overlay" {
            let o = NNOverlay(el)
            o.overlays = self
            overlays[ObjectIdentifier(el)] = o
        }
        if let t = el.props["$nnTrigger"]?.string { triggers[t] = Weak(element: el) }
    }

    func propsChanged(_ el: NNElement, _ changes: [String: NNValue?]) {
        if let t = changes["$nnTrigger"] ?? nil, let id = t.string { triggers[id] = Weak(element: el) }
    }

    /// Before the element's subtree is freed: a presented overlay keeps a snapshot while it is dismissed.
    func forgetting(_ el: NNElement) {
        guard el.tag == "nn-overlay", let o = overlays.removeValue(forKey: ObjectIdentifier(el)) else { return }
        retire(o, snapshot: true)
    }

    func trigger(of o: NNOverlay) -> NNElement? { triggers[o.id]?.element }
    /// Closes the open overlay presented last, as a swipe would (NNScreenTour's `dismiss`).
    func dismissTopmost() {
        guard let o = overlays.values.filter({ $0.isOpen && $0.controller?.presentingViewController != nil })
            .max(by: { depth($0) < depth($1) }) else { return }
        dispatch(o, "dismiss", ["reason": "swipe"])
    }

    /// How many presentations are below the topmost open overlay presented natively (nil: none): agent `dismiss` takes
    /// it before a route sheet it was presented over (a confirmation in a modal).
    var topmostDepth: Int? {
        overlays.values.filter { $0.isOpen && $0.controller?.presentingViewController != nil }.map(depth).max()
    }

    /// How many presentations are below `o`'s controller.
    private func depth(_ o: NNOverlay) -> Int {
        var n = 0, vc = o.controller?.presentingViewController
        while let p = vc { n += 1; vc = p.presentingViewController }
        return n
    }

    /// The overlay `el` (or an ancestor) is the trigger of.
    func overlay(triggeredBy el: NNElement) -> NNOverlay? {
        guard let t = el.closest({ $0.props["$nnTrigger"] != nil }), let id = t.props["$nnTrigger"]?.string else { return nil }
        return overlays.values.first { $0.id == id }
    }
    func overlay(_ el: NNElement) -> NNOverlay? { overlays[ObjectIdentifier(el)] }

    // MARK: - Styles (NNDocument.resolveStyles)

    /// `display` of an nn-overlay: its parts join the page only when it is presented inline (and not hidden after its
    /// exit, or closed while kept mounted).
    func display(of el: NNElement) -> String {
        guard let o = overlays[ObjectIdentifier(el)], o.decision?.presentation == .inline, !o.cssHidden else { return "none" }
        return "contents"
    }

    /// The overlay's content is laid out outside the page (a sheet, a dialog, a popover, a callout), not in it.
    func presents(_ el: NNElement) -> Bool {
        guard let o = overlays[ObjectIdentifier(el)], let p = o.decision?.presentation, p != .inline else { return false }
        return o.isOpen || o.controller != nil
    }

    /// The safe area of an overlay presented natively over a tab page whose content is edge to edge (`page`): the window's
    /// at the bottom. Its sheet or dialog covers the tab bar (a persistent sheet rests above it: the inset its scroll view
    /// has), so `env(safe-area-inset-bottom)` without the bar's height and its accessory's (Halo's sheets: 83, not 34).
    func safeArea(of el: NNElement, page: [Double]) -> [Double]? {
        guard page[2] > 0, let p = overlays[ObjectIdentifier(el)]?.decision?.presentation, p == .sheet || p == .modal || p == .popover,
              let window = host?.viewIfLoaded?.window else { return nil }
        return [page[0], page[1], min(page[2], Double(window.safeAreaInsets.bottom)), page[3]]
    }

    /// A sheet or popover of UIKit's: it keeps its content above the keyboard itself.
    func movesForKeyboard(_ el: NNElement) -> Bool {
        let p = overlays[ObjectIdentifier(el)]?.decision?.presentation
        return p == .sheet || p == .popover
    }

    /// What a presentation replaces in the parts' CSS: the backdrop and positioning (and, under UIKit's sheet and
    /// popover surfaces, the popup's own background, border, radius and shadow).
    func adjust(_ el: NNElement, _ s: inout NNComputedStyle) {
        guard let part = el.props["$nnPart"]?.string, let o = owner(of: el) else { return }
        if part != "trigger" { o.levels[part] = NNToastLayer.level(s) } // before the presentation drops the z-index
        guard let p = o.decision?.presentation, p != .modal, p != .inline || o.absorbed else { return }
        switch part {
        case "backdrop", "arrow": s[.display] = .keyword("none")
        case "positioner", "viewport": s[.display] = .keyword("contents")
        case "popup":
            Self.unposition(&s)
            if o.absorbed { Self.unsurface(&s, sheet: true, glass: false); break } // the route sheet's card
            guard p == .sheet || p == .popover else { break }
            // The app's surface: the popup keeps its background, and the sheet or popover takes its color
            // (NNOverlayController). The system's Liquid Glass surface only when the popup asks for it (`native-glass`,
            // SPEC §10.0: never automatic); the popup then draws no glass of its own inside it.
            let glass = Self.wantsGlass(s, p, env: document.env)
            // a vaul Drawer's content keeps its max-height (shadcn's `max-h-[80vh]`): its own list scrolls inside it, as
            // on the web (`keepsHeight`; Android NNSheets.adjust)
            let max = p == .sheet && o.element?.props["keepsHeight"]?.bool == true ? s[.maxHeight] : nil
            Self.unsurface(&s, sheet: p == .sheet, glass: glass)
            if let max { s[.maxHeight] = max }
            if glass { s.material = NNMaterial.none }
        default: break
        }
    }

    /// The popup asks for the system's glass surface (`--native-material: glass | glass-clear`): Liquid Glass on iOS 26
    /// (a popover's system surface before that).
    private static func wantsGlass(_ s: NNComputedStyle, _ p: NNPresentation, env: NNStyleEnv) -> Bool {
        let m = s.native[NNMaterial.property]
        return (m == "glass" || m == "glass-clear") && (env.liquidGlass || p == .popover)
    }

    /// What a sheet's or popover's surface shows: the system's glass, or the popup's CSS background color.
    func surface(of o: NNOverlay) -> (glass: Bool, color: UIColor?) {
        guard let s = o.popup?.style, let p = o.decision?.presentation else { return (false, nil) }
        if Self.wantsGlass(s, p, env: document.env) { return (true, nil) }
        let color = s[.backgroundColor].color.map(s.colorMatrix.apply).flatMap { $0.a > 0 ? $0.uiColor : nil }
        return (false, color)
    }

    /// The card of a hand-made modal in a route sheet (NNRouteSheet): unpositioned and unsurfaced like a popup under a
    /// sheet (its background stays: the sheet's surface takes its color).
    static func unsurfaceCard(_ s: inout NNComputedStyle) {
        unposition(&s)
        unsurface(&s, sheet: true, glass: false)
    }

    private static func unposition(_ s: inout NNComputedStyle) {
        for p: NNProp in [.position, .top, .right, .bottom, .left, .marginTop, .marginRight, .marginBottom, .marginLeft, .zIndex,
                          .transform, .translate, .rotate, .scale, .animationName, .opacity, .transitionProperty] {
            s[p] = NNComputedStyle.initial[p]
        }
        s[.transitionProperty] = .keyword("none")
    }

    private static func unsurface(_ s: inout NNComputedStyle, sheet: Bool, glass: Bool) {
        var props: [NNProp] = [.borderTopLeftRadius, .borderTopRightRadius, .borderBottomRightRadius, .borderBottomLeftRadius,
                               .boxShadow, .backdropFilter, .maxHeight, .overflowX, .overflowY, .filter]
        if glass { props.append(.backgroundColor) }
        if sheet { props += [.width, .maxWidth, .minWidth, .height, .minHeight] }
        for p in props { s[p] = NNComputedStyle.initial[p] }
        for p: NNProp in [.borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth, .outlineWidth] { s[p] = .number(0) }
    }

    private func owner(of el: NNElement) -> NNOverlay? {
        var e = el.parent
        while let cur = e {
            if cur.tag == "nn-overlay" { return overlays[ObjectIdentifier(cur)] }
            e = cur.parent
        }
        return nil
    }

    // MARK: - Update (end of NNDocument.flush)

    /// Decides every overlay's presentation; true when one changed (its parts restyle: the document flushes again).
    func decide() -> Bool {
        var changed = false
        for o in overlays.values {
            guard let el = o.element else { continue }
            let attached = isAttached(el)
            // a persistent sheet parked during a navigation (`subtreeWillDisappear`): it landed, the page is back (a
            // cancelled swipe: the sheet shows again) or gone (taken down now, unseen)
            if o.parkedDuringNavigation, navigating?() != true {
                o.parkedDuringNavigation = false
                if attached { o.controller?.fadeContainer(in: true) } else {
                    o.detachedAt = nil
                    retire(o, snapshot: false)
                    o.decision = nil
                    continue
                }
            }
            if !attached, o.parkedDuringNavigation { continue }
            // Out of the document but alive: the islands runtime moves an island's JS content through a detached holder
            // between two renders (a Server Action's refresh), and the same elements come back within a JS turn; as on
            // the web, where React keeps them in place, the presentation stays. Still out after a grace period: it goes
            // as if removed. (Retiring and re-presenting here put a second sheet on a stack that was still dismissing.)
            if !attached, o.decision != nil {
                if o.detachedAt == nil {
                    o.detachedAt = CACurrentMediaTime()
                    DispatchQueue.main.asyncAfter(deadline: .now() + Self.detachGrace) { [weak self, weak o] in
                        guard let self, let o else { return }
                        self.detachExpired(o)
                    }
                }
                continue
            }
            o.detachedAt = nil
            let d = attached ? decision(for: o) : nil
            // The owner may ignore a dismissal. Exclude the hidden tree immediately and
            // request one close per opening, even when the presentation did not change.
            let requested = el.props["open"]?.bool == true
            let suppress = requested && d?.presentation == NNPresentation.none
            if el.overlaySuppressed != suppress {
                el.overlaySuppressed = suppress
                if requested { NNFocus.overlayOpenChanged(el, in: document) }
                if suppress {
                    NNEventLoop.afterEvent { [weak self, weak o] in
                        guard let self, let o, o.element?.overlaySuppressed == true else { return }
                        dispatchNow(o, "dismiss", ["reason": "none"])
                    }
                } else if !requested { dispatch(o, "closed") }
            }
            guard d?.presentation != o.decision?.presentation || d?.reason != o.decision?.reason else { continue }
            let presentationChanged = d?.presentation != o.decision?.presentation
            if presentationChanged { retire(o, snapshot: false, presentsNext: d.map { [.sheet, .modal, .popover].contains($0.presentation) } == true) }
            o.decision = d
            if presentationChanged {
                if d?.presentation == .inline { beginInline(o) }
                document.markSubtreeDirty(el)
                changed = true
            }
            #if DEBUG
            if let summary = o.summary, Self.reported.insert("\(o.kind.rawValue)|\(summary)").inserted {
                NSLog("next-native: %@ presented as %@", o.kind.rawValue, summary)
            }
            #endif
        }
        return changed
    }

    /// How long an overlay may stay out of the document without losing its presentation (decide).
    static let detachGrace: CFTimeInterval = 0.3

    #if DEBUG
    /// Test hook (ios/Tests/DOM): each sheet / popover presentation and retirement asked of UIKit, with its animated flag
    /// (the DOM tests' window has no scene: UIKit never finishes a transition there, so its own state cannot tell).
    static var onTransition: ((_ what: String, _ animated: Bool) -> Void)?
    #endif

    private func detachExpired(_ o: NNOverlay) {
        guard !o.parkedDuringNavigation, let since = o.detachedAt, CACurrentMediaTime() - since >= Self.detachGrace - 0.001, let el = o.element,
              overlays[ObjectIdentifier(el)] === o, !isAttached(el) else { return }
        o.detachedAt = nil
        retire(o, snapshot: true)
        o.decision = nil
        document.markSubtreeDirty(el)
        document.setNeedsFlush()
    }

    /// Presents, updates and dismisses what the decisions and the open states ask for. True when an inline overlay's
    /// placement changed its parts' styles (the document lays out again).
    func update() -> Bool {
        var restyled = false
        // A presented parent lays out its own tree. Measure its inline children
        // only after that layout, regardless of dictionary iteration order.
        for o in overlays.values where o.decision?.presentation != .inline { _ = apply(o) }
        for o in overlays.values where o.decision?.presentation == .inline {
            if apply(o) { restyled = true }
        }
        lockPage()
        return restyled
    }

    /// The inline modal dialog shown (Dialog, AlertDialog, Sheet, Drawer), if any: as Base UI's scroll lock and inert
    /// outside, the page does not scroll and leaves the accessibility tree meanwhile (anchored popups opened by a touch
    /// lock nothing on the web: a swipe outside stays the page's). A modal one presented elsewhere (a sheet, at any
    /// detent; a centred modal; a route sheet's absorbed card) leaves the tree too. VoiceOver already stays in a UIKit
    /// presentation (its dimming view is accessibilityViewIsModal); this aligns the tree that snapshot clients read
    /// (XCUITest, the Accessibility Inspector's hierarchy) with Safari's, which lists the dialog only.
    private var pageLocked = false
    /// Whether a modal overlay hides the page (NNTopLayer's modal <dialog> keeps it hidden while one is open, and back).
    private(set) var pageHidden = false

    private func lockPage() {
        let modal = overlays.values.filter { o in
            o.element.map(NNFocus.isModalOverlay) == true && o.decision.map { $0.presentation != .none } == true
        }
        let inline = modal.filter { $0.decision?.presentation == .inline && !$0.absorbed }.max(by: { $0.shownOrder < $1.shownOrder })
        let hidden = !modal.isEmpty
        guard (inline != nil) != pageLocked || hidden != pageHidden else { return }
        pageHidden = hidden
        document.view.accessibilityElementsHidden = hidden || document.topLayer.hasModal
        guard (inline != nil) != pageLocked else { return }
        pageLocked = inline != nil
        (document.view.superview as? UIScrollView)?.isScrollEnabled = !pageLocked
        UIAccessibility.post(notification: .screenChanged, argument: inline?.popup?.boxView)
    }

    private func decision(for o: NNOverlay) -> (presentation: NNPresentation, reason: String) {
        o.absorbed = false
        if o.kind == .dialog || o.kind == .alertDialog || o.kind == .drawer, let slot = routeSheetSlot(of: o) {
            o.absorbed = true
            return (.inline, "absorbed (the route sheet of @\(slot))")
        }
        let popup = o.popup
        let option = popup?.props["data-native-overlay"]?.string ?? o.element?.props["data-native-overlay"]?.string
        let declared = option ?? popup?.nativeStyle(NNPresentation.property) ?? o.element?.nativeStyle(NNPresentation.property)
        let overlay: NNPresentation.Overlay
        switch o.kind {
        case .dialog, .alertDialog: overlay = popup?.props["data-side"] != nil ? .sheet : .dialog // shadcn's Sheet: a side
        case .drawer: overlay = .drawer
        case .popover: overlay = .popover
        case .tooltip: overlay = .tooltip
        case .menu, .contextMenu: overlay = .menu
        case .select: overlay = .select
        }
        var d = NNPresentation.decide(declared, overlay: overlay, regularWidth: regularWidth, configured: Self.configured[overlay.configKey])
        if d.presentation == .callout, o.kind != .tooltip {
            d = (.popover, d.reason + " (a callout anchors like a popover)")
        } else if d.presentation == .auto || d.presentation == .system {
            d = NNPresentation.decide(nil, overlay: overlay, regularWidth: regularWidth)
        }
        if option != nil { d.reason = d.reason.replacingOccurrences(of: NNPresentation.property, with: "data-native-overlay") }
        return d
    }

    /// The modal route slot whose sheet `o` is the wrapper of (a parallel slot's boundary presented as a sheet,
    /// NNRouteSheet): `o` is the root of the slot's content (the app's `<Modal>`). An overlay inside the content (a
    /// confirmation, a picker) is presented over the sheet as anywhere else.
    private func routeSheetSlot(of o: NNOverlay) -> String? {
        var e = o.element?.parent
        while let cur = e {
            if cur.tag == NNSegments.tag, !NNSegments.isChildrenSlot(cur.props) {
                guard cur.style?.display == "none", NNRouteSheets.contentRoot(of: cur) === o.element else { return nil }
                return cur.props["slot"]?.string
            }
            e = cur.parent
        }
        return nil
    }

    /// The overlay absorbed by the route sheet of the slot `el`.
    func absorbed(in el: NNElement) -> NNOverlay? {
        overlays.values.first { $0.absorbed && $0.element?.closest({ $0 === el }) != nil }
    }

    private func isAttached(_ el: NNElement) -> Bool {
        guard let root = document.root else { return false }
        return el.closest { $0 === root } != nil
    }

    private func apply(_ o: NNOverlay) -> Bool {
        if !o.isOpen { o.openedSent = false } // the next `opened` is a new opening's (closed without `closed`)
        guard o.element != nil, let p = o.decision?.presentation else { return false }
        if o.focusHold != nil, !o.isOpen { // closed before its next presentation: the held content goes (and its focus)
            releaseHold(o)
            if o.controller == nil { o.root.setItems([]) }
        }
        if o.detachedAt != nil { // out of the document for now (decide): JS may close it, nothing else changes
            if !o.isOpen, let c = o.controller, !o.dismissing { dismiss(o, c) }
            return false
        }
        // a tooltip's long-press only for a callout: under `none` (touch, the default) no touch opens it (Android's twin)
        if (o.kind == .tooltip && p == .callout) || (o.kind == .contextMenu && p == .inline) { attach(o) }
        else if o.attachment != nil { o.attachment?.detach(); o.attachment = nil }
        switch p {
        case .callout:
            if o.isOpen { showCallout(o) } else { hideCallout(o) }
        case .sheet, .modal, .popover:
            if o.isOpen {
                if let c = o.controller {
                    if o.dismissing { c.finishSheetExit() } else { c.layoutContent() }
                } else if !o.dismissing, !(o.nonModal && navigating?() == true) { present(o, p) }
            } else if let c = o.controller, !o.dismissing {
                dismiss(o, c)
            } else {
                o.returnsAtOnce = false // closed while its page was away: opened later, it comes up as any sheet does
            }
        case .inline:
            return applyInline(o)
        case .none, .auto, .system:
            break
        }
        return false
    }

    // MARK: - Inline (web-faithful): the app's markup and CSS, animated by its CSS

    private static var shownCounter = 0

    /// The overlay is now presented inline: hidden while closed (kept-mounted menus, selects, tooltips); an anchored
    /// one's positioner leaves the page's flow at once (fixed at 0,0 until placed), as Floating UI's `position: fixed`.
    private func beginInline(_ o: NNOverlay) {
        o.cssHidden = !o.isOpen
        o.shownOpen = false
        o.placement = nil
        if let positioner = o.element.flatMap({ Self.part("positioner", in: $0) }) {
            positioner.nativeDecls = NNAnchoredPlacement.unplaced
            positioner.styleDirty = true
        }
    }

    private func endInline(_ o: NNOverlay) {
        o.cssHidden = false
        o.shownOpen = false
        o.settleToken += 1
        o.placement = nil
        guard let el = o.element else { return }
        for part in ["positioner", "popup", "arrow", "backdrop"] {
            guard let e = Self.part(part, in: el) else { continue }
            e.nativeDecls = []
            e.nativeVars = [:]
            e.attributeOverrides = [:]
        }
        hold(o, false)
    }

    /// Open, closed and the waits in between; places an anchored popup. True when its parts restyle.
    private func applyInline(_ o: NNOverlay) -> Bool {
        guard let el = o.element else { return false }
        if o.isOpen {
            if !o.shownOpen {
                o.shownOpen = true
                Self.shownCounter += 1
                o.shownOrder = Self.shownCounter
                hold(o, false)
                settle(o, opening: true)
                if o.cssHidden { o.cssHidden = false; document.markSubtreeDirty(el); return true }
            }
            if o.absorbed { return false } // laid out in the route sheet, unpositioned
            let placed = place(o)
            return placeSnapPoint(o) || placed
        }
        guard o.shownOpen else { return false }
        o.shownOpen = false
        o.anchorPoint = nil
        hold(o, true)
        settle(o, opening: false)
        return false
    }

    /// Exit animations keep their last frame until the element goes (with `animation-fill-mode: none` the popup would
    /// flash back to its own values between the animation's end and JS unmounting it).
    private func hold(_ o: NNOverlay, _ on: Bool) {
        guard let el = o.element else { return }
        for part in ["backdrop", "positioner", "popup", "viewport"] { Self.part(part, in: el)?.boxView?.holdsAnimationEnd = on }
    }

    /// Waits for the popup's animations and transitions (they are added when the restyle lays out), then reports
    /// `opened`, or hides the overlay and reports `closed` (JS unmounts it; a kept-mounted one stays hidden).
    private func settle(_ o: NNOverlay, opening: Bool) {
        o.settleToken += 1
        let token = o.settleToken
        DispatchQueue.main.async { [weak self, weak o] in self?.waitForAnimations(o, token: token, opening: opening) }
    }

    private func waitForAnimations(_ o: NNOverlay?, token: Int, opening: Bool, polls: Int = 0) {
        guard let o, o.settleToken == token, let el = o.element else { return }
        if let wait = Self.animationsWait(o, polls: polls) {
            DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [weak self, weak o] in
                self?.waitForAnimations(o, token: token, opening: opening, polls: polls + 1)
            }
            return
        }
        if opening {
            dispatch(o, "opened")
            return
        }
        if o.decision?.presentation == .inline {
            o.cssHidden = true
            document.markSubtreeDirty(el)
            document.flush() // gone before the next frame (JS unmounts it after `closed`)
        }
        dispatch(o, "closed")
    }

    /// Places an inline Positioner against its trigger (Floating UI's computePosition with Base UI's defaults) and
    /// gives it Base UI's CSS vars. True when that changed its style.
    private func place(_ o: NNOverlay) -> Bool {
        guard let el = o.element, let positioner = Self.part("positioner", in: el), let box = positioner.box,
              let trigger = trigger(of: o), let anchor = document.frames(of: trigger).first else { return false }
        // A sheet has a smaller viewport and its own origin. Position an inline child
        // in that presentation's coordinates, including when a submenu is nested again.
        var parent = owner(of: el)
        while let p = parent, p.decision?.presentation == .inline { parent = p.element.flatMap { owner(of: $0) } }
        let host = parent?.root.view ?? document.fixedView
        let viewport = host.bounds.size
        guard viewport.width > 0, viewport.height > 0 else { return false }
        let rect = o.anchorPoint.map { host.convert(CGRect(origin: $0, size: .zero), from: document.fixedView) }
            ?? document.view.convert(anchor, to: host)
        let p = positioner.props
        // the arrow part (Radix's Popover.Arrow, Base UI's Popover.Arrow…), when it is shown: Radix's Popper keeps the
        // popup its height further from the anchor (`offset(sideOffset + arrowHeight)`)
        let arrow = Self.part("arrow", in: el)
        let arrowSize = arrow?.box.flatMap { $0.layoutFrame.isNull ? nil : $0.layoutFrame.size }
        let radix = p["data-radix-popper-content-wrapper"] != nil
        let placement = NNAnchoredPlacement.compute(anchor: rect, floating: box.layoutFrame.size, viewport: viewport,
                                                    side: p["side"]?.string ?? "bottom", align: p["align"]?.string ?? "center",
                                                    sideOffset: CGFloat(p["sideOffset"]?.number ?? 0) + (radix ? arrowSize?.height ?? 0 : 0),
                                                    alignOffset: CGFloat(p["alignOffset"]?.number ?? 0),
                                                    collisionPadding: CGFloat(p["collisionPadding"]?.number ?? Double(NNAnchoredPlacement.padding)))
        // the arrow at the popup's edge facing the anchor, pointing at its centre (Floating UI's arrow middleware)
        var arrowDecls: [NNDecl] = [], arrowChanged = false
        if let arrowSize {
            let vertical = placement.side == "top" || placement.side == "bottom"
            let (offset, centered) = NNAnchoredPlacement.arrow(anchor: rect, origin: placement.origin, floating: box.layoutFrame.size,
                                                               side: placement.side, length: vertical ? arrowSize.width : arrowSize.height,
                                                               padding: CGFloat(p["arrowPadding"]?.number ?? 0))
            arrowDecls = NNInlineStyle.decls(NNAnchoredPlacement.arrowStyle(side: placement.side, offset: offset, centered: centered, radix: radix))
            if let arrow, !radix, arrow.attributeOverrides["data-uncentered"] != (centered ? nil : "") {
                arrow.attributeOverrides["data-uncentered"] = centered ? nil : ""
                arrow.styleDirty = true
                arrowChanged = true
            }
        }
        if let arrow, arrow.nativeDecls != arrowDecls {
            arrow.nativeDecls = arrowDecls
            arrow.styleDirty = true
            arrowChanged = true
        }
        guard placement != o.placement else { return arrowChanged }
        o.placement = placement
        positioner.nativeDecls = placement.decls
        positioner.nativeVars = placement.vars
        // a flipped side shows in `data-side`, which shadcn's slide-in-from-* variants read
        let requested = p["side"]?.string ?? "bottom"
        for part in [positioner, Self.part("popup", in: el), arrow].compactMap({ $0 }) {
            let flipped = placement.side != NNAnchoredPlacement.physical(requested) ? placement.logicalSide(requested) : nil
            if part.attributeOverrides["data-side"] != flipped {
                part.attributeOverrides["data-side"] = flipped
                part.styleDirty = true
            }
        }
        document.markSubtreeDirty(positioner) // its vars reach the popup's `origin-(--transform-origin)`
        return true
    }

    /// An inline Drawer with snap points rests at its snap point, as Base UI places it: `--drawer-snap-point-offset` on
    /// the popup (NNDrawerSnap) and, with two or more snap points, the backdrop's `--drawer-swipe-progress` (between the
    /// two highest snap points: the overlay is half as dark at the lower one). The viewport is the native layout
    /// viewport (`100dvh`: the safe area).
    private func placeSnapPoint(_ o: NNOverlay) -> Bool {
        guard o.kind == .drawer, let el = o.element, let points = el.props["snapPoints"]?.array?.compactMap(\.string), let first = points.first,
              let popup = o.popup, let box = popup.box else { return false }
        let viewport = document.fixedView.bounds.height, height = box.layoutFrame.height
        guard viewport > 0, height > 0 else { return false }
        let offset = { (point: String) in NNDrawerSnap.offset(point, viewport: viewport, popupHeight: height) }
        let active = offset(el.props["snapPoint"]?.string ?? first)
        var changed = false
        let value = "\((active * 10).rounded() / 10)px"
        if popup.nativeVars["--drawer-snap-point-offset"] != value {
            popup.nativeVars["--drawer-snap-point-offset"] = value
            document.markSubtreeDirty(popup)
            changed = true
        }
        let offsets = points.map(offset).sorted()
        if offsets.count >= 2, offsets[1] > offsets[0], let backdrop = Self.part("backdrop", in: el) {
            let progress = "\((min(max((active - offsets[0]) / (offsets[1] - offsets[0]), 0), 1) * 1000).rounded() / 1000)"
            if backdrop.nativeVars["--drawer-swipe-progress"] != progress {
                backdrop.nativeVars["--drawer-swipe-progress"] = progress
                backdrop.styleDirty = true
                changed = true
            }
        }
        return changed
    }

    /// The page scrolled: anchored inline popups follow their triggers (Floating UI's autoUpdate on scroll).
    func reposition() {
        if overlays.values.contains(where: { $0.decision?.presentation == .inline && $0.shownOpen && $0.placement != nil }) {
            document.setNeedsFlush()
        }
    }

    /// Persistent sheets with an overlay opened from them open when the page's current press began (`pressBegan`).
    private var heldAtPress: Set<ObjectIdentifier> = []

    /// A finger came down on the page (NNDocumentView): which persistent sheets have an open overlay opened from them.
    func pressBegan() {
        heldAtPress = Set(overlays.values.filter { $0.nonModal && $0.isOpen && hasOpenChild($0) }.map { ObjectIdentifier($0) })
    }

    private func hasOpenChild(_ o: NNOverlay) -> Bool {
        guard let el = o.element else { return false }
        return overlays.values.contains { $0 !== o && $0.isOpen && $0.element?.parent?.closest({ $0 === el }) != nil }
    }

    /// A tap reached `target`: the topmost open inline overlay closes when it was outside its popup and trigger (Base
    /// UI's outside press). True when the tap goes no further (a modal overlay: its backdrop takes it on the web).
    func outsidePress(_ target: NNElement) -> Bool {
        // a persistent sheet's page takes the tap; a dismissible one hears it (Base UI's non-modal outside press)
        let held = heldAtPress
        heldAtPress = []
        for o in overlays.values where o.nonModal && o.isOpen && o.dismissible && o.controller != nil && !o.dismissing && !o.parkedDuringNavigation {
            guard let el = o.element, target.closest({ $0 === el }) == nil else { continue }
            if let t = trigger(of: o), target.closest({ $0 === t }) != nil { continue }
            // an overlay opened from it is on top (a Dialog in the sheet), or was when the press began (it took the
            // press as its own outside press and closed before this click): that one's outside press only (Base UI's
            // floating tree decides at pointerdown: a parent with an open child ignores it; Android NNSheets.openInside)
            if held.contains(ObjectIdentifier(o)) || hasOpenChild(o) { continue }
            dispatchNow(o, "dismiss", ["reason": "outside-press"])
        }
        guard let o = overlays.values.filter({ $0.decision?.presentation == .inline && $0.isOpen && !$0.cssHidden && !$0.absorbed })
            .max(by: { $0.shownOrder < $1.shownOrder }) else { return false }
        if let popup = o.popup, target.closest({ $0 === popup }) != nil { return false }
        if let t = trigger(of: o), target.closest({ $0 === t }) != nil { return false }
        // dispatched now, before the press's click (the web's pointerdown comes first): a tap on another NavigationMenu
        // trigger closes the open item, then its click opens its own (queued, the close came after and won)
        if o.dismissible { dispatchNow(o, "dismiss", ["reason": "outside-press"]) }
        var modal = o.element?.props["modal"]?.bool != false
        // a submenu's menus close too when the press is outside them all (Floating UI's tree, as Base UI's menus)
        var menu = o
        while menu.kind == .menu || menu.kind == .contextMenu {
            guard let el = menu.element?.parent?.closest({ $0.tag == "nn-overlay" }), let parent = overlay(el), parent.isOpen,
                  parent.kind == .menu || parent.kind == .contextMenu, let popup = parent.popup, target.closest({ $0 === popup }) == nil else { break }
            dispatchNow(parent, "dismiss", ["reason": "outside-press"])
            modal = modal || el.props["modal"]?.bool != false
            menu = parent
        }
        // a menubar's menu: a press elsewhere in its bar is not taken (Base UI's modal menubar leaves the bar uncovered):
        // a tap on another trigger closes this menu and opens that one, on the first tap
        if let bar = o.element?.closest({ $0.props["role"]?.string == "menubar" }), target.closest({ $0 === bar }) != nil { modal = false }
        return modal
    }

    /// Ends what an overlay shows natively (its presentation changed, or it is gone): no events. `presentsNext`: another
    /// presentation of it follows (sheet, modal or popover), and a focused field in it keeps its focus (holdFocus).
    private func retire(_ o: NNOverlay, snapshot: Bool, presentsNext: Bool = false) {
        let held = presentsNext && holdFocus(o)
        if !held { releaseHold(o) }
        if o.decision?.presentation == .inline { endInline(o) }
        o.attachment?.detach()
        o.attachment = nil
        if let c = o.controller {
            o.controller = nil
            #if DEBUG
            Self.onTransition?("dismiss", snapshot)
            #endif
            if snapshot { c.freezeContent() }
            if c.presentingViewController != nil, !c.isBeingDismissed { Self.dismiss(c, animated: snapshot) }
        }
        o.callout?.hide(animated: snapshot)
        o.callout = nil
        if !held { o.root.setItems([]) }
        o.dismissing = false
    }

    /// The screen's visual viewport panned (NNScreenController.setVisualPan): modal containers lay their content out
    /// in the fixed layer's place again, so a CSS-drawn dialog moves with the page's fixed boxes.
    func panModals(_ pan: CGFloat) {
        for o in overlays.values { if let c = o.controller, c.mode == .modal, !o.dismissing { c.layoutContent() } }
    }

    // MARK: - Focus across a presentation change

    /// An open overlay's presentation changes (the size class flipped: a Dialog's sheet becomes the centered modal, a
    /// Popover's sheet UIKit's popover) while a field in it is the first responder. On the web the dialog stays and so
    /// does focus; UIKit's own adapting presentations keep their first responder too. Here the old presentation goes
    /// and the next one comes up after it, so the content (its views, the field's with the first responder) waits in a
    /// hidden view of the screen, in the window, and joins the next presentation's container once that is in the
    /// window (layoutContent): a view moved between superviews of one window stays the first responder, so no blur or
    /// focus reaches JS and the caret stays. (The retired controller no longer lays the content out: it would take it
    /// back into a view that is leaving the window.) False when nothing in it is focused.
    private func holdFocus(_ o: NNOverlay) -> Bool {
        if o.focusHold != nil { return true } // flipped again before the next presentation showed
        guard o.isOpen, o.controller != nil, !o.dismissing, let screen = host?.view, screen.window != nil,
              let control = MainActor.assumeIsolated({ Self.focusedControl(in: o.root.view) }) else { return false }
        let hold = UIView(frame: screen.bounds)
        hold.isHidden = true // never drawn (no offscreen pass for a transparent group)
        hold.isUserInteractionEnabled = false
        screen.addSubview(hold)
        hold.addSubview(o.root.view)
        o.focusHold = hold
        o.heldControl = control
        // presented again within a few frames; if it never is (its screen went away meanwhile) the content goes
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self, weak o, weak hold] in
            guard let self, let o, let hold, o.focusHold === hold else { return }
            releaseHold(o)
            if o.controller == nil { o.root.setItems([]) }
        }
        return true
    }

    /// The held content joined the next presentation's container (in the window). Presenting a sheet or popover hides
    /// the keyboard of the presenter's first responder (UIKit preserves its input views for the dismissal), which the
    /// field still was: it shows its keyboard again, and NNKeyboard keeps it above the keyboard in its new container. A
    /// field UIKit made resign on the way (none seen) is focused again.
    private func endHold(_ o: NNOverlay) {
        let control = o.heldControl
        releaseHold(o)
        guard let control, control.window != nil else { return }
        MainActor.assumeIsolated {
            guard Self.focusedControl(in: control) === control else { control.focus(); return }
            UIResponder.nnCurrentFirstResponder?.reloadInputViews()
            NNKeyboard.shared.focused(control)
        }
    }

    private func releaseHold(_ o: NNOverlay) {
        guard let hold = o.focusHold else { return }
        o.focusHold = nil
        o.heldControl = nil
        if o.root.view.superview === hold { o.root.view.removeFromSuperview() }
        hold.removeFromSuperview()
    }

    /// The form control in `view` whose field is the first responder.
    @MainActor private static func focusedControl(in view: UIView) -> NNFormControl? {
        guard let responder = UIResponder.nnCurrentFirstResponder as? UIView, responder.isDescendant(of: view) else { return nil }
        return sequence(first: responder, next: \.superview).first { $0 is NNFormControl } as? NNFormControl
    }

    // MARK: - Presentations

    private func present(_ o: NNOverlay, _ p: NNPresentation) {
        guard !o.presentDeferred, var presenter = host, presenter.viewIfLoaded?.window != nil else { return }
        // UIKit defers a presentation requested while a dismissal runs on the same stack (or drops it), and the
        // controller shows up later, unowned (an empty cart sheet that stayed on screen): wait for it to end
        if Self.afterStackSettles(from: presenter, presentingSheet: p == .sheet, { [weak self, weak o] in
            o?.presentDeferred = false
            self?.document.setNeedsFlush()
        }) {
            o.presentDeferred = true
            return
        }
        while let next = presenter.presentedViewController, !next.isBeingDismissed { presenter = next }
        let mode: NNOverlayController.Mode = p == .sheet ? .sheet : p == .popover ? .popover : .modal
        let c = NNOverlayController(content: o, document: document, mode: mode, regularWidth: regularWidth)
        o.controller = c
        c.timing = NNOverlayTiming.start(o.kind.rawValue, p.rawValue)
        o.screenMark = MainActor.assumeIsolated { NNScreenMarks.overlayStart(o) }
        c.prepare(width: presenter.view.window?.bounds.width ?? presenter.view.bounds.width)
        if mode == .popover {
            c.anchor(to: anchor(of: o), side: o.element.flatMap { Self.part("positioner", in: $0) }?.props["side"]?.string ?? "bottom")
        }
        if mode == .modal { // drawn as on the web: its CSS enter animations play, not UIKit's cross-dissolve
            presenter.present(c, animated: false)
            settle(o, opening: true)
            return
        }
        let animated = !o.returnsAtOnce
        o.returnsAtOnce = false
        #if DEBUG
        Self.onTransition?("present", animated)
        #endif
        presenter.present(c, animated: animated) { [weak self, weak o] in
            guard let o else { return }
            self?.dispatch(o, "opened")
        }
        MainActor.assumeIsolated { NNFrameRate.during(c.transitionCoordinator) } // sheets, popovers, alerts at the top rate
    }

    private func dismiss(_ o: NNOverlay, _ c: NNOverlayController) {
        o.dismissing = true
        if c.mode == .modal {
            // its CSS exit animations play first (keeping their last frame), then it goes at once. The wait counts as
            // a dismissal in flight: one starting below it (the cart sheet closing with its checkout alert) queues
            // behind it instead of taking the alert away mid-animation
            hold(o, true)
            c.layoutContent()
            let token = o.settleToken + 1
            o.settleToken = token
            Self.dismiss(c, animated: false, after: { [weak self, weak o] go in
                DispatchQueue.main.async { [weak self, weak o] in
                    guard let self, let o else { return go() }
                    self.afterAnimations(o, token: token, go)
                }
            }, completion: { [weak self, weak o] in
                guard let self, let o else { return }
                o.dismissing = false
                if o.controller === c { o.controller = nil }
                o.root.setItems([])
                hold(o, false)
                dispatch(o, "closed")
                document.setNeedsFlush()
            })
            return
        }
        Self.dismiss(c, animated: true, completion: { [weak self, weak o] in
            guard let self, let o else { return }
            o.dismissing = false
            if o.controller === c { o.controller = nil }
            o.root.setItems([])
            dispatch(o, "closed")
            document.setNeedsFlush() // reopened meanwhile: present again
        })
    }

    /// Dismisses `c` and whatever it presents. `dismiss(animated:)` on a controller that presents another (a sheet
    /// with its checkout alert on top) dismisses only that one, and UIKit ignores (or garbles) a dismissal while
    /// another runs on the same stack. So: the presenter dismisses (taking `c` and everything above it); a controller
    /// whose ancestor is already being dismissed by us goes with it; a dismissal running above `c` ends first. (The
    /// shop's Place order removes its alert and closes the cart sheet in one commit; the sheet stayed up, emptied.)
    /// `after` runs first and calls back when UIKit may dismiss (a modal's CSS exit animations); `c` counts as being
    /// dismissed from the start.
    private static func dismiss(_ c: UIViewController, animated: Bool, after: ((@escaping () -> Void) -> Void)? = nil,
                                completion: (() -> Void)? = nil) {
        if dismissing.contains(c) { pending[ObjectIdentifier(c), default: []].append { completion?() }; return } // already going
        var ancestor = c.presentingViewController
        while let a = ancestor {
            if dismissing.contains(a) { pending[ObjectIdentifier(a), default: []].append { completion?() }; return }
            ancestor = a.presentingViewController
        }
        if let above = c.presentedViewController, dismissing.contains(above) {
            pending[ObjectIdentifier(above), default: []].append { dismiss(c, animated: animated, after: after, completion: completion) }
            return
        }
        if let above = c.presentedViewController, above.isBeingDismissed, let coordinator = above.transitionCoordinator {
            coordinator.animate(alongsideTransition: nil) { _ in dismiss(c, animated: animated, after: after, completion: completion) }
            return
        }
        if c.presentingViewController == nil, c.isBeingPresented, let coordinator = c.transitionCoordinator {
            coordinator.animate(alongsideTransition: nil) { _ in dismiss(c, animated: animated, after: after, completion: completion) }
            return
        }
        guard c.presentingViewController != nil else { completion?(); return }
        dismissing.add(c)
        let finish = {
            dismissing.remove(c)
            completion?()
            for done in pending.removeValue(forKey: ObjectIdentifier(c)) ?? [] { done() }
        }
        let go = {
            // an ancestor's dismissal may have taken `c` meanwhile; the presenter is read now
            guard let by = c.presentingViewController else { return finish() }
            if animated { (c as? NNOverlayController)?.prepareSheetExit() }
            by.dismiss(animated: animated) { finish() }
        }
        if let after { after(go) } else { go() }
    }

    /// When a dismissal or presentation is running on the stack above `root` (ours or UIKit's), runs `then` once it
    /// ended and returns true; false (and `then` is dropped) when the stack is still. (Route sheets wait the same way.)
    static func afterStackSettles(from root: UIViewController, presentingSheet: Bool = false, _ then: @escaping () -> Void) -> Bool {
        var vc: UIViewController? = root
        while let cur = vc {
            if dismissing.contains(cur) {
                pending[ObjectIdentifier(cur), default: []].append(then)
                if presentingSheet { (cur as? NNOverlayController)?.finishSheetExit() }
                return true
            }
            if cur.isBeingDismissed || cur.isBeingPresented, let coordinator = cur.transitionCoordinator {
                coordinator.animate(alongsideTransition: nil) { _ in DispatchQueue.main.async(execute: then) }
                return true
            }
            vc = cur.presentedViewController
        }
        return false
    }

    /// Runs `done` once the popup's animations have ended (a modal's exit).
    private func afterAnimations(_ o: NNOverlay, token: Int, polls: Int = 0, _ done: @escaping () -> Void) {
        guard o.settleToken == token else { return done() }
        guard let wait = Self.animationsWait(o, polls: polls) else { return done() }
        DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [weak self, weak o] in
            guard let self, let o else { return done() }
            self.afterAnimations(o, token: token, polls: polls + 1, done)
        }
    }

    /// How long until the popup's animations and transitions end (nil: ended). They are built when the box lays out
    /// and start with the commit that shows them: until then, it looks again a frame later (for at most half a second).
    static func animationsWait(_ o: NNOverlay, polls: Int) -> TimeInterval? {
        guard let popup = o.popup?.boxView else { return nil }
        // A modal can still be offscreen when the first poll runs. Forcing layout then
        // installs its enter animations on a detached layer and UIKit drops them on presentation.
        guard popup.window != nil else { return polls < 30 ? 1.0 / 60 : nil }
        popup.layoutIfNeeded()
        guard let end = popup.animationsEnd() else { return polls < 30 ? 1.0 / 60 : nil }
        let wait = end - CACurrentMediaTime()
        return wait > 0.001 ? wait : nil
    }

    /// Controllers this file is dismissing, and what waits for each (overlays presented above it).
    private static let dismissing = NSHashTable<UIViewController>.weakObjects()
    private static var pending: [ObjectIdentifier: [() -> Void]] = [:]

    /// Lays out the overlay's parts at `width` (nil: their own width) and `height` (nil: their content's); returns
    /// the content size. The root's view goes into `container`.
    func layoutContent(_ o: NNOverlay, width: CGFloat?, height: CGFloat?, in container: UIView) -> CGSize {
        guard let el = o.element else { return .zero }
        let window = container.window?.bounds.size ?? CGSize(width: document.env.width, height: document.env.height)
        let sheet = width != nil && o.decision?.presentation == .sheet && o.popup?.style != nil
        // content held with its focused field (holdFocus) moves in once the container is in the window
        let attach = o.focusHold == nil || container.window != nil
        let size = document.layoutPresented(el, root: o.root, width: width, height: height, viewport: CGSize(width: width ?? window.width,
                                            height: height ?? window.height), sheetCard: sheet ? o.popup : nil, in: attach ? container : nil)
        if attach, o.focusHold != nil, o.root.view.superview === container { endHold(o) }
        return size
    }

    /// Where an anchored presentation points: the trigger's box, or its line pieces (an inline trigger).
    func anchor(of o: NNOverlay) -> (view: UIView, rect: CGRect)? {
        guard let t = trigger(of: o) else { return nil }
        if let v = t.boxView, v.window != nil { return (v, v.bounds) }
        guard let r = document.frames(of: t).first else { return nil }
        return (document.view, r)
    }

    // MARK: - Callouts (tooltips)

    private func showCallout(_ o: NNOverlay) {
        guard let anchor = anchor(of: o), let window = anchor.view.window else { return }
        let callout = o.callout ?? NNCallout()
        o.callout = callout
        let size = layoutContent(o, width: nil, height: nil, in: callout.content)
        let side = o.element.flatMap { Self.part("positioner", in: $0) }?.props["side"]?.string ?? "top"
        let offset = o.element.flatMap { Self.part("positioner", in: $0) }?.props["sideOffset"]?.number ?? 4
        callout.show(size: size, anchor: anchor.view.convert(anchor.rect, to: window), in: window, side: side, offset: CGFloat(offset))
    }

    private func hideCallout(_ o: NNOverlay) {
        o.callout?.hide(animated: true)
        o.callout = nil
    }

    // MARK: - Triggers (menus, long-presses)

    private func attach(_ o: NNOverlay) {
        guard let t = trigger(of: o), let view = t.boxView else { return }
        if let a = o.attachment, a.view === view, a.isAttached { a.refresh(); return }
        o.attachment?.detach()
        o.attachment = NNLongPressAttachment(o, overlays: self, view: view, atFinger: o.kind == .contextMenu)
    }

    // MARK: - Events to JS

    /// Dispatches `event` on the overlay's element as a task (NNEventLoop): these come from UIKit's presentation,
    /// gesture and menu callbacks, and a handler may open confirm() ("Discard changes?" on a swipe down).
    func dispatch(_ o: NNOverlay, _ event: String, _ payload: [String: Any] = [:]) {
        if event == "opened" { guard !o.openedSent else { return }; o.openedSent = true } // shown again by a flip
        if event == "closed" { o.openedSent = false }
        NNEventLoop.afterEvent { [weak self, weak o] in
            if let self, let o { dispatchNow(o, event, payload) }
        }
    }

    /// From inside a task: the result says whether JS prevented its default.
    @discardableResult
    private func dispatchNow(_ o: NNOverlay, _ event: String, _ payload: [String: Any] = [:]) -> NNEventResult {
        guard let el = o.element, let delegate = document.delegate else { return [] }
        return delegate.document(document, dispatch: event, to: el, payload: payload)
    }

    // UIKit removes the exit container before it installs the returning sheet's dimming view.
    // Cover the presenting window in between, including native controls outside the document.
    private final class ReturnBackdrop: UIView {
        weak var overlay: NNOverlay?

        static func install(for o: NNOverlay) -> ReturnBackdrop? {
            guard o.dismissing, o.controller?.mode == .sheet, o.detachedAt == nil,
                  let element = o.element, NNFocus.isModalOverlay(element),
                  let window = o.overlays?.host?.viewIfLoaded?.window else { return nil }
            let view = ReturnBackdrop(frame: window.bounds)
            view.overlay = o
            view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            window.addSubview(view)
            return view
        }

        override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
            guard let overlay, overlay.detachedAt == nil, let owner = overlay.overlays,
                  owner.host?.viewIfLoaded?.window === window, let element = overlay.element,
                  owner.overlay(element) === overlay, NNFocus.isModalOverlay(element) else { return false }
            return super.point(inside: point, with: event)
        }

        // Run after the scheduled flush. If the sheet didn't come back, leave immediately.
        func removeAfterPresentation() {
            guard let sheet = overlay?.controller, sheet.isBeingPresented, let transition = sheet.transitionCoordinator,
                  transition.animate(alongsideTransition: nil, completion: { _ in self.removeFromSuperview() }) else {
                removeFromSuperview()
                return
            }
        }
    }

    /// The user dismissed a presentation (swipe, outside tap, escape): JS decides, as a task; open again if it kept it
    /// open. Until it has, the overlay is not presented again (`dismissing`).
    func userDismissed(_ o: NNOverlay, reason: String) {
        // A committed sheet already sent dismiss. Other presentations (and a dismissal
        // without a transition coordinator) still need to ask JS here.
        let requested = o.dismissing
        let backdrop = ReturnBackdrop.install(for: o)
        o.controller = nil
        o.dismissing = true
        o.root.setItems([])
        NNEventLoop.afterEvent { [weak self, weak o] in
            defer {
                if let backdrop { DispatchQueue.main.async { backdrop.removeAfterPresentation() } }
            }
            guard let self, let o else { return }
            o.dismissing = false
            if !requested { dispatchNow(o, "dismiss", ["reason": reason]) }
            if !o.isOpen { dispatchNow(o, "closed") } else { document.setNeedsFlush() }
        }
    }

    /// The Escape key on the page (a hardware keyboard): the topmost open inline overlay closes, as Base UI's escape
    /// does (a presented one has its controller's key command). False when none is open.
    func escape() -> Bool {
        guard let o = overlays.values.filter({ $0.decision?.presentation == .inline && $0.isOpen && !$0.cssHidden && !$0.absorbed })
            .max(by: { $0.shownOrder < $1.shownOrder }) else { return false }
        requestDismiss(o, reason: "escape-key")
        return true
    }

    /// An outside tap or escape on a presentation that UIKit does not dismiss by itself (the centered modal). Escape
    /// closes any of them, as Base UI's escapeKey (an AlertDialog's too: only pointer dismissal is disabled there);
    /// Android's back is the same (NNOverlays.kt dismissTop).
    func requestDismiss(_ o: NNOverlay, reason: String) {
        guard o.dismissible || reason == "escape-key" else { return }
        dispatch(o, "dismiss", ["reason": reason])
    }

    /// A menu or callout opened or closed natively (checked when the task runs: a chosen item's click may have closed
    /// it in JS first).
    func openChanged(_ o: NNOverlay, open: Bool, reason: String) {
        NNEventLoop.afterEvent { [weak self, weak o] in
            guard let self, let o, o.isOpen != open else { return }
            dispatchNow(o, "openChange", ["open": open, "reason": reason])
        }
    }

    // MARK: - Agent tree, screen lifecycle

    /// Some overlay is presented natively (a sheet, a popover, a modal): a back swipe does not start under it.
    /// A persistent sheet is its page's, not over it: the swipe takes it away with the page (parked: `subtreeWillDisappear`).
    var hasPresentation: Bool { overlays.values.contains { $0.controller != nil && !$0.persistent } }

    /// Some overlay is open, presented natively or inline (a sheet, a menu, a dialog): no deployment switches under it,
    /// not even in the launch window (`NNDeploymentPolicy.safePoint`).
    /// A persistent sheet does not count (Halo's is always open on its launch tab): a switch re-renders its page, which
    /// presents it again as any re-render does (a replaced page's sheet goes with its element, the new one comes up).
    var hasOpen: Bool { overlays.values.contains { ($0.isOpen || $0.controller != nil) && !$0.persistent } }

    /// `c` is a persistent sheet's controller (the router's presented one while it is up: NNDeployment.presenting looks
    /// past it).
    static func isPersistent(_ c: UIViewController?) -> Bool { ((c as? NNOverlayController)?.content as? NNOverlay)?.persistent == true }

    /// The router's navigation landed: persistent sheets that waited for it are presented (`navigating`).
    func navigationEnded() {
        if overlays.values.contains(where: { $0.parkedDuringNavigation || ($0.nonModal && $0.isOpen && $0.controller == nil) }) { document.setNeedsFlush() }
    }

    /// The system tab bar was placed again: presented persistent sheets measure it again (NNOverlayController.barMoved).
    func barMoved(resized: Bool = false) {
        for o in overlays.values where o.nonModal && !o.dismissing { o.controller?.barMoved(resized: resized) }
    }

    /// A navigation takes `root` out of the document (it parks or frees a route segment): the overlays presented from
    /// it close, as they unmount with their page on the web. A layout's overlays (a cart sheet) stay. A persistent
    /// sheet is part of its page, which keeps its state while parked (another tab, a pushed page): it only goes off
    /// screen, without events, and comes back with the page (decide presents it again once the element is attached).
    func subtreeWillDisappear(_ root: NNElement) {
        for o in overlays.values where o.controller != nil && !o.dismissing {
            guard let el = o.element, el.closest({ $0 === root }) != nil else { continue }
            if o.nonModal {
                // during a navigation's animation it fades out with its page and stays presented until the navigation
                // lands (decide): a dismissal now would cancel an interactive back swipe's touch (UIKit cancels the
                // touches in flight for a presentation transition), and a cancelled swipe brings the page back
                if navigating?() == true, let c = o.controller {
                    o.parkedDuringNavigation = true
                    c.fadeContainer(in: false)
                    continue
                }
                // no animation parks it (a tab switch): it goes and comes back at once, as its page does, instead of
                // sliding down over the next tab and up again (two sheet transitions a switch: the tour's memory peak).
                // Its content goes now (retire) and UIKit takes the presentation down a frame later: hidden first, so
                // no emptied sheet shows over the next tab for that frame
                if let c = o.controller {
                    #if DEBUG
                    Self.onTransition?("hide", false)
                    #endif
                    c.hideContainer()
                }
                retire(o, snapshot: false)
                o.decision = nil
                o.returnsAtOnce = true
                continue
            }
            dispatch(o, "dismiss", ["reason": "none"])
        }
    }

    #if DEBUG
    /// Element states the agent tree shows for an nn-overlay.
    func inspection(_ el: NNElement) -> [String: Any]? {
        guard let o = overlays[ObjectIdentifier(el)], let summary = o.summary else { return nil }
        var out: [String: Any] = ["presentation": summary, "open": o.isOpen, "kind": o.kind.rawValue]
        if let c = o.controller { out["presented"] = c.inspection }
        if o.callout != nil { out["presented"] = "callout" }
        if o.attachment != nil { out["trigger"] = o.attachment.map { String(describing: type(of: $0)) } }
        return out
    }

    /// The dev highlight (Dev/NNHighlight): how an nn-overlay is presented. `system`: by UIKit (a sheet, modal,
    /// popover or callout), else drawn by its CSS (inline).
    func highlight(_ el: NNElement) -> (system: Bool, mode: String, summary: String, open: Bool, popup: NNElement?, trigger: NNElement?)? {
        guard let o = overlays[ObjectIdentifier(el)], let d = o.decision, let summary = o.summary else { return nil }
        return (d.presentation != .inline, d.presentation.rawValue, summary, o.isOpen, o.popup, trigger(of: o))
    }
    #endif

    /// The first part named `name` of an overlay (nested overlays' parts excluded).
    static func part(_ name: String, in el: NNElement) -> NNElement? {
        for c in el.children where !c.isText && c.tag != "nn-overlay" {
            if c.props["$nnPart"]?.string == name { return c }
            if let found = part(name, in: c) { return found }
        }
        return nil
    }
}

extension NNDocument {
    /// What a sheet adds around its card, so that its content keeps off the edges as a system sheet's does: 16 pt at the
    /// sides (a popover's p-2.5 is meant for a small floating surface), 12 at the top (the grabber), less what the app's
    /// CSS keeps clear already. A drawer and shadcn's Sheet are at the screen's edges on the web too: nothing at the
    /// sides. Nor for a card without padding, whose children have it (shadcn's DrawerHeader p-4: the two added up); a
    /// route's own content, which a layout outside the sheet may have padded, only when its children do (`padsItself`).
    /// The top counts the padding and margins above the first thing the content paints. Android: NNSheets.layout.
    @inline(never)
    func sheetInsets(_ card: NNElement?) -> UIEdgeInsets {
        guard let card, let s = card.style else { return UIEdgeInsets(top: 12, left: 16, bottom: 0, right: 16) }
        let px = { (e: NNElement, p: NNProp) in CGFloat(e.style?[p].number ?? 0) }
        let overlay = card.props["$nnPart"] == nil ? nil : card.closest { $0.tag == "nn-overlay" }
        let kind = overlay.map { $0.props["kind"]?.string ?? "dialog" }
        let edge = kind == "drawer" || kind?.hasSuffix("dialog") == true && card.props["data-side"] != nil
        let side = { (p: NNProp, m: NNProp) -> CGFloat in
            let own = CGFloat(s[p].number ?? 0)
            if own > 0 { return edge ? 0 : max(0, 16 - own) }
            return overlay != nil || NNRouteSheets.isCard(card) || self.padsItself(card, p, m) ? 0 : 16
        }
        // (an absorbed or inline first child ends the walk: its padding is not above its text)
        var top: CGFloat = 0, next: NNElement? = card
        while let e = next, let es = e.style, top < 12 {
            if e !== card {
                top += px(e, .marginTop)
                if es[.backgroundColor].color.map({ $0.a > 0 }) ?? false || px(e, .borderTopWidth) > 0 { break }
            }
            top += px(e, .paddingTop)
            let column = es.display == "block" || es.display == "flow-root" || es.display == "flex" && (es[.flexDirection].keyword ?? "row") == "column"
            next = column ? layoutChildren(e).first { !Self.skipsInset($0) } : nil
            if next?.isText == true || next?.style?.display.hasPrefix("inline") == true { break }
        }
        return UIEdgeInsets(top: max(0, 12 - top), left: side(.paddingLeft, .marginLeft), bottom: 0, right: side(.paddingRight, .marginRight))
    }

    /// Every child of a route's content keeps off that side itself (Halo's card: a `px-5` header, an `mx-5` box).
    private func padsItself(_ el: NNElement, _ padding: NNProp, _ margin: NNProp) -> Bool {
        let kids = layoutChildren(el).filter { !Self.skipsInset($0) }
        return !kids.isEmpty && kids.allSatisfy { k in
            guard !k.isText, let s = k.style else { return false }
            return (s[padding].number ?? 0) > 0 || (s[margin].number ?? 0) > 0 || padsItself(k, padding, margin)
        }
    }

    /// White space between elements, and boxes out of flow (a close button).
    private static func skipsInset(_ e: NNElement) -> Bool {
        if e.isText { return e.text?.allSatisfy(\.isWhitespace) ?? true }
        return e.style.map { $0[.position].keyword == "absolute" || $0[.position].keyword == "fixed" } ?? true
    }

    /// Lays out `el`'s children as the Yoga root `root` of a presented container (an overlay's, a route sheet's), at
    /// `width` (nil: their own width) and `height` (nil: their content's), `viewport` their 100vw/100dvh; returns the
    /// content size (zero without children). `sheetCard`: a sheet's content keeps off the edges like system sheets
    /// (`sheetInsets`). The root's view goes into `container` (nil: it stays where it is). (One copy for both callers.)
    @inline(never)
    func layoutPresented(_ el: NNElement, root: NNBox, width: CGFloat?, height: CGFloat?, viewport: CGSize, sheetCard: NNElement??,
                         in container: UIView?) -> CGSize {
        overlayDepth += 1
        defer { overlayDepth -= 1 }
        var items: [NNBox] = []
        let mark = inlineBlockCount // the content's inline-blocks are aligned once it is laid out
        let enclosingPositioners = presentedPositioners
        presentedPositioners = []
        let stickyMark = positioning.presenting.count
        for child in layoutChildren(el) where !child.isText {
            let box = ensureBox(child)
            sync(child, box, place: NNYoga.Placement(inBlockFlow: width != nil, viewportHeight: Double(viewport.height),
                                                     viewportWidth: Double(viewport.width)), definiteWidth: width != nil)
            items.append(box)
        }
        items.append(contentsOf: presentedPositioners ?? [])
        presentedPositioners = enclosingPositioners
        positioning.present(root, from: stickyMark) // its sticky boxes, placed by updateSticky (below, and as it scrolls)
        // the document's own layout ran before this content was synced: a box new in it (Halo's card panel, a fixed box with
        // a z-index) goes to its paint host in this flush too, not the next one (nested until then, under z-indexed
        // siblings hosted before it), once the root's view is in its container
        defer { stacking.update(document: self); updateSticky() }
        let blocks = takeInlineBlocks(from: mark)
        root.floatScope = true
        root.setItems(items)
        guard !items.isEmpty else { return .zero } // nothing to show (yet: a slot whose islands have not committed)
        let y = root.yoga
        if let sheetCard {
            let inset = sheetInsets(sheetCard)
            YGNodeStyleSetPadding(y, .left, Float(inset.left))
            YGNodeStyleSetPadding(y, .right, Float(inset.right))
            YGNodeStyleSetPadding(y, .top, Float(inset.top))
        }
        YGNodeStyleSetFlexDirection(y, .column)
        YGNodeStyleSetAlignItems(y, width == nil ? .flexStart : .stretch)
        if let width { YGNodeStyleSetWidth(y, Float(width)) } else { YGNodeStyleSetWidthAuto(y) }
        if let height { YGNodeStyleSetHeight(y, Float(height)) } else { YGNodeStyleSetHeightAuto(y) }
        YGNodeCalculateLayout(y, width.map(Float.init) ?? .nan, height.map(Float.init) ?? .nan, .LTR)
        var bottom = root.applyLayout()
        // calc(% ± px) lengths synced here met their containing blocks only now (the document's layout phase ran before)
        if resolveMixedLengths() {
            YGNodeCalculateLayout(y, width.map(Float.init) ?? .nan, height.map(Float.init) ?? .nan, .LTR)
            bottom = root.applyLayout()
        }
        // inline-blocks alone on their lines (a badge in a sheet): on their line boxes, as in the document's layout
        var lines = NNIntrinsic.LineAlignment(blocks)
        while lines.next() {
            YGNodeCalculateLayout(y, width.map(Float.init) ?? .nan, height.map(Float.init) ?? .nan, .LTR)
            bottom = root.applyLayout()
        }
        // floats in the content, placed against this layout, laid out again until nothing moves (DOM/NNFloats)
        if !floats.isEmpty {
            for _ in 0..<6 {
                guard floats.run(layer: items) else { break }
                YGNodeCalculateLayout(y, width.map(Float.init) ?? .nan, height.map(Float.init) ?? .nan, .LTR)
                bottom = root.applyLayout()
            }
        }
        if let container, root.view.superview !== container { container.addSubview(root.view) }
        placeSliders()
        // a Base UI popup is as high as its flow, as its fixed box on the web: what it draws below its edge (shadcn's drawer:
        // a 3rem bleed under the finger's pull, `after:absolute after:top-full`) is no content of its sheet
        let height = CGFloat(YGNodeLayoutGetHeight(y)), popup = sheetCard.flatMap { $0 }?.props["$nnPart"] != nil
        return CGSize(width: CGFloat(YGNodeLayoutGetWidth(y)), height: popup ? height : max(height, bottom))
    }
}

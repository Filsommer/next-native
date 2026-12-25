// The app's screen: a scroll view hosting a native document rendered from Flight payloads. Layouts persist like on the
// web (SPEC §10.4): the router renders the first route's whole tree once, then swaps the content of one route segment
// (`nn-segment` boundaries: `swapSegment`, `restoreSegment`) and parks what it replaced for going back.
// Phase 2 plugs in through the host protocols: islands (JS), overrides (SwiftUI/UIKit), navigation.

import UIKit

/// Mounts client components into `nn-island` placeholders (phase 2: ios-js).
public protocol NNIslandHost: AnyObject {
    /// After a screen's tree is mounted; `islands` are its placeholders in document order.
    func screen(_ screen: NNScreenController, didMount islands: [NNElement])
    /// Before the screen's tree is replaced (hot reload, refetch) or the screen goes away.
    func screen(_ screen: NNScreenController, willUnmount islands: [NNElement])
    /// Event dispatch for one element of the bubbling path (target first).
    func screen(_ screen: NNScreenController, dispatch event: String, to element: NNElement, payload: [String: Any]) -> NNEventResult
    /// Before the subtree `root` is replaced by a new render of the same content (refetch, hot reload, a streamed
    /// snapshot): its islands are parked for the next `didMount` to adopt (same component and key, in order), so they keep state.
    func screen(_ screen: NNScreenController, willReplace root: NNElement)
    /// A navigation took `root` out of the document and keeps it for going back: its islands stay mounted, with the
    /// route they had (`route`).
    func screen(_ screen: NNScreenController, didPark root: NNElement, route: String)
    /// A parked subtree is in the document again: its islands follow the screen's route.
    func screen(_ screen: NNScreenController, didRestore root: NNElement)
    /// The subtree `root` is about to be freed (a page left by going back): its islands unmount now.
    func screen(_ screen: NNScreenController, willFree root: NNElement)
    /// The server children of the mounted island `island` changed natively (a segment swapped inside a client layout
    /// component): it renders them, and the islands nested in them, again. `replaced`: the subtree the new content
    /// replaced (a refetch of the same segment; still registered): its nested islands hand their state to the new
    /// content's islands of the same component and key, in order.
    func screen(_ screen: NNScreenController, serverChildrenChangedIn island: NNElement, replaced: NNElement?)
}

public extension NNIslandHost {
    func screen(_ screen: NNScreenController, willReplace root: NNElement) {
        self.screen(screen, willUnmount: NNScreenController.islands(in: root))
    }
    func screen(_ screen: NNScreenController, didPark root: NNElement, route: String) {}
    func screen(_ screen: NNScreenController, didRestore root: NNElement) {}
    func screen(_ screen: NNScreenController, willFree root: NNElement) {}
    func screen(_ screen: NNScreenController, serverChildrenChangedIn island: NNElement, replaced: NNElement?) {}
}

/// Creates the native views of overridden client components (phase 2: ios-js).
public protocol NNOverrideHost: AnyObject {
    func makeView(for factory: NNOverrideFactory, props: NNProps, in screen: NNScreenController) -> UIView
}

/// In-app navigation (phase 2: ios-dev navigation stack).
public protocol NNNavigator: AnyObject {
    func screen(_ screen: NNScreenController, navigate path: String, from link: NNElement)
    /// A link to `path` came into view (`pressed` false) or is pressed: prepare the page it opens, as its `prefetch`
    /// prop asks (next/link: `auto` the App Shell, `full` also the URL's cached data, `off` nothing ahead of the tap).
    func screen(_ screen: NNScreenController, prefetch path: String, mode: NNLinkPrefetch, pressed: Bool)
    /// The links a scan found within the viewport's margin (`paths`): the prefetches of links that left it (hidden,
    /// scrolled away, unmounted) are canceled (next/link cancels a link's task when it leaves the viewport).
    func screen(_ screen: NNScreenController, linksInView paths: Set<String>)
    /// The rendered payload called `redirect()`; `push` per its digest, else replace.
    func screen(_ screen: NNScreenController, redirect url: String, push: Bool)
    /// The payload rendered for `route` called `redirect()`, but the screen shows another route by now: `route`'s page
    /// follows it when it is shown again.
    func screen(_ screen: NNScreenController, redirectLater route: String)
    /// A link to an absolute URL; true if the app handles it (its own origin), else the system opens it.
    func screen(_ screen: NNScreenController, open url: URL) -> Bool
    /// Whether links in view are worth reporting (prefetching is on).
    var prefetchesLinks: Bool { get }
}

public extension NNNavigator {
    var prefetchesLinks: Bool { false }
    func screen(_ screen: NNScreenController, redirectLater route: String) {}
    func screen(_ screen: NNScreenController, linksInView paths: Set<String>) {}
}

public final class NNScreenController: UIViewController, NNDocumentDelegate, UIScrollViewDelegate {
    /// Posted when the screen's CSS viewport changed size (a rotation, a fold, a window resize, the system tab bar's room).
    static let viewportDidChange = Notification.Name("NNScreenViewportDidChange")
    /// The route the screen shows (the router changes it with every navigation: forms, links and islands resolve
    /// against it).
    public internal(set) var route: String
    public let document: NNDocument
    public private(set) var payload: NNRoutePayload?
    #if DEBUG
    /// A hard reload can render the same bytes at the same URL. Count committed fresh trees only.
    private(set) var reloadGeneration = 0
    #endif
    /// The page's head as Chrome's document has it (inert: never a view; `document.head` / `document.title`, SPEC §4.2):
    /// the payload's, with the elements of the layouts a segment navigation kept.
    public internal(set) var head: [NNHeadItem] = []
    /// A navigation rendered here (a segment swap or restore, a render that parks or keeps the old page): payloads from
    /// then on are client renders, whose metadata React puts in the head (the first page load keeps Next's placement).
    private var navigated = false
    private func headOf(_ payload: NNRoutePayload) -> [NNHeadItem] { navigated ? NNHeadItem.hoistingMetadata(payload.head) : payload.head }
    public private(set) var rendered = NNRenderResult()
    public weak var islandHost: NNIslandHost?
    public weak var overrideHost: NNOverrideHost?
    public weak var navigator: NNNavigator?
    /// Called after every layout pass that produced content (the app marks content-ready on the first).
    public var onLayout: ((NNScreenController) -> Void)?

    public let scrollView: UIScrollView = NNPageScrollView()
    private let overrides: [String: NNOverrideFactory]
    /// The route's viewport export (SPEC §10.5): edge to edge with `viewportFit: 'cover'` (env(safe-area-inset-*) = the
    /// safe area), else inset by the safe area (env() = 0); `themeColor` paints the status bar's strip.
    private(set) var viewport = NNViewport()
    /// Safari's theme-color bar: the status bar's strip in the route's `themeColor` (not with `viewportFit: 'cover'`).
    private var statusStrip: UIView?
    /// `--native-scroll-edge` of the page (html/body), as applied to the scroll view's edge effects.
    private var scrollEdge: String??
    /// How much of the viewport the keyboard covers: `env(keyboard-inset-height)`.
    private(set) var keyboardInset: CGFloat = 0
    /// What the keyboard takes off the layout viewport: all it covers with `interactive-widget=resizes-content`
    /// (the page's scroll view, the fixed layer and `env.height` end at the keyboard), else 0 (the visual viewport pans).
    private var keyboardCut: CGFloat { viewport.resizesContent ? keyboardShown : 0 }
    /// The keyboard as the page shown sees it: UIKit's keyboard (keyboardInset: its notifications, with its curve; the
    /// layout guide while a finger drags it), over this screen only while its field is in the screen's view controller.
    /// UIKit carries the keyboard with its field's view controller: a document's push or pop (tap, router.back(), a back
    /// swipe) slides it off with the page that leaves (NNSegmentTransition keeps that page's field in the window), so the
    /// page that comes, in the other view controller, is laid out whole from the first frame, as UIKit shows a view
    /// controller (Messages' list under the keyboard that leaves with the conversation); a cancelled swipe brings the
    /// screen back to the field's view controller, under the keyboard again (didMove(toParent:)).
    ///.
    private var keyboardShown: CGFloat { keyboardInset > 0 && fieldElsewhere ? 0 : keyboardInset }
    /// The keyboard's field (the first responder) is in another document's view controller than this screen's.
    private var fieldElsewhere: Bool {
        guard let field = UIResponder.nnCurrentFirstResponder as? UIView, !field.isDescendant(of: view) else { return false }
        var v: UIView? = field
        while let cur = v {
            if let c = cur.next as? NNDocumentController { return c !== parent }
            v = cur.superview
        }
        return false
    }
    /// What keyboardShown was at the last layout (didMove(toParent:) lays out again when it changed).
    private var shownAtLayout: CGFloat = 0

    public override func didMove(toParent parent: UIViewController?) {
        super.didMove(toParent: parent)
        guard isViewLoaded, abs(keyboardShown - shownAtLayout) > 0.5 else { return }
        if viewport.resizesContent { placeLayers() }
        layoutDocument()
    }
    /// The route asked the keyboard to resize the content (`interactive-widget=resizes-content`): NNKeyboard neither
    /// insets the page nor pans for it.
    var resizesContent: Bool { viewport.resizesContent }
    /// Follows the keyboard frame by frame while it is dragged down (interactive dismissal posts no notification until
    /// the finger lifts): its bottom is the keyboard layout guide's top.
    private let keyboardTracker = NNKeyboardTracker()
    /// The tracker joins the screen at the first keyboard notification (keyboardWillChange), not before: a view with a
    /// keyboardLayoutGuide entering a shown window makes UIKit build its keyboard tracking (TextInputUI and ~67 frameworks
    /// with it), which the keyboard brings anyway; at launch, or at a document push (NNDocumentStack moves the screen's
    /// view between view controllers), it cost +1.4 G instructions / +150 ms to content or to the push (perf-drift-12).
    /// (a screen made after the process's first keyboard tracks at once: viewDidLoad)
    private static var keyboardSeen = false
    private func trackKeyboard() {
        Self.keyboardSeen = true
        guard keyboardTracker.superview == nil else { return }
        keyboardTracker.translatesAutoresizingMaskIntoConstraints = false
        view.insertSubview(keyboardTracker, at: 0)
        view.keyboardLayoutGuide.usesBottomSafeArea = false // the guide's top is the screen's bottom while hidden
        NSLayoutConstraint.activate([
            keyboardTracker.leadingAnchor.constraint(equalTo: view.leadingAnchor), keyboardTracker.widthAnchor.constraint(equalToConstant: 1),
            keyboardTracker.topAnchor.constraint(equalTo: view.topAnchor),
            keyboardTracker.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
        ])
        keyboardTracker.onResize = { [weak self] in self?.keyboardTracked() }
    }
    var keyboardGuideTrackerView: UIView? { keyboardTracker } // (NNKeyboardTrace)
    /// With `interactive-widget=resizes-content`, the keyboard animation running now: its end (CACurrentMediaTime) and
    /// curve (keyboardMove).
    private var keyboardAnimation: (end: CFTimeInterval, curve: Int)?
    /// With `--native-scroll-edge`: an edge element (iOS 26) where the status bar is, so the scroll edge effect shows there.
    private var statusBarEdge: UIView?

    public init(route: String, document: NNDocument, overrides: [String: NNOverrideFactory]) {
        self.route = route
        self.document = document
        self.overrides = overrides
        super.init(nibName: nil, bundle: nil)
        document.delegate = self
        document.overlays.host = self // Base UI overlays are presented from this screen (Presentation/)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// Replaces the screen's tree (initial render, hot reload, refetch; a navigation to another root layout). Lays out
    /// synchronously when visible. The old tree's islands are adopted by the new one's, unless `keepOld`: then the old
    /// tree is parked with its islands and returned, for going back.
    /// `keepSlots` (a refresh of the shown page, soft): a parallel slot that shows an intercepting route (a modal route's
    /// sheet) stays as it is where the new tree's slot is `__DEFAULT__`, as Next's router keeps it
    /// (`reuseActiveSegmentInDefaultSlot`). `fresh` (a reload, a new document): the old tree's islands are unmounted, the
    /// new tree's mount with their initial state. `keepFields` (the page shown, rendered anew: a refresh, a revalidation, a
    /// Server Action's answer): the user's field values and focus carry over (NNForms.userState).
    @discardableResult
    public func render(_ payload: NNRoutePayload, keepOld: Bool = false, parkedRoute: String? = nil, keepSlots: Bool = false, fresh: Bool = false,
                       keepFields: Bool = false) -> NNElement? {
        let old = document.root
        // presented routes' boundaries (SPEC §10.6a) are the app's, in no payload: a soft render keeps them, empty ones too
        // (a normal entry over them parked their content: going back restores it there)
        let presented = keepSlots && !keepOld ? presentedBoundaries() : []
        if keepFields, !keepOld, !fresh, parkedRoute == nil, let old, !(keepSlots && (!filledSlots().isEmpty || !presented.isEmpty)) {
            self.payload = payload
            globalErrorLevel = 0
            clientErrorShown = false
            head = headOf(payload)
            adoptViewport(payload)
            if patched(old, payload, { $0.render(payload.tree) }) { return nil }
        }
        let kept = keepSlots && !keepOld ? filledSlots().filter { !NNRoutePresentation.isSlot($0.slot) } : []
        for k in kept { document.detachElement(k.element) } // out of the old tree: its islands are not handed over
        for p in presented { document.detachElement(p.element) }
        let user = keepFields && !keepOld && !fresh ? old.flatMap { NNForms.userState(under: $0, in: document) } : nil
        if let old { dispose(old, keepOld ? .park : fresh ? .free : .replace, parkedRoute) }
        self.payload = payload
        globalErrorLevel = 0
        clientErrorShown = false
        if keepOld || parkedRoute != nil { navigated = true }
        head = headOf(payload)
        adoptViewport(payload)
        document.loadSheets(of: payload)
        rendered = NNTreeRenderer(document: document, overrides: overrides).render(payload.tree)
        hostOverrides()
        document.setRoot(rendered.root, keepOld: keepOld)
        #if DEBUG
        if fresh { reloadGeneration += 1 }
        #endif
        for k in kept { // the new tree's default goes, the slot's content comes back (else it is freed)
            if let fresh = segment(at: k.depth, slot: k.slot), fresh.props["segment"]?.string == "__DEFAULT__", let parent = fresh.parent {
                document.reattach(k.element, into: parent, before: fresh)
                document.remove(fresh)
            } else {
                document.overlays.subtreeWillDisappear(k.element)
                islandHost?.screen(self, willFree: k.element)
                document.remove(k.element)
            }
        }
        for p in presented { // right after the new tree's segment at their depth, as NNRouter.present put them (in that order)
            if let host = segment(at: p.depth), let parent = host.parent {
                let next = parent.children.firstIndex { $0 === host }.flatMap { $0 + 1 < parent.children.count ? parent.children[$0 + 1] : nil }
                document.reattach(p.element, into: parent, before: next)
            } else {
                document.overlays.subtreeWillDisappear(p.element)
                islandHost?.screen(self, willFree: p.element)
                document.remove(p.element)
            }
        }
        if isViewLoaded, view.bounds.width > 0 { layoutDocument() }
        if let user, let root = rendered.root { NNForms.carry(user, to: root, in: document) }
        islandHost?.screen(self, didMount: rendered.islands)
        followRedirect()
        return keepOld ? old : nil
    }

    /// The presented routes' boundaries in the document (`$nn-present-<n>`, NNRouter.present), the first made first.
    func presentedBoundaries() -> [(slot: String, depth: Int, element: NNElement)] {
        document.routeSheets.slotElements().compactMap { el in
            guard let slot = el.props["slot"]?.string, NNRoutePresentation.isSlot(slot), let d = NNSegments.depth(el.props) else { return nil }
            return (slot, d, el)
        }
    }

    /// The parallel slots of the document that show an intercepting route.
    func filledSlots() -> [(slot: String, depth: Int, element: NNElement)] {
        document.routeSheets.slotElements().compactMap { el in
            guard let slot = el.props["slot"]?.string, let d = NNSegments.depth(el.props), NNRouteSheets.showsInterception(el) else { return nil }
            return (slot, d, el)
        }
    }

    // MARK: Route segments (SPEC §10.4)

    /// How `swapSegment` / `restoreSegment` dispose of the content they take out.
    public enum Disposal {
        /// A navigation: kept with its islands for going back (returned).
        case park
        /// A new render of the same page (refetch, streamed snapshot): its islands are adopted by the new content.
        case replace
        /// A page left by going back: freed, its islands unmounted.
        case free
    }

    /// The boundary element of the segment at `depth` on the document's `children` chain; depth 0 is the root. With
    /// another `slot`: that parallel slot's boundary at `depth` (inside the layout at depth − 1 on the chain).
    public func segment(at depth: Int, slot: String = "children") -> NNElement? {
        guard let root = document.root else { return nil }
        guard depth > 0 else { return slot == "children" ? root : nil }
        return Self.marker(depth, slot, in: root)
    }

    /// The deepest depth up to `depth` whose segment boundary the document has (0: the root). A navigation swaps there
    /// when the segment it would swap has no place yet (the page there is still loading, or rendered without it).
    public func availableDepth(upTo depth: Int) -> Int {
        var d = depth
        while d > 0, segment(at: d) == nil { d -= 1 }
        return d
    }

    private static func marker(_ depth: Int, _ slot: String, in el: NNElement) -> NNElement? {
        for c in el.children where !c.isText {
            if c.tag == NNSegments.tag, let d = NNSegments.depth(c.props) {
                if d == depth, (c.props["slot"]?.string ?? "children") == slot { return c }
                guard NNSegments.isChildrenSlot(c.props), d < depth else { continue }
            }
            if let found = marker(depth, slot, in: c) { return found }
        }
        return nil
    }

    /// What next/navigation's `useSelectedLayoutSegments(slot)` returns in the layout at `depth` on the `children` chain
    /// (0: the root layout) for a parallel slot other than `children`, from the boundaries the document shows, as Next's
    /// getSelectedLayoutSegmentPath walks its router state: the slot's segment, then each `children` segment below it
    /// (a param's value), up to the page: `["(__SLOT__)", "(.)photos", "3"]` for a modal route, `["__DEFAULT__"]` for the
    /// slot's default, `[]` without such a slot.
    public func slotSegments(depth: Int, slot: String) -> [String] { Self.slotSegments(in: document.root, depth: depth, slot: slot) }

    public static func slotSegments(in root: NNElement?, depth: Int, slot: String) -> [String] {
        guard let root, let host = depth > 0 ? marker(depth, "children", in: root) : root else { return [] }
        if slot != "children", let chain = propsSlotSegments(under: host, depth: depth + 1, slot: slot) { return chain }
        guard var at = Self.childMarker(of: host, depth: depth + 1, where: { ($0["slot"]?.string ?? "children") == slot }) else { return [] }
        var values: [String] = []
        while true {
            let value = at.props["param"]?.string ?? at.props["segment"]?.string ?? ""
            if value.isEmpty || value == "__PAGE__" { break }
            values.append(value)
            let d = (NNSegments.depth(at.props) ?? 0) + 1
            guard let next = Self.childMarker(of: at, depth: d, where: NNSegments.isChildrenSlot) ?? Self.childMarker(of: at, depth: d, where: { _ in true })
            else { break }
            at = next
        }
        return values
    }

    /// A `'use client'` layout's slots other than `children` are its island's props (FlightTreeBuilder `clientSegment`):
    /// the slot's chain as those props hold it, whether or not the island has put them into the document yet (it asks
    /// while it renders). Nil when no island there has the slot. Android: NNIntercepts.slotSegments (props too).
    private static func propsSlotSegments(under el: NNElement, depth: Int, slot: String) -> [String]? {
        for c in el.children where !c.isText && c.tag != NNSegments.tag {
            if c.tag == "nn-island", let props = c.island?.props {
                for case .nodes(let nodes) in props.values {
                    if let at = nodeMarker(in: nodes, depth: depth, where: { ($0["slot"]?.string ?? "children") == slot }) { return nodeChain(from: at) }
                }
            }
            if let found = propsSlotSegments(under: c, depth: depth, slot: slot) { return found }
        }
        return nil
    }

    /// `slotSegments`'s walk over a node tree: the boundary's segment, then its `children` chain down to the page.
    private static func nodeChain(from first: (props: NNObject, children: [NNNode])) -> [String] {
        var at = first, values: [String] = []
        while true {
            let value = at.props["param"]?.string ?? at.props["segment"]?.string ?? ""
            if value.isEmpty || value == "__PAGE__" { break }
            values.append(value)
            let d = (NNSegments.depth(at.props) ?? 0) + 1
            guard let next = nodeMarker(in: at.children, depth: d, where: NNSegments.isChildrenSlot) ?? nodeMarker(in: at.children, depth: d, where: { _ in true })
            else { break }
            at = next
        }
        return values
    }

    /// `childMarker` over nodes (client components' element props included).
    private static func nodeMarker(in nodes: [NNNode], depth: Int, where matches: (NNObject) -> Bool) -> (props: NNObject, children: [NNNode])? {
        for n in nodes {
            switch n {
            case .element(let tag, _, let props, let children):
                if tag == NNSegments.tag {
                    if NNSegments.depth(props) == depth, matches(props) { return (props, children) }
                    continue
                }
                if let found = nodeMarker(in: children, depth: depth, where: matches) { return found }
            case .client(_, _, let props, let children):
                if let found = nodeMarker(in: children, depth: depth, where: matches) { return found }
                for case .nodes(let inner) in props.values { if let found = nodeMarker(in: inner, depth: depth, where: matches) { return found } }
            case .suspense(_, let children):
                if let found = nodeMarker(in: children, depth: depth, where: matches) { return found }
            default: continue
            }
        }
        return nil
    }

    /// The first segment boundary at `depth` inside `el` that `matches`, not looking inside other boundaries.
    private static func childMarker(of el: NNElement, depth: Int, where matches: (NNObject) -> Bool) -> NNElement? {
        for c in el.children where !c.isText {
            if c.tag == NNSegments.tag {
                if NNSegments.depth(c.props) == depth, matches(c.props) { return c }
                continue
            }
            if let found = childMarker(of: c, depth: depth, where: matches) { return found }
        }
        return nil
    }

    /// Whether `swapSegment(depth:payload:)` can put what `payload` shows at `depth` into the document: a whole route's
    /// payload always can (it replaces the whole tree when either side has no boundary there); a segment-only payload
    /// (a navigation response) only when it has that segment and the document has its place.
    /// A parallel slot's (`slot`): only when both have it.
    public func canSwap(depth: Int, slot: String = "children", payload: NNRoutePayload) -> Bool {
        guard slot == "children" else { return NNSegments.content(payload, depth: depth, slot: slot) != nil && segment(at: depth, slot: slot) != nil }
        guard NNSegments.topDepth(payload.tree) != nil else { return true }
        return depth > 0 && NNSegments.content(payload, depth: depth) != nil && segment(at: depth) != nil
    }

    /// Renders what `payload` shows at `depth` (its segment boundary there, `NNSegments.content`) in place of the
    /// document's content at `depth`, and disposes of what was there; a parked one is returned. At depth 0, or when a
    /// whole route's payload or the document has no segment at `depth`, the whole tree is replaced. A segment-only
    /// payload that cannot go there (`canSwap`) changes nothing. Lays out synchronously when visible.
    /// A parallel slot's boundary (`slot`) is swapped only where the document has it; the
    /// screen's payload stays the page's.
    @discardableResult
    public func swapSegment(depth: Int, slot: String = "children", payload: NNRoutePayload, disposal: Disposal, parkedRoute: String? = nil,
                            keepFields: Bool = false) -> NNElement? {
        guard let nodes = NNSegments.content(payload, depth: depth, slot: slot) else { return nil }
        clientErrorShown = false
        guard depth > 0, nodes.count == 1, case .element(NNSegments.tag, _, _, _) = nodes[0], let current = segment(at: depth, slot: slot),
              let parent = current.parent else {
            guard NNSegments.topDepth(payload.tree) == nil, slot == "children" else { return nil } // a segment without its place: nothing
            noteNavigation()
            return render(payload, keepOld: disposal == .park, parkedRoute: parkedRoute, keepFields: keepFields)
        }
        noteNavigation()
        if keepFields, disposal == .replace, Self.rootProps(nodes[0]) == nil, parent.closest({ $0.tag == "nn-island" }) == nil {
            if slot == "children" {
                self.payload = payload
                navigated = true
                head = NNHeadItem.merge(head, headOf(payload), depth: depth)
                adoptViewport(payload)
            }
            if patched(current, payload, { $0.renderSegment(nodes[0]) }) { return nil }
        }
        let user = keepFields && disposal == .replace ? NNForms.userState(under: current, in: document) : nil
        dispose(current, disposal, parkedRoute)
        // parked before the route's environment (its color-scheme meta) and root layout (<html> / <body>'s props) apply:
        // kept styled as it was, it comes back without a restyle unless they differ then (NNDocument.reattach; Edge's
        // landing, `dark-mode` on <body> and `color-scheme: dark`, restyled whole as each back swipe from /login began,
        // edge-logged-in-2 item 9)
        let parks = disposal == .park, after = parks ? Self.nextSibling(of: current) : nil
        if parks { document.detachElement(current) }
        let previous = self.payload
        if slot == "children" {
            self.payload = payload
            navigated = true
            head = NNHeadItem.merge(head, headOf(payload), depth: depth)
            adoptViewport(payload)
        }
        document.loadSheets(of: payload)
        rendered = NNTreeRenderer(document: document, overrides: overrides).renderSegment(nodes[0])
        hostOverrides()
        guard let new = rendered.root else { return nil }
        if let root = Self.rootProps(nodes[0]) {
            new.props["$nnRoot"] = root
            swapRoot(leaving: current, previous: previous.flatMap { NNSegments.content($0, depth: depth)?.first }, to: root)
        }
        document.reattach(new, into: parent, before: parks ? after : current)
        // a refetch inside a client layout component's children: the old content stays registered until its nested
        // islands handed their state over
        let handsOver = disposal == .replace && parent.closest({ $0.tag == "nn-island" }) != nil
        if handsOver { document.detachElement(current) } else if !parks { document.remove(current) }
        if isViewLoaded, view.bounds.width > 0 { layoutDocument() }
        if let user { NNForms.carry(user, to: new, in: document) }
        islandHost?.screen(self, didMount: rendered.islands)
        serverChildrenChanged(at: parent, replaced: handsOver ? current : nil)
        if handsOver { document.remove(current) }
        followRedirect()
        return disposal == .park ? current : nil
    }

    /// A re-render of what the screen shows (`keepFields`: a refresh, a Server Action's answer, a streamed snapshot of the
    /// same page) as a patch of `old` (the root or a segment's boundary; Render/NNTreePatch), as React reconciles: what is
    /// the same keeps its elements and views (typed text, an opened <details>, scroll offsets, running animations).
    /// False when it cannot (a fallback shows: its boundary's content is hidden; another root): nothing changed, the
    /// caller renders in full. The caller has set the payload, head and viewport. Android: NNScreen.renderPatch.
    private func patched(_ old: NNElement, _ payload: NNRoutePayload, _ build: (NNTreeRenderer) -> NNRenderResult) -> Bool {
        guard fallbacksShown.isEmpty else { return false }
        let t0 = CACurrentMediaTime()
        document.loadSheets(of: payload)
        let fresh = build(NNTreeRenderer(document: document, overrides: overrides))
        guard let new = fresh.root else { return false }
        let user = NNForms.userState(under: old, in: document)
        let patch = NNTreePatch(document: document) { [weak self] el in
            guard let self else { return }
            islandHost?.screen(self, willReplace: el)
        }
        let ok = patch.patch(old, new)
        if new.parent == nil { document.remove(new) } // what is left of the new tree (the kept elements are the mounted ones)
        guard ok else {
            NSLog("next-native: render %@: rendered whole (%@)", route, patch.refusal ?? "")
            return false
        }
        rendered = fresh
        rendered.root = old
        rendered.islands = patch.addedIslands
        rendered.overrides = fresh.overrides.filter { o in o.element.closest { $0 === old } != nil } // (in replaced subtrees)
        hostOverrides()
        // The layout before didMount can temporarily lose a provider's client content.
        // Don't let UIKit clamp a scrolled page to that placeholder (Commerce variant change).
        let handoff = patch.replaced > 0 && !rendered.islands.isEmpty && islandHost != nil && isViewLoaded && viewportTop > 0
        if handoff { pendingPatchMounts += 1 }
        if isViewLoaded, view.bounds.width > 0 { layoutDocument() }
        if let user { NNForms.carry(user, to: old, in: document) }
        islandHost?.screen(self, didMount: rendered.islands)
        if handoff {
            // Ordered after mountPending, including when both run synchronously inside a task.
            NNEventLoop.asTask { [weak self] in
                guard let self else { return }
                self.pendingPatchMounts -= 1
                self.updatePageSize()
            }
        }
        NSLog("next-native: render %@: patched (%d subtrees replaced, %d elements with new props, %d kept, %d new islands) in %.1f ms",
              route, patch.replaced, patch.restyled, patch.kept, patch.addedIslands.count, (CACurrentMediaTime() - t0) * 1000)
        followRedirect()
        return true
    }

    /// The element after `el` among its parent's children (nil: the last, or none).
    private static func nextSibling(of el: NNElement) -> NNElement? {
        guard let siblings = el.parent?.children, let i = siblings.firstIndex(where: { $0 === el }), i + 1 < siblings.count else { return nil }
        return siblings[i + 1]
    }

    /// A root layout below the root segment (NNNode.hoistedRoot: next-intl's `[locale]`) is the document's <html> and
    /// <body>, so a swap or restore at its depth (renderSegment keeps only the body's content) gives them the props the
    /// incoming segment's layout renders, as React's commit would: only those that differ from the outgoing segment's
    /// (`$nnRoot` on a segment element: what its layout rendered there; `previous`: the outgoing segment's node, when the
    /// first render built it). Android: NNScreen.applyRootProps.
    private func swapRoot(leaving current: NNElement, previous: NNNode?, to root: NNValue) {
        guard let html = document.root, html.tag == "html", let body = html.children.first(where: { $0.tag == "body" }) else { return }
        if current.props["$nnRoot"] == nil, let old = previous.flatMap(Self.rootProps) { current.props["$nnRoot"] = old }
        let old = current.props["$nnRoot"]?.object
        for (el, part) in [(html, "html"), (body, "body")] {
            let a = old?[part]?.object ?? el.props, b = root.object?[part]?.object ?? [:]
            var changes: [String: NNValue?] = [:]
            for k in Set(a.keys + b.keys) where a[k] != b[k] && k != "data-nn-platform" && k != "data-nn-device" && k != "data-nn-glass" && !k.hasPrefix("$") { changes.updateValue(b[k], forKey: k) }
            if !changes.isEmpty { document.setProps(el, changes) }
        }
    }

    /// The props of the <html> and <body> a segment's node renders when it carries the root layout (`swapRoot`), or nil.
    static func rootProps(_ node: NNNode) -> NNValue? {
        guard case .element("nn-segment", _, _, _) = node, case .element("html", _, let props, let children)? = NNNode.hoistedRoot([node]),
              case .element(_, _, let bodyProps, _)? = children.first(where: { if case .element("body", _, _, _) = $0 { return true }; return false })
        else { return nil }
        return .object(["html": .object(props), "body": .object(bodyProps)])
    }

    /// A client component threw while rendering (its island's error boundary caught it: islands.js): as Next's
    /// ErrorBoundary, the nearest segment above it with an error.tsx (`errorComponent`, FlightTreeBuilder) shows that
    /// component instead of its content, with `error` (the thrown message and digest) and `reset()`, which renders the
    /// screen's payload again (NNIslandsRuntime). Without an error.tsx above it, Next's root boundary takes it: the app's
    /// global-error.js in place of the page (`showGlobalError`; `global`: islands.js, not for native's own gaps). notFound(),
    /// forbidden() and unauthorized() (digest `NEXT_HTTP_ERROR_FALLBACK;<status>`) skip error.tsx, as Next's
    /// HTTPAccessFallbackBoundary: the nearest segment whose layout has that fallback (`httpFallbacks`: not-found.tsx,
    /// Next's default 404 page, …) shows it instead. Android: NNScreen.showClientError.
    func showClientError(above island: NNElement, message: String, digest: String?, global: Bool = false) {
        guard let current = errorSegment(above: island, digest: digest) else {
            if global, Self.httpStatus(digest) == nil { showGlobalError(message: message, digest: digest) }
            return
        }
        guard let parent = current.parent, let depth = NNSegments.depth(current.props) else { return }
        let content: [NNNode]
        if let status = Self.httpStatus(digest) {
            guard case .object(let fallbacks)? = current.props["httpFallbacks"], case .nodes(let nodes)? = fallbacks[status] else { return }
            content = nodes
        } else {
            guard case .object(let ref)? = current.props["errorComponent"], let module = ref["id"]?.string else { return }
            let client = NNClientRef(id: module, modulePath: ref["path"]?.string, exportName: ref["export"]?.string ?? "default", builtin: nil)
            content = [.client(client, key: nil, props: ["error": .tagged(type: "Error", value: digest ?? ""), "$nnDepth": .number(Double(depth - 1))],
                               children: [.error(chunk: "", digest: digest, message: message)])]
        }
        if Self.httpStatus(digest) != nil { head.append(.robotsNoindex) } // (Next's boundary renders it with the fallback)
        dispose(current, .free, nil)
        rendered = NNTreeRenderer(document: document, overrides: overrides).renderSegment(.element(tag: NNSegments.tag, key: nil, props: current.props, children: content))
        hostOverrides()
        guard let new = rendered.root else { return }
        document.reattach(new, into: parent, before: current)
        document.remove(current)
        if isViewLoaded, view.bounds.width > 0 { layoutDocument() }
        islandHost?.screen(self, didMount: rendered.islands)
        clientErrorShown = true
        // inside a client layout component's children (its islands are nested: didMount takes top-level ones), that
        // component renders the error component's island (Android renders the whole payload again)
        serverChildrenChanged(at: parent)
    }

    /// An island's error reported inside a JS commit (NNIslandsRuntime's `islandError`, a web island page's render error)
    /// shows after it (`show`, on the next main-queue turn: showClientError swaps segments, not inside React's commit),
    /// unless the screen went to another pathname meanwhile: as Next's root boundary, which resets when the pathname
    /// changes (the new page shows; Android: one nn-core queue for the error and the navigation, the same end). Shown
    /// after the navigation it took the new page's place, and the new segment had no place to go (vela-library-crash:
    /// Vela's sign-out `await logout(); router.push("/")`, the Server Action's re-render of /home threw in a root
    /// layout island: "This page couldn't load", for good).
    func showClientErrorAfterCommit(_ show: @escaping (NNScreenController) -> Void) {
        let path = NNManifest.path(route)
        DispatchQueue.main.async { [weak self] in
            guard let self, NNManifest.path(route) == path else { return }
            show(self)
        }
    }

    /// An island's error is shown in place of its segment (error.tsx, an HTTP fallback: showClientError) or of the page
    /// (global-error.js: showGlobalError), until the page or that segment renders again. Dev: a Fast Refresh then renders
    /// it again, as React's refresh remounts a failed error boundary on the web (NNDevClient.applyHotUpdate).
    private(set) var clientErrorShown = false
    var showsIslandError: Bool { clientErrorShown || globalErrorLevel > 0 }

    /// The id the islands runtime gives Next's default global error (src/runtime/global-error.js: "This page couldn’t
    /// load", Next 16.4's builtin/global-error.js).
    static let defaultGlobalError = "next-native/global-error"
    /// 1 while the app's global-error.js is shown, 2 while Next's default is (`showGlobalError`); 0 after any other render.
    private var globalErrorLevel = 0

    /// An island's error no error.tsx caught: as Next's root error boundary (GlobalError), the app's global-error.js
    /// renders in place of the whole page with `error` (the value the island threw) and `reset()` (the page again);
    /// without one, or when global-error.js throws too, Next's default ("This page couldn’t load"). A further error
    /// there leaves the screen as it is. Android: NNScreen.showGlobalError.
    func showGlobalError(message: String, digest: String?) {
        guard let page = payload, globalErrorLevel < 2 else { return }
        let ref = (globalErrorLevel == 0 ? page.globalError : nil)
            ?? NNClientRef(id: Self.defaultGlobalError, modulePath: nil, exportName: "default", builtin: nil)
        var shown = page
        shown.tree = [.client(ref, key: nil, props: ["error": .tagged(type: "Error", value: digest ?? ""), "$nnThrown": .bool(true)], children: [.error(chunk: "", digest: digest, message: message)])]
        _ = render(shown)
        payload = page // (reset() renders the page again)
        globalErrorLevel = ref.id == Self.defaultGlobalError ? 2 : 1
    }

    /// `404` for `NEXT_HTTP_ERROR_FALLBACK;404` (notFound(), forbidden(), unauthorized()), else nil.
    static func httpStatus(_ digest: String?) -> String? {
        guard let digest, digest.hasPrefix("NEXT_HTTP_ERROR_FALLBACK;") else { return nil }
        return String(digest.dropFirst("NEXT_HTTP_ERROR_FALLBACK;".count))
    }

    /// The nearest segment above `island` (its placeholder) with an error.tsx, or for `digest` notFound() / forbidden() /
    /// unauthorized() one with that fallback (`showClientError` renders it there), or nil.
    func errorSegment(above island: NNElement?, digest: String? = nil) -> NNElement? {
        let status = Self.httpStatus(digest)
        func boundary(_ e: NNElement) -> Bool {
            guard e.tag == NNSegments.tag else { return false }
            if let status { if case .object(let f)? = e.props["httpFallbacks"] { return f[status] != nil }; return false }
            if case .object(let ref)? = e.props["errorComponent"] { return ref["id"]?.string != nil }
            return false
        }
        var el = island?.parent
        while let e = el, !boundary(e) { el = e.parent }
        guard let e = el, e.parent != nil, NNSegments.depth(e.props) != nil else { return nil }
        return e
    }

    /// The segment whose RedirectBoundary (Next's, one around each segment; the root: the whole document) catches a redirect
    /// thrown at `el`, as it is in the document when asked (a re-render may have replaced its element): nil when the
    /// document shows another segment there. Nil for an element out of the document. Android: NNScreen.redirectBoundary.
    func redirectBoundary(above el: NNElement) -> (() -> NNElement?)? {
        var root = el
        while let p = root.parent { root = p }
        guard root === document.root else { return nil }
        var marker = el.parent
        while let e = marker, e.tag != NNSegments.tag || NNSegments.depth(e.props) == nil { marker = e.parent }
        guard let marker, let depth = NNSegments.depth(marker.props) else { return { [weak self] in self?.document.root } }
        let inSlot = marker.closest { $0.tag == NNSegments.tag && !NNSegments.isChildrenSlot($0.props) } != nil
        let chain = { (root: NNElement?) in NNSuspense.chain(root).filter { $0.key < depth || $0.key == depth && !inSlot } }
        let shown = chain(root)
        return { [weak self] in
            guard let self, let now = document.root, chain(now) == shown else { return nil }
            return marker.closest { $0 === now } != nil ? marker : inSlot ? nil : segment(at: depth)
        }
    }

    /// What the segments between `island` and `outer` (an island above it, inside which an app's own error boundary
    /// renders) take from it: "redirect" (any segment), "error" for an error.tsx, the statuses of their HTTP fallbacks
    /// ("404", …), comma-separated.
    /// islands.js passes the rest on to the app's boundary (Next's segment boundaries sit below it). Android:
    /// NNScreen.boundariesBetween.
    func boundariesBetween(_ island: NNElement?, _ outer: NNElement?) -> String {
        var kinds = Set<String>()
        var el = island?.parent
        while let e = el, e !== outer {
            if e.tag == NNSegments.tag, e.parent != nil, NNSegments.depth(e.props) != nil {
                kinds.insert("redirect")
                if case .object(let ref)? = e.props["errorComponent"], ref["id"]?.string != nil { kinds.insert("error") }
                if case .object(let f)? = e.props["httpFallbacks"] { kinds.formUnion(f.keys) }
            }
            el = e.parent
        }
        return kinds.sorted().joined(separator: ",")
    }

    /// Puts `parked` (taken out by an earlier swap at `depth`, or a parked root at depth 0) back in place of the content
    /// there, which is disposed of: parked and returned, or freed. `payload` is what `parked` shows.
    @discardableResult
    public func restoreSegment(_ parked: NNElement, depth: Int, slot: String = "children", payload: NNRoutePayload?, disposal: Disposal,
                               parkedRoute: String? = nil) -> NNElement? {
        if let payload, slot == "children" {
            self.payload = payload
            navigated = true
            head = NNHeadItem.merge(head, headOf(payload), depth: depth)
            adoptViewport(payload)
        }
        let isRoot = parked.tag != NNSegments.tag
        if !isRoot, depth > 0, slot == "children", segment(at: depth) == nil, let payload, NNSegments.topDepth(payload.tree) == nil {
            // its place is gone (a client boundary's fallback in place of the server children that held it, a global
            // error in place of the page): the entry's whole tree renders again, as swapSegment does without a place
            // (Android: restoreSegment false, the caller renders the entry)
            dispose(parked, .free, nil)
            document.remove(parked)
            return render(payload, keepOld: disposal == .park, parkedRoute: parkedRoute)
        }
        guard !isRoot, depth > 0, let current = segment(at: depth, slot: slot), let parent = current.parent else {
            if slot != "children" { // the slot's layout is gone meanwhile: what it showed goes too
                dispose(parked, .free, nil)
                document.remove(parked)
                return nil
            }
            guard let old = document.root, old !== parked else { return nil }
            dispose(old, disposal, parkedRoute)
            document.setRoot(parked, keepOld: true)
            if disposal != .park { document.remove(old) }
            if isViewLoaded, view.bounds.width > 0 { layoutDocument() }
            islandHost?.screen(self, didRestore: parked)
            return disposal == .park ? old : nil
        }
        dispose(current, disposal, parkedRoute)
        // (neither page in the tree as <html> / <body> take the parked page's root again: it keeps the styles it had
        // under them; swapSegment)
        let parks = disposal == .park, after = parks ? Self.nextSibling(of: current) : nil
        if parks { document.detachElement(current) }
        if let root = parked.props["$nnRoot"] { swapRoot(leaving: current, previous: nil, to: root) }
        document.reattach(parked, into: parent, before: parks ? after : current)
        if !parks { document.remove(current) }
        if isViewLoaded, view.bounds.width > 0 { layoutDocument() }
        islandHost?.screen(self, didRestore: parked)
        serverChildrenChanged(at: parent)
        return disposal == .park ? current : nil
    }

    /// Before `el` leaves the document: its open sheets and popovers close (they unmount with their page on the web),
    /// and its islands are parked (a navigation), handed to the next render (replace) or unmounted (free).
    private func dispose(_ el: NNElement, _ disposal: Disposal, _ parkedRoute: String?) {
        switch disposal {
        case .park:
            document.overlays.subtreeWillDisappear(el)
            document.routeSheets.subtreeWillDisappear(el)
            islandHost?.screen(self, didPark: el, route: parkedRoute ?? route)
        case .replace:
            islandHost?.screen(self, willReplace: el)
        case .free:
            document.overlays.subtreeWillDisappear(el)
            document.routeSheets.subtreeWillDisappear(el)
            islandHost?.screen(self, willFree: el)
        }
    }

    /// A segment swapped inside an island's server children (a client layout component around `{children}`): the island
    /// renders its new children (and their islands, portals of it).
    private func serverChildrenChanged(at parent: NNElement, replaced: NNElement? = nil) {
        if let island = parent.closest({ $0.tag == "nn-island" }) { islandHost?.screen(self, serverChildrenChangedIn: island, replaced: replaced) }
    }

    /// The outermost `nn-island` placeholders under `root` (itself included).
    public static func islands(in root: NNElement) -> [NNElement] {
        root.tag == "nn-island" ? [root] : root.children.flatMap { c -> [NNElement] in
            c.tag == "nn-island" ? [c] : c.tag == "nn-override" ? [] : islands(in: c)
        }
    }

    /// The kept server boundaries (Render/NNSuspense) showing their fallback.
    private var fallbacksShown: [NNElement] = []

    /// `boundaries` show their fallback (an island under each waits), every other kept boundary its content. Returns
    /// whether the document changed (the caller lays it out). Islands of a fallback mount after the current event (this
    /// runs inside JS's islandHeld and mount calls), and unmount when it goes.
    @discardableResult
    func showFallbacks(_ boundaries: [NNElement]) -> Bool {
        let boundaries = boundaries + keptHeld.filter { b in !boundaries.contains { $0 === b } }
        var changed = false
        fallbacksShown.removeAll { b in
            guard !boundaries.contains(where: { $0 === b }) else { return false }
            guard let holder = b.suspense?.shown else { return true }
            b.suspense?.shown = nil
            guard document.element(b.id) === b else { return true } // freed with its tree
            islandHost?.screen(self, willFree: holder)
            document.remove(holder)
            document.setHidden(b, false)
            changed = true
            return true
        }
        for b in boundaries where b.suspense?.shown == nil && !fallbacksShown.contains(where: { $0 === b }) {
            guard let suspense = b.suspense, let parent = b.parent else { continue }
            let holder = document.createElement(NNSuspense.tag)
            document.insert(holder, into: parent, before: Self.after(b, in: parent))
            let built = NNTreeRenderer(document: document, overrides: overrides).buildFallback(suspense.fallback, into: holder)
            if let overrideHost {
                for (el, factory) in built.overrides {
                    document.setHostedView(overrideHost.makeView(for: factory, props: NNProps(el.island?.props ?? [:]), in: self), for: el)
                }
            }
            document.setHidden(b, true)
            suspense.shown = holder
            fallbacksShown.append(b)
            if !built.islands.isEmpty {
                NNEventLoop.afterEvent { [weak self] in if let self { islandHost?.screen(self, didMount: built.islands) } }
            }
            changed = true
        }
        return changed
    }

    /// Kept boundaries a page Next's back/forward cache kept holds while what a navigation cached leaves them pending
    /// (NNRouter.render): their fallback shows and their content, client state inside, stays hidden until the complete
    /// payload renders over it (`releaseKept`), as React keeps it under the fallback. Android: NNScreen.holdKept.
    private var keptHeld: [NNElement] = []

    /// The document's kept boundaries whose fallback is one of `fallbacks` (NNSuspense.pendingFallbacks of the cached
    /// payload) show it. Returns whether the document changed.
    @discardableResult
    func holdKept(_ fallbacks: [[NNNode]]) -> Bool {
        let old = keptHeld
        var held: [NNElement] = []
        func walk(_ el: NNElement) {
            for c in el.children where !c.isText {
                if let s = c.suspense, fallbacks.contains(s.fallback) { held.append(c) } else { walk(c) }
            }
        }
        if let root = document.root { walk(root) }
        keptHeld = held
        return showFallbacks(fallbacksShown.filter { b in !old.contains { $0 === b } })
    }

    /// The boundaries `holdKept` held show their content again (the complete payload renders next).
    @discardableResult
    func releaseKept() -> Bool {
        guard !keptHeld.isEmpty else { return false }
        let old = keptHeld
        keptHeld = []
        return showFallbacks(fallbacksShown.filter { b in !old.contains { $0 === b } })
    }

    private static func after(_ b: NNElement, in parent: NNElement) -> NNElement? {
        let i = parent.children.firstIndex { $0 === b }.map { $0 + 1 } ?? parent.children.count
        return i < parent.children.count ? parent.children[i] : nil
    }

    /// The route segments of the document the last navigation left (NNSuspense.chain), nil before the first: which kept
    /// boundaries are new (NNSuspense.isNew).
    var suspenseFrom: [Int: String]?
    private var suspenseRoute: String?

    /// A segment swap: the first one for a route (the router sets `route` before it loads) is a navigation's, and
    /// records what the document showed; later ones (streamed payloads of the same entry) keep it.
    private func noteNavigation() {
        guard route != suspenseRoute else { return }
        suspenseRoute = route
        suspenseFrom = NNSuspense.chain(document.root)
    }

    /// Takes boundary `b`'s shown fallback out of the tree without freeing it (a re-render replaces the boundary while
    /// an island under it still waits): the fallback's islands keep running, its state and animations go on, and
    /// `adoptFallback` shows it for the re-rendered boundary (React mounts a fallback once).
    func takeFallback(of b: NNElement) -> NNElement? {
        guard let holder = b.suspense?.shown else { return nil }
        b.suspense?.shown = nil
        fallbacksShown.removeAll { $0 === b }
        document.detachElement(holder)
        document.setHidden(b, false)
        return holder
    }

    /// A fallback `takeFallback` took shows for boundary `b` (freed when `b` cannot take it).
    func adoptFallback(_ holder: NNElement, for b: NNElement) {
        guard let suspense = b.suspense, suspense.shown == nil, let parent = b.parent else { return freeFallback(holder) }
        document.reattach(holder, into: parent, before: Self.after(b, in: parent))
        document.setHidden(b, true)
        suspense.shown = holder
        fallbacksShown.append(b)
    }

    /// A fallback `takeFallback` took that no boundary adopted: its islands unmount.
    func freeFallback(_ holder: NNElement) {
        islandHost?.screen(self, willFree: holder)
        document.remove(holder)
    }

    private func hostOverrides() {
        if let overrideHost {
            for (el, factory) in rendered.overrides {
                let props = NNProps(el.island?.props ?? [:])
                document.setHostedView(overrideHost.makeView(for: factory, props: props, in: self), for: el)
            }
        } else {
            rendered.islands += rendered.overrides.map(\.element) // no host: keep the server children visible
        }
    }

    private func followRedirect() {
        guard let redirect = rendered.redirect, case let route = route else { return }
        // Not from inside render: at launch the screen is not in a navigator yet. The redirect is the page's that was
        // rendered: when the screen moved on meanwhile (a deep link pushed a page above a tab's first page whose payload
        // redirects), it never replaces the page shown now; that page follows it when it is shown again.
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            if self.route == route { self.navigator?.screen(self, redirect: redirect.url, push: redirect.push) }
            else { self.navigator?.screen(self, redirectLater: route) }
        }
    }

    // MARK: Status (loading, errors)

    private var spinner: UIActivityIndicatorView?
    private var statusLabel: UILabel?
    private var statusCover: UIView?
    private var retry: (() -> Void)?

    #if DEBUG
    /// Dev: next dev is compiling the route the screen waits for (or it is a page's first visit), which the dev button
    /// says (NNDevOverlay.compiling): the spinner stays hidden meanwhile; another wait (a slow server) shows it as before.
    var loadingQuiet = false {
        didSet { spinner?.alpha = loadingQuiet ? 0 : 1 } // (alpha: startAnimating unhides it)
    }
    #endif

    /// A spinner over the content area, shown only if loading takes long enough to notice.
    func showLoading() {
        hideStatus()
        let spinner = UIActivityIndicatorView(style: .medium)
        #if DEBUG
        spinner.alpha = loadingQuiet ? 0 : 1
        #endif
        spinner.translatesAutoresizingMaskIntoConstraints = false
        view.insertSubview(spinner, belowSubview: document.fixedView)
        NSLayoutConstraint.activate([spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
                                     spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor)])
        self.spinner = spinner
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak spinner] in spinner?.startAnimating() }
    }

    /// A message over the content area (it hides the content shown so far, edge to edge), centred inside the layout
    /// margins, with a `button` ("Try again", G1's "Update") that calls `retry` (a tap anywhere on it too): what a page shows where its
    /// error page (NNSegments.errorPayload, the same design in the app's colours) cannot go: a modal
    /// route's sheet, a launch without a bundle.
    func showError(_ message: String, button: String = "Try again", retry: (() -> Void)?) {
        hideStatus()
        if let retry, message == NNUpdateCard.continuePage { // G1's "Update to continue": the update card over the page
            let card = NNUpdateCard(title: "Update to continue", text: "This screen needs the new version of the app.", action: retry)
            card.frame = view.bounds
            view.insertSubview(card, belowSubview: document.fixedView)
            statusCover = card
            self.retry = retry
            return
        }
        let cover = UIView()
        // (before the page's first layout: the splash's colour, the text readable on it)
        let unpainted = view.backgroundColor == nil
        cover.backgroundColor = view.backgroundColor ?? NNSplash.canvas
        cover.isUserInteractionEnabled = true // also keeps touches from the page under it
        if retry != nil { cover.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(retryTapped))) }
        let label = UILabel()
        label.text = message
        label.numberOfLines = 0
        label.textAlignment = .center
        label.textColor = unpainted ? NNSplash.ink.withAlphaComponent(0.65) : .secondaryLabel
        label.font = .preferredFont(forTextStyle: .subheadline)
        label.adjustsFontForContentSizeCategory = true // follows Dynamic Type changed while it shows
        cover.translatesAutoresizingMaskIntoConstraints = false
        label.translatesAutoresizingMaskIntoConstraints = false
        cover.addSubview(label)
        var constraints = [
            cover.topAnchor.constraint(equalTo: view.topAnchor), cover.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            cover.leadingAnchor.constraint(equalTo: view.leadingAnchor), cover.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            label.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor, constant: retry == nil ? 0 : -24),
            label.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            label.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
        ]
        if retry != nil {
            var config = UIButton.Configuration.bordered()
            config.title = button
            config.cornerStyle = .capsule
            config.baseForegroundColor = unpainted ? NNSplash.ink : .label
            let button = UIButton(configuration: config, primaryAction: UIAction { [weak self] _ in self?.retryTapped() })
            button.translatesAutoresizingMaskIntoConstraints = false
            cover.addSubview(button)
            constraints += [button.topAnchor.constraint(equalTo: label.bottomAnchor, constant: 20), button.centerXAnchor.constraint(equalTo: view.centerXAnchor)]
        }
        view.insertSubview(cover, belowSubview: document.fixedView)
        NSLayoutConstraint.activate(constraints)
        statusLabel = label
        statusCover = cover
        self.retry = retry
    }

    func hideStatus() {
        spinner?.removeFromSuperview()
        statusCover?.removeFromSuperview()
        spinner = nil
        statusLabel = nil
        statusCover = nil
        retry = nil
    }

    @objc private func retryTapped() { retry?() }

    /// What the status shows, for NNTestScript's snapshot: "loading" (the spinner), the message, or "".
    var statusForTests: String { spinner != nil ? "loading" : statusLabel?.text ?? (statusCover as? NNUpdateCard)?.message ?? "" }

    public override func viewDidLoad() {
        super.viewDidLoad()
        scrollView.contentInsetAdjustmentBehavior = viewport.cover ? .never : .always // inside the safe area unless cover
        scrollView.alwaysBounceVertical = false // a page that fits does not move (a native screen's; updatePageBounce)
        scrollView.delegate = self
        scrollView.addGestureRecognizer(NNFrameRate.dragStart()) // the top rate from the finger's first movement
        for b in bands { scrollView.addSubview(b) }
        scrollView.addSubview(document.view)
        view.addSubview(scrollView)
        view.addSubview(document.fixedView) // position: fixed, above the scrolling content
        (scrollView as? NNPageScrollView)?.fixedLayer = document.fixedView
        (scrollView as? NNPageScrollView)?.page = document.view
        view.addGestureRecognizer(scrollView.panGestureRecognizer) // pans on the fixed layer scroll the page too (NNPageScrollView)
        if Self.keyboardSeen { trackKeyboard() }
        document.topLayer.onModalChanged = { [weak self] in self?.placeTopLayer() }
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitPreferredContentSizeCategory.self]) { (screen: NNScreenController, _: UITraitCollection) in
            screen.layoutDocument()
        }
        for name in [UIAccessibility.reduceMotionStatusDidChangeNotification, UIAccessibility.darkerSystemColorsStatusDidChangeNotification,
                     UIAccessibility.reduceTransparencyStatusDidChangeNotification, NNRuntime.deviceChanged] {
            NotificationCenter.default.addObserver(self, selector: #selector(accessibilityChanged), name: name, object: nil)
        }
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardWillChange(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
    }

    @objc private func accessibilityChanged() { layoutDocument() }

    public override func viewWillLayoutSubviews() {
        super.viewWillLayoutSubviews()
        if NNPointer.isAvailable { clearWindowControls() }
    }

    public override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        placeLayers()
        layoutDocument()
    }

    /// iPadOS 26 windows: the window's controls (close, minimise, zoom) sit in its
    /// top-leading corner inside the safe area (an iPad Pro 11 window: safe top 32, the controls down to 75). UIKit keeps
    /// content off them with the corner-adapted safe area (`.safeArea(cornerAdaptation: .vertical)`: the top below the
    /// controls); the screen's safe area takes that top, so the page (its viewport, or env(safe-area-inset-top) with
    /// `viewportFit: 'cover'`) starts below them, as Safari's web content does. A full-screen app has no controls (0);
    /// the iPad's top tab bar already clears them.
    private func clearWindowControls() {
        guard #available(iOS 26, *), let window = view.window else { return }
        let base = view.safeAreaInsets.top - additionalSafeAreaInsets.top
        let atTop = view.convert(CGPoint.zero, to: window).y < 0.5
        let needed = atTop ? max(0, Self.windowControlsTop(window) - base) : 0
        if abs(additionalSafeAreaInsets.top - needed) > 0.5 { additionalSafeAreaInsets.top = needed }
    }

    /// The window's top below its controls (iPad / Mac, iOS 26+), else 0. Never on an iPhone: UIKit adapts to the display's
    /// rounded corners there (18 pt at the top of a 17 Pro in landscape, where the window's safe area has 0).
    static func windowControlsTop(_ window: UIWindow) -> CGFloat {
        guard #available(iOS 26, *), NNPointer.isAvailable else { return 0 }
        return window.edgeInsets(for: .safeArea(cornerAdaptation: .vertical)).top
    }

    /// The scroll view fills the screen; the fixed layer is the viewport: the safe area, or the whole screen with
    /// `viewportFit: 'cover'` (where the page's CSS keeps clear of the bars with env(), so nothing bleeds).
    private func placeLayers() {
        let insets = view.safeAreaInsets
        let box = CGRect(origin: .zero, size: view.bounds.size) // (the bounds' origin is the visual pan)
        // with `interactive-widget=resizes-content` the keyboard ends the page and the fixed layer (keyboardCut)
        let cut = keyboardCut
        let frame = cut > 0 ? CGRect(x: 0, y: 0, width: box.width, height: box.height - (viewport.cover ? 0 : insets.bottom) - cut) : box
        // its size and center, not its frame: a transition's transform on it (a cancelled pop's model value: the parallax
        // offset) must not move it (the frame of a transformed view puts the transform's offset into its center: the
        // page below jumped 120 pt as a back swipe was let go and cancelled, NNSegmentTransition)
        if scrollView.bounds.size != frame.size { scrollView.bounds.size = frame.size }
        scrollView.center = CGPoint(x: frame.midX, y: frame.midY)
        var fixed = viewport.cover ? box : box.inset(by: insets)
        fixed.size.height -= cut
        document.fixedView.frame = fixed
        document.fixedBleed = viewport.cover || cut > 0 ? 0 : insets.bottom
        document.stickyBleed = viewport.cover ? 0 : insets.top
        statusBarEdge?.frame = CGRect(x: 0, y: visualPan, width: view.bounds.width, height: insets.top) // stays under the bar
        placeTopLayer()
    }

    /// How far the visual viewport is panned down the layout viewport (pt; CSS's `visualViewport.offsetTop`; Android's
    /// NNScreenView.visualPan): with the keyboard up, a focused field in the fixed layer, the top layer or a modal
    /// overlay's container (a CSS-drawn dialog, a drawer, a fixed composer: no scroller of the page moves it) is shown
    /// as the browsers show it, by panning the visual viewport (NNKeyboard): the page, its fixed boxes, the top layer and
    /// modal overlays move up together, at most until the layout viewport's bottom meets the keyboard; the status bar's
    /// strip stays. Element rects stay the layout viewport's (getBoundingClientRect), as on the web. SPEC §10.5.
    private(set) var visualPan: CGFloat = 0

    func setVisualPan(_ pan: CGFloat) {
        guard isViewLoaded, abs(pan - visualPan) > 0.25 else { return }
        visualPan = pan
        view.bounds.origin.y = pan
        placeLayers()
        updateStatusStrip()
        document.overlays.panModals(pan)
        NotificationCenter.default.post(name: Self.viewportDidChange, object: self) // islands' visualViewport
    }

    /// The layout viewport in window coordinates, where it is without the pan (the safe area, or the screen with cover).
    var layoutViewportInWindow: CGRect { view.convert(viewport.cover ? view.bounds : view.bounds.inset(by: view.safeAreaInsets), to: nil) }

    /// Between viewWillDisappear and viewWillAppear (a screen pushed over it: a link inside its dialog).
    private var leaving = false

    public override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        comeBack()
        leaving = false
        placeTopLayer()
    }

    public override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        leaving = true
        placeTopLayer()
    }

    /// While a modal dialog is open the top layer covers the whole screen, as a modal presentation (and an installed
    /// web app's page, viewport-fit=cover) does: its root leaves the fixed layer for `document.modalView` over the
    /// window, above the system tab bar (which so takes no taps: the backdrop does, as the inert page), the root still at
    /// the viewport (the dialog is placed there as before), and the backdrop reaches the window's edges (NNTopLayer.bleed:
    /// under the status bar and the home indicator). Back in the fixed layer when no modal is open or the screen leaves.
    private func placeTopLayer() {
        let root = document.topLayer.positioning.fixedRoot.view, host = document.modalView
        guard document.topLayer.showsModal, !leaving, let window = view.window else {
            if root.superview !== document.fixedView { document.fixedView.addSubview(root) } // above the fixed root
            host.removeFromSuperview()
            document.topLayer.bleed = [0, 0, 0, 0]
            return
        }
        let viewport = document.fixedView.convert(document.fixedView.bounds, to: window), screen = window.bounds
        if host.superview !== window { window.addSubview(host) } // (a sheet presented later, a <select>'s picker, goes above it)
        host.frame = screen
        host.bounds.origin = CGPoint(x: -viewport.minX, y: -viewport.minY)
        host.accessibilityViewIsModal = true
        if root.superview !== host { host.addSubview(root) }
        document.topLayer.bleed = [viewport.minY, screen.maxX - viewport.maxX, screen.maxY - viewport.maxY, viewport.minX].map { Double(max(0, $0)) }
    }

    /// The route's viewport export, from a payload that has one (SPEC §10.5).
    func adoptViewport(_ payload: NNRoutePayload) {
        guard let new = NNViewport(payload.metadata), new != viewport else { return }
        let cover = new.cover != viewport.cover
        let cut = new.resizesContent != viewport.resizesContent && keyboardInset > 0
        viewport = new
        if new.colorScheme != document.env.pageScheme { // the canvas, UA colours, light-dark() of `normal` elements
            var env = document.env
            env.pageScheme = new.colorScheme
            document.env = env
        }
        guard isViewLoaded else { return }
        if cut { placeLayers(); layoutDocument() }
        if cover {
            // the page keeps its scroll position: the top moves by the safe area (a page shown at its top before its
            // payload arrived, e.g. a first visit in dev, stays at its top instead of 62 pt into the page)
            let offset = scrollView.contentOffset, before = scrollView.adjustedContentInset
            scrollView.contentInsetAdjustmentBehavior = new.cover ? .never : .always
            let after = scrollView.adjustedContentInset
            scrollView.contentOffset = CGPoint(x: offset.x + before.left - after.left, y: offset.y + before.top - after.top)
            placeLayers()
        }
        updateStatusStrip()
    }

    /// Viewport = the safe area (what `100%` of the root and `w>=N` conditions see), or the whole screen with
    /// `viewportFit: 'cover'`, where env(safe-area-inset-*) is the safe area.
    private func layoutDocument() {
        // UIKit laid out from inside the document's walk (a box dropped there held the focused field: the keyboard
        // hides): the new viewport once the walk is done, not a changed environment under it (NNDocument.flush)
        if document.syncDepth > 0 { DispatchQueue.main.async { [weak self] in self?.layoutDocument() }; return }
        let insets = view.safeAreaInsets
        let inset = viewport.cover ? UIEdgeInsets.zero : insets
        var env = document.env
        env.deviceKind = NNRuntime.device["kind"] ?? "unknown"
        env.width = Double(view.bounds.width - inset.left - inset.right)
        env.height = Double(view.bounds.height - inset.top - inset.bottom - keyboardCut)
        env.safeArea = viewport.cover ? [insets.top, insets.right, insets.bottom, insets.left].map(Double.init) : [0, 0, 0, 0]
        let shown = keyboardShown
        shownAtLayout = shown
        env.covered = viewport.cover ? Double(min(shown, insets.bottom)) : 0
        env.keyboard = viewport.resizesContent ? 0 : Double(shown) // (resized: nothing of the viewport is covered)
        env.dark = traitCollection.userInterfaceStyle == .dark
        env.osDark = env.dark // (NNDocument.env: `dark` may follow <html>'s theme instead)
        env.reduceMotion = UIAccessibility.isReduceMotionEnabled
        env.contrastMore = UIAccessibility.isDarkerSystemColorsEnabled
        env.reduceTransparency = UIAccessibility.isReduceTransparencyEnabled
        env.scale = Double(NNYoga.scale) // border widths snap to device px (NNStyleResolver.snapWidth)
        env.textSize = traitCollection.preferredContentSizeCategory == .large ? "" : traitCollection.preferredContentSizeCategory.rawValue
        if #available(iOS 26, *) { env.liquidGlass = true }
        guard env.width > 0 else { return }
        // a new viewport (a rotation, a fold, a window resize): the content at the top of the page stays there
        let resized = document.root != nil && document.env.width > 0 && (env.width != document.env.width || env.height != document.env.height)
        let anchor = resized ? scrollAnchor() : nil
        // snap containers (the page, overflow boxes) re-snap to the area they rested on, after the anchoring
        let resnap = resized ? NNScrollSnap.keepResting(in: document.view, page: scrollView, pageStyle: document.root?.style) : nil
        let started = resized ? CACurrentMediaTime() : 0
        document.setVisibleRect(scrollView.bounds)
        let envBefore = document.env
        document.env = env
        if document.env != envBefore || document.needsFlush {
            document.flush()
        }
        if let anchor { restore(anchor) }
        if let resnap { document.view.layoutIfNeeded(); resnap() } // the boxes' new content sizes first (layoutSubviews)
        if resized { // where the page's sticky boxes stick: the new viewport, also when nothing scrolled
            document.visibleRect = CGRect(x: 0, y: viewportTop, width: document.env.width, height: document.env.height)
            NNResizeTimings.relaidOut(self, from: anchor.map { _ in "anchored" } ?? "top", seconds: CACurrentMediaTime() - started)
            // islands: innerWidth, matchMedia, resize (once the keyboard rests, not per frame of a drag: keyboardTracked)
            if !Self.keyboardDragging { NotificationCenter.default.post(name: Self.viewportDidChange, object: self) }
        }
        if NNResizeTimings.isEnabled { NNResizeTimings.viewport(self, rect: view.convert(view.bounds.inset(by: inset), to: nil)) }
        updateStatusStrip()
    }

    /// The anchor of CSS Scroll Anchoring (css-scroll-anchoring-1 §2.2) for a viewport change, as browsers keep the
    /// content in view through a window resize: in document order, the first box entirely in the viewport, descending
    /// into boxes partly in it; fixed and sticky boxes are not candidates and nested scroll containers are not entered.
    /// Its top's distance from the viewport's top. None at the page's top (it stays there).
    private func scrollAnchor() -> (view: NNBoxView, owner: NNElement?, top: CGFloat)? {
        let top = scrollView.contentOffset.y + scrollView.adjustedContentInset.top
        guard top > 0.5 else {
            if NNResizeTimings.isEnabled { NSLog("NNResize: at the top (offset %.1f, inset %.1f)", scrollView.contentOffset.y, scrollView.adjustedContentInset.top) }
            return nil
        }
        let visible = CGRect(x: 0, y: top, width: CGFloat(document.env.width), height: CGFloat(document.env.height))
        func walk(_ v: UIView) -> NNBoxView? {
            for sub in v.subviews where !sub.isHidden {
                if sub is UIScrollView { continue }
                guard let box = sub as? NNBoxView else { if let found = walk(sub) { return found }; continue }
                if let position = box.element?.style?[.position].keyword, position == "fixed" || position == "sticky" { continue }
                let frame = box.convert(box.bounds, to: document.view)
                if frame.height > 0, frame.minY >= visible.minY - 0.5, frame.maxY <= visible.maxY + 0.5 { return box }
                // a box's content can overflow it (a zero-height flex child, a negative margin): only a clipping box
                // out of view is skipped whole
                if box.clipsToBounds, !frame.intersects(visible) { continue }
                if let found = walk(box) { return found }
            }
            return nil
        }
        guard let anchor = walk(document.view) else {
            if NNResizeTimings.isEnabled { NSLog("NNResize: no anchor in %@ (offset %.1f, inset %.1f, content %.1f)", NSCoder.string(for: visible), scrollView.contentOffset.y, scrollView.adjustedContentInset.top, scrollView.contentSize.height) }
            return nil
        }
        return (anchor, anchor.box?.owner, anchor.convert(anchor.bounds, to: document.view).minY - top)
    }

    /// After the new layout: the page scrolls so that the anchor is as far from the viewport's top as before (within the
    /// page's scroll range).
    private func restore(_ anchor: (view: NNBoxView, owner: NNElement?, top: CGFloat)) {
        let frame: CGRect?
        if anchor.view.window != nil, anchor.view.box?.owner === anchor.owner {
            frame = anchor.view.convert(anchor.view.bounds, to: document.view)
        } else {
            frame = anchor.owner.flatMap { document.frames(of: $0).first } // a recycled row's box: its element's
        }
        guard let frame else { return }
        let inset = scrollView.adjustedContentInset
        let maxY = max(-inset.top, scrollView.contentSize.height + inset.bottom - scrollView.bounds.height)
        let y = min(max(frame.minY - anchor.top - inset.top, -inset.top), maxY)
        if abs(scrollView.contentOffset.y - y) > 0.25 { scrollView.contentOffset.y = y }
    }

    /// The status bar's and the home indicator's bands, painted as the page's edges (NNPageBand).
    private lazy var bands = [NNPageBand(document: document, top: true), NNPageBand(document: document, top: false)]

    /// The bands above the page and below it: the bar's height and a screen more (the rubber band). None with
    /// `viewportFit: 'cover'` (the page draws there), none below a page that ends above the viewport's bottom.
    private func placeBands() {
        let insets = viewport.cover ? .zero : view.safeAreaInsets, more = view.bounds.height
        let size = document.contentSize, ends = size.height >= CGFloat(document.env.height) - 0.5
        let frames = [CGRect(x: 0, y: -insets.top - more, width: size.width, height: insets.top > 0 ? insets.top + more : 0),
                      CGRect(x: 0, y: size.height, width: size.width, height: insets.bottom > 0 && ends ? insets.bottom + more : 0)]
        for (b, f) in zip(bands, frames) {
            if b.frame != f { b.frame = f }
            b.isHidden = f.height <= 0
            if f.height > 0 { b.layer.setNeedsDisplay() }
        }
    }

    /// Effective color scheme for status bar theming: `<html>`'s explicit `color-scheme` (`dark`/`light`) overrides OS.
    private var effectiveDark: Bool {
        NNViewport.effectiveDark(rootColorScheme: document.root?.style?[.colorScheme].keyword,
                                 systemDark: traitCollection.userInterfaceStyle == .dark)
    }

    /// Paints the status bar's strip in the route's `themeColor` for the current color scheme (SPEC §10.5), as Safari
    /// does: above the page, which scrolls under it. Not with `viewportFit: 'cover'`: the page draws there itself.
    private func updateStatusStrip() {
        let color = viewport.cover ? nil : viewport.themeColor(dark: effectiveDark)
        let height = view.safeAreaInsets.top
        guard let color, height > 0 else {
            if statusStrip?.isHidden == false { statusStrip?.isHidden = true; (view.window?.rootViewController ?? parent ?? self).setNeedsStatusBarAppearanceUpdate() }
            return
        }
        let strip = statusStrip ?? UIView()
        if statusStrip == nil {
            strip.isUserInteractionEnabled = false
            view.insertSubview(strip, aboveSubview: scrollView)
            statusStrip = strip
        }
        let frame = CGRect(x: 0, y: visualPan, width: view.bounds.width, height: height) // stays under the bar
        if strip.frame != frame { strip.frame = frame }
        let changed = strip.isHidden || strip.backgroundColor != color.uiColor
        strip.isHidden = false
        strip.backgroundColor = color.uiColor
        if changed { (view.window?.rootViewController ?? parent ?? self).setNeedsStatusBarAppearanceUpdate() }
    }

    /// The outgoing page keeps the strip that was visible before the live screen changes routes.
    /// The strip is a sibling of the scroll view, above its edge bands but below fixed content.
    func copyStatusStrip(into page: UIView) {
        guard let strip = statusStrip, !strip.isHidden, let color = strip.backgroundColor else { return }
        let copy = UIView(frame: CGRect(origin: .zero, size: strip.bounds.size))
        copy.backgroundColor = color
        copy.isUserInteractionEnabled = false
        page.addSubview(copy)
    }

    /// The status bar's text follows the strip, else the page's opaque canvas (matching Android's applyBarAppearance):
    /// light on a dark background, dark on a light one.
    public override var preferredStatusBarStyle: UIStatusBarStyle {
        let color: UIColor?
        if let strip = statusStrip, !strip.isHidden, let bg = strip.backgroundColor {
            color = bg
        } else if let bg = document.canvasColor, bg.a > 0 {
            color = bg.uiColor
        } else {
            color = nil
        }
        guard let color else { return .default }
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        if color.getRed(&r, green: &g, blue: &b, alpha: &a) {
            return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 0.5 ? .lightContent : .darkContent
        }
        var white: CGFloat = 0
        color.getWhite(&white, alpha: nil)
        return white < 0.5 ? .lightContent : .darkContent
    }

    /// `--native-scroll-edge` on html/body (SPEC §10.5): iOS 26's scroll edge effect where the page scrolls under the
    /// status bar, `soft` (blurred and faded) or `hard` (an opaque edge); `none` hides it. Unset, hidden too: content
    /// scrolls under the status bar as in Safari (iOS 27 draws a soft effect under the status bar by default, with no
    /// bar on the page: vela-screens-sweep). Older iOS: no effect.
    private func updateScrollEdge() {
        let body = document.root?.children.first { $0.tag == "body" } ?? document.root
        let edge = body?.style?.native["--native-scroll-edge"]
        guard scrollEdge != .some(edge) else { return }
        scrollEdge = edge
        guard #available(iOS 26, *) else { return }
        let on = edge == "soft" || edge == "hard"
        if on { scrollView.topEdgeEffect.style = edge == "hard" ? .hard : .soft }
        // an edge element where the status bar is: the effect takes the shape of a container's labels, images, glass
        // and controls (plain views do not count), so an invisible label spans it
        if on, statusBarEdge == nil {
            let holder = UIView()
            holder.isUserInteractionEnabled = false
            holder.accessibilityElementsHidden = true
            let label = UILabel()
            label.text = " "
            label.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            holder.addSubview(label)
            view.insertSubview(holder, aboveSubview: scrollView)
            let interaction = UIScrollEdgeElementContainerInteraction()
            holder.addInteraction(interaction)
            interaction.scrollView = scrollView
            interaction.edge = .top
            statusBarEdge = holder
            placeLayers()
        }
        statusBarEdge?.isHidden = !on
    }

    /// The edge effect shows only once content has scrolled under the status bar, as under a UIKit bar (Mail, Settings:
    /// nothing at rest): at the page's rest offset what sits there is the page's own top (a header's background,
    /// its padding), which the effect faded into a dark or light band (top-edge-fade-at-rest; a page that never scrolls,
    /// as the chat's flex column, had it for good). Not under a sticky bar extending its background up there either:
    /// the page's bar is the bar.
    private func updateScrollEdgeShown() {
        guard #available(iOS 26, *) else { return }
        let scrolled = scrollView.contentOffset.y + scrollView.adjustedContentInset.top > 0.5
        let shown = scrollEdge.flatMap { $0 }.map { $0 == "soft" || $0 == "hard" } == true && scrolled && !document.positioning.bleedsTop
        if scrollView.topEdgeEffect.isHidden == shown { scrollView.topEdgeEffect.isHidden = !shown }
    }

    /// The keyboard moved: `env(keyboard-inset-height)` follows it (SPEC §10.5), restyled inside the keyboard's animation
    /// so a bar placed with it rides on the keyboard.
    @objc private func keyboardWillChange(_ note: Notification) {
        trackKeyboard()
        Self.lastKeyboard = note
        guard view.window != nil, !holdsKeyboard(during: leavingTransition, returning: false) else {
            NNKeyboardTrace.mark("missed window=\(view.window != nil)")
            missedKeyboard = true; return
        }
        missedKeyboard = false
        keyboardWillChange(note, animated: UIView.inheritedAnimationDuration > 0 && transitionCoordinator?.isInteractive != true)
    }

    // A view controller keeps its keyboard while a transition moves it, as UIKit's do (a view on its keyboard layout
    // guide stays put): the keyboard's notifications wait until the transition ended, then the screen takes the last
    // one. Leaving whole (Go's project popped with the keyboard up), the page keeps the keyboard it covered, which goes
    // with it (sideways on a back swipe) or is under it again when the swipe is cancelled; laid out for the hide UIKit
    // posts as the pop begins, its composer dropped to the bottom under the keyboard still sliding with the page (the
    // user's iPhone). Coming back to a document's view controller (a pop: a link, router.back(), a back swipe), the page
    // has the keyboard it left with from the first frame, while UIKit brings that view controller's field and keyboard
    // back (its notifications ~0.1 s into the pop: the composer was drawn at the bottom first, then jumped). UIKit posts
    // the keyboard without its bar (301 pt), then with it (328): neither moves the page meanwhile. The field it left with
    // is focused again inside the transition's setup (comeBack): UIKit's own restore came a turn later, after the slide
    // had begun on a busy main thread, and UIKit set the slide up again (one frame of the leaving page back in place).
    //.

    /// The keyboard's last notification, whichever screen it reached: the keyboard as it is now (takeKeyboard).
    private static var lastKeyboard: Notification?
    /// This screen missed some of the keyboard's notifications (out of the window, or held): it takes the last one when
    /// it shows again (viewIsAppearing).
    private var missedKeyboard = false
    /// A transition moves this screen and the keyboard's notifications wait for its end: `true` coming back to a
    /// document's view controller (comeBack), `false` leaving whole (leavingTransition).
    private var keyboardHold: Bool?
    /// The keyboard waits (holdsKeyboard): NNKeyboard's inset and pan too.
    var keyboardHeld: Bool { keyboardHold != nil || leavingTransition != nil }

    /// A transition takes this screen away whole: the view controller it is in, or one around it, leaves (a navigation
    /// controller's pop or push: Go's project; a dismissal). Not a sheet presented over it (it stays under the sheet),
    /// nor a document's push or pop: there the screen moves into the view controller that comes and the page that leaves
    /// is NNSegmentTransition's `outgoing`, out of the layout.
    private var leavingTransition: UIViewControllerTransitionCoordinator? {
        guard let c = transitionCoordinator, let from = c.viewController(forKey: .from), !(from is NNDocumentController),
              c.presentationStyle == .none || from.isBeingDismissed else { return nil }
        var vc: UIViewController? = self
        while let cur = vc { if cur === from { return c }; vc = cur.parent }
        return nil
    }

    private func holdsKeyboard(during transition: UIViewControllerTransitionCoordinator?, returning: Bool) -> Bool {
        if keyboardHold != nil { return true }
        guard let transition else { return false }
        keyboardHold = returning
        NNKeyboardTrace.mark("hold returning=\(returning)")
        transition.animate(alongsideTransition: nil) { [weak self] context in
            guard let self else { return }
            self.keyboardHold = nil
            NNKeyboardTrace.mark("hold ends cancelled=\(context.isCancelled)")
            // back in the document's view controller, or back in the one it left (cancelled): the keyboard as it is now
            if returning { self.takeKeyboard() }
            // left whole: the last when it shows again; cancelled, the page is as it was (UIKit posts its keyboard again)
            else if context.isCancelled { self.missedKeyboard = false }
        }
        return true
    }

    /// Laid out for the keyboard's last notification at once (the screen missed it).
    private func takeKeyboard() {
        missedKeyboard = false
        NNKeyboardTrace.mark("take window=\(view.window != nil)")
        guard let note = Self.lastKeyboard, view.window != nil else { return }
        keyboardWillChange(note, animated: false)
        NNKeyboard.shared.settled()
    }

    public override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        if missedKeyboard, keyboardHold == nil { takeKeyboard() }
    }

    public override func willMove(toParent parent: UIViewController?) {
        // the keyboard and its field as the screen leaves a document's view controller, for when a pop brings it back
        // there (comeBack) (addChild calls this with the parent set already: not a leave)
        if let c = self.parent as? NNDocumentController, c !== parent {
            c.keyboard = (keyboardInset, visualPan)
            let field = UIResponder.nnCurrentFirstResponder as? UIView // (in the page that leaves: in `c`, or still here)
            c.field = field.flatMap { $0.isDescendant(of: c.view) || $0.isDescendant(of: view) ? $0 : nil }
        }
        super.willMove(toParent: parent)
    }

    /// A pop brings the screen back into the document's view controller it left (viewWillAppear): it has the keyboard
    /// it had there, and its field is focused again as the transition sets up (in the window then), as UIKit would.
    private func comeBack() {
        guard let c = parent as? NNDocumentController, let k = c.keyboard, let t = transitionCoordinator,
              t.viewController(forKey: .to) === c, keyboardHold == nil else { return }
        NNKeyboardTrace.mark("came back inset=\(k.inset) pan=\(k.pan) from \(keyboardInset)")
        keyboardRest = k.inset
        UIView.performWithoutAnimation {
            if abs(k.inset - keyboardInset) > 0.5 { setKeyboardInset(k.inset) }
            setVisualPan(k.pan)
        }
        _ = holdsKeyboard(during: t, returning: true)
        guard let field = c.field else { return }
        c.field = nil
        t.animate(alongsideTransition: { _ in
            if field.window != nil, !field.isFirstResponder { field.becomeFirstResponder() }
        })
    }

    /// `animated`: UIKit posted the notification inside the keyboard's animation block, as it does when it moves the
    /// keyboard; outside one the keyboard is already where it ends (back from the background: shown at once, though the
    /// notification still says 0.38 s; the composer slid up under it for 0.47 s), so the layout goes there at once too.
    /// Also at once while a finger drives a transition (a back swipe to the page whose field UIKit focuses again): UIKit
    /// scrubs the animations in the transition's views with the finger, while the keyboard, in its own window, moves on
    /// its own (iPhone: the composer rose with the finger and sank back to the bottom on a cancel, the keyboard up).
    private func keyboardWillChange(_ note: Notification, animated: Bool) {
        // the focused field left in the document's walk (its box dropped: NNDocument.flush): handled once that is done
        if document.syncDepth > 0 { DispatchQueue.main.async { [weak self] in self?.keyboardWillChange(note, animated: animated) }; return }
        keyboardDragEnded() // (the finger let go of a dragged keyboard: it animates to its rest from here)
        guard let window = view.window, let screenEnd = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue else { return }
        // where it ends in the window; one that ends beside it (carried off sideways with its view controller) is gone
        var end = window.convert(screenEnd, from: window.screen.coordinateSpace)
        if end.maxX <= window.bounds.minX || end.minX >= window.bounds.maxX { end.origin.y = window.bounds.maxY }
        let inset = keyboardOverlap(top: end.minY)
        defer { keyboardRest = inset }
        let up = window.bounds.maxY - end.minY > Self.accessoryHeight
        if up != keyboardUp { keyboardUp = up; updatePageBounce() }
        guard inset != keyboardInset else { return }
        let duration = animated ? note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0.25 : 0
        let curve = note.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? Int ?? 7
        if viewport.resizesContent { keyboardAnimation = (CACurrentMediaTime() + duration, curve) }
        NNKeyboardTrace.will()
        NNKeyboardTrace.mark("will inset=\(inset) duration=\(duration) curve=\(curve) inBlock=\(UIView.inheritedAnimationDuration)")
        // (the default, the visual viewport's pan: only what env(safe-area-inset-bottom) moves is retimed below)
        let glue = (viewport.resizesContent || viewport.cover) && duration > 0 ? NNKeyboardGlue.keys(view.layer) : nil
        let was = keyboardInset, covered = document.env.covered
        if duration > 0 {
            UIView.animate(withDuration: duration, delay: 0, options: UIView.AnimationOptions(rawValue: UInt(curve) << 16)) {
                self.setKeyboardInset(inset)
            }
        } else { UIView.performWithoutAnimation { setKeyboardInset(inset) } }
        // the cut's edge glued to the keyboard's top (NNKeyboardGlue): it stays while the keyboard is below it
        if let glue {
            // where the keyboard's top starts: the screen's bottom while hidden, else the cut's edge (the notification's
            // begin frame is no use: on an opening keyboard iOS 27's is a zero rect, top 0, which put the composer at
            // its end from the first frame)
            let bottom = view.convert(viewport.cover ? view.bounds : view.bounds.inset(by: view.safeAreaInsets), to: window).maxY
            let k0 = was > 0 ? bottom - was : window.bounds.maxY, k1 = end.minY
            let n = NNKeyboardGlue.retime(view.layer, skip: keyboardTracker.layer, before: glue, k0: k0, k1: k1, e0: bottom - was, e1: bottom - inset, bottom: bottom,
                                           slack: CGFloat(abs(document.env.covered - covered)), panned: !viewport.resizesContent)
            NNKeyboardTrace.mark("glued \(n) k0=\(k0) k1=\(k1) begin=\(String(describing: (note.userInfo?[UIResponder.keyboardFrameBeginUserInfoKey] as? NSValue).map { window.convert($0.cgRectValue, from: window.screen.coordinateSpace).minY }))")
        }
        NNKeyboardTrace.mark("will done")
        NotificationCenter.default.post(name: Self.viewportDidChange, object: self) // islands' visualViewport (env laid out)
    }

    /// A software keyboard is up, as its last notification left it: with a hardware keyboard only the field's accessory
    /// bar shows (68 pt of the screen on an iPhone, 55 on an iPad), which no drag pulls down (updatePageBounce).
    private var keyboardUp = false
    private static let accessoryHeight: CGFloat = 120

    /// How much of the layout viewport (without the keyboard's cut) a keyboard whose top is at `top` (window) covers.
    private func keyboardOverlap(top: CGFloat) -> CGFloat {
        guard let window = view.window else { return 0 }
        let viewport = viewport.cover ? view.bounds : view.bounds.inset(by: view.safeAreaInsets)
        return max(0, view.convert(viewport, to: window).maxY - top) // (the layout viewport's place, unpanned)
    }

    /// What the keyboard covered at its last rest (its notification's end): a drag pulls it down from there and lets it
    /// back up to there at most, so only a keyboard that covers more has come up (setKeyboardInset).
    private var keyboardRest: CGFloat = 0

    /// The keyboard covers `inset` of the viewport now (inside its animation, or a frame of an interactive dismissal):
    /// env(keyboard-inset-height) follows it, a pan shrinks with it, and with `interactive-widget=resizes-content` the
    /// layout viewport ends at it — a scroller that was at its end stays there (the newest message of a chat list
    /// right above the composer, as native chat apps keep it), inside the same animation.
    private func setKeyboardInset(_ inset: CGFloat) {
        let ends = viewport.resizesContent ? scrollersAtEnd() : []
        keyboardInset = inset
        updatePageBounce()
        if viewport.resizesContent { placeLayers() }
        layoutDocument()
        if visualPan > inset { setVisualPan(inset) } // (0 with the keyboard gone: the layout viewport again)
        guard viewport.resizesContent else { return }
        // the boxes' layoutSubviews in this block: their overflow scroll views (a chat list) and offsets move with the
        // keyboard (NNBoxView), and the new content sizes are known for the ends below
        document.view.layoutIfNeeded()
        document.fixedView.layoutIfNeeded()
        for s in ends {
            let end = s.contentSize.height + s.adjustedContentInset.bottom - s.bounds.height
            s.contentOffset.y = max(-s.adjustedContentInset.top, end)
        }
        // a focused field of the page the cut took out of it: only as the keyboard comes up. Not on the frames of a drag
        // (keyboardTracked), nor as the finger lets go of it: the page is where the finger put it (it jumped 330 pt)
        guard inset > keyboardRest + 0.5 else { return }
        keyboardRest = inset
        NNKeyboard.shared.resized(scrollView)
    }

    /// The screen showing `view` (its responder chain), if any.
    static func screen(of view: UIView) -> NNScreenController? {
        var r: UIResponder? = view
        while let cur = r, !(cur is NNScreenController) { r = cur.next }
        return r as? NNScreenController
    }

    /// What is left of the keyboard's resize animation around `view` (`interactive-widget=resizes-content`), with its
    /// curve: a script scroll of an overflow box landing in it (a chat keeping its reply's end above the composer, its
    /// ResizeObserver following the list's new height) moves with the rest of it, as the box's frame does (NNBoxView),
    /// not to the new offset at once (the newest line jumped ~300 pt above the sliding composer: ai-sdk-chat-video fix).
    static func keyboardMove(around view: UIView) -> (duration: TimeInterval, options: UIView.AnimationOptions)? {
        guard let screen = screen(of: view), screen.viewport.resizesContent, let a = screen.keyboardAnimation else { return nil }
        let left = a.end - CACurrentMediaTime()
        return left > 0.02 ? (left, UIView.AnimationOptions(rawValue: UInt(a.curve) << 16)) : nil
    }

    /// The page's scroll view and the vertical scrollers of the page and its fixed layer that show their end now.
    private func scrollersAtEnd() -> [UIScrollView] {
        var found: [UIScrollView] = []
        func atEnd(_ s: UIScrollView) -> Bool {
            let range = s.contentSize.height + s.adjustedContentInset.top + s.adjustedContentInset.bottom - s.bounds.height
            return range > 1 && s.contentOffset.y + s.adjustedContentInset.top >= range - 1
        }
        func walk(_ v: UIView) {
            if let s = v as? NNOverflowScrollView, atEnd(s) { found.append(s) }
            for sub in v.subviews { walk(sub) }
        }
        if atEnd(scrollView) { found.append(scrollView) }
        walk(document.view)
        walk(document.fixedView)
        return found
    }

    /// The keyboard layout guide moved outside a keyboard notification: the keyboard is being dragged (interactive
    /// dismissal, `keyboardDismissMode = .interactive`), so the layout follows it frame by frame.
    private func keyboardTracked() {
        // (inside an animation block the keyboard's notification lays out, with its curve: keyboardWillChange)
        guard view.window != nil, UIView.inheritedAnimationDuration == 0, keyboardInset > 0 || viewport.resizesContent, !keyboardHeld else { return }
        let top = keyboardTracker.convert(CGPoint(x: 0, y: keyboardTracker.bounds.maxY), to: nil).y
        let inset = keyboardOverlap(top: top)
        guard abs(inset - keyboardInset) > 0.5 else { return }
        NNKeyboardTrace.mark("tracked inset=\(inset)")
        // a frame of the drag costs only the layout: islands hear of the new viewport and of the layout (resize,
        // ResizeObserver, IntersectionObserver) once the keyboard rests (its notification at the finger's release, or
        // when the drag stops moving it), as a UIKit view on the keyboard layout guide is laid out per frame and nothing
        // else runs (the composer and the list are moved natively; a chat's own end-pinning script is not needed for it)
        Self.keyboardDragging = true
        UIView.performWithoutAnimation { setKeyboardInset(inset) }
        NNKeyboardTrace.mark("tracked done")
        dragRest?.cancel()
        let rest = DispatchWorkItem { [weak self] in self?.keyboardDragEnded() }
        dragRest = rest
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: rest)
    }

    /// A keyboard drag is over (keyboardTracked): islands get the viewport and the layout it left.
    static private(set) var keyboardDragging = false
    private var dragRest: DispatchWorkItem?
    private func keyboardDragEnded() {
        dragRest?.cancel()
        dragRest = nil
        guard Self.keyboardDragging else { return }
        Self.keyboardDragging = false
        NotificationCenter.default.post(name: Self.viewportDidChange, object: self)
        NotificationCenter.default.post(name: NNDocument.didLayout, object: document)
    }

    /// Virtual lists build the rows scrolled into view in the same frame (everything on screen, also under the bars);
    /// sticky boxes stay inside the safe-area viewport. The virtual update may scroll (anchoring) and re-enter this
    /// callback, so the sticky rect is read after it.
    public func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if scrollView === self.scrollView { clampPageToKeyboard() }
        NNFrameRate.scrolled(scrollView)
        prefetchVisibleLinks()
        document.setVisibleRect(scrollView.bounds)
        let top = viewportTop
        document.visibleRect = CGRect(x: 0, y: top, width: document.env.width, height: document.env.height)
        NNBackdropView.contentScrolled(scrollView) // CSS backdrops drawn from snapshots redraw what scrolled behind them
        NNBoxAnimations.scrolled() // scroll-driven animations follow the offset (DOM/NNAnimations)
        if scrollView === self.scrollView { updateScrollEdgeShown() } // (after the sticky update: bleedsTop)
        NotificationCenter.default.post(name: NNDocument.didLayout, object: document, userInfo: ["scroll": true]) // IntersectionObserver
        if let report = Self.pageScrolled { report(self, false); watchScrollEnd() } // window scroll listeners (web/window.js)
        #if DEBUG
        if top > 8 { warnUnderStatusBar() }
        #endif
    }

    /// The safe area's top edge in the page (the viewport's top: sticky boxes stick to it). Not the adjusted content
    /// inset's: that has UIRefreshControl's band while it refreshes, which scrolls away with the page, so a sticky
    /// header stuck 60 pt below the status bar with the list showing above it, and kept that place after the refresh
    /// until the next scroll (UIKit takes the band back without one on a scrolled page: juno-gap-pull-to-refresh
    /// skeptic-2). At the page's top the spinner shows above a sticky header, which sits in its flow place below it.
    private var viewportTop: CGFloat {
        scrollView.contentOffset.y + scrollView.contentInset.top + (scrollView.contentInsetAdjustmentBehavior == .never ? 0 : scrollView.safeAreaInsets.top)
    }

    public func scrollViewDidChangeAdjustedContentInset(_ scrollView: UIScrollView) {
        guard scrollView === self.scrollView else { return }
        document.visibleRect = CGRect(x: 0, y: viewportTop, width: document.env.width, height: document.env.height)
    }

    /// The page scrolled (`end` false) or came to rest (`end`: no finger on it, no momentum, its offset unchanged for 3
    /// display frames: a scroll animation moves it every frame): the window's scroll and scrollend events
    /// (JS/Web/iOS NNWebPlatformIOS "scroll"). Set only while a page scroll listener exists (the last one removed
    /// clears it: NNWebPlatformIOS.unobserve): nothing runs per scroll otherwise. Counted in frames, not time, so a busy main thread does not end a scroll early. Android:
    /// NNDocument.pageScrollObserver, NNPageScrollView.watchScrollEnd (lockstep).
    static var pageScrolled: ((NNScreenController, Bool) -> Void)?
    private var scrollEndLink: CADisplayLink?
    private var scrollEndAt = CGPoint.zero, scrollEndStill = 0

    private func watchScrollEnd() {
        scrollEndAt = scrollView.contentOffset
        scrollEndStill = 0
        guard scrollEndLink == nil else { return }
        let link = CADisplayLink(target: NNScrollEndTarget(self), selector: #selector(NNScrollEndTarget.tick(_:)))
        link.add(to: .main, forMode: .common)
        scrollEndLink = link
    }

    fileprivate func scrollEndTick() {
        if scrollView.isTracking || scrollView.isDecelerating || scrollView.contentOffset != scrollEndAt {
            scrollEndAt = scrollView.contentOffset
            scrollEndStill = 0
            return
        }
        scrollEndStill += 1
        guard scrollEndStill >= 3 else { return }
        scrollEndLink?.invalidate()
        scrollEndLink = nil
        Self.pageScrolled?(self, true)
    }

    /// CSS scroll snap on the page: the root element's `scroll-snap-type` and the snap areas anywhere in it (full-page
    /// sections), as an overflow box's (NNScrollSnap).
    public func scrollViewWillEndDragging(_ scrollView: UIScrollView, withVelocity velocity: CGPoint, targetContentOffset: UnsafeMutablePointer<CGPoint>) {
        NNScrollSnap.target(page: scrollView, root: document.root?.style, velocity: velocity, &targetContentOffset.pointee)
    }

    #if DEBUG
    private static var warnedUnderStatusBar: Set<String> = []
    /// Content scrolls under the status bar with nothing the app chose there (SPEC §10.5): no `themeColor`, no
    /// `--native-scroll-edge`, not `viewportFit: 'cover'`, and no sticky top bar extending its background into it.
    private func warnUnderStatusBar() {
        guard !viewport.cover, viewport.theme.light == nil, viewport.theme.dark == nil, scrollEdge.flatMap({ $0 }) == nil,
              view.safeAreaInsets.top > 0, !document.positioning.bleedsTop, !Self.warnedUnderStatusBar.contains(route) else { return }
        Self.warnedUnderStatusBar.insert(route)
        NSLog("next-native: %@ scrolls its content under the status bar with nothing there (as in Safari). To choose: themeColor in the route's viewport export (Safari paints the bar), native-edge-soft / native-edge-hard on <html> or <body> (iOS 26's scroll edge effect), or viewportFit: 'cover' with your own top bar.", route)
    }
    #endif

    /// The page bounces only when its content scrolls, as a native screen (Mobile Safari bounces the page always; a
    /// login page that fits stays put; SPEC §10.1), under its pull-to-refresh (updatePullRefresh) or with the keyboard up. `overscroll-behavior-y:
    /// none` on `<html>`, else on `<body>` (apps write Tailwind's `overscroll-none` there; Chrome reads the root only):
    /// no bounce at all (Safari's rubber band off). Android: NNScreen's page `overscroll`.
    private func updatePageBounce() {
        let bounces = Self.pageOverscrollY(document) != "none"
        if scrollView.bounces != bounces { scrollView.bounces = bounces }
        // (with the keyboard up a short page still pans: the keyboard follows the drag down, keyboardDismissMode; not with
        // a hardware keyboard's accessory bar alone: the page moved 219 pt under a pull, a blank band above it)
        let always = bounces && (scrollView.refreshControl != nil || keyboardUp)
        if scrollView.alwaysBounceVertical != always { scrollView.alwaysBounceVertical = always }
    }

    /// The page's `overscroll-behavior-y`: the root's, else the body's when the root's is `auto`.
    static func pageOverscrollY(_ document: NNDocument) -> String {
        let root = document.root?.style?[.overscrollBehaviorY].keyword ?? "auto"
        guard root == "auto", let body = document.root?.children.first(where: { $0.tag == "body" }) else { return root }
        return body.style?[.overscrollBehaviorY].keyword ?? "auto"
    }

    /// Pull-to-refresh (SPEC §10.10): UIKit's own control on the page while an element of it has `--native-refresh:
    /// auto` (NNDocument.refreshOwner), and on each scroll box an owner gives one (NNDocument.refreshTargets: the
    /// box's own UIScrollView, so the spinner shows under the box's top edge); one that is spinning stays until its
    /// refresh ends. `--native-refresh-tint` colours the spinner. Android: NNPullRefresh.
    private func updatePullRefresh() {
        if let owner = document.pullOwner, !document.refreshes(owner.element, detached: true) { return endPullRefresh() }
        let targets = document.refreshTargets
        let page = targets.first { $0.box == nil }?.owner
        if page != nil, scrollView.refreshControl == nil {
            let control = NNRefreshControl()
            control.addTarget(self, action: #selector(pulled), for: .valueChanged)
            scrollView.refreshControl = control
        } else if page == nil, let control = scrollView.refreshControl, !control.isRefreshing {
            scrollView.refreshControl = nil
        }
        updatePageBounce() // (a page too short to scroll still pulls)
        (scrollView.refreshControl as? NNRefreshControl)?.update(page ?? document.pullOwner?.element, in: scrollView, on: self)
        var wanted = Set<ObjectIdentifier>()
        for case let (owner, box?) in targets {
            // (a box without its scroll view yet, or with `overscroll-behavior-y: none`: no bounce, no pull, as the page)
            guard let scroll = box.boxView?.contentHost as? NNOverflowScrollView, box.style?[.overscrollBehaviorY].keyword != "none" else { continue }
            wanted.insert(ObjectIdentifier(scroll))
            let control = scroll.refreshControl as? NNRefreshControl ?? {
                let c = NNRefreshControl()
                c.addTarget(self, action: #selector(boxPulled(_:)), for: .valueChanged)
                scroll.refreshControl = c
                scroll.alwaysBounceVertical = true // (a list too short to scroll pulls too, as the page)
                boxControls.add(scroll)
                return c
            }()
            control.owner = owner
            control.update(owner, in: scroll, on: self)
        }
        for scroll in boxControls.allObjects where !wanted.contains(ObjectIdentifier(scroll)) {
            // a spinning one stays while a re-render parks its owner (refreshes(detached:)); one whose owner went ends
            if let c = scroll.refreshControl as? NNRefreshControl, c.isRefreshing, document.refreshes(c.owner, detached: true) { continue }
            scroll.refreshControl?.endRefreshing()
            scroll.refreshControl = nil
            boxControls.remove(scroll)
            if let s = (scroll.superview as? NNBoxView)?.style { NNBoxView.bounce(scroll, s) }
        }
    }
    /// Box scroll views given a control (updatePullRefresh).
    private let boxControls = NSHashTable<UIScrollView>.weakObjects()

    /// The user pulled: the owner's `onRefresh` (next-native/refresh's PullToRefresh ends the spinner when its promise
    /// settles: formOp "refreshed"), else the route's refresh (router.refresh(): until its answer shows).
    @objc func pulled() {
        NNEventLoop.afterEvent { [weak self] in // (out of UIKit's touch delivery, as JS handlers run: NNEventLoop)
            guard let self else { return }
            if let owner = document.refreshOwner, document(document, dispatch: "refresh", to: owner, payload: [:]).contains(.handled) {
                document.pullOwner = NNWeakElement(element: owner)
                return
            }
            guard let refresh = NNIslandsRuntime.shared.onRefresh else { return endPullRefresh() }
            refresh(self) { [weak self] in self?.endPullRefresh() }
        }
    }

    /// A box's control was pulled: as `pulled`, its own owner's `onRefresh` or the route's refresh.
    @objc func boxPulled(_ control: NNRefreshControl) {
        NNEventLoop.afterEvent { [weak self, weak control] in
            guard let self, let control else { return }
            if let owner = control.owner, document(document, dispatch: "refresh", to: owner, payload: [:]).contains(.handled) { return }
            guard let refresh = NNIslandsRuntime.shared.onRefresh else { return control.endRefreshing() }
            refresh(self) { [weak control] in control?.endRefreshing() }
        }
    }

    func endPullRefresh() {
        document.pullOwner = nil
        scrollView.refreshControl?.endRefreshing()
        updatePullRefresh()
    }

    /// formOp "refreshed" (the handler of the element `id` settled): the box control it owns ends, else the page's.
    func endPullRefresh(owner id: Int) {
        let box = boxControls.allObjects.lazy.compactMap { $0.refreshControl as? NNRefreshControl }.first { $0.owner?.id == id }
        if let box { box.endRefreshing(); updatePullRefresh() } else { endPullRefresh() }
    }

    /// With `interactive-widget=resizes-content` and the keyboard up, the page stays within its scroll range: a drag the
    /// page takes (a list at its top chains to it, a chat too short to scroll) still pans it, so the keyboard follows the
    /// finger, but no rubber band moves the composer off the keyboard (it slid 106 pt under the resting keyboard, then
    /// jumped back when the keyboard followed: chat-keyboard-polish skeptic). (`bounces = false` instead stopped the
    /// keyboard following a drag on a page that cannot scroll.)
    private func clampPageToKeyboard() {
        guard viewport.resizesContent, keyboardInset > 0 else { return }
        let top = -scrollView.adjustedContentInset.top
        let end = max(top, scrollView.contentSize.height + scrollView.adjustedContentInset.bottom - scrollView.bounds.height)
        let y = min(max(scrollView.contentOffset.y, top), end)
        if abs(y - scrollView.contentOffset.y) > 0.01 { scrollView.contentOffset.y = y }
    }

    // MARK: NNDocumentDelegate

    private var pendingPatchMounts = 0

    private func updatePageSize() {
        var size = document.contentSize
        if !viewport.cover, NNPageBand.fits(document, inset: view.safeAreaInsets.bottom) { size.height = CGFloat(document.env.height) }
        if pendingPatchMounts > 0, size.height + scrollView.adjustedContentInset.bottom < scrollView.bounds.maxY { return }
        if scrollView.contentSize != size { scrollView.contentSize = size; NNBoxAnimations.scrolled() } // (the range)
    }

    public func documentDidLayout(_ document: NNDocument) {
        updatePageSize()
        placeBands()
        if let root = document.root?.style { NNScrollSnap.configure(scrollView, root) } // the page snaps (scroll-snap-type on html)
        let oldBg = view.backgroundColor
        let newBg = document.canvasColor.flatMap { $0.a > 0 ? $0.uiColor : nil } ?? document.defaultCanvas // (a transparent body's: the UA's)
        view.backgroundColor = newBg
        updateStatusStrip()
        if oldBg != newBg { (view.window?.rootViewController ?? parent ?? self).setNeedsStatusBarAppearanceUpdate() }
        if scrollView.showsVerticalScrollIndicator == document.hidesPageScrollbar { scrollView.showsVerticalScrollIndicator = !document.hidesPageScrollbar }
        updatePullRefresh() // (and updatePageBounce)
        updateScrollEdge()
        updateScrollEdgeShown()
        if document.root != nil {
            onLayout?(self)
            prefetchVisibleLinks()
        }
    }

    public func document(_ document: NNDocument, dispatch event: String, to element: NNElement, payload: [String: Any]) -> NNEventResult {
        var result = islandHost?.screen(self, dispatch: event, to: element, payload: payload) ?? []
        // A server-rendered host element has no island listener. A zero-argument
        // Server Action can run directly, without serializing the click event.
        if event == "click", element.id < 0, let reference = NNServerReference(element.props["onClick"]),
           let request = reference.clickRequest {
            MainActor.assumeIsolated { NNServerActions.click(request) }
            result.insert(.handled)
        }
        return result
    }

    public func document(_ document: NNDocument, navigate path: String, from link: NNElement) {
        navigator?.screen(self, navigate: path, from: link)
    }

    public func document(_ document: NNDocument, prefetch path: String, from link: NNElement) {
        navigator?.screen(self, prefetch: path, mode: Self.prefetchMode(link), pressed: true)
    }

    // MARK: Links in view

    /// next/link elements (server-rendered, or rendered by an island's next/link: `$nnLink`) with their `prefetch` prop.
    private static func prefetchMode(_ link: NNElement) -> NNLinkPrefetch { NNLinkPrefetch(link.props["prefetch"]) }

    private var linkScanScheduled = false
    /// The tree, its content, content size and scroll position the last scan saw: a restyle (a press) does not scan
    /// again; a link an island adds where text was (same size) does (Android re-collects after every content change).
    private var lastLinkScan: (root: ObjectIdentifier, mutations: Int, size: CGSize, bounds: CGRect)?

    /// Reports the links within 200 pt of the viewport to the navigator (next/link prefetches a link when it enters the
    /// viewport, with the same margin), at most every 100 ms while the page's content changes or it scrolls. `force`:
    /// also when nothing moved (the page appears again, the prefetch cache was cleared). A page whose own content is
    /// still streaming waits for it (its prefetches would compete with the navigation's response), and one whose client
    /// components have not mounted for their first render (next/link observes a link once it hydrated: what the launch's
    /// static first frame shows and the mounted page moves out of view is never asked for).
    public func prefetchVisibleLinks(force: Bool = false) {
        if force { lastLinkScan = nil }
        guard navigator?.prefetchesLinks == true, !linkScanScheduled, document.root != nil, payload?.isComplete != false else { return }
        linkScanScheduled = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in self?.scanLinksNow() }
    }

    /// The scheduled link scan, now: a viewport prefetch about to send its next request runs it first, so a link that
    /// left the viewport since cancels it (Next checks the task before each request).
    func scanLinksNow() {
        guard linkScanScheduled else { return }
        linkScanScheduled = false
        guard viewIfLoaded?.window != nil, let root = document.root, !NNIslandsRuntime.shared.mountsPending(self) else { return }
        let scan = (root: ObjectIdentifier(root), mutations: document.mutations, size: document.contentSize, bounds: scrollView.bounds)
        if let last = lastLinkScan, last.root == scan.root, last.mutations == scan.mutations, last.size == scan.size, last.bounds == scan.bounds { return }
        lastLinkScan = scan
        let signpost = NNSignposts.poi.beginInterval("linkScan")
        defer { NNSignposts.poi.endInterval("linkScan", signpost) }
        let area = scrollView.bounds.insetBy(dx: -200, dy: -200)
        var inView = Set<String>()
        document.eachLink { el in // (next/form's form too: Next's Form prefetches its action's route)
            guard let href = el.tag == "a" ? el.href : el.props["action"]?.string, URL(string: href)?.scheme == nil else { return }
            let mode = Self.prefetchMode(el)
            guard mode != .off else { return }
            if document.linkFrames(of: el).contains(where: { $0.intersects(area) }) {
                inView.insert(href)
                navigator?.screen(self, prefetch: href, mode: mode, pressed: false)
            }
        }
        navigator?.screen(self, linksInView: inView)
    }

    public override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        keyboardRest = keyboardInset // (the keyboard may have come or gone while another screen covered this one)
        prefetchVisibleLinks(force: true)
        // key commands: becoming first responder sets up the hardware keyboard's input (~17 ms on an iPad Pro 11
        // simulator), so a launch does it after its first frame
        if NNPointer.isAvailable {
            NNAppShell.afterFirstFrame { [weak self] in
                guard let self, self.view.window != nil, !self.isFirstResponder, UIResponder.nnCurrentFirstResponder == nil else { return }
                self.becomeFirstResponder()
            }
        }
    }

    // MARK: Hardware keyboard (iPads:)

    /// The screen takes key commands while no field has the keyboard (an iPad's; elsewhere once something has focus):
    /// Escape closes the topmost open overlay; Tab / Shift-Tab move focus in Chrome's order, also out of a field
    /// (DOM/NNFocus); Return and Space activate the focused element. Fields keep their other keys (typing, Return);
    /// the page's scroll view scrolls with the arrow, space and page keys while nothing else has focus.
    public override var canBecomeFirstResponder: Bool { NNFocusKeys.isAvailable(document) }

    public override var keyCommands: [UIKeyCommand]? {
        guard NNFocusKeys.isAvailable(document) else { return nil }
        return [UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(escapePressed))]
            + NNFocusKeys.commands(document, tab: #selector(tabPressed(_:)), key: #selector(keyPressed(_:)))
    }

    public override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if !NNFocusKeys.pressed(presses, document) { super.pressesBegan(presses, with: event) }
    }

    @objc private func escapePressed() { if !document.topLayer.closeRequest() { _ = document.overlays.escape() } }
    @objc private func tabPressed(_ c: UIKeyCommand) { NNFocus.move(document, forward: !c.modifierFlags.contains(.shift)) }
    @objc private func keyPressed(_ c: UIKeyCommand) { _ = NNFocus.key(NNFocus.keyName(c.input), shift: c.modifierFlags.contains(.shift), in: document) }

    /// Focus on an element that is not a field: the screen takes the hardware keyboard's keys (a field loses it).
    func takeKeyboardFocus() {
        guard NNFocusKeys.isAvailable(document), !isFirstResponder else { return }
        becomeFirstResponder()
    }

    static func of(_ document: NNDocument) -> NNScreenController? { document.delegate as? NNScreenController }

    public func document(_ document: NNDocument, open url: URL) -> Bool {
        navigator?.screen(self, open: url) ?? false
    }

    /// Scroll anchoring: rows above the visible ones were measured and changed height.
    public func document(_ document: NNDocument, scrollBy dy: CGFloat) {
        scrollView.contentOffset.y += dy
    }
}

#if !NN_STRIP_DIAGNOSTICS
/// `-NNResizeTimings YES`: one log line per viewport change of a screen (a rotation, a fold, a window resize): the
/// relayout (restyle, layout and views, synchronous) and when the next frame was on screen, and whether the page kept
/// an anchor: `NNResize 382x644 -> 867x635: layout 9.1 ms, frame +16.4 ms (anchored)`.
@MainActor
enum NNResizeTimings {
    static let isEnabled = UserDefaults.standard.bool(forKey: "NNResizeTimings")
    private static var last: [ObjectIdentifier: CGSize] = [:]

    private static var lastViewport: [ObjectIdentifier: String] = [:]

    /// The CSS viewport's rect in the window and env(safe-area-inset-*), when they change (web references are taken at
    /// the same viewport:): `NNViewport {x, y, w, h} safe [t, r, b, l] cover 0|1`.
    static func viewport(_ screen: NNScreenController, rect: CGRect) {
        let e = screen.document.env
        let line = String(format: "NNViewport %.1f %.1f %.1f %.1f safe %.1f %.1f %.1f %.1f cover %d", rect.minX, rect.minY, rect.width, rect.height,
                          e.safeArea[0], e.safeArea[1], e.safeArea[2], e.safeArea[3], screen.viewport.cover ? 1 : 0)
        guard lastViewport[ObjectIdentifier(screen)] != line else { return }
        lastViewport[ObjectIdentifier(screen)] = line
        NSLog("%@ %@", line, screen.route)
    }

    static func relaidOut(_ screen: NNScreenController, from anchor: String, seconds: CFTimeInterval) {
        guard isEnabled else { return }
        let size = CGSize(width: screen.document.env.width, height: screen.document.env.height)
        let key = ObjectIdentifier(screen)
        let old = last[key] ?? .zero
        last[key] = size
        let start = CACurrentMediaTime() - seconds
        let link = NNResizeFrameLink { presented, frames, hitches, longest in
            NSLog("NNResize %.0fx%.0f -> %.0fx%.0f: layout %.1f ms, frame +%.1f ms (%@); 1 s after: %d frames, %d hitches, longest %.1f ms",
                  old.width, old.height, size.width, size.height, seconds * 1000, (presented - start) * 1000, anchor, frames, hitches, longest * 1000)
        }
        link.start()
    }
}

/// The target timestamp of the first frame after now (the frame that shows the new layout), then the frames of the
/// next second: how many, how many came late (an interval over 1.5 of the display's frame duration: dropped frames),
/// the longest interval.
private final class NNResizeFrameLink: NSObject {
    private var link: CADisplayLink?
    private let done: (CFTimeInterval, Int, Int, CFTimeInterval) -> Void
    private var keep: NNResizeFrameLink?
    private var first: CFTimeInterval = 0, last: CFTimeInterval = 0, frames = 0, hitches = 0, longest: CFTimeInterval = 0

    init(_ done: @escaping (CFTimeInterval, Int, Int, CFTimeInterval) -> Void) { self.done = done }

    func start() {
        keep = self
        link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link?.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link?.add(to: .main, forMode: .common)
    }

    @objc private func tick(_ link: CADisplayLink) {
        if first == 0 { first = link.targetTimestamp; last = link.timestamp; return }
        let interval = link.timestamp - last, nominal = link.targetTimestamp - link.timestamp
        if interval > max(nominal, 1.0 / 120) * 1.5 { hitches += 1 }
        longest = max(longest, interval)
        last = link.timestamp
        frames += 1
        guard link.timestamp - first >= 1 else { return }
        link.invalidate()
        done(first, frames, hitches, longest)
        keep = nil
    }
}
#else
// NN_STRIP_DIAGNOSTICS (plain release builds, build-direct.sh): no resize log, the call sites stay
@MainActor
enum NNResizeTimings {
    static var isEnabled: Bool { false }
    static func viewport(_ screen: NNScreenController, rect: CGRect) {}
    static func relaidOut(_ screen: NNScreenController, from anchor: String, seconds: CFTimeInterval) {}
}
#endif

/// The page's scroll view (the root scroller). On the web a pan that starts on a `position: fixed` box (a header, a
/// bottom tab bar, a floating button, a raised sticky box) scrolls the nearest scroll container in its chain that can
/// scroll that way, else the page; the fixed layer is a sibling above this view, so its touches never reached it. Its
/// pan recognizer therefore sits on the screen's view (viewDidLoad), an ancestor of both layers: UIKit gives every touch
/// under it to the recognizer, and the deeper recognizers still win as they do inside the page (a fixed box's own
/// `overflow: auto` content and a horizontal tab strip scroll themselves, a range input, a slider or a native island
/// takes its drag), taps keep working (the pan cancels a press only once it scrolls, as on the page). The scroll view's
/// own recognizers (touch delay, zoom) stay on it. Not on views of the screen that are neither layer (the error
/// message, the status strip), and not on the fixed layer while a modal dialog is open (the page is inert).
final class NNPageScrollView: UIScrollView {
    weak var fixedLayer: NNDocumentView?
    weak var page: NNDocumentView?

    // Below short content the scroll view receives the touch. Use the same rule as NNDocumentView.touchesBegan
    // to forward outside presses and exits from the last tap target. Android: NNInput.
    private var forwards: Bool {
        guard let page else { return false }
        return page.document?.pressedBelowContent != nil
    }
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        if forwards { page?.touchesBegan(touches, with: event) } else { super.touchesBegan(touches, with: event) }
    }
    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        if forwards { page?.touchesMoved(touches, with: event) } else { super.touchesMoved(touches, with: event) }
    }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        if forwards { page?.touchesEnded(touches, with: event) } else { super.touchesEnded(touches, with: event) }
    }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        page?.touchesCancelled(touches, with: event) // (it ignores touches it does not track)
        super.touchesCancelled(touches, with: event)
    }

    // A touch on an element with a touchmove listener that may cancel it (or with such a listener on the document)
    // reaches the page at once, without this view's touch delay, so its first move is asked before the pan begins
    // (NNDocumentView.keepsTouch), as Chrome waits for it: a canvas or a swipe deck stroked without a rest keeps the page
    // still. Pointerdown and touchstart listeners get the event early too, with the press
    // look deferred separately until the page decides whether to scroll.
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        if event?.type == .touches, let hit { NNDocumentView.delayTouches(of: self, on: hit) }
        return hit
    }

    override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        guard g === panGestureRecognizer, let host = g.view, host !== self else { return super.gestureRecognizerShouldBegin(g) }
        // where the finger went down: the pan begins once it moved past the slop
        let p = panGestureRecognizer.location(in: host), t = panGestureRecognizer.translation(in: host)
        let start = CGPoint(x: p.x - t.x, y: p.y - t.y)
        guard scrollsPage(from: start, in: host) else { return false }
        // a box under the finger that can take the pan, or keeps it at its edge (overscroll-behavior), does (NNScrollLatch);
        // none does where the touch's touch-action does not let it start (NNTouchAction)
        if let d = NNScrollLatch.direction(panGestureRecognizer, in: host), let target = host.hitTest(start, with: nil) {
            let hit = NNWebOverlayHost.panOrigin(target, at: start, in: host)
            if !NNTouchAction.lets(hit, d) || NNScrollLatch.taker(from: hit, vertical: d.vertical, dir: d.dir) != nil { return false }
        }
        return super.gestureRecognizerShouldBegin(g)
    }

    /// The user cannot pan the page: an island holds a scroll lock (`document.body.style.overflow = "hidden"`:
    /// NNDocument.scrollLocked), or the viewport's overflow is hidden or clip (a stylesheet's, a class's, an attribute
    /// rule's: NNDocument.pageLocked). Scripts still scroll it.
    var userLocked: Bool { NNDocument.scrollLocked || fixedLayer?.document?.pageLocked == true }

    /// Whether a pan from `point` (in `host`, the view the pan recognizer is on) may scroll the page: it starts in the
    /// page or on a box of the fixed layer (not inside one covering the viewport: inViewportCover), no modal dialog makes
    /// the page inert, and the page is not locked
    /// (`userLocked`; a fixed overlay's own scroller that fits its content does not begin either, so in a locked modal
    /// nothing scrolls, as in Chrome). A box's scroller at its edge leaves a new pan to the page when its
    /// `overscroll-behavior` is auto (NNOverflowScrollView).
    func scrollsPage(from point: CGPoint, in host: UIView) -> Bool {
        guard !userLocked, let hit = host.hitTest(point, with: nil) else { return false }
        if let fixed = fixedLayer, hit.isDescendant(of: fixed) { return scrollsPage(fromFixed: hit) }
        return hit.isDescendant(of: self)
    }

    /// Whether a pan from `hit`, a view of the fixed layer, may scroll the page: not locked, no modal dialog, not in a
    /// viewport cover. NNScrollLatch.taker asks it for a fixed box at its edge (Safari's rule there too).
    func scrollsPage(fromFixed hit: UIView) -> Bool {
        guard !userLocked, let fixed = fixedLayer, hit.isDescendant(of: fixed) else { return false }
        return fixed.document?.topLayer.hasModal != true && !Self.inViewportCover(hit, fixed)
    }

    /// Whether `hit` is in a fixed box that keeps the page under it still: one that takes hits itself and covers the whole
    /// viewport (`fixed inset-0`: an app-drawn modal sheet's backdrop, a full-screen overlay) is in the fixed box the touch
    /// is in, the hit or under it (a cover above would have taken the touch): a pan from a sheet's panel over its scrim, or
    /// from the scrim, never scrolls the page under it, as nothing a native modal covers moves (Chrome scrolls the document
    /// unless the app locks it). A `pointer-events: none` (or `visibility: hidden`) layer is no cover: Tailwind UI's
    /// notification region (`pointer-events-none fixed inset-0` around a `pointer-events-auto` card, no scrim) hands the
    /// card's pans to the page, as a fixed header, tab bar or button does. Android: NNScrollLatch.inViewportCover.
    static func inViewportCover(_ hit: UIView, _ fixed: UIView) -> Bool {
        var top: UIView? = hit // the fixed box (a child of a fixed root: the document's or the top layer's)
        while let t = top, let p = t.superview, p !== fixed, p.superview !== fixed { top = p }
        guard let top, top !== fixed, top.superview !== fixed else { return false }
        let bounds = fixed.bounds
        func covers(_ v: UIView) -> Bool {
            if let b = v as? NNBoxView, let e = b.element, !b.visibilityHidesOwn, e.style?[.pointerEvents].keyword != "none" {
                let r = v.convert(v.bounds, to: fixed)
                if r.minX <= bounds.minX + 0.5, r.minY <= bounds.minY + 0.5, r.maxX >= bounds.maxX - 0.5, r.maxY >= bounds.maxY - 0.5 { return true }
            }
            return v.subviews.contains { !$0.isHidden && $0.isUserInteractionEnabled && covers($0) }
        }
        return covers(top)
    }
}

/// The page's scrollend watch (NNScreenController.watchScrollEnd): a display link target that does not keep the screen alive.
private final class NNScrollEndTarget: NSObject {
    weak var screen: NNScreenController?
    init(_ screen: NNScreenController) { self.screen = screen }
    @objc func tick(_ link: CADisplayLink) {
        guard let screen else { return link.invalidate() }
        MainActor.assumeIsolated { screen.scrollEndTick() }
    }
}

/// NNScreenController's keyboard tracker: a hidden view from the screen's top to the keyboard layout guide's top, which
/// UIKit moves with the keyboard frame by frame, also while it is dragged down interactively.
final class NNKeyboardTracker: UIView {
    var onResize: (() -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isHidden = true
        isUserInteractionEnabled = false
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        onResize?()
    }
}

extension NNDocument {
    /// Client rects and pointer events use the same safe area as layoutDocument.
    /// The screen may have extra insets from iPad window controls or a parent bar.
    @MainActor var clientInset: UIEdgeInsets {
        guard let screen = NNScreenController.of(self) else { return view.window?.safeAreaInsets ?? .zero }
        if screen.viewport.cover { return .zero }
        return screen.viewIfLoaded?.safeAreaInsets ?? view.window?.safeAreaInsets ?? .zero
    }
}

/// UIKit's refresh control with the element a box's pull runs `onRefresh` on, and its `--native-refresh-tint`
/// (NNScreenController.updatePullRefresh).
final class NNRefreshControl: UIRefreshControl {
    weak var owner: NNElement?
    private var tintText: String?

    func update(_ owner: NNElement?, in scroll: UIScrollView, on screen: NNScreenController) {
        tint(owner, screen.document.env)
        // Cover leaves UIKit no top inset. Move only the artwork, preserving the pull threshold and refresh band.
        // A spacer above a box already clears part or all of the safe area. Sheets have their own top edge.
        var top: CGFloat = 0
        if screen.viewport.cover, scroll.isDescendant(of: screen.view) {
            let y = scroll.convert(scroll.bounds.origin, to: screen.view).y
            top = max(0, screen.view.safeAreaInsets.top - max(0, y))
        }
        guard layer.sublayerTransform.m42 != top else { return }
        layer.sublayerTransform = CATransform3DMakeTranslation(0, top, 0)
        layer.zPosition = top > 0 ? 1 : 0 // above opaque edge-to-edge content
    }

    /// The owner's `--native-refresh-tint` (a CSS colour; light-dark() by the owner's color scheme; `transparent` hides
    /// the spinner, for an app that draws its own row); none: the system's.
    private func tint(_ owner: NNElement?, _ env: NNStyleEnv) {
        guard let s = owner?.style else { return }
        let text = s.native[NNNativeStyle.refreshTint].map { NNCSSText.lightDark($0, dark: NNStyleResolver.usesDark(s, env: env)) }
        guard text != tintText else { return }
        tintText = text
        tintColor = text.flatMap { NNColor(css: $0) }?.uiColor
    }
}

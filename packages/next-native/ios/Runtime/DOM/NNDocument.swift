// The native DOM of one screen: element ids, mutations (the operations of the islands op stream,
//), and the flush pipeline: style resolution → layout boxes → Yoga → view frames.

import UIKit
import os
import yoga

public struct NNEventResult: OptionSet {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let handled = NNEventResult(rawValue: 1)
    public static let stopPropagation = NNEventResult(rawValue: 2)
    public static let preventDefault = NNEventResult(rawValue: 4)
}

public protocol NNDocumentDelegate: AnyObject {
    /// Called for the target and then each ancestor (bubbling) until a result contains `.stopPropagation`.
    func document(_ document: NNDocument, dispatch event: String, to element: NNElement, payload: [String: Any]) -> NNEventResult
    /// Default action of an `a` with an in-app href (next/link or a root-relative path).
    func document(_ document: NNDocument, navigate path: String, from link: NNElement)
    /// A press began on `link`, an `a` with an in-app href: what it opens can be prepared before the tap ends.
    func document(_ document: NNDocument, prefetch path: String, from link: NNElement)
    /// Default action of an `a` with an external href; return false to let the document open it with UIApplication.
    func document(_ document: NNDocument, open url: URL) -> Bool
    func documentDidLayout(_ document: NNDocument)
    /// Rows of a virtual list above the visible ones changed height: scroll by `dy` to keep the content in place.
    func document(_ document: NNDocument, scrollBy dy: CGFloat)
}

public extension NNDocumentDelegate {
    func document(_ document: NNDocument, dispatch event: String, to element: NNElement, payload: [String: Any]) -> NNEventResult { [] }
    func document(_ document: NNDocument, navigate path: String, from link: NNElement) {}
    func document(_ document: NNDocument, prefetch path: String, from link: NNElement) {}
    func document(_ document: NNDocument, open url: URL) -> Bool { false }
    func documentDidLayout(_ document: NNDocument) {}
    func document(_ document: NNDocument, scrollBy dy: CGFloat) {}
}

/// A native view hosted in an element's box that follows the element (form controls, web islands).
protocol NNHostedElementView: UIView {
    /// The element's style or props may have changed (called on every flush of its box).
    func update(style: NNComputedStyle)
}

public final class NNDocument {
    #if NN_EXPERIMENTAL_JS_WORKER
    @MainActor weak var pendingRelease: NNWorkerRelease?
    #endif
    public private(set) var styles: NNStyleTable { didSet { usesCounters = usesCounters || styles.usesCounters } }
    public private(set) var fonts: NNFonts
    /// The document evaluates CSS counters (NNCounters): its style table or an inline style uses them.
    var usesCounters: Bool
    /// An element is an inline list item (`display: inline list-item`): text contexts draw inline markers.
    var usesInlineListItems = false
    /// Equal computed styles of a style pass: one storage (Style/NNSharedStyles); nil outside the document's pass: a
    /// virtual list's rows styled as they scroll in (syncRow) are not looked up (their memory is bounded by the list's
    /// window; the lookup's hash cost +3 % of a scroll's instructions).
    var sharedStyles: NNSharedStyles?
    /// Generated content uses quotes: their depth is counted across the document (updateQuotes).
    var usesQuotes = false
    /// Maps `src`/`href` values to loadable URLs (bundle `public/`, `file://`, server origin).
    public var resolveAsset: (String) -> URL? = { URL(string: $0) }
    /// next.config `images` (the bundle's manifest): next/image's srcset and optimizer URLs (NNImageSource).
    public var images: NNImageConfig?
    public weak var delegate: NNDocumentDelegate?
    /// Hosts the root box view and turns touches into pressed states and clicks.
    public let view = NNDocumentView()
    /// `position: fixed` boxes, laid out against the viewport: the screen keeps this layer above its scroll view.
    public let fixedView = NNDocumentView(passesThroughEmptyAreas: true)
    /// The top layer's host while a modal dialog is open: the screen puts it over the whole window, the layer's root at
    /// the viewport (NNScreenController.placeTopLayer); else the root is in `fixedView`, above the fixed boxes.
    public let modalView = NNDocumentView(passesThroughEmptyAreas: true)
    /// Space below the viewport (the home indicator area) that fixed bottom bars extend their background into.
    public var fixedBleed: CGFloat = 0

    // next-native/tab-bar (SPEC §10.0 item 5; Navigation/NNTabBar.swift)
    private struct WeakElement { weak var element: NNElement? }
    /// Elements created as a TabBar.Root (`data-nn-primitive="tab-bar"`): the router looks for the one in the tree.
    private var tabBarRootRefs: [WeakElement] = []
    var tabBarRoots: [NNElement] {
        tabBarRootRefs.removeAll { $0.element == nil }
        return tabBarRootRefs.compactMap(\.element)
    }
    /// Whether the tab `href` (with its `match` prefixes) is the current one of a bar whose tabs are `tabs` (in order):
    /// asked when native renders a TabBar.Tab, so its `aria-current` is right in the first frame (the router changes it on
    /// later navigations).
    public var isCurrentTab: ((_ href: String, _ match: [String]?, _ tabs: [(href: String, match: [String]?)]) -> Bool)?
    /// Whether a TabBar.Root with `native-tabbar` gives way to the system tab bar: it is hidden from its creation (the
    /// router shows the system bar). `-NNSystemTabBar NO` keeps the app's markup (measurements of both looks).
    public var systemTabBars = UserDefaults.standard.object(forKey: "NNSystemTabBar") == nil || UserDefaults.standard.bool(forKey: "NNSystemTabBar")
    /// Bumped by every change of the tree or of its content (the router re-reads the tab bar only after one).
    public private(set) var mutations = 0
    /// Bumped by every environment change that restyles (the appearance, the viewport, accessibility settings) and by an
    /// island's theme on <html> (setRootTheme): styles change without a mutation (the router syncs the system tab bar's
    /// tint again after one).
    public private(set) var restyles = 0
    /// The status bar area above the viewport, which a sticky `top: 0` bar at the top extends its background into.
    public var stickyBleed: CGFloat = 0
    /// The visible part of the document in `view` coordinates (sticky boxes stay inside it).
    public var visibleRect: CGRect = .zero { didSet { if visibleRect != oldValue { updateSticky(); overlays.reposition(); anchorsScrolled() } } }
    public private(set) var root: NNElement?
    /// Size of the laid-out content (the root box and everything overflowing it).
    public private(set) var contentSize: CGSize = .zero
    /// Conditions (dark, viewport size…) styles are resolved against; changing it re-resolves what depends on it.
    /// With dark mode themed on <html> (StyleTable.darkRoot) the scheme is <html>'s class or attribute, as a theme shim
    /// set it or the page's own <html> has it (`rootIsDark`), whatever the screen says.
    public var env: NNStyleEnv {
        didSet {
            guard !darkScoped, pageArea == nil else { return } // a scope while styles resolve (resolveStyles): no invalidation
            if let theme = styles.darkRoot { env.dark = rootIsDark(theme) }
            if env != oldValue { invalidate(changed: oldValue) }
        }
    }

    private var elements: [Int: NNElement] = [:]
    private var hostedViews: [ObjectIdentifier: UIView] = [:]
    // The JS runtime and NNFormsBridge.lookup address nodes across all pages in a stack.
    private static let nextNativeId = OSAllocatedUnfairLock(initialState: -1)
    private var flushScheduled = false
    /// An islands commit applied but not laid out yet (a mount batch lays out once at its end: NNIslandsRuntime).
    var commitPending = false
    private var readingLayout = false
    private var textVisibilityPending = false

    // A JS read needs final frames immediately. Culling backing stores and
    // prefetching offscreen text only need the last viewport before paint.
    private func finishTextVisibility() {
        guard textVisibilityPending else { return }
        textVisibilityPending = false
        updateTextVisibility(force: true)
    }

    // A synchronous geometry read may have laid out the final commit of this frame.
    private weak var measuredFrame: NNBox?
    func invalidateMeasuredFrame() { measuredFrame = nil }
    private(set) var flushDepth = 0
    /// The boxes' walk (sync → syncItems → sync…) is in progress: a flush asked for now runs after it (flush).
    private(set) var syncDepth = 0
    #if DEBUG
    private static var reportedClasses: Set<String> = []
    /// Material decisions logged once per element kind (tag + classes) and decision.
    private static var reportedMaterials: Set<String> = []
    /// `native-*` classes that ask for a navigation primitive's system look, and the primitive they apply to (SPEC
    /// §10.0 item 4): plain markup is never guessed into a native control, so on another element they do nothing.
    static let primitiveClasses = ["native-tabbar": "tab-bar"]
    private static var reportedPrimitiveClasses: Set<String> = []
    #endif
    var restyled: Set<ObjectIdentifier> = []
    /// Timeline name declarations changed since the last flush (DOM/NNAnimations.timelineNamesChanged).
    private var timelineNamesChanged = false
    #if DEBUG
    /// Bumped by every change of the tree or of its content: the inspector tells DevTools the document changed.
    private(set) var revision = 0
    /// Boxes the last flush synced: a commit that changes one element syncs its box and its ancestors' (Tests/DOM).
    private(set) var syncedBoxes = 0
    #endif
    let positioning = NNPositioning()
    /// CSS anchor positioning: anchors, anchored boxes and their used values (DOM/NNAnchors).
    let anchors = NNAnchors()
    var anchorPasses = 0
    /// The canvas's background images (`updateCanvas`), below every box; nil without any.
    var canvasView: NNCanvasView?
    /// Overlays of the Base UI shims (Presentation/NNOverlays): decided, presented and laid out at the end of a flush.
    private(set) lazy var overlays = NNOverlays(document: self)
    /// Modal dialogs and showing popovers (DOM/NNTopLayer), above everything else.
    private(set) lazy var topLayer = NNTopLayer(document: self)
    /// `toggle` events queued and the old state each reports (DOM/NNDetails `queueToggle`).
    var pendingToggles: [ObjectIdentifier: String] = [:]
    /// > 0 while an overlay's content is laid out: `position: fixed` parts are placed in its container, not the viewport.
    var overlayDepth = 0
    /// Fixed positioners nested in the current presentation belong to its root, outside the card's transform and clip.
    var presentedPositioners: [NNBox]?
    /// > 0 while the descendants of a box with layout or paint containment are synced: it is the containing block of
    /// their `position: fixed` boxes (CSS Containment 2 §3.2), which are placed in it as absolute ones.
    var fixedContainers = 0
    /// Ancestors of the box being synced that are the containing block of absolute descendants (positioned,
    /// transformed, contained): none, and an absolute box's containing block is the initial one (NNYoga `initialBlock`).
    var blockContainers = 0
    /// Those boxes, and per Yoga root being synced (a table cell, grid item, atomic inline, float) the count of them
    /// outside it and the root (NNBox.foreignBlock).
    var blockContainerBoxes: [NNBox] = []
    var cellMarks: [(count: Int, cell: NNBox)] = []
    /// Blocks of positioned split inlines being synced (NNBox.foreignSplit): the inline's id, and the count of
    /// `blockContainerBoxes` with its container's box pushed for it.
    var splitBlocks: [(count: Int, id: Int)] = []
    /// An absolute box's containing block when it is outside the Yoga root being synced (nothing between is one): for a
    /// table cell a positioned row, row group or table (never shorter than its grid: resolveTableHeights), or a box
    /// outside the table; for a grid item the grid or a box around it (CSS 2.1 §10.1: Yoga would take the item).
    /// With none outside it (and no overlay or fixed container), the initial containing block's: the root's box, laid
    /// out against as the viewport at the document's origin (NNBox.foreignPaddingBox; wpt-layout-flexgrid-9: `right: 0`
    /// in a float, `inset: 0; margin: auto` in a grid item are at the viewport's edge and centre, as in Chrome).
    private func foreignBlock() -> NNBox? {
        guard let mark = cellMarks.last, blockContainerBoxes.count == mark.count else { return nil }
        guard mark.count > 0 else { return blockContainers == 0 && overlayDepth == 0 && fixedContainers == 0 && !virtual.updating ? root?.box : nil }
        guard let block = blockContainerBoxes.last, block !== mark.cell else { return nil }
        return block
    }
    /// Per <html>: whether its <body>'s overflow is the viewport's (`propagateOverflow`).
    private var bodyOverflowPropagates: [ObjectIdentifier: Bool] = [:]
    /// Modal routes (Presentation/NNRouteSheet): parallel slots showing an intercepting route, presented as sheets at the
    /// end of a flush.
    private(set) lazy var routeSheets = NNRouteSheets(document: self)
    /// Toasts of the sonner / Base UI toast shims (Presentation/NNToast): `nn-toaster` elements, shown above the app.
    private(set) lazy var toasters = NNToasters(document: self)
    /// Animations and transitions of layout properties (height, width, padding…), laid out per frame.
    private(set) lazy var layoutAnimations = NNLayoutAnimations(self)
    // No tracker, timer or per-element state until the first CSS end listener.
    var animationEnds: NNAnimationEnds?
    private static var documentEndMask = 0
    static func endListenersChanged(_ events: Set<String>) {
        let mask = (events.contains("onAnimationEnd") ? 1 : 0) | (events.contains("onTransitionEnd") ? 2 : 0)
        guard mask != documentEndMask else { return }
        documentEndMask = mask
        for d in live.allObjects { d.endListeners(nil, mask) }
    }
    private func endListeners(_ el: NNElement?, _ mask: Int) {
        if animationEnds == nil && mask != 0 { animationEnds = NNAnimationEnds(self) }
        animationEnds?.listen(el, mask)
    }

    /// Motion's layout animations: made by the first element with `$layout` (none: nothing runs).
    private(set) var layoutProjection: NNLayoutProjection?
    var projection: NNLayoutProjection { if let p = layoutProjection { return p }; let p = NNLayoutProjection(self); layoutProjection = p; return p }
    /// Motion's drag (DOM/NNDrag): made by the first element with `$drag` / `$mv`.
    private(set) var dragging: NNDrag?
    var drag: NNDrag { if let d = dragging { return d }; let d = NNDrag(self); dragging = d; return d }
    /// Motion's useScroll values drawn natively (DOM/NNMotionScroll): made by the first element with one.
    private var motionScrolling: NNMotionScroll?
    /// The element's `$mv` / `$drag` changed: to the drag (a drag, values it moves) and to the scroll (values a scroll moves).
    private func motionValuesChanged(_ el: NNElement) {
        let follows = NNMotionScroll.follows(el)
        if el.props["$drag"] != nil || el.props["$mv"]?.object?.values.contains(where: { ($0.array?.count ?? 0) <= 3 }) == true || dragging != nil { drag.update(el) }
        if follows || motionScrolling != nil { (motionScrolling ?? { let m = NNMotionScroll(self); motionScrolling = m; return m }()).update(el) }
    }
    /// Nested flushes for inline overlay placement (bounded: a placement that keeps changing stops after three).
    private var overlayPasses = 0
    /// Slider controls of the Base UI shim (Presentation/NNSlider), placed after every layout.
    private var sliders: [ObjectIdentifier: NNSlider] = [:]
    /// The platform controls of `--native-look: platform` switches (Forms/NNPlatformLook).
    let platformLooks = NNPlatformLooks()
    /// `<video>` and `<audio>` elements' players (DOM/NNMedia): their boxes are image boxes.
    private var media: [ObjectIdentifier: NNMedia] = [:]
    /// Islands' lazy `<img>`s whose load or error waits for their box to come near the screen, and the layout observer
    /// that checks them (DOM/NNImageEvents).
    var lazyImages = NSHashTable<NNElement>.weakObjects()
    var lazyImageObserver: NSObjectProtocol?
    func media(for el: NNElement) -> NNMedia? { media.isEmpty ? nil : media[ObjectIdentifier(el)] }
    /// A replaced element drawn by an image box: `<img>`, `<video>`, `<audio>`.
    private func isImageElement(_ el: NNElement) -> Bool { el.tag == "img" || (el.tag == "video" || el.tag == "audio") && media(for: el) != nil }
    /// Virtualized lists: viewport, the lists of the last flush (`DOM/Virtual/NNDocument+Virtual.swift`).
    var virtual = NNVirtualState()
    /// Scroll anchoring for content changes (DOM/NNDocument+Anchoring.swift).
    var anchoring = NNScrollAnchoring()
    /// Query containers of the last style pass (DOM/NNDocument+Containers.swift); extra passes a flush made for
    /// containers that changed size.
    var queryContainers: [NNWeakElement] = []
    var containerPasses = 0
    /// Inline svgs whose drawing references elements of other svgs by id (a sprite's symbols, a shared `<defs>`): their
    /// boxes sync again, and redraw if their signature changed, after SVG content changed anywhere (`svgChanged`).
    private var svgDependents: [ObjectIdentifier: NNWeakElement] = [:]
    /// Whether an element with `dir=auto` (or a <bdi>) was met: text changes then restyle the ones above them.
    private var hasAutoDirection = false
    private var svgContentChanged = false
    /// SVG elements by id (the first in document order) for those references, rebuilt after a mutation.
    private var svgIds: (mutations: Int, ids: [String: NNWeakElement]) = (-1, [:])

    public init(styles: NNStyleTable, fonts: NNFonts, env: NNStyleEnv) {
        self.styles = styles
        usesCounters = styles.usesCounters
        self.fonts = fonts
        styles.fontUnits = fonts.units(family:size:weight:italic:lang:adjust:)
        var env = env
        if env.deviceKind.isEmpty { env.deviceKind = NNRuntime.device["kind"] ?? "unknown" }
        if env.platform.isEmpty { env.platform = "ios" } // the `ios:` and `native:` variants (SPEC §10.0 item 3)
        if let theme = styles.darkRoot { // no page yet: what a shim set
            env.dark = NNElement.rootHas(theme) || (styles.darkSystem && env.osDark && !(styles.lightRoot.map(NNElement.rootHas) ?? false))
        }
        self.env = env
        view.document = self
        fixedView.document = self
        modalView.document = self
        fixedView.addSubview(positioning.fixedRoot.view)
        fixedView.addSubview(topLayer.positioning.fixedRoot.view) // the top layer, above every fixed box
        Self.live.add(self)
        if Self.documentEndMask != 0 { endListeners(nil, Self.documentEndMask) }
    }

    private static let live = NSHashTable<NNDocument>.weakObjects()

    /// The focused element (DOM/NNFocus): a text field with the keyboard, or an element Tab, `focus()` or a dialog
    /// focused; whether it is `:focus-visible`; whether the last input was a touch (script focus is not visible then).
    weak var focusedElement: NNElement?
    var focusVisible = false
    // Screens share the last input, including a tab built before the tap that reveals it.
    // Standalone documents keep their own modality.
    final class InputModality { var pointer = false }
    var inputModality = InputModality()
    var pointerInput: Bool {
        get { inputModality.pointer }
        set { inputModality.pointer = newValue }
    }
    /// Live regions (DOM/NNLiveRegions): `aria-live` / status / alert elements and what they said last.
    var liveRegions: [ObjectIdentifier: (element: NNWeakElement, text: String)] = [:]
    var liveMutations = -1
    /// A dialog that opened: focus moves into it once a flush laid it out (DOM/NNFocus.dialogOpened); `popup`: the
    /// popup itself first (a Base UI / Radix dialog opened by a touch, as Base UI does on touch).
    var pendingDialog: (element: NNWeakElement, popup: Bool, tries: Int)?
    /// Return accessibility focus after the flush that unhides the page and starts UIKit's dismissal.
    weak var dialogReturn: NNElement?
    /// Where focus goes back when a shim's dialog closes (DOM/NNFocus.overlayOpenChanged), per `nn-overlay`.
    var focusReturns: [ObjectIdentifier: NNWeakElement] = [:]
    /// iOS's Button Shapes setting, as of the last restyle (DOM/NNButtonShapes).
    private lazy var buttonShapes = MainActor.assumeIsolated { NNButtonShapes.isOn }

    /// The Button Shapes setting changed: every document restyles with it.
    @MainActor static func buttonShapesChanged() {
        for document in live.allObjects where document.buttonShapes != NNButtonShapes.isOn {
            document.buttonShapes = NNButtonShapes.isOn
            document.restyleEvery()
        }
    }

    /// The element clicked last (a tap, VoiceOver's activation, Enter): consumed when a dialog opens.
    weak var lastClicked: NNElement?
    /// Chrome's sequential focus navigation starting point: the element pressed last or focused last (DOM/NNFocus.move:
    /// Tab with nothing focused goes on from there, not from the top).
    weak var focusStart: NNElement?
    /// Last focused member of each named radio group. No retained controls or views.
    var focusedRadios: [ObjectIdentifier: (element: NNWeakElement, group: String)] = [:]
    /// The first web island one Tab entered (DOM/NNFocus.move): coming back to it, every stop of the pass was an island
    /// without a stop of its own, and the Tab ends there.
    weak var tabPassIsland: NNElement?
    /// Keyboard traversal that yielded to the next turn while inspecting deferred rows.
    var pendingTab: NNFocus.PendingTab?
    /// The open modal (DOM/NNFocus.modal) as of a flush.
    var modalCache: (flush: Int, element: NNWeakElement) = (-1, NNWeakElement(element: nil))

    /// Bumped by every flush: accessibility nodes built before it are stale (NNBoxView+Accessibility).
    private(set) var flushes = 0
    #if DEBUG
    private(set) var styleVisits = 0
    #endif
    /// Elements whose style the cascade computed, over the document's life (tests count a press's restyles with it).
    private(set) var styleComputes = 0
    /// Bumped once a flush's styles are resolved: block-in-inline decisions (`NNElement.spliced`) hold until the next.
    private var spliceGeneration = 0
    /// The last `spliceGeneration` an inline was split in (NNDocument.splitPieces): blocks look for split ancestors then only.
    private var splitSeen = -1

    /// The document an element is in (nil once it left the tree).
    static func of(_ el: NNElement) -> NNDocument? {
        var root = el
        while let p = root.parent { root = p }
        return live.allObjects.first { $0.root === root }
    }

    /// Whether <html> has the dark theme (StyleTable.darkRoot): what a theme shim set (NNElement.rootClasses /
    /// rootAttributes), else the page's own <html> class or attribute (a static `<html className="dark">`, launch-ui): a
    /// shim that set the theme replaces the page's, as next-themes rewrites documentElement's.
    func rootIsDark(_ theme: (attribute: String, value: String)) -> Bool {
        // the theme or the system (StyleTable.darkSystem), unless <html> has a light theme that beats it (lightRoot)
        if styles.darkSystem && env.osDark && !(styles.lightRoot.map(rootHas) ?? false) { return true }
        return rootHas(theme)
    }

    /// Whether <html> has this theme class or attribute value, as a theme shim set it, else the page's own <html>.
    private func rootHas(_ theme: (attribute: String, value: String)) -> Bool {
        let shim = theme.attribute == "class" ? !NNElement.rootClasses.isEmpty : NNElement.rootAttributes[theme.attribute] != nil
        if shim { return NNElement.rootHas(theme) }
        guard let html = pageHtml() else { return false }
        return theme.attribute == "class" ? NNStyleTable.classNames(html.props["className"]?.string ?? "").contains(theme.value)
            : html.props[theme.attribute]?.string == theme.value
    }

    /// The page's own <html>: the root, or the payload's <html> inside the html/body the renderer wraps a tree in when its
    /// top level is not that one element, below the route's segments (NNTreeRenderer): the nearest one, breadth first.
    private func pageHtml() -> NNElement? {
        guard let root else { return nil }
        if root.tag == "html", root.props["className"] != nil || root.props.count > 1 { return root }
        var level = root.children
        for _ in 1...6 { // html > body > the route's segments (nn-segment, nn-slot)
            if let html = level.first(where: { $0.tag == "html" }) { return html }
            level = level.filter { $0.tag == "body" || $0.tag.hasPrefix("nn-") }.flatMap(\.children)
        }
        return root.tag == "html" ? root : nil
    }

    /// An island holds a scroll lock on <body> or <html> (setRootTheme "scroll-lock"): the page takes no pans. Main thread.
    nonisolated(unsafe) static var scrollLocked = false

    /// The theme on <html> (the next-themes shim, src/runtime/shims/next-themes.js; `document.documentElement` in
    /// islands, runtime/web/document.js): `attribute` "class" sets the class list (`.dark { --vars }`, `dark:` variants as
    /// `.dark *`), another attribute (`data-theme`, `data-mantine-color-scheme`) gets the value ("" removes it).
    /// App-wide, as the web's documentElement: every screen restyles. `style`: the style attribute a script wrote on
    /// <html> (next-themes' `color-scheme: dark`, `documentElement.style.colorScheme`): its `color-scheme` declares on
    /// <html> as its inline style's would (NNElement.rootDecls), so the used scheme (the canvas, CanvasText, light-dark(),
    /// form controls' system colours) follows it as for a stylesheet's; only <html>'s subtree restyles. Web islands'
    /// pages take the whole attribute.
    /// `attribute` "body-class": the classes islands add to <body> (`document.body.classList`), restyled the same way.
    /// `attribute` "scroll-lock": an island holds `overflow: hidden` on <body> or <html> (a modal's scroll lock,
    /// runtime/web/document.js lockStyle): the page takes no pans (NNPageScrollView.scrollsPage) until it lets go or a
    /// navigation shows another page (NNRouter.didShow). No restyle.
    /// `attribute` "var <name>" / "body-var <name>": a custom property islands set on <html>'s or <body>'s style
    /// (document-lite's `style.setProperty("--primary", v)`, removeProperty: ""), as an inline style's: the table's
    /// entries reading it switch to templates the first time (scriptVarsSet), and the page restyles (Chrome restyles
    /// the root's subtree for an inherited custom property).
    /// `attribute` "html <name>" / "body <name>": an attribute islands set on <html> or <body> (document-lite's
    /// setAttribute, runtime/web/document.js attributeSync): `value` is "=" + its value ("=" alone: the empty value, which
    /// `[data-x]` matches), "" removes it.
    public static func setRootTheme(attribute: String, value: String) {
        if attribute == "scroll-lock" { scrollLocked = !value.isEmpty; return }
        if attribute.hasPrefix("var ") || attribute.hasPrefix("body-var ") {
            let body = attribute.hasPrefix("body-"), name = String(attribute[attribute.index(after: attribute.firstIndex(of: " ")!)...])
            let new: String? = value.isEmpty ? nil : value
            guard (body ? NNElement.bodyVars[name] : NNElement.rootVars[name]) != new else { return }
            if body { NNElement.bodyVars[name] = new } else { NNElement.rootVars[name] = new }
            for document in live.allObjects {
                document.scriptVarsSet([name])
                for el in document.elements.values where el.tag == (body ? "body" : "html") { document.markSubtreeDirty(el) }
                document.restyles &+= 1 // (no mutation: the system tab bar's tint is synced again)
                document.setNeedsFlush()
            }
            return
        }
        MainActor.assumeIsolated { NNRootTheme.set(attribute, value) } // the next launch's first frame
        if let space = attribute.firstIndex(of: " ") {
            let name = String(attribute[attribute.index(after: space)...])
            let new: String? = value.hasPrefix("=") ? String(value.dropFirst()) : nil
            if attribute.hasPrefix("body ") {
                guard NNElement.bodyAttributes[name] != new else { return }
                NNElement.bodyAttributes[name] = new
            } else {
                guard NNElement.rootAttributes[name] != new else { return }
                NNElement.rootAttributes[name] = new
            }
        } else if attribute == "body-class" {
            let classes = NNStyleTable.classNames(value)
            guard classes != NNElement.bodyClasses else { return }
            NNElement.bodyClasses = classes
        } else if attribute == "class" {
            let classes = NNStyleTable.classNames(value)
            guard classes != NNElement.rootClasses else { return }
            NNElement.rootClasses = classes
        } else {
            let new: String? = value.isEmpty ? nil : value
            guard NNElement.rootAttributes[attribute] != new else { return }
            NNElement.rootAttributes[attribute] = new
        }
        if attribute == "style" {
            let decls = rootStyleDecls(value)
            if decls != NNElement.rootDecls {
                NNElement.rootDecls = decls
                for document in live.allObjects {
                    for el in document.elements.values where el.tag == "html" { document.markSubtreeDirty(el) }
                    document.restyles &+= 1
                    document.setNeedsFlush()
                }
            }
        } else {
            NNElement.rootVersion += 1
            for document in live.allObjects {
                for el in document.elements.values where el.tag == "html" || el.tag == "body" { el.rules = nil }
                if let root = document.root { document.markSubtreeDirty(root) }
                let env = document.env
                document.env = env // dark mode themed on <html>: the scheme follows it (didSet)
                document.restyles &+= 1
                document.setNeedsFlush()
            }
        }
        MainActor.assumeIsolated { NNWebIslands.shared.rootThemeChanged() } // web islands' pages (WKWebView) too
    }

    /// The declarations of a style attribute a script set on <html> that native takes: its last `color-scheme`, and its
    /// last `font-size` (`documentElement.style.fontSize`: what rem is of, rootFontChanged).
    static func rootStyleDecls(_ style: String) -> [NNDecl] {
        func last(_ name: String) -> String? {
            style.split(separator: ";").reversed().lazy.compactMap({ d -> String? in
                guard let colon = d.firstIndex(of: ":"), d[..<colon].trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == name else { return nil }
                return d[d.index(after: colon)...].trimmingCharacters(in: .whitespacesAndNewlines)
            }).first
        }
        return (last("color-scheme").map { NNInlineStyle.decls(key: "colorScheme", raw: $0, fonts: [:]) } ?? [])
            + (last("font-size").map { NNInlineStyle.decls(key: "fontSize", raw: $0, fonts: [:]) } ?? [])
    }

    /// A payload this document shows (NNScreenController.render / swapSegment): the route-scoped sheets it links apply
    /// to its tree from now on (NNStyleTable.loadSheets); when the set changed, the documents showing it restyle in
    /// place, as a browser restyles the page when a navigation inserted a stylesheet. Another root layout's payload
    /// starts a new set: the history entry below keeps the one it was shown with (NNPage.sheets, showSheets). Nothing
    /// for tables without them.
    func loadSheets(of payload: NNRoutePayload) {
        let whole = NNSegments.topDepth(payload.tree) == nil, r = payload.resources
        if whole { sheetLinks = SheetLinks(hrefs: r.css, scripts: r.scripts) } else {
            let hrefs = Set(sheetLinks.hrefs), scripts = Set(sheetLinks.scripts)
            sheetLinks.hrefs += r.css.filter { !hrefs.contains($0) }
            sheetLinks.scripts += r.scripts.filter { !scripts.contains($0) }
        }
        guard styles.hasScopedSheets else { return }
        if let styleSheets { styles.sheets = styleSheets }
        let changed = styles.loadSheets(r.css, scripts: r.scripts, wholeTree: whole)
        let set = styles.sheets
        styleSheets = set
        guard changed else { return }
        for document in Self.live.allObjects where document.styles === styles && document.styleSheets === set { document.restyleAll() }
    }

    /// The route-scoped sheets this document styles with (nil until a payload loaded them): NNRouter records them on the
    /// entry another one goes over (NNPage.sheets).
    private(set) var styleSheets: NNSheetSet?

    /// The stylesheets and scripts the payloads shown since the last whole tree linked (`loadSheets`, also for a table
    /// without route-scoped sheets): another style table (dev's next one: a CSS edit, or a second root layout's sheets
    /// now scoped) builds the document's set again from them (`relink`), rather than dropping it. Android: NNDocument.kt.
    struct SheetLinks: Equatable { var hrefs: [String] = []; var scripts: [String] = [] }
    private(set) var sheetLinks = SheetLinks()

    /// What a history entry records of the document's sheets (NNPage.sheets): the set and the links it was built from.
    struct ShownSheets { let set: NNSheetSet?; let links: SheetLinks }
    var shownSheets: ShownSheets { ShownSheets(set: styleSheets, links: sheetLinks) }

    /// Going back (NNRouter.pop): the entry shown again was shown with `shown` (another root layout's page went over it):
    /// its sheets apply again, and the tree restyles. Before its parked content comes back, whose layout then uses them.
    /// A set of another table (dev: a new style table came meanwhile) is built again from its links in this one.
    func showSheets(_ shown: ShownSheets?) {
        guard let shown else { return }
        var live = shown.set
        while let s = live, s.owner !== styles, let next = s.successor { live = next }
        if let set = live, set.owner === styles {
            guard set !== styleSheets else { return } // (the document's own set: its links since then stay)
            sheetLinks = shown.links
            styleSheets = set
            styles.sheets = set
            return restyleAll()
        }
        guard styles.hasScopedSheets, shown.links != sheetLinks || styleSheets?.owner !== styles else { return }
        // A page that linked nothing (dev: its set was of another table, or it had none): its set again, empty, only over
        // another root layout's sheets (a full load in Next); on its own root layout the document keeps what it inserted
        // since, as Chrome's document (/ → /x (x.css) → back keeps x.css).
        if shown.links.hrefs.isEmpty, !(styleSheets.map(styles.holdsRootSheets) ?? false) { return }
        sheetLinks = shown.links
        relink()
        restyleAll()
    }

    /// The document's set in this table, from its links (a new table: setStyles, showSheets).
    private func relink() {
        styles.sheets = NNSheetSet()
        styles.loadSheets(sheetLinks.hrefs, scripts: sheetLinks.scripts, wholeTree: true)
        styleSheets = styles.sheets
    }

    /// Another set's rules (or the set's before a sheet was added) are matched again as the style pass reaches each
    /// element (resolveStylesIn: `rulesStamp`): a parked tree keeps the rules of the set it was shown with, which it
    /// comes back with (showSheets: going back over another root layout's page restyles only what differs; Edge's back
    /// swipe from /login to the landing restyled the whole landing as it began, edge-logged-in-2 item 9).
    private func restyleAll() { setNeedsFlush() }

    /// Every element matches its rules again and restyles (the stamp does not change: run-time sheets, a script's custom
    /// property, Button Shapes). Android: the loops in NNDocument.kt runtimeSheetsChanged / scriptVarsSet (lockstep).
    private func restyleEvery() {
        for el in elements.values where !el.isText { el.rules = nil; el.styleDirty = true }
        setNeedsFlush()
    }

    /// `getComputedStyle(el).getPropertyValue(name)` (NNFormsBridge "customProperty"): NNStyleTable.customVar, but an
    /// element-local one (`@property … inherits: false`: Tailwind's `--tw-shadow`, `--tw-ring-color`) is the element's
    /// own declared value (its cascade run again for it: computed styles keep no element-local vars), var()s
    /// substituted, else its initial value. <html> / <body>: their own declarations as they are now, what islands set
    /// on their style included (a read right after `setProperty` / `removeProperty`, before the restyle it schedules:
    /// Chrome computes the new value; rootDeclaredVars). Android: NNDocument.kt customProperty (lockstep).
    func customProperty(_ el: NNElement, _ name: String) -> String {
        if el.tag == "html" || el.tag == "body", let own = rootDeclaredVars(el) {
            // a root var computed on <html> from one a script set (`--color-primary: var(--primary)`) as its template
            guard let v = own[name] ?? (styles.rootTemplates.contains(name) ? styles.rootVar(name, dark: env.dark) : nil) else {
                return styles.customVar(name, inherited: nil, dark: env.dark)
            }
            let lookup: (String) -> String? = { own[$0] ?? self.styles.rootVar($0, dark: self.env.dark) }
            guard let text = NNCSSText.substitute(v, lookup: { $0 == name ? nil : lookup($0) }, initial: styles.initialVars) else { return "" }
            return styles.registered(name, text.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        guard styles.localVars.contains(name), let s = el.style, let rules = el.rules else {
            return styles.customVar(name, inherited: el.style?.inheritedVars, dark: env.dark)
        }
        let vars = el.nativeVars.isEmpty ? el.inlineVars : el.inlineVars.merging(el.nativeVars) { $1 }
        let inline = el.nativeDecls.isEmpty ? el.inlineDecls : el.inlineDecls + el.nativeDecls
        let own = NNStyleResolver.specified(rules, inline: inline, uaEntries: styles.uaEntries, importantEntries: styles.importantEntries,
                                            inlineVars: vars, env: env, state: el.styleState, node: el).vars
        guard let v = own[name] else { return styles.customVar(name, inherited: s.inheritedVars, dark: env.dark) }
        let lookup: (String) -> String? = { own[$0] ?? s.inheritedVars[$0] ?? self.styles.rootVar($0, dark: self.env.dark) }
        guard let text = NNCSSText.substitute(v, lookup: { $0 == name ? nil : lookup($0) }, initial: styles.initialVars) else { return "" }
        return styles.registered(name, text.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    /// <html>'s / <body>'s own custom properties as declared now (their rules, inline style and what islands set on it:
    /// setRootTheme "var"), <body>'s over <html>'s; nil before the element was styled. (A switch cleared the elements'
    /// rule sets for the restyle it schedules: matched again here.)
    private func rootDeclaredVars(_ el: NNElement) -> [String: String]? {
        guard el.style != nil else { return nil }
        let rules = el.rules ?? styles.rules(tag: el.tag, className: el.className, parentClassName: el.styleParentElement?.className ?? "",
                                             ancestorClasses: el.parent?.childAncestorClasses ?? [])
        var vars = el.nativeVars.isEmpty ? el.inlineVars : el.inlineVars.merging(el.nativeVars) { $1 }
        vars.merge(el.tag == "html" ? NNElement.rootVars : NNElement.bodyVars) { $1 }
        let inline = el.nativeDecls.isEmpty ? el.inlineDecls : el.inlineDecls + el.nativeDecls
        let own = NNStyleResolver.specified(rules, inline: inline, uaEntries: styles.uaEntries, importantEntries: styles.importantEntries,
                                            inlineVars: vars, env: env, state: el.styleState, node: el).vars
        guard el.tag == "body", let html = el.styleParentElement, html.tag == "html", let up = rootDeclaredVars(html) else { return own }
        return up.merging(own) { $1 }
    }

    /// Custom properties set at run time (an inline style's, a script's on <html> / <body>): the table switches what reads
    /// them to templates the first time (NNStyleTable.scriptVar); then every document styling with it restyles, inline
    /// styles' var()s included (they had the build's values substituted).
    @discardableResult
    func scriptVarsSet(_ names: some Sequence<String>) -> Bool {
        var changed = false
        for name in names where styles.scriptVar(name) { changed = true }
        guard changed else { return false }
        for document in Self.live.allObjects where document.styles === styles {
            for el in document.elements.values where el.inlineUsesVars { document.updateInlineStyle(el) }
            document.restyleEvery()
        }
        return true
    }

    /// Run-time stylesheets changed the entries of `styles` (NNStyleTable.setRuntimeSheets: a `<style>` an island's script
    /// inserted): every document styling with it restyles in place, as for a script's custom property.
    static func runtimeSheetsChanged(_ styles: NNStyleTable) {
        for document in live.allObjects where document.styles === styles {
            // inline var()s: a custom property the sheets declare may have switched to a template (scriptVar)
            for el in document.elements.values where el.inlineUsesVars { document.updateInlineStyle(el) }
            document.restyleEvery()
        }
    }

    /// Swaps in a new style table and fonts (dev: a CSS edit) and restyles the tree in place: elements, boxes and island
    /// state survive, and only boxes whose computed style changed are updated.
    public func setStyles(_ styles: NNStyleTable, fonts: NNFonts) {
        self.styles = styles
        rootRem = styles.rem // the new table's until <html> computes again
        let old = styleSheets
        styleSheets = nil // another table's: the same links in this one (Edge's /login kept its (landing) root sheets)
        if styles.hasScopedSheets, !sheetLinks.hrefs.isEmpty { relink(); old?.successor = styleSheets }
        for name in Array(NNElement.rootVars.keys) + Array(NNElement.bodyVars.keys) { _ = styles.scriptVar(name) } // what islands set on <html>
        self.fonts = fonts
        styles.fontUnits = fonts.units(family:size:weight:italic:lang:adjust:)
        let env = env
        self.env = env // the scheme may come from <html>'s class now, or no longer (didSet)
        for el in elements.values where !el.isText {
            el.rules = nil
            updateInlineStyle(el)
            el.styleDirty = true
            el.box?.textDirty = true // laid-out text holds the old fonts
            el.box?.needsSync = true
        }
        setNeedsFlush()
    }

    // MARK: - Ids and creation

    public func element(_ id: Int) -> NNElement? { elements[id] }

    /// Next native-owned id (negative; JS owns the positive range).
    public func allocateNativeId() -> Int {
        Self.nextNativeId.withLock { next in
            defer { next -= 1 }
            return next
        }
    }

    /// Set while an island's first commit replaces the launch's kept render (JS/NNLaunchSnapshot): the elements created
    /// meanwhile start their CSS animations at this time.
    var animationClock: CFTimeInterval?

    @discardableResult
    public func createElement(_ tag: String, props: NNObject = [:], id: Int? = nil) -> NNElement {
        let el = NNElement(id: id ?? allocateNativeId(), tag: tag, props: props, text: nil)
        if let animationClock { el.animationStart = animationClock }
        updateInlineStyle(el)
        elements[el.id] = el
        if let events = props["$events"]?.array { endListeners(el, NNAnimationEnds.mask(events)) }
        if let hosted = NNFormControl.make(for: el, document: self) as UIView? ?? NNWebIslandView.make(for: el, document: self)
            ?? NNInlineSVGView.make(for: el, document: self) { // Forms/, WebIslands/, DOM/NNInlineSVG
            hostedViews[ObjectIdentifier(el)] = hosted
            NNForms.statesMayChange(el, in: self) // its :placeholder-shown, :valid… (Forms/NNFormStates)
        }
        if el.tag == "form" || el.tag == "fieldset" { NNForms.groupsMayChange(from: el, in: self) } // its :valid (Forms/NNFormStates)
        if el.tag == "nn-overlay" || props["$nnTrigger"] != nil { overlays.created(el) }
        if el.tag == "nn-overlay", NNFocus.isOpenOverlay(el) { NNFocus.overlayOpenChanged(el, in: self) } // mounted open: DOM/NNFocus
        if el.tag == "nn-toaster" { toasters.created(el) }
        if el.tag == NNSegments.tag { routeSheets.created(el) }
        if props["data-nn-primitive"]?.string == "tab-bar" {
            tabBarRootRefs.append(WeakElement(element: el))
            // the system tab bar takes its place: never laid out (the computed `--native-tabbar` is checked later too)
            if systemTabBars, el.usesSystemTabs { el.isHidden = true }
        }
        if props["$nnSlider"] != nil { sliders[ObjectIdentifier(el)] = NNSlider(element: el, document: self) }
        if let l = props["$layout"] { projection.update(el, l) } // a motion component with layout props (DOM/NNLayoutProjection)
        if props["$mv"] != nil || props["$drag"] != nil { motionValuesChanged(el) } // Motion's drag / useScroll (DOM/NNDrag, NNMotionScroll)
        if let m = NNMedia.make(for: el, document: self) { media[ObjectIdentifier(el)] = m }
        if tag == "details", !Self.isClosedDetails(el) { queueToggle(el, open: true) } // created open: closed->open, as Chrome
        return el
    }

    @discardableResult
    public func createText(_ text: String, id: Int? = nil) -> NNElement {
        let el = NNElement(id: id ?? allocateNativeId(), tag: NNElement.textTag, props: [:], text: text)
        elements[el.id] = el
        return el
    }

    /// Marks an element as a placeholder for a client component (set by the renderer).
    public func setIsland(_ island: NNIslandRef?, for el: NNElement) { el.island = island }
    func setSuspense(_ suspense: NNSuspense?, for el: NNElement) { el.suspense = suspense }
    public func setClientLink(_ on: Bool, for el: NNElement) { el.isClientLink = on }

    // MARK: - Mutations (ops 3–8)

    /// Sets the tree to render; a replaced root's subtree is freed (ids, boxes, views), unless `keepOld`: then it is
    /// parked like `detachElement` (a navigation that replaced the whole tree keeps the page below for going back).
    public func setRoot(_ el: NNElement?, keepOld: Bool = false) {
        if let old = root, old !== el {
            old.box?.view.removeFromSuperview()
            if keepOld { park(old) } else { forget(old) }
        }
        root = el
        el?.styleDirty = true
        if styles.darkRoot != nil { let e = env; env = e } // the scheme of the page's own <html> (rootIsDark)
        if let el { resumeParkedTree(el) }
        svgIds = (-1, [:]) // another tree: references between svgs resolve in it
        #if DEBUG
        revision += 1
        #endif
        setNeedsFlush()
    }

    public func append(_ child: NNElement, to parent: NNElement) { insert(child, into: parent, before: nil) }

    /// Inserts (or moves) `child` before `before` (nil = at the end).
    public func insert(_ child: NNElement, into parent: NNElement, before: NNElement?) {
        let oldStyleParent = child.parent == nil ? nil : child.styleParentElement
        let oldParent = child.parent
        autoDirectionMayChange(child.parent)
        if let old = child.parent { NNForms.groupsMayChange(from: old, in: self); NNForms.groupsMayChange(from: parent, in: self) } // a move
        else if styles.usedStates.contains(.isDefault) { NNForms.groupsMayChange(from: parent, in: self) } // a submit button joins: the form's :default
        if child.parent != nil, !inTree(parent) { movedOut.append(child) } // (its boxes go at the next flush)
        detach(child)
        let index = before.flatMap { b in parent.children.firstIndex { $0 === b } } ?? parent.children.count
        parent.children.insert(child, at: index)
        child.parent = parent
        // children rules depend on the parent's classes; a move within the same parent (a React reorder) keeps them
        if child.styleParentElement !== oldStyleParent { child.rules = nil }
        markSubtreeDirty(child)
        if child.parkedEnv != nil {
            child.parkedEnv = nil
            parked.remove(child)
            topLayer.restoreDialogs(child)
        }
        autoDirectionMayChange(parent)
        structureChanged(parent, child)
        // a move from another parent: the old siblings' structural pseudos (the old list's new last <li>) and :has()
        // of the old ancestors, as for a removal
        if let oldParent, oldParent !== parent { structureChanged(oldParent, child) }
        contentChanged(parent)
        svgSubtreeChanged(child)
        svgChanged(parent)
        pictureChanged(parent)
    }

    /// Subtrees `insert` moved into a detached parent (NNIslandScreen's parking element: a rescued slot holder, from the
    /// tree or from a route segment kept for going back and freed since; parked JS children, portal content). Those still out of the tree at the next flush drop their boxes (shown
    /// again, they get new ones). On Android a kept box's view kept the view it had in the tree as its parent, and so the
    /// released page; here a superview is not retained, but the boxes and views of every
    /// parked holder stayed. Route segments and fallbacks kept for going back leave by `detachElement` and keep theirs.
    private var movedOut: [NNElement] = []

    func inTree(_ el: NNElement) -> Bool {
        var e = el
        while let p = e.parent { e = p }
        return e === root
    }

    private func dropMovedOut() {
        func drop(_ e: NNElement) {
            if e.virtual != nil { return } // (a list's pooled rows: NNVirtualList's own)
            e.box = nil
            e.pseudoBefore?.box = nil
            e.pseudoAfter?.box = nil
            e.detailsContent?.box = nil
            e.children.forEach(drop)
        }
        for el in movedOut where el.parent != nil && !inTree(el) { drop(el) }
        movedOut = []
    }

    /// Puts back a subtree parked by `detachElement` (or moves one) under the same styling parent it had: its computed
    /// styles stay valid, so only what changed while it was parked restyles (`insert` restyles the whole subtree).
    public func reattach(_ child: NNElement, into parent: NNElement, before: NNElement?) {
        NNForms.groupsMayChange(from: child.parent, in: self)
        if let old = child.parent, old !== parent { structureChanged(old, child) } // (as insert's move)
        detach(child)
        let index = before.flatMap { b in parent.children.firstIndex { $0 === b } } ?? parent.children.count
        parent.children.insert(child, at: index)
        child.parent = parent
        child.rules = nil // (matched again: entries its parent's classes give their children)
        child.styleDirty = true
        resumeParkedTree(child)
        NNForms.groupsMayChange(from: parent, in: self) // its fields' form and fieldsets (Forms/NNFormStates)
        autoDirectionMayChange(parent)
        structureChanged(parent, child)
        contentChanged(parent)
        svgSubtreeChanged(child)
    }

    /// Takes `child` out of the tree without freeing it (a route segment the navigation parks for going back): its ids,
    /// boxes, views and islands stay; `reattach` puts it back, `remove` frees it.
    public func detachElement(_ child: NNElement) {
        guard let parent = child.parent else { return }
        detach(child)
        park(child)
        NNForms.groupsMayChange(from: parent, in: self)
        autoDirectionMayChange(parent)
        structureChanged(parent, child)
        svgSubtreeChanged(child)
    }

    /// Removes `child` and frees the ids of its whole subtree.
    public func remove(_ child: NNElement) {
        let parent = child.parent
        if let p = layoutProjection, !p.isEmpty { p.removed(child) } // measured where it was (a shared element's last box)
        detach(child)
        child.parkedEnv = nil
        parked.remove(child)
        NNForms.groupsMayChange(from: parent, in: self) // a field left: its form may turn :valid (Forms/NNFormStates)
        autoDirectionMayChange(parent)
        forget(child)
        if let parent { structureChanged(parent, child); contentChanged(parent) }
        svgSubtreeChanged(child)
        pictureChanged(parent)
    }

    // An isolated batch of class/data writes. Dirty bits also feed the ordinary walk if
    // other work arrives or any result needs geometry. One target per element per frame.
    private static let attributeHosts: Set<String> = ["div", "section", "header", "main", "article", "aside", "nav", "footer", "p", "span", "strong", "small"]
    private struct AttributeTarget {
        let element: NNElement
        var playOnly: Bool
    }
    private var attributeTargets: [ObjectIdentifier: AttributeTarget]?

    /// Pruning a parked route needs the same selector updates as closing it on screen,
    /// without scheduling another flush. Local descendant selectors use the subtree walk.
    func markTopLayerDirty(_ el: NNElement, attribute: String) {
        el.rules = nil
        markSubtreeDirty(el)
        if let routes = styles.invalidation.related[attribute] { markRelatedDirty(el, routes) }
    }

    private func invalidateRelated(_ el: NNElement, _ routes: NNAttributeIndex.Routes) {
        markRelatedDirty(el, routes)
        setNeedsFlush()
    }

    /// Walk the selector tree (transparent wrappers skipped) from a changed test to
    /// possible subjects. Mark only candidates in the active sheets. The ordinary
    /// parent-first cascade then propagates inheritance, including custom properties.
    private func markRelatedDirty(_ el: NNElement, _ routes: NNAttributeIndex.Routes) {
        for (path, entries) in routes {
            var nodes = [el]
            for step in path {
                let from = nodes
                nodes = []
                var seen = Set<ObjectIdentifier>()
                func add(_ node: NNElement) {
                    if seen.insert(ObjectIdentifier(node)).inserted { nodes.append(node) }
                }
                func descend(_ node: NNElement) {
                    for child in node.styleChildElements where !seen.contains(ObjectIdentifier(child)) {
                        add(child)
                        descend(child)
                    }
                }
                for node in from {
                    switch step {
                    case .descendants: descend(node)
                    case .children: node.styleChildElements.forEach(add)
                    case .parent: if let parent = node.styleParentElement { add(parent) }
                    case .ancestors:
                        var p = node.styleParentElement
                        while let parent = p { add(parent); p = parent.styleParentElement }
                    case .peers, .next, .previous, .following, .preceding:
                        guard let siblings = node.styleParentElement?.styleChildElements,
                              let i = siblings.firstIndex(where: { $0 === node }) else { continue }
                        switch step {
                        case .peers: siblings.forEach(add)
                        case .next: if i + 1 < siblings.count { add(siblings[i + 1]) }
                        case .previous: if i > 0 { add(siblings[i - 1]) }
                        case .following: siblings[(i + 1)...].forEach(add)
                        case .preceding: siblings[..<i].forEach(add)
                        default: break
                        }
                    }
                }
                if nodes.isEmpty { break }
            }
            for node in nodes where !node.styleDirty && node.rules?.entries.contains(where: { entries.contains(ObjectIdentifier($0)) }) == true {
                node.styleDirty = true
            }
        }
    }

    // Keep style selectors, native overrides and the cascade's non-paint
    // inputs on the normal path. attributePaint validates the computed diff.
    private func inlinePaint(_ el: NNElement, _ changes: [String: NNValue?]) -> Bool {
        guard changes.count == 1, changes.keys.contains("style"), !styles.usedAttributes.contains("style"),
              !styles.hasProps.contains("style"), el.box != nil, el.children.allSatisfy({ $0.isText }) else { return false }
        let before = el.props["style"]?.object ?? [:], after = (changes["style"] ?? nil)?.object ?? [:]
        let paint = ["color", "backgroundColor", "opacity"]
        return before["$keyframes"] == nil && after["$keyframes"] == nil &&
            before.allSatisfy { paint.contains($0.key) || after[$0.key] == $0.value } &&
            after.allSatisfy { paint.contains($0.key) || before[$0.key] == $0.value }
    }

    // Only the drawing reads these coordinates. A named shape or group can
    // also feed another SVG or an HTML filter. Keep those, definitions, and
    // selectors that read the attribute on the normal invalidation path.
    private var geometryDrawings: [ObjectIdentifier: NNElement] = [:]

    private func updateGeometry(_ el: NNElement, _ changes: [String: NNValue?]) -> Bool {
        guard changes.count == 1, let (key, value) = changes.first,
              el.tag == "path" && key == "d" || el.tag == "polyline" && key == "points",
              !styles.usedAttributes.contains(key), !styles.hasProps.contains(key),
              el.props["id"] == nil, el.style != nil else { return false }
        var parent = el.parent
        while let g = parent, g.tag == "g", g.props["id"] == nil { parent = g.parent }
        guard let svg = parent, svg.tag == "svg", svg.props["id"] == nil, svg.box != nil,
              hostedView(for: svg) is NNInlineSVGView else { return false }
        if el.id < 0, el.renderedProps == nil { el.renderedProps = el.props }
        el.props[key] = value
        #if DEBUG
        revision += 1
        #endif
        mutations &+= 1
        if attributeTargets != nil || canSkipEmptyCommit {
            if attributeTargets == nil { attributeTargets = [:] }
            geometryDrawings[ObjectIdentifier(svg)] = svg
            scheduleFlush()
        } else {
            markNeedsSync(svg)
            setNeedsFlush()
        }
        return true
    }

    private func queueAttributes(_ el: NNElement, _ changes: [String: NNValue?]) -> Bool {
        let inline = inlinePaint(el, changes)
        guard !changes.isEmpty, inline || changes.keys.allSatisfy({ $0 == "className" || $0.hasPrefix("data-") }),
              attributeTargets != nil || canSkipEmptyCommit, el.style != nil, el.parent != nil,
              (Self.attributeHosts.contains(el.tag) && hostedView(for: el) == nil ||
                el.tag == "svg" && hostedView(for: el) is NNInlineSVGView && !changes.keys.contains("className")),
              el.virtual == nil, el.platformLook == nil,
              (el.rules?.generates.isEmpty ?? (attributeTargets?[ObjectIdentifier(el)] != nil)), el.props["data-nn-primitive"] == nil,
              !changes.keys.contains(where: { $0.hasPrefix("data-nn-") || $0.hasPrefix("data-native-") ||
                  ["data-state", "data-slot", "data-side", "data-disabled", "data-checked", "data-unchecked", "data-variant"].contains($0) })
        else { return false }
        let index = styles.invalidation
        var keys = Set(changes.keys)
        let classes = keys.contains("className")
        // The compiler emits empty buckets for classes used only in selector tests.
        // Toggling one leaves the host's candidate rules intact.
        var rematch = false
        if classes {
            let next = NNStyleTable.classNames((changes["className"] ?? nil)?.string ?? "")
            rematch = el.classList.filter { !styles.isEmptyClass($0) } != next.filter { !styles.isEmptyClass($0) }
            for name in Set(el.classList).symmetricDifference(next) { keys.insert("." + name) }
        }
        if let theme = styles.darkRoot, keys.contains(theme.attribute == "class" ? "." + theme.value : theme.attribute) { return false }
        guard keys.isDisjoint(with: index.broad) else { return false }
        var own = Set<ObjectIdentifier>(), below = Set<ObjectIdentifier>()
        for key in keys {
            if let entries = index.own[key] { own.formUnion(entries) }
            if let entries = index.below[key] { below.formUnion(entries) }
        }
        var tests: [(NNElement, NNStyleEntry, Bool)] = []
        func collect(_ e: NNElement, _ ids: Set<ObjectIdentifier>) {
            guard let rules = e.rules else { return } // already due to rematch
            for entry in rules.entries where ids.contains(ObjectIdentifier(entry)) {
                if let selector = entry.selector { tests.append((e, entry, selector.matches(e))) }
            }
        }
        func walk(_ e: NNElement) {
            for c in e.children where !c.isText { collect(c, below); walk(c) }
        }
        if !rematch && !own.isEmpty { collect(el, own) }
        if !below.isEmpty { walk(el) }
        if el.id < 0, el.renderedProps == nil { el.renderedProps = el.props }
        for (k, v) in changes { el.props[k] = v }
        if attributeTargets == nil { attributeTargets = [:] }
        func dirty(_ e: NNElement, playOnly: Bool) {
            let id = ObjectIdentifier(e)
            if attributeTargets?[id] == nil || !playOnly {
                attributeTargets?[id] = AttributeTarget(element: e, playOnly: playOnly)
            }
            e.styleDirty = true
        }
        if inline { updateInlineStyle(el); dirty(el, playOnly: false) }
        if rematch { el.rules = nil; dirty(el, playOnly: false) }
        for (e, entry, was) in tests where entry.selector?.matches(e) != was {
            dirty(e, playOnly: entry.condition.pseudo.isEmpty && entry.vars.isEmpty && entry.native.isEmpty &&
                  entry.decls.allSatisfy { $0.prop == .animationPlayState })
        }
        #if DEBUG
        revision += 1
        #endif
        mutations &+= 1
        scheduleFlush()
        return true
    }

    /// A universal pause rule still changes getComputedStyle on unanimated descendants.
    /// Resolve just the literal list there. Inline overrides and CSS-wide values use the cascade.
    private func playStyle(_ el: NNElement, _ rules: NNRuleSet, _ old: NNComputedStyle) -> NNComputedStyle? {
        guard !el.inlineDecls.contains(where: { $0.prop == .animationPlayState }),
              !el.nativeDecls.contains(where: { $0.prop == .animationPlayState }) else { return nil }
        var value = NNComputedStyle.initial[.animationPlayState], important = false
        for e in rules.entries where e.condition.pseudo.isEmpty {
            guard let d = e.decls.last(where: { $0.prop == .animationPlayState }),
                  e.condition.matches(env, el.styleState, el.parent?.childContainers), e.selector?.matches(el) != false else { continue }
            value = d.value
            important = e.isImportant(styles.importantEntries)
        }
        guard let list = value.list, list.allSatisfy({ $0.keyword == "paused" || $0.keyword == "running" }) else { return nil }
        if old[.animationPlayState] == value && old.important.contains(.animationPlayState) == important { return old }
        var s = old
        s[.animationPlayState] = value
        if important { s.important.insert(.animationPlayState) } else { s.important.remove(.animationPlayState) }
        return s
    }

    private static let localPaint: [NNProp] = [.opacity, .transform, .translate, .rotate, .scale, .filter,
        .colorFilter, .color, .backgroundColor] + NNProp.currentColorKeywords

    private struct AttributePaint {
        let el: NNElement
        let rules: NNRuleSet
        let style: NNComputedStyle
        let reads: Set<String>?
        let playOnly: Bool
    }

    /// Validate the entire batch before touching animation clocks or views.
    private func attributePaint(_ target: AttributeTarget) -> AttributePaint? {
        let el = target.element
        guard let old = el.style, el.rulesStamp == styles.sheets.stamp, let parent = el.styledParent else { return nil }
        // A class rematch can introduce inherit after the parent's dependency check.
        // Walk parent first if its paint is pending or changed since this child was styled.
        if el.rules == nil || Self.inheritsPaint(el) {
            guard let source = el.styleParentElement, !source.styleDirty, source.cascadeStyle == parent else { return nil }
        }
        let rules = el.rules ?? styles.rules(tag: el.tag, className: el.className,
            parentClassName: el.styleParentElement?.className ?? "", ancestorClasses: el.ancestorClasses)
        if let theme = styles.darkRoot, !env.dark, el.closest({ node in
            theme.attribute == "class" ? node.hasClass(theme.value) : node.styleAttribute(theme.attribute) == theme.value
        }) != nil { return nil } // scoped theme: use the walk's environment
        if target.playOnly {
            var s = old
            var reads = el.varReads
            if let literal = playStyle(el, rules, old) {
                s = literal
            } else {
                // Removing a pause rule may expose an animation shorthand with var().
                // Resolve its list through the cascade, keeping the sampled style and clock.
                guard el.nativeDecls.isEmpty, el.nativeVars.isEmpty, el.autoRatioCascade == nil else { return nil }
                let base = NNStyleResolver.compute(rules, inline: el.inlineDecls, presentation: Self.svgPresentation(el),
                    inlineNative: el.inlineNative, inlineVars: el.inlineVars, table: styles, env: env, state: el.styleState,
                    node: el, parent: parent, layoutParentDisplay: parent.display, containers: el.parent?.childContainers)
                styleComputes &+= 1
                reads = nil // a newly exposed variable must invalidate the element
                s[.animationPlayState] = base[.animationPlayState]
                if base.important.contains(.animationPlayState) { s.important.insert(.animationPlayState) }
                else { s.important.remove(.animationPlayState) }
            }
            if s[.animationPlayState] == old[.animationPlayState] && s.important == old.important {
                return AttributePaint(el: el, rules: rules, style: old, reads: reads, playOnly: true)
            }
            // Generated content inherits from this host but lives outside el.children.
            if !rules.generates.isEmpty && rules.entries.contains(where: {
                !$0.condition.pseudo.isEmpty && $0.decls.contains(where: Self.inheritsPlay)
            }) { return nil }
            // A paused size animation still needs its last geometry sample. A child
            // can also explicitly inherit the normally non-inherited play state.
            if el.children.contains(where: { child in
                !child.isText && (child.inlineDecls.contains(where: Self.inheritsPlay) ||
                    child.rules?.entries.contains { $0.decls.contains(where: Self.inheritsPlay) } == true)
            }) { return nil }
            if let names = s[.animationName].list {
                for name in names {
                    guard let key = name.keyword, key != "none" else { continue }
                    if styles.keyframes[key]?.contains(where: { frame in
                        frame.decls.contains { NNLayoutAnimations.props.contains($0.prop) }
                    }) == true { return nil }
                }
            }
            return AttributePaint(el: el, rules: rules, style: s, reads: reads, playOnly: true)
        }
        guard let box = el.box, box.placement != nil, box.kind == .container || box.kind == .text,
              el.tag != "details", el.props["$nnPart"] == nil, !el.isHidden, !box.blendsInside,
              rules.generates.isEmpty, rules.positionAncestors.isEmpty, !rules.dependency.contains(.container),
              el.nativeDecls.isEmpty, el.nativeVars.isEmpty, el.autoRatioCascade == nil, !old.listItem,
              el.displayHold == nil, !layoutAnimations.animates(el), el.platformLook == nil,
              el.parent?.style?.display != "contents", !buttonShapes else { return nil }
        NNInheritedVars.reads = []
        NNInheritedVars.readsAll = false
        let s = NNStyleResolver.compute(rules, inline: el.inlineDecls, presentation: Self.svgPresentation(el),
            inlineNative: el.inlineNative, inlineVars: el.inlineVars, table: styles, env: env, state: el.styleState,
            node: el, parent: parent, layoutParentDisplay: parent.display, containers: el.parent?.childContainers)
        let reads = NNInheritedVars.readsAll ? nil : NNInheritedVars.reads
        NNInheritedVars.reads = nil
        var check = s
        for p in Self.localPaint { check[p] = old[p] }
        check.declaresFirstLine = old.declaresFirstLine
        check.currentColorKeywords = old.currentColorKeywords
        guard check == old else { return nil }
        // The local pass rebuilds only the target's own text. Bare flex text
        // inherits its paint in an anonymous item built by the full pass.
        if box.kind == .container, old[.color] != s[.color] || old[.colorFilter] != s[.colorFilter],
           box.items.contains(where: { $0.isAnonymous && $0.kind == .text }) { return nil }
        if el.children.contains(where: { !$0.isText }) {
            // Color and filters propagate. A new containing block can move fixed/absolute descendants.
            guard old[.color] == s[.color], old[.filter] == s[.filter],
                  NNStacking.transformsBlock(old) == NNStacking.transformsBlock(s),
                  !el.styleChildElements.contains(where: Self.inheritsPaint) else { return nil }
        }
        return AttributePaint(el: el, rules: rules, style: s, reads: reads, playOnly: false)
    }

    private static func inheritsPlay(_ d: NNDecl) -> Bool {
        guard d.prop == .animationPlayState else { return false }
        if case .template(let text) = d.value { return NNCSSText.shorthandParts(text)?.key != "animation" }
        return d.value.keyword == "inherit"
    }

    private static func inheritsPaint(_ el: NNElement) -> Bool {
        func reads(_ d: NNDecl) -> Bool {
            guard localPaint.contains(d.prop) || d.prop == .animationPlayState else { return false }
            if case .template = d.value { return true }
            return d.value.keyword == "inherit"
        }
        return el.inlineDecls.contains(where: reads) || el.rules?.entries.contains { $0.decls.contains(where: reads) } == true
    }

    private func flushAttributes() -> Bool {
        guard let targets = attributeTargets else { return false }
        attributeTargets = nil
        guard flushDepth == 0, movedOut.isEmpty, positionChanged.isEmpty, layoutProjection?.isEmpty != false,
              topLayer.entries.isEmpty, anchors.isEmpty else { return false }
        let saved = styles.sheets
        if let styleSheets { styles.sheets = styleSheets }
        defer { styles.sheets = saved }
        if styles.remRuntime { styles.rem = rootRem }
        var paints: [AttributePaint] = []
        for target in targets.values {
            guard let paint = attributePaint(target) else { return false }
            paints.append(paint)
        }
        flushScheduled = false
        commitPending = false
        flushes &+= 1
        flushDepth += 1
        defer { flushDepth -= 1 }
        restyled = []
        #if DEBUG
        syncedBoxes = 0
        #endif
        var svg = geometryDrawings
        geometryDrawings = [:]
        let now = NNLayoutAnimations.now()
        var painted = false
        for change in paints {
            let el = change.el
            guard let old = el.style else { continue }
            el.rules = change.rules
            el.styleDirty = false
            el.varReads = change.reads
            if !change.playOnly { styleComputes &+= 1 }
            if !change.rules.dependency.isDisjoint(with: [.siblings, .relatives]) { el.styleParentElement?.hasStructuralChildren = true }
            var s = change.style
            if s == old { continue }
            if change.playOnly, el.autoRatioCascade != nil {
                el.autoRatioCascade?.style[.animationPlayState] = s[.animationPlayState]
                el.autoRatioCascade?.style.important = s.important
            }
            if change.playOnly, !(s[.animationName].list ?? []).contains(where: { $0.keyword != "none" }) {
                el.style = s
                continue
            }
            if change.playOnly { layoutAnimations.restorePaintBase(el, &s) }
            layoutAnimations.restyle(el, old: old, new: s, table: styles, now: now)
            s = layoutAnimations.paintStyle(el, s, parent: el.styledParent, env: env)
            el.style = s
            restyled.insert(ObjectIdentifier(el))
            if NNSVGAnimation.isContent(el.tag, parent: el.parent?.tag) {
                if let outer = el.closest({ $0.tag == "svg" && !NNSVGAnimation.isContent($0.tag, parent: $0.parent?.tag) }) {
                    svg[ObjectIdentifier(outer)] = outer
                }
            } else if let box = el.box, box.placement != nil {
                box.view.apply(s, table: styles)
                if let end = box.view.stackingUntil, end.isFinite { applyAgain(el, at: end) }
                stacking.note(box, s)
                syncSVGReferences(el, box, s)
                if box.kind == .text, old[.color] != s[.color] || old[.colorFilter] != s[.colorFilter] {
                    box.textDirty = true
                    syncText(el, box, s)
                }
                painted = true
            }
        }
        for outer in svg.values {
            if let s = outer.style, let view = hostedView(for: outer) as? NNInlineSVGView {
                view.update(style: s)
                if let box = outer.box {
                    view.filteredAncestorsRedraw()
                    NNBackdropView.contentChanged(in: box.view)
                }
            }
        }
        if painted {
            stacking.update(document: self)
            dragging?.didFlush()
            motionScrolling?.didFlush()
        }
        NotificationCenter.default.post(name: Self.didLayout, object: self)
        return true
    }

    // A client can remove a data attribute on every drag, even when it never set it.
    static func removesAbsentDataAttribute(_ el: NNElement, _ changes: [String: NNValue?]) -> Bool {
        guard changes.count == 1, let (key, value) = changes.first else { return false }
        return value == nil && el.id > 0 && key.hasPrefix("data-") && el.props[key] == nil
    }

    /// Keep a commit's layout pass if it could finish earlier work.
    var canSkipEmptyCommit: Bool {
        flushes > 0 && !flushScheduled && !commitPending && flushDepth == 0 && syncDepth == 0 &&
            movedOut.isEmpty && pendingStarts.isEmpty && pendingDialog == nil &&
            formStatesDirty.isEmpty && formGroupsDirty.isEmpty && !virtual.updating &&
            !virtual.lists.contains { $0.firstRound == round }
    }

    /// True when the document has pending dirty style/layout work (guards redundant viewDidLayoutSubviews flushes).
    var needsFlush: Bool {
        !canSkipEmptyCommit || root?.styleDirty == true || root?.box == nil || root?.box?.needsSync == true
    }

    /// React echoing a controlled text control's own live value back via setProps([value]) needs no restyle or layout
    /// unless CSS reads the value via a selector or attr(), or a form pseudo-class flips. Returns true when applied with no flush.
    func applyControlledTextValueEcho(_ el: NNElement, _ changes: [String: NNValue?]) -> Bool {
        guard changes.count == 1, let value = changes["value"] ?? nil,
              el.tag == "input" || el.tag == "textarea",
              let control = hostedViews[ObjectIdentifier(el)] as? NNTextControl,
              let sanitized = control.sanitizedText(value), sanitized == control.value,
              !el.declarationReadsValue, !styles.usedAttributes.contains("value"), !styles.hasProps.contains("value") else { return false }
        if el.id < 0, el.renderedProps == nil { el.renderedProps = el.props }
        el.props["value"] = value
        control.noteSyncedProps()
        let wasScheduled = flushScheduled
        NNForms.statesMayChange(el, in: self, now: true)
        return !el.styleDirty && (wasScheduled || !flushScheduled)
    }

    /// `nil` values remove props.
    public func setProps(_ el: NNElement, _ changes: [String: NNValue?]) {
        if applyControlledTextValueEcho(el, changes) { return }
        if Self.removesAbsentDataAttribute(el, changes) || updateGeometry(el, changes) || queueAttributes(el, changes) { return }
        // A policy change can leave both the CSS and the number of rows unchanged.
        if changes.keys.contains("data-native-virtual-list") { el.listCheckedCount = -1 }
        let wasOpen = changes.keys.contains("open") && (el.tag == "details" || el.tag == "dialog") ? el.styleAttribute("open") != nil : nil
        let overlayWasOpen = el.tag == "nn-overlay" && changes.keys.contains("open") ? NNFocus.isOpenOverlay(el) : nil
        if el.id < 0, el.renderedProps == nil { el.renderedProps = el.props } // (the server's, for a re-render: NNTreePatch)
        // a relation class removed: what `.dark .x` / `group-hover:` matched below or after it restyles too
        let previousClasses = changes["className"] != nil ? el.classList : nil
        let hadRelation = changes["className"] != nil && !styles.relationClasses.isEmpty && el.classList.contains(where: styles.relationClasses.contains)
        let readsOthers = { el.classList.contains(where: self.styles.relationHasOthersClasses.contains) } // (hasReadersChanged)
        let hadOthersClass = changes["className"] != nil && readsOthers()
        for (k, v) in changes { el.props[k] = v }
        if let wasOpen, wasOpen != (el.styleAttribute("open") != nil) { // DOM/NNDetails, DOM/NNTopLayer
            if el.tag == "details" { detailsOpenChanged(el) } else if wasOpen { topLayer.openRemoved(el) }
        }
        if changes["$nnTrigger"] != nil { overlays.propsChanged(el, changes) }
        if el.tag == "input" || el.tag == "textarea" || el.tag == "select" { NNForms.statesMayChange(el, in: self) } // `required`, `placeholder`…
        (hostedViews[ObjectIdentifier(el)] as? NNFormControl)?.syncProps() // value, checked: now, box or not (Android: setProps)
        if el.tag == "option", let select = el.parent?.closest({ $0.tag == "select" }) { NNForms.statesMayChange(select, in: self) } // its :default
        if el.tag == "button" || el.tag == "input", changes.keys.contains("type") || changes.keys.contains("form") { // a form's default button
            NNForms.groupsMayChange(from: el.parent, in: self)
            NNForms.groupsMayChange(from: NNForms.form(of: el, in: self), in: self)
        }
        if el.tag == "fieldset", changes.keys.contains("disabled") { NNForms.fieldsetDisabledChanged(el, in: self) }
        if let overlayWasOpen, overlayWasOpen != NNFocus.isOpenOverlay(el) { NNFocus.overlayOpenChanged(el, in: self) } // a shim's dialog: DOM/NNFocus
        if changes["$nnSlider"] != nil { sliders[ObjectIdentifier(el)]?.configure() }
        if el.platformLook == .switch { platformLooks.sync(el) } // aria-checked, disabled (Forms/NNPlatformLook)
        if changes.keys.contains("$nnCarousel") { el.box?.view.carouselChanged() } // DOM/NNCarousel
        if changes["$events"] != nil {
            layoutAnimations.eventsChanged(el)
            endListeners(el, NNAnimationEnds.mask(el.props["$events"]?.array))
        }
        if changes.keys.contains("$layout") { projection.update(el, changes["$layout"] ?? nil) } // before the commit's layout
        if changes["$layoutTick"] != nil { layoutProjection?.groupTicked(el) } // a Reorder group's items (before the layout too)
        if changes.keys.contains("$mv") || changes.keys.contains("$drag") { motionValuesChanged(el) } // DOM/NNDrag, NNMotionScroll
        if changes["className"] != nil {
            el.rules = nil
            for c in el.styleChildElements { c.rules = nil; c.styleDirty = true }
        }
        updateInlineStyle(el)
        el.styleDirty = true
        if changes["dir"] != nil { autoDirectionMayChange(el) } // a dir of its own takes it out of (or puts it in) an auto ancestor's text
        if el.tag == "html", let theme = styles.darkRoot, changes[theme.attribute == "class" ? "className" : theme.attribute] != nil {
            let e = env; env = e // <html>'s own theme changed (rootIsDark)
        }
        let related = styles.invalidation.related
        if !related.isEmpty {
            for key in changes.keys {
                if let routes = related[key] { invalidateRelated(el, routes) }
            }
            if let previousClasses {
                for name in Set(previousClasses).symmetricDifference(el.classList) {
                    if let routes = related["." + name] { invalidateRelated(el, routes) }
                }
            }
        }
        if changes.count == 1, let attr = changes.keys.first, styles.subtreeAttributes.contains(attr) {
            markSubtreeDirty(el)
        } else {
            relativesChanged(el, attributes: hadRelation || !styles.relationAttributes.isEmpty && changes.keys.contains(where: styles.relationAttributes.contains))
        }
        if !styles.hasProps.isEmpty, let parent = el.parent, changes.keys.contains(where: styles.hasProps.contains) {
            hasReadersChanged(above: parent, others: hadOthersClass || changes.keys.contains {
                styles.relationHasOthersProps.contains($0) && ($0 != "className" || readsOthers())
            })
        }
        if el.tag == "source" { pictureChanged(el.parent) } // DOM: imageURL
        contentChanged(el, styleOnly: changes.count == 1 && changes.keys.contains("style"))
        svgChanged(el)
    }

    public func setText(_ el: NNElement, _ text: String) {
        let old = el.text
        guard old != text else { return }
        el.text = text
        if el.letterSkip > 0 || el.parent?.floatedLetter != nil { floatedLetterTextChanged(el) }
        autoDirectionMayChange(el.parent)
        contentChanged(el, oldText: old)
        svgChanged(el.parent)
    }

    /// Op 8: hide/unhide (Suspense fallback, Activity) without removing.
    public func setHidden(_ el: NNElement, _ hidden: Bool) {
        guard el.isHidden != hidden else { return }
        el.isHidden = hidden
        el.styleDirty = true
        contentChanged(el)
        svgChanged(el)
    }

    /// The native view hosted in `el`'s box (an override's view, a form control).
    func hostedView(for el: NNElement) -> UIView? { hostedViews[ObjectIdentifier(el)] }

    /// Hosts a native view (override components) in `el`'s box, measured by Yoga via `sizeThatFits`.
    public func setHostedView(_ hosted: UIView?, for el: NNElement) {
        el.box = nil // the box kind changes
        hostedViews[ObjectIdentifier(el)] = hosted
        el.styleDirty = true
        contentChanged(el)
    }

    /// Pressed state: `active` plus `hover` (touch devices have no hover; styles.md §3.6), on the element and its
    /// ancestors like CSS `:hover`/`:active`. Applied immediately so feedback lands in the touch's frame. A press on an
    /// in-app link also lets the delegate prefetch its page (next/link prefetches on touch start too).
    public func setPressed(_ el: NNElement, _ pressed: Bool) {
        let signpost = NNSignposts.poi.beginInterval("press")
        defer { NNSignposts.poi.endInterval("press", signpost) }
        if let held = tapPress { tapPress = nil; if pressed || held !== el { setPressed(held, false) } } // a new press ends a tap's
        if pressed { pressedAt = CACurrentMediaTime() }
        if pressed { // a touch: script focus is not :focus-visible now; a touch outside the focused element blurs it (DOM/NNFocus)
            pointerInput = true
            focusStart = el
            if let f = focusedElement, el.closest({ $0 === f }) == nil, !(NNForms.control(f, in: self)?.isField ?? false) { NNFocus.blur(self) }
        }
        if pressed, let link = el.closest({ $0.tag == "a" && $0.href != nil }), let href = link.href, URL(string: href)?.scheme == nil {
            delegate?.document(self, prefetch: href, from: link)
        }
        if pressed, let (haptic, _) = NNHaptics.activation(el) { NNHaptics.prepare(haptic) } // DOM/NNHaptics
        // A press often changes only opacity. Reuse the validated paint pass on a clean
        // document. Related selectors call setNeedsFlush, cancelling the local pass.
        // Never let an earlier attribute batch hide this press or a pending layout.
        attributeTargets = needsFlush ? nil : [:]
        var e: NNElement? = el
        let hoveredChain = hovered.map { h in Set(sequence(first: h, next: \.parent).map(ObjectIdentifier.init)) } ?? []
        while let cur = e {
            let before = cur.state
            if pressed { cur.state.formUnion([.hover, .active]) } else {
                cur.state.remove(.active)
                if !hoveredChain.contains(ObjectIdentifier(cur)) { cur.state.remove(.hover) } // a pointer still over it
            }
            if cur.state != before {
                if cur.rules?.readsState(before.symmetricDifference(cur.state)) == true {
                    cur.styleDirty = true
                    if (Self.attributeHosts.contains(cur.tag) || cur.tag == "button" || cur.tag == "a"),
                       cur.virtual == nil, hostedView(for: cur) == nil, cur.props["data-nn-primitive"] == nil {
                        attributeTargets?[ObjectIdentifier(cur)] = AttributeTarget(element: cur, playOnly: false)
                    } else { attributeTargets = nil }
                }
                stateChanged(cur, from: before)
            }
            e = cur.parent
        }
        flush()
    }

    /// A tap's press released at its lift (NNDocumentView; Android NNInput): its look stays until `minimumActive` after it
    /// showed (Blink's kMinimumActiveInterval: Chrome 158 keeps `:active` ~133 ms after a 60 ms tap's lift), so a tap
    /// quicker than the press look's delay (an overflow box's, the page's touch delay) still shows it, as it did when
    /// every press showed at the down (edge-watchlist-latency fix). The next press ends it at once. Android: NNDocument.kt
    /// (lockstep).
    static let minimumActive: TimeInterval = 0.15
    private var pressedAt: TimeInterval = 0
    /// The tap whose press stays (releaseTap).
    private var tapPress: NNElement?

    func releaseTap(_ el: NNElement) {
        let left = pressedAt + Self.minimumActive - CACurrentMediaTime()
        guard left > 0.004 else { return setPressed(el, false) }
        tapPress = el
        DispatchQueue.main.asyncAfter(deadline: .now() + left) { [weak self, weak el] in
            guard let self, let el, self.tapPress === el else { return }
            self.tapPress = nil
            self.setPressed(el, false)
        }
    }

    /// The element under an iPad's pointer (NNPointer), nil when it left: it and its ancestors are `:hover`.
    private(set) weak var hovered: NNElement?

    /// `payload`: the pointer's position (NNPointer); the elements it left get `pointerLeave` (innermost first) and those
    /// it entered `pointerEnter` (outermost first), each its own target with `pointerType: "mouse"`, as Chrome sends a
    /// mouse's (Motion's whileHover / onHoverStart listen to them; islands' React handlers get them directly,
    /// dom-element.js). Android: NNDocument.kt setHovered (lockstep).
    func setHovered(_ el: NNElement?, payload: [String: Any] = [:]) {
        guard el !== hovered else { return }
        let old = hovered.map { Array(sequence(first: $0, next: \.parent)) } ?? []
        let new = el.map { Array(sequence(first: $0, next: \.parent)) } ?? []
        hovered = el
        let keep = Set(new.map(ObjectIdentifier.init))
        let had = Set(old.map(ObjectIdentifier.init))
        var mouse = payload
        mouse["pointerType"] = "mouse"
        let left = old.filter { !keep.contains(ObjectIdentifier($0)) }, entered = new.filter { !had.contains(ObjectIdentifier($0)) }.reversed()
        // Entering another child of the same Link does not signal a new intent.
        if let link = entered.last(where: { $0.tag == "a" && ($0.isClientLink || $0.props["$nnLink"] == .bool(true)) }),
           let href = link.href, URL(string: href)?.scheme == nil {
            delegate?.document(self, prefetch: href, from: link)
        }
        NNEventLoop.afterEvent { [weak self] in
            guard let self else { return }
            for cur in left { self.dispatch("pointerLeave", at: cur, payload: mouse, bubbles: false) }
            for cur in entered { self.dispatch("pointerEnter", at: cur, payload: mouse, bubbles: false) }
        }
        func set(_ cur: NNElement, _ on: Bool) {
            let before = cur.state
            if on { cur.state.insert(.hover) } else { cur.state.remove(.hover) }
            guard cur.state != before else { return }
            if cur.rules?.dependency.contains(.state) == true { cur.styleDirty = true }
            stateChanged(cur, from: before)
        }
        for cur in old where !keep.contains(ObjectIdentifier(cur)) && !cur.state.contains(.active) { set(cur, false) }
        for cur in new { set(cur, true) }
        flush()
    }

    // MARK: - Events

    /// One serial per dispatched event (`$nnEvent`): islands run an event's whole path on its first call.
    private static var eventSerial = 0
    static func nextEventSerial() -> Int { eventSerial &+= 1; return eventSerial }
    /// The touch's pointerdown was prevented: its tap sends no mousemove/mousedown/mouseup (NNDocument.pointer).
    var pointerDownPrevented = false
    /// The touch's touchstart or touchend was prevented: its tap sends no mouse events and no click (NNDocument.pointer).
    var touchPrevented = false
    /// The last tap's compatibility mouse, independent of CSS hover and the touch pointer.
    weak var tapMouseTarget: NNElement?

    /// Dispatches a click on `target` (bubbling through the delegate), then runs the link default action.
    /// A disabled form control (`disabled`, or inside a disabled fieldset) and its contents get no click at all, as in
    /// browsers (React DOM also skips their `onClick`). `scripted`: JS's `el.click()` (Forms/NNFormsBridge "click"), no
    /// tap: no light dismiss or outside press, haptic, or keyboard dismissal (NNForms.activate).
    private static var clickDepth = 0, clickHaptic = false
    /// Chrome targets <html> below the page content. Press the root there for document listeners, an open
    /// overlay's outside press or a mouse exit from the last tap. Used by NNDocumentView and Automation
    /// `tap --at`. Android does the same in NNInput's hit test.
    var pressedBelowContent: NNElement? {
        NNIslandsRuntime.shared.documentEvents.isEmpty && !overlays.hasOpen && tapMouseTarget == nil ? nil : root
    }
    /// The agent's point tap on no element, `hit` being the view a finger there lands on (NNInspector.fingerHit): the
    /// same press only when that is the page (this document's view, or the page's scroll view below the content, which
    /// forwards to it: what NNDocumentView.touchesBegan sees), not native views over it (the dev pill, a tab or
    /// navigation bar), which take a finger's tap themselves (MAIN 911fbc17d2 closed an open popover there).
    func pressedBelowContent(hit: UIView?) -> NNElement? {
        guard let hit, hit.isDescendant(of: view) || (hit as? NNPageScrollView)?.page === view else { return nil }
        return pressedBelowContent
    }

    public func click(_ target: NNElement, payload: [String: Any] = [:], scripted: Bool = false) {
        var target = target
        if !scripted {
            MainActor.assumeIsolated { NNKeyboardTrace.mark("click \(target.tag)") }
            MainActor.assumeIsolated { NNWebIslands.shared.nativeClick() } // a web island's focused field blurs, as a tap outside it does (focus.js)
            if !topLayer.entries.isEmpty, topLayer.click(target) { return } // light dismiss; inert content (DOM/NNTopLayer)
            target = target.tag == "::backdrop" ? target.parent ?? target : target
            lastClicked = target
            if overlays.outsidePress(target) { return } // an open inline overlay closes (Presentation/NNOverlays)
        }
        if let control = target.closest({ ["button", "input", "select", "textarea"].contains($0.tag) }),
           NNForms.isDisabled(control) { return }
        // its haptic (DOM/NNHaptics): one per activation, a label's click on its control included
        if Self.clickDepth == 0 { Self.clickHaptic = scripted }
        if !Self.clickHaptic, let (haptic, reason) = NNHaptics.activation(target) { Self.clickHaptic = true; NNHaptics.play(haptic, reason) }
        Self.clickDepth += 1
        defer { Self.clickDepth -= 1 }
        var result: NNEventResult = []
        var e: NNElement? = target
        var event = payload
        event["$nnTarget"] = target.id // one event for the whole bubbling: target, and whether it was prevented
        event["$nnEvent"] = Self.nextEventSerial()
        while let cur = e, let delegate {
            let r = delegate.document(self, dispatch: "click", to: cur, payload: event)
            result.formUnion(r)
            if r.contains(.stopPropagation) { break }
            if r.contains(.preventDefault) { event["$nnPrevented"] = true }
            e = cur.parent
        }
        guard !result.contains(.preventDefault), !activateSummary(target), !topLayer.invoke(target), // DOM/NNDetails, DOM/NNTopLayer
              !NNForms.activate(target, in: self, scripted: scripted), // form elements: Forms/NNForms.swift
              let link = target.closest({ $0.tag == "a" && $0.href != nil }), let href = link.href else { return }
        if let url = URL(string: href), let scheme = url.scheme, !scheme.isEmpty {
            if delegate?.document(self, open: url) != true { NNOpenOutside.open(url) }
        } else {
            delegate?.document(self, navigate: href, from: link)
        }
    }

    /// Frames (in `view` coordinates) of an element: its box, or the line pieces of an inline element.
    public func frames(of el: NNElement) -> [CGRect] {
        if let v = el.boxView { return [v.convert(v.bounds, to: view)] }
        // an element of an inline svg (no box of its own): what it draws (getBoundingClientRect of a tick label)
        if let svg = NNInlineSVGView.of(el) { return svg.drawnBounds(of: el, own: false).map { [svg.convert($0, to: view)] } ?? [] }
        guard let owner = Self.layoutParent(of: el).flatMap(Self.boxOwner)?.box else { return [] } // (a details' body: its ::details-content box)
        let texts = owner.kind == .text ? [owner] : owner.items.filter(\.isAnonymous)
        let lines = texts.flatMap { box -> [CGRect] in
            guard let tv = box.view as? NNTextView, let text = box.text else { return [] }
            return text.rects(forElement: el.id, width: tv.contentRect.width).map { tv.convert($0.offsetBy(dx: tv.contentRect.minX, dy: tv.contentRect.minY), to: view) }
        }
        // a split inline (splitPieces): and its blocks, each a fragment as wide as the container's content box (Blink's
        // block-in-inline), moved by the inline's relative offset
        guard let pieces = el.split?.pieces, let container = owner.owner else { return lines } // (as of its last sync)
        let ov = owner.view
        let edge = { (e: YGEdge) in CGFloat(YGNodeLayoutGetPadding(owner.yoga, e) + YGNodeLayoutGetBorder(owner.yoga, e)) }
        let content = ov.convert(ov.bounds.inset(by: UIEdgeInsets(top: 0, left: edge(.left), bottom: 0, right: edge(.right))), to: view)
        return lines + pieces.compactMap { p -> CGRect? in
            guard p !== el, let v = p.boxView else { return nil }
            let r = v.convert(v.bounds, to: view), shift = splitCarry(p, in: container, lastSync: true).shift.x
            return CGRect(x: content.minX + shift, y: r.minY, width: content.width, height: r.height)
        }
    }

    /// The next/link links and next/form forms (an island's carry `$nnLink`) in document order, for the link scan
    /// (NNScreenController.scanLinksNow, every 100 ms of a scroll). A virtual list is walked through its built rows only:
    /// a link in another row is nowhere (`linkFrames`), and a client list's rows are all elements (10,000 rich rows:
    /// ~100,000, ~10 ms of the main thread per scan). Android: NNDocument.eachLink.
    func eachLink(_ body: (NNElement) -> Void) {
        guard let root else { return }
        var stack = [root]
        while let el = stack.popLast() {
            stack.append(contentsOf: (el.virtual?.builtRows ?? el.children).reversed()) // document order: links nearer the top prefetch first
            if el.tag == "a" || el.tag == "form", el.isClientLink || el.props["$nnLink"] == .bool(true) { body(el) }
        }
    }

    /// Where a link is for the link scan (NNScreenController.prefetchVisibleLinks): its frames, else (an inline link with
    /// no box and no text of its own, around a server slot's children) its nearest box's, as Android's scan, climbing
    /// only through inline / contents elements: a link in a row a virtual list has not built, or under display: none,
    /// is nowhere (it was placed by the list's box: every row's link prefetched at launch).
    func linkFrames(of el: NNElement) -> [CGRect] {
        // (a hidden subtree keeps its views: a link in it is nowhere, as next/link's IntersectionObserver sees it)
        var up: NNElement? = el
        while let cur = up { if cur.isHidden || cur.style?.display == "none" { return [] }; up = cur.parent }
        let frames = frames(of: el)
        guard frames.isEmpty else { return frames }
        var e: NNElement? = el
        while let cur = e, cur.boxView == nil {
            guard cur.box != nil || (cur.parent?.virtual == nil && !cur.isHidden && ["inline", "contents"].contains(cur.style?.display)) else { return [] }
            e = Self.layoutParent(of: cur)
        }
        guard let v = e?.boxView else { return [] }
        return [v.convert(v.bounds, to: view)]
    }

    /// The element under `point` (in `view` coordinates): the innermost inline element for text.
    public func element(at point: CGPoint) -> NNElement? { element(at: point, in: view) }

    /// The element under `point` in `host` coordinates (`view` or `fixedView`).
    func element(at point: CGPoint, in host: UIView) -> NNElement? {
        var v = host.hitTest(point, with: nil)
        while let cur = v, !(cur is NNBoxView) { v = cur.superview }
        guard let boxView = v as? NNBoxView, let box = boxView.box, let owner = box.owner else { return nil }
        // an inline svg: the shape painted under the point (its onClick, :hover, :active), else the svg
        if let svg = box.hostedView as? NNInlineSVGView { return svg.element(at: svg.drawnPoint(point, from: host)) ?? owner }
        if let tv = boxView as? NNTextView, let text = box.text {
            let local = tv.drawnPoint(point, from: host) // where hitSubview found it: a link in a moving marquee as drawn
            let content = CGPoint(x: local.x - tv.contentRect.minX, y: local.y - tv.contentRect.minY)
            if let id = text.elementId(at: content), let inline = elements[id] { return inline }
        }
        // a ::before / ::after box is its element's, as events target the originating element on the web (a ::backdrop
        // box until `click` has seen it: a tap on it may light-dismiss its dialog, DOM/NNTopLayer)
        return (owner.isPseudo && owner.tag != "::backdrop") || owner.tag == Self.detailsContentTag ? owner.parent : owner
    }

    // MARK: - Flush: styles → boxes → layout

    public func setNeedsFlush() {
        attributeTargets = nil
        guard !virtual.updating else { return } // rows a virtual list builds are laid out by it
        scheduleFlush()
    }

    private func scheduleFlush() {
        guard !flushScheduled else { return }
        flushScheduled = true
        DispatchQueue.main.async { [weak self] in if self?.flushScheduled == true { self?.flush() } }
    }

    /// A geometry read from JS (Forms/NNFormsBridge "rect", "style"…) sees the tree React committed, as a browser's
    /// forced layout: an islands commit not laid out yet (the mount batch's: every other commit is laid out when it
    /// arrives) is flushed now, and UIKit's pending layout of its views runs (scroll views take their content size and
    /// bounds there: scrollTo clamps with them). Anything else answers from the last layout: one flush until the next
    /// commit, and a flush native scheduled (images, animations) keeps its turn, so observers' checks never force one.
    /// Android: NNDocument.flushForRead (lockstep).
    func flushForRead() {
        guard commitPending && flushDepth == 0 else { return }
        let before = flushes
        readingLayout = true
        flush()
        readingLayout = false
        if flushes == before &+ 1 { measuredFrame = root?.box }
        view.layoutIfNeeded()
        fixedView.layoutIfNeeded()
        if modalView.superview != nil { modalView.layoutIfNeeded() }
    }

    /// Like Android's finishFrame, reuse only a single, still-current geometry pass.
    /// UIKit already has the measured views. Keep the final observer notification.
    func finishFrame() {
        guard let box = measuredFrame, box === root?.box, !needsFlush,
              positionChanged.isEmpty, layoutAnimations.isEmpty, layoutProjection?.isEmpty != false,
              anchors.isEmpty, topLayer.entries.isEmpty, !overlays.hasOpen, !routeSheets.hasSlots,
              toasters.toaster == nil, !styles.hasStarting || !virtual.lists.contains(where: { $0.firstRound == nil })
        else {
            for list in virtual.lists { list.noteLiveFrame() }
            return flush()
        }
        invalidateMeasuredFrame()
        finishTextVisibility()
        NotificationCenter.default.post(name: Self.didLayout, object: self)
    }

    /// Probe: `NNFlush ms=… restyled=…` per top-level flush in the log (launch argument `-NNFlushTrace YES`).
    #if NN_STRIP_DIAGNOSTICS
    static var flushTrace: Bool { false } // plain release builds (build-direct.sh)
    #else
    static let flushTrace = UserDefaults.standard.bool(forKey: "NNFlushTrace")
    #endif

    /// Posted after a layout pass and when content scrolls (web/observers.js: ResizeObserver, IntersectionObserver).
    static let didLayout = Notification.Name("NNDocumentDidLayout")

    /// Restyles and redraws only the affected SVG content subtrees and their outer `<svg>` views without running a full
    /// document sync/layout/observer pass. Returns false when a full flush is needed instead.
    func flushSVG(_ elements: [NNElement]) -> Bool {
        guard flushDepth == 0, syncDepth == 0, !flushScheduled, !commitPending, movedOut.isEmpty,
              positionChanged.isEmpty, root != nil, env.width > 0 else { return false }
        let referenced: Set<String> = ["defs", "symbol", "linearGradient", "radialGradient", "pattern", "marker", "clipPath", "mask", "filter"]
        let checkRefs = !svgDependents.isEmpty
        var svgs: [ObjectIdentifier: (NNElement, NNBox, NNInlineSVGView)] = [:]
        var targets: [NNElement] = []
        for el in elements {
            guard el.styleDirty else { continue }
            var cur: NNElement? = el
            var outer: NNElement?
            while let x = cur {
                if referenced.contains(x.tag) || (checkRefs && x.props["id"] != nil) { return false }
                if !NNSVGAnimation.isContent(x.tag, parent: x.parent?.tag) { outer = x; break }
                cur = x.parent
            }
            guard let svgEl = outer, svgEl.tag == "svg", svgEl.style != nil, let box = svgEl.box,
                  let svgView = hostedViews[ObjectIdentifier(svgEl)] as? NNInlineSVGView else { return false }
            svgs[ObjectIdentifier(svgEl)] = (svgEl, box, svgView)
            targets.append(el)
        }
        if targets.isEmpty { return true }
        flushDepth += 1
        defer { flushDepth -= 1 }
        let shownSheets = styles.sheets
        if let styleSheets { styles.sheets = styleSheets }
        defer { styles.sheets = shownSheets }
        if styles.remRuntime { styles.rem = rootRem }
        restyled = []
        sharedStyles = NNSharedStyles()
        for el in targets where el.styleDirty {
            let p = el.parent
            resolveStyles(el, parent: p?.style, layoutParentDisplay: p?.style?.display, force: false, containers: NNContainers())
        }
        sharedStyles = nil
        for (_, (svgEl, box, svgView)) in svgs {
            guard let s = svgEl.style else { return false }
            svgView.update(style: s)
            if NNBoxView.dropPictures > 0 { box.view.dropPictureAncestorsRedraw() }
            NNBackdropView.contentChanged(in: box.view)
        }
        return true
    }

    /// Brings styles, boxes, layout and frames up to date synchronously (no-op until the viewport is known).
    public func flush() {
        invalidateMeasuredFrame()
        #if DEBUG
        NNVirtualList.logRoute = NNScreenController.of(self)?.route // (the dev log's lines name it)
        #endif
        // asked for in the middle of the boxes' walk: UIKit lays out on the spot when a box dropped there takes the first
        // responder's view out of the window (the keyboard hides: the screen's viewDidLayoutSubviews → layoutDocument), or
        // a callback the walk sets off flushes. A flush there would start over with the walk's state half built (its
        // positioning lists, container counts, the items arrays being replaced: Swift's exclusivity check stopped the
        // app, sheet-sync-exclusivity-crash); it runs once this one is done. (Android: the walk runs on nn-core, where the
        // views' callbacks arrive as posts, never inside it.)
        if syncDepth > 0 { scheduleFlush(); return }
        // Mount batches end with flush(), including attribute-only commits.
        defer { if !readingLayout && flushDepth == 0 { finishTextVisibility() } }
        if flushAttributes() { return }
        // A later edit or failed paint validation promoted the batch to layout.
        for svg in geometryDrawings.values { markNeedsSync(svg) }
        geometryDrawings = [:]
        flushScheduled = false
        commitPending = false
        flushes &+= 1
        flushDepth += 1
        defer { flushDepth -= 1 }
        defer { NotificationCenter.default.post(name: Self.didLayout, object: self) }
        defer { if flushDepth == 1 { anchorAfterLayout() } } // the page keeps its anchor in place (DOM/NNDocument+Anchoring)
        defer { if flushDepth == 1, let p = layoutProjection { p.didUpdate() } } // Motion's layout animations, after the last pass
        defer { if flushDepth == 1, timelineNamesChanged { timelineNamesChanged = false; NNBoxAnimations.timelineNamesChanged() } } // named timelines re-bound (DOM/NNAnimations)
        defer { if flushDepth == 1 { dragging?.didFlush(); motionScrolling?.didFlush() } } // drawn over the CSS just applied (DOM/NNDrag, NNMotionScroll)
        if !movedOut.isEmpty { dropMovedOut() }
        guard let root, env.width > 0 else { contentSize = .zero; return }
        let signpost = NNSignposts.poi.beginInterval("flush")
        defer { NNSignposts.poi.endInterval("flush", signpost) }
        // probe (`-NNFlushTrace YES`, Android's `--ez NNFlushTrace true`): each top-level flush's duration
        let traced = Self.flushTrace && flushDepth == 1 ? CACurrentMediaTime() : 0
        defer { if traced > 0 { NSLog("NNFlush ms=%.2f restyled=%d", (CACurrentMediaTime() - traced) * 1000, restyled.count) } }
        restyled = []
        if flushDepth == 1 { round &+= 1 }
        if flushDepth == 1, !pendingStarts.isEmpty { // starting styles no box took (an inline box, none at all)
            for el in pendingStarts { el.startingStyle = nil }
            pendingStarts = []
        }
        let shownSheets = styles.sheets // this tree's route-scoped sheets (another document may show others)
        if let styleSheets { styles.sheets = styleSheets }
        defer { styles.sheets = shownSheets }
        if styles.remRuntime { styles.rem = rootRem } // this tree's root size (another document's <html> may have another)
        #if DEBUG
        syncedBoxes = 0
        #endif
        // a navigation may bring another <html> (another root layout's, in a segment): the scheme follows it (rootIsDark)
        if let theme = styles.darkRoot, rootIsDark(theme) != env.dark { let e = env; env = e }
        positioning.begin()
        topLayer.begin()
        virtual.lists = []
        queryContainers = []
        sharedStyles = NNSharedStyles()
        NNForms.flushStates(self) // :placeholder-shown, :invalid… of the controls whose values changed
        if !positionChanged.isEmpty { restylePositionDependents() }
        resolveStyles(root, parent: nil, layoutParentDisplay: nil, force: false, containers: NNContainers())
        sharedStyles = nil
        updateCounters()
        updateQuotes()
        spliceGeneration &+= 1
        if svgContentChanged { // svgs that reference SVG elements elsewhere check their signatures (NNInlineSVG)
            svgContentChanged = false
            svgDependents = svgDependents.filter { $0.value.element != nil }
            for d in svgDependents.values { if let e = d.element { markNeedsSync(e) } }
        }
        guard let rootStyle = root.style, rootStyle.display != "none" else {
            root.box = nil
            contentSize = .zero
            return
        }
        let box = ensureBox(root)
        if box.view.superview !== view { view.addSubview(box.view) }
        // what this sync lists for after the layout (calc(% + px) lengths, ratio and percentage minimums): a flush run
        // inside this one's layout (the delegate's: the screen's onLayout → layoutDocument) keeps the outer sync's, which it
        // does not sync again. It dropped them: the launch's kept render laid out without its aspect-ratio box's height
        // and its calc() widths (launch-numbers-first-frame-fix). (The minimums' and collapses' resolves clear theirs.)
        if flushDepth == 1 {
            mixedLengthBoxes = []
            clampedCollapses = []
            percentMinimums = []
            ratioMinimums = []
        }
        inlineBlocks = []
        defer { inlineBlocks = [] }
        restoreDeferredHeights()
        sync(root, box, place: NNYoga.Placement(isRoot: true, viewportHeight: env.height, viewportWidth: env.width), definiteWidth: true)
        layoutPhase(box)
        // a block's min-height or max-height decided its last child's bottom margin otherwise than its last layout:
        // synced and laid out once more with the new decision (kept on the box: later flushes need no second pass)
        if collapsePasses < 1, resolveClampedCollapses() {
            collapsePasses += 1
            defer { collapsePasses -= 1 }
            return flush()
        }
        // layout animations: keyword endpoints (`auto`) measured, the values for this frame set
        if !restyled.isEmpty { layoutAnimations.contentChanged() }
        if layoutAnimations.afterLayout({ layout(box) }) { layout(box) }
        if layoutAnimations.resumeVisibleLoops() { return flush() }
        // anchored boxes placed against their anchors' laid-out boxes: synced and laid out again when that moved them
        // (DOM/NNAnchors; an anchor that is itself anchored settles in a later pass)
        if anchorPasses < 3, anchors.update(self) {
            anchorPasses += 1
            defer { anchorPasses -= 1 }
            return flush()
        }
        // query containers laid out at another size: their dependents restyle, then lay out once more (containment:
        // a container's size does not depend on its content, so this settles; bounded anyway)
        if containerPasses < 2, updateQueryContainers() {
            containerPasses += 1
            defer { containerPasses -= 1 }
            return flush()
        }
        scheduleVirtualFill()
        // overlays: a presentation that changed restyles its parts first (Presentation/NNOverlays); an inline popup
        // placed against its trigger lays out once more with its position and CSS vars
        if routeSheets.decide(), overlayPasses < 3 { // a modal route's slot in the page, or a hand-made modal's card
            overlayPasses += 1
            defer { overlayPasses -= 1 }
            return flush()
        }
        if overlays.decide() { return flush() }
        if overlays.update(), overlayPasses < 3 {
            overlayPasses += 1
            defer { overlayPasses -= 1 }
            flush() // the innermost pass updates the toasts and the backdrops
            return
        }
        routeSheets.update()
        toasters.update()
        NNFocus.flushed(self) // a dialog that opened takes focus (DOM/NNFocus)
        NNLiveRegions.update(self) // what changed in aria-live regions is announced (DOM/NNLiveRegions)
        NNBackdropView.contentChanged() // CSS backdrops drawn from snapshots redraw what changed behind them
        dropContentRedraw()
    }

    /// Boxes synced in this flush with lengths mixing % and px, resolved against their containing blocks.
    private var mixedLengthBoxes: [WeakBox] = []
    /// Blocks synced in this flush whose min-height or max-height decides whether margins collapse through their bottom
    /// (NNIntrinsic.clampedCollapse), and the flush passes run again for them.
    private var clampedCollapses: [WeakBox] = []
    private var collapsePasses = 0

    /// After the layout: each such block's decision from its laid-out content; true when one changed (marked for a sync).
    private func resolveClampedCollapses() -> Bool {
        defer { clampedCollapses = [] }
        var changed = false
        for entry in clampedCollapses {
            guard let box = entry.box, let el = box.owner, let s = el.style, !box.layoutFrame.isNull else { continue }
            let collapse = NNIntrinsic.clampedCollapse(box, s)
            let used = box.clampedCollapse ?? NNIntrinsic.clampedGuess(s)
            box.clampedCollapse = collapse
            guard collapse != used else { continue }
            markNeedsSync(el)
            changed = true
        }
        return changed
    }
    /// Inline-blocks alone on their lines synced in this flush: aligned on their line boxes once laid out
    /// (NNIntrinsic.LineAlignment; a virtual list row, a fixed box and a presented overlay take their own, see
    /// `takeInlineBlocks`).
    private var inlineBlocks: [NNBox] = []
    var inlineBlockCount: Int { inlineBlocks.count }
    /// The floats synced so far and the formatting contexts holding them (DOM/NNFloats).
    let floats = NNFloats.Pass()
    /// Boxes painted in an ancestor's stacking context (DOM/NNStacking).
    let stacking = NNStacking()

    /// The inline-blocks collected from `mark` on (a virtual list row's, which aligns them once it is laid out): they
    /// leave the document's list, whose boxes are aligned after the page's layout.
    func takeInlineBlocks(from mark: Int) -> [NNBox] {
        guard inlineBlocks.count > mark else { return [] }
        defer { inlineBlocks.removeSubrange(mark...) }
        return Array(inlineBlocks[mark...])
    }
    struct WeakBox { weak var box: NNBox? }

    /// A flush's layout: the root's, then again while what Yoga cannot resolve in one layout settles.
    private func layoutPhase(_ box: NNBox) {
        #if !NN_STRIP_DIAGNOSTICS
        let t0 = CACurrentMediaTime()
        defer { NNLayoutBench.phaseMs += (CACurrentMediaTime() - t0) * 1000; NNLayoutBench.phases += 1 }
        #endif
        releaseFlexShares() // (resolveFlexShares gives them again after the layout)
        layout(box)
        // a fieldset's top padding met its rendered legend's height; a second pass when its min-width changed the legend's lines
        for _ in 0..<2 { if resolveLegends() { layout(box) } else { break } }
        if resolveFlexShares() { layout(box) } // a content-sized row's flexible items share its width (NNFlexShares)
        // a calc(% + px) length met its containing block's new size; a nested one (a `calc(80% - 3px)` top in an `h-[calc(100%-16px)]`
        // box, the chart library) meets its block's size only in the pass after the block's
        for _ in 0..<3 { if resolveMixedLengths() { layout(box) } else { break } }
        if resolvePercentMinimums() { layout(box) } // a percentage-width flex item's minimum met its container's width
        if resolveTableMinimums() { layout(box) } // a table's percentage min-width met its containing block's width
        if resolveTableHeights() { layout(box) } // a table box shorter than its rows (stretched in a short flex row)
        for _ in 0..<3 where resolveLineClamps() { layout(box) } // a line-clamp over block children (a discarded box shown again: once more)
        if resolveRatioMinimums() { layout(box) } // an aspect-ratio box's minimum height from its laid-out width
        // a min-/max-height: min-content | max-content | fit-content from the content (again while one changed: nested limits)
        for _ in 0..<4 { let r = resolveIntrinsicHeights(); guard r.measured else { break }; layout(box); guard r.changed else { break } }
        // percentage heights against a stretched or flexed item's laid-out height (an inner level after the outer one)
        var deferred = false
        for _ in 0..<6 where resolveDeferredHeights() { layout(box); deferred = true }
        // a stretch or calc(% + px) length whose containing block such a percentage height sized only now (WPT
        // stretch/cache-miss-002: `height: stretch` in an `inset: 0` box of an `h-full` child of a flexed column item)
        if deferred, resolveMixedLengths() { layout(box) }
        // atomic inlines' percentage heights met their block's height from layout (a stretched flex item's…)
        if resolveAtomicBlockHeights(again: false) {
            layout(box)
            if resolveAtomicBlockHeights(again: true) { layout(box) }
        }
        for _ in 0..<3 where resolveRatioContents() { layout(box) } // an aspect-ratio box over percentage children as tall as its content
    }

    #if !NN_STRIP_DIAGNOSTICS
    /// The layout bench's warm and incremental relayouts (NNLayoutBench.afterLaunch): a flush's layout phase without a sync.
    func relayoutForBench(_ box: NNBox) {
        restoreDeferredHeights()
        layoutPhase(box)
    }
    #endif

    /// Flex items with a percentage width synced in this flush, their container and the automatic minimum they got
    /// (NNIntrinsic.autoMinWidth: the smaller of that width and their content's min-content).
    private var percentMinimums: [(item: WeakBox, container: WeakBox, minimum: Float)] = []

    /// After a layout: the percentage-width flex items' automatic minimums against their containers' widths now; true
    /// when one changed and the document lays out once more.
    private func resolvePercentMinimums() -> Bool {
        defer { percentMinimums = [] }
        var changed = false
        for entry in percentMinimums {
            guard let item = entry.item.box, let container = entry.container.box else { continue }
            let minimum = Float(NNIntrinsic.autoMinWidth(item, containerWidth: Self.lastContentWidth(container)))
            guard abs(minimum - entry.minimum) > 0.01 else { continue }
            YGNodeStyleSetMinWidth(item.yoga, minimum)
            changed = true
        }
        return changed
    }

    /// Tables with a percentage min-width (applyTableMinWidth), kept while they have one.
    var percentMinTables: [WeakBox] = []

    /// After a layout: the percentage min-widths of tables against their containing blocks' widths now; true when one
    /// changed and the document lays out once more.
    private func resolveTableMinimums() -> Bool {
        guard !percentMinTables.isEmpty else { return false }
        percentMinTables.removeAll { $0.box?.table?.minWidthPercent == nil }
        var changed = false
        for entry in percentMinTables { if let box = entry.box, applyTableMinWidth(box) { changed = true } }
        return changed
    }

    /// Block containers whose `-webkit-line-clamp` reaches into block children, checked after every layout while they
    /// have one (resolveLineClamps).
    var lineClampBoxes: [ObjectIdentifier: WeakBox] = [:]

    /// After a layout: a line-clamp over a container's block children (CSS Overflow 4 §4.2, `-webkit-line-clamp`): the
    /// lines of its block formatting context count in document order, through in-flow block children that do not
    /// establish one of their own (the lines of one that does are skipped, as Blink's); the block holding the last line
    /// is clamped there, with an ellipsis when content follows, and the in-flow boxes after it are discarded (not
    /// rendered: Yoga's display none, `continue: discard`), so the container ends with that line. A container whose
    /// clamp meets its own text only is clamped by the text (NNInlineContent). True when the document lays out again.
    private func resolveLineClamps() -> Bool {
        var changed = false
        for (key, entry) in lineClampBoxes {
            guard let box = entry.box, box.owner != nil else { lineClampBoxes[key] = nil; continue }
            let n = box.owner?.style?.lineClamp ?? 0
            var walk = ClampWalk(left: n > 0 && box.items.contains(where: { !$0.isAnonymous }) ? n : nil)
            if walk.left == nil { lineClampBoxes[key] = nil } // no longer one: every text its own clamp again, nothing discarded
            clampLines(box, &walk)
            if let (item, lines) = walk.last, item.text?.clamp(lines, ellipsisAfter: walk.discarded) == true { walk.changed = true; Self.reclamped(item) }
            changed = changed || walk.changed
        }
        return changed
    }

    /// resolveLineClamps' walk: the lines left (nil: no clamp), the text that holds the last line, whether a box after it
    /// was discarded, whether anything changed.
    private struct ClampWalk {
        var left: Int?
        var last: (NNBox, Int)?
        var discarded = false, changed = false, shown = false
    }

    private func clampLines(_ box: NNBox, _ w: inout ClampWalk) {
        for item in box.items where !item.isOutOfFlow && item.floatSide == nil && item !== box.floatSpacer {
            if w.left == 0 { // (hidden too: a text overflowing its 0 × 0 box would still draw)
                w.discarded = true
                if !item.clampDiscarded || YGNodeStyleGetDisplay(item.yoga) != .none { // (a restyle sets it again)
                    YGNodeStyleSetDisplay(item.yoga, .none)
                    (item.clampDiscarded, item.view.isHidden) = (true, true)
                    w.changed = true
                }
                continue
            }
            if item.clampDiscarded { // laid out at 0 × 0 so far: counted after the next layout
                YGNodeStyleSetDisplay(item.yoga, .flex)
                item.clampDiscarded = false
                item.view.isHidden = ["hidden", "collapse"].contains(item.view.style?[.visibility].keyword ?? "")
                (w.changed, w.shown) = (true, true)
            }
            if w.shown || NNFloats.isRoot(item) { continue }
            if item.kind == .text, let text = item.text {
                var clamp = item.owner?.style?.lineClamp ?? 0 // (no clamp walking: its own)
                if let left = w.left {
                    let edge = { (e: YGEdge) in CGFloat(YGNodeLayoutGetPadding(item.yoga, e) + YGNodeLayoutGetBorder(item.yoga, e)) }
                    let count = text.lineCount(width: CGFloat(YGNodeLayoutGetWidth(item.yoga)) - edge(.left) - edge(.right))
                    if count >= left { w.last = (item, left); w.left = 0; continue }
                    (w.left, clamp) = (left - count, 0)
                }
                if text.clamp(clamp, ellipsisAfter: false) { w.changed = true; Self.reclamped(item) }
            } else if item.kind == .container {
                clampLines(item, &w)
            }
        }
    }

    private static func reclamped(_ text: NNBox) {
        text.view.setNeedsDisplay()
        if YGNodeHasMeasureFunc(text.yoga) { YGNodeMarkDirty(text.yoga) }
    }

    /// Table boxes, checked after every layout (resolveTableHeights).
    var tableBoxes: [ObjectIdentifier: WeakBox] = [:]
    var gridBoxes: [ObjectIdentifier: WeakBox] = [:]

    /// Tables' cells/captions and grids' items are Yoga trees of their own: propagate dirty from items up to their
    /// enclosing tables/grids to fixed point before Yoga calculates layout.
    func dirtyContainersOfDirtyParts() {
        var changed = true
        while changed {
            changed = false
            for (key, entry) in tableBoxes {
                guard let box = entry.box, let table = box.table else { tableBoxes[key] = nil; continue }
                guard !YGNodeIsDirty(box.yoga) else { continue }
                let dirty = table.captions.contains { YGNodeIsDirty($0.box.yoga) }
                    || table.sections.contains { $0.rows.contains { $0.tablePart.cells.contains { YGNodeIsDirty($0.box.yoga) } } }
                if dirty { YGNodeMarkDirty(box.yoga); changed = true }
            }
            for (key, entry) in gridBoxes {
                guard let box = entry.box, box.owner != nil, box.kind == .grid else { gridBoxes[key] = nil; continue }
                guard !YGNodeIsDirty(box.yoga) else { continue }
                let dirty = box.items.contains { YGNodeIsDirty($0.yoga) || ($0.kind == .grid && $0.gridLayoutDirty) }
                if dirty { YGNodeMarkDirty(box.yoga); box.gridLayoutDirty = true; changed = true }
            }
        }
    }

    /// After a layout: a table box is never shorter than its rows (CSS 2.1 §17.5.3, Tables 3 §3.10: its height is the
    /// larger of its used height and the grid's): one laid out shorter (`height: 50px`, or stretched in a 50 px flex row:
    /// Chrome 156 keeps the 80 px grid, WPT table-as-item-large-intrinsic-size) gets the grid's height as its minimum,
    /// with its own min-height, kept until its next sync (the style's again: `sync`) or until the grid's height changes. True when one changed and
    /// the document lays out once more.
    private func resolveTableHeights() -> Bool {
        var changed = false
        for (key, entry) in tableBoxes {
            guard let box = entry.box, box.owner != nil, let table = box.table else { tableBoxes[key] = nil; continue }
            guard let s = box.owner?.style, !box.layoutFrame.isNull, s.display == "table" || s.display == "inline-table" else { continue }
            let edges = { (e: YGEdge) in CGFloat(YGNodeLayoutGetPadding(box.yoga, e) + YGNodeLayoutGetBorder(box.yoga, e)) }
            let need = table.naturalHeight + edges(.top) + edges(.bottom)
            if table.appliedMinHeight == 0 ? box.layoutFrame.height + 0.5 >= need : abs(need - table.appliedMinHeight) <= 0.5 { continue }
            let own = CGFloat(s[.minHeight].number ?? 0) // in its box-sizing box, as Yoga's minimum
            let contentBox = s[.boxSizing].keyword == "content-box"
            YGNodeStyleSetMinHeight(box.yoga, Float(max(own, need - (contentBox ? edges(.top) + edges(.bottom) : 0))))
            table.appliedMinHeight = need
            changed = true
        }
        return changed
    }

    /// Content-sized flex rows with flexible items of a declared basis (DOM/NNFlexShares), checked after every layout.
    var flexShareRows: [ObjectIdentifier: WeakBox] = [:]
    /// Boxes synced in this flush whose aspect-ratio gives a minimum height (NNYoga.ratioMinimum).
    private var ratioMinimums: [WeakBox] = []
    /// Flex items stretched to a definite height whose aspect-ratio gives their width (Placement.stretchedHeight): checked
    /// after every layout, as their container's height changes without them syncing.
    private var stretchedRatios: [ObjectIdentifier: WeakBox] = [:]

    /// After a layout: aspect-ratio boxes' minimum heights from their laid-out widths (a width that is not a px length:
    /// auto, a percentage, insets); true when one changed and the document lays out once more. A box with an item of a
    /// percentage height keeps the ratio's height as its height: that height is definite, the percentage resolves against
    /// it (WPT percentage-resolution-004). A flex item stretched to a definite height gets the ratio's width from it: its
    /// width and flex basis with an auto width and basis, and its automatic minimum (Flexbox §4.5: its min-content width
    /// through the ratio; Chrome: two `aspect-square` items in a 30 px wide, 40 px tall row stay 40 × 40).
    private func resolveRatioMinimums() -> Bool {
        defer { ratioMinimums = [] }
        var changed = false
        for (key, entry) in stretchedRatios {
            guard let box = entry.box, let place = box.placement, place.stretchedHeight, box.owner != nil else { stretchedRatios[key] = nil; continue }
            guard let s = box.animatedStyle ?? box.view.style ?? box.owner?.style, !box.layoutFrame.isNull else { continue }
            var height = Float(box.layoutFrame.height) // in its box-sizing box, as the width it gives
            if s[.boxSizing].keyword == "content-box" {
                for e in [YGEdge.top, .bottom] { height -= YGNodeLayoutGetPadding(box.yoga, e) + YGNodeLayoutGetBorder(box.yoga, e) }
            }
            let width = Float(s[.aspectRatio].number ?? 1) * max(height, 0)
            guard box.ratioWidth.isNaN || abs(width - box.ratioWidth) > 0.01 else { continue }
            box.ratioWidth = width
            if s[.width] == .keyword("auto"), s[.flexBasis] == .keyword("auto") { YGNodeStyleSetWidth(box.yoga, width) }
            // (a px width is its specified size suggestion: the ratio is unused, `flex h-[120px] > w-20 aspect-video` stays
            // 80 wide, as in Chrome; it took 213 from the stretched height)
            if Self.autoMinimumWidth(s, place), s[.width] == .keyword("auto") {
                YGNodeStyleSetMinWidth(box.yoga, max(width, box.ratioContentMinimum.isNaN ? 0 : box.ratioContentMinimum))
            }
            changed = true
        }
        for entry in ratioMinimums {
            guard let box = entry.box, let s = box.animatedStyle ?? box.view.style ?? box.owner?.style, !box.layoutFrame.isNull else { continue }
            let contentBox = s[.boxSizing].keyword == "content-box"
            var width = Float(box.layoutFrame.width)
            if contentBox { width -= NNYoga.horizontalEdges(box.yoga) } // (laid out: percentage edges too)
            let minimum = NNYoga.ratioHeight(s, width: max(width, 0))
            // (an in-flow one: an absolute child's percentage resolves against the box, CSS 2.1 §10.5)
            let percentChild = box.items.contains { kid in
                guard !kid.isAnonymous, let k = kid.owner?.style, k[.position] != .keyword("absolute"), k[.position] != .keyword("fixed") else { return false }
                return Self.isPercent(k[.height])
            }
            let fixed = s.isScrollContainer || percentChild
            // a box as tall as its content over the ratio's height keeps that height (resolveRatioContents)
            let pinned = minimum + (contentBox ? 0 : box.ratioExtra)
            // (not a column flex item: Chrome 157 keeps it at the ratio's height, its content overflowing)
            if fixed, !s.isScrollContainer, box.placement?.inFlexColumn != true { ratioContents[ObjectIdentifier(box)] = WeakBox(box: box) } else { dropRatioContent(box) }
            let current = YGNodeStyleGetMinHeight(box.yoga), height = YGNodeStyleGetHeight(box.yoga)
            let same = { (v: YGValue, h: Float) in v.unit == .point && abs(v.value - h) <= 0.01 }
            guard !same(current, minimum) || fixed != same(height, pinned) else { continue }
            YGNodeStyleSetMinHeight(box.yoga, minimum)
            if fixed { YGNodeStyleSetHeight(box.yoga, pinned) } else { YGNodeStyleSetHeightAuto(box.yoga) }
            changed = true
        }
        return changed
    }

    /// Aspect-ratio boxes laid out at their ratio's height for their in-flow percentage children (resolveRatioMinimums'
    /// `fixed`, not scroll containers): checked after every layout, as their content changes without them syncing.
    private var ratioContents: [ObjectIdentifier: WeakBox] = [:]

    /// After a layout: an aspect-ratio box laid out at its ratio's height for its in-flow percentage children is as tall
    /// as its content (CSS Sizing 4 §5.2's automatic minimum, Chrome 157: a 200 px `aspect-square` box over an `h-full`
    /// inline-block is 200 × 207, the strut below it; over `[h-full, 40 px]` 240) while those percentages still resolve
    /// against the ratio's height. The difference goes to its node's bottom padding and height (`ratioExtra`): its
    /// content box keeps the ratio's height, its border box (background, border, the next box's position, an absolute
    /// child's percentage) is the content's. True when one changed and the document lays out once more.
    private func resolveRatioContents() -> Bool {
        var changed = false
        for (key, entry) in ratioContents {
            guard let box = entry.box, box.owner != nil, let s = box.animatedStyle ?? box.view.style ?? box.owner?.style else { ratioContents[key] = nil; continue }
            let n = box.yoga
            guard !box.layoutFrame.isNull, YGNodeStyleGetHeight(n).unit == .point else { continue }
            // an inline-block alone on its line aligned while its percentage height was still `auto` (another flush) keeps
            // that line box's margins: aligned again at its height now, measured after the next layout
            var realigned = false
            for item in box.items where item.lineBox != nil { realigned = NNIntrinsic.align(item) || realigned }
            if realigned { changed = true; continue }
            let extra = box.ratioExtra, contentBox = s[.boxSizing].keyword == "content-box"
            // its width changed without it syncing (its container resized): the ratio's height at the width it has now and
            // its own percentage padding against its containing block's (Yoga's parent's content width), the pins again
            var width = Float(box.layoutFrame.width)
            if contentBox { width -= NNYoga.horizontalEdges(box.yoga) } // (laid out: percentage edges too)
            let minimum = NNYoga.ratioHeight(s, width: max(width, 0))
            var paddingBottom = YGNodeLayoutGetPadding(n, .bottom) - extra
            if case .percent(let p) = s[.paddingBottom], let parent = YGNodeGetParent(n) {
                let inner = YGNodeLayoutGetWidth(parent) - YGNodeLayoutGetPadding(parent, .left) - YGNodeLayoutGetPadding(parent, .right)
                    - YGNodeLayoutGetBorder(parent, .left) - YGNodeLayoutGetBorder(parent, .right)
                paddingBottom = Float(p) / 100 * max(inner, 0)
            }
            if abs(YGNodeStyleGetMinHeight(n).value - minimum) > 0.01 || abs(YGNodeLayoutGetPadding(n, .bottom) - (paddingBottom + extra)) > 0.01 {
                YGNodeStyleSetMinHeight(n, minimum)
                YGNodeStyleSetHeight(n, minimum + (contentBox ? 0 : extra))
                YGNodeStyleSetPadding(n, .bottom, paddingBottom + extra)
                changed = true
                continue
            }
            var bottom: Float = 0
            if box.kind == .text { // its lines (its atomic inlines at their percentages of the ratio's height)
                let edges = YGNodeLayoutGetPadding(n, .left) + YGNodeLayoutGetPadding(n, .right) + YGNodeLayoutGetBorder(n, .left) + YGNodeLayoutGetBorder(n, .right)
                bottom = YGNodeLayoutGetPadding(n, .top) + YGNodeLayoutGetBorder(n, .top)
                    + Float(box.measureContent(maxWidth: max(0, box.layoutFrame.width - CGFloat(edges)), exact: true).height)
            } else {
                for i in 0..<YGNodeGetChildCount(n) {
                    guard let c = YGNodeGetChild(n, i), YGNodeStyleGetPositionType(c) != .absolute, YGNodeStyleGetDisplay(c) != .none else { continue }
                    bottom = max(bottom, YGNodeLayoutGetTop(c) + YGNodeLayoutGetHeight(c) + YGNodeLayoutGetMargin(c, .bottom))
                }
            }
            bottom += paddingBottom + YGNodeLayoutGetBorder(n, .bottom)
            let want = max(0, bottom - (Float(box.layoutFrame.height) - extra))
            guard abs(want - extra) > 0.01 else { continue }
            box.ratioExtra = want
            YGNodeStyleSetPadding(n, .bottom, paddingBottom + want)
            if !contentBox { YGNodeStyleSetHeight(n, YGNodeStyleGetHeight(n).value - extra + want) }
            changed = true
        }
        return changed
    }

    /// A box that no longer takes its content's height over its ratio's (resolveRatioContents): its node's own again.
    private func dropRatioContent(_ box: NNBox) {
        guard ratioContents.removeValue(forKey: ObjectIdentifier(box)) != nil, box.ratioExtra != 0 else { return }
        let contentBox = (box.animatedStyle ?? box.view.style ?? box.owner?.style)?[.boxSizing].keyword == "content-box"
        YGNodeStyleSetPadding(box.yoga, .bottom, YGNodeLayoutGetPadding(box.yoga, .bottom) - box.ratioExtra)
        if !contentBox, YGNodeStyleGetHeight(box.yoga).unit == .point { YGNodeStyleSetHeight(box.yoga, YGNodeStyleGetHeight(box.yoga).value - box.ratioExtra) }
        box.ratioExtra = 0
    }

    /// Boxes with intrinsic height limits or an automatic minimum under a definite percentage basis
    /// (NNYoga.intrinsicHeightLimit): measured after every layout, as their content changes without them syncing.
    private var intrinsicHeights: [ObjectIdentifier: WeakBox] = [:]

    /// After a layout: each such box's intrinsic min- or max-height as its content height at its laid-out width
    /// (NNContentHeight; in its box-sizing box), set on its node. `measured`: the measure lays the box out as a root, so
    /// the document lays out again, and the box that lays out its Yoga root (a grid item's grid…) measures it again
    /// (NNFloats.Pass.dirtyHost). `changed`: a limit took another value, so the measure repeats after that layout (an
    /// outer box's content holds an inner one's limit; the measure ignores the box's own). WPT
    /// block-size-with-min-or-max-content-5: a grid of one 100 px row, `height: 200px; max-height: max-content`, is 100 tall.
    private func resolveIntrinsicHeights() -> (measured: Bool, changed: Bool) {
        var measured = false, changed = false
        for (key, entry) in intrinsicHeights {
            guard let box = entry.box, box.owner != nil, let place = box.placement, let s = box.animatedStyle ?? box.view.style ?? box.owner?.style,
                  NNYoga.intrinsicHeightLimit(s, place) else { intrinsicHeights[key] = nil; continue }
            guard !box.layoutFrame.isNull else { continue }
            var height = NNGridEngine.pass { NNContentHeight(box.yoga, Float(box.layoutFrame.width)) }
            if s[.boxSizing].keyword == "content-box" {
                for e in [YGEdge.top, .bottom] { height -= YGNodeLayoutGetPadding(box.yoga, e) + YGNodeLayoutGetBorder(box.yoga, e) }
            }
            let limit = max(height, 0)
            func same(_ v: YGValue, _ value: Float) -> Bool { v.unit == .point && abs(v.value - value) <= 0.01 }
            if place.percentBasisMinimum || NNYoga.intrinsicSize(s[.minHeight]) {
                var minimum = limit
                if place.percentBasisMinimum {
                    // Flexbox §4.5 caps the content minimum by the specified size and definite maximum.
                    let inner = Double(box.parentBox?.contentSize.height ?? 0)
                    if let h = NNEnvLength.resolve(s[.height], basis: inner) { minimum = min(minimum, Float(h)) }
                    if let h = NNEnvLength.resolve(s[.maxHeight], basis: inner) { minimum = min(minimum, Float(h)) }
                }
                minimum = max(0, minimum)
                changed = changed || !same(YGNodeStyleGetMinHeight(box.yoga), minimum)
                YGNodeStyleSetMinHeight(box.yoga, minimum)
            }
            if NNYoga.intrinsicSize(s[.maxHeight]) { changed = changed || !same(YGNodeStyleGetMaxHeight(box.yoga), limit); YGNodeStyleSetMaxHeight(box.yoga, limit) }
            NNFloats.Pass.dirtyHost(of: box)
            measured = true
        }
        return (measured, changed)
    }

    /// A row flex item's `min-width: auto` is an automatic minimum (Flexbox §4.5) set on its node, whatever its basis and
    /// flex factors (the vendored Yoga grows an item from its flex base size, not from the basis the minimum clamped up,
    /// as CSS §9.7 does: `flex-1` items keep equal shares; wpt-flexgrid-6), with visible overflow and no size containment.
    /// The item loop sets its content's; a stretched aspect-ratio item's is at least its ratio's width
    /// (resolveRatioMinimums).
    static func autoMinimumWidth(_ s: NNComputedStyle, _ place: NNYoga.Placement) -> Bool {
        s[.minWidth] == .keyword("auto") && !s.clips && s[.containerType] == .keyword("normal")
    }

    /// An absolute box's shrink-to-fit width is at least its min-content (CSS 2.1 §10.3.7: min(max(min-content, available),
    /// max-content)), in every parent and against the viewport (placeBlock's fixed branch): Yoga has no min-content, so it is the box's Yoga min-width (AbsoluteLayout lays the
    /// box out in at least that), the larger of it and its min-width, clamped by its max-width (autoMinWidth); a percentage
    /// min- or max-width against its containing block's width (`block`: NNYoga.percentWidthLimits; nil while unknown). Nil
    /// when its width is not shrink-to-fit (a set width, left and right both set: no min-content, CSS 2.1 §10.3.7 rule 5),
    /// for a replaced box (Yoga keeps its rule), or a percentage limit whose containing block is not laid out yet.
    /// When a preferred aspect ratio gives the width (a height, or top and bottom both set) it is not shrink-to-fit: its
    /// only content floor is the automatic minimum (CSS Sizing 4 §5.1: `min-width: auto`, visible overflow), none for a
    /// set min-width (abspos-017: `min-width: 0` keeps the ratio's 100 px over a 200 px child).
    static func absoluteMinimumWidth(_ s: NNComputedStyle, _ box: NNBox, block: CGSize? = nil) -> Float? {
        let blockWidth = block.flatMap { $0.width >= 0 ? $0.width : nil }
        let maxWidth: Bool = { if case .list = s[.maxWidth] { return false }; return !isPercent(s[.maxWidth]) || blockWidth != nil }()
        guard s[.width] == .keyword("auto"), box.kind == .container || box.kind == .text,
              s[.left] == .keyword("auto") || s[.right] == .keyword("auto"), maxWidth else { return nil }
        if (s[.aspectRatio].number ?? 0) > 0, s[.height] != .keyword("auto") || (s[.top] != .keyword("auto") && s[.bottom] != .keyword("auto")),
           s[.minWidth] != .keyword("auto") || s.clips { return nil }
        let specified: Double
        switch s[.minWidth] {
        case .keyword("auto"): specified = 0
        case .number(let m): specified = m
        case .percent(let p) where blockWidth != nil: specified = p / 100 * Double(blockWidth!)
        default: return nil
        }
        return max(Float(specified), Float(NNIntrinsic.autoMinWidth(box, containerWidth: blockWidth)))
    }

    /// A box's content width from its last layout (nil before one).
    static func lastContentWidth(_ box: NNBox) -> CGFloat? {
        let w = box.layoutFrame.width
        guard !box.layoutFrame.isNull, w > 0, w.isFinite else { return nil }
        let e = { (edge: YGEdge) in CGFloat(YGNodeLayoutGetPadding(box.yoga, edge) + YGNodeLayoutGetBorder(box.yoga, edge)) }
        return max(0, w - e(.left) - e(.right))
    }

    /// An absolutely positioned box's static position in its containing block (NNYoga.Placement.staticStart), read only
    /// for a `stretch` size on an axis whose insets are both auto.
    static func staticStart(_ s: NNComputedStyle, _ box: NNBox) -> CGPoint {
        guard s[.position].keyword == "absolute", NNYoga.isStretch(s[.width]) || NNYoga.isStretch(s[.height]) || NNYoga.isStretch(s[.minWidth])
                || NNYoga.isStretch(s[.minHeight]) || NNYoga.isStretch(s[.maxWidth]) || NNYoga.isStretch(s[.maxHeight]) else { return .zero }
        return NNYoga.absoluteBlock(box)?.start ?? .zero
    }

    /// After a layout: boxes whose `calc(% + px)` lengths were resolved against a containing block that has another
    /// size now (or was not laid out yet) get their Yoga style again; true when the document lays out once more.
    func resolveMixedLengths() -> Bool {
        var changed = false
        for entry in mixedLengthBoxes {
            guard let box = entry.box, var place = box.placement, let owner = box.owner, let computed = owner.style else { continue }
            let s = layoutAnimations.layoutStyle(owner, box.tablePart.adjust(computed))
            let block = NNYoga.containingBlock(s, box.yoga, place, box: box), old = place.containingBlock
            let start = Self.staticStart(s, box), oldStart = place.staticStart
            let sized = NNYoga.contentSizedBlock(s, box), resized = sized != place.contentSizedBlock
            guard block != old || start != oldStart || resized else { continue }
            // (only an axis its lengths read: NNYoga.mixedAxis)
            guard resized || block == nil || old == nil || (block!.width != old!.width || start.x != oldStart.x) && NNYoga.mixedAxis(s, place, horizontal: true)
                || (block!.height != old!.height || start.y != oldStart.y) && NNYoga.mixedAxis(s, place, horizontal: false) else { continue }
            place.containingBlock = block
            place.contentSizedBlock = sized
            place.staticStart = start
            box.placement = place
            // (px vertical margins keep what the block flow's collapsing pass gave them: applying the style puts back the declared ones)
            let top = YGNodeStyleGetMargin(box.yoga, .top).value, bottom = YGNodeStyleGetMargin(box.yoga, .bottom).value
            NNYoga.apply(s, to: box.yoga, place)
            // (an absolute box's shrink-to-fit floor again: applying the style put back its declared min-width)
            if s[.position].keyword == "absolute", let minimum = Self.absoluteMinimumWidth(s, box, block: block) {
                YGNodeStyleSetMinWidth(box.yoga, minimum)
            }
            if s[.marginTop].number != nil { YGNodeStyleSetMargin(box.yoga, .top, top) }
            if s[.marginBottom].number != nil { YGNodeStyleSetMargin(box.yoga, .bottom, bottom) }
            changed = true
        }
        return changed // (the boxes stay listed until the next flush's sync: layoutPhase checks them again)
    }

    /// Overflow propagation (CSS Overflow 3 §3.3): <html>'s `overflow` applies to the viewport, and <body>'s instead when
    /// <html>'s is visible, unless either has containment (CSS Contain 2: any type stops it); the box it comes from then
    /// has a used overflow of visible (it neither clips nor scrolls: the screen's scroll view is the viewport, its content
    /// size the document's extent). A viewport `overflow-y` of hidden or clip, from any rule, class, attribute or inline
    /// style, stops the user's pans of the page (`pageLocked`, NNPageScrollView.scrollsPage); scripts still scroll it.
    private func propagateOverflow(_ el: NNElement, _ s: inout NNComputedStyle) {
        let contained = s.display != "none" && !s.containment.isEmpty
        if el.tag == "html" {
            bodyOverflowPropagates[ObjectIdentifier(el)] = !s.clips && !contained
            viewportOverflow.html = !s.clips && !contained ? nil : contained ? "visible" : s[.overflowY].keyword
        } else {
            guard let html = el.parent, html.tag == "html", bodyOverflowPropagates[ObjectIdentifier(html)] == true else { return }
            viewportOverflow.body = contained ? nil : s[.overflowY].keyword
            guard !contained else { return }
        }
        if s.clips { s[.overflowX] = .keyword("visible"); s[.overflowY] = .keyword("visible") }
    }

    /// Elements that got `--native-refresh: auto` (pull-to-refresh, SPEC §10.10), weakly: a page a segment navigation
    /// detached keeps its own for when it shows again.
    private var refreshers: [NNWeakElement] = []
    /// The element that gives the page its pull-to-refresh: the first one in the document, displayed, and still
    /// `--native-refresh: auto`, that gives no scroll box one (`refreshBox`; a pull dispatches `refresh` to it; Android
    /// NNDocument.refreshOwner).
    var refreshOwner: NNElement? { refreshTargets.first { $0.box == nil }?.owner }

    /// The displayed owners and the scroll box each one's pull belongs to (nil: the page), in the order they got the
    /// value; a box once (its first owner's: an owner around a PullToRefresh on the box takes its pull).
    var refreshTargets: [(owner: NNElement, box: NNElement?)] {
        refreshers.removeAll { $0.element?.style?.native[NNNativeStyle.refresh] != "auto" }
        var out: [(owner: NNElement, box: NNElement?)] = []
        for case let owner? in refreshers.map(\.element) where refreshes(owner) {
            let box = refreshBox(of: owner)
            if box == nil || !out.contains(where: { $0.box === box }) { out.append((owner, box)) }
        }
        return out
    }

    /// The scroll box an owner's pull belongs to (SPEC §10.10): the nearest that scrolls vertically (`overflow-y: auto |
    /// scroll`) of the owner itself, the element it wraps alone (one child, through single-child wrappers: a
    /// PullToRefresh around the list's box) and its ancestors (one inside the box); nil: the page. A box with a control
    /// takes the downward drags at its top that start in it (NNScrollLatch): the innermost box with one pulls.
    func refreshBox(of owner: NNElement) -> NNElement? {
        func scrolls(_ e: NNElement) -> Bool { e.style?.display != "none" && ["auto", "scroll"].contains(e.style?[.overflowY].keyword ?? "") }
        var e: NNElement? = owner
        while let cur = e { if scrolls(cur) { return cur }; e = cur.children.count == 1 ? cur.children[0] : nil }
        e = owner.parent
        while let cur = e { if scrolls(cur) { return cur }; e = cur.parent }
        return nil
    }

    /// `el` is in the document, displayed, with `--native-refresh: auto`. `detached`: or out of the tree but not
    /// removed (its id not freed): a route re-render parks an island's JS content until the new placeholder adopts it
    /// (JS/NNIslandScreen.park), and a layout can run in between.
    func refreshes(_ el: NNElement?, detached: Bool = false) -> Bool {
        guard let el, el.style?.native[NNNativeStyle.refresh] == "auto" else { return false }
        var e: NNElement? = el, last = el
        while let cur = e { if cur.style?.display == "none" { return false }; last = cur; e = cur.parent }
        return last === root || detached && element(el.id) === el
    }

    /// The owner whose `onRefresh` the spinning pull runs (NNScreenController.pulled): one that stops refreshing (an
    /// unmounted PullToRefresh, a hidden one) ends the spinner, as React Native's RefreshControl goes with its list;
    /// one a re-render parks for a moment (`refreshes(detached:)`: `router.refresh()` in its handler) does not.
    var pullOwner: NNWeakElement?

    /// The viewport's `overflow-y` from <html> (nil: <html>'s is visible, <body>'s applies) and from <body> (CSS Overflow 3 §3.3).
    private var viewportOverflow: (html: String?, body: String?) = (nil, nil)
    /// The viewport's overflow is hidden or clip: the user cannot pan the page (NNPageScrollView.scrollsPage).
    var pageLocked: Bool { ["hidden", "clip"].contains(viewportOverflow.html ?? viewportOverflow.body ?? "") }

    /// A <body> whose background is the canvas's (CSS Backgrounds 3 §2.11.2: the root has none): CSS paints it on the
    /// canvas, below the root's negative z-index layer, and not on the body's own box. The root <html> is the document's,
    /// or the one a root layout under a dynamic segment renders (`app/[lang]/layout.tsx`): inside the screen's own html
    /// and body, through `display: contents` segments.
    /// Not when either has containment (CSS Contain 2 §3: any type stops the propagation, as for overflow), nor from a
    /// body that generates no box (`display: contents` or `none`: it has no background to give; WPT
    /// background-color-body-propagation-004 / -007, as Chrome).
    func paintsCanvas(_ el: NNElement) -> Bool {
        guard el.tag == "body", let html = el.parent, html.tag == "html", !Self.paintsBackground(html),
              !Self.contained(el), !Self.contained(html), !Self.boxless(el) else { return false }
        var e = html.parent
        while let cur = e {
            guard cur.style?.display == "contents" || (cur.tag == "body" || cur.tag == "html") && !Self.paintsBackground(cur) else { return false }
            e = cur.parent
        }
        return true
    }
    private static func contained(_ el: NNElement) -> Bool { el.style.map { $0.display != "none" && !$0.containment.isEmpty } ?? false }
    private static func boxless(_ el: NNElement) -> Bool { el.style?.display == "contents" || el.style?.display == "none" }
    private static func paintsBackground(_ el: NNElement) -> Bool {
        guard let s = el.style else { return false }
        return (s[.backgroundColor].color?.a ?? 0) > 0 || !(s[.backgroundImage].list ?? []).isEmpty
    }

    /// The element whose background images the canvas paints (CSS Backgrounds 3 §2.11.2): the root's, else a <body>'s
    /// whose background propagates (`paintsCanvas`); nil when neither has an image (most apps: the canvas color only).
    func canvasBackground() -> NNElement? {
        guard let root, let rs = root.style else { return nil }
        if NNBackgroundImages.paints(rs) { return root }
        guard let body = root.children.first(where: { $0.tag == "body" }), let bs = body.style, NNBackgroundImages.paints(bs),
              paintsCanvas(body) else { return nil }
        return body
    }

    /// The canvas's background images: painted over the whole document (and the viewport), positioned against the root
    /// box as if painted for it, with the root's or the body's background properties (`html { background: linear-gradient
    /// (…) }` repeats over the canvas; `body { background: url(…) }` on a short page covers the screen). The element's
    /// own box then paints none of them (NNBoxView.paintsOnCanvas).
    /// The root's clip-path clips the canvas it paints too (the canvas background is the root's, Backgrounds 3 §2.11.2;
    /// as Chrome: WPT clip-path-document-element): the canvas colour then paints in the canvas view under the root's clip
    /// shape and the screen shows the UA's canvas around it (`canvasColor` nil).
    private var rootClipsCanvas: Bool {
        if case .keyword(let t)? = root?.style?[.clipPath], t != "none", !t.hasPrefix("url(") { return true }
        return false
    }

    private func updateCanvas(_ rootBox: NNBox) {
        let source = canvasBackground()
        rootBox.view.paintsOnCanvas = source === root
        if let body = root?.children.first(where: { $0.tag == "body" }), let b = body.box, b.owner === body { b.view.paintsOnCanvas = source === body }
        let clipped = rootClipsCanvas
        guard source != nil || clipped, let rootStyle = rootBox.owner?.style else { canvasView?.removeFromSuperview(); canvasView = nil; return }
        var style = rootStyle
        for p in NNCanvasView.backgroundProps { style[p] = source?.style?[p] ?? NNProp.initial[p.rawValue] }
        let canvas = canvasView ?? NNCanvasView()
        if canvas.superview !== view { view.insertSubview(canvas, at: 0) }
        canvasView = canvas
        canvas.document = self
        canvas.frame = CGRect(x: 0, y: 0, width: max(contentSize.width, env.width), height: max(contentSize.height, env.height))
        let frame = rootBox.layoutFrame
        let clip = clipped ? NNBoxView.clipShape(rootStyle, size: frame.size, radii: NNCorners(rootStyle).fitted(to: frame.size)) : nil
        canvas.configure(style: style, root: frame, sources: source?.style.map { NNBackgroundImages.sources($0, resolve: resolveAsset) } ?? [:],
                         color: clipped ? propagatedCanvasColor.flatMap { $0.a > 0 ? $0.uiColor.cgColor : nil } ?? defaultCanvas.cgColor : nil, clip: clip)
    }

    /// The canvas color (CSS background propagation: `html`, else `body`).
    /// The root element's scrollbars hidden (`scrollbar-width: none`, a `::-webkit-scrollbar` rule without a painted
    /// thumb: NNComputedStyle.hidesScrollbars): the viewport's scroll indicator is hidden (CSS Scrollbars 1 §3: the
    /// root's value applies to the viewport), as in Chrome.
    public var hidesPageScrollbar: Bool { root?.style?.hidesScrollbars == true }

    /// The canvas where neither the root nor the body paints one: the root's used color scheme's `Canvas` (CSS Color
    /// Adjust 1 §2.2): white unless the page opts into dark (`color-scheme: dark` on the root, or `light dark` in dark
    /// mode), then Chrome's rgb(18, 18, 18); a page without color-scheme stays light in dark mode, as in Chrome and Safari.
    public var defaultCanvas: UIColor {
        root?.style.map { NNStyleResolver.usesDark($0, env: env) } == true ? UIColor(red: 18 / 255, green: 18 / 255, blue: 18 / 255, alpha: 1) : .white
    }

    public var canvasColor: NNColor? { rootClipsCanvas ? nil : propagatedCanvasColor }

    private var propagatedCanvasColor: NNColor? {
        guard let root else { return nil }
        if let c = root.style?[.backgroundColor].color, c.a > 0 { return c }
        guard !Self.contained(root), let body = root.children.first(where: { $0.tag == "body" }), !Self.contained(body), !Self.boxless(body) else { return nil }
        return body.style?[.backgroundColor].color
    }

    /// `shift`: rows above the visible ones already changed height by this much (see `updateVirtualLists`).
    func layout(_ rootBox: NNBox, shift: Double = 0) {
        NNGridEngine.document = self
        anchorBeforeLayout(rootBox)
        if !tableBoxes.isEmpty || !gridBoxes.isEmpty { dirtyContainersOfDirtyParts() } // (cells' / grid items' Yoga trees changed after the last layout)
        // absolute boxes with no containing block below the root: the initial containing block, the viewport's height
        // (CSS 2.1 §10.1; a static root only: Yoga's STEP 11), not the root's content height
        YGNodeSetInitialBlockHeight(rootBox.yoga, env.height > 0 ? Float(env.height) : .nan) // (unknown: the root's own)
        var shift = shift
        for pass in 0..<4 { // virtual lists measure the rows each pass reveals; their heights settle within a few passes
            // Undefined owner height: the root grows with its content; its % heights were resolved against the viewport.
            // one pass: nothing changes between the layout and the application of its frames (NNGridEngine.pass)
            var bottom = NNGridEngine.pass { YGNodeCalculateLayout(rootBox.yoga, Float(env.width), .nan, .LTR); return rootBox.applyLayout() }
            // inline-blocks alone on their line sit on the baseline of a line box that holds the container's strut: their
            // baselines are known once laid out, then their margins take up the line box around them and Yoga runs again
            if pass == 0, !inlineBlocks.isEmpty {
                var lines = NNIntrinsic.LineAlignment(inlineBlocks)
                while lines.next() {
                    bottom = NNGridEngine.pass { YGNodeCalculateLayout(rootBox.yoga, Float(env.width), .nan, .LTR); return rootBox.applyLayout() }
                }
            }
            // floats placed, the flow making room for them: laid out again until nothing moves (a few passes; DOM/NNFloats)
            if pass == 0, !floats.isEmpty {
                for _ in 0..<6 {
                    guard floats.run() else { break }
                    bottom = NNGridEngine.pass { YGNodeCalculateLayout(rootBox.yoga, Float(env.width), .nan, .LTR); return rootBox.applyLayout() }
                }
            }
            contentSize = CGSize(width: env.width, height: max(bottom, rootBox.layoutFrame.height))
            let update = updateVirtualLists(shift: shift, budget: 0)
            shift += update.shift
            if !update.heightChanged { break }
        }
        view.frame.size = contentSize
        updateCanvas(rootBox)
        positioning.layoutFixed(viewport: CGSize(width: env.width, height: env.height), bleed: fixedBleed, document: view, floats: floats)
        if !topLayer.entries.isEmpty || !topLayer.positioning.fixedRoot.items.isEmpty { topLayer.layout(viewport: CGSize(width: env.width, height: env.height), document: view) }
        stacking.update(document: self) // boxes painted in an ancestor's stacking context: their views there
        positioning.raise(document: view) // sticky boxes above fixed ones: in the fixed layer
        positioning.clipFixedLayer(bleed: fixedBleed)
        placeSliders()
        updateSticky()
        textVisibilityPending = true
        if !readingLayout { finishTextVisibility() }
        let fragmentNavigation = anchoring.fragmentNavigation
        delegate?.documentDidLayout(self)
        if anchoring.fragmentNavigation == fragmentNavigation { applyVirtualShift(shift) }
    }

    /// A scroll moved anchors or the viewport: the anchored boxes a scroll can move placed again (scroll compensation,
    /// fallbacks, visibility).
    func anchorsScrolled() {
        guard !anchors.isEmpty, flushDepth == 0, root != nil else { return }
        if anchors.update(self, scrolled: true) { flush() }
    }

    /// Whether `el` is in this document's tree.
    func isConnected(_ el: NNElement) -> Bool {
        var cur: NNElement? = el
        while let e = cur { if e === root { return true }; cur = e.parent }
        return false
    }

    func updateSticky() {
        positioning.updateSticky(viewport: visibleRect.isEmpty ? CGRect(x: 0, y: 0, width: env.width, height: env.height) : visibleRect,
                                 documentView: view, bleedTop: stickyBleed)
        updateFixedBackgrounds()
    }

    /// Boxes with a `background-attachment: fixed` layer (NNBackgroundImages.layout adds them).
    let fixedBackgrounds = NSHashTable<NNBoxView>.weakObjects()

    /// The fixed background layers stay still while the page or a box scrolls (CSS Backgrounds 3 §3.5): each one's tiles,
    /// laid in the viewport's coordinates, are moved by its box's place in the viewport (a transform per layer, set in
    /// the scroll's callback: nothing is drawn again). Called with the sticky pass: on every scroll and layout.
    func updateFixedBackgrounds() {
        canvasView?.shiftFixed(self) // the canvas's (the root's or body's background)
        guard fixedBackgrounds.count > 0 else { return }
        for box in fixedBackgrounds.allObjects {
            let clips = (box.gradientLayer?.sublayers ?? []).compactMap { $0 as? NNBackgroundClipLayer }.filter { $0.laid?.fixed == true }
            if clips.isEmpty { fixedBackgrounds.remove(box); continue }
            let offset = viewportOffset(of: box)
            for c in clips { c.shift(offset) }
        }
    }

    /// Where a box's background layers start (its bounds' origin) in the viewport: its place in the document view less the
    /// visible rect's origin; scroll views in between (overflow boxes) and the fixed layer are in the conversion.
    func viewportOffset(of box: UIView) -> CGPoint {
        let p = box.convert(box.bounds.origin, to: view)
        return CGPoint(x: p.x - visibleRect.minX, y: p.y - visibleRect.minY)
    }

    /// `inOverlay`: inside an nn-overlay, whose content is laid out in a presented container (no virtual lists there).
    /// `containers`: the query containers around `el` (`@container`, cq* units).
    /// While an element with the dark theme's class or attribute (NNStyleTable.darkRoot, here not on <html>) and its
    /// subtree resolve: the dark scheme. The theme's var block applies to any element that has it, as in CSS (shadcn
    /// presets with `dark` on menu and select popups: dark popovers on a light page). Kotlin twin: NNDocument.darkScope.
    private var darkScoped = false
    /// While the subtree of what is presented over the page (a presented route, an overlay) resolves, with its own
    /// env(safe-area-inset-*) (NNRouteSheets.safeArea, NNOverlays.safeArea): the page's. Android: such a route is a screen
    /// of its own, and the page's insets have no tab bar.
    private var pageArea: [Double]?
    /// While the subtree of an element shown again after `display: none` resolves: its descendants were not rendered
    /// either, so they have no before-change style (CSS Transitions 2 §3.3): what changes now shows at once (Chrome), or
    /// from their starting styles. The subtree is resolved again for that only in tables with `@starting-style` entries
    /// (the others: `shownAgain`). Kotlin twin: NNDocument.appearing.
    private var appearing = false
    /// While the subtree of an element whose `display` is held on its way to `none` resolves (`holdDisplay`): it is inert
    /// meanwhile (csswg-drafts#8389, WPT css-transitions/inert-while-transitioning-to-display-none; Chrome 157): neither
    /// it nor any descendant is hit, whatever their own `pointer-events` (a leaving dialog's `pointer-events-auto`
    /// buttons), nor focusable (NNFocus.isRendered). Kotlin twin: NNDocument.inertScope.
    private var inertScope = false
    /// While the subtree of an element whose `display` hold starts or ends (or that is shown again mid-hold) resolves:
    /// every descendant is resolved again (its `pointer-events`, whether its own style changes or not: a
    /// `pointer-events-auto` button under a wrapper whose style stays the same). Kotlin twin: NNDocument.inertFlip.
    private var inertFlip = false
    /// While a virtual list's row built in a later flush than its first rows resolves (NNDocument.syncRow): a row built
    /// when it is scrolled near is not a new element, the page had it all along (its entry transition ran, unseen, at
    /// the first render), so it takes no starting style. `round`: the top-level flushes so far.
    var lateRows = false
    private(set) var round = 0
    /// The elements holding a starting style for their box's first apply of this flush (NNElement.startingStyle).
    var pendingStarts: [NNElement] = []
    /// Controls whose value-driven form states the next flush recomputes (Forms/NNFormStates).
    var formStatesDirty: [NNElement] = []
    /// Forms and fieldsets whose `:valid` / `:invalid` the next flush recomputes (Forms/NNFormStates).
    var formGroupsDirty: [NNElement] = []

    /// The style an element (or a ::backdrop) with no before-change style transitions from: `s`, its style as adjusted,
    /// with the values its `@starting-style` declarations changed (`with`, the cascade with them, against `base`, the
    /// cascade without); nil when they change nothing.
    func startingStyle(_ s: NNComputedStyle, base: NNComputedStyle, with: NNComputedStyle, parent: NNComputedStyle?) -> NNComputedStyle? {
        var m = s, differs = false
        for p in NNProp.coreCases where with[p] != base[p] { m[p] = with[p]; differs = true }
        guard differs else { return nil }
        NNStyleResolver.derivePaint(&m, parent: parent, env: env)
        return m
    }

    /// `display` going to `none` while a transition of it runs (`transition-behavior: allow-discrete`; CSS Display 4
    /// §2.7: the element stays as it was for the transition's whole time, then goes): `s` keeps the value on screen
    /// until then, and the element restyles when the time is up. Shown again meanwhile, the hold ends (its other
    /// transitions reverse from where they are, as any interrupted transition). `fresh`: it was not rendered before.
    private func holdDisplay(_ el: NNElement, _ s: inout NNComputedStyle, fresh: Bool) {
        guard s.display == "none" else { el.displayHold = nil; return }
        let now = CACurrentMediaTime()
        if let h = el.displayHold {
            if now < h.until - 0.004 { s[.display] = h.display } else { el.displayHold = nil }
            return
        }
        guard !fresh, let prev = el.style, let t = NNLayoutAnimations.discreteTransition("display", in: s) else { return }
        let until = now + t.delay + t.duration
        el.displayHold = (prev[.display], until)
        s[.display] = prev[.display]
        after(until - now) { [weak self, weak el] in
            guard let self, let el, el.displayHold != nil else { return }
            el.styleDirty = true
            self.setNeedsFlush()
        }
    }

    /// An element shown again after `display: none` (`shown`): its descendants were not rendered either (CSS Transitions
    /// 1 §3: a box no longer rendered cancels its transitions; 2 §3.3: no before-change style). A transition a
    /// descendant's box ran when it was hidden ends, and a style one took meanwhile (applied when its box syncs now) shows
    /// at once, not from what the box showed before (Chrome 157). Descendants restyled in this pass are `appearing`.
    /// Only boxes with one of those are touched, ::before/::after boxes too. Kotlin twin: NNDocument.shownAgain.
    private func shownAgain(_ el: NNElement) {
        let now = CACurrentMediaTime()
        let pseudos = [el.pseudoBefore, el.pseudoAfter].compactMap { $0 }
        for c in pseudos.isEmpty ? el.children : el.children + pseudos where !c.isText {
            guard let s = c.style, s.display != "none" else { continue }
            animationEnds?.shown(c, s, now)
            if !layoutAnimations.isEmpty { layoutAnimations.shown(c) }
            if let box = c.box {
                let layout = layoutAnimations.transitions(c, now: now)
                if layout { layoutAnimations.restyle(c, old: nil, new: s, table: styles, now: now) }
                if layout || box.view.style != s || box.view.transitions.values.contains(where: { now < $0.end }) {
                    c.startingStyle = s // NNBoxView.apply: no transition, the running ones cancelled
                    pendingStarts.append(c)
                    box.placement = nil
                    markNeedsSync(c)
                }
            }
            shownAgain(c)
        }
    }

    /// Runs `body` on the main run loop `seconds` from now, in the frame that time falls in (GCD's `asyncAfter` may be
    /// a tenth of the delay late: an exit would stay on screen frames longer than its transition).
    func after(_ seconds: Double, _ body: @escaping () -> Void) {
        let timer = Timer(timeInterval: max(seconds, 0), repeats: false) { _ in body() }
        RunLoop.main.add(timer, forMode: .common)
    }

    /// `el` is `display: none` in the page because its content is presented outside it: a sheet's or dialog's (laid out
    /// after the page: layoutPresented), a toaster's cards.
    func presentsContent(_ el: NNElement) -> Bool {
        switch el.tag {
        case "nn-overlay": return overlays.presents(el)
        case "nn-toaster": return true
        case NNSegments.tag: return !el.isHidden
        default: return false
        }
    }

    /// `display: none` on `el` or an ancestor: no box, so getBoundingClientRect is all zeros and the observers report that
    /// (Forms/NNFormsBridge; the kept views have their last frame). Not for content presented elsewhere, nor in a page a
    /// same-layout push parked (its `nn-segment` hidden: the web unmounts it, here it keeps what it measured), nor in a
    /// closed <details> (Chrome 158 answers the skipped content's size). Android: NNDocument.hasNoBox (lockstep).
    func hasNoBox(_ el: NNElement) -> Bool {
        var e: NNElement? = el, last = el, none = false
        while let cur = e {
            if !none, cur.style?.display == "none", cur.tag != NNSegments.tag, !Self.inClosedDetails(cur), !presentsContent(cur) { none = true }
            last = cur
            e = cur.parent
        }
        return none && last === root
    }

    /// Runs `resolve` in the safe area of the presented route `el` is the boundary of, or of the overlay it is
    /// (`pageArea`); false: the one `el` is in.
    @inline(never)
    private func inAreaScope(_ el: NNElement, _ resolve: () -> Void) -> Bool {
        let page = pageArea ?? env.safeArea
        // (UIKit's sheets and popovers move for the keyboard themselves: their home indicator's strip stays)
        let uncovered = env.covered > 0 && el.tag == "nn-overlay" && overlays.movesForKeyboard(el)
        let found = el.tag == "nn-overlay" ? overlays.safeArea(of: el, page: page) : pageArea == nil ? routeSheets.safeArea(of: el) : nil
        let area = found ?? env.safeArea
        guard uncovered || area != env.safeArea else { return false }
        let saved = env, outer = pageArea
        pageArea = page
        env.safeArea = area
        if uncovered { env.covered = 0 }
        defer { env = saved; pageArea = outer }
        resolve()
        return true
    }

    func resolveStyles(_ el: NNElement, parent: NNComputedStyle?, layoutParentDisplay: String?, force: Bool, parentOnly: Bool = false,
                       inOverlay: Bool = false, containers: NNContainers) {
        if el.tag == NNSegments.tag || el.tag == "nn-overlay", inAreaScope(el, { resolveStyles(el, parent: parent, layoutParentDisplay: layoutParentDisplay, force: force,
                                                                                         parentOnly: parentOnly, inOverlay: inOverlay, containers: containers) }) { return }
        guard let theme = styles.darkRoot, !darkScoped, !el.isText, el.tag != "html", !env.dark,
              theme.0 == "class" ? NNStyleTable.classNames(el.className).contains(theme.1) : el.props[theme.0]?.string == theme.1 else {
            return resolveStylesIn(el, parent: parent, layoutParentDisplay: layoutParentDisplay, force: force, parentOnly: parentOnly, inOverlay: inOverlay,
                                   containers: containers)
        }
        let saved = env
        darkScoped = true
        env.dark = true
        defer { env = saved; darkScoped = false }
        resolveStylesIn(el, parent: parent, layoutParentDisplay: layoutParentDisplay, force: force, parentOnly: parentOnly, inOverlay: inOverlay,
                        containers: containers)
    }

    /// `s` with what `t` (computed with other animated vars) has other than `base` (the cascade `s` was adjusted from):
    /// the values that read the vars.
    static func patch(_ s: inout NNComputedStyle, base: NNComputedStyle, with t: NNComputedStyle) {
        for p in NNProp.allCases where t[p] != base[p] { s[p] = t[p] }
        s.inheritedVars = t.inheritedVars
    }

    /// Rules matched against another sheet set than the one shown (`restyleAll`: loadSheets, showSheets) are matched again.
    @inline(never)
    private func matchedSheets(_ el: NNElement) {
        if el.rulesStamp != styles.sheets.stamp { el.rules = nil; el.styleDirty = true }
    }

    /// The element was styled with a parent style equal to `parent` (`styledParent`): its own style stands. Never inlined:
    /// the comparison's copies of the two styles stay out of resolveStylesIn's frame, which the walk keeps per level of the
    /// tree (laso: the stack per nested element at -Onone).
    @inline(never)
    private func keepsStyle(_ el: NNElement, parent: NNComputedStyle?) -> Bool {
        el.rules != nil && el.style != nil && el.styledParent == parent
    }

    /// Its parent's style changed only in custom properties it did not read (a script's `style.setProperty("--x", …)` on
    /// an ancestor: Edge's watchlist sets four on its scroll box as it scrolls off its edges): its style stands with the
    /// parent's variables under its own, as computing it again would give (E-276: 1,254 elements computed again per edge,
    /// ~1 s in a debug build). Not for what reads variables after the cascade (an animation's keyframes, whatever variables
    /// the element declares: they read the inherited ones; active var transitions and markers, which the full
    /// restyle computes from it; ::placeholder, control parts and ::backdrop reading a changed one: rules.partReads) or
    /// the root. Android: NNDocument.kt (lockstep).
    @inline(never)
    private func keepsStyleOverVars(_ el: NNElement, parent: NNComputedStyle?) -> Bool {
        guard let parent, let old = el.styledParent, var s = el.style, let reads = el.varReads, let rules = el.rules,
              el.autoRatioCascade == nil, el.firstLetterStyle == nil, el.firstLineStyle == nil,
              // The top layer updates ::backdrop and its keyframes during the host's restyle.
              topLayer.entries.isEmpty || !topLayer.inLayer(el),
              rules.generates.isSubset(of: [.before, .after]), !s.listItem,
              !(s[.animationName].list ?? []).contains(where: { $0.keyword != "none" }),
              (s.transitionVars.isEmpty && rules.generates.isEmpty) || !layoutAnimations.animates(el),
              el.tag != "details", el.displayHold == nil, layoutAnimations.animatedVars(el).isEmpty else { return false }
        var same = old
        same.inheritedVars = parent.inheritedVars
        guard same == parent, let changed = NNInheritedVars.changed(old.inheritedVars, parent.inheritedVars),
              changed.isDisjoint(with: reads), !rules.partReads(anyOf: changed) else { return false }
        // Idle registered transitions keep their target when neither its name nor a variable used to compute it
        // changed. The resolver recorded those dependencies in reads. Never skip sampling an active transition.
        if !s.transitionVars.isEmpty, !changed.isDisjoint(with: s.transitionVars.keys) { return false }
        // what it adds over its parent's (NNStyleResolver.compute: the values it declares that differ from the parent's,
        // all of them read): the same over the new parent's
        var own: [String: String] = [:]
        for k in reads where !changed.contains(k) { if let v = s.inheritedVars[k], v != old.inheritedVars[k] { own[k] = v } }
        s.inheritedVars = own.isEmpty ? parent.inheritedVars : parent.inheritedVars.adding(own)
        el.style = s
        el.styledParent = parent
        return true
    }

    /// `parentOnly`: `force` is only its parent's change (no starting styles, inert or rem change): an element styled
    /// with an equal parent keeps its style.
    private func resolveStylesIn(_ el: NNElement, parent: NNComputedStyle?, layoutParentDisplay: String?, force: Bool, parentOnly: Bool = false,
                                 inOverlay: Bool = false, containers: NNContainers) {
        guard !el.isText else { return }
        // Descendant selectors and sheet switches can invalidate rules without touching the element.
        if !force, !el.styleDirty, !el.needsStyleWalk, el.rules != nil, el.rulesStamp == styles.sheets.stamp,
           el.ancestorClasses == (el.parent?.childAncestorClasses ?? []) { return }
        el.needsStyleWalk = false
        #if DEBUG
        styleVisits &+= 1
        #endif
        var changed = false, shown = false
        let held = el.displayHold != nil
        // `.x *` entries (NNStyleTable.descendantClasses): an ancestor gaining or losing such a class restyles the element
        let ancestors = el.parent?.childAncestorClasses ?? []
        if ancestors != el.ancestorClasses { el.ancestorClasses = ancestors; el.rules = nil; el.styleDirty = true }
        if el.rules != nil { matchedSheets(el) }
        var computedNow = el.styleDirty || force && !(parentOnly && keepsStyle(el, parent: parent))
        if computedNow, !el.styleDirty, parentOnly, keepsStyleOverVars(el, parent: parent) { computedNow = false; changed = true }
        if computedNow {
            (changed, shown) = restyle(el, ancestors: ancestors, parent: parent, layoutParentDisplay: layoutParentDisplay, inOverlay: inOverlay,
                                       containers: containers)
        }
        // (the walk's own frame, once per level of the tree: only what its loop needs, see restyle)
        let wasAppearing = appearing, wasInert = inertScope, wasFlip = inertFlip
        defer { appearing = wasAppearing; inertScope = wasInert; inertFlip = wasFlip }
        let walk = childWalk(el, parent: parent, layoutParentDisplay: layoutParentDisplay, force: force, parentOnly: parentOnly, inOverlay: inOverlay,
                             containers: containers, changed: changed, computedNow: computedNow, shown: shown, held: held)
        let list = el.virtual
        for child in list?.styledRows ?? el.children { // a virtual list styles its rows as they are built
            if let list, !list.restyles(child, force: walk.force, in: self) { continue }
            if let content = walk.content, !Self.holds(child, summary: walk.summary) { // a details' body in its ::details-content box
                resolveStyles(child, parent: content.style, layoutParentDisplay: content.style?.display, force: walk.force || walk.bodyRestyled,
                              parentOnly: walk.parentOnly && !walk.bodyRestyled, inOverlay: walk.inOverlay, containers: walk.containers)
                continue
            }
            resolveStyles(child, parent: walk.parent, layoutParentDisplay: walk.display, force: walk.force, parentOnly: walk.parentOnly, inOverlay: walk.inOverlay,
                          containers: walk.containers)
        }
        if !inOverlay, el.virtual != nil || el.children.count >= NNVirtualList.scrollThreshold { checkScrollBox(el, restyled: changed) }
        // These paths collect query containers or check virtual rows even on a clean pass.
        if el.virtual != nil || el.childContainers != nil || el.tag == "details" { el.requestStyleWalk() }
        if el.tag == "html" { remForce = false }
    }

    /// What resolveStylesIn passes its children (childWalk).
    private struct ChildWalk {
        var parent: NNComputedStyle?
        var display: String?
        var force: Bool
        var parentOnly: Bool
        var inOverlay: Bool
        var containers: NNContainers
        var content: NNElement?
        var summary: NNElement?
        var bodyRestyled: Bool
    }

    /// resolveStylesIn's step between the element's style and its children's: virtual lists, containers, generated
    /// content, details, the appearing / inert scopes (restored by the caller). Never inlined, as restyle.
    @inline(never)
    private func childWalk(_ el: NNElement, parent: NNComputedStyle?, layoutParentDisplay: String?, force: Bool, parentOnly: Bool, inOverlay: Bool,
                           containers: NNContainers, changed: Bool, computedNow: Bool, shown: Bool, held: Bool) -> ChildWalk {
        let display = el.style?.display == "contents" ? layoutParentDisplay : el.style?.display
        if !inOverlay, el.children.count >= 2 || el.virtual != nil || el.children.first?.isMultiRowWrapper == true { checkVirtual(el, restyled: changed) }
        // a modal route's slot presented as a sheet is laid out there (NNRouteSheet), as an overlay's parts are
        let childrenInOverlay = inOverlay || el.tag == "nn-overlay" || el.tag == "nn-toaster" || (el.tag == NNSegments.tag && el.style?.display == "none")
        let inner = el.style.map { childContainers(el, $0, outer: containers) } ?? containers
        el.childContainers = inner.list.isEmpty ? nil : inner
        // A variable-only update can reuse the host style. Its ::before and ::after still inherit
        // the new variables, including those read by generated content or its keyframes.
        if computedNow || changed, let rules = el.rules, let s = el.style, !rules.generates.isEmpty || el.pseudoBefore != nil || el.pseudoAfter != nil || el.firstLetterStyle != nil || el.firstLineStyle != nil {
            resolvePseudos(el, rules: rules, style: el.autoRatioCascade?.style ?? s, layoutParentDisplay: layoutParentDisplay, containers: inner)
        }
        if el.tag == "details", let s = el.cascadeStyle { syncDefaultSummary(el, style: s, containers: inner, restyled: computedNow) } // DOM/NNDetails
        // a details' ::details-content box, when its rules style one (DOM/NNDetails): its body inherits from it
        var bodyRestyled = false
        if el.tag == "details", computedNow, let rules = el.rules, let s = el.cascadeStyle, rules.generates.contains(.detailsContent) || el.detailsContent != nil {
            bodyRestyled = syncDetailsContent(el, rules: rules, style: s, layoutParentDisplay: layoutParentDisplay, containers: inner)
        }
        let content = el.detailsContent, summary = content == nil ? nil : Self.summary(of: el)
        // next-native's own wrappers (an nn-segment or nn-slot between <body> and the page's top element, an nn-island)
        // have no counterpart in the web DOM: laid out as `display: contents`, they are transparent to inheritance too,
        // so a child's `inherit` of a non-inherited property (`outline-width`, `transform-origin`) takes the value of the
        // element above them, as in Chrome (inherited properties are the same: no rule matches a wrapper)
        // (a change of that element's restyles them through the wrapper, which itself did not change)
        let transparent = NNElement.wrapperTags.contains(el.tag) && el.style?.display == "contents"
        // shown again after `display: none`: its subtree was not rendered either (no before-change styles; resolved again
        // for its starting styles only in tables with such entries)
        if shown { shownAgain(el) }
        appearing = (appearing || shown) && el.style?.display != "none"
        inertScope = inertScope || el.displayHold != nil
        inertFlip = inertFlip || held != (el.displayHold != nil)
        let childParent = transparent ? parent : el.cascadeStyle
        let other = (appearing && styles.hasStarting) || inertFlip || remForce
        let childForce = changed || (transparent && force) || other
        // (forced by its change only, or a transparent wrapper's parent's: a child styled with this parent keeps its style)
        let childParentOnly = !other && (!(transparent && force) || parentOnly)
        return ChildWalk(parent: childParent, display: display, force: childForce, parentOnly: childParentOnly, inOverlay: childrenInOverlay,
                         containers: inner, content: content, summary: summary, bodyRestyled: bodyRestyled)
    }

    // A section can pause every descendant. Preserve the computed value for reads,
    // inheritance and future animations, without invalidating text and grid measurements.
    private func idlePlayStateChange(_ old: NNComputedStyle?, _ next: NNComputedStyle) -> Bool {
        guard var old, old[.animationPlayState] != next[.animationPlayState],
              next[.animationName].list?.allSatisfy({ $0.keyword == "none" }) == true else { return false }
        old[.animationPlayState] = next[.animationPlayState]
        if next.important.contains(.animationPlayState) { old.important.insert(.animationPlayState) }
        else { old.important.remove(.animationPlayState) }
        return old == next
    }

    // Width, height and outer margins leave the attributed string intact.
    // Yoga still sees the new dimensions and measures wraps and atomic inlines as usual.
    private static let blockLengths: [NNProp] = [.width, .height, .marginTop, .marginRight, .marginBottom, .marginLeft]

    private func reuseBlockRuns(_ el: NNElement, _ next: NNComputedStyle) -> Bool {
        guard el.box?.kind == .text, next.display == "block", let old = el.style,
              !next.listItem, el.autoRatioCascade == nil,
              Self.blockLengths.contains(where: { old[$0] != next[$0] }) else { return false }
        var check = next
        for p in Self.blockLengths { check[p] = old[p] }
        guard check == old else { return false }

        // A clean child can keep its cascade unless it can inherit one of these
        // properties. Still visit dirty children, wrappers and container queries.
        if !Self.blockLengths.contains(where: { styles.inherited[$0.rawValue] }) {
            for c in el.children where !c.isText && !c.styleDirty && c.styledParent == old {
                guard let rules = c.rules, !NNElement.wrapperTags.contains(c.tag),
                      c.nativeDecls.isEmpty, !c.inlineDecls.contains(where: Self.canInheritLength),
                      !c.presentationDecls.contains(where: Self.canInheritLength),
                      !rules.entries.contains(where: { $0.decls.contains(where: Self.canInheritLength) }) else { continue }
                c.styledParent = next
            }
        }
        return true
    }

    private static func canInheritLength(_ d: NNDecl) -> Bool {
        // Keyframes can supply declarations outside the matched rules.
        if case .template = d.value { return true }
        return d.prop == .animationName || d.value.keyword == "inherit"
    }

    /// The element's style computed again (resolveStylesIn's `styleDirty || force` step): (changed: its style is another;
    /// shown: rendered again after `display: none`). Its own function, never inlined: a debug (-Onone) build gives every
    /// local of this step a stack slot of its own (52 KB of them, NNStyleResolver.compute another 50 KB), and the tree walk
    /// recursing through resolveStylesIn kept them once per level: Halo's /animations, 18 elements deep, overflowed the
    /// iPhone's 1 MB main-thread stack. Only the element being
    /// restyled holds them now; the walk's own frames stay small.
    @inline(never)
    private func restyle(_ el: NNElement, ancestors: [String], parent: NNComputedStyle?, layoutParentDisplay: String?, inOverlay: Bool,
                         containers: NNContainers) -> (changed: Bool, shown: Bool) {
        var changed = false, shown = false
        el.styleDirty = false
        el.styledParent = parent
        if !styles.descendantClasses.isEmpty { el.childAncestorClasses = styles.ancestorClasses(inherited: ancestors, classes: el.classList) }
        if el.rules == nil { el.rulesStamp = styles.sheets.stamp }
        let rules = el.rules ?? styles.rules(tag: el.tag, className: el.className, parentClassName: el.styleParentElement?.className ?? "",
                                             ancestorClasses: ancestors)
        el.rules = rules
        if !rules.dependency.isDisjoint(with: [.siblings, .relatives]) { el.styleParentElement?.hasStructuralChildren = true }
        if !rules.positionAncestors.isEmpty { markPositionAncestors(el, rules.positionAncestors) }
        var inline = el.nativeDecls.isEmpty ? el.inlineDecls : el.inlineDecls + el.nativeDecls
        if !NNElement.rootDecls.isEmpty, el.tag == "html" { inline += NNElement.rootDecls } // a script's color-scheme
        var vars = el.nativeVars.isEmpty ? el.inlineVars : el.inlineVars.merging(el.nativeVars) { $1 }
        if el.tag == "html" || el.tag == "body" { // what islands set on its style (setRootTheme "var")
            let script = el.tag == "html" ? NNElement.rootVars : NNElement.bodyVars
            if !script.isEmpty { vars.merge(script) { $1 } }
        }
        // (registered custom properties a transition animates: NNLayoutAnimations var transitions)
        let animatedVars = layoutAnimations.animatedVars(el)
        func computed(_ animated: [String: String]) -> NNComputedStyle {
            NNStyleResolver.compute(rules, inline: inline, presentation: Self.svgPresentation(el), inlineNative: el.inlineNative,
                                    inlineVars: vars, table: styles, env: env,
                                    state: el.styleState, node: el, parent: parent, layoutParentDisplay: layoutParentDisplay,
                                    containers: containers, animatedVars: animated)
        }
        NNInheritedVars.reads = []
        NNInheritedVars.readsAll = false
        var s = computed(animatedVars)
        let base = s
        // CSS Transitions 2 §3.3: an element with no before-change style (new, or it or an ancestor was
        // `display: none`) transitions from its starting style: the cascade with its `@starting-style` entries
        let fresh = appearing || el.style == nil || el.style?.display == "none"
        var starting: (base: NNComputedStyle, with: NNComputedStyle)?
        if fresh, rules.hasStarting, !lateRows {
            var e = env
            e.starting = true
            starting = (s, NNStyleResolver.compute(rules, inline: inline, presentation: Self.svgPresentation(el), inlineNative: el.inlineNative,
                                                   inlineVars: vars, table: styles, env: e, state: el.styleState, node: el, parent: parent,
                                                   layoutParentDisplay: layoutParentDisplay, containers: containers))
        }
        #if DEBUG
        el.warnLegacyOptions(s)
        #endif
        el.varReads = NNInheritedVars.readsAll ? nil : NNInheritedVars.reads
        NNInheritedVars.reads = nil
        if rules.dependency.contains(.container) || Self.inlineReadsContainers(el) { markQueryContainers(around: el) }
        switch el.tag { // UA rules for our own tags
        case "nn-island", "nn-slot", "nn-vt", "nn-singleton", "nn-suspense": s[.display] = .keyword("contents") // (nn-singleton: an island's <html> / <body>, host-config.js)
        case "nn-segment": s[.display] = .keyword(routeSheets.display(of: el))
        case "nn-override": s[.display] = .keyword(hostedViews[ObjectIdentifier(el)] == nil ? "contents" : "block")
        case "nn-web": // a block standing in for the component's root (NNWebIslandView.metrics)
            s[.display] = .keyword("block")
            if let island = hostedViews[ObjectIdentifier(el)] as? NNWebIslandView { island.adjust(&s) }
        case "nn-overlay": s[.display] = .keyword(overlays.display(of: el))
        case "nn-toaster": s[.display] = .keyword("none") // its viewport and cards are laid out by Presentation/NNToast
        case "html", "body":
            propagateOverflow(el, &s)
            if el.tag == "body", let m = islandBodyMargin { // a whole-page web island's page decides it (webIslandBody)
                s[.marginTop] = .number(m[0]); s[.marginRight] = .number(m[1]); s[.marginBottom] = .number(m[2]); s[.marginLeft] = .number(m[3])
                if let c = islandBodyBackground { s[.backgroundColor] = .color(c) }
            }
        default: break
        }
        // `--native-look: platform` (Style/NNNativeLook): a switch or slider the platform's control draws (Forms/NNPlatformLook)
        let look = NNNativeLook.control(tag: el.tag, props: el.props, style: s).control
        if look != el.platformLook {
            el.platformLook = look
            platformLooks.changed(el)
            for c in el.children where !c.isText { c.styleDirty = true }
        }
        if let look { NNNativeLook.adjust(&s, control: look, size: NNPlatformLooks.size(look), autoWidth: el.tag == "input" && NNFormControl.inputType(el) == "checkbox") }
        else if el.parent?.platformLook != nil { NNNativeLook.adjustChild(&s) }
        if el.tag == "html" { // the root font units' font, and rem's size
            styles.rootStyle = s
            if let size = s[.fontSize].number, size != rootRem { rootFontChanged(size) }
        }
        if inOverlay, el.props["$nnPart"] != nil { overlays.adjust(el, &s) }
        if inOverlay, el.props["$nnToast"] != nil { toasters.adjust(el, &s) }
        if inOverlay { routeSheets.adjust(el, &s) }
        if !topLayer.entries.isEmpty, topLayer.inLayer(el) { topLayer.adjust(el, &s, rules: rules, document: self, containers: containers) }
        if s.display == "none" || el.displayHold != nil { holdDisplay(el, &s, fresh: fresh) }
        if inertScope || el.displayHold != nil { s[.pointerEvents] = .keyword("none") } // inert while it leaves
        if el.isHidden || Self.inClosedDetails(el) { s[.display] = .keyword("none") } // a closed details' body: DOM/NNDetails
        if buttonShapes { NNButtonShapes.adjust(el, &s, dark: env.dark) } // iOS's Button Shapes setting (DOM/NNButtonShapes)
        #if DEBUG
        // markers libraries put on elements for the app's own CSS (lucide's `lucide lucide-plus`, next/font's
        // `__variable`s) are not typos
        for c in rules.unknownClasses where !(c == "lucide" || c.hasPrefix("lucide-") || c.hasSuffix("_variable") || c.hasPrefix("-nn-vt"))
            && Self.reportedClasses.insert(c).inserted {
            NSLog("next-native: class \"%@\" is not in the style table (typo, or never generated by Tailwind)", c)
        }
        if el.className.contains("native-") {
            for c in el.className.split(separator: " ") {
                guard let primitive = Self.primitiveClasses[String(c)], el.props["data-nn-primitive"]?.string != primitive,
                      Self.reportedPrimitiveClasses.insert("\(c)|\(el.tag)").inserted else { continue }
                NSLog("next-native: \"%@\" on <%@> has no effect: it applies to next-native/%@ only, plain markup is never turned into a native control (SPEC §10.0 item 4)",
                      String(c), el.tag, primitive)
            }
        }
        if s.material != el.style?.material, s.material != .none,
           Self.reportedMaterials.insert("\(el.tag).\(el.className)|\(s.material.summary)").inserted {
            NSLog("next-native: material %@ on <%@ class=\"%@\">", s.material.summary, el.tag, el.className)
        }
        #endif
        // a list item in a non-list box of a list continues the list's count: the list-item counter numbers it
        // (NNCounters; the cheaper path counts the items of each box)
        if !usesCounters, s.listItem, el.styleParentElement.map(NNListMarker.isList) == false, NNListMarker.owner(of: el) != nil {
            usesCounters = true
        }
        if s.listItem, s.display == "inline", !usesInlineListItems { usesInlineListItems = true } // NNInlineContent.inlineMarker
        if s.listItem, s.display.hasPrefix("inline"), !usesCounters { usesCounters = true } // inline-level items: numbered by the counter pass
        if resolveMarkerStyle(el, rules: rules, style: s, containers: containers) { // a list item's ::marker
            el.box?.textDirty = true
            markNeedsSync(el)
        }
        styleComputes &+= 1
        // `aspect-ratio: auto <ratio>`: layout's resolved style; the cascade's is kept for children and transitions
        let cascade = el.autoRatioCascade?.style
        if let r = NNAutoRatio.ratio(s[.aspectRatio]) { el.autoRatioCascade = autoRatio(&s, el, r, layoutParentDisplay) } else {
            if el.autoRatio { el.autoRatio = false }
            el.autoRatioCascade = nil
        }
        let cascadeChanged = cascade != el.autoRatioCascade?.style
        if el.tag == "img", let fallback = imageFallback(el, style: s) { imageFallbackStyle(&s, el, icon: fallback.icon, text: !fallback.alt.isEmpty) } // a broken one
        if sharedStyles != nil { s = sharedStyles!.share(s) } // equal styles: one storage (NNSharedStyles)
        // animated paint values (filter, backdrop-filter) over the cascade: NNLayoutAnimations.paintStyle
        let cascaded = s, authored = el.autoRatioCascade?.style ?? s
        if !layoutAnimations.isEmpty { s = layoutAnimations.paintStyle(el, cascaded, parent: parent, env: env) }
        let start = s.display == "none" ? nil : starting.flatMap { startingStyle(authored, base: $0.base, with: $0.with, parent: parent) }
        shown = fresh && el.style != nil && s.display != "none"
        if !fresh, !cascadeChanged, idlePlayStateChange(el.style, s), !layoutAnimations.animates(el) {
            el.style = s
            return (true, false)
        }
        if s != el.style || start != nil || cascadeChanged || (!layoutAnimations.isEmpty && layoutAnimations.paintTargetChanged(el, authored)) {
            // layout and paint properties' animations and transitions (from the style the box was laid out with, or
            // the starting style of an element first rendered)
            // (an SVG content element has no box: it is on screen once styled, NNSVGAnimation)
            layoutAnimations.restyle(el, old: fresh ? start : (NNSVGAnimation.isContent(el.tag, parent: el.parent?.tag) ? NNLayoutAnimations.rendered(el, in: self) == true ? el.style : nil : el.box?.placement != nil ? cascade ?? el.style : nil), new: authored,
                                     table: styles, now: NNLayoutAnimations.now())
            s = layoutAnimations.isEmpty ? cascaded : layoutAnimations.paintStyle(el, cascaded, parent: parent, env: env)
            // a var transition that started (or turned) here: this frame shows its first value, not the end's
            if case let now = layoutAnimations.animatedVars(el), now != animatedVars { Self.patch(&s, base: base, with: computed(now)) }
            // the box's transitions too (NNBoxView.apply); shown again without starting entries it has no before-change
            // style either: its own style, so nothing transitions from what the box showed before it was hidden (Chrome)
            if let start { el.startingStyle = start; pendingStarts.append(el) } else if shown { el.startingStyle = s; pendingStarts.append(el) }
            decorationsChanged(el, el.style, s)
            if !timelineNamesChanged, NNBoxAnimations.namesTimelines(el.style) || NNBoxAnimations.namesTimelines(s), NNBoxAnimations.following,
               [NNProp.scrollTimelineName, .viewTimelineName, .timelineScope].contains(where: { el.style?[$0] != s[$0] }) { timelineNamesChanged = true }
            if s.native[NNNativeStyle.refresh] == "auto", el.style?.native[NNNativeStyle.refresh] != "auto" { refreshers.append(NNWeakElement(element: el)) }
            if s.display == "none", el.style.map({ $0.display != "none" }) == true, !layoutAnimations.isEmpty { layoutAnimations.hid(el) }
            if let old = el.style, !Self.sameQueryContainer(old, s) { markContainerDependents(el) } // (NNDocument+Containers)
            let reuseRuns = reuseBlockRuns(el, s)
            el.style = s
            anchors.note(el, s) // (DOM/NNAnchors)
            // `display: contents` generates no box: its children are the layout parent's items meanwhile, so a box
            // kept from before would be a box again with its items' Yoga nodes and views taken (a layout of NaN,
            // CALayerInvalidGeometry). It is a new box then, as in browsers.
            if s.display == "contents" { el.box = nil }
            changed = true
            svgChanged(el)
            restyled.insert(ObjectIdentifier(el))
            // applied by the box's next sync, which is a later flush when it is not laid out now (under
            // `display: none`: a closed kept-mounted menu restyled by a light/dark switch)
            el.box?.placement = nil
            el.box?.inlineHost?.textDirty = true // an atomic inline: its placeholder (vertical-align, or no longer one)
            if !reuseRuns { textOwner(of: el)?.textDirty = true }
            markNeedsSync(el)
        }
        return (changed, shown)
    }

    /// The whole tree restyles below <html>: its font size, which rem lengths are of, changed (rootFontChanged).
    private var remForce = false
    /// The font size of this tree's <html>, which its rem lengths are of: the table's `rem` while it flushes (the
    /// documents of one table can have different roots: a route's sheet or a script setting <html>'s size); the table's
    /// own until <html> computes another (a table with runtime rem) and always with a folded table.
    private(set) lazy var rootRem: Double = styles.rem
    #if DEBUG
    private static var reportedRootFont = false
    #endif

    /// <html> computed another font size than rem's (NNStyleTable.rem). A table with runtime rem (`remRuntime`: a
    /// viewport-relative or responsive root size, a theme class on <html>, a script, the text-scale opt-in) takes it: every
    /// element restyles below <html> in this pass, the inline styles whose text has rem (their composed values are
    /// written in px at the root size: NNInlineStyle.decls) parse again, SVG content draws again. A table that folded rem
    /// keeps its lengths: a DEBUG build says so once (a script or a class the converter could not see set the size).
    private func rootFontChanged(_ size: Double) {
        guard styles.remRuntime else {
            #if DEBUG
            if !Self.reportedRootFont {
                Self.reportedRootFont = true
                NSLog("next-native: <html>'s font size is %gpx at run time, but the style table folded rem to %gpx at build time (a script or a class of <html> the converter does not see sets it): rem lengths stay at %gpx. Set it in CSS (html { font-size: … }, a media query, a class rule on html) so rem follows it.", size, styles.rem, styles.rem)
            }
            #endif
            return
        }
        rootRem = size
        styles.rem = size
        remForce = true
        for e in elements.values where !e.isText && e.tag != "html" {
            if case .object(let style)? = e.props["style"], style.values.contains(where: { ($0.json as? String)?.contains("rem") == true }) {
                updateInlineStyle(e)
                e.styleDirty = true
            }
            if e.tag == "svg" { e.box?.placement = nil; markNeedsSync(e) }
        }
        svgContentChanged = true
    }

    // MARK: - Boxes

    func ensureBox(_ el: NNElement) -> NNBox {
        if el.firstLetterStyle != nil || el.floatedLetterHost != nil { placeFloatedLetter(el) } // a drop cap (DOM/NNGeneratedContent)
        let kind = boxKind(el)
        if let box = el.box, box.kind == kind { return box }
        let box = NNBox(kind: kind, owner: el)
        if kind == .hosted, let hosted = hostedViews[ObjectIdentifier(el)] {
            box.hostedView = hosted
            box.view.addSubview(hosted)
        }
        if kind == .hosted, hostedViews[ObjectIdentifier(el)] is NNInlineSVGView { box.view.hostsReplacedContent = true }
        if let image = box.view as? NNImageView {
            image.svgContext = { [weak self] in self.map { ($0.styles, $0.env, $0.fonts) } }
            // its file failed: shown as its alt text (imageFallback) unless it keeps a replaced box of definite sizes
            image.onBroken = { [weak self, weak box] url in
                guard let self, let el = box?.owner, el.tag == "img", el.failedImage != url else { return }
                el.failedImage = url
                guard self.imageFallback(el) != nil else { return }
                el.styleDirty = true // its fallback's style (imageFallbackStyle)
                self.contentChanged(el.parent ?? el)
                self.markNeedsSync(el)
            }
            image.onNaturalSize = { [weak self, weak box] in
                guard let box else { return }
                // `aspect-ratio: auto <ratio>`: the natural ratio now known replaces the given one, or the given one is
                // back (a video's new source): restyled when that changes (DOM/NNAutoRatio)
                if let el = box.owner, el.autoRatio, ((box.view as? NNImageView)?.hasNaturalRatio == true) != (el.style?[.aspectRatio] == .keyword("auto")) {
                    el.styleDirty = true; self?.setNeedsFlush()
                }
                // a flex item: its automatic minimum is its picture's width (NNIntrinsic.autoMinWidth), set when synced
                // (one CSS sizes in px too: a `w-10 h-10 max-w-full` avatar beside a text shrank to 16 px, Chrome 40)
                let flexItem = box.owner?.parent?.style?.display.hasSuffix("flex") == true
                // a box CSS sizes in px in both axes does not depend on its picture otherwise: nothing to lay out again
                // (a list row's picture arriving flushed the whole document while the list scrolled; a `shrink-0` item,
                // the Shop's list rows, keeps its width: its minimum does not read the picture either, perf-drift-10;
                // unless its height is its content's: a percentage flex basis in an auto-height column, NNYoga.apply)
                let contentHeight = box.placement.map { $0.percentBasisAuto && $0.inFlexColumn } == true
                let fixedSize: Bool = {
                    guard let el = box.owner, let s = el.style else { return false }
                    if NNImageView.definiteSize(s) != nil { return true }
                    // A percentage height under an auto-height parent is indefinite. The intrinsic
                    // width can still size both axes. Only trust a percentage width already laid out.
                    guard !el.autoRatio, case .number(let r) = s[.aspectRatio], r > 0 else { return false }
                    if case .number(let h) = s[.height], h > 0 { return true }
                    if case .number(let w) = s[.width], w > 0 { return true }
                    if case .percent = s[.width] { return box.layoutFrame.width > 0 }
                    return false
                }()
                guard contentHeight || !fixedSize else {
                    if flexItem, let style = box.owner?.style, style[.minWidth] == .keyword("auto"), NNIntrinsic.shrinks(style),
                       let el = box.owner { self?.markNeedsSync(el); self?.setNeedsFlush() }
                    return
                }
                YGNodeMarkDirty(box.yoga)
                if flexItem, let el = box.owner { self?.markNeedsSync(el) }
                // inside an inline-block alone on its line: that box is synced again, so it is aligned again; an atomic
                // inline (or inside one): its text box is measured again; under a sizing keyword (`w-max`, `min-w-fit`,
                // its own too): that width is computed when the box is synced (NNIntrinsic.applySizingKeywords)
                var e = box.owner
                while let cur = e {
                    if cur.box?.lineBox != nil && cur !== box.owner || cur.box?.inlineHost != nil || cur.style.map(NNIntrinsic.hasSizingKeyword) == true,
                       let el = box.owner { self?.markNeedsSync(el); break }
                    e = cur.parent
                }
                self?.setNeedsFlush()
            }
        }
        el.box = box
        restyled.insert(ObjectIdentifier(el)) // a new box needs its style applied
        return box
    }

    private func boxKind(_ el: NNElement) -> NNBox.Kind {
        if el.virtual != nil { return .virtual }
        if hostedViews[ObjectIdentifier(el)] != nil { return .hosted }
        if isImageElement(el) { return imageFallback(el) != nil ? .text : .image } // a broken <img>: its alt text
        let display = el.style?.display ?? "block"
        if let kind = tableKind(el, display: display) { return kind } // DOM/Table
        if display == "grid" || display == "inline-grid" { return .grid }
        if display == "flex" || display == "inline-flex" { return .container }
        // A text leaf paints directly on its box. A horizontal scrollport needs its
        // text in a separate anonymous child, inside the scrolling content view.
        if let x = el.style?[.overflowX].keyword, x == "auto" || x == "scroll" { return .container }
        let kids = layoutChildren(el)
        sawRunFloat = false
        // an empty list item showing a marker: a line of its own for the marker (NNInlineContent.keepsMarkerLine)
        let inline = (!kids.isEmpty || el.markerStyle != nil && el.style?.listItem == true) && kids.allSatisfy(isInlineLevel)
        // floats in its text are its items (DOM/NNFloats): a container
        return inline && !sawRunFloat && (loneBlockAtomic(kids) == nil || keepsFirstLine(el)) ? .text : .container
    }
    /// `isInlineLevel` met a float (`boxKind`).
    private var sawRunFloat = false

    /// A float in a run of inline content: it does not end the run (its container places it on the line it is met on).
    func isRunFloat(_ el: NNElement) -> Bool {
        guard !el.isText, let k = el.style?[.float].keyword else { return false }
        return k != "none"
    }

    /// An absolute box in a run of inline content (a `before:absolute` overlay of a link, an `absolute inset-0` span in a
    /// card's title: the stretched-link pattern): out of flow, it does not end the run; its container holds it at its
    /// static position on the line it is met on (NNBox.staticPoint). Not in flex and grid containers, whose absolute
    /// children Yoga places. One whose containing block is an inline element of the run (`relative` on a link with an
    /// `after:absolute after:bottom-0` underline) is placed against that inline's line fragments (`inlineContainingBlock`).
    func isRunAbsolute(_ el: NNElement) -> Bool {
        !el.isText && el.style?[.position].keyword == "absolute"
    }

    /// The inline element (of the run an absolute box is met in, inside `container`) that is the absolute box's
    /// containing block (CSS 2.1 §10.1: a positioned inline ancestor nearer than any block), nil when it is a block's: the
    /// container itself, also when it is a positioned inline laid out as a block box (one wrapping blocks). (Transforms
    /// and containment do not apply to inline boxes: only `position` makes one.)
    func inlineContainingBlock(_ el: NNElement, in container: NNElement) -> NNElement? {
        var p = el.parent
        while let e = p, e !== container, let s = e.style, s.display == "inline" || s.display == "contents" {
            if s.display == "inline", NNInlineContent.isPositioned(s) { return e }
            p = e.parent
        }
        return nil
    }

    /// Children taking part in `el`'s layout: `display: contents` replaced by its children, `none` dropped; so is an
    /// inline element wrapping blocks that paints nothing of its own (`spliceableInline`).
    func layoutChildren(_ el: NNElement) -> [NNElement] {
        var out: [NNElement] = []
        let closedDetails = Self.skipsContents(el) // its own text is in the hidden body too (DOM/NNDetails)
        for c in el.flowChildren {
            if c.isText { if !closedDetails { out.append(c) }; continue }
            guard let s = c.style, s.display != "none" else { continue }
            if s.display == "contents" { out += layoutChildren(c) }
            else if s.display == "inline", c.flowChildren.contains(where: { !$0.isText }), splices(c, s) {
                c.box = nil // a box kept from before holds its items' Yoga nodes (as display: contents, NNDocument.resolveStyles)
                out += layoutChildren(c)
            } else if s.display == "inline", c.flowChildren.contains(where: { !$0.isText }), let pieces = splitPieces(c, s) {
                c.box = nil
                out += pieces
            } else { out.append(c) }
        }
        return out
    }

    /// Block-in-inline (CSS 2.1 §9.2.1.1), the lean way: an inline element wrapping block-level boxes is split around them
    /// into anonymous block boxes; when it paints nothing of its own (no background, border, padding, side margins, text
    /// decoration, outline, shadow, offset or effect; no event handlers; not a link, button or label, whose box is hit)
    /// that is the same layout as its children's in its place: its text joins the lines before and after, the blocks'
    /// margins collapse and are trimmed with their new siblings' (WPT margin-trim block-container-block-in-inline-*).
    /// Its text keeps its style (text takes its parent element's). Others stay one block box (not split).
    private func splices(_ el: NNElement, _ s: NNComputedStyle) -> Bool {
        if el.spliced.generation == spliceGeneration { return el.spliced.value } // decided once per flush (launch cost)
        let saw = sawRunFloat
        // one that paints only on its line fragments (a background, a shadow, an outline, borders of no width) with no
        // line content: nothing of it shows (its fragments are empty: CSS 2.1 §9.4.2), as Chrome
        // (most inline elements hold no block: asked first, the style tests only for those that do)
        var value = false
        if holdsBlock(el), case let nothing = Self.paintsNothing(el, s), nothing || Self.paintsOnlyLines(el, s) {
            let kids = layoutChildren(el)
            value = !kids.allSatisfy(isInlineLevel)
                && (nothing || !kids.contains { isInlineLevel($0) && !isRunAbsolute($0) && !isRunFloat($0) && !isCollapsibleSpace($0) })
        }
        sawRunFloat = saw
        el.spliced = (spliceGeneration, value)
        return value
    }

    /// Block-in-inline (CSS 2.1 §9.2.1.1) for an inline element wrapping blocks that paints a box of its own (a link,
    /// a background, padding…): split around its blocks as CSS does when it differs from one block box there, that is
    /// when its lines are not empty (text or atomic inlines beside the blocks, padding, border or side margins: CSS 2.1
    /// §9.4.2). Its pieces in its place among its parent's
    /// children: the element once per inline part (`NNSplitInline.parts`, the children between two blocks, laid out
    /// with the text around: its padding, border and margin on its first part's start and its last part's end only,
    /// as box-decoration-break: slice) and its blocks between them (laid out as its parent's, moved by its relative
    /// offset and faded by its opacity: `splitCarry`). Others (only white space beside the blocks: `<a><div>card</div>`)
    /// stay one block box, which looks the same (its empty line parts have no height, Chrome's too).
    /// nil: not split. Decided once per flush.
    private func splitPieces(_ el: NNElement, _ s: NNComputedStyle) -> [NNElement]? {
        if let d = el.split, d.generation == spliceGeneration { return d.pieces }
        // most inline elements hold no block: not split, decided without allocating (every flush asks again)
        guard holdsBlock(el), !Self.splitExcluded.contains(el.tag) else { el.split = nil; return nil }
        var parts: [[NNElement]] = [[]], nested: [[(NNElement, Int)]] = [[]], pieces: [NNElement] = [el]
        var counts: [ObjectIdentifier: Int] = [:]
        var lines = false
        let saw = sawRunFloat
        for k in layoutChildren(el) {
            if isSplit(k) {
                let id = ObjectIdentifier(k), n = counts[id, default: 0]
                counts[id] = n + 1
                nested[nested.count - 1].append((k, n))
                parts[parts.count - 1].append(k)
                lines = true
            } else if isInlineLevel(k) {
                parts[parts.count - 1].append(k)
                if !isRunAbsolute(k), !isRunFloat(k), !isCollapsibleSpace(k) { lines = true }
            } else {
                pieces += [k, el]
                parts.append([]); nested.append([])
            }
        }
        sawRunFloat = saw
        let px = { (p: NNProp) in s[p].number ?? 0 }
        // (top / bottom padding and borders only: split, its parts make no line, NNInlineContent; one block box would
        // take them as its own)
        let spaced = [NNProp.paddingTop, .paddingRight, .paddingBottom, .paddingLeft, .marginLeft, .marginRight].contains { px($0) != 0 }
            || zip(NNProp.borderStyles, [NNProp.borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth])
                .contains { s[$0].keyword != "none" && s[$0].keyword != "hidden" && px($1) > 0 }
        let value = parts.count > 1 && (lines || spaced)
        el.split = NNSplitInline(generation: spliceGeneration, pieces: value ? pieces : nil, parts: value ? parts : [], nested: value ? nested : [])
        if value { splitSeen = spliceGeneration }
        return value ? pieces : nil
    }
    /// Elements Chrome never lays out as an inline box (a `display: inline` fieldset or button is an inline-block there),
    /// and replaced ones.
    private static let splitExcluded: Set<String> = ["img", "video", "audio", "select", "textarea", "input", "ruby", "svg", "math",
        "fieldset", "legend", "button", "iframe", "canvas", "object", "embed", "meter", "progress"]

    /// Whether an inline element may hold a block-level box (through inline and `display: contents` elements): the
    /// splice and split decisions' cheap first test, without the arrays `layoutChildren` builds (false: it holds none).
    private func holdsBlock(_ el: NNElement) -> Bool {
        for c in el.flowChildren where !c.isText {
            guard let d = c.style?.display, d != "none", c.tag != "br" else { continue }
            if d == "inline" || d == "contents" { if holdsBlock(c) { return true }; continue }
            if d.hasPrefix("inline-") || isRunFloat(c) || isRunAbsolute(c) { continue }
            return true
        }
        return false
    }

    /// An inline element split around its blocks in this flush (`splitPieces`): each of its pieces among its parent's
    /// children that is not a block is one of its inline parts.
    func isSplit(_ el: NNElement) -> Bool {
        guard let d = el.split, d.generation == spliceGeneration else { return false }
        return d.pieces != nil
    }

    /// The part of each split inline in a run (`NNInlineContent.parts`): the k-th occurrence of a split inline among the
    /// container's children is its part k, and the split inlines inside that part their parts in it.
    static func noteParts(_ el: NNElement, _ k: Int, into parts: inout [ObjectIdentifier: NNInlineContent.Part]) {
        guard let d = el.split, k < d.parts.count else { return }
        parts[ObjectIdentifier(el)] = NNInlineContent.Part(kids: d.parts[k], first: k == 0, last: k == d.parts.count - 1)
        for (j, n) in d.nested[k] { noteParts(j, n, into: &parts) }
    }

    /// The nearest positioned split inline around a block of it (between it and `container`): the containing block of
    /// the block's absolute descendants (CSS 2.1 §10.1; NNBox.foreignSplit).
    func positionedSplit(_ child: NNElement, in container: NNElement) -> NNElement? {
        var p = Self.layoutParent(of: child)
        while let e = p, e !== container {
            if isSplit(e), let s = e.style, NNInlineContent.isPositioned(s) { return e }
            p = Self.layoutParent(of: e)
        }
        return nil
    }

    /// What a block inside split inlines takes from them (CSS 2.1 §9.2.1.1: the inline's relative offset moves its blocks
    /// too; CSS Color 4 §15.1: its opacity fades them): the offsets of the split inlines between it and `container` and
    /// their opacity. Nothing in a document without split inlines.
    /// `lastSync`: as of their last sync (a read after the flush: `frames(of:)`).
    func splitCarry(_ child: NNElement, in container: NNElement, lastSync: Bool = false) -> (shift: CGPoint, alpha: CGFloat) {
        var shift = CGPoint.zero, alpha: CGFloat = 1
        var p = Self.layoutParent(of: child)
        while let e = p, e !== container {
            if lastSync ? e.split?.pieces != nil : isSplit(e), let s = e.style {
                alpha *= CGFloat(s[.opacity].number ?? 1)
                if s[.position].keyword == "relative" {
                    let px = { (p: NNProp) in CGFloat(s[p].number ?? 0) }
                    shift.x += s[.left].keyword == "auto" ? -px(.right) : px(.left)
                    shift.y += s[.top].keyword == "auto" ? -px(.bottom) : px(.top)
                }
            }
            p = e.parent
        }
        return (shift, alpha)
    }

    /// An inline that paints nothing but on its line fragments (`splices`): a background, a shadow, an outline, borders
    /// of no width (Tailwind's preflight sets `border-style: solid` on every element), no padding or side margins.
    static func paintsOnlyLines(_ el: NNElement, _ s: NNComputedStyle) -> Bool {
        guard !["a", "label", "summary"].contains(el.tag), !splitExcluded.contains(el.tag) else { return false }
        let initial = NNComputedStyle.initial
        for p in spliceProps where s[p] != initial[p] && !lineProps.contains(p) { return false }
        let widths: [NNProp] = [.borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth]
        guard zip(NNProp.borderStyles, widths).allSatisfy({ s[$0].keyword == "none" || s[$0].keyword == "hidden" || (s[$1].number ?? 0) == 0 }) else { return false }
        return !el.props.contains { $0.key.hasPrefix("on") }
    }
    private static let lineProps: Set<NNProp> = [.backgroundColor, .backgroundImage, .boxShadow, .outlineStyle]

    static func paintsNothing(_ el: NNElement, _ s: NNComputedStyle) -> Bool {
        guard !["a", "button", "label", "summary", "img", "video", "audio", "select", "textarea", "input", "ruby", "svg"].contains(el.tag) else { return false }
        let initial = NNComputedStyle.initial
        for p in spliceProps where s[p] != initial[p] { return false }
        guard NNProp.borderStyles.allSatisfy({ s[$0].keyword == "none" || s[$0].keyword == "hidden" }) else { return false }
        return !el.props.contains { $0.key.hasPrefix("on") }
    }
    /// (Not `contain`: containment does not apply to a non-atomic inline box, Contain 2 §3; WPT
    /// contain-layout-independent-formatting-context-003's `contain: layout` span.)
    private static let spliceProps: [NNProp] = [.position, .paddingTop, .paddingRight, .paddingBottom, .paddingLeft, .marginLeft,
        .marginRight, .backgroundColor, .backgroundImage, .boxShadow, .outlineStyle, .textDecorationLine, .opacity, .filter,
        .transform, .translate, .rotate, .scale, .mixBlendMode, .clipPath, .maskImage, .float]

    /// Inline content: text, atomic inlines, and inline elements without block-level descendants (an inline element
    /// wrapping blocks is treated as a block box instead of being split as CSS would).
    private func isInlineLevel(_ el: NNElement) -> Bool {
        if el.isText || isAtomicInline(el) { return true }
        if el.tag == "br" { return true } // whatever its display (`isAtomicInline`)
        if isRunFloat(el) || isRunAbsolute(el) { sawRunFloat = true; return true }
        guard el.style?.display == "inline", !isImageElement(el) else { return false }
        return layoutChildren(el).allSatisfy(isInlineLevel)
    }

    /// An atomic inline (CSS 2.1 §9.2.2): an inline-block, inline-flex, inline-grid or inline-table box, or a replaced
    /// element (an image, an inline svg, a form control) that is inline-level. It sits on a line of text as one box, laid
    /// out on its own (NNBox.layoutAtomics; an inline-table on its first row's baseline: KaTeX's `vlist-t` stacks, which
    /// as block-level tables put each piece of a formula on a line of its own). Virtual lists are not.
    /// A `<br>` is a forced line break whatever its display (Chrome's LayoutBR: WPT flexbox-baseline-multi-line-vert-001's
    /// reference sets `display: inline-block` on every child, its `<br>` included).
    func isAtomicInline(_ el: NNElement) -> Bool {
        guard !el.isText, el.tag != "br", let display = el.style?.display else { return false }
        switch display {
        case "inline-block", "inline-flex", "inline-grid", "inline-table": return el.virtual == nil
        case "inline": return isImageElement(el) || hostedViews[ObjectIdentifier(el)] != nil
        default: return false
        }
    }

    /// The atomic inline of a run that holds nothing else but collapsible white space, laid out as a block-level child
    /// instead of as text: an inline-block (inline-flex, inline-grid) on a line box of its own (NNLineBox, aligned after
    /// the layout), a form control as before (its baseline is its text's, not known here). An image or svg alone on its
    /// line is not: it sits on the line's strut like any atomic inline (Chrome: 31 px for a 24 px icon).
    private func loneBlockAtomic(_ run: [NNElement]) -> NNElement? {
        var lone: NNElement?
        for node in run {
            if node.isText {
                guard isCollapsibleSpace(node) else { return nil }
                continue
            }
            guard lone == nil, isAtomicInline(node), !isImageElement(node), !(hostedViews[ObjectIdentifier(node)] is NNInlineSVGView) else { return nil }
            lone = node
        }
        return lone
    }

    /// Collapsible white space only (a text node of spaces, tabs and newlines outside `pre`).
    private func isCollapsibleSpace(_ node: NNElement) -> Bool {
        isWhiteSpaceText(node) && !(node.parent?.style?[.whiteSpace].keyword.map { $0.hasPrefix("pre") || $0 == "break-spaces" } ?? false)
    }

    /// A text node of document white space only (spaces, tabs, segment breaks), whatever its white-space.
    private func isWhiteSpaceText(_ node: NNElement) -> Bool {
        guard node.isText, let t = node.text else { return false }
        return t.utf8.allSatisfy { $0 == 0x20 || $0 == 0x0A || $0 == 0x09 || $0 == 0x0D || $0 == 0x0C }
    }

    func sync(_ el: NNElement, _ box: NNBox, place: NNYoga.Placement, definiteWidth: Bool) {
        guard let computed = el.style else { return }
        #if DEBUG
        syncedBoxes += 1
        #endif
        box.reuseLocalLayout = false
        syncDepth += 1
        defer { syncDepth -= 1 }
        // (the layout's walk down the tree: sync -> syncItems -> placeBlock -> sync. Each step that does not recurse is a
        // function of its own, never inlined, so a debug build's frames per level stay small: see restyle)
        let (s, ys, place, scope) = syncStyle(el, box, computed, place: place)
        let containsFixed = scope.containsFixed, blockContainer = scope.blockContainer, cut = scope.cut
        if containsFixed { fixedContainers += 1 }
        defer { if containsFixed { fixedContainers -= 1 } }
        if blockContainer { blockContainers += 1; blockContainerBoxes.append(box) }
        defer { if blockContainer { blockContainers -= 1; blockContainerBoxes.removeLast() } }
        if cut { cellMarks.append((blockContainerBoxes.count, box)) }
        defer { if cut { cellMarks.removeLast() } }
        switch box.kind {
        case .image:
            syncImage(el, box, s, place)
        case .hosted:
            (hostedViews[ObjectIdentifier(el)] as? NNHostedElementView)?.update(style: s)
        case .text:
            syncText(el, box, s)
        case .container:
            syncItems(el, box, style: s, definiteWidth: definiteWidth)
        case .grid:
            let styleChanged = box.gridStyle != s && !idlePlayStateChange(box.gridStyle, s)
            box.gridStyle = s
            let prevItems = box.items
            syncItems(el, box, style: s, definiteWidth: true)
            let itemsChanged = prevItems.count != box.items.count || zip(prevItems, box.items).contains { $0 !== $1 }
            let dirty = styleChanged || itemsChanged || restyled.contains(ObjectIdentifier(el))
                || box.items.contains { item in YGNodeIsDirty(item.yoga) || (item.kind == .grid && item.gridLayoutDirty) || item.owner.map { restyled.contains(ObjectIdentifier($0)) } == true }
            gridBoxes[ObjectIdentifier(box)] = WeakBox(box: box)
            if dirty {
                YGNodeMarkDirty(box.yoga)
                box.gridLayoutDirty = true
            }
        case .virtual:
            guard let list = el.virtual else { break }
            list.syncRows()
            virtual.lists.append(list)
        case .table:
            syncTable(el, box, style: s, definiteWidth: definiteWidth)
        case .tablePart:
            syncTablePart(el, box)
        }
        switch box.kind {
        case .container: break // syncItems decided
        case .image: box.keepsSyncing = false
        case .text: break // syncAtomics decided
        case .hosted: box.keepsSyncing = hostedViews[ObjectIdentifier(el)] is NNWebIslandView // mounts once it has a width
        case .grid: break // syncItems decided
        case .virtual, .table, .tablePart: box.keepsSyncing = true // their parts are laid out apart from Yoga's tree
        }
        syncDone(el, box, s, ys, place, definiteWidth: definiteWidth)
    }

    /// sync's box style step: the style with its table and animation values (s, ys), the box's placement, and the scopes
    /// its descendants are synced in.
    @inline(never)
    private func syncStyle(_ el: NNElement, _ box: NNBox, _ computed: NNComputedStyle, place: NNYoga.Placement)
        -> (NNComputedStyle, NNComputedStyle, NNYoga.Placement, (containsFixed: Bool, blockContainer: Bool, cut: Bool)) {
        let s = box.tablePart.adjust(computed) // borders and padding a table replaces (DOM/Table)
        // with the values of its running layout animations (NNLayoutAnimations)
        var ys = layoutAnimations.isEmpty ? s : layoutAnimations.layoutStyle(el, s)
        if !anchors.isEmpty { ys = anchors.usedStyle(el, ys) } // insets, sizes and margins an anchor placed (DOM/NNAnchors)
        box.animatedStyle = layoutAnimations.state(of: el)?.current.isEmpty == false ? ys : nil
        var place = place
        place.nonReplaced = box.kind == .container || box.kind == .text || box.kind == .grid
        place.centersContent = box.kind == .container && el.tag == "button" && !s.display.hasSuffix("flex")
        if NNYoga.hasMixedLengths(ys) || NNYoga.percentWidthLimits(ys) { // `max-w-[calc(100%-2rem)]`: resolved against the containing block (NNYoga)
            place.containingBlock = NNYoga.containingBlock(ys, box.yoga, place, box: box)
            place.contentSizedBlock = NNYoga.contentSizedBlock(ys, box)
            place.staticStart = Self.staticStart(ys, box)
            mixedLengthBoxes.append(WeakBox(box: box))
        }
        if NNYoga.ratioMinimum(ys, place) { ratioMinimums.append(WeakBox(box: box)) }
        if NNYoga.intrinsicHeightLimit(ys, place) { intrinsicHeights[ObjectIdentifier(box)] = WeakBox(box: box) }
        if place.stretchedHeight { stretchedRatios[ObjectIdentifier(box)] = WeakBox(box: box) }
        if restyled.contains(ObjectIdentifier(el)) || box.placement != place {
            box.placement = place
            NNYoga.apply(ys, to: box.yoga, place)
            box.ratioWidth = .nan // its node's width and min-width are the style's again
            box.ratioExtra = 0 // and its height and padding
            box.view.apply(s, table: styles)
            if let end = box.view.stackingUntil, end.isFinite { applyAgain(el, at: end) }
            stacking.note(box, s)
            box.view.backgroundSources = NNBackgroundImages.sources(s, resolve: resolveAsset)
            box.view.maskSources = NNBackgroundImages.sources(s, .mask, resolve: resolveAsset)
            box.view.borderImageSources = NNBackgroundImages.sources(s, .borderImage, resolve: resolveAsset)
        } else if let table = box.table, table.appliedMinHeight != 0 {
            // the style's min-height again, not its rows' (resolveTableHeights; syncTable resets it): a <table
            // style=height:50px> of 3 × 40 px rows, 2 then removed, is 50 tall (Chrome 156), not the 120 of before
            NNYoga.apply(ys, to: box.yoga, place)
            box.ratioWidth = .nan
        }
        syncSVGReferences(el, box, s) // filter / clip-path / mask url(#id) of an HTML box (NNBoxView+SVGReferences)
        NNIntrinsic.ownMargins(box, s) // block flow: the children it collapses with join them (syncItems)
        let containment = s.containment(replaced: box.kind == .image || box.kind == .hosted)
        // a transform makes the box the containing block of its fixed descendants too (Transforms 1 §2): they move and
        // scroll with it (WPT transform-abspos-003), as its absolute ones (NNStacking.isContainingBlock); so do a
        // filter, a backdrop filter, a perspective, preserve-3d and a will-change naming one (NNStacking.transformsBlock)
        let containsFixed = containment.isContainer || NNStacking.transformsBlock(s, root: place.isRoot)
        // (a replaced image too: sized as if it had no natural size, CSS Contain 2 §3.1; WPT contain-size-041)
        if box.kind == .container || box.kind == .text || box.kind == .grid || box.kind == .image { box.sizeContainment = containment.intersection([.size, .inlineSize]) }
        // an inline svg under size containment: sized as if it had no natural size, `contain-intrinsic-size` standing in
        // (WPT nested-flexbox-image-percentage-max-height-computes-as-none: 60 × 60, not its 300-wide default)
        else if box.hostedView is NNInlineSVGView { box.sizeContainment = containment.intersection([.size]) }
        // the containing block of absolute descendants (NNStacking.isContainingBlock): they are not in the initial one
        let blockContainer = containsFixed || s[.position].keyword != "static"
        // a Yoga root (a table cell, a grid item, an atomic inline, a float): its absolute descendants whose containing
        // block is outside it are laid out against that block (NNBox.foreignBlock), not the root Yoga gives them
        let cut = s.display == "table-cell" || place.gridItem || place.atomic || place.floating
        return (s, ys, place, (containsFixed, blockContainer, cut))
    }

    /// sync's step for an <img> / <video> box.
    @inline(never)
    private func syncImage(_ el: NNElement, _ box: NNBox, _ s: NNComputedStyle, _ place: NNYoga.Placement) {
        let player = media(for: el) // a video's picture is its poster (DOM/NNMedia)
        let pick = player != nil ? nil : imageCandidate(el)
        let src = player != nil ? el.props["poster"]?.string.flatMap { $0.isEmpty ? nil : $0 } : pick?.url
        let url = src.flatMap(resolveAsset)
        (box.view as? NNImageView)?.autoRatio = el.autoRatio
        if (box.view as? NNImageView)?.configure(source: url, style: s, attributes: NNImageView.attributeSize(el.props), density: pick?.density ?? 1,
                                                   contentHeight: place.percentBasisAuto && place.inFlexColumn) == true {
            YGNodeMarkDirty(box.yoga) // its natural size or ratio changed (synced now: laid out by this flush)
        }
        if player == nil, el.id > 0 { syncImageRequest(el, url: url, density: pick?.density ?? 1) } // an island's: load / error (NNImageEvents)
        if let player, let view = box.view as? NNImageView { player.sync(view: view, style: s, poster: src != nil) }
    }

    /// sync's step for a box of inline content.
    @inline(never)
    private func syncText(_ el: NNElement, _ box: NNBox, _ s: NNComputedStyle) {
        box.restoreText()
        if box.textDirty {
            var content = NNInlineContent(block: s, fonts: fonts, atomic: isAtomicInline, of: el)
            content.editedLeaf = box.editedLeaf
            setInlineMarkers(&content)
            setFirstLetter(&content, for: el)
            content.firstLine = firstLineStyle(for: el)
            content.keepsMarkerLine = true
            addMarker(el, s, to: &content)
            for node in layoutChildren(el) { content.append(node) }
            if let alt = imageFallback(el)?.alt, !alt.isEmpty { content.appendText(alt, style: s) } // a broken <img>'s
            box.text = content.finish()
            box.recordOffset(content.editOffset)
            box.text?.document = self // (url() filters on inline boxes)
            box.textDirty = false
            syncAtomics(box, content.atomicElements, alphas: content.atomicAlphas)
        } else {
            syncAtomics(box, box.items.compactMap(\.owner))
        }
        // a block of nothing but collapsible white space (`<p>\n</p>`) has no line box: its margins collapse through
        // it as an empty block's (CSS 2.1 §8.3.1, §9.4.2; WPT counter-scoping-003: Chrome 156 16 px, MAIN 32)
        if box.text == nil, box.items.isEmpty {
            let c = NNIntrinsic.collapsing(box, el, s)
            NNIntrinsic.collapseMargins([], in: box, top: c.top, bottom: c.bottom, through: c.through)
        }
    }

    /// sync's last step, its content synced.
    @inline(never)
    private func syncDone(_ el: NNElement, _ box: NNBox, _ s: NNComputedStyle, _ ys: NNComputedStyle, _ place: NNYoga.Placement, definiteWidth: Bool) {
        if NNIntrinsic.hasSizingKeyword(ys) { NNIntrinsic.applySizingKeywords(box, ys) } // its content is synced now
        NNIntrinsic.applyRatioMinWidth(box, ys, place) // (an aspect-ratio box's automatic minimum width, its content synced)
        syncMarker(el, box, s)
        box.needsSync = false
        box.syncedDefiniteWidth = definiteWidth
        // Only ordinary block flow. Padding that depends on the containing
        // width can change without changing the box's own dimensions.
        box.retainedFlow = !box.keepsSyncing && !box.isAnonymous && !box.ownRoot &&
            box.floatSide == nil && box.marker == nil && box.sizeContainment.isEmpty &&
            !box.atomicsHeightFromLayout && place.inlineAlign == nil && !place.stretchedHeight &&
            s[.position].keyword == "static" && !s.listItem && !Self.hasPercentHeight(box) &&
            s[.paddingLeft].number != nil && s[.paddingTop].number != nil &&
            s[.paddingRight].number != nil && s[.paddingBottom].number != nil &&
            ((s.display == "block" && (box.kind == .text || box.kind == .container) &&
              el.tag != "fieldset" && el.tag != "details" && box.items.allSatisfy(\.retainedFlow)) ||
             (place.atomic && box.hostedView is NNInlineSVGView))
    }

    /// The URL an `<img>` shows (Model/NNImageSource): its `srcset`'s candidate for the media environment, else `src`;
    /// in a `<picture>`, the first `<source>` before it whose `media` matches and whose `type` ImageIO decodes gives the
    /// candidates (HTML §4.8.4.3.4). Picked again when the environment changes (`invalidate`) or a source does
    /// (`pictureChanged`). Android: NNDocument.imageURL.
    func imageURL(_ el: NNElement) -> String? { imageCandidate(el)?.url }

    /// A broken `<img>` (its file failed to load, or it has no source) not shown as a replaced box, HTML §15.4.3 as Chrome
    /// 157 renders it: with alt text, or without definite sizes (a `width` and a `height`, or a `width` and the
    /// attributes' ratio), it is a non-replaced box of its display holding a 16 px icon (none for `alt=""`, which
    /// represents nothing, or without a source) and the alt text beside it, laid out as a text box (`imageFallbackStyle`);
    /// else it stays a replaced box of those sizes (the attributes' natural size). Android: NNDocument.imageFallback.
    func imageFallback(_ el: NNElement, style: NNComputedStyle? = nil) -> (alt: String, icon: Bool)? {
        // (an image that never failed and has a source is not picked again here: this runs at every sync of its parent)
        guard el.tag == "img", let s = style ?? el.style, el.failedImage != nil || el.props["src"] == nil && el.props["srcset"] == nil else { return nil }
        let url = imageURL(el).flatMap(resolveAsset)
        guard url == nil || url == el.failedImage else { return nil }
        let alt = el.props["alt"]?.string ?? ""
        if alt.isEmpty, s[.width] != .keyword("auto"), s[.height] != .keyword("auto") || NNImageView.attributeSize(el.props) != nil { return nil }
        return (alt, url != nil && el.props["alt"]?.string != "")
    }

    /// The computed style of a broken `<img>` shown as its fallback (`imageFallback`; the style pass): an inline one drops
    /// its width and height (an inline non-replaced box; its content is an atomic inline's, Chrome's inline-block
    /// container); a block-level one keeps the attributes' ratio (`aspect-ratio: auto w / h`: 120 × 60 attributes under
    /// `width: auto; height: auto` are 300 × 150 in a 300 px block). The icon: the first line indented by 16 px, an auto
    /// width or height at least 16 px (a definite one stays: 10 × 10 attributes with alt text are 10 × 10).
    private func imageFallbackStyle(_ s: inout NNComputedStyle, _ el: NNElement, icon: Bool, text: Bool) {
        // (the runtime's UA sheet makes an <img> `inline-block`, an atomic inline: HTML's is `inline`, which an author's
        // `display` alone changes: its matched entries past the UA's or its style attribute)
        let authorDisplay = el.inlineDecls.contains { $0.prop == .display }
            || el.rules?.entries.contains { !$0.isUA(styles.uaEntries) && $0.decls.contains { $0.prop == .display } } == true
        if s.display == "inline" || s.display == "inline-block" && !authorDisplay { s[.width] = .keyword("auto"); s[.height] = .keyword("auto") }
        else if s[.aspectRatio].number == nil, let a = NNImageView.attributeSize(el.props), a.width > 0, a.height > 0 { s[.aspectRatio] = .number(Double(a.width / a.height)) }
        guard icon else { return }
        s[.textIndent] = .number(16)
        if s[.width] == .keyword("auto"), s[.minWidth] == .keyword("auto") { s[.minWidth] = .number(16) }
        // (under a ratio only without text: the text's lines are the ratio box's content minimum, NNYoga.ratioMinimum)
        if s[.height] == .keyword("auto"), s[.minHeight] == .keyword("auto"), s[.aspectRatio].number == nil || !text { s[.minHeight] = .number(16) }
    }

    /// `aspect-ratio: auto <ratio>` as layout reads it (DOM/NNAutoRatio): an `<img>`'s or `<video>`'s natural ratio once
    /// its view knows it (restyled when it arrives: `NNElement.autoRatio`), an outer `<svg>`'s from its attributes.
    /// The cascade's style (`s` before) and how it resolved.
    private func autoRatio(_ s: inout NNComputedStyle, _ el: NNElement, _ r: Double, _ layoutParentDisplay: String?) -> (style: NNComputedStyle, layout: NNAutoRatio.Layout) {
        el.autoRatio = el.tag == "img" || el.tag == "video"
        let natural = el.autoRatio ? (el.box?.view as? NNImageView)?.hasNaturalRatio == true : el.tag == "svg" && NNSVG.natural(el).ratio != nil
        var row: Bool?
        if layoutParentDisplay?.hasSuffix("flex") == true {
            var p = el.parent
            while let c = p, c.style?.display == "contents" || NNElement.wrapperTags.contains(c.tag) { p = c.parent }
            row = p?.style?[.flexDirection].keyword?.hasPrefix("column") != true
        }
        let cascade = s, layout = NNAutoRatio.Layout(ratio: r, natural: natural, flexRow: row)
        NNAutoRatio.resolve(&s, layout)
        return (cascade, layout)
    }

    /// The same with the candidate's density (an island's `naturalWidth`: DOM/NNImageEvents).
    func imageCandidate(_ el: NNElement) -> (url: String, density: Double)? {
        var m = NNMediaEnv(width: env.width, height: env.height, scale: Double(NNYoga.scale))
        m.dark = env.osDark; m.canHover = env.canHover; m.reduceMotion = env.reduceMotion
        m.contrastMore = env.contrastMore; m.reduceTransparency = env.reduceTransparency
        guard let picture = el.parent, picture.tag == "picture" else { return NNImageSource.candidate(el.props, env: m) }
        let sources = picture.children.prefix { $0 !== el }.filter { $0.tag == "source" }.map(\.props)
        return NNImageSource.candidate(NNImageSource.pictureSource(sources, env: m, decodes: NNImageView.decodes) ?? el.props, env: m)
    }

    /// A `<picture>`'s sources or children changed: its images pick again.
    func pictureChanged(_ picture: NNElement?) {
        guard let picture, picture.tag == "picture" else { return }
        for img in picture.children where img.tag == "img" { markNeedsSync(img) }
        setNeedsFlush()
    }

    /// HTML §15.3.13 (fieldset and legend): the rendered legend is a fieldset's first legend child, not floated or
    /// absolutely positioned. It is not in the fieldset's anonymous content box, which takes the fieldset's display (block
    /// flow, a flex row or column, a grid: shadcn's FieldSet `flex flex-col gap-4` puts no gap after it, a `grid` fieldset
    /// no grid area), but over the fieldset's block-start border (NNBox.layoutLegend), the padding below it
    /// (`legendPadding`). Android: NNDocument.renderedLegend.
    static func renderedLegend(_ fieldset: NNElement, _ legend: NNElement, _ cs: NNComputedStyle) -> Bool {
        guard legend.tag == "legend", fieldset.tag == "fieldset", cs[.float].keyword ?? "none" == "none",
              cs[.position].keyword != "absolute", cs[.position].keyword != "fixed" else { return false }
        return fieldset.styleChildElements.first(where: { $0.tag == "legend" }) === legend
    }

    /// A fieldset with a rendered legend: its Yoga top padding, so that the content starts below the space the legend
    /// takes from the border edge (its border box centred on the border when the border is the thicker, then its bottom
    /// margin; at least the border) plus the style's padding; from the legend's last layout (resolveLegends lays out again
    /// when it changed). A size-contained fieldset is as tall as if it had no content (CSS Containment 2 §3.2): its
    /// legend is left out of its height (the style's padding), its content still starts below the legend (NNBox's
    /// size-contained layout adds `legendInset`; Chrome 157). Android: NNDocument.legendPadding.
    static func legendPadding(_ box: NNBox, _ s: NNComputedStyle, _ legend: NNBox) -> Float {
        let padding = Float(s[.paddingTop].number ?? 0)
        return box.sizeContainment.contains(.size) ? padding : legendInset(s, legend) + padding
    }

    /// The space a rendered legend takes below a fieldset's border edge (legendPadding without the style's padding).
    static func legendInset(_ s: NNComputedStyle, _ legend: NNBox) -> Float {
        guard !legend.layoutFrame.isNull else { return 0 }
        return legendInset(s, height: Float(legend.layoutFrame.height), marginBottom: YGNodeLayoutGetMargin(legend.yoga, .bottom))
    }

    /// legendInset for a legend `height` tall with that bottom margin.
    static func legendInset(_ s: NNComputedStyle, height: Float, marginBottom: Float) -> Float {
        let border = Float(s[.borderTopWidth].number ?? 0), top = max(0, (border - height) / 2)
        return max(0, top + height + marginBottom - border)
    }

    /// Fieldsets with a rendered legend (legendPadding), checked after every layout while they have one.
    var legendBoxes: [ObjectIdentifier: WeakBox] = [:]

    /// After a layout: a fieldset's top padding from its rendered legend as laid out now; true when one changed and the
    /// document lays out again (once when a legend appears or its height changes).
    private func resolveLegends() -> Bool {
        var changed = false
        for (key, entry) in legendBoxes {
            guard let box = entry.box, box.owner != nil, let s = box.owner?.style, let legend = box.items.first(where: \.isLegend) else {
                legendBoxes[key] = nil; continue
            }
            let padding = Self.legendPadding(box, s, legend)
            if abs(padding - YGNodeStyleGetPadding(box.yoga, .top).value) > 0.01 {
                YGNodeStyleSetPadding(box.yoga, .top, padding)
                changed = true
            }
            if box.sizeContainment.isEmpty, let w = legendMinWidth(box, s, legend) { YGNodeStyleSetMinWidth(box.yoga, w); changed = true }
        }
        return changed
    }

    /// A fieldset sized by its content (an auto width: an inline-block, a flex item, a float, an absolute box) is at
    /// least as wide as its rendered legend's max-content width (Blink's fieldset intrinsic sizes, HTML §15.3.13), up to
    /// the room its parent has: Yoga measured its content only. The min-width to lay out again with, or nil (wide
    /// enough, a definite width: `w-max`'s legend is NNIntrinsic's; size containment: sized as if empty in its width,
    /// CSS Containment 2 §3.2, the legend included: Chrome). Android: NNDocument.legendMinWidth.
    private func legendMinWidth(_ box: NNBox, _ s: NNComputedStyle, _ legend: NNBox) -> Float? {
        guard s[.width] == .keyword("auto") || s[.width] == .keyword("fit-content"), box.sizeContainment.isEmpty, !box.layoutFrame.isNull else { return nil }
        let edges = NNIntrinsic.horizontalEdges(s)
        let want = (NNIntrinsic.maxContentWidth(legend) + NNIntrinsic.horizontalMargins(legend) - 0.001).rounded(.up) + edges // (whole px: NNIntrinsic.legendWidth)
        guard box.layoutFrame.width + 0.5 < want else { return nil }
        let room = box.parentBox.map { p in p.layoutFrame.isNull ? env.width : p.layoutFrame.width - NNIntrinsic.horizontalEdges(p.owner?.style) }
            ?? env.width
        let target = min(want, room - NNIntrinsic.horizontalMargins(box))
        guard target > box.layoutFrame.width + 0.5 else { return nil }
        return Float(target - (s[.boxSizing].keyword == "content-box" ? edges : 0))
    }

    /// How a block-level child with style `cs` sits in a container with style `s`: its Yoga placement, and whether
    /// its width is definite (does not depend on its content). `replaced`: an image or a native control; `intrinsic`: an
    /// image or an inline svg, sized from its intrinsic size; `button`: a `<button>` element; `textarea`: a `<textarea>`.
    /// The form controls a hosted view draws (Android: NNControl.kind).
    static let formControlTags: Set<String> = ["input", "select", "textarea", "progress", "meter"]

    func placement(of cs: NNComputedStyle, in s: NNComputedStyle, definiteWidth: Bool, replaced: Bool = false,
                   intrinsic: Bool = false, button: Bool = false, control: Bool = false) -> (NNYoga.Placement, definite: Bool) {
        let isFlex = s.display == "flex" || s.display == "inline-flex"
        let isGrid = s.display == "grid" || s.display == "inline-grid" // items are placed in their grid areas
        let columnLike = !isFlex || (s[.flexDirection].keyword ?? "row").hasPrefix("column")
        let align = cs[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? (isFlex ? s[.alignItems].keyword ?? "normal" : "stretch")
        let stretched = align == "stretch" || align == "normal"
        let width = cs[.width]
        let definite: Bool
        switch width {
        case .number: definite = true
        case .percent: definite = definiteWidth
        // a growing item of a row flex container of definite width: its post-flexing width is definite (Flexbox §9.8.1),
        // so its children's percentages resolve against it (shadcn's `flex min-w-0 flex-1 flex-col` docs column, whose
        // `mx-auto w-full max-w-160` child took its content's width: an auto-margin item is not stretched)
        // (an item of a column flex container with an auto side margin is not stretched: as wide as its content)
        default:
            let autoSide = isFlex && (cs[.marginLeft] == .keyword("auto") || cs[.marginRight] == .keyword("auto"))
            definite = columnLike ? stretched && !autoSide && definiteWidth : isFlex && definiteWidth && (cs[.flexGrow].number ?? 0) > 0
        }
        var place = NNYoga.Placement(inBlockFlow: !isFlex && !isGrid, inFlexColumn: isFlex && columnLike, flexOrGridItem: isFlex || isGrid,
                                     viewportHeight: env.height, viewportWidth: env.width)
        place.gridItem = isGrid
        if isFlex, !columnLike, stretched, Self.isPercentLength(cs[.height]) { place.percentHeightNoStretch = true }
        if isFlex, width == .keyword("auto") || width == .keyword("fit-content") || width == .keyword("max-content") {
            place.shrinkToFit = columnLike ? !stretched : cs[.flexGrow].number ?? 0 == 0 && cs[.flexBasis] == .keyword("auto")
        }
        // (not an absolutely positioned box: it is never stretched, Yoga resolves its 100 % against its containing block's
        // padding box; Vela's hero `absolute size-full max-w-none` image in an `absolute inset-0` layer of an
        // `items-start` column took its height × the file's ratio as its width: 1137 × 758 on a 402 pt screen)
        let outOfFlow = cs[.position].keyword == "absolute" || cs[.position].keyword == "fixed"
        place.stretchFullWidth = width == .percent(100) && columnLike && !definiteWidth && !isGrid && !outOfFlow
        place.growFullWidth = width == .percent(100) && isFlex && !columnLike && !definiteWidth && !outOfFlow
        // An svg or image with no CSS width (Tailwind's preflight makes every svg and img `display: block`) is as wide as
        // a replaced element's intrinsic size (NNSVG.intrinsicSize, the picture's natural size), not stretched like a
        // block (an image was: 427 px tall for a 6 px picture on Android); an inline-block one on a line of its own sits
        // where the line's text-align puts it
        if place.inBlockFlow, intrinsic, width == .keyword("auto") {
            if cs.display.hasPrefix("inline") {
                place.inlineAlign = Self.lineAlign(s)
            } else {
                place.replacedAlign = .flexStart
            }
            return (place, false)
        }
        // An inline-block (inline-flex, inline-grid) on a line of its own sits in a line box where the line's text-align
        // puts it, instead of being stretched like a block: as wide as its content, or as its width (`inline-block w-10`
        // was a block, its margins collapsing with its siblings' and the text-align ignored).
        // A form control too, on the line box's baseline (NNIntrinsic.inlineBaseline: a textarea's bottom margin edge,
        // a text control's text baseline, a checkbox's bottom edge; Chrome 157: an `overflow: visible` textarea alone in
        // a 16px / 1.5 block is 138 + 8 + the strut's 7 below it, not a block's 138; hookform-resolvers' input alone
        // before an error <p> kept its 208 px, not the form's width; as Android places its controls).
        if place.inBlockFlow, !replaced || control, cs.display.hasPrefix("inline-") {
            place.inlineAlign = Self.lineAlign(s)
            return (place, width.keyword == nil && definite)
        }
        // a block-level form control (`display: block`) is as wide as its intrinsic width, not stretched: its auto width
        // is not a block's (HTML §15.5 widgets; Chrome 157: a block input 208 px in a 300 px div, a textarea 222)
        if place.inBlockFlow, control, width == .keyword("auto") {
            place.replacedAlign = .flexStart
            return (place, false)
        }
        // `width: fit-content` (Tailwind's `w-fit`), or an auto width under `max-width: fit-content | max-content` (the
        // same used width), and the same for the height in a row flex container: shrink-to-fit instead of stretched, at
        // the start unless auto margins center it (Yoga's cross-axis auto margins), where the box would be stretched
        func fits(_ size: NNProp, _ max: NNProp) -> Bool {
            cs[size] == .keyword("fit-content") || (cs[size] == .keyword("auto") && (cs[max] == .keyword("fit-content") || cs[max] == .keyword("max-content")))
                || (size == .height && (cs[size] == .keyword("min-content") || cs[size] == .keyword("max-content"))) // a block's own content height
                // a caption outside a table in block flow: wrapped in an anonymous table (CSS 2.1 §17.2.1), whose auto width is
                // shrink-to-fit (WPT flexbox_stf-table-caption; a flex or grid item is blockified: stretched, Chrome)
                || (size == .width && cs.display == "table-caption" && cs[size] == .keyword("auto") && place.inBlockFlow
                    && s.display != "table" && s.display != "inline-table")
                // a block-level <button> (`display: block | flex | grid`): its auto width is fit-content (HTML §15.5.2's
                // button layout; Chrome: a `flex` / `grid` button is as wide as its content; WPT
                // grid-container-ignores-first-letter-002); a flex or grid item is stretched as any other
                || (size == .width && button && cs[size] == .keyword("auto") && place.inBlockFlow)
        }
        if stretched, !isGrid, columnLike ? fits(.width, .maxWidth) : fits(.height, .maxHeight) {
            place.replacedAlign = .flexStart
            if columnLike { return (place, false) }
        }
        if place.inBlockFlow, !replaced, width == .keyword("auto") {
            let (left, right) = (cs[.marginLeft], cs[.marginRight])
            let autoOrZero = { (m: NNStyleValue) in m == .keyword("auto") || m == .number(0) }
            if (left == .keyword("auto") || right == .keyword("auto")) && autoOrZero(left) && autoOrZero(right) {
                // CSS 2.1 §10.3.3: stretch the border box, then NNBox.autoMarginShift distributes any space left
                // by max-width. A synthetic 100% width adds the edges again for content-box, and in a content-sized
                // parent it can size the parent from max-content (tailnext's Steps: 896 in a 395 px column).
                if cs[.boxSizing].keyword == "content-box" { place.autoMarginsStretch = !outOfFlow }
                else if definiteWidth { place.autoMarginsFill = true }
                else { place.autoMarginsStretch = true }
            }
        }
        return (place, isGrid || definite)
    }

    static func isPercent(_ v: NNStyleValue) -> Bool { if case .percent = v { return true }; return false }

    /// A box with an aspect-ratio and a percentage height in a grid item of no definite height (commerce's `aspect-square
    /// h-full` link in its tile): the item's height is its row's, known once the tracks are sized, and while they are sized
    /// the percentage is auto (CSS Sizing 3 §5.2.1, Grid §6.6): the ratio gives the box's height, which sizes the row.
    /// Then it resolves against the laid-out item (`HeightBasis.afterLayout`); Yoga, which drops the ratio when both sides
    /// are set (NNYoga.apply), would keep the box at its content's height.
    static func ratioAgainstGridItem(_ s: NNComputedStyle, _ parent: NNElement) -> Bool {
        guard (s[.aspectRatio].number ?? 0) > 0, isPercent(s[.height]) else { return false }
        var item = parent
        while item.style?.display == "contents", let p = item.parent { item = p }
        // (a box that is itself the grid item, its parent the grid: its percentage is of its grid area, definite)
        guard let ist = item.style, ist[.height].number == nil, !ist.display.hasSuffix("grid") else { return false }
        var p = item.parent
        while let cur = p, cur.style?.display == "contents" { p = cur.parent }
        return p?.style?.display.hasSuffix("grid") == true
    }
    /// A percentage length or one mixing % and px.
    static func isPercentLength(_ v: NNStyleValue) -> Bool {
        if case .list(let parts) = v { return parts.contains(where: isPercent) }
        return isPercent(v)
    }

    /// A percentage height, min-height or max-height (or one mixing % and px).
    static func hasPercentHeight(_ s: NNComputedStyle) -> Bool {
        [s[.height], s[.minHeight], s[.maxHeight]].contains {
            switch $0 {
            case .percent: return true
            case .list(let parts): return parts.contains { if case .percent = $0 { return true }; return false }
            default: return false
            }
        }
    }

    /// A `calc(% ± px)` height, min-height or max-height.
    static func hasMixedPercentHeight(_ s: NNComputedStyle) -> Bool {
        [s[.height], s[.minHeight], s[.maxHeight]].contains { if case .list = $0 { return isPercentLength($0) }; return false }
    }

    /// What the height of `el`'s box is for its in-flow children's percentage heights (CSS Sizing 3 §2, CSS 2.1
    /// §10.5): `definite` for a length; a percentage of a definite height; an absolute or fixed box with both vertical
    /// insets; a grid item (its area); a flex item stretched in a row of definite height; the root (the viewport).
    /// `afterLayout` for a flex item stretched in a row of indefinite height (Flexbox §9.4 step 11) or flexed in a column
    /// (§9.8: its used size, after flexing), and a percentage of such a height: the percentages resolve against the
    /// laid-out size (`deferredHeights`). `indefinite` for an auto-height block: `h-full` in it is auto, as in Chrome.
    /// Our own wrappers (`nn-*`) and presented overlay parts are sized natively: definite. Table parts: `tableBasis`.
    enum HeightBasis { case definite, afterLayout, indefinite }

    /// A flex item with an auto height stretched across a row flex container's line (CSS Align 3 §6.1, Flexbox §9.4 step 11).
    static func stretchedInRow(_ s: NNComputedStyle, _ ps: NNComputedStyle) -> Bool {
        guard s[.height] == .keyword("auto"), s[.marginTop] != .keyword("auto"), s[.marginBottom] != .keyword("auto") else { return false }
        let align = s[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? ps[.alignItems].keyword ?? "normal"
        return align == "stretch" || align == "normal"
    }

    /// A flex item stretched across a column flex container (its width is the container's: definite).
    static func stretchedInColumn(_ s: NNComputedStyle, _ ps: NNComputedStyle) -> Bool {
        guard (ps[.flexDirection].keyword ?? "row").hasPrefix("column") else { return false }
        let own = s[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 }
        let align = own ?? ps[.alignItems].keyword ?? "normal"
        return (align == "stretch" || align == "normal") && s[.marginLeft] != .keyword("auto") && s[.marginRight] != .keyword("auto")
    }

    func heightBasis(_ el: NNElement) -> HeightBasis {
        var el = el
        while el.style?.display == "contents", let p = el.parent { el = p }
        guard let s = el.style, !el.tag.hasPrefix("nn-"), el.props["$nnPart"] == nil else { return .definite }
        if s.display.hasPrefix("table") { return tableBasis(el) }
        let parent: NNElement? = {
            var p = el.parent
            while let cur = p, cur.style?.display == "contents" { p = cur.parent }
            return p
        }()
        switch s[.height] {
        case .number:
            // a column flex item whose percentage flex basis is content (the column's height is not definite) has no
            // definite height for its children: its main size is the flexed one (Flexbox §9.8; WPT percentage-heights-018)
            if let ps = parent?.style, ps.display.hasSuffix("flex"), (ps[.flexDirection].keyword ?? "row").hasPrefix("column"),
               Self.isPercentLength(s[.flexBasis]), heightBasis(parent!) == .indefinite { return .indefinite }
            return .definite
        case .percent:
            // a grid item's percentage is of its grid area (definite once the tracks are sized)
            guard let parent, let ps = parent.style else { return .definite }
            if ps.display.hasSuffix("grid") || parent.tag.hasPrefix("nn-") { return .definite }
            return heightBasis(parent)
        default: break
        }
        let position = s[.position].keyword
        if position == "absolute" || position == "fixed", s[.top] != .keyword("auto"), s[.bottom] != .keyword("auto") { return .definite }
        guard let parent, let ps = parent.style else { return .definite } // the root: the initial containing block
        // an aspect-ratio with a definite width: the height follows from it (CSS Sizing 4 §5.1); an auto width is definite
        // in block flow, and as a stretched item of a column flex container (Flexbox §9.8: shadcn's AspectRatio in a
        // `flex flex-col`, whose `size-full` child fills it in Chrome)
        if (s[.aspectRatio].number ?? 0) > 0, s[.width].number != nil || Self.isPercent(s[.width])
            || s[.width] == .keyword("auto") && position != "absolute" && position != "fixed" && !ps.display.hasSuffix("grid")
                && (!ps.display.hasSuffix("flex") || Self.stretchedInColumn(s, ps)) {
            return .definite
        }
        // (an auto-height box in a table part is not: a cell's content, or a box misparented in a row or row group, which
        // sits in an anonymous cell: react-day-picker's `tr.flex` weeks, whose `aspect-square` days are not stretched to a
        // definite height but take it from their width, as in Chrome)
        if ps.display.hasSuffix("grid") || parent.tag.hasPrefix("nn-") { return .definite }
        guard ps.display.hasSuffix("flex"), position != "absolute", position != "fixed" else { return .indefinite }
        if (ps[.flexDirection].keyword ?? "row").hasPrefix("column") {
            // (or any item of a column whose height is definite: its post-flexing height is definite then, Flexbox §9.8
            // rule 1; a `max-h-full` box over a `max-h-full` img in a centred 100 px column is 100 × 100, as in Chrome, the
            // img was 200 × 200: WPT intrinsic-percent-replaced-017)
            return s[.flexBasis] != .keyword("auto") || (s[.flexGrow].number ?? 0) > 0 || heightBasis(parent) != .indefinite ? .afterLayout : .indefinite
        }
        let align = s[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? ps[.alignItems].keyword ?? "normal"
        guard align == "stretch" || align == "normal" else { return .indefinite }
        return heightBasis(parent) == .definite ? .definite : .afterLayout
    }

    /// An auto-height column flex item with a content flex basis (`flex-basis: auto`, not growing): its height is
    /// definite only after flexing (Flexbox §9.8; `heightBasis` afterLayout). Chrome sizes it from its content first, where
    /// a `flex: 1 1 0%` child is its content, then lays it out at its flexed height, which the children's bases are
    /// percentages of (two `flex-1` panes split it evenly): the bases are auto in the first layout and resolved by
    /// deferredHeights (a `flex-1 min-h-0 overflow-auto` panel in a dialog's `flex flex-col` was 0 tall with the
    /// percentage taken at once).
    func contentBasisColumnItem(_ el: NNElement) -> Bool {
        var el = el
        while el.style?.display == "contents", let p = el.parent { el = p }
        var parent = el.parent
        while let cur = parent, cur.style?.display == "contents" { parent = cur.parent }
        guard let s = el.style, let ps = parent?.style, ps.display.hasSuffix("flex"), (ps[.flexDirection].keyword ?? "row").hasPrefix("column") else { return false }
        return s[.height] == .keyword("auto") && s[.flexBasis] == .keyword("auto") && (s[.flexGrow].number ?? 0) <= 0
    }

    /// What a percentage flex basis of the column `el`'s children resolves against (Flexbox §7.2.3, §9.8). `indefinite`:
    /// the column's height comes from its content and stays indefinite (an auto-height block; a column flexed in such a
    /// column, a `max-h` dialog's `flex-1 min-h-0` body; a grid item not stretched): the basis is `content` (two `flex-1`
    /// items over 20 and 40 px are 20 / 40 in Chrome 157). `afterLayout`: the column is sized from its content, then laid
    /// out again at that height, definite then (stretched in an auto row or an auto grid row, a content-basis column item,
    /// a flexed column inside one of these): the content first, the percentage of the laid-out height after
    /// (deferredHeights: 30 / 30 beside each other in a stretched column). `definite`: Yoga's (a column flexed or
    /// stretched against a definite height). A `flex-1 h-[22px]` field with a 32 px line is 32 in all but the last
    /// (flex-grown-input-height-fix: it was 22 in a stretching row, a `flex-1` column of an auto column, a grid item).
    func percentBasis(_ el: NNElement) -> HeightBasis {
        var el = el
        while el.style?.display == "contents", let p = el.parent { el = p }
        var parent = el.parent
        while let cur = parent, cur.style?.display == "contents" { parent = cur.parent }
        switch heightBasis(el) {
        case .indefinite: return .indefinite
        case .definite:
            guard let s = el.style, let parent, let ps = parent.style, ps.display.hasSuffix("grid"), s[.height] == .keyword("auto"),
                  !el.tag.hasPrefix("nn-"), el.props["$nnPart"] == nil else { return .definite }
            let align = s[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? ps[.alignItems].keyword ?? "normal"
            if align != "stretch" && align != "normal" { return .indefinite }
            return heightBasis(parent) == .definite ? .definite : .afterLayout
        case .afterLayout:
            guard let s = el.style, let parent, let ps = parent.style else { return .definite }
            if Self.isPercent(s[.height]) { return percentBasis(parent) }
            guard ps.display.hasSuffix("flex"), s[.height] == .keyword("auto") else { return .definite }
            if (ps[.flexDirection].keyword ?? "row").hasPrefix("column") { return contentBasisColumnItem(el) ? .afterLayout : percentBasis(parent) }
            return Self.stretchedInRow(s, ps) && percentBasis(parent) != .definite ? .afterLayout : .definite
        }
    }

    /// Boxes whose percentage heights resolve against a height known after layout (`HeightBasis.afterLayout`). Every
    /// flush lays them out as auto first (`restoreDeferredHeights`, before the sync), then gives them the percentage of
    /// their container's content height from that layout, outer levels before inner ones (one layout each). The
    /// container keeps the height it was laid out at (`pinned`): the percentages do not size it (Flexbox §9.4 step 11:
    /// the stretched item's contents are laid out again in its used size, which they may overflow; §9.8 for a flexed
    /// column item; its max-height too, or the column's free space would grow it again). Kept across flushes (a box
    /// skipped by a sync keeps its place here); `set`: the heights set (NaN: none); `pinned`: 1 the height, 2 and max-height.
    /// `ratio`: the aspect-ratio taken off the child while its height is set (NaN: none). A column item's percentage flex
    /// basis in a content-sized item (`contentBasisColumnItem`, `percentBasisAuto`) is deferred the same way (`set[3]`).
    private struct DeferredHeight { var child: WeakBox, container: WeakBox, set: [Float] = [.nan, .nan, .nan, .nan], pinned = 0, done = false, ratio: Float = .nan }
    private var deferredHeights: [ObjectIdentifier: DeferredHeight] = [:]

    private func deferHeights(_ child: NNBox, in container: NNBox, _ basis: HeightBasis?) {
        let key = ObjectIdentifier(child)
        if basis != .afterLayout { if deferredHeights[key] != nil { deferredHeights[key] = nil }; return }
        if deferredHeights[key]?.container.box !== container { deferredHeights[key] = DeferredHeight(child: WeakBox(box: child), container: WeakBox(box: container)) }
    }

    /// Before a flush's sync: the deferred boxes back at their synced heights (auto: `percentHeightAuto`), their
    /// containers unpinned (an auto height: only those are pinned), so this flush's layout sizes them without the
    /// percentages (no feedback, and a row that got shorter lets them shrink).
    private func restoreDeferredHeights() {
        // the atomic inlines' line blocks too (`heightFromLayoutHosts`): laid out with the atomics' percentages as auto first,
        // then given the block's height from that layout (resolveAtomicBlockHeights), not a height kept from an earlier
        // layout (before a picture loaded: a `max-h-full` picture alone in a flexed `max-h-full` column item was held at
        // the 18 px of its empty line, then left auto at 200 × 200; Chrome 100 × 100, WPT intrinsic-percent-replaced-017)
        for entry in heightFromLayoutHosts { if let host = entry.box, host.atomicsHeightFromLayout, host.atomicsBlockHeight != nil { host.atomicsBlockHeight = nil } }
        for (key, var entry) in deferredHeights {
            if let child = entry.child.box {
                if !entry.set[0].isNaN { YGNodeStyleSetHeightAuto(child.yoga) }
                if !entry.set[1].isNaN { YGNodeStyleSetMinHeight(child.yoga, .nan) }
                if !entry.set[2].isNaN { YGNodeStyleSetMaxHeight(child.yoga, .nan) }
                if !entry.set[3].isNaN { YGNodeStyleSetFlexBasisAuto(child.yoga) }
                if !entry.ratio.isNaN { YGNodeStyleSetAspectRatio(child.yoga, entry.ratio) }
            }
            if entry.pinned > 0, let container = entry.container.box {
                YGNodeStyleSetHeightAuto(container.yoga)
                if entry.pinned == 2 { YGNodeStyleSetMaxHeight(container.yoga, .nan) }
            }
            entry.set = [.nan, .nan, .nan, .nan]; entry.pinned = 0; entry.done = false; entry.ratio = .nan
            deferredHeights[key] = entry
        }
    }

    /// After a layout: the deferred percentage heights with no deferred box above them still waiting, against their
    /// containers' content heights now; true when some were resolved and the document lays out once more (the next
    /// level then resolves against the heights set here).
    private func resolveDeferredHeights() -> Bool {
        var waiting = Set<ObjectIdentifier>()
        for entry in deferredHeights.values where !entry.done { if let o = entry.child.box?.owner { waiting.insert(ObjectIdentifier(o)) } }
        guard !waiting.isEmpty else { return false }
        var resolved = false
        for (key, var entry) in deferredHeights where !entry.done {
            guard let child = entry.child.box, let container = entry.container.box, let s = child.owner?.style,
                  child.placement?.percentHeightAuto == true || child.placement?.percentBasisAuto == true else { deferredHeights[key] = nil; continue }
            var above = child.owner?.parent
            while let el = above, !waiting.contains(ObjectIdentifier(el)) { above = el.parent }
            if above != nil { continue } // an outer level first
            entry.done = true; resolved = true
            defer { deferredHeights[key] = entry }
            guard !container.layoutFrame.isNull else { continue }
            let e = { (edge: YGEdge) in YGNodeLayoutGetPadding(container.yoga, edge) + YGNodeLayoutGetBorder(container.yoga, edge) }
            let insets = e(.top) + e(.bottom)
            let inner = max(0, Float(container.layoutFrame.height) - insets)
            func px(_ v: NNStyleValue) -> Float {
                switch v {
                case .percent(let p): return Float(p) / 100 * inner
                case .list: return NNEnvLength.resolve(v, basis: Double(inner)).map { Float($0) } ?? .nan // calc(% + px), min(%, px)
                default: return .nan
                }
            }
            entry.set = [px(s[.height]), px(s[.minHeight]), px(s[.maxHeight]), child.placement?.percentBasisAuto == true ? px(s[.flexBasis]) : .nan]
            if !entry.set[3].isNaN { YGNodeStyleSetFlexBasis(child.yoga, entry.set[3]) }
            if !entry.set[0].isNaN { YGNodeStyleSetHeight(child.yoga, entry.set[0]) }
            // with a definite width too the ratio gives neither side (Sizing 4 §5.1; Yoga would size the width from it)
            let ratio = YGNodeStyleGetAspectRatio(child.yoga), w = YGNodeStyleGetWidth(child.yoga).unit
            if !entry.set[0].isNaN, !ratio.isNaN, w == .point || w == .percent { entry.ratio = ratio; YGNodeStyleSetAspectRatio(child.yoga, .nan) }
            if !entry.set[1].isNaN { YGNodeStyleSetMinHeight(child.yoga, entry.set[1]) }
            if !entry.set[2].isNaN { YGNodeStyleSetMaxHeight(child.yoga, entry.set[2]) }
            // with its percentage basis, a child's automatic minimum (Flexbox §4.5: `min-height: auto`, not a scroll
            // container) is its content height, which the content basis gave it before (NNYoga.apply's `contentMin`):
            // its min-height now (two `flex-1` children over 100 and 20 px are 100 and 20 tall in Chrome, not 60 and 60)
            // (or its `height` where that is smaller: the specified size suggestion, §4.5; two `flex-1` items over 20 and
            // 40 px with `h-[100px]` / `h-[10px]` in a stretched column are 30 / 30, not 20 / 40)
            if !entry.set[3].isNaN, entry.set[1].isNaN, s[.minHeight] == .keyword("auto"), !s.isScrollContainer, !child.layoutFrame.isNull {
                var floor = NNGridEngine.pass { NNContentHeight(child.yoga, Float(child.layoutFrame.width)) }
                if s[.boxSizing].keyword == "content-box" {
                    for e in [YGEdge.top, .bottom] { floor -= YGNodeLayoutGetPadding(child.yoga, e) + YGNodeLayoutGetBorder(child.yoga, e) }
                }
                if let h = s[.height].number { floor = min(floor, Float(h)) }
                entry.set[1] = max(floor, 0); YGNodeStyleSetMinHeight(child.yoga, entry.set[1])
                NNFloats.Pass.dirtyHost(of: child)
            }
            // the container stays as laid out (an auto height; not itself a deferred box, whose height is set; for a
            // deferred basis also one whose deferred limits leave its height auto: a `max-h-full` item's 0 % child would
            // empty it, Chrome keeps it at its clamped content height: x18 of the skeptic's matrix)
            let own = deferredHeights[ObjectIdentifier(container)]
            if let cs = container.owner?.style, case .keyword = cs[.height], own == nil || !entry.set[3].isNaN && own!.set[0].isNaN,
               !deferredHeights.values.contains(where: { $0.pinned > 0 && $0.container.box === container }) {
                let h = YGNodeStyleGetBoxSizing(container.yoga) == .contentBox ? inner : Float(container.layoutFrame.height)
                YGNodeStyleSetHeight(container.yoga, h)
                entry.pinned = 1
                if case .keyword = cs[.maxHeight] { YGNodeStyleSetMaxHeight(container.yoga, h); entry.pinned = 2 }
            }
        }
        return resolved
    }

    /// Where a container's text-align puts an inline-level box alone on its line, as Yoga's cross-axis alignment in the
    /// container (whose start is its right in rtl).
    /// A box as wide as its content (shrink-to-fit: CSS 2.1 §10.3.5, §10.3.7, §10.3.9): `w-fit` and the like, an
    /// inline-level box on its own line, a float, an absolutely positioned box without both horizontal insets, a flex
    /// item that is not stretched in a column or does not grow in a row.
    static func contentSized(_ box: NNBox, _ s: NNComputedStyle) -> Bool {
        guard let p = box.placement, let w = s[.width].keyword, w == "auto" || w == "fit-content" || w == "max-content" else { return false }
        if p.inlineAlign != nil || p.replacedAlign != nil || p.atomic || p.floating || p.shrinkToFit { return true }
        guard s[.position].keyword == "absolute" || s[.position].keyword == "fixed" else { return false }
        return s[.left] == .keyword("auto") || s[.right] == .keyword("auto")
    }

    static func lineAlign(_ s: NNComputedStyle) -> YGAlign {
        switch s.textAlignSide {
        case "center": return .center
        case "right": return s.isRTL ? .flexStart : .flexEnd
        default: return s.isRTL ? .flexEnd : .flexStart
        }
    }

    /// `content`: an anonymous table cell's children of `el` (DOM/Table), laid out in `box` instead of `el`'s children.
    /// What syncItems' placeBlock does after placeChild: sync a float, a box in the fixed layer, an in-flow box.
    private enum BlockStep {
        case float(NNBox, NNFloats.Side)
        case fixed(NNBox, NNYoga.Placement, top: Bool)
        case flow(NNBox, NNYoga.Placement, definite: Bool)
    }

    func syncItems(_ el: NNElement, _ box: NNBox, style s: NNComputedStyle, definiteWidth: Bool, content: [NNElement]? = nil) {
        let isGrid = box.kind == .grid
        let isFlex = s.display == "flex" || s.display == "inline-flex"
        let flexRow = isFlex && !(s[.flexDirection].keyword ?? "row").hasPrefix("column")
        let contentRow = flexRow && Self.contentSized(box, s) // NNYoga.Placement.contentBasis
        let anonymousContent = content != nil, contentChildren = content ?? []
        var anonymous = box.items.filter { $0.isAnonymous && $0 !== box.floatSpacer && $0.kind != .table } // the spacer is the float pass's
        var anonymousTables = box.items.filter { $0.isAnonymous && $0.kind == .table } // around misparented table parts
        var items: [NNBox] = []
        var live = false // a box below must be synced on every flush
        var run: [NNElement] = []
        // the split inlines' parts in the run (NNInlineContent.parts), and the part of each one met so far
        var runParts: [ObjectIdentifier: NNInlineContent.Part] = [:], partKeys: [Int] = [], occurrences: [ObjectIdentifier: Int] = [:]
        var floatsChanged = false // a child started or stopped floating (it leaves or joins the Yoga children)

        /// A block-level child, or the inline-block alone on its line of a run.
        /// `inlineBlock`: an absolute box of a run whose containing block is that inline element (NNBox.inlineBlock).
        func placeBlock(_ child: NNElement, inlineBlock: Int? = nil) {
            guard let cs = child.style else { return }
            // (the layout's walk down the tree goes through here: the steps before and after the child's sync are
            // functions of their own, never inlined, so a debug build's frame per level stays small: see sync)
            switch placeChild(child, cs, inlineBlock: inlineBlock) {
            case nil: return
            case let .float(childBox, side):
                items.append(syncFloat(child, cs, side: side, changed: &floatsChanged))
                live = live || childBox.keepsSyncing
            case let .fixed(childBox, place, top):
                let mark = inlineBlocks.count // its inline-blocks are aligned in the fixed layer's layout (NNPositioning)
                sync(child, childBox, place: place, definiteWidth: true)
                (top ? topLayer.positioning : positioning).addInlineBlocks(takeInlineBlocks(from: mark))
                // its shrink-to-fit width is at least its min-content against the viewport too (absoluteMinimumWidth)
                if let minimum = Self.absoluteMinimumWidth(anchors.usedStyle(child, cs), childBox, block: CGSize(width: env.width, height: env.height)) {
                    YGNodeStyleSetMinWidth(childBox.yoga, minimum)
                }
            case let .flow(childBox, place, childDefinite):
                // a block of a positioned split inline: the containing block of its absolute descendants (NNBox.foreignSplit)
                if let id = place.splitBlock {
                    blockContainers += 1; blockContainerBoxes.append(box); splitBlocks.append((blockContainerBoxes.count, id))
                    cellMarks.append((blockContainerBoxes.count, childBox))
                }
                sync(child, childBox, place: place, definiteWidth: childDefinite)
                if place.splitBlock != nil { blockContainers -= 1; blockContainerBoxes.removeLast(); splitBlocks.removeLast(); cellMarks.removeLast() }
                placedChild(cs, childBox, place)
            }
        }

        /// placeBlock's step before the child's sync: what is left to do (nil: nothing, a box synced before).
        @inline(never)
        func placeChild(_ child: NNElement, _ cs: NNComputedStyle, inlineBlock: Int?) -> BlockStep? {
            let childBox = ensureBox(child)
            childBox.inlineHost = nil
            // it leaves (joins) the container's Yoga children for a root of its own
            if childBox.inlineBlock != inlineBlock { childBox.inlineBlock = inlineBlock; floatsChanged = true }
            let foreign = inlineBlock == nil && box.kind == .container && cs[.position].keyword == "absolute" ? foreignBlock() : nil
            if childBox.foreignBlock !== foreign { childBox.foreignBlock = foreign; floatsChanged = true }
            let inSplit = foreign == nil ? nil : splitBlocks.last.flatMap { $0.count == blockContainerBoxes.count ? $0.id : nil }
            if childBox.foreignSplit != inSplit { childBox.foreignSplit = inSplit; floatsChanged = true }
            // inside split inlines: their offsets and opacity (splitCarry)
            let carry = splitSeen == spliceGeneration ? splitCarry(child, in: el) : (shift: CGPoint.zero, alpha: CGFloat(1))
            if childBox.view.inlineAlpha != carry.alpha { childBox.view.inlineAlpha = carry.alpha; NNBoxAnimations.transition(childBox.view, from: nil, to: cs) }
            let legend = Self.renderedLegend(el, child, cs) // (leaves or joins the Yoga children too)
            if childBox.isLegend != legend { childBox.isLegend = legend; floatsChanged = true }
            if !legend { childBox.view.legendCut = nil }
            if let side = isFlex || isGrid ? nil : NNFloats.side(cs, in: s) {
                return .float(childBox, side)
            }
            if childBox.floatSide != nil { childBox.floatSide = nil; floatsChanged = true }
            let position = cs[.position].keyword
            let top = !topLayer.entries.isEmpty && topLayer.inLayer(child) // in the top layer wherever it is (DOM/NNTopLayer)
            if presentedPositioners != nil, !top, position == "fixed", child.props["$nnPart"]?.string == "positioner" {
                live = true // collect it even when its ancestors would otherwise reuse their layout
                presentedPositioners?.append(childBox)
                let place = NNYoga.Placement(viewportHeight: env.height, viewportWidth: env.width)
                if !childBox.isSynced(place, definiteWidth: true) { sync(child, childBox, place: place, definiteWidth: true) }
                return nil
            }
            let fixedLayer = position == "fixed" && (top || overlayDepth == 0 && fixedContainers == 0)
            if childBox.inFixedLayer != fixedLayer { // it paints as an absolute box when it is placed in a container
                childBox.inFixedLayer = fixedLayer
                stacking.note(childBox, cs)
            }
            if fixedLayer { // in an overlay or a container: placed in it (absolute)
                // before its own fixed descendants, which paint above it at an equal z-index (a popover's positioner
                // inside a fixed drawer), as in CSS painting order
                if top { topLayer.collect(child, childBox, document: self) } else { positioning.addFixed(childBox) }
                childBox.staticParent = box
                childBox.staticAfter = items.last(where: \.isInFlow)
                live = true
                let place = NNYoga.Placement(viewportHeight: env.height, viewportWidth: env.width)
                return childBox.isSynced(place, definiteWidth: true) ? nil : .fixed(childBox, place, top: top)
            }
            if position == "sticky" { // in a presented container: that container's (layoutPresented)
                if overlayDepth == 0 { positioning.addSticky(childBox) } else { positioning.presenting.append(childBox) }
                live = true
            }
            let replaced = childBox.kind == .image || childBox.kind == .hosted
            var (place, childDefinite) = placement(of: cs, in: s, definiteWidth: definiteWidth, replaced: replaced,
                                                   intrinsic: childBox.kind == .image || child.tag == "svg" && childBox.kind == .hosted,
                                                   button: child.tag == "button", control: childBox.kind == .hosted && Self.formControlTags.contains(child.tag))
            place.contentBasis = contentRow && cs[.flexBasis] != .keyword("auto")
            place.splitShift = carry.shift
            if splitSeen == spliceGeneration { place.splitBlock = positionedSplit(child, in: el)?.id }
            // a percentage flex basis in a column of indefinite height is the content's; in a content-sized column item it
            // is the content's while the item is sized, then the percentage of its laid-out height (deferredHeights)
            // (not for an absolute or fixed child: flex properties do not apply to it, Flexbox §4.1, its height is its own;
            // nor for a <canvas>, which has no natural size natively (LIMITS): its content would be 0 tall, Chrome's 150)
            var basisAfterLayout = false
            if place.inFlexColumn, !childBox.isOutOfFlow, child.tag != "canvas", Self.isPercentLength(cs[.flexBasis]) {
                let basis = percentBasis(el)
                basisAfterLayout = basis == .afterLayout
                place.percentBasisAuto = basis != .definite
                if basis == .definite, case .percent(let p) = cs[.flexBasis], p > 0 {
                    place.percentBasisMinimum = cs[.minHeight] == .keyword("auto") && !cs.isScrollContainer
                }
            }
            if cs.display.hasSuffix("flex"), Self.isPercent(cs[.rowGap]), heightBasis(child) == .indefinite { place.percentRowGapZero = true }
            if place.inBlockFlow, NNYoga.hasBlockStretch(cs) { (place.stretchNoMarginTop, place.stretchNoMarginBottom) = NNIntrinsic.stretchCollapsing(box, el, s, child: cs) }
            if flexRow, !childBox.isOutOfFlow, NNYoga.stretchesToDefinite(cs, in: s), heightBasis(el) == .definite { place.stretchedHeight = true }
            if flexRow, !childBox.isOutOfFlow, childBox.kind == .image || childBox.hostedView is NNInlineSVGView, Self.stretchedInRow(cs, s),
               heightBasis(el) != .definite { place.indefiniteStretch = true }
            // (one whose containing block is a positioned inline of a line is not in the initial one: NNBox.layoutInInline)
            if cs[.position].keyword == "absolute", blockContainers == 0, inlineBlock == nil, overlayDepth == 0, !virtual.updating { place.initialBlock = true }
            // a grid's item: of its grid area, which the grid engine resolves (auto while the tracks are sized, the area at
            // placement), never the grid's own height after layout (tailnext's `h-full` cards in a grid alone in a
            // stretching row: each as tall as the whole grid); a `calc(% ± px)` one stays auto here and NNGridCpp.areaHeights
            // resolves it at placement (resolved here against the last layout's area, it sized its auto row 10 px smaller
            // at every layout)
            var basis = !childBox.isOutOfFlow && Self.hasPercentHeight(cs) ? (isGrid ? (Self.hasMixedPercentHeight(cs) ? .indefinite : .definite) : heightBasis(el)) : nil
            if basis == .definite, Self.ratioAgainstGridItem(cs, el) { basis = .afterLayout }
            if basis == .indefinite || basis == .afterLayout { place.percentHeightAuto = true }
            // a relative box's percentage top/bottom is auto when its containing block's height is not definite (a grid
            // area is; an inline parent, a block inside a <span>, is not the containing block: unknown here); a height
            // known after layout resolves it (Yoga: the laid-out height)
            if cs[.position].keyword == "relative", Self.isPercent(cs[.top]) || Self.isPercent(cs[.bottom]) {
                place.autoHeightContainer = !isGrid && s.display != "inline" && heightBasis(el) == .indefinite
            }
            // nothing below it changed (a list row React kept): its box, views and Yoga nodes stay as they are
            let synced = childBox.isSynced(place, definiteWidth: childDefinite)
            if basis == .afterLayout || basisAfterLayout || !deferredHeights.isEmpty { deferHeights(childBox, in: box, basisAfterLayout ? .afterLayout : basis) }
            if synced {
                childBox.reuseLocalLayout = readingLayout && flushDepth == 1 && childBox.retainedFlow &&
                    place.inBlockFlow && !childBox.textDirty && !YGNodeIsDirty(childBox.yoga) &&
                    layoutAnimations.isEmpty && anchors.isEmpty && floats.isEmpty && virtual.lists.isEmpty
                items.append(childBox)
                return nil
            }
            return .flow(childBox, place, definite: childDefinite)
        }

        /// placeBlock's step after an in-flow child's sync.
        @inline(never)
        func placedChild(_ cs: NNComputedStyle, _ childBox: NNBox, _ place: NNYoga.Placement) {
            live = live || childBox.keepsSyncing
            // min-width: auto keeps a flex item at least as wide as its min-content (autoMinimumWidth)
            // (a query container's content gives it no min-content: inline-size containment)
            let absolute = cs[.position].keyword == "absolute" || cs[.position].keyword == "fixed"
            if absolute, let minimum = Self.absoluteMinimumWidth(childBox.owner.map { anchors.usedStyle($0, cs) } ?? cs, childBox, block: childBox.placement?.containingBlock) {
                YGNodeStyleSetMinWidth(childBox.yoga, minimum)
            } else if cs.display == "table-caption", cs[.width] == .keyword("auto"), place.inBlockFlow, s.display != "table", s.display != "inline-table" {
                // a caption outside a table: its anonymous table has no columns, so its width is CAPMIN, the caption's
                // min-content (CSS Tables 3 §3.9.1: max(CAPMIN, min(GRIDMAX = 0, available)); Chrome: two 40 px words on two lines)
                let edges = cs[.boxSizing].keyword == "content-box" ? NNIntrinsic.horizontalEdges(cs) : 0
                YGNodeStyleSetWidth(childBox.yoga, Float(max(0, NNIntrinsic.minContentWidth(childBox) - edges)))
            } else if flexRow, !absolute, Self.autoMinimumWidth(cs, place) {
                var minimum = Float(NNIntrinsic.autoMinWidth(childBox, containerWidth: Self.lastContentWidth(box)))
                if place.stretchedHeight, cs[.width] == .keyword("auto") { // and its ratio's width (resolveRatioMinimums)
                    childBox.ratioContentMinimum = minimum
                    if !childBox.ratioWidth.isNaN { minimum = max(minimum, childBox.ratioWidth) }
                }
                if let floor = NNYoga.unshrinkableBasis(cs, place) { minimum = max(minimum, floor) }
                YGNodeStyleSetMinWidth(childBox.yoga, minimum)
                if Self.isPercentLength(cs[.width]) || Self.isPercent(cs[.maxWidth]) { // (re-resolved against the laid-out container: a calc() width too)
                    percentMinimums.append((WeakBox(box: childBox), WeakBox(box: box), minimum))
                }
            } else if flexRow, !absolute, let m = cs[.minWidth].number ?? (cs[.minWidth] == .keyword("auto") ? 0 : nil),
                      let floor = NNYoga.unshrinkableBasis(cs, place), floor > Float(m) {
                // (a px min-width below the basis: the basis, as above; so with no automatic minimum, a scroll container's:
                // a `w-fit` row over `flex: 0 0 100px; overflow: hidden` is 100 wide in Chrome, it was 0)
                YGNodeStyleSetMinWidth(childBox.yoga, floor)
            }
            if flexRow, !absolute, let cap = NNYoga.ungrowableBasis(cs, place) { YGNodeStyleSetMaxWidth(childBox.yoga, cap) }
            items.append(childBox)
        }

        // an item whose first child is a block: its inside marker is a line of its own above it (the marker is the
        // item's first inline box, wrapped in an anonymous block before the block child: CSS 2.1 §9.2.1.1, Chrome;
        // `list-inside` over loose Markdown lists, `<li><p>…</p></li>`; WPT marker-line-height)
        var markerLine = false
        func flushRun() {
            defer { run = []; runParts = [:]; partKeys = []; markerLine = false }
            guard !run.isEmpty || markerLine else { return }
            // absolute boxes with nothing but collapsible white space around them: block-level children, as before;
            // in a flex or grid container a run of white space only is not rendered, whatever its white-space
            // (Flexbox §4, Grid §6.1: shiki's "\n" between the lines of a `display: grid` <code>)
            let blank = isFlex || isGrid ? isWhiteSpaceText : isCollapsibleSpace
            if isFlex || isGrid || run.contains(where: isRunAbsolute), run.allSatisfy({ isRunAbsolute($0) || blank($0) }) {
                for node in run where isRunAbsolute(node) { placeBlock(node); node.box?.staticText = nil }
                return
            }
            if !markerLine, let lone = loneBlockAtomic(run), !(items.isEmpty && !anonymousContent && keepsFirstLine(el)) { placeBlock(lone); return }
            let ids = run.map(ObjectIdentifier.init)
            let anon = anonymous.isEmpty ? NNBox(kind: .text, owner: el, anonymous: true) : anonymous.removeFirst()
            anon.owner = el // a recycled virtual-list row hands its boxes to new elements
            if anon.textDirty || box.textDirty || anon.runNodes != ids || anon.runParts != partKeys {
                // the block's first line: text-indent, an inside list marker
                var content = NNInlineContent(block: s, fonts: fonts, firstLine: items.isEmpty, atomic: isAtomicInline, of: el)
                setInlineMarkers(&content)
                if !isFlex && !isGrid { content.isFloat = isRunFloat } // (a flex or grid container has no line-clamp: NNComputedStyle.lineClamp)
                content.isAbsolute = isRunAbsolute
                content.parts = runParts
                if items.isEmpty, !anonymousContent {
                    setFirstLetter(&content, for: el)
                    content.firstLine = firstLineStyle(for: el)
                    addMarker(el, s, to: &content)
                }
                for node in run { content.append(node) }
                anon.text = content.finish()
                anon.text?.document = self // (url() filters on inline boxes)
                anon.runNodes = ids
                anon.runParts = partKeys
                anon.textDirty = false
                syncAtomics(anon, content.atomicElements, alphas: content.atomicAlphas)
                anon.runFloats = content.floatElements.enumerated().compactMap { i, f in
                    guard let cs = f.element.style, let side = NNFloats.side(cs, in: s) else { return nil }
                    let b = syncFloat(f.element, cs, side: side, changed: &floatsChanged)
                    let alpha = i < content.floatAlphas.count ? content.floatAlphas[i] : 1 // its inline ancestors' opacity
                    if b.view.inlineAlpha != alpha { b.view.inlineAlpha = alpha; NNBoxAnimations.transition(b.view, from: nil, to: cs) }
                    return (b, f.offset)
                }
                anon.runAbsolutes = content.absoluteElements.map { NNBox.RunAbsolute(element: $0.element, offset: $0.offset) }
            } else {
                syncAtomics(anon, anon.items.compactMap(\.owner))
                for (f, _) in anon.runFloats {
                    if let fe = f.owner, let cs = fe.style, let side = NNFloats.side(cs, in: s) { _ = syncFloat(fe, cs, side: side, changed: &floatsChanged) }
                }
            }
            // the floats met in the run: the container's items (after the text, which places them on its lines)
            let runFloats = anon.runFloats.map(\.box)
            // and the absolute boxes met in it: the container's items, after the text (whose lines place them)
            let runAbsolutes = anon.runAbsolutes
            defer {
                items += runFloats
                live = live || runFloats.contains(where: \.keepsSyncing)
                for a in runAbsolutes {
                    guard let e = a.element else { continue }
                    placeBlock(e, inlineBlock: inlineContainingBlock(e, in: el)?.id)
                    if let b = e.box { b.staticText = anon.text == nil ? nil : anon; b.staticOffset = a.offset }
                }
            }
            guard let text = anon.text else { return } // collapsible whitespace only: the floats are block-level
            YGNodeStyleSetFlexShrink(anon.yoga, isFlex ? 1 : 0)
            let scrollsX = !isFlex && !isGrid && (s[.overflowX].keyword == "auto" || s[.overflowX].keyword == "scroll")
            YGNodeStyleSetMinWidth(anon.yoga, flexRow || scrollsX ? Float(text.minContentWidth) : .nan)
            live = live || anon.keepsSyncing
            items.append(anon)
        }

        // consecutive misparented table parts (white space between them dropped): an anonymous table (DOM/Table)
        var parts: [NNElement] = []
        func flushParts() {
            defer { parts = [] }
            guard !parts.isEmpty else { return }
            let table = anonymousTables.isEmpty ? NNBox(kind: .table, owner: el, anonymous: true) : anonymousTables.removeFirst()
            table.owner = el
            let (place, childDefinite) = placement(of: anonymousStyle("table", inheriting: s), in: s, definiteWidth: definiteWidth)
            syncAnonymousTable(el, table, parts: parts, in: s, place: place, definiteWidth: childDefinite)
            items.append(table)
        }
        let children = anonymousContent ? contentChildren : layoutChildren(el)
        if !anonymousContent { numberListItems(el, children) }
        for child in children {
            if !isFlex, !isGrid, Self.misparentedTablePart(child) { flushRun(); parts.append(child); continue }
            if !parts.isEmpty, isCollapsibleSpace(child) { continue }
            flushParts()
            // a flex or grid container's absolute and floated children are items of their own (float does not apply
            // to a flex or grid item: CSS Flexbox §3; a floated <ol> there was taken into a run of text and lost)
            if isSplit(child) { // one of its inline parts (splitPieces)
                let n = occurrences[ObjectIdentifier(child), default: 0]
                occurrences[ObjectIdentifier(child)] = n + 1
                Self.noteParts(child, n, into: &runParts)
                partKeys.append(n)
                run.append(child)
                continue
            }
            if isInlineLevel(child), !((isFlex || isGrid) && (isRunAbsolute(child) || isRunFloat(child))) { run.append(child); continue }
            markerLine = run.isEmpty && items.isEmpty && !anonymousContent && !isFlex && !isGrid && hasInsideMarker(el)
            flushRun()
            placeBlock(child)
        }
        flushParts()
        flushRun()
        finishItems(el, box, s, items: items, live: live, floatsChanged: floatsChanged, contentRow: contentRow)
    }

    /// syncItems' step after its children: margins, line boxes, the container's flags and its Yoga children (a function
    /// of its own, never inlined, so that syncItems' frame, one per level of the layout walk, stays small: see sync).
    @inline(never)
    private func finishItems(_ el: NNElement, _ box: NNBox, _ s: NNComputedStyle, items: [NNBox], live: Bool, floatsChanged: Bool, contentRow: Bool) {
        var items = items
        let isGrid = box.kind == .grid
        let isFlex = s.display == "flex" || s.display == "inline-flex"
        // a box that is no longer an inline-block alone on its line (restyled to a block, or its parent to a flex
        // container) drops its line box: an outer box's baseline and nesting level read it (NNIntrinsic.lineBaseline)
        for item in items where item.lineBox != nil && (isFlex || isGrid || item.placement?.inlineAlign == nil) { item.lineBox = nil }
        if !isFlex && !isGrid {
            let collapsing = NNIntrinsic.collapsing(box, el, s)
            let trim = (s[.marginTrim].keyword ?? "none").split(separator: " ")
            let adjoins = NNIntrinsic.collapseMargins(items, in: box, top: collapsing.top, bottom: collapsing.bottom, through: collapsing.through,
                                        clamped: collapsing.clamped, trim: (trim.contains("block") || trim.contains("block-start"), trim.contains("block") || trim.contains("block-end")))
            if collapsing.clamped, adjoins { clampedCollapses.append(WeakBox(box: box)) } // decided after layout (no margin: nothing to decide)
            let inline = items.filter { $0.placement?.inlineAlign != nil }
            if !inline.isEmpty {
                let font = fonts.font(for: s)
                let strut = NNTextLayout.metrics(font, s.lineHeightPx.map { CGFloat($0) })
                for item in inline { // its margins as lengths (auto is 0 on an inline-level box; a percentage: not aligned)
                    guard let st = item.owner?.style, let top = item.collapsedTop?.value, let bottom = item.collapsedBottom?.value else {
                        item.lineBox = nil
                        continue
                    }
                    let line = item.lineBox ?? NNLineBox()
                    line.gap = CGFloat(YGNodeStyleGetMargin(item.yoga, .top).value) - CGFloat(top) // as collapseMargins set it
                    (line.above, line.below, line.top, line.bottom) = (strut.above, strut.below, CGFloat(top), CGFloat(bottom))
                    line.align = st[.verticalAlign] == .keyword("baseline") ? .raise(0) : NNLineBox.align(st, parent: s, font: font, own: fonts.font(for: st))
                    item.lineBox = line
                    if let last = line.last { // as last aligned: no second layout pass unless its baseline moved
                        let m = line.margins(baseline: last.baseline, rest: last.rest)
                        YGNodeStyleSetMargin(item.yoga, .top, m.top)
                        YGNodeStyleSetMargin(item.yoga, .bottom, m.bottom)
                    }
                    inlineBlocks.append(item)
                }
            }
        }
        box.textDirty = false
        box.keepsSyncing = live
        // a child with a negative z-index paints below this box's own background unless the box is a stacking context,
        // or a <body> whose background is the canvas's (it paints none of its own)
        box.view.negativeChildren = negativeChildren(box, items, s, el)
        // two or more glass children render as one group (a UIGlassContainerEffect), which draws their glass under all
        // of its content: a painted sibling (a gradient behind them) or a non-glass child holding glass would cover it
        // (juno-native-apis fix), so the children group only when all of them are glass (text runs aside)
        let kids = items.lazy.filter { !$0.isAnonymous }
        let groups = kids.allSatisfy { $0.owner?.style?.material.isGlass == true } && kids.count >= 2
        box.view.setGlassGroup(spacing: groups ? CGFloat(s.glassGroupSpacing) : nil)
        // mix-blend-mode (Compositing 1 §3.2): a stacking context is an isolated group for the boxes that blend inside it
        // (not inside a nested one); the root's group is the canvas
        let wasBlending = box.blendsInside
        box.blendsInside = items.contains { item in
            guard let st = item.view.style else { return false }
            return st[.mixBlendMode].keyword != "normal"
                || item.blendsInside && !NNBoxView.isStackingContext(st, flexOrGridItem: item.placement?.flexOrGridItem == true,
                                                                       animated: item.view.animatesStacking)
        }
        box.view.isolatesBlending = box.blendsInside && box.placement?.isRoot != true
            && NNBoxView.isStackingContext(s, flexOrGridItem: box.placement?.flexOrGridItem == true, animated: box.view.animatesStacking)
        noteFlexShares(box, items, contentRow: contentRow)
        // a <button>'s content is centred only when it fits (NNYoga.Placement.centersContent: space-evenly); a group
        // of items is centred as one (`center`, which overflows both ways)
        if box.placement?.centersContent == true {
            YGNodeStyleSetJustifyContent(box.yoga, items.lazy.filter(\.isInFlow).prefix(2).count < 2 ? .spaceEvenly : .center)
        }
        if let spacer = box.floatSpacer { items.append(spacer) } // its floats' extent (DOM/NNFloats)
        box.setItems(isFlex || isGrid ? Self.orderModified(items) : items, floatsChanged: floatsChanged)
        if wasBlending || box.blendsInside || s[.overflowX].keyword == "clip" { box.view.updateCompositing() }
        // a rendered legend sits in the top border, the padding below it (legendPadding); without one, the style's again
        if let legend = items.first(where: \.isLegend) {
            YGNodeStyleSetPadding(box.yoga, .top, Self.legendPadding(box, s, legend))
            legendBoxes[ObjectIdentifier(box)] = WeakBox(box: box)
        } else if legendBoxes.removeValue(forKey: ObjectIdentifier(box)) != nil {
            box.view.legendCut = nil
            if case .percent(let p) = s[.paddingTop] { YGNodeStyleSetPaddingPercent(box.yoga, .top, Float(p)) }
            else { YGNodeStyleSetPadding(box.yoga, .top, Float(s[.paddingTop].number ?? 0)) }
        }
        // a line-clamp that reaches into block children (resolveLineClamps)
        if s.lineClamp > 0, items.contains(where: { !$0.isAnonymous }) { lineClampBoxes[ObjectIdentifier(box)] = WeakBox(box: box) }
    }

    /// Where a box's own painting goes among its children with a negative z-index (NNBoxView.negativeChildren): its
    /// items' views it holds and the boxes it hosts (DOM/NNStacking).
    private func negativeChildren(_ box: NNBox, _ items: [NNBox], _ s: NNComputedStyle, _ el: NNElement) -> NNBoxView.NegativeChildren {
        let below = items.contains { $0.paintHost == nil && $0.view.layer.zPosition < 0 }
            || box.guests.contains { ($0.box?.view.layer.zPosition ?? 0) < 0 }
        guard below else { return .none }
        return box.placement?.isRoot == true
            || NNBoxView.isStackingContext(s, flexOrGridItem: box.placement?.flexOrGridItem == true, animated: box.view.animatesStacking)
            || paintsCanvas(el) ? .under : .over
    }

    /// After a stacking update moved views in or out of `box` (DOM/NNStacking).
    func updateNegativeChildren(_ box: NNBox) {
        guard let el = box.owner, let s = el.style else { return } // the fixed layer's root: no painting of its own
        box.view.negativeChildren = negativeChildren(box, box.items, box.tablePart.adjust(s), el)
        if box.blendsInside || s[.overflowX].keyword == "clip" { box.view.updateCompositing() }
    }

    /// Flex and grid items in order-modified document order (Flexbox §5.4, Grid §8.6): sorted by `order`, stable;
    /// anonymous and absolutely positioned children count as 0 (§5.4: their painting order). The Yoga children, the
    /// grid's placement and the subviews (painting and hit-testing) follow it; focus (NNForms) keeps document order.
    static func orderModified(_ items: [NNBox]) -> [NNBox] {
        var keys: [Double]?
        for (i, b) in items.enumerated() where !b.isAnonymous && !b.isOutOfFlow {
            guard let n = b.owner?.style?[.order].number, n != 0 else { continue }
            if keys == nil { keys = Array(repeating: 0, count: items.count) }
            keys![i] = n
        }
        guard let keys else { return items } // no item has a non-zero order: nothing to sort
        return items.indices.sorted { (keys[$0], $0) < (keys[$1], $1) }.map { items[$0] }
    }

    /// A float of a block container (DOM/NNFloats): a Yoga root of its own, laid out and placed by the float pass after
    /// the document's layout.
    private func syncFloat(_ child: NNElement, _ cs: NNComputedStyle, side: NNFloats.Side, changed: inout Bool) -> NNBox {
        let b = ensureBox(child)
        b.inlineHost = nil
        b.lineBox = nil
        if b.floatSide != side { b.floatSide = side; changed = true }
        if let owner = YGNodeGetOwner(b.yoga) { YGNodeRemoveChild(owner, b.yoga) }
        var place = NNYoga.Placement(viewportHeight: env.height, viewportWidth: env.width)
        place.floating = true
        b.floatBlockHeight = child.parent.flatMap(definiteContentHeight)
        let definite = cs[.width].number != nil
        if !b.isSynced(place, definiteWidth: definite) { sync(child, b, place: place, definiteWidth: definite) }
        floats.register(b)
        return b
    }

    /// The atomic inlines of a text box (`els`, in text order): each synced as a Yoga root of its own (laid out by the
    /// text box's measure, NNBox.layoutAtomics) and taken as the text box's items (their views are its subviews). A
    /// text box whose atomics changed is measured again. `alphas`: the opacity of each one's inline ancestors (a new
    /// text; nil keeps them).
    private func syncAtomics(_ host: NNBox, _ els: [NNElement], alphas: [CGFloat]? = nil) {
        guard !els.isEmpty || !host.items.isEmpty else { host.keepsSyncing = false; return }
        var boxes: [NNBox] = []
        var live = false
        for (i, el) in els.enumerated() {
            guard let s = el.style else { continue }
            let b = ensureBox(el)
            var place = NNYoga.Placement(viewportHeight: env.height, viewportWidth: env.width)
            place.atomic = true
            let definite = s[.width].number != nil
            if !b.isSynced(place, definiteWidth: definite) { sync(el, b, place: place, definiteWidth: definite) }
            if let alphas, i < alphas.count, b.view.inlineAlpha != alphas[i] {
                b.view.inlineAlpha = alphas[i]
                NNBoxAnimations.transition(b.view, from: nil, to: s)
            }
            b.lineBox = nil // on a line of text, not alone on its own
            b.inlineHost = host
            if let owner = YGNodeGetOwner(b.yoga) { YGNodeRemoveChild(owner, b.yoga) } // a block-level child before
            live = live || b.keepsSyncing
            boxes.append(b)
        }
        host.keepsSyncing = live
        host.setItems(boxes)
        // their percentage heights' containing block: the block's explicit height, else its laid-out one where its
        // container fixes it (checked after each layout: resolveAtomicBlockHeights)
        let explicit = boxes.isEmpty ? nil : host.owner.flatMap(definiteContentHeight)
        host.atomicsHeightFromLayout = explicit == nil && !host.atomicsHeightUnstable && boxes.contains(where: Self.hasPercentHeight)
            && host.owner.map { isDefiniteHeight($0) } == true
        host.atomicsBlockHeight = explicit // (a height from the layout: after this flush's first one, resolveAtomicBlockHeights)
        if host.atomicsHeightFromLayout, !heightFromLayoutHosts.contains(where: { $0.box === host }) { heightFromLayoutHosts.append(WeakBox(box: host)) }
        if boxes.contains(where: { YGNodeIsDirty($0.yoga) }) { YGNodeMarkDirty(host.yoga) }
    }

    /// A height, min-height or max-height in percent (of the block's height: CSS 2.1 §10.5, §10.7).
    private static func hasPercentHeight(_ box: NNBox) -> Bool {
        guard let s = box.owner?.style else { return false }
        return [NNProp.height, .minHeight, .maxHeight].contains { if case .percent = s[$0] { return true }; if case .list = s[$0] { return true }; return false }
    }

    /// Text boxes whose atomic inlines' percentage heights resolve against their block's laid-out height
    /// (NNBox.atomicsHeightFromLayout).
    private var heightFromLayoutHosts: [WeakBox] = []

    /// After a layout: the text boxes of `heightFromLayoutHosts` take their block's new content height; true when the
    /// document lays out once more. A height that changes again (`again`: in the same flush) depends on the atomics
    /// themselves, a cycle Chrome breaks by sizing the block with their percentages as `auto`: they stay `auto`.
    private func resolveAtomicBlockHeights(again: Bool) -> Bool {
        var changed = false
        heightFromLayoutHosts.removeAll { entry in
            guard let host = entry.box, host.atomicsHeightFromLayout else { return true }
            let h = host.owner.flatMap(laidOutContentHeight)
            guard h != host.atomicsBlockHeight else { return false }
            changed = true
            guard !again else {
                host.atomicsHeightUnstable = true
                host.atomicsHeightFromLayout = false
                host.atomicsBlockHeight = nil
                return true
            }
            host.atomicsBlockHeight = h
            return false
        }
        return changed
    }

    /// The content-box height of `el`'s box as last laid out.
    private func laidOutContentHeight(_ el: NNElement) -> CGFloat? {
        guard let box = el.box, !box.layoutFrame.isNull else { return nil }
        return box.contentSize.height
    }

    /// Whether `el`'s height is definite (CSS Sizing 3 §2.1): a length, a percentage of a definite height, or fixed by
    /// its container though CSS gives it none: an absolutely positioned box with both vertical insets (CSS 2.1
    /// §10.6.4), a stretched item of a row flex container or of a grid (CSS Flexbox §9.8, Grid §11.3), an item of a
    /// column flex container whose height is definite (its post-flexing size, Flexbox §9.8).
    private func isDefiniteHeight(_ el: NNElement, depth: Int = 0) -> Bool {
        guard depth < 32, let s = el.style else { return false }
        var parent = el.parent
        while let p = parent, p.style?.display == "contents" { parent = p.parent }
        switch s[.height] {
        case .number: return true
        case .percent:
            // an absolute or fixed box's: of its containing block's padding box, sized before it (CSS 2.1 §10.5)
            if let position = s[.position].keyword, position == "absolute" || position == "fixed" { return true }
            return parent.map { isDefiniteHeight($0, depth: depth + 1) } ?? true // the root: the viewport
        case .keyword("auto"):
            // an aspect-ratio box: the height its ratio gives from its width (CSS Sizing 4 §5.1; its content may make it
            // taller: resolveRatioContents)
            if (s[.aspectRatio].number ?? 0) > 0 { return true }
        default: return false
        }
        func inset(_ v: NNStyleValue) -> Bool { if case .number = v { return true }; if case .percent = v { return true }; return false }
        if let position = s[.position].keyword, position == "absolute" || position == "fixed" { return inset(s[.top]) && inset(s[.bottom]) }
        guard let ps = parent?.style else { return false }
        let flex = ps.display == "flex" || ps.display == "inline-flex"
        guard flex || ps.display == "grid" || ps.display == "inline-grid" else { return false }
        if flex, (ps[.flexDirection].keyword ?? "row").hasPrefix("column") { return parent.map { isDefiniteHeight($0, depth: depth + 1) } ?? false }
        let align = s[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? ps[.alignItems].keyword ?? "normal"
        return (align == "stretch" || align == "normal") && s[.marginTop] != .keyword("auto") && s[.marginBottom] != .keyword("auto")
    }

    /// The content-box height of `el` when CSS gives it explicitly (CSS 2.1 §10.5: a length, or a percentage of such a
    /// height; the root's percentage of the viewport): what an atomic inline's percentage height resolves against
    /// (NNBox.atomicsBlockHeight; nil: `auto`).
    private func definiteContentHeight(_ el: NNElement) -> CGFloat? {
        guard let s = el.style else { return nil }
        func px(_ p: NNProp) -> CGFloat { CGFloat(s[p].number ?? 0) }
        let outer: CGFloat?
        switch s[.height] {
        case .number(let h): outer = CGFloat(h)
        case .percent(let p):
            let block: CGFloat? = s[.position].keyword == "absolute" ? absoluteBlockHeight(el)
                : s[.position].keyword == "fixed" ? CGFloat(env.height) // the viewport
                : el.parent.map(definiteContentHeight) ?? CGFloat(env.height) // the root: the viewport
            outer = block.map { $0 * CGFloat(p) / 100 }
        case .keyword("auto"):
            // (an inline picture's `h-full` chain under `w-[200px] aspect-[2/1]`, WPT intrinsic-percent-replaced-016; the
            // block picture's: NNIntrinsic.definitePercentHeight)
            outer = NNIntrinsic.ratioGivenHeight(el, s).map { CGFloat($0) }
        default: outer = nil
        }
        if s[.boxSizing].keyword == "content-box" { return outer.map { max(0, $0) } }
        guard let padding = Self.verticalPadding(s) else { return nil } // a percentage: from the layout
        return outer.map { max(0, $0 - padding - px(.borderTopWidth) - px(.borderBottomWidth)) }
    }

    /// What an absolutely positioned box's percentage height resolves against: its containing block's padding box (CSS
    /// 2.1 §10.5), the nearest positioned ancestor's when CSS gives it a height, else the initial containing block's (the
    /// viewport); nil when that ancestor's height is `auto` or its padding a percentage (a `relative pt-[56%] h-0` ratio
    /// box): both known only after the layout, which then gives it (isDefiniteHeight, resolveAtomicBlockHeights).
    private func absoluteBlockHeight(_ el: NNElement) -> CGFloat? {
        var p = el.parent
        while let cur = p, cur.style.map({ ($0[.position].keyword ?? "static") == "static" }) ?? true { p = cur.parent }
        guard let block = p, let bs = block.style else { return CGFloat(env.height) }
        guard let padding = Self.verticalPadding(bs) else { return nil }
        return definiteContentHeight(block).map { $0 + padding }
    }

    /// A box's top plus bottom padding; nil when one is a percentage (or a calc() list): of the width of the box's
    /// containing block (CSS 2.1 §8.4), a layout value.
    private static func verticalPadding(_ s: NNComputedStyle) -> CGFloat? {
        var sum: CGFloat = 0
        for p in [NNProp.paddingTop, .paddingBottom] {
            switch s[p] {
            case .percent, .list: return nil
            case let v: sum += CGFloat(v.number ?? 0)
            }
        }
        return sum
    }

    // MARK: - Invalidation

    /// `<html data-nn-glass>` (NNTreeRenderer) follows `env.glassDrawn`: Reduce Transparency toggled while the app runs
    /// adds or removes it, as the `glass` atom changes (plain CSS `[data-nn-glass] …` and scripts see the same).
    private func syncGlassAttribute() {
        guard let html = root, html.tag == "html", (html.props["data-nn-glass"] != nil) != env.glassDrawn else { return }
        setProps(html, ["data-nn-glass": env.glassDrawn ? .string("true") : nil])
    }

    /// What an environment change from `old` restyles (`invalidate`).
    private struct EnvChange { var deps: NNStyleDependency = []; var materials = false; var keyboard = false; var keyboardOnly = false }

    private func envChange(from old: NNStyleEnv) -> EnvChange {
        var c = EnvChange()
        if env.dark != old.dark || env.osDark != old.osDark || env.pageScheme != old.pageScheme { c.deps.insert(.scheme) }
        // the user's text size: text styles (`font: -apple-system-body`) resolve again, everything inherits their sizes
        // (a new device scale: border widths snap to its pixels, NNStyleResolver.snapWidth)
        if env.deviceKind != old.deviceKind || env.width != old.width || env.height != old.height || env.safeArea != old.safeArea || env.textSize != old.textSize || env.scale != old.scale {
            c.deps.insert(.viewport)
        }
        if env.canHover != old.canHover || env.reduceMotion != old.reduceMotion || env.contrastMore != old.contrastMore
            || env.reduceTransparency != old.reduceTransparency || env.liquidGlass != old.liquidGlass { c.deps.insert(.accessibility) }
        c.materials = env.reduceTransparency != old.reduceTransparency || env.liquidGlass != old.liquidGlass
        // env(keyboard-inset-height), env(safe-area-inset-bottom): only the elements that read them
        c.keyboard = env.keyboard != old.keyboard || env.covered != old.covered
        var moved = old
        moved.keyboard = env.keyboard
        moved.covered = env.covered
        c.keyboardOnly = moved == env // the keyboard alone moved: nothing else re-resolves
        return c
    }

    private func invalidate(changed old: NNStyleEnv) {
        let change = envChange(from: old)
        if env.width != old.width { layoutProjection?.viewportResized() } // Motion finishes its layout animations
        if change.deps.contains(.viewport) { nn_grid_cache_clear() } // the C++ grid's item measurements
        if env.deviceKind != old.deviceKind, let html = root, html.tag == "html" {
            setProps(html, ["data-nn-device": .string(env.deviceKind)])
        }
        if env.glassDrawn != old.glassDrawn { syncGlassAttribute() }
        // (not the trees detachElement parked: styled in the environment they left with, they restyle as they come back
        // if it differs then (reattach). Edge's landing has `color-scheme: dark`, its /login none: each back swipe
        // restyled the whole parked landing as it began, edge-logged-in-2 item 9)
        var skip = Set<ObjectIdentifier>()
        for root in parked.allObjects where root.parent == nil && root.parkedEnv != nil { collect(root, into: &skip) }
        if change.keyboardOnly {
            for el in elements.values where el.style?.readsKeyboard == true && !skip.contains(ObjectIdentifier(el)) { el.styleDirty = true }
            return setNeedsFlush()
        }
        restyles &+= 1
        for el in elements.values where !el.isText && !skip.contains(ObjectIdentifier(el)) { invalidate(el, change) }
        setNeedsFlush()
    }

    /// A tree `detachElement` parked comes back in another environment than it left with (`reattach`): what `invalidate`
    /// would have marked in it then.
    private func invalidate(subtree root: NNElement, changed old: NNStyleEnv) {
        let change = envChange(from: old)
        func mark(_ el: NNElement) {
            guard !el.isText else { return }
            if change.keyboardOnly { if el.style?.readsKeyboard == true { el.styleDirty = true } } else { invalidate(el, change) }
            el.children.forEach(mark)
        }
        mark(root)
    }

    private func invalidate(_ el: NNElement, _ change: EnvChange) {
        let deps = change.deps
        // vh/vw/env() values can depend on the viewport without conditional entries: re-resolve everything then. So can
        // light-dark() templates (the UA's system colours) by an element's used scheme: a scheme change re-resolves them
        // (the device's appearance, the route's color-scheme meta)
        let schemed = deps.contains(.scheme) && styles.lightDark
        if deps.contains(.scheme), el.inlineUsesVars { updateInlineStyle(el) } // :root vars differ in dark mode
        // an image's media conditions (a <picture>'s sources, `sizes`) may pick another file: synced again (imageURL)
        if el.tag == "img", el.parent?.tag == "picture" || el.props["sizes"] != nil, !deps.isEmpty { markNeedsSync(el) }
        // a web island's page takes the new viewport (NNWebIslandView.update: viewport.js)
        if el.tag == "nn-web", deps.contains(.viewport) { markNeedsSync(el) }
        if deps.contains(.viewport) || schemed || (el.rules?.dependency.intersection(deps).isEmpty == false) || el.rules == nil
            || (change.materials && el.style?.material != NNMaterial.none) || el.inlineUsesVars || (change.keyboard && el.style?.readsKeyboard == true) {
            el.styleDirty = true
        }
    }

    /// A kept root and a detached route segment both leave the active top layer at the next flush.
    private let parked = NSHashTable<NNElement>.weakObjects()

    private func park(_ tree: NNElement) {
        tree.parkedEnv = env
        parked.add(tree)
    }

    private func resumeParkedTree(_ tree: NNElement) {
        guard let then = tree.parkedEnv else { return }
        tree.parkedEnv = nil
        parked.remove(tree)
        if then != env { invalidate(subtree: tree, changed: then) }
        topLayer.restoreDialogs(tree)
    }

    private func collect(_ el: NNElement, into set: inout Set<ObjectIdentifier>) {
        set.insert(ObjectIdentifier(el))
        for c in el.children { collect(c, into: &set) }
    }

    /// The element the URL's fragment names: `:target` (the converter's `[:target]`, an attribute no markup can have),
    /// set by the navigator's fragment navigations and traversals (NNRouter.sameDocument), restyled with its relatives.
    private(set) weak var target: NNElement?

    func setTarget(_ el: NNElement?) {
        guard el !== target else { return }
        let old = target
        target = el
        for (e, on) in [(old, false), (el, true)] {
            guard let e else { continue }
            e.attributeOverrides[":target"] = on ? "" : nil
            e.styleDirty = true
            e.rules = nil
            relativesChanged(e, attributes: true)
            contentChanged(e)
        }
    }

    /// Inline content of the nearest box changed (text, children, inline styles).
    func contentChanged(_ el: NNElement, oldText: String? = nil, styleOnly: Bool = false) {
        #if DEBUG
        revision += 1
        #endif
        mutations &+= 1
        // A style-only edit to a text block can leave its runs intact. Decide after
        // the cascade, without clearing a dirty bit from an earlier edit in this batch.
        if !styleOnly || el.box?.kind != .text {
            let owner = textOwner(of: el)
            if let oldText { owner?.changeText(el, from: oldText) } else { owner?.textDirty = true }
            el.box?.textDirty = true
        }
        el.detailsContent?.box?.textDirty = true // its body's text (DOM/NNDetails)
        el.virtual?.childrenChanged()
        if NNElement.wrapperTags.contains(el.tag) { el.listParent?.virtual?.childrenChanged() } // rows inside a wrapper
        markNeedsSync(el)
        setNeedsFlush()
        if NNBoxView.dropPictures > 0 { dropContentChanged.append(el) } // (redrawn after the flush: dropContentRedraw)
    }

    /// Elements whose content (text, children) changed while some box shows a drop-shadow picture (NNDropShadowLayer).
    private var dropContentChanged: [NNElement] = []

    /// The drop-shadow pictures above content that changed are drawn again (after this flush's layout: the redraw is a
    /// task of its own), as a restyle of a descendant does (NNBoxView.dropPictureAncestorsRedraw).
    private func dropContentRedraw() {
        guard !dropContentChanged.isEmpty else { return }
        let changed = dropContentChanged
        dropContentChanged = []
        for el in changed {
            var e: NNElement? = el
            while let cur = e {
                if let v = cur.box?.view, v.dropLayer != nil { v.setNeedsDropShadow() }
                e = cur.parent
            }
        }
    }

    /// When the animations or transitions that keep `el`'s box a stacking context end (NNBoxView.animatesStacking): its
    /// style applied again, its own and its parent's stacking (zPosition, paint hosts, negative z-index children) with it.
    private func applyAgain(_ el: NNElement, at end: CFTimeInterval) {
        DispatchQueue.main.asyncAfter(deadline: .now() + max(end - CACurrentMediaTime(), 0) + 0.002) { [weak self, weak el] in
            guard let self, let el, let box = el.box, let until = box.view.stackingUntil, until <= CACurrentMediaTime() else { return }
            box.placement = nil // applied by the next sync
            self.markNeedsSync(el)
            self.setNeedsFlush()
        }
    }

    /// `el` changed: its box and every ancestor's are synced by the next flush (the boxes of the rest are skipped).
    /// Always up to the root: a box left dirty below one that is not laid out (`display: none`) must not stop the walk.
    func markNeedsSync(_ el: NNElement) {
        var e: NNElement? = el
        while let cur = e {
            cur.box?.needsSync = true
            cur.detailsContent?.box?.needsSync = true // a details' body is laid out in its ::details-content box (DOM/NNDetails)
            e = cur.parent
        }
    }

    /// A decorating box's lines changed: the text of the boxes below it is laid out again (they draw them:
    /// NNInlineContent.propagated). The Kotlin twin: NNDocument.decorationsChanged.
    /// No line before or after (`none`): it decorates nothing, whatever its decoration colour (`currentcolor`, which follows
    /// `color`), style or thickness. Edge's <body> changes colour as a back swipe brings the landing back over /login:
    /// MAIN laid out and redrew all of the landing's text as the swipe began (edge-backswipe-frame, ledger E-248).
    private func decorationsChanged(_ el: NNElement, _ old: NNComputedStyle?, _ new: NNComputedStyle) {
        guard let old, [NNProp.textDecorationLine, .textDecorationColor, .textDecorationStyle, .textDecorationThickness]
            .contains(where: { old[$0] != new[$0] }) else { return }
        if old[.textDecorationLine].keyword ?? "none" == "none", new[.textDecorationLine].keyword ?? "none" == "none" { return }
        var below = el.styleChildElements
        while let d = below.popLast() {
            if let b = d.box { b.textDirty = true; b.needsSync = true }
            below.append(contentsOf: d.styleChildElements)
        }
    }

    /// The box whose inline content includes `el`: its own box, else the nearest ancestor's.
    func textOwner(of el: NNElement) -> NNBox? { Self.boxOwner(of: el)?.box } // (a details' body: its ::details-content box)

    private func detach(_ child: NNElement) {
        guard let parent = child.parent else { return }
        func names(_ e: NNElement) -> Bool { NNBoxAnimations.namesTimelines(e.style) || e.children.contains(where: names) }
        if !timelineNamesChanged, NNBoxAnimations.following, names(child) { timelineNamesChanged = true } // a declarer left or moved: looked up again (flush)
        // remove(at:) shifts the tail without retain/release traffic: a React reorder of a long list moves every row
        if let i = parent.children.firstIndex(where: { $0 === child }) { parent.children.remove(at: i) }
        child.parent = nil
        contentChanged(parent)
    }

    private func forget(_ el: NNElement) {
        animationEnds?.forget(el)
        overlays.forgetting(el)
        if !focusedRadios.isEmpty { focusedRadios.removeValue(forKey: ObjectIdentifier(el)) }
        if el.tag == "nn-toaster" || el.props["$nnToast"] != nil { toasters.forgetting(el) }
        sliders.removeValue(forKey: ObjectIdentifier(el))?.detach()
        if el.platformLook != nil { el.platformLook = nil; platformLooks.changed(el) }
        if !media.isEmpty { media.removeValue(forKey: ObjectIdentifier(el))?.release() }
        elements.removeValue(forKey: el.id)
        if let island = hostedViews.removeValue(forKey: ObjectIdentifier(el)) as? NNWebIslandView, island.metrics?.body != nil { webIslandBody(nil, background: nil) }
        el.box = nil
        el.pseudoBefore?.box = nil
        el.pseudoAfter?.box = nil
        el.pseudoBefore = nil
        el.pseudoAfter = nil
        el.detailsContent?.box = nil
        el.detailsContent = nil
        el.children.forEach(forget)
    }

    /// A whole-page web island's <body> margin as the app's CSS and its page's runtime CSS give it (island.js `body`,
    /// pageBodyMargin: the page's own margin override off; MUI's CssBaseline `margin: 0` is Emotion's runtime CSS, which
    /// this document never sees), or nil.
    private var islandBodyMargin: [Double]?
    /// Its <body> background color (MUI's palette: dark after its mode switch), when not transparent.
    private var islandBodyBackground: NNColor?

    func webIslandBody(_ margin: [Double]?, background: String?) {
        let color = background.flatMap { NNColor(css: $0) }
        guard margin != islandBodyMargin || color != islandBodyBackground else { return }
        islandBodyMargin = margin
        islandBodyBackground = margin == nil ? nil : color
        root?.children.first(where: { $0.tag == "body" })?.styleDirty = true
        setNeedsFlush()
    }

    /// A web island's page reported new metrics (NNWebIslandView): its box restyles, and its siblings when it came or
    /// went for structural selectors.
    func webIslandChanged(_ el: NNElement, absent: Bool) {
        el.styleDirty = true
        if el.isAbsentWebIsland != absent, let parent = el.parent {
            el.isAbsentWebIsland = absent
            structureChanged(parent)
        }
        setNeedsFlush()
    }

    /// A web island's page answered the island queries differently (NNWebIslandView `queries`): the :has() of its
    /// ancestors and siblings (shadcn's `has-data-[slot=tabs]:p-0` over a tabs island) and the relations of its later
    /// siblings (`.peer:checked ~ *`) may match differently, as when its content changes natively.
    func webIslandQueriesChanged(_ el: NNElement, _ answers: [String: UInt8]) {
        guard el.islandQueries != answers else { return }
        el.islandQueries = answers
        if let parent = el.parent { structureChanged(parent) }
        setNeedsFlush()
    }

    /// Children were added or removed (`child`, when known: the subtree that came or went): structural selectors of the
    /// siblings and :has() of the ancestors may change.
    private func structureChanged(_ parent: NNElement, _ child: NNElement? = nil) {
        parent.requestStyleWalk()
        // Only parents with structurally matched children walk them: every insert of a 5,000-row React list would
        // otherwise flatten and scan all siblings (quadratic: a shuffle took 2.3 s instead of 0.1 s).
        let styleParent = Self.wrapperParent(parent) ?? parent
        // Server lists build and free rows without moving any among all rows (NNVirtualList.buildsChildren); an
        // element list's rows get their styles when they are built, so only the built ones restyle.
        if styleParent.hasStructuralChildren, styleParent.virtual?.buildsChildren != true {
            for c in styleParent.virtual?.styledRows ?? styleParent.styleChildElements
            where c.rules?.dependency.isDisjoint(with: [.siblings, .relatives]) == false {
                c.styleDirty = true
            }
        }
        if styleParent.hasPositionChildren, styleParent.virtual?.buildsChildren != true { positionChanged[ObjectIdentifier(styleParent)] = styleParent }
        hasReadersChanged(above: parent, subtree: child)
    }

    /// Parents whose children moved, came or went since the last flush, with children whose descendants read their
    /// position (`hasPositionChildren`): restyled once per flush (a 5,000-row shuffle is 5,000 moves).
    private var positionChanged: [ObjectIdentifier: NNElement] = [:]

    /// `el` matched rules reading an ancestor's sibling position (`li:last-child .x`): the ancestors that may be that one
    /// (tag and classes) are flagged, so that their siblings changing restyles `el` (`restylePositionDependents`).
    private func markPositionAncestors(_ el: NNElement, _ compounds: [NNSelector.Compound]) {
        var a = el.styleParentElement
        while let p = a {
            if compounds.contains(where: { $0.mayMatch(p) }) { // (again after a move: the new parent's flag)
                p.positionDependents = true
                p.styleParentElement?.hasPositionChildren = true
            }
            a = p.styleParentElement
        }
    }

    /// Selectors Level 4 §14 / Blink's sibling invalidation reduced to its scope: after a keyed move (React's
    /// insertBefore of a mounted row), an insert or a removal the old and new neighbours' structural pseudo-classes may
    /// match otherwise, and so the descendants whose rules read them through the row (the store-readiness Todos'
    /// `[li:last-child_&]:border-b-0`). Only the elements with such rules restyle. Android: NNDocument.kt (lockstep).
    private func restylePositionDependents() {
        func mark(_ e: NNElement) {
            for c in e.children where !c.isText {
                if c.rules?.positionAncestors.isEmpty == false { c.styleDirty = true }
                mark(c)
            }
        }
        for p in positionChanged.values {
            for c in p.virtual?.styledRows ?? p.styleChildElements where c.positionDependents { mark(c) }
        }
        positionChanged = [:]
    }

    /// Something below `parent` changed (children, or a prop or state a :has() compound tests): `parent` and its
    /// ancestors with :has() restyle, and the subtrees of group-has-* elements. `subtree`: the one that came or went.
    /// `others`: the change may be one relationHasOthers' :has() test (a prop or state: one of relationHasOthersProps).
    func hasReadersChanged(above parent: NNElement, subtree: NNElement? = nil, others readsOthers: Bool = true) {
        var e: NNElement? = parent, top = parent
        let hasRelations = styles.relationHasClasses, others = readsOthers ? styles.relationHasOthers : []
        var readers: [NNElement] = []
        while let cur = e {
            if cur.rules?.dependency.contains(.descendants) == true { cur.styleDirty = true }
            // group-has-*: a styled element's subtree restyles (an element not styled yet is new, or restyles anyway); a
            // tree being built top-down (no element styled yet) skips the class test at every level of every insert
            if !hasRelations.isEmpty, cur.rules != nil, cur.classList.contains(where: hasRelations.contains) { markSubtreeDirty(cur) }
            if !others.isEmpty, others.contains(where: { $0.mayMatch(cur) }) { readers.append(cur) }
            top = cur
            e = cur.parent
        }
        // a related compound without a class (`html:has([data-launch-sequence]) [data-site-nav]`): its elements' subtrees
        // restyle once the tree holds what came or went and that held what its :has() looks for (a segment with the launch
        // hero parked or put back: Racketshop's navbar stayed `fixed` and its island's burger dark, C-160 / C-197)
        guard !readers.isEmpty, top === root else { return }
        if let subtree, !Self.holds(subtree, others.flatMap { $0.has.map(\.2) }) { return }
        readers.forEach(markSubtreeDirty)
    }

    /// `el` or an element below it matches one of `compounds`.
    private static func holds(_ el: NNElement, _ compounds: [NNSelector.Compound]) -> Bool {
        var stack = [el]
        while let e = stack.popLast() {
            if e.isText { continue }
            if compounds.contains(where: { $0.matches(e) }) { return true }
            stack.append(contentsOf: e.children)
        }
        return false
    }

    /// `el`'s states changed from `before`: the elements whose selectors relate to it through a compound testing a changed
    /// state restyle, in that relation's reach (NNSelector.stateRelations; Blink's and WebKit's invalidation sets reduced
    /// to scopes): `.group:hover .x` its subtree, `:active > .x` its children, `.peer:checked ~ .x` its later siblings.
    /// A class that relations test without a state (Tailwind's class-based `dark:`, `.dark .x`, on <html>) does not make
    /// every press restyle the document. Android: NNDocument.kt (lockstep).
    func stateChanged(_ el: NNElement, from before: NNElementState) {
        let changed = before.symmetricDifference(el.state)
        for (states, routes) in styles.invalidation.stateRoutes where !states.isDisjoint(with: changed) {
            invalidateRelated(el, routes)
        }
        guard !changed.isDisjoint(with: styles.relationStates) else { return }
        typealias Scope = NNSelector.Reach.Scope
        var every = Set<Scope>(), classes: [Scope: Set<String>] = [:], tags: [Scope: Set<String>] = [:]
        for (r, reach) in styles.stateRelations where !r.states.isDisjoint(with: changed) && (r.tag == nil || r.tag == el.tag)
            && r.classes.allSatisfy(el.classList.contains) {
            for x in reach {
                if let c = x.subjectClass { classes[x.scope, default: []].insert(c) } else if let t = x.subjectTag { tags[x.scope, default: []].insert(t) } else { every.insert(x.scope) }
            }
        }
        // the elements of a scope to restyle: every one, or those with a subject's class or tag
        func test(_ scope: Scope) -> ((NNElement) -> Bool)? {
            if every.contains(scope) { return { _ in true } }
            let c = classes[scope], t = tags[scope]
            if c == nil && t == nil { return nil }
            return { e in t?.contains(e.tag) == true || (c.map { e.classList.contains(where: $0.contains) } ?? false) }
        }
        func mark(_ e: NNElement, deep: Bool, _ test: (NNElement) -> Bool) {
            guard !e.isText else { return }
            if test(e) { e.styleDirty = true }
            if deep { for c in e.children { mark(c, deep: true, test) } }
        }
        let subtree = test(.subtree), children = test(.children), siblings = test(.siblings), siblingSubtrees = test(.siblingSubtrees)
        guard subtree != nil || children != nil || siblings != nil || siblingSubtrees != nil else { return }
        if let subtree { for c in el.children { mark(c, deep: true, subtree) } }
        if let children { for c in el.styleChildElements { mark(c, deep: false, children) } }
        if siblings != nil || siblingSubtrees != nil, let all = el.styleParentElement?.styleChildElements, let i = all.firstIndex(where: { $0 === el }) {
            for s in all[(i + 1)...] {
                if let siblings { mark(s, deep: false, siblings) }
                if let siblingSubtrees { mark(s, deep: true, siblingSubtrees) }
            }
        }
        setNeedsFlush()
    }

    /// The element's classes or attributes changed: elements whose selectors relate to it (group-*, peer-*) restyle;
    /// `attributes`: an attribute a relation without classes looks at changed (`details[open] > summary`).
    func relativesChanged(_ el: NNElement, attributes: Bool = false) {
        guard attributes || (!styles.relationClasses.isEmpty && el.classList.contains(where: { styles.relationClasses.contains($0) }))
        else { return }
        markSubtreeDirty(el)
        if let siblings = el.styleParentElement?.styleChildElements, let i = siblings.firstIndex(where: { $0 === el }) {
            siblings[(i + 1)...].forEach(markSubtreeDirty)
        }
        setNeedsFlush()
    }

    /// Places the thumbs and indicators of sliders after a layout (Presentation/NNSlider).
    func placeSliders() {
        for s in sliders.values { s.place() }
        platformLooks.place()
    }

    /// The slider control `el` is part of (automation).
    func slider(containing el: NNElement) -> NNSlider? {
        var e: NNElement? = el
        while let cur = e {
            if let s = sliders[ObjectIdentifier(cur)] { return s }
            e = cur.parent
        }
        return nil
    }

    /// The styling parent when `parent` is a native wrapper (`nn-island`…), whose children are its parent's.
    private static func wrapperParent(_ parent: NNElement) -> NNElement? {
        NNElement.wrapperTags.contains(parent.tag) ? parent.styleParentElement : nil
    }

    // MARK: - References between svgs

    /// An element's presentation declarations, with an svg's that depend on its place in the tree (known at the cascade,
    /// not when its props are read): a nested svg takes `transform-origin: 0 0` (the UA sheet's
    /// `*:not(foreignObject) > svg`), the outermost one its `transform` attribute as its box's `transform` (SVG 2 §8.5;
    /// inside a drawing the builder applies the attribute).
    static func svgPresentation(_ el: NNElement) -> [NNDecl] {
        // dir=auto: the direction of its text, found when it is styled (NNBidi.autoDirection)
        if el.autoDirection, let d = NNBidi.autoDirection(el) { return [NNDecl(prop: .direction, value: .keyword(d))] }
        guard el.tag == "svg" else { return el.presentationDecls }
        if let p = el.parent, NNInlineStyle.isSVG(p.tag), p.tag != "foreignObject" { return [NNInlineStyle.svgOrigin] + el.presentationDecls }
        guard let t = el.props["transform"]?.string else { return el.presentationDecls }
        let m = NNSVG.transform(t)
        return [NNDecl(prop: .transform, value: .list([.list([.keyword("matrix")] + [m.a, m.b, m.c, m.d, m.tx, m.ty].map { .number(Double($0)) })]))] + el.presentationDecls
    }

    /// The SVG element with `id` (the first in document order), for references from another svg (NNInlineSVG).
    func svgElement(id: String) -> NNElement? {
        if svgIds.mutations != mutations {
            var ids: [String: NNWeakElement] = [:]
            func walk(_ e: NNElement) {
                if case .string(let id)? = e.props["id"], ids[id] == nil, NNInlineStyle.isSVG(e.tag) { ids[id] = NNWeakElement(element: e) }
                for c in e.children where !c.isText { walk(c) }
            }
            if let root { walk(root) }
            svgIds = (mutations, ids)
        }
        return svgIds.ids[id]?.element
    }

    /// Whether the drawing of the inline svg `el` references elements of other svgs (its signature covers them).
    func svgDependency(_ el: NNElement, _ external: Bool) {
        if external { svgDependents[ObjectIdentifier(el)] = NNWeakElement(element: el) }
        else if !svgDependents.isEmpty { svgDependents.removeValue(forKey: ObjectIdentifier(el)) }
    }

    /// SVG content changed (an element's props, text, children or computed style): the svgs referencing other svgs
    /// check their signatures in this flush.
    private func svgChanged(_ el: NNElement?) {
        guard !svgDependents.isEmpty, let el, NNInlineStyle.isSVG(el.tag) else { return }
        svgContentChanged = true
    }

    /// A subtree was inserted or removed: SVG content changed when it holds an SVG element (a sprite sheet in a wrapper).
    private func svgSubtreeChanged(_ el: NNElement) {
        guard !svgDependents.isEmpty, !svgContentChanged else { return }
        func hasSVG(_ e: NNElement) -> Bool { NNInlineStyle.isSVG(e.tag) || e.children.contains { !$0.isText && hasSVG($0) } }
        if hasSVG(el) { svgContentChanged = true }
    }

    /// A dir=auto (or <bdi>) element at or above `el` takes its direction from its text, which a text change or a child
    /// inserted or removed below it may change: restyle it and its subtree (which inherits it, `:dir()` included).
    private func autoDirectionMayChange(_ el: NNElement?) {
        guard hasAutoDirection else { return }
        var p = el
        while let e = p { if e.autoDirection { markSubtreeDirty(e) }; p = e.parent }
    }

    func markSubtreeDirty(_ el: NNElement) {
        el.styleDirty = true
        el.children.forEach(markSubtreeDirty)
    }

    /// The `style` prop's declarations (applied after the class entries) and `--native-*` properties, plus `hidden`.
    /// `var(--x)` in a value reads the `:root` custom property (`background: "var(--popover)"`), light or dark.
    private func updateInlineStyle(_ el: NNElement) {
        var decls: [NNDecl] = []
        el.inlineNative = [:]
        el.inlineUsesVars = false
        el.inlineVars = [:]
        if case .object(let style)? = el.props["style"] {
            var raw = style.compactMapValues(\.json) // in the object's order (NNInlineStyle: source order)
            // runtime keyframes (the Motion shim's animations): defined before the element's animation reads them
            if let text = raw.removeValue(forKey: "$keyframes") as? String { styles.define(keyframes: text) }
            for (k, v) in raw {
                guard let text = v as? String, text.contains("var(") else { continue }
                el.inlineUsesVars = true
                // a color or SVG property keeps all of them for the resolver, as a presentation attribute: it falls back to
                // :root's, so an ancestor's `--c` wins over :root's (`style={{ fill: "var(--c)" }}`)
                if NNInlineStyle.keepsRootVars(k) { continue }
                // a custom property or a composed value (transform, shadow…) keeps its other vars for the resolver,
                // which reads the element's own and inherited custom properties (an ancestor's, native's)
                // (keepsVars: one property's text, the background longhands' layer lists among them); so does a shorthand
                // (`border: "1px solid var(--c)"`, `borderColor: "var(--c)"` with `--c` set inline or by an ancestor:
                // css-small-leftovers (c)), expanded per element by the resolver (NNInlineStyle.decls)
                // (and one reading a custom property set at run time: NNStyleTable.scriptVar)
                let late = k.hasPrefix("--") || NNProp.byName[k]?.contains(where: \.isComposed) == true || NNInlineStyle.keepsVars(k)
                    || NNCSSText.shorthandTargets[k] != nil || (NNProp.byName[k]?.count ?? 0) > 1 || styles.readsLiveVar(text)
                raw[k] = styles.substituteRootVars(text, dark: env.dark, keepUnknown: late)
            }
            decls = NNInlineStyle.decls(raw, fonts: styles.fonts, rem: rootRem)
            if !usesCounters, decls.contains(where: { $0.prop == .counterReset || $0.prop == .counterIncrement || $0.prop == .counterSet }) {
                usesCounters = true
            }
            el.inlineNative = NNInlineStyle.native(raw)
            el.inlineVars = NNInlineStyle.vars(raw)
        }
        // Reuse the native inheritance pass. These keys cannot be authored by CSS.
        if !el.props.isEmpty {
            for key in ["data-native-haptic", "data-native-control", "data-native-picker-style"] {
                if let value = el.props[key]?.string { el.inlineNative[key] = value }
            }
            if el.props["data-nn-refresh"] != nil { el.inlineNative[NNNativeStyle.refresh] = "auto" }
        }
        // after the element's own state is set; again for itself when it reads one it sets (not in `elements` yet)
        defer { if !el.inlineVars.isEmpty, scriptVarsSet(el.inlineVars.keys), el.inlineUsesVars { updateInlineStyle(el) } }
        if el.props["hidden"]?.bool == true { decls.append(NNDecl(prop: .display, value: .keyword("none"))) }
        el.inlineDecls = decls
        if NNInlineStyle.isSVG(el.tag) { // SVG presentation attributes (DOM/NNSVG)
            var out: [NNDecl] = el.tag == "svg" ? [] : [NNInlineStyle.svgOrigin] // an svg's: by its place (svgPresentation)
            if el.tag == "marker" { out += NNInlineStyle.markerOverflow } // marker { overflow: hidden } (as NNInlineStyle.presentation)
            if el.props.count > 1 { out.reserveCapacity(el.props.count + 1) }
            for (k, v) in el.props where k != "d" {
                switch v {
                case .number(let n): NNInlineStyle.presentation(key: k, number: n, text: nil, tag: el.tag, into: &out)
                case .string(let text):
                    // var(): resolved with the element's custom properties (NNInlineStyle.presentation)
                    if text.utf8.contains(40), text.contains("var(") { el.inlineUsesVars = true } // `(` first: String.contains is slow
                    NNInlineStyle.presentation(key: k, number: nil, text: text, tag: el.tag, fonts: styles.fonts, into: &out)
                default: break
                }
            }
            el.presentationDecls = out
        } else { // `dir="rtl|ltr"` maps to `direction` (HTML §15.3.6, a presentational hint); `auto` (and <bdi>) by its text
            let dir = el.props["dir"]?.string?.lowercased()
            el.presentationDecls = dir == "rtl" || dir == "ltr" ? [NNDecl(prop: .direction, value: .keyword(dir!))] : []
            // the width and height attributes map to `width` / `height` below every author rule (HTML §15.4.3, Chrome's
            // dimension hints), an `<img>`'s and a `<video>`'s, and to `aspect-ratio: auto w / h`, whose `auto` takes the
            // picture's own ratio once read (NNImageView.layoutSize): `width: 200px` on 120 × 60 attributes is 200 × 60,
            // `max-width: 100%` clamps the width and keeps the height, `height: auto` takes the file's ratio
            if el.tag == "img" || el.tag == "video" {
                for (k, prop) in [("width", NNProp.width), ("height", NNProp.height)] {
                    if let v = NNImageView.attributeLength(el.props[k]) { el.presentationDecls.append(NNDecl(prop: prop, value: .number(Double(v)))) }
                }
            }
            if Self.tableParts.contains(el.tag) { el.presentationDecls += Self.tableHints(el.props) }
            else if el.tag == "table", let px = Self.tableBorder(el.props["border"]) { el.presentationDecls += Self.tableBorderHints(px) }
            if el.tag == "font", let px = NNInlineStyle.legacyFontSize(el.props["size"]) { el.presentationDecls.append(NNDecl(prop: .fontSize, value: .number(px))) }
            el.autoDirection = NNBidi.isAuto(tag: el.tag, dir: dir)
            if el.autoDirection { hasAutoDirection = true }
        }
    }
}

extension NNDocument {
    static let tableParts: Set<String> = ["td", "th", "tr", "thead", "tbody", "tfoot"]
    /// HTML §15.3.8's table hints that GFM tables use (`| ---: |` in MDX: `<td align="right">`): `align` on cells, rows
    /// and row groups is `text-align`, `valign` is `vertical-align` (the other table attributes are not mapped:
    ///). Android: NNDocument.tableHints.
    static func tableHints(_ props: NNObject) -> [NNDecl] {
        var out: [NNDecl] = []
        if let a = props["align"]?.string?.lowercased(), let v = ["left": "left", "right": "right", "center": "center", "middle": "center", "justify": "justify"][a] {
            out.append(NNDecl(prop: .textAlign, value: .keyword(v)))
        }
        if let a = (props["vAlign"] ?? props["valign"])?.string?.lowercased(), ["top", "middle", "bottom", "baseline"].contains(a) {
            out.append(NNDecl(prop: .verticalAlign, value: .keyword(a)))
        }
        return out
    }
}

extension NNDocument {
    /// A `<table border>`'s width in px (HTML §15.3.8): the attribute parsed by the rules for non-negative integers
    /// (§2.3.4.2: leading whitespace, a `+`, the digits up to the first other character), 1 when that fails (`border`,
    /// `border="yes"`, `border={-1}`); nil without the attribute.
    static func tableBorder(_ v: NNValue?) -> Double? {
        switch v {
        case .number(let n)?: return n >= 0 && n.isFinite ? n.rounded(.down) : 1
        case .bool(true)?: return 1
        case .string(let s)?:
            var t = Substring(s).drop { " \t\n\r\u{0C}".contains($0) }
            if t.first == "+" { t = t.dropFirst() }
            let digits = t.prefix { $0.isASCII && $0.isNumber }
            return digits.isEmpty ? 1 : Double(digits) ?? 1
        default: return nil
        }
    }
    /// The table's border hints: its four widths, and unless the width is 0 `border-style: outset` in the table's own
    /// `color` (Blink's hint: not the UA sheet's gray; Chrome 158 draws `<table border>` under a `color: green;
    /// border-color: orange` parent green, and a `color: blue` table under a red parent blue). Its cells' `1px inset` is the
    /// UA sheet's `table[border]:not([border="0"]) > tr > td` rule (compiler/styles/ua.ts), inheriting that colour.
    static func tableBorderHints(_ px: Double) -> [NNDecl] {
        let widths = [NNProp.borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth].map { NNDecl(prop: $0, value: .number(px)) }
        guard px != 0 else { return widths }
        return widths + NNProp.borderStyles.map { NNDecl(prop: $0, value: .keyword("outset")) }
            + [NNProp.borderTopColor, .borderRightColor, .borderBottomColor, .borderLeftColor].map { NNDecl(prop: $0, value: .keyword("currentColor")) }
    }
}

extension NNValue {
    /// Plain JSON-like value (for parsers that take Foundation objects).
    var json: Any? {
        switch self {
        case .null, .undefined, .nodes, .tagged: return nil
        case .bool(let b): return b
        case .number(let n): return n
        case .string(let s): return s
        case .array(let a): return a.compactMap(\.json)
        case .object(let o): return o.dictionary(compactMapping: \.json)
        }
    }
}

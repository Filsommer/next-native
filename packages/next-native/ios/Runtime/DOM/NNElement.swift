// The native DOM node: an element (`div`, `a`, `img`, `nn-island`…) or a text node (`#text`).
// Mutations go through NNDocument so that ids, dirty flags and the view tree stay consistent.

import Foundation

/// A client component rendered natively until its JS mounts (phase 2): Flight reference + props.
public struct NNIslandRef {
    public let client: NNClientRef
    public let props: NNObject
    /// Its server children as the payload has them (Render/NNTreePatch: an island whose children are the same stays).
    public var children: [NNNode] = []
    /// How many of the placeholder's elements each React child of its server children built, and its key, when two or
    /// more built something (NNTreeRenderer; NNIslandScreen gives each a slot of its own).
    var childGroups: [(count: Int, key: String)]?
}

public final class NNElement {
    public static let textTag = "#text"

    /// JS-owned ids are positive, native-owned (Flight-rendered) ids negative.
    public let id: Int
    public let tag: String
    public internal(set) var props: NNObject { didSet { classNames = nil } }
    /// Content of a text node.
    public internal(set) var text: String?
    public internal(set) var children: [NNElement] = []
    public internal(set) weak var parent: NNElement?

    /// Set by the renderer for `nn-island` placeholders.
    public internal(set) var island: NNIslandRef? {
        get { rare?.island }
        set { if newValue != nil || rare != nil { rareFields.island = newValue } }
    }
    /// `a` produced by next/link: navigates inside the app.
    public internal(set) var isClientLink = false
    /// Hidden by op 8 (Suspense fallback / Activity); behaves like `display: none`.
    public internal(set) var isHidden = false
    /// An `nn-web` whose page renders nothing in flow (a closed dialog): the component puts no element in the web page,
    /// so structural selectors do not see it (`space-y-*`'s :last-child) and it takes no box in its parent's layout.
    var isAbsentWebIsland = false
    public internal(set) var state: NNElementState = []

    public internal(set) var style: NNComputedStyle?
    var rules: NNRuleSet?
    /// The route-scoped sheet set `rules` was matched against (NNSheetSet.stamp): another one is matched again when the
    /// style pass reaches the element (NNDocument.restyleAll).
    var rulesStamp = 0
    /// The style it inherited from (`parent` of its last restyle): a restyle its parent's change forces keeps its style
    /// when that parent's is this one again (a parked tree shown again under the <html> it was styled under).
    var styledParent: NNComputedStyle?
    /// The inherited custom properties its last restyle read (NNInheritedVars.reads; nil: not known, or all of them): a
    /// parent whose change is only other variables leaves its style as it is (NNDocument.keepsStyleOverVars).
    var varReads: Set<String>?
    /// The environment its subtree was styled in when `detachElement` parked it (a route segment kept for going back):
    /// an environment change meanwhile skips it, and `reattach` restyles it only if the environment differs then.
    var parkedEnv: NNStyleEnv?
    /// Modals in show order, owned by the parked subtree so discarding it also drops their backdrops.
    var parkedDialogs: [NNTopLayer.Entry] {
        get { rare?.parkedDialogs ?? [] }
        set { if !newValue.isEmpty || rare != nil { rareFields.parkedDialogs = newValue } }
    }
    /// The style table's `descendantClasses` among the element's ancestors when `rules` was looked up, and those its
    /// children have among theirs (its own added): set by the style pass (NNDocument.resolveStyles).
    var ancestorClasses: [String] = []
    var childAncestorClasses: [String] = []
    var inlineDecls: [NNDecl] = []
    /// An SVG element's presentation attributes (NNInlineStyle.presentation), below every rule.
    var presentationDecls: [NNDecl] = []
    /// `dir=auto` (or a <bdi> without `dir`): the element's direction comes from its text (NNBidi.autoDirection).
    var autoDirection = false
    /// `--native-*` custom properties of the inline style.
    var inlineNative: [String: String] = [:]
    /// The inline style uses `var()` of `:root` custom properties: it is parsed again when the color scheme changes.
    var inlineUsesVars = false
    /// The other custom properties of the inline style.
    var inlineVars: [String: String] = [:]
    /// Declarations and custom properties native sets on the element after its inline style, as a script would set
    /// `element.style` on the web (an inline overlay's positioner: Base UI's `left`/`top` and `--transform-origin`).
    var nativeDecls: [NNDecl] = []
    var nativeVars: [String: String] = [:]
    /// Attribute values native overrides for selectors (an inline popover that flipped: its `data-side`).
    var attributeOverrides: [String: String] = [:]
    // Bubble through transparent wrappers and inline nodes too. A box can be absent or shared.
    var styleDirty = true {
        didSet { if styleDirty && !isText { parent?.requestStyleWalk() } }
    }
    var needsStyleWalk = false
    func requestStyleWalk() {
        var node: NNElement? = self
        while let e = node, !e.needsStyleWalk {
            e.needsStyleWalk = true
            node = e.parent
        }
    }
    /// Record even a missing attr(value). Keep this conservative across style changes, like hasStructuralChildren.
    private(set) var declarationReadsValue = false
    func declarationAttribute(_ name: String, forContent: Bool = false) -> String? {
        if name == "value" { declarationReadsValue = true }
        return forContent ? styleAttribute(name) : props[name]?.string
    }
    /// CSS Transitions 2 §3.3: the element's starting style (its style with its `@starting-style` declarations), set by
    /// the style pass that first renders it (new, or shown again after `display: none`) for the box's first apply of
    /// that flush: the before-change style its transitions run from (NNBoxView.apply). nil otherwise.
    var startingStyle: NNComputedStyle? {
        get { rare?.startingStyle }
        set { if newValue != nil || rare != nil { rareFields.startingStyle = newValue } }
    }
    /// `display` transitioning to `none` (`transition-behavior: allow-discrete`, CSS Transitions 2 §2.5 and Display 4
    /// §2.7): the element keeps the value it had until the transition ends (CACurrentMediaTime), so its exit shows.
    var displayHold: (display: NNStyleValue, until: CFTimeInterval)? {
        get { rare?.displayHold }
        set { if newValue != nil || rare != nil { rareFields.displayHold = newValue } }
    }
    /// When the element's first CSS animations start (CACurrentMediaTime) instead of the frame that first shows it: an
    /// island's first commit over the launch's kept render (JS/NNLaunchSnapshot) continues that render's clock. Read
    /// once (NNBoxAnimations).
    var animationStart: CFTimeInterval? {
        get { rare?.animationStart }
        set { if newValue != nil || rare != nil { rareFields.animationStart = newValue } }
    }
    /// A form element's custom validity error message (`setCustomValidity()` in an island, forms.js): non-empty is
    /// HTML's customError (Forms/NNForms.validationMessage).
    var customValidity: String? {
        get { rare?.customValidity }
        set { if newValue != nil || rare != nil { rareFields.customValidity = newValue } }
    }
    /// An anchored element's state (DOM/NNAnchors.note): its used insets, sizes and margins, read where it is placed.
    var anchorState: NNAnchorState? {
        get { rare?.anchorState }
        set { if newValue != nil || rare != nil { rareFields.anchorState = newValue } }
    }
    /// The layout box (Yoga node + view) when the element generates one.
    var box: NNBox?
    /// Whether its layout parent lays out its children in its place (an inline wrapper of blocks that paints nothing:
    /// NNDocument.layoutChildren), and the document's `spliceGeneration` it was decided in.
    var spliced = (generation: -1, value: false)
    /// A split inline (an inline wrapper of blocks that paints a box of its own: NNDocument.splitPieces) and its parts.
    var split: NNSplitInline?
    /// Set when the element's children are a virtualized list (`DOM/Virtual`).
    var virtual: NNVirtualList?
    /// An island `<img>`'s current request: its load / error, `complete`, natural size (DOM/NNImageEvents).
    var imageRequest: NNImageRequest?
    /// An `<img>` whose file failed to load (no response, data that is no picture): that source (NNDocument.imageFallback).
    var failedImage: URL?
    /// An `<img>` or `<video>` styled `aspect-ratio: auto <ratio>`: restyled when its natural ratio arrives (DOM/NNAutoRatio).
    var autoRatio = false
    /// `--native-look: platform` draws it as the platform's control (Style/NNNativeLook; Forms/NNPlatformLook).
    var platformLook: NNNativeLook.Control?
    /// An element styled `aspect-ratio: auto <ratio>`: the cascade's computed style, which its children inherit and its
    /// transitions compare, and how layout resolves it (`style` is the resolved one layout reads: DOM/NNAutoRatio).
    var autoRatioCascade: (style: NNComputedStyle, layout: NNAutoRatio.Layout)?
    /// The computed style children inherit and transitions compare (CSS Cascade 5 §4.4).
    var cascadeStyle: NNComputedStyle? { autoRatioCascade?.style ?? style }
    /// An SVG shape's `stroke-dashoffset` animation its svg's drawing plays itself (NNSVGDashTrack, set by NNLayoutAnimations).
    var svgDashTrack: NNSVGDashTrack?
    /// Children count at which the children were last found not to form a list (checked again when it or the
    /// element's style changes).
    var listCheckedCount = 0
    /// A scroll box whose rows turned out not to be a list (NNVirtualList.mismatched).
    var keepsRows = false
    /// Some style child matched rules that depend on its siblings (structural pseudos, `~`/`+` relations): inserts
    /// and removes must restyle the children. Set while styles resolve; never cleared (a stale flag only costs time).
    var hasStructuralChildren = false
    /// Some element below matched rules reading this element's position among its siblings (`li:last-child .x`:
    /// NNSelector.positionAncestors); `hasPositionChildren` on its style parent. Never cleared, as above.
    var positionDependents = false
    var hasPositionChildren = false
    /// The fields few elements ever set (list markers, quotes, query containers, ::first-letter / ::first-line, islands,
    /// @starting-style and a held display),
    /// kept in one object made by the first write: three of them are computed styles (208 bytes each), and inline they
    /// made every element 1.5 KB (ios-heap-per-box). Each reads as nil / 0 until set.
    final class Rare {
        var parkedDialogs: [NNTopLayer.Entry] = []
        var island: NNIslandRef?
        var markerStyle: NNComputedStyle?
        var listOrdinal: Int?
        var markerCounters: [NNCounter]?
        var markerImage: NNElement?
        var quoteDepth: Int?
        var containerSize: CGSize?
        var childContainers: NNContainers?
        var firstLetterStyle: NNComputedStyle?
        var firstLetterRestyle: ((NNComputedStyle) -> NNComputedStyle)?
        weak var floatedLetterHost: NNElement?
        var floatedLetter: (box: NNElement, before: NNElement)?
        var letterSkip = 0
        var firstLineStyle: NNComputedStyle?
        var startingStyle: NNComputedStyle?
        var displayHold: (display: NNStyleValue, until: CFTimeInterval)?
        var islandQueries: [String: UInt8]?
        var suspense: NNSuspense?
        var customValidity: String?
        var anchorState: NNAnchorState?
        var detailsContent: NNElement?
        var renderedProps: NNObject?
        var key: String?
        var animationStart: CFTimeInterval?
    }
    private var rare: Rare?
    private var rareFields: Rare {
        if let rare { return rare }
        let r = Rare(); rare = r; return r
    }

    /// A server-rendered element's props as the server last rendered them, kept once anything else changed them (the
    /// user opened a <details>, a script set a class): a re-render patches what the server changed only (NNTreePatch).
    var renderedProps: NNObject? {
        get { rare?.renderedProps }
        set { if newValue != nil || rare != nil { rareFields.renderedProps = newValue } }
    }

    /// The payload's React key (`<li key={id}>`), or a pending boundary's fallback mark (NNTreePatch.fallbackKey): a
    /// re-render's patch pairs children by it, as React reconciles keyed children; NNForms.carry does not cross it.
    var key: String? {
        get { rare?.key }
        set { if newValue != nil || rare != nil { rareFields.key = newValue } }
    }

    /// A server Suspense boundary kept around islands (`nn-suspense`: Render/NNSuspense).
    var suspense: NNSuspense? {
        get { rare?.suspense }
        set { if newValue != nil || rare != nil { rareFields.suspense = newValue } }
    }

    /// An `nn-web`'s page's answers to the style table's island queries (NNStyleNode.styleIslandQueries), once it answered.
    var islandQueries: [String: UInt8]? {
        get { rare?.islandQueries }
        set { if newValue != nil || rare != nil { rareFields.islandQueries = newValue } }
    }

    /// List items (DOM/NNListMarker): the `::marker` style (resolved while the item shows a marker) and the ordinal
    /// its list gave it.
    var markerStyle: NNComputedStyle? {
        get { rare?.markerStyle }
        set { if newValue != nil || rare != nil { rareFields.markerStyle = newValue } }
    }
    var listOrdinal: Int? {
        get { rare?.listOrdinal }
        set { if newValue != nil || rare != nil { rareFields.listOrdinal = newValue } }
    }
    /// The item's counters when its `::marker` `content` reads counters, a ::before/::after's own when its content does (NNDocument.updateCounters).
    var markerCounters: [NNCounter]? {
        get { rare?.markerCounters }
        set { if newValue != nil || rare != nil { rareFields.markerCounters = newValue } }
    }
    /// An inside image marker's anonymous `<img>` (NNDocument.addMarker).
    var markerImage: NNElement? {
        get { rare?.markerImage }
        set { if newValue != nil || rare != nil { rareFields.markerImage = newValue } }
    }
    /// The quote depth before a ::before/::after's content, or of a `<q>`'s marks (NNDocument.updateQuotes; nil: not counted).
    var quoteDepth: Int? {
        get { rare?.quoteDepth }
        set { if newValue != nil || rare != nil { rareFields.quoteDepth = newValue } }
    }
    /// Query containers (DOM/NNDocument+Containers): the content box their descendants were styled with, and whether
    /// any descendant's styles depend on it (`@container` conditions, cq* units; set while styles resolve, never cleared).
    var containerSize: CGSize? {
        get { rare?.containerSize }
        set { if newValue != nil || rare != nil { rareFields.containerSize = newValue } }
    }
    var hasContainerDependents = false
    /// The query containers this element's children see, kept only when there are any (virtual list rows read it).
    var childContainers: NNContainers? {
        get { rare?.childContainers }
        set { if newValue != nil || rare != nil { rareFields.childContainers = newValue } }
    }
    /// Generated content (DOM/NNGeneratedContent): the element's `::before` / `::after` boxes, laid out as its first and
    /// last child (as Blink does) but never part of `children` (scripts, the op stream and text content do not see them).
    var pseudoBefore: NNElement?
    var pseudoAfter: NNElement?
    /// The `::first-letter` style of a block container whose rules style it (NNDocument.firstLetterStyle).
    var firstLetterStyle: NNComputedStyle? {
        get { rare?.firstLetterStyle }
        set { if newValue != nil || rare != nil { rareFields.firstLetterStyle = newValue } }
    }
    /// Its `::first-letter` style resolved against another parent: the element whose text holds the letter (a `<span>`
    /// starting the block, a ::before), as Blink resolves it (NNInlineContent.firstLetterRestyle).
    var firstLetterRestyle: ((NNComputedStyle) -> NNComputedStyle)? {
        get { rare?.firstLetterRestyle }
        set { if newValue != nil || rare != nil { rareFields.firstLetterRestyle = newValue } }
    }
    /// A floated ::first-letter (NNDocument.placeFloatedLetter): on the block that styles it, the element whose flow holds
    /// the float; on that element, the float (`::first-letter`, the letter as its text) and the text node it comes before;
    /// on the text node, how many UTF-16 units of its text the float took.
    var floatedLetterHost: NNElement? {
        get { rare?.floatedLetterHost }
        set { if newValue != nil || rare != nil { rareFields.floatedLetterHost = newValue } }
    }
    var floatedLetter: (box: NNElement, before: NNElement)? {
        get { rare?.floatedLetter }
        set { if newValue != nil || rare != nil { rareFields.floatedLetter = newValue } }
    }
    var letterSkip: Int {
        get { rare?.letterSkip ?? 0 }
        set { if newValue != 0 || rare != nil { rareFields.letterSkip = newValue } }
    }
    /// The `::first-line` style of a block container whose rules style it (NNDocument.firstLineStyle).
    var firstLineStyle: NNComputedStyle? {
        get { rare?.firstLineStyle }
        set { if newValue != nil || rare != nil { rareFields.firstLineStyle = newValue } }
    }

    init(id: Int, tag: String, props: NNObject, text: String?) {
        self.id = id
        self.tag = tag
        self.props = props
        self.text = text
    }

    public var isText: Bool { tag == Self.textTag }
    /// A `::before` / `::after` box of its parent (the originating element), or a top-layer element's `::backdrop`.
    public var isPseudo: Bool { tag == "::before" || tag == "::after" || tag == "::backdrop" || tag == "::first-letter" }
    /// The children boxes are made of: `children` between the generated ::before and ::after (after a details' default
    /// summary).
    var flowChildren: [NNElement] {
        if tag == NNDocument.detailsContentTag, let d = parent { let s = NNDocument.summary(of: d); return d.children.filter { !NNDocument.holds($0, summary: s) } } // DOM/NNDetails
        guard pseudoBefore != nil || pseudoAfter != nil || defaultSummary != nil || floatedLetter != nil || detailsContent != nil else { return children }
        var kids = children
        if let content = detailsContent { // the summary, then the body in its ::details-content box (DOM/NNDetails)
            let summary = NNDocument.summary(of: self)
            kids = kids.filter { NNDocument.holds($0, summary: summary) } + [content]
        }
        if let (letter, before) = floatedLetter, let i = kids.firstIndex(where: { $0 === before }) { kids.insert(letter, at: i) }
        return (defaultSummary.map { [$0] } ?? []) + (pseudoBefore.map { [$0] } ?? []) + kids + (pseudoAfter.map { [$0] } ?? [])
    }
    /// A `<details>` without a summary child: the UA's summary (NNDocument.syncDefaultSummary).
    var defaultSummary: NNElement?
    /// A `<details>` whose rules style its `::details-content`: the box its body is laid out in (NNDocument.syncDetailsContent).
    var detailsContent: NNElement? {
        get { rare?.detailsContent }
        set { if newValue != nil || rare != nil { rareFields.detailsContent = newValue } }
    }
    var usesSystemTabs: Bool {
        if let look = props["data-nn-tab-look"]?.string ?? nativeStyle("--native-tabbar") {
            return look == "system" || look == "sidebar"
        }
        let classes = className.split(separator: " ")
        return classes.contains("native-tabbar") || classes.contains("native-tabbar-sidebar")
    }

    /// The primitive owns open. Suppression removes the host from focus and Back immediately.
    var overlaySuppressed = false

    public var className: String {
        let own = props["className"]?.string ?? ""
        let extra = tag == "html" ? Self.rootClasses : tag == "body" ? Self.bodyClasses : []
        guard !extra.isEmpty else { return own }
        return ([own] + extra).filter { !$0.isEmpty }.joined(separator: " ")
    }
    /// `className` split into class names, kept until the props (or the root classes) change: selector matching asks
    /// every ancestor of an element for its classes (`.group *`, shadcn's `[&_svg]:size-4`), and splitting each time
    /// cost more than the whole cascade.
    var classList: [String] {
        if let classNames, classNamesVersion == Self.rootVersion { return classNames }
        let list = NNStyleTable.classNames(className)
        classNames = list
        classNamesVersion = Self.rootVersion
        return list
    }
    private var classNames: [String]?
    private var classNamesVersion = 0

    /// What a theme shim puts on <html> (next-themes `attribute="class"`: the theme's class, `dark` or `light`; another
    /// attribute: its value), app-wide (NNDocument.setRootTheme): every <html> element carries it.
    nonisolated(unsafe) static var rootClasses: [String] = []
    /// The classes islands add to <body> (`document.body.classList`: shadcn's active theme `theme-blue`), app-wide too.
    nonisolated(unsafe) static var bodyClasses: [String] = []
    nonisolated(unsafe) static var rootAttributes: [String: String] = [:]
    /// The attributes islands set on <body> (`document.body.setAttribute`: react-remove-scroll's `data-scroll-locked`).
    nonisolated(unsafe) static var bodyAttributes: [String: String] = [:]
    /// Custom properties islands set on <html>'s / <body>'s style (`documentElement.style.setProperty("--primary", …)`:
    /// theme presets, colour pickers), app-wide too: the element's inline custom properties (NNDocument.setRootTheme).
    nonisolated(unsafe) static var rootVars: [String: String] = [:]
    nonisolated(unsafe) static var bodyVars: [String: String] = [:]
    /// The declarations a script set on <html>'s style other than custom properties: its `color-scheme`
    /// (`documentElement.style.colorScheme`, next-themes' `enableColorScheme`; NNDocument.setRootTheme "style"), after
    /// the element's own inline style, as the style attribute it rewrites.
    nonisolated(unsafe) static var rootDecls: [NNDecl] = []
    nonisolated(unsafe) static var rootVersion = 0
    /// Whether <html> has the theme (StyleTable.darkRoot): the class, or the attribute with that value.
    static func rootHas(_ theme: (attribute: String, value: String)) -> Bool {
        theme.attribute == "class" ? rootClasses.contains(theme.value) : rootAttributes[theme.attribute] == theme.value
    }
    public var href: String? { props["href"]?.string }

    /// Nearest ancestor (or self) matching `predicate`.
    public func closest(_ predicate: (NNElement) -> Bool) -> NNElement? {
        var e: NNElement? = self
        while let cur = e { if predicate(cur) { return cur }; e = cur.parent }
        return nil
    }

    /// Text content of the subtree (for automation and accessibility).
    public var textContent: String {
        isText ? text ?? "" : children.map(\.textContent).joined()
    }

    /// The view of the element's layout box; nil for inline, `display: contents` and hidden elements.
    public var boxView: NNBoxView? { box?.view }

    /// A resolved `--native-*` custom property (SPEC §10), e.g. `nativeStyle("--native-presentation")`.
    public func nativeStyle(_ name: String) -> String? { style?.native[name] }

    /// What the element's surface is natively (Liquid Glass, a blur…) and why.
    public var material: NNMaterial { style?.material ?? .none }

    /// How an overlay rendered by this element is presented (SPEC §10.1), from its `--native-presentation`.
    public func presentation(of overlay: NNPresentation.Overlay, regularWidth: Bool) -> (presentation: NNPresentation, reason: String) {
        NNPresentation.decide(props["data-native-overlay"]?.string ?? nativeStyle(NNPresentation.property), overlay: overlay, regularWidth: regularWidth)
    }
}

#if DEBUG
extension NNElement {
    private static let replacements = [
        "--native-presentation": "data-native-overlay",
        "--native-virtual-list": "data-native-virtual-list or config virtualList",
        "--native-refresh": "<PullToRefresh>",
        "--native-haptic": "data-native-haptic",
        "--native-tabbar": "TabBar.Root look",
        "--native-tabbar-minimize": "TabBar.Root minimize",
        "--native-picker-style": "data-native-picker-style",
        "--native-segment-transition": "data-native-back-swipe to choose the gesture separately",
    ]
    nonisolated(unsafe) private static var warned = Set<String>()

    func warnLegacyOptions(_ s: NNComputedStyle) {
        func warn(_ old: String, _ replacement: String) {
            guard Self.warned.insert(old).inserted else { return }
            MainActor.assumeIsolated {
                NNDevLog.shared.add("warn", "next-native: legacy \(old) behavior ends next minor. Use \(replacement).")
            }
        }
        if props["data-nn-push"] != nil { warn("data-nn-push", "data-native-push") }
        if props["data-nn-primitive"]?.string == "tab-bar" {
            for c in classList where c.hasPrefix("native-tabbar") && !c.hasPrefix("native-tabbar-transition") {
                warn(c, c.hasPrefix("native-tabbar-minimize") ? "TabBar.Root minimize" : "TabBar.Root look")
            }
        }
        let menu = (tag == "nn-overlay" || props["$nnPart"]?.string == "popup")
            && closest({ $0.tag == "nn-overlay" }).map { ["menu", "context-menu", "select"].contains($0.props["kind"]?.string ?? "") } == true
        if menu && (NNNativeLook.usesWidget(s) || classList.contains("native-menu")
            || ["menu", "system"].contains(props["data-native-overlay"]?.string ?? s.native[NNPresentation.property] ?? "")),
           Self.warned.insert("system-menu").inserted {
            MainActor.assumeIsolated { NNDevLog.shared.add("warn", "next-native: Styled menus and selects ignore this setting, so use Native Select (<select>) for the phone's menu.") }
        }
        for k in s.native.keys {
            if menu && k == NNPresentation.property { continue }
            if k == "--native-refresh" && props["data-nn-refresh"] != nil { continue }
            if k == "--native-segment-transition", closest({ $0.props["data-native-back-swipe"] != nil }) != nil { continue }
            if let replacement = Self.replacements[k] { warn(k, replacement) }
        }
        if s.native["--native-look"] != nil && s.native["data-native-control"] == nil &&
            (tag == "select" || tag == "input" && ["date", "datetime-local", "time"].contains(props["type"]?.string ?? "")) {
            warn("--native-look", "data-native-control for widgets")
        }
    }
}
#endif

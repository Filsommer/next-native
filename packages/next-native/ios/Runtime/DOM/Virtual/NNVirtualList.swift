// A long column of rows rendered below React: only the rows near the viewport get styles, layout boxes, Yoga nodes
// and views. Rows of a column do not affect each other's layout, so each row is laid out on its own at the
// container's content width; the container is one Yoga leaf whose height is the sum of the rows' extents
// (NNHeightIndex: measured rows plus an estimate for the others).
//
// Rows come from one of two sources:
// * server rows still as Flight data (`.nodes`, or `.lazy`: rows the parser left unparsed, NNLazyRows): elements are
//   built when a row enters the window and freed when it leaves, so a 10k-row RSC payload costs no elements, no Yoga
//   and no JS until scrolled to (and, lazy, no parse either);
// * the container's own element children (`.elements`, e.g. a React `.map`): the elements stay (cheap data JS owns),
//   boxes and views exist only near the viewport, so scrolling never calls into JS.
//
// Structural selectors (`:nth-child`, `odd:`, `last:`) see a row's place among all rows (`position(of:)`), not
// among the built ones.
//
// A row leaving the window hands its boxes (views, Yoga nodes, anonymous text boxes) to a pool keyed by the row's
// tag structure; the next row of the same shape takes them over.

import UIKit
import yoga

/// Measures and places the rows of a list whose container is not a plain column: a table row group's rows are as wide
/// as the table's columns (NNTable).
protocol NNVirtualRowLayout: AnyObject {
    /// Space between rows.
    var rowGap: Double { get }
    /// The row's extent.
    func measure(_ row: NNBox) -> Double
    /// The row's content changed since it was measured.
    func needsMeasure(_ row: NNBox) -> Bool
    /// Lays the row out with its top-left corner at `origin` (the list's view coordinates).
    func place(_ row: NNBox, at origin: CGPoint, extent: Double)
    /// The list's height changed: whatever measures the container lays it out again.
    func listResized()
}

final class NNVirtualList {
    /// The document's flush round its first rows were built in (NNDocument.syncRow: rows of later rounds are not new).
    var firstRound: Int?
    enum Source {
        case nodes([NNNode])
        case lazy(NNLazyRows)
        case elements

        /// Server rows (`.nodes`, `.lazy`): how many.
        var serverRowCount: Int? {
            switch self {
            case .nodes(let nodes): return nodes.count
            case .lazy(let rows): return rows.count
            case .elements: return nil
            }
        }
    }

    struct Update {
        /// The list's height changed: the document must be laid out again.
        var heightChanged = false
        /// Rows above the visible ones changed height by this much: scroll by it to keep the content in place.
        var shift: Double = 0
        /// Every row of the window is built (false when the time budget ran out).
        var complete = true
    }

    /// Recycled rows kept per shape.
    private static let poolSize = 8

    private(set) weak var container: NNElement?
    private weak var document: NNDocument?
    private let source: Source
    /// Set by the table of a row group (nil: rows are blocks in a column).
    weak var rowLayout: NNVirtualRowLayout?
    private var index = NNHeightIndex()
    /// `.elements`: the rows in order (rebuilt after the children change).
    private var items: [NNElement] = []
    /// `.elements`: last measured extents (and margins) by element, so a reorder keeps them.
    private var known: [ObjectIdentifier: Edge] = [:]
    /// What row `i` measured: its margin box's extent, and its own top and bottom margins (`collapses`).
    struct Edge: Equatable {
        var extent: Double
        var top = NNMargins(), bottom = NNMargins()
    }
    private var edges: [Int: Edge] = [:]
    /// The rows are blocks in block flow: the margins between them collapse (CSS 2.1 §8.3.1), so row `i`'s entry in the
    /// index is its extent less its `overlap` with the next row's (a column flex container's, a table's and a scroll
    /// box's own rows keep both).
    private var collapses = false
    private var needsReindex = true
    private var rows: [Int: Row] = [:]
    /// Row index by element: every row of an element list, the built rows of a server list.
    private var positions: [ObjectIdentifier: Int] = [:]
    private var hasWrapperRows = false
    private var pool: [Int: [Row]] = [:]
    /// The container's content box in its own view's coordinates, from the last layout.
    private var content: CGRect = .zero
    /// How rows sit in the container's width (`align-items` of a column flex container; blocks stretch).
    private var alignItems: YGAlign = .stretch
    private var reportedTotal = -1.0
    /// Estimate from the rows' `contain-intrinsic-size` (border box plus margins).
    private var intrinsicExtent: Double?
    /// The container is the scroll box itself (`scrollRows`): its own scroll view's window. Every row is styled in the
    /// flush (only boxes and views are virtual) and its extent is its own style's (`rowsDefinite`), so places and scroll
    /// height are exact with no row built.
    let scrollsItself: Bool
    /// The rows still have the boxes the scroll box laid them out with: the first update takes the visible ones' over.
    private var adoptsBoxes = false
    /// Overflow contributes to scrolling, never to the next row's position or the list's Yoga size.
    var contentHeight: Double { reindexIfNeeded(); return index.total + overflow }
    private var overflow = 0.0
    private var overflowDirty = false
    /// `scrollsItself`: children came or went since the extents were read; the rows this flush may have restyled.
    private var rowsChanged = true
    private var touched: [NNElement] = []
    /// A built row turned out another height than its style says (a height transition): not a list any more.
    private(set) var mismatched = false
    /// `scrollsItself`: rows that stay built: their geometry was read (an observer reads it again), or they hold state only
    /// their views have (a control, a scrolled box).
    private var pinned: Set<ObjectIdentifier> = []
    /// A scroll box's row at the top of its scrollport in the last update, and where it was: rows a commit adds or removes
    /// above it scroll the box by its move (scroll anchoring, as the box's own children: DOM/NNDocument+Anchoring).
    private weak var topRow: NNElement?
    private var topRowOffset = 0.0
    /// The rows' list-item ordinals, once a row shows a marker (`ordinal(of:)`).
    private var ordinals: [Int]?

    /// The container's children as the server gave them (`.nodes`): its rows and the white space between them, which
    /// `serverRows` leaves out of the rows. `dissolve` builds them back: rows that turn out to be inline (a long run of
    /// spans or links in a paragraph) keep the spaces between them (the words ran together, with no break between them).
    var serverChildren: [NNNode]?

    init(container: NNElement, document: NNDocument, source: Source) {
        self.container = container
        self.document = document
        self.source = source
        scrollsItself = false
        collapses = container.style.map { !$0.display.hasSuffix("flex") } ?? true
        guard let count = source.serverRowCount else { return }
        needsReindex = false
        // A re-render of the same list (hot reload, refetch) starts from the extents measured so far, so the rows on
        // screen stay where they are.
        let previous = document.virtual.lists.first { old in
            guard old.source.serverRowCount == count, let c = old.container else { return false }
            return c.tag == container.tag && c.className == container.className
        }
        index = previous?.index ?? NNHeightIndex(count: count)
        index.tableRowsHeight = 0 // The new table owns its allocation.
        edges = previous?.edges ?? [:]
        intrinsicExtent = previous?.intrinsicExtent
        // the width those extents were measured at: only a different one makes them stale (updateContentBox)
        content = previous?.content ?? .zero
    }

    /// A scroll box's own rows (NNDocument.checkScrollBox) and their `extents`.
    init(scrollBox container: NNElement, document: NNDocument, extents: [ObjectIdentifier: Double]) {
        self.container = container
        self.document = document
        source = .elements
        scrollsItself = true
        known = extents.mapValues { Edge(extent: $0) }
        rowsChanged = false
        adoptsBoxes = true
        if let box = container.box { content = Self.contentBox(box) } // the width those extents were laid out at
    }

    /// Elements whose styles the document resolves with the container's: the built rows.
    var styledRows: [NNElement] {
        switch source {
        case .nodes, .lazy: return container?.children ?? []
        case .elements: return scrollsItself ? container?.children ?? [] : rows.values.compactMap(\.element)
        }
    }
    /// The built rows in order (a server list's children are its built rows; rows JS removed since are not): the ones a
    /// walk for what is on screen visits (NNDocument.eachLink).
    var builtRows: [NNElement] {
        guard case .elements = source else { return container?.children ?? [] }
        reindexIfNeeded()
        return rows.keys.sorted().compactMap { rows[$0]?.element }
    }
    private func items(of container: NNElement?) -> [NNElement] { container?.listRows.filter { !$0.isText } ?? [] }

    /// Where `row` (a child of the container) is among all the rows and how many there are, for structural selectors;
    /// nil when rows are client-component wrappers, whose children are the style siblings.
    func position(of row: NNElement) -> (index: Int, count: Int)? {
        reindexIfNeeded()
        guard !hasWrapperRows else { return nil }
        return positions[ObjectIdentifier(row)].map { ($0, index.count) }
    }

    /// An element row without a box (out of the window): its border box where the list would put it (the extents
    /// measured and estimated above it; the content box's width), in the container's view coordinates, for element
    /// geometry in islands (Forms/NNFormsBridge); nil for server and wrapper rows. Android: rowFrame (lockstep).
    func rowFrame(of row: NNElement) -> CGRect? {
        reindexIfNeeded()
        guard case .elements = source, !hasWrapperRows, let i = positions[ObjectIdentifier(row)] else { return nil }
        return CGRect(x: content.minX, y: content.minY + index.offset(i), width: content.width, height: index.extent(i))
    }

    /// The ordinal of a built row's list marker among all the rows (`<ol start reversed>`, `<li value>`), as
    /// NNDocument.numberListItems numbers the items of a list that is not virtual. Every row counts as a list item (an
    /// `<ol>`'s rows are its items). Unparsed server rows (`.lazy`) of an `<ol>` are parsed once for their `value`s.
    func ordinal(of row: NNElement) -> Int? {
        guard let i = position(of: row)?.index, let container else { return nil }
        if ordinals == nil {
            func value(_ node: NNNode?) -> NNValue? {
                switch node {
                case .element(_, _, let props, _)?, .client(_, _, let props, _)?: return props["value"]
                default: return nil
                }
            }
            let values: [NNValue?]
            switch source {
            case .elements: values = items.map { $0.props["value"] }
            case .nodes(let nodes): values = nodes.map(value)
            case .lazy(let rows): values = (0..<rows.count).map { container.tag == "ol" ? value(rows.row($0)) : nil }
            }
            ordinals = NNListMarker.ordinals(list: container, values: values)
        }
        return ordinals.flatMap { i < $0.count ? $0[i] : nil }
    }

    /// Server rows: the container's children are the built rows, which the list adds and frees as it scrolls. That
    /// moves no row among all the rows (`position(of:)`), so the others keep their structural matches.
    var buildsChildren: Bool { source.serverRowCount != nil }

    /// The container's children were inserted, removed or moved.
    func childrenChanged() {
        if case .elements = source { needsReindex = true; rowsChanged = true; cachedKinds = nil }
    }

    /// How many rows it has, built or not.
    var rowCount: Int { reindexIfNeeded(); return index.count }
    /// How many rows have a measured extent (the others are estimates): the DOM tests.
    var measuredRows: Int { index.measuredCount }

    /// Why the container is a list (`inspect`, the dev log): "64+ rows", "--native-virtual-list: on (the list)"…
    var reason = ""

    /// Read the last layout without triggering a reindex while sampling.
    var rowCounts: (built: Int, total: Int) { (rows.count, index.count) }
    var inspection: [String: Any] { ["rows": rowCounts.total, "built": rowCounts.built, "reason": reason] }

    /// The first `count` rows, built (styles and boxes) but not measured: a table measures its columns from them.
    func sampleRows(_ count: Int) -> [NNElement] {
        reindexIfNeeded()
        guard let document else { return [] }
        let updating = document.virtual.updating
        document.virtual.updating = true // building rows must not schedule another flush
        defer { document.virtual.updating = updating }
        return (0..<min(count, index.count)).compactMap { build($0)?.element }
    }

    /// Built row `element` must be laid out again (a float in it changed: DOM/NNFloats).
    func remeasure(_ element: NNElement) {
        rows.values.first { $0.element === element }?.isMeasured = false
    }

    /// Every row must be measured again (a table's column widths changed).
    func remeasure() {
        measuredPrefix = 0
        index.reset(Array(repeating: nil, count: index.count))
        known = [:]
        edges = [:]
        for row in rows.values { row.isMeasured = false }
    }

    // MARK: - Detection

    /// Server rows worth building lazily: 64+ element children (any kinds), or rows `--native-virtual-list: on` opts in,
    /// with nothing inside that needs JS or the navigator (islands, overrides, Suspense, redirects). Rows the parser left
    /// unparsed passed the same test (NNLazyRows). Returns the rows and why they are a list.
    static func serverRows(_ children: [NNNode], in container: NNElement, styles: NNStyleTable, env: NNStyleEnv) -> (source: Source, reason: String)? {
        if children.count == 1, case .lazyRows(let rows) = children[0] {
            let list = declared(container, styles: styles, env: env)
            guard rows.count > 0, let first = rows.row(0) else { return nil }
            let choice = Self.policy(container, styles: styles, list: list, row: declared(first, in: container, styles: styles, env: env))
            guard let reason = choice.enabledReason(container, rows.count) else { return nil }
            if styles.hasSiblingVisibility && rows.distinctKeys.contains(where: { styles.needsSiblingElements($0, in: container.className) }) {
                return nil
            }
            return (.lazy(rows), reason)
        }
        guard children.count >= 2 else { return nil }
        var rows: [NNNode] = []
        rows.reserveCapacity(children.count)
        for child in children {
            switch child {
            case .text(let t) where t.allSatisfy(\.isWhitespace): continue
            case .element, .client: rows.append(child)
            default: return nil
            }
        }
        guard let first = rows.first else { return nil } // (the container's rules only past the cheap tests: every server element comes here)
        let choice = Self.policy(container, styles: styles, list: declared(container, styles: styles, env: env), row: declared(first, in: container, styles: styles, env: env))
        guard let reason = choice.enabledReason(container, rows.count) else { return nil }
        guard rows.allSatisfy(isStatic) else { return nil }
        if styles.hasSiblingVisibility {
            var checked = Set<String>()
            for row in rows {
                let key = rowKey(row)
                if checked.insert(key.tag + "\u{0}" + key.className).inserted, styles.needsSiblingElements(key, in: container.className) {
                    return nil
                }
            }
        }
        return (.nodes(rows), reason)
    }

    /// Element children that form a list: 64+ rows (any kinds), or rows `--native-virtual-list: on` opts in. Returns why
    /// (nil: no list). `s`: the container's style.
    static func isList(_ el: NNElement, _ s: NNComputedStyle, styles: NNStyleTable, env: NNStyleEnv) -> String? {
        let rows = el.listRows
        guard rows.count >= 2, let first = rows.first?.rowElement, !rows.contains(where: \.isText) else { return nil }
        let choice = Self.policy(el, styles: styles, list: s.native[property]?.lowercased(), row: declared(first, styles: styles, env: env))
        return choice.enabledReason(el, rows.count)
    }

    // MARK: - `--native-virtual-list`

    /// `--native-virtual-list` (SPEC §10; not inherited, docs/REFERENCE.md "Long lists"): on the list or on its rows,
    /// `on` makes two or more rows a native virtual list whatever their count and kinds, `off` keeps every row built
    /// whatever the automatic rule (64+ rows of any kinds) says; `off` wins over `on`. Nothing else opts a list
    /// in: `content-visibility: auto` keeps only its web meaning (a toast stylesheet's `*[data-toast]` rule made Edge's
    /// cards virtual lists: virtual-list-explicit-optin).
    static let property = NNNativeStyle.virtualList
    private static let automatic = "\(NNLazyRows.threshold)+ rows"

    enum Choice {
        case auto, on(String), off(String)
        func enabledReason(_ container: NNElement, _ count: Int) -> String? {
            switch self {
            case .off(let why):
                if count >= NNLazyRows.threshold { NNVirtualList.log(container, count, kept: why) }
                return nil
            case .on(let why): return why
            case .auto: return count >= NNLazyRows.threshold ? NNVirtualList.automatic : nil
            }
        }
    }

    // A local policy (including auto) replaces both legacy list and representative-row CSS.
    static func policy(_ el: NNElement, styles: NNStyleTable, list: @autoclosure () -> String?,
                       row: @autoclosure () -> String?) -> Choice {
        if let value = el.props["data-native-virtual-list"]?.string {
            switch value {
            case "off": return .off("data-native-virtual-list: off")
            case "on": return .on("data-native-virtual-list: on")
            case "auto": return .auto
            default: break
            }
        }
        switch styles.virtualList {
        case "off": return .off("config virtualList: off")
        case "on": return .on("config virtualList: on")
        case "auto": return .auto
        default: return choice(list: list(), row: row())
        }
    }

    // A changed local option can also turn a short, previously forced list back into ordinary children.
    func staysEnabled(_ el: NNElement, styles: NNStyleTable, css: String?) -> Bool {
        if el.listCheckedCount == -1, let document, let style = el.style {
            let count = source.serverRowCount ?? el.listRows.count
            el.listCheckedCount = count
            let updated: String?
            if buildsChildren {
                let choice = Self.policy(el, styles: styles, list: css, row: firstServerRow.flatMap {
                    Self.declared($0, in: el, styles: styles, env: document.env)
                })
                updated = choice.enabledReason(el, count)
            } else {
                updated = Self.isList(el, style, styles: styles, env: document.env)
            }
            guard let updated else { return false }
            reason = updated
            return true
        }
        switch el.props["data-native-virtual-list"]?.string ?? styles.virtualList {
        case "on": return true
        case "off": return false
        case "auto": return (source.serverRowCount ?? el.listRows.count) >= NNLazyRows.threshold
        default: return css != "off"
        }
    }

    static func choice(list: String?, row: @autoclosure () -> String?) -> Choice {
        let row = list == "off" ? nil : row()
        if list == "off" { return .off("\(property): off on the list") }
        if row == "off" { return .off("\(property): off on its rows") }
        if list == "on" { return .on("\(property): on on the list") }
        if row == "on" { return .on("\(property): on on its rows") }
        return .auto
    }

    /// An element's `--native-virtual-list` before its style is resolved: its inline style's, else the last rule that
    /// applies to it (its selector matches it, no pseudo-element, its condition true now) as the cascade finds them (by its
    /// tag and classes, its parent's and ancestors' classes). A rule for other elements (`*[data-toast]`, filed under `*`)
    /// does not count (edge-blockers-8-12). `element` only when a rule has a selector to match.
    private static func declared(_ tag: String, _ className: String, inline: String?, parent: NNElement?, element: () -> NNElement,
                                 styles: NNStyleTable, env: NNStyleEnv) -> String? {
        if let inline { return inline.lowercased() }
        var made: NNElement?
        for e in styles.rules(tag: tag, className: className, parentClassName: parent?.className ?? "",
                              ancestorClasses: parent?.childAncestorClasses ?? []).entries.reversed() {
            guard let v = e.native.last(where: { $0.name == property })?.value, e.condition.pseudo.isEmpty, e.condition.matches(env, []) else { continue }
            if let selector = e.selector {
                if made == nil { made = element() }
                guard selector.matches(made!) else { continue }
            }
            return v.trimmingCharacters(in: .whitespaces).lowercased()
        }
        return nil
    }

    /// An element's own (a row's, or a container not styled yet: the renderer asks before it builds the rows).
    static func declared(_ el: NNElement, styles: NNStyleTable, env: NNStyleEnv) -> String? {
        declared(el.tag, el.className, inline: el.inlineNative[property], parent: el.styleParentElement, element: { el }, styles: styles, env: env)
    }

    /// A server row's, as a probe under `container` (sibling relations and `:has()` see no built rows).
    private static func declared(_ node: NNNode, in container: NNElement, styles: NNStyleTable, env: NNStyleEnv) -> String? {
        let key = rowKey(node)
        let parent = NNElement.wrapperTags.contains(container.tag) ? container.styleParentElement : container
        return declared(key.tag, key.className, inline: rowStyle(node)?[property]?.string.map { $0.trimmingCharacters(in: .whitespaces) },
                        parent: parent, element: { probe(node, key.tag, in: container) }, styles: styles, env: env)
    }

    /// The dev log's line for a list (`kept`: what kept its rows built), e.g. "ul.feed: 120 rows -> native virtual list
    /// (64+ rows)". Debug builds only.
    static func log(_ container: NNElement, _ count: Int, made reason: String? = nil, kept: String? = nil) {
        #if DEBUG
        if kept != nil { // once per container (its rows are checked again whenever their count changes)
            guard !keptLogged.contains(container) else { return }
            keptLogged.add(container)
        }
        var name = logRoute.map { $0 + ": " + container.tag } ?? container.tag // "/orders: ul.feed: …"
        if let id = container.props["id"]?.string, !id.isEmpty { name += "#" + id }
        for c in container.className.split(separator: " ").prefix(2) { name += "." + c }
        let line = kept.map { "\(name): \(count) rows kept built (\($0))" } ?? "\(name): \(count) rows -> native virtual list (\(reason ?? ""))"
        MainActor.assumeIsolated { NNDevLog.shared.add("info", "next-native: " + line) }
        #endif
    }
    /// A list `--native-virtual-list: on` asked for that cannot be one (its rows are no column of blocks: a grid, a row
    /// flex, absolutely placed or inline rows): the dev log says so once.
    static func unfit(_ container: NNElement, _ count: Int, _ reason: String) {
        guard reason != automatic else { return }
        log(container, count, kept: reason + ", but its rows are not one column of blocks (a grid, a row flex, absolutely placed or inline rows)")
    }
    #if DEBUG
    nonisolated(unsafe) private static let keptLogged = NSHashTable<NNElement>.weakObjects()
    #endif
    /// The route of the document whose flush or render runs now (its screen's), for the dev log's lines (main thread).
    nonisolated(unsafe) static var logRoute: String?
    /// The dev log said it became a list (`checkVirtual`, once `fits` held).
    var logged = false

    /// The container lays its rows out as one column of blocks: block flow or a column flex container that does not
    /// wrap, with block-level rows (inline rows of a block would flow into lines instead).
    func fits(_ s: NNComputedStyle, styles: NNStyleTable, env: NNStyleEnv) -> Bool {
        // A container that scrolls itself (overflow auto/scroll: an inner UIScrollView) is a list only once its rows are
        // laid out and their heights follow from their styles (`scrollRows`), while it scrolls vertically only.
        let scrolls = { (p: NNProp) in ["auto", "scroll"].contains(s[p].keyword ?? "visible") }
        if scrollsItself {
            return scrolls(.overflowY) && (s[.scrollSnapType].keyword ?? "none") == "none" && ["block", "flow-root"].contains(s.display)
                && s.containment(replaced: false).isDisjoint(with: [.size, .inlineSize])
        }
        if scrolls(.overflowX) || scrolls(.overflowY) { return false }
        let tableRows: Bool, flex: Bool
        switch s.display {
        case "block", "flow-root", "inline-block": (tableRows, flex) = (false, false)
        case "flex", "inline-flex":
            // its free space goes to no row: laid out on their own, `justify-content: space-between` rows stacked at
            // 0/30/60 (Chrome 0/85/170: virtual-list-explicit-optin-skeptic k16)
            guard s[.flexDirection].keyword == "column" && (s[.flexWrap].keyword ?? "nowrap") == "nowrap",
                  ["normal", "flex-start", "start", "stretch"].contains(s[.justifyContent].keyword ?? "normal") else { return false }
            (tableRows, flex) = (false, true)
        case "table-row-group", "table-header-group", "table-footer-group": // rows placed by their table (NNTable)
            var p = container?.parent
            while let cur = p, cur.style?.display == "contents" { p = cur.parent } // (a `contents` wrapper: Android)
            guard p?.style?.display.hasSuffix("table") == true else { return false }
            (tableRows, flex) = (true, false)
        default: return false
        }
        // every kind of row (its tag and classes; a row whose style attribute sets its display or position on its own):
        // 64+ rows of any kinds make a list (virtual-lists-on-demand), so each must be a block in flow. Absolutely placed
        // rows (`--native-virtual-list: on` on Edge's card: its photo and gradient) are no column of blocks: fully built
        // they are placed against the container, laid out on their own they had no height (virtual-list-explicit-optin).
        // A sticky row (a section header) stays stuck while rows below it scroll by: a list would free it with the rows
        // around it, so a list with one stays built. The first row's kind may not be `display: none` (a select's options: UA `option {display: none}`); hidden rows
        // among others are rows of no height. Rows that share lines (floated, inline-block: skeptic k20, k36) or that a
        // column flex moves (`order`: k29) or grows (`flex-grow`: laid out on their own `flex: 1` rows were 0 tall: k17)
        // are no column of blocks either.
        for (k, kind) in rowKinds(styles).enumerated() {
            let row = NNStyleResolver.compute(styles.rules(tag: kind.tag, className: kind.className, parentClassName: container?.className ?? ""), inline: kind.inline,
                                              table: styles, env: env, parent: s, layoutParentDisplay: s.display)
            if let position = row[.position].keyword, position == "absolute" || position == "fixed" || position == "sticky" { return false }
            guard tableRows ? row.display == "table-row" || k > 0 && row.display == "none" : !row.display.hasPrefix("inline") && row.display != "contents" && (k > 0 || row.display != "none") else { return false }
            if flex ? (row[.order].number ?? 0) != 0 || (row[.flexGrow].number ?? 0) != 0 : !tableRows && (row[.float].keyword ?? "none") != "none" { return false }
        }
        return true
    }

    /// The rows' kinds, the first row's first (`fits`): tag and classes, and a row's own style attribute when it sets
    /// `display`, `position`, `float`, `order` or `flex-grow` (`Self.rowProps`). Element rows: found again after their children change.
    private func rowKinds(_ styles: NNStyleTable) -> [(tag: String, className: String, inline: [NNDecl])] {
        if let kinds = cachedKinds, source.serverRowCount != nil || container?.listRows.first.map({ $0.rowElement.tag == kinds.first?.tag && $0.rowElement.className == kinds.first?.className }) ?? true {
            return kinds
        }
        var kinds: [(tag: String, className: String, inline: [NNDecl])] = [], seen = Set<String>()
        func add(_ tag: String, _ className: String, _ inline: [NNDecl]) {
            let own = inline.filter { Self.rowProps.contains($0.prop) }
            let key = own.isEmpty ? tag + "\u{0}" + className : tag + "\u{0}" + className + "\u{0}" + own.map { "\($0.prop)=\($0.value)" }.joined(separator: ";")
            if seen.insert(key).inserted { kinds.append((tag, className, own.isEmpty && !kinds.isEmpty ? [] : inline)) }
        }
        func decls(_ node: NNNode) -> [NNDecl] {
            guard let style = Self.rowStyle(node), kinds.isEmpty || Self.rowStyleKeys.contains(where: { style[$0] != nil }) else { return [] }
            return NNInlineStyle.decls(style.compactMapValues(\.json), fonts: styles.fonts, rem: styles.rem)
        }
        switch source {
        case .nodes(let nodes): for node in nodes { let key = Self.rowKey(node); add(key.tag, key.className, decls(node)) }
        case .lazy(let rows): // (not parsed: their keys; the first row's style attribute)
            if let first = firstServerRow { let key = Self.rowKey(first); add(key.tag, key.className, decls(first)) }
            for key in rows.distinctKeys { add(key.tag, key.className, []) }
        case .elements: for row in container?.listRows ?? [] { let e = row.rowElement; add(e.tag, e.className, e.inlineDecls) }
        }
        cachedKinds = kinds // (element rows: until their children change, or the first row's classes)
        return kinds
    }
    private var cachedKinds: [(tag: String, className: String, inline: [NNDecl])]?
    /// What a row's own style attribute may set that decides `fits` (and its React keys).
    private static let rowProps: Set<NNProp> = [.display, .position, .float, .order, .flexGrow]
    private static let rowStyleKeys = ["display", "position", "float", "order", "flexGrow", "flex"]

    /// Checked on every flush: parsed once.
    private lazy var firstServerRow: NNNode? = {
        switch source {
        case .nodes(let nodes): return nodes.first
        case .lazy(let rows): return rows.count > 0 ? rows.row(0) : nil
        case .elements: return nil
        }
    }()

    /// A server row as its first element would be, under the container and not in it, for its rules' selectors: its
    /// tag, classes, attributes and ancestors (built rows come later: sibling relations see none, `:has` no children).
    private static func probe(_ node: NNNode, _ tag: String, in container: NNElement) -> NNElement {
        let props: NNObject
        switch node {
        case .element(_, _, let p, _), .client(_, _, let p, _): props = p
        default: props = [:]
        }
        let row = NNElement(id: 0, tag: tag, props: props, text: nil)
        row.parent = container
        return row
    }

    /// Tag (as the renderer builds it) and classes of a row node.
    private static func rowKey(_ node: NNNode) -> (tag: String, className: String) {
        switch node {
        case .element(let tag, _, let props, _): return (tag, props["className"]?.string ?? "")
        case .client(let ref, _, let props, _):
            return (ref.builtin == "next/link" ? "a" : ref.builtin == "next/image" ? "img" : ref.builtin == NNLucideIcon.builtin ? "svg" : ref.id, props["className"]?.string ?? "")
        default: return ("", "")
        }
    }

    private static func rowStyle(_ node: NNNode) -> NNObject? {
        switch node {
        case .element(_, _, let props, _), .client(_, _, let props, _): return props["style"]?.object
        default: return nil
        }
    }

    /// Safe to recreate on demand. Fields, options and disclosures need persistent elements even without JS.
    private static func isStatic(_ node: NNNode) -> Bool {
        switch node {
        case .text: return true
        case .element(let tag, _, let props, let children):
            if NNLazyRows.persistentTags.contains(tag) { return false }
            // Comments, attributes and code samples can also contain a literal "<input".
            if let html = props["dangerouslySetInnerHTML"]?.object?["__html"]?.string, NNLazyRows.possiblePersistentTag(html) {
                return NNHTMLFragment.parse(html).allSatisfy(isStatic)
            }
            return children.allSatisfy(isStatic)
        case .client(let ref, _, _, let children): return ref.builtin != nil && children.allSatisfy(isStatic)
        default: return false
        }
    }

    /// A scroll box (`overflow-y: auto | scroll`) whose rows can be a list: at least `scrollThreshold` of them, every one's
    /// height its own style's (`extent(of:)`), the ones laid out so far where those heights put them. Then the rows' places
    /// and the scroll height are known exactly with no row built, so the box can hold boxes and views for the rows near its
    /// scrollport only: an infinite list's next page of 20 rows was 100 boxes, 40 laid-out texts and 100 views in one frame
    /// of the fling that loads it. Rows as high as their content (a chat's bubbles) are
    /// not: their box lays all of them out. Called in the flush, once the rows are styled (those in `restyled` are laid out
    /// by it). Returns each row's extent.
    static func scrollRows(_ el: NNElement, in document: NNDocument) -> [ObjectIdentifier: Double]? {
        let rows = el.children
        guard rows.count >= scrollThreshold, let box = el.box, box.kind == .container, box.sizeContainment.isEmpty,
              box.view.contentHost is NNOverflowScrollView, box.view.carousel == nil,
              box.view.contentExtent.width <= box.layoutFrame.width + 0.5, box.view.contentLeftOverflow == 0 else { return nil }
        let laid = rows.filter { $0.box != nil }
        guard laid.count >= scrollThreshold / 2, laid.count == box.items.count, zip(laid, box.items).allSatisfy({ $0.box === $1 }),
              // rows appended (before an infinite list's sentinel): rows above keep the box as it is, whose scroll anchoring
              // reads its children's boxes
              let added = rows.firstIndex(where: { $0.box == nil }), rows[added...].count(where: { $0.box != nil }) <= 2,
              let extents = extents(of: rows, in: document) else { return nil }
        let content = contentBox(box)
        var y = content.minY
        for (row, item) in zip(laid, box.items) {
            let f = item.layoutFrame, h = CGFloat(extents[ObjectIdentifier(row)] ?? 0)
            guard !f.isNull else { return nil }
            if !document.restyled.contains(ObjectIdentifier(row)) {
                guard abs(f.minY - y) < 0.5, abs(f.height - h) < 0.5, abs(f.minX - content.minX) < 0.02, abs(f.width - content.width) < 0.5 else { return nil }
            }
            y = f.maxY
        }
        return extents
    }
    static let scrollThreshold = 24

    /// `scrollsItself`, in the flush, once the rows are styled: every row's extent follows from its style (false: not a
    /// list any more). New extents place the rows again.
    func rowsDefinite(in document: NNDocument) -> Bool {
        defer { touched = [] }
        if mismatched { return false }
        for row in touched {
            guard let extent = Self.extent(of: row, in: document) else { return false }
            if known.updateValue(Edge(extent: extent), forKey: ObjectIdentifier(row))?.extent != extent { needsReindex = true }
        }
        guard rowsChanged else { return true }
        rowsChanged = false
        return container?.children.allSatisfy { !$0.isText && known[ObjectIdentifier($0)] != nil } ?? false
    }

    /// The flush's style walk visits `row`: of a scroll box's, not one that is not built and has nothing to restyle (an
    /// infinite list's every commit walked every row it ever loaded).
    func restyles(_ row: NNElement, force: Bool, in document: NNDocument) -> Bool {
        guard scrollsItself, !row.isText else { return true }
        func clean(_ e: NNElement) -> Bool { e.isText || !e.styleDirty && e.children.allSatisfy(clean) }
        guard !force, document.styles.descendantClasses.isEmpty || row.ancestorClasses == container?.childAncestorClasses, clean(row) else {
            touched.append(row)
            return true
        }
        return row.box != nil
    }

    private static func extents(of rows: [NNElement], in document: NNDocument) -> [ObjectIdentifier: Double]? {
        var out: [ObjectIdentifier: Double] = [:]
        out.reserveCapacity(rows.count)
        for row in rows {
            guard let extent = extent(of: row, in: document) else { return nil }
            out[ObjectIdentifier(row)] = extent
        }
        return out
    }

    /// The height of a block container's child that its own style alone gives it: a block-level box in flow, as wide as the
    /// container, with a height in px and no margins, and nothing in it that needs its boxes. nil: its layout decides.
    private static func extent(of row: NNElement, in document: NNDocument) -> Double? {
        guard !row.isText, !NNElement.wrapperTags.contains(row.tag), let s = row.style else { return nil }
        if s.display == "none" { return 0 }
        func px(_ p: NNProp) -> Double? { s[p].number }
        guard ["block", "flex", "grid", "flow-root"].contains(s.display), (s[.position].keyword ?? "static") == "static",
              NNTransform.isIdentity(s),
              row.flowChildren.isEmpty || (!s.overflowVisible(.overflowX) && !s.overflowVisible(.overflowY)),
              (s[.float].keyword ?? "none") == "none", var h = px(.height),
              [.marginTop, .marginBottom, .marginLeft, .marginRight].allSatisfy({ px($0) == 0 }) else { return nil }
        let border = s[.boxSizing].keyword == "border-box"
        guard s[.width].keyword == "auto" || s[.width] == .percent(100) && border, s[.minWidth].keyword == "auto" || px(.minWidth) == 0,
              s[.maxWidth].keyword == "none" else { return nil }
        let edges = [px(.paddingTop), px(.paddingBottom), px(.borderTopWidth), px(.borderBottomWidth)]
        guard !edges.contains(nil) else { return nil }
        if s[.maxHeight].keyword != "none" { guard let max = px(.maxHeight) else { return nil }; h = min(h, max) }
        if s[.minHeight].keyword != "auto" { guard let min = px(.minHeight) else { return nil }; h = max(h, min) }
        let inset = edges.reduce(0) { $0 + $1! }
        // Yoga rounds cumulative edges in a normal column but rounds each
        // independent row in a window. Only whole device pixels agree.
        let extent = border ? max(h, inset) : h + inset
        let pixels = extent * Double(NNYoga.scale)
        guard pixels == pixels.rounded(), !needsBoxes(row, s, contained: false, document) else { return nil }
        return extent
    }

    /// Something in `e` is more than the list could build again: placed against a box outside the row (fixed, or absolute
    /// with no containing block in it), a CSS animation (it would run again), a control, a video, a web island.
    private static func needsBoxes(_ e: NNElement, _ s: NNComputedStyle, contained: Bool, _ document: NNDocument) -> Bool {
        if s[.position].keyword == "fixed" || s[.position].keyword == "absolute" && !contained || s[.animationName] != .list([.keyword("none")])
            || document.hostedView(for: e) != nil || document.media(for: e) != nil { return true }
        let block = contained || NNStacking.isContainingBlock(s)
        return e.children.contains { c in
            guard !c.isText, let cs = c.style, cs.display != "none" else { return false }
            return needsBoxes(c, cs, contained: block, document)
        }
    }

    // MARK: - Layout

    func fitTableRows(to height: CGFloat) { index.tableRowsHeight = Double(height) }
    var naturalRowsHeight: CGFloat { CGFloat(index.naturalRowsHeight) }
    var tableHeight: CGFloat { CGFloat(index.total) }

    /// The container's content size for Yoga: every row's extent, measured or estimated.
    /// `exact`: `width` is the list's width; else (a flex item's base size, a shrink-to-fit box's content) the list is
    /// as wide as its widest built row's max-content, up to `width`, as CSS sizes a block by its content: the rows that
    /// are not built are not measured (a list is as wide as its rows near the viewport). Before any row is built it
    /// takes the width, and the document lays out once more when the rows are there (`finish`).
    func size(forWidth width: CGFloat, exact: Bool = true) -> CGSize {
        reindexIfNeeded()
        reportedTotal = index.naturalTotal
        let available = width.isFinite && width < 1e9 ? width : nil
        guard !exact else { return CGSize(width: available ?? content.width, height: CGFloat(reportedTotal)) }
        guard let fit = rowsMaxContent() else {
            fitPending = true
            // no width given (a row item's flex base size is its max-content width, Flexbox §9.2.3 E): the viewport's
            // until its rows are there, so they get built (a list 0 px wide builds none and stays 0 px)
            let stand = content.width > 0 ? content.width : CGFloat(document?.env.width ?? 0)
            return CGSize(width: available ?? stand, height: CGFloat(reportedTotal))
        }
        return CGSize(width: min(fit, available ?? fit), height: CGFloat(reportedTotal))
    }

    /// Measured by its content before any row was built (`size(forWidth:exact:)`).
    private var fitPending = false

    /// The widest built row's max-content width (nil when none is built): each row laid out at an undefined width, then
    /// set back to the content width (it is laid out there again when ensured).
    private func rowsMaxContent() -> CGFloat? {
        var widest: CGFloat?
        for row in rows.values where row.box != nil {
            YGNodeStyleSetWidthAuto(row.host)
            YGNodeCalculateLayout(row.host, .nan, .nan, .LTR)
            widest = max(widest ?? 0, CGFloat(YGNodeLayoutGetWidth(row.host)))
            row.setWidth(content.width)
        }
        return widest
    }

    /// Brings styles and boxes of the built rows up to date (part of the document's flush).
    func syncRows() {
        guard let document, let container, let s = container.style else { return }
        reindexIfNeeded()
        let isFlex = s.display.hasSuffix("flex")
        index.gap = rowLayout?.rowGap ?? (isFlex ? s[.rowGap].number ?? 0 : 0)
        if !scrollsItself, (rowLayout == nil && !isFlex) != collapses { // (`md:flex`: the rows' places are measured again)
            collapses.toggle()
            remeasure()
        }
        let align = isFlex ? NNYoga.align(s[.alignItems].keyword, normal: .stretch) : .stretch
        if align != alignItems {
            alignItems = align
            for row in rows.values { YGNodeStyleSetAlignItems(row.host, align) }
        }
        for row in rows.values {
            guard let element = row.element else { continue }
            let mark = document.inlineBlockCount
            row.attach(document.syncRow(element, in: container, force: false))
            // the inline-blocks synced again are aligned with the row's own layout (ensure), not the page's (which
            // does not lay the row out); once each until then
            for box in document.takeInlineBlocks(from: mark) where !row.inlineBlocks.contains(where: { $0 === box }) {
                row.inlineBlocks.append(box)
            }
        }
    }

    /// Builds the rows that intersect `visible` (document coordinates), then, for up to `budget` seconds, the rows
    /// up to a screen ahead in the scroll `direction` and half a screen behind; frees rows further out and positions
    /// the rest.
    func update(visible: CGRect, direction: Int, budget: CFTimeInterval) -> Update {
        guard let document, let container, let box = container.box, box.kind == .virtual else { return Update() }
        reindexIfNeeded()
        updateContentBox(box)
        var result = Update()
        defer {
            if adoptsBoxes { // the rows this update did not build let their boxes go: a box out of the tree has no place
                adoptsBoxes = false
                for (i, row) in items.enumerated() where rows[i] == nil { Self.dropBoxes(row) }
            }
        }
        let (visible, scroller) = clip(visible, box: box, in: document.view)
        guard content.width > 0, index.count > 0, !visible.isNull else {
            for i in rows.keys where !stays(i) { recycle(i) }
            return finish(box, result)
        }
        let screen = Double(visible.height)
        let top = rowsView(box).convert(CGPoint(x: 0, y: content.minY), to: document.view).y
        var lo = Double(visible.minY - top)
        if scrollsItself, let scroller, lo > 0.5, let i = topRow.flatMap({ positions[ObjectIdentifier($0)] }), index.offset(i) != topRowOffset,
           !scroller.isTracking, container.style?[.overflowAnchor].keyword != "none" {
            let moved = CGFloat(index.offset(i) - topRowOffset)
            scroller.contentSize.height = max(scroller.contentSize.height, box.view.contentExtent.height, scroller.contentOffset.y + moved + scroller.bounds.height)
            let from = scroller.contentOffset.y
            scroller.contentOffset.y = max(from + moved, 0)
            lo += Double(scroller.contentOffset.y - from)
        }
        let hi = lo + screen
        if lo != lastTop || hi != lastBottom {
            let server = buildsChildren && rowLayout == nil
            // Start idle. Reporting the safe-area inset after the initial layout
            // can change the visible rect without moving the page from its origin.
            let page = document.view.superview as? UIScrollView
            let atOrigin = scroller == nil && visible.minY == -(page?.adjustedContentInset.top ?? 0)
            compact = server && (lastTop.isNaN || (compact && atOrigin))
            lastTop = lo
            lastBottom = hi
            movedAt = CACurrentMediaTime()
            if server, !compact { scheduleIdleCheck(after: Self.idleDelay) }
        }
        defer {
            topRow = scrollsItself && lo > 0.5 ? items[index.row(at: max(lo, 0))] : nil
            topRowOffset = topRow == nil ? 0 : index.offset(index.row(at: max(lo, 0)))
        }
        // The row at the top of the screen (`count` when the list ends above it): rows above it changing height move
        // what is on screen, so the scroll position follows them.
        let anchor = lo < index.total ? index.row(at: max(lo, 0)) : index.count, anchorTop = index.offset(anchor)
        var shift: Double { index.offset(anchor) - anchorTop }
        anchorRow = anchor

        var below = anchor, above = anchor - 1
        while below < index.count, index.offset(below) < hi { ensure(below); below += 1 }
        if scrollsItself { ensure(index.count - 1) } // (its content may overflow: `contentHeight`)

        // A server column entirely outside the viewport has no visible row
        // to buffer. Keep its deferred Flight rows unbuilt until approached.
        let spare = buildsChildren && (hi <= 0 || lo >= index.total) ? 0 : 2
        let margin = max(0, anchor - spare)..<min(index.count, below + spare)
        let deadline = CACurrentMediaTime() + budget
        let (down, up) = direction >= 0 ? (screen, screen / 2) : (screen / 2, screen)
        func fillBelow() {
            while below < index.count, compact ? margin.contains(below) : index.offset(below) < hi + shift + down {
                guard rows[below] != nil || CACurrentMediaTime() < deadline else { result.complete = false; return }
                ensure(below)
                below += 1
            }
        }
        func fillAbove() {
            while above >= 0, compact ? margin.contains(above) : index.offset(above + 1) > lo + shift - up {
                guard rows[above] != nil || CACurrentMediaTime() < deadline else { result.complete = false; return }
                ensure(above)
                above -= 1
            }
        }
        if direction >= 0 { fillBelow(); fillAbove() } else { fillAbove(); fillBelow() }

        let keep = (lo + shift - up - screen / 2)...(hi + shift + down + screen / 2)
        self.keep = compact ? index.offset(margin.lowerBound)...index.offset(margin.upperBound) : keep
        for i in rows.keys {
            let near = compact ? margin.contains(i) : keep.overlaps(index.offset(i)...(index.offset(i) + index.extent(i)))
            if !near && !stays(i) { recycle(i) }
        }
        place(Array(rows.keys), in: box)
        if let scroller, shift != 0 { scroller.contentOffset.y += CGFloat(shift) } else { result.shift = shift }
        return finish(box, result)
    }

    /// The rows' views in the list, at their places.
    private func place(_ built: [Int], in box: NNBox) {
        let host = box.view.contentView // the box's own view, or its clip view (overflow: hidden)
        var added = false
        for i in built {
            guard let row = rows[i], let rowBox = row.box else { continue }
            if rowBox.view.superview !== host { host.addSubview(rowBox.view); added = true }
            // a row laid out at the same place since it was last measured keeps its frames: scrolling only moves the
            // scroll view, so this loop runs on every scroll callback and must not walk the rows' boxes
            let origin = CGPoint(x: content.minX, y: content.minY + CGFloat(index.offset(i))), extent = index.extent(i)
            guard row.placed != origin || row.placedExtent != extent else { continue }
            row.placed = origin
            row.placedExtent = extent
            if let rowLayout {
                rowLayout.place(rowBox, at: origin, extent: extent)
            } else {
                row.bottom = rowBox.overflowBottom(rowBox.applyLayout(origin: origin))
                overflowDirty = true
            }
        }
        if added { box.view.arrangeDecorations() } // an outline stays above the rows
    }

    // MARK: - On demand: JS asks where a row is

    /// The row at the top of the visible part at the last update (`count`: the list ends above it).
    private var anchorRow = 0
    /// Every row above this one is measured (rows from here on are checked: `measurePrefix`).
    private var measuredPrefix = 0
    /// Rows built because JS asked for them (`reveal`), the latest last: they stay built until the run loop turns (the
    /// script's next reads), at most `holdLimit` of them.
    private var held: [Int] = []
    /// One JS call measures at most this many rows not measured yet (`measurePrefix`; an observer's band builds at most as
    /// many): a scroll far down a long list costs a bounded time, the rows past them keep their estimate (a later call
    /// goes on from there). Rows a script reads one by one are measured as it goes.
    static let revealLimit = 128
    /// Rows `reveal` holds built at once: a script that reads every row in one task frees them as it goes.
    static let holdLimit = 32
    private var lastTop = Double.nan, lastBottom = Double.nan
    private var movedAt: CFTimeInterval = 0
    private var compact = false

    private static let idleDelay: CFTimeInterval = 0.25
    private var idleScheduled = false

    // Server columns may never receive another React commit or scroll callback.
    // Keep one check pending through a glide and recheck the last movement
    // before returning all but two neighbours on each side to the row pool.
    private func scheduleIdleCheck(after delay: CFTimeInterval) {
        guard !idleScheduled else { return }
        idleScheduled = true
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self else { return }
            idleScheduled = false
            guard let document, document.virtual.lists.contains(where: { $0 === self }), rowLayout == nil else { return }
            let remaining = Self.idleDelay - (CACurrentMediaTime() - movedAt)
            if remaining > 0 { scheduleIdleCheck(after: remaining); return }
            // A stalled frame or a paused drag is not the end of a scroll.
            var ancestor = container?.box?.view.superview
            while let view = ancestor {
                if let scroll = view as? UIScrollView, scroll.isTracking || scroll.isDragging || scroll.isDecelerating {
                    scheduleIdleCheck(after: Self.idleDelay)
                    return
                }
                ancestor = view.superview
            }
            compact = true
            document.scheduleVirtualFill()
        }
    }

    // Live React columns need only two spare rows on each side while stationary.
    // Movement immediately restores directional prefetch, as on Android.
    func noteLiveFrame(now: CFTimeInterval = CACurrentMediaTime()) {
        if case .elements = source, rowLayout == nil, now - movedAt > Self.idleDelay { compact = true }
    }

    /// The part of the list the last update keeps rows built in (its content coordinates): a row let go of here stays.
    private var keep: ClosedRange<Double>?

    /// Margins between rows (`collapses`): how much of row `i`'s bottom margin and the next row's top margin is one
    /// (positive ones collapse to the largest, negative ones to the most negative: NNIntrinsic.collapseMargins). A next
    /// row never measured is taken to have row `i`'s own top margin (rows of one kind).
    private func overlap(_ i: Int) -> Double {
        guard collapses, i + 1 < index.count, let e = edges[i] else { return 0 }
        let next = edges[i + 1]?.top ?? e.top
        return Double(e.bottom.value + next.value - e.bottom.joined(next).value)
    }

    /// Row `i` stays built for the script's next reads; the earliest held row past `holdLimit` is freed unless the
    /// window keeps it.
    private func hold(_ i: Int) {
        held.removeAll { $0 == i }
        held.append(i)
        guard held.count > Self.holdLimit else { return }
        let k = held.removeFirst()
        if rows[k] != nil, !(keep?.overlaps(index.offset(k)...(index.offset(k) + index.extent(k))) ?? false) { recycle(k) }
    }

    /// Row `row`'s number among the rows (an element list's row, or a server list's built row).
    func index(of row: NNElement) -> Int? {
        reindexIfNeeded()
        return positions[ObjectIdentifier(row)]
    }

    /// The server row whose element (or one inside it) has `id`, built or not: a fragment navigation to it, a script's
    /// getElementById. Parsed rows: from their ids, gathered once; unparsed ones (`parse`) parsed one by one.
    func serverRow(withID id: String, parse: Bool = true) -> Int? {
        func has(_ node: NNNode) -> Bool {
            switch node {
            case .element(_, _, let props, let children), .client(_, _, let props, let children):
                return props["id"]?.string == id || children.contains(where: has)
            default: return false
            }
        }
        switch source {
        case .nodes(let nodes):
            if serverIDs == nil {
                var ids: [String: Int] = [:]
                func collect(_ node: NNNode, _ i: Int) {
                    switch node {
                    case .element(_, _, let props, let children), .client(_, _, let props, let children):
                        if let id = props["id"]?.string, ids[id] == nil { ids[id] = i }
                        children.forEach { collect($0, i) }
                    default: break
                    }
                }
                for (i, node) in nodes.enumerated() { collect(node, i) }
                serverIDs = ids
            }
            return serverIDs?[id]
        case .lazy(let rows): return parse ? (0..<rows.count).first { rows.row($0).map(has) ?? false } : nil
        case .elements: return nil
        }
    }
    private var serverIDs: [String: Int]?

    /// Only inspected by Tab. A deferred server row has no element until it is visible. Remember
    /// possible stops by position without keeping the Flight node, its props or a view alive.
    private final class TabIndex {
        var unknown, ordinary: IndexSet
        private var priorities = IndexSet()
        private var positive: [Int: IndexSet] = [:]
        init(_ count: Int) {
            unknown = IndexSet(integersIn: 0..<count)
            ordinary = unknown
        }

        func read(_ i: Int, in list: NNVirtualList) {
            guard unknown.remove(i) != nil else { return }
            var normal = false
            func visit(_ node: NNNode) {
                switch node {
                case .element(_, _, let props, let children), .client(_, _, let props, let children):
                    if props["inert"].map({ $0.bool != false }) == true || props["hidden"]?.bool == true { return }
                    let priority = NNCounters.htmlInteger(props["tabIndex"])
                    let tag = NNVirtualList.rowKey(node).tag
                    // This is a conservative filter. The styled, mounted row decides actual eligibility.
                    let candidate: Bool
                    switch tag {
                    case "button": candidate = props["disabled"]?.bool != true
                    case "a", "area": candidate = props["href"] != nil || priority != nil
                    case "summary", "input", "select", "textarea": candidate = true
                    default: candidate = priority != nil || props["contentEditable"].map { $0.bool ?? ($0.string != "false") } == true
                    }
                    if candidate, (priority ?? 0) >= 0 {
                        if let priority, priority > 0 {
                            priorities.insert(priority)
                            positive[priority, default: IndexSet()].insert(i)
                        } else { normal = true }
                    }
                    children.forEach(visit)
                default: break
                }
            }
            switch list.source {
            case .nodes(let nodes): visit(nodes[i])
            case .lazy(let rows): if let node = rows.row(i) { visit(node) }
            case .elements: break
            }
            if !normal { ordinary.remove(i) }
        }

        /// The row is the tie breaker for equal tabindex values. Keep both sets ordered
        /// as the rows are read, so later key presses never sort the entire list.
        func next(after cursor: (Int, Int)?, forward: Bool) -> (Int, Int)? {
            let priority: Int?
            if let (p, last) = cursor {
                if let rows = positive[p] {
                    let row = forward ? (last < 0 ? rows.first : rows.integerGreaterThan(last))
                                      : (last <= 0 ? nil : rows.integerLessThan(last))
                    if let row { return (p, row) }
                }
                priority = forward ? priorities.integerGreaterThan(p) : priorities.integerLessThan(p)
            } else {
                priority = forward ? priorities.first : priorities.last
            }
            guard let p = priority, let rows = positive[p], let row = forward ? rows.first : rows.last else { return nil }
            return (p, row)
        }
    }

    private var tabIndex: TabIndex?

    /// One directional lookup. Normally only the adjacent row needs reading. A move into the
    /// positive tabindex order can instead depend on every row. Yield between slices in either case.
    final class TabSearch {
        let list: NNVirtualList
        private let index: TabIndex
        private let forward: Bool, count: Int, boundary: Int
        private let priority: Int?
        private var position: Int
        private var ordinaryDone = false, wrappedOnce = false
        private let origin: (Int, Int)?
        private var cursor: (Int, Int)?
        private var wrappedPriority = false
        private var found: [Int] = []

        init(_ list: NNVirtualList, from: Int?, forward: Bool, priority: Int?, after: Bool) {
            self.list = list
            self.forward = forward
            self.priority = priority
            let n = list.rowCount
            count = n
            boundary = from ?? (after ? -1 : n)
            origin = priority.flatMap { $0 > 0 ? ($0, from ?? (after ? -1 : n)) : nil }
            cursor = origin
            position = (priority ?? 0) > 0 ? (forward ? 0 : n - 1) : from.map { $0 + (forward ? 1 : -1) } ?? (forward ? 0 : n - 1)
            index = list.tabIndex ?? TabIndex(n)
            list.tabIndex = index
        }

        private func matches(_ i: Int, _ priority: Int, in document: NNDocument) -> Bool {
            guard let container = list.container else { return false }
            func accepts(_ row: NNElement) -> Bool {
                guard NNFocus.order(document, scope: row).contains(where: { (NNFocus.tabIndex($0) ?? 0) == priority }) else { return false }
                found.append(i)
                return true
            }
            if let row = list.element(at: i) { return accepts(row) }
            // Resolve real selectors (including :nth-child) without creating views or
            // changing scroll geometry for every hidden candidate. Only mount the winners.
            let updating = document.virtual.updating
            document.virtual.updating = true
            defer { document.virtual.updating = updating }
            guard let row = list.makeElement(i) else { return false }
            list.positions[ObjectIdentifier(row)] = i
            defer {
                list.positions[ObjectIdentifier(row)] = nil
                document.remove(row)
            }
            document.resolveRowStyles(row, in: container, force: true)
            return accepts(row)
        }

        func advance(in document: NNDocument, until deadline: CFTimeInterval) -> Bool {
            while !ordinaryDone {
                let i = position < 0 || position >= count ? nil : forward ? index.ordinary.integerGreaterThanOrEqualTo(position) : index.ordinary.integerLessThanOrEqualTo(position)
                guard let i, !wrappedOnce || (forward ? i < boundary : i > boundary) else {
                    if priority == 0 && (0..<count).contains(boundary) && !wrappedOnce {
                        wrappedOnce = true
                        position = forward ? 0 : count - 1
                        if position != boundary { continue }
                    }
                    ordinaryDone = true
                    break
                }
                position = i + (forward ? 1 : -1)
                index.read(i, in: list)
                if index.ordinary.contains(i), matches(i, 0, in: document) { ordinaryDone = true }
                if CACurrentMediaTime() >= deadline { return false }
            }
            // Even a positive-only list must displace its scroller's fallback stop.
            if priority == nil && (!found.isEmpty || (0..<count).contains(boundary)) { return true }
            while let i = index.unknown.first {
                index.read(i, in: list)
                if CACurrentMediaTime() >= deadline { return false }
            }
            while true {
                guard let stop = index.next(after: cursor, forward: forward) else {
                    guard origin != nil, !wrappedPriority else { return true }
                    wrappedPriority = true
                    cursor = nil
                    continue
                }
                if wrappedPriority, let origin, forward ? stop >= origin : stop <= origin { return true }
                cursor = stop
                if matches(stop.1, stop.0, in: document) { return true }
                if CACurrentMediaTime() >= deadline { return false }
            }
        }

        /// Mount the winners only after all searches finish. A fill can recycle rows between slices.
        func prepare(in document: NNDocument) {
            for i in found where list.element(at: i) == nil { _ = document.tabRow(i, in: list) }
        }
    }

    /// The built row `i`'s element.
    func element(at i: Int) -> NNElement? { rows[i]?.element }

    /// JS asked for row `i`'s geometry or scrolls to it (NNDocument.buildRow(around:)): every row above it is measured,
    /// so its place is the one a browser gives (every row laid out, whatever their heights), and it is built and placed.
    /// Plain scrolling never comes here. Returns what the document lays out with (`measuring`).
    /// Focus needs only the target row at its current position. It does not read an absolute offset.
    func reveal(_ i: Int, measurePrefix: Bool = true) -> Update {
        measuring {
            if measurePrefix { self.measurePrefix { $0 < i } }
            ensure(i)
            hold(i)
        }
    }

    /// JS scrolls to `y` (the list's content coordinates, the far edge of the scrollport): every row above it is measured,
    /// so the rows shown there are the ones a browser shows.
    func reveal(offset y: Double) -> Update { measuring { measurePrefix { index.offset($0) < y } } }

    /// An IntersectionObserver whose root reaches past the screen (its rootMargin) checks `lo..<hi` (the list's content
    /// coordinates): the rows there are built, as the ones on screen are.
    func reveal(band lo: Double, _ hi: Double) -> Update {
        reindexIfNeeded() // (an observer checks on every scroll: a band that is built already costs no layout)
        var k = index.row(at: max(lo, 0)), built = true
        while built, k < index.count, index.offset(k) < hi { built = rows[k] != nil; k += 1 }
        if built { return Update() }
        return measuring {
            var k = index.row(at: max(lo, 0)), budget = Self.revealLimit
            while k < index.count, index.offset(k) < hi, budget > 0 {
                if rows[k] == nil { budget -= 1 }
                ensure(k)
                if !held.contains(k) { held.append(k) } // (all of the band: at most `revealLimit`)
                k += 1
            }
        }
    }

    /// Runs `body`, which builds and measures rows, then frees the rows it built that are not held, places the held ones,
    /// and returns the update: the list's height changed, and `shift`, how far rows above the ones on screen measured
    /// other than their estimate moved them (the scroll follows, as `update`'s anchoring; a list in an overflow box scrolls
    /// that box). Android: measuring (lockstep).
    private func measuring(_ body: () -> Void) -> Update {
        guard let document, let box = container?.box, box.kind == .virtual, !scrollsItself else { return Update() }
        reindexIfNeeded()
        updateContentBox(box) // (a list in a row built just now has had no update)
        guard content.width > 0 else { return Update() }
        let updating = document.virtual.updating
        document.virtual.updating = true // building rows must not schedule another flush
        defer { document.virtual.updating = updating }
        let anchor = min(anchorRow, index.count), top = index.offset(anchor)
        body()
        if !held.isEmpty, !holdScheduled {
            holdScheduled = true
            DispatchQueue.main.async { [weak self] in self?.held = []; self?.holdScheduled = false }
        }
        place(held, in: box)
        var result = finish(box, Update())
        let shift = index.offset(anchor) - top
        if shift != 0, let scroller = clip(document.virtual.visibleRect, box: box, in: document.view).1 {
            scroller.contentOffset.y += CGFloat(shift)
        } else { result.shift = shift }
        return result
    }
    private var holdScheduled = false

    /// Measures the rows from the first one not measured while `more` says so, at most `revealLimit` of them; each one
    /// built for it is freed again.
    private func measurePrefix(while more: (Int) -> Bool) {
        var budget = Self.revealLimit
        while measuredPrefix < index.count, more(measuredPrefix) {
            let k = measuredPrefix
            if !index.isMeasured(k) {
                guard budget > 0 else { return }
                budget -= 1
                let built = rows[k] != nil
                ensure(k)
                if !built, !held.contains(k) { recycle(k) }
            }
            measuredPrefix += 1
        }
    }

    /// The top of the list's rows (its content box) in `view`'s coordinates.
    func rowsTop(in view: UIView) -> CGFloat? {
        guard let box = container?.box, box.kind == .virtual else { return nil }
        return rowsView(box).convert(CGPoint(x: 0, y: content.minY), to: view).y
    }

    /// `scrollsItself`: row `element` is built (a geometry read in it), and stays.
    func show(_ element: NNElement) {
        reindexIfNeeded()
        guard scrollsItself, let document, let box = container?.box, box.kind == .virtual, content.width > 0,
              let i = positions[ObjectIdentifier(element)] else { return }
        pinned.insert(ObjectIdentifier(element))
        guard rows[i] == nil else { return }
        let updating = document.virtual.updating
        document.virtual.updating = true // building rows must not schedule another flush
        defer { document.virtual.updating = updating }
        ensure(i)
        place([i], in: box)
    }

    /// `scrollsItself`: row `i` stays built out of the window.
    private func stays(_ i: Int) -> Bool {
        if held.contains(i) { return true }
        guard scrollsItself, let element = rows[i]?.element else { return false }
        if i == index.count - 1 || pinned.contains(ObjectIdentifier(element)) { return true }
        guard Self.holdsState(element) else { return false }
        pinned.insert(ObjectIdentifier(element))
        return true
    }

    private static func holdsState(_ e: NNElement) -> Bool {
        if let box = e.box {
            if let scroll = box.view.contentHost as? UIScrollView { if scroll.contentOffset != .zero { return true } }
            else if box.view.contentHost is NNClipView, box.view.scriptOffset != .zero { return true }
        }
        return e.children.contains(where: holdsState)
    }

    private static func dropBoxes(_ e: NNElement) {
        e.box = nil
        e.children.forEach(dropBoxes)
    }

    /// The view whose coordinates the rows' places are in: a scroll box's content (moved by its offset), else the box's.
    func rowsView(_ box: NNBox) -> UIView { scrollsItself ? box.view.contentView : box.view }

    private func finish(_ box: NNBox, _ result: Update) -> Update {
        var result = result
        if fitPending, !rows.isEmpty { // sized by its content: its rows are there now
            fitPending = false
            result.heightChanged = true
            YGNodeMarkDirty(box.yoga)
        }
        // The enclosing scroller also needs the excess when the list is a Yoga leaf.
        // On a scroll within the current window the rows have kept their frames.
        if rowLayout == nil && (overflowDirty || overflow > 0 || index.naturalTotal != reportedTotal) {
            overflowDirty = false
            let bottom = rows.values.reduce(0.0) { $1.box == nil ? $0 : max($0, Double($1.bottom)) }
            let over = max(0, bottom - Double(content.minY) - index.total)
            if over != overflow { overflow = over; result.heightChanged = true }
        }
        if index.naturalTotal != reportedTotal {
            // once per change: a container of a definite height never measures the list (an absolutely positioned
            // one, a fixed height), and the document laid out four times on every flush
            reportedTotal = index.naturalTotal
            result.heightChanged = true
            YGNodeMarkDirty(box.yoga)
            rowLayout?.listResized()
        }
        return result
    }

    /// The part of `visible` (document coordinates) that the scroll views between the list and the document do not
    /// clip away (`.null` when none), and the nearest of them that scrolls vertically: a list inside an
    /// `overflow: auto` box scrolls with that box (anchoring then moves it, not the page).
    private func clip(_ visible: CGRect, box: NNBox, in documentView: UIView) -> (CGRect, UIScrollView?) {
        var rect = visible, scroller: UIScrollView?
        if scrollsItself, let sv = box.view.contentHost as? UIScrollView {
            rect = rect.intersection(box.view.convert(box.view.bounds, to: documentView))
            scroller = sv
        }
        var v = box.view.superview
        while let cur = v, cur !== documentView {
            if let sv = cur as? UIScrollView, let box = sv.superview {
                // the scroll view fills its box (its own frame follows on the next layoutSubviews)
                rect = rect.intersection(box.convert(box.bounds, to: documentView))
                if scroller == nil, sv.contentSize.height > sv.bounds.height + 0.5 { scroller = sv }
            }
            v = cur.superview
        }
        return (rect, scroller)
    }

    private static func contentBox(_ box: NNBox) -> CGRect {
        let n = box.yoga
        let inset = { (e: YGEdge) in CGFloat(YGNodeLayoutGetPadding(n, e) + YGNodeLayoutGetBorder(n, e)) }
        return box.view.bounds.inset(by: UIEdgeInsets(top: inset(.top), left: inset(.left), bottom: inset(.bottom), right: inset(.right)))
    }

    private func updateContentBox(_ box: NNBox) {
        let rect = Self.contentBox(box)
        if abs(rect.width - content.width) > 0.25 { // a new width makes every measured extent stale
            if !scrollsItself {
                measuredPrefix = 0
                index.reset(Array(repeating: nil, count: index.count))
                known = [:]
                edges = [:]
            }
            for row in rows.values { row.setWidth(rect.width) }
        }
        content = rect
    }

    // MARK: - Rows

    /// Builds row `i` (elements, styles, boxes) unless it is built.
    private func build(_ i: Int) -> Row? {
        if let existing = rows[i] { return existing }
        guard let document, let container else { return nil }
        guard let element = makeElement(i) else { index.set(i, 0); return nil }
        positions[ObjectIdentifier(element)] = i
        let signature = Self.signature(element)
        let row = pool[signature]?.popLast() ?? Row(signature: signature)
        row.adopt(element)
        rows[i] = row // before styles resolve: structural selectors ask for the row's position
        document.virtual.rowChanges &+= 1
        let mark = document.inlineBlockCount
        row.attach(document.syncRow(element, in: container, force: true))
        document.animationEnds?.returned(element)
        row.inlineBlocks = document.takeInlineBlocks(from: mark) // aligned once the row is laid out (ensure)
        row.dropUnusedBoxes()
        row.setWidth(content.width)
        YGNodeStyleSetAlignItems(row.host, alignItems)
        if intrinsicExtent == nil, let s = element.style { intrinsicExtent = Self.intrinsicExtent(s) }
        return row
    }

    /// Builds row `i` (or lays it out again when its content changed) and records its extent.
    private func ensure(_ i: Int) {
        guard let row = build(i) else { return }
        let dirty = row.box.map { rowLayout?.needsMeasure($0) ?? YGNodeIsDirty(row.host) } ?? false
        guard !row.isMeasured || dirty else { return }
        row.isMeasured = true
        row.placed = nil // laid out again: its frames follow
        var extent = 0.0
        // inline-blocks alone on their lines (a rating's inline-flex, a status badge in a cell) sit on their line boxes,
        // as in the page: the row is laid out, they are aligned, and it is measured again (after it is built, and after
        // a flush synced them again: syncRows)
        let blocks = row.inlineBlocks
        row.inlineBlocks = []
        if let box = row.box {
            if let rowLayout {
                extent = rowLayout.measure(box)
                if !blocks.isEmpty {
                    rowLayout.place(box, at: .zero, extent: extent)
                    var lines = NNIntrinsic.LineAlignment(blocks)
                    while lines.next() {
                        extent = rowLayout.measure(box)
                        if lines.more { rowLayout.place(box, at: .zero, extent: extent) } // an outer level reads the frames
                    }
                }
            } else {
                YGNodeCalculateLayout(row.host, Float(content.width), .nan, .LTR)
                if !blocks.isEmpty {
                    box.applyLayout()
                    var lines = NNIntrinsic.LineAlignment(blocks)
                    while lines.next() {
                        YGNodeCalculateLayout(row.host, Float(content.width), .nan, .LTR)
                        if lines.more { box.applyLayout() }
                    }
                }
                extent = Double(YGNodeLayoutGetHeight(row.host))
            }
            // its floats (a row is a formatting context root): placed, then the row laid out again until nothing moves, as
            // the document's float loop does outside rows (NNDocument.layout, DOM/NNFloats)
            if let document, !document.floats.isEmpty {
                for _ in 0..<6 {
                    guard document.floats.run(in: box) else { break }
                    if let rowLayout { extent = rowLayout.measure(box) } else {
                        YGNodeCalculateLayout(row.host, Float(content.width), .nan, .LTR)
                        extent = Double(YGNodeLayoutGetHeight(row.host))
                    }
                }
            }
        }
        if scrollsItself { // its style's extent (a whole pixel apart: Yoga's grid)
            if abs(extent - index.extent(i)) >= 1 / Double(NNYoga.scale), !mismatched {
                mismatched = true
                DispatchQueue.main.async { [weak document] in document?.setNeedsFlush() }
            }
            return
        }
        let edge = Edge(extent: extent, top: row.box?.collapsedTop ?? NNMargins(), bottom: row.box?.collapsedBottom ?? NNMargins())
        edges[i] = edge
        index.set(i, extent - overlap(i))
        if i > 0, let above = edges[i - 1] { index.set(i - 1, above.extent - overlap(i - 1)) } // (its overlap with this row)
        if case .elements = source, let el = row.element { known[ObjectIdentifier(el)] = edge }
        if let estimate = intrinsicExtent { index.estimate = estimate } else if index.measuredCount > 0 {
            index.estimate = index.measuredSum / Double(index.measuredCount)
        }
    }

    private func makeElement(_ i: Int) -> NNElement? {
        let node: NNNode
        switch source {
        case .nodes(let nodes): node = nodes[i]
        case .lazy(let rows):
            guard let row = rows.row(i) else { return nil }
            node = row
        case .elements: return items[i]
        }
        guard let container else { return nil }
        let next = rows.filter { $0.key > i }.min { $0.key < $1.key }?.value.element
        return document?.buildRow(node, into: container, before: next)
    }

    /// Takes row `i` off screen; its boxes go to the pool unless they host native views.
    private func recycle(_ i: Int) {
        // Detaching a focused field resigns first responder. Blur clears these states and schedules a flush.
        if document?.focusedElement != nil, let el = rows[i]?.element, el.state.contains(.focus) || el.state.contains(.focusWithin) { return }
        guard let row = rows.removeValue(forKey: i) else { return }
        document?.virtual.rowChanges &+= 1
        row.release()
        if source.serverRowCount != nil, let element = row.element {
            positions[ObjectIdentifier(element)] = nil
            document?.remove(element)
        }
        row.element = nil
        guard !row.hostsNativeViews, pool[row.signature, default: []].count < Self.poolSize else { return }
        pool[row.signature, default: []].append(row)
    }

    private func reindexIfNeeded() {
        guard needsReindex else { return }
        needsReindex = false
        if case .elements = source {
            ordinals = nil
            items = items(of: container)
            positions = Dictionary(uniqueKeysWithValues: items.enumerated().map { (ObjectIdentifier($1), $0) })
            hasWrapperRows = items.contains { NNElement.wrapperTags.contains($0.tag) }
            known = known.filter { positions[$0.key] != nil }
            pinned = pinned.filter { positions[$0] != nil }
            edges = [:]
            for (i, item) in items.enumerated() { edges[i] = known[ObjectIdentifier(item)] }
            index.reset(items.indices.map { i in edges[i].map { $0.extent - overlap(i) } })
            measuredPrefix = 0
            held = [] // (row numbers moved)
            var moved: [Int: Row] = [:]
            for row in rows.values {
                // Rows JS removed are dropped: their elements already lost their boxes (freeing the row frees its views).
                if let el = row.element, let p = positions[ObjectIdentifier(el)] { moved[p] = row }
            }
            rows = moved
        }
    }

    /// Every row as the server gave it (nil: rows JS made, `.elements`), built or not: what `dissolve` builds back, and
    /// what a web island is given when the list is in its server children (NNIslandScreen.webNodes: the built rows
    /// are only the ones near the screen). Android: NNVirtualList.kt sourceNodes (lockstep).
    var sourceNodes: [NNNode]? {
        switch source {
        case .nodes(let n): return serverChildren ?? n
        case .lazy(let rows): return rows.nodes
        case .elements: return nil
        }
    }

    /// Every row becomes an ordinary child again (the container no longer lays them out as one column).
    func dissolve() {
        for row in rows.values { if scrollsItself { row.letGo() } else { row.release() } }
        rows = [:]
        pool = [:]
        positions = [:]
        if scrollsItself { container?.box?.setVirtual(false) }
        guard let nodes = sourceNodes else { return }
        guard let container, let document else { return }
        container.children.forEach(document.remove)
        for node in nodes { _ = document.buildRow(node, into: container, before: nil) }
    }

    /// Hash of the row's tag structure: rows of the same shape can share boxes.
    private static func signature(_ el: NNElement) -> Int {
        var h = Hasher()
        func walk(_ e: NNElement) {
            h.combine(e.tag)
            h.combine(e.children.count)
            e.children.forEach(walk)
        }
        walk(el)
        return h.finalize()
    }

    /// `contain-intrinsic-size` (height) as a row extent: content height plus padding, borders and margins.
    private static func intrinsicExtent(_ s: NNComputedStyle) -> Double? {
        guard case .number(let h) = s[.containIntrinsicHeight] else { return nil }
        let props: [NNProp] = [.paddingTop, .paddingBottom, .borderTopWidth, .borderBottomWidth, .marginTop, .marginBottom]
        return h + props.reduce(0) { $0 + (s[$1].number ?? 0) }
    }
}

/// A built (or pooled) row: its element, the boxes of its subtree, and the Yoga root it is laid out in, which stands
/// in for the container (a column exactly the content width).
private final class Row {
    let signature: Int
    let host: YGNodeRef = YGNodeNewWithConfig(NNYoga.config)
    var element: NNElement?
    /// The row element's box.
    private(set) var box: NNBox?
    /// While pooled: the boxes of the last subtree, in element pre-order.
    private var boxes: [NNBox?] = []
    var isMeasured = false {
        didSet { if !isMeasured { placed = nil } }
    }
    /// Where the row's frames were last applied (nil: not since its last layout).
    var placed: CGPoint?
    var placedExtent = 0.0
    /// The bottom of its box and of what overflows it, in the list's coordinates, from then.
    var bottom: CGFloat = 0
    /// Inline-blocks alone on their lines synced when the row was built, aligned by `ensure` once it is laid out.
    var inlineBlocks: [NNBox] = []

    init(signature: Int) {
        self.signature = signature
        YGNodeStyleSetFlexDirection(host, .column)
    }

    deinit { YGNodeFree(host) }

    var hostsNativeViews: Bool { boxes.contains { $0?.kind == .hosted } }

    func setWidth(_ width: CGFloat) {
        YGNodeStyleSetWidth(host, Float(width))
        isMeasured = false
    }

    /// Hands the pooled boxes to `element`'s subtree (same shape: same pre-order positions). They are restyled and
    /// their text rebuilt by the next sync.
    func adopt(_ element: NNElement) {
        self.element = element
        isMeasured = false
        inlineBlocks = []
        var i = 0
        func walk(_ e: NNElement) {
            if i < boxes.count, let b = boxes[i] {
                e.box = b
                b.owner = e
                b.placement = nil
                b.textDirty = true
                for item in b.items where item.isAnonymous { item.textDirty = true }
            }
            i += 1
            e.children.forEach(walk)
        }
        walk(element)
        boxes = []
    }

    /// The row element's (possibly new) box becomes the host's only child.
    func attach(_ new: NNBox?) {
        guard new !== box else { return }
        box?.view.removeFromSuperview()
        YGNodeRemoveAllChildren(host)
        box = new
        isMeasured = false
        guard let new else { return }
        if let owner = YGNodeGetOwner(new.yoga) { YGNodeRemoveChild(owner, new.yoga) }
        YGNodeInsertChild(host, new.yoga, 0)
    }

    /// Pooled boxes the new subtree did not use (an element now inline or hidden) are let go, so no element points
    /// at a box outside the tree.
    func dropUnusedBoxes() {
        guard let element, let root = box?.view else { return }
        func walk(_ e: NNElement) {
            if let b = e.box, !b.view.isDescendant(of: root) { e.box = nil }
            e.children.forEach(walk)
        }
        walk(element)
    }

    /// The row's box goes back to its container as it is (a scroll box that is no list any more lays its rows out again).
    func letGo() {
        YGNodeRemoveAllChildren(host)
        box?.placement = nil
        box?.needsSync = true
        box = nil
        element = nil
    }

    /// Takes the subtree's boxes back (pre-order) and the views off screen; the elements keep no boxes.
    func release() {
        boxes = []
        inlineBlocks = []
        if let element {
            func walk(_ e: NNElement) {
                boxes.append(e.box)
                e.box = nil
                e.children.forEach(walk)
            }
            walk(element)
        }
        box?.view.removeFromSuperview()
    }
}

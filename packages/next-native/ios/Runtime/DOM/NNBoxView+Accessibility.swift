// The iOS half of accessibility (SPEC §17): box views expose the document's accessibility tree (DOM/NNAccessibility)
// to VoiceOver, Switch Control, Full Keyboard Access and XCUITest. A box view is either one element (a button, a
// link, a heading, a paragraph's text…) or a container whose elements are, in document order, its children's box views
// and the pieces of its text (an inline link is an element of its own, with its line rects). Box views of fixed boxes
// are reached from their DOM parents (the fixed layer exposes nothing itself), presented overlays from their own root.
// A card (a button or link holding controls) is a container: its other content is read with its role and state and
// activates it (NNAXElement.card), and one an author named or without text of its own is an element first.
// Built when asked, kept until the document lays out again (a flush, or rows of a virtual list built or recycled): nothing
// runs while no assistive technology reads the screen.

import UIKit

/// What a box view exposes, for one layout of its document.
final class NNBoxAXCache {
    weak var document: NNDocument?
    let generation: Int
    /// The node the view is (an element) or groups (a container with a role), if any.
    let node: NNAXNode?
    let isElement: Bool
    let elements: [Any]?
    /// A table's grid, laid out when VoiceOver first asks for it (NNAccessibility.layOutGrid on its deep tree).
    var grid: NNAXGrid?
    init(generation: Int, node: NNAXNode?, isElement: Bool, elements: [Any]?) {
        self.generation = generation; self.node = node; self.isElement = isElement; self.elements = elements
    }
}

/// A table's rows and columns and where each cell element sits (UIAccessibilityContainerDataTable).
final class NNAXGrid {
    let rows: Int, cols: Int
    let cells: [(element: NNElement, role: String, row: Int, rowSpan: Int, col: Int, colSpan: Int)]
    init(_ table: NNAXNode) {
        var out: [(element: NNElement, role: String, row: Int, rowSpan: Int, col: Int, colSpan: Int)] = []
        func walk(_ n: NNAXNode) {
            if let c = n.cell, let el = n.element { out.append((el, n.role, c.row, c.rowSpan, c.col, c.colSpan)) }
            for k in n.children where !NNAccessibility.tableRoles.contains(k.role) { walk(k) }
        }
        table.children.forEach(walk)
        rows = table.grid?.rows ?? 0; cols = table.grid?.cols ?? 0; cells = out
    }
}

extension NNBoxView {
    private var ax: NNBoxAXCache {
        // A single screen read asks for many attributes of the same view. Check the cached document
        // before searching every live document. A parked subtree can detach before the next flush.
        let doc: NNDocument? = box.flatMap { b in
            guard let el = b.owner ?? b.items.lazy.compactMap(\.owner).first else { return nil }
            if let cached = axCache?.document, cached.inTree(el) { return cached }
            return NNDocument.of(el)
        }
        // per layout: a flush, or a virtual list's rows built or recycled while scrolling (a pooled row's views)
        let generation = doc.map { $0.flushes &+ $0.virtual.rowChanges } ?? -1
        if let axCache, axCache.document === doc, axCache.generation == generation { return axCache }
        let built = buildAX(doc, generation: generation)
        built.document = doc
        axCache = built
        return built
    }

    private func buildAX(_ doc: NNDocument?, generation: Int) -> NNBoxAXCache {
        let none = NNBoxAXCache(generation: generation, node: nil, isElement: false, elements: [])
        guard let box, let doc else { return none }
        func container(_ node: NNAXNode?, _ nodes: [NNAXNode]) -> NNBoxAXCache {
            NNBoxAXCache(generation: generation, node: node, isElement: false, elements: NNAXElement.objects(nodes, in: self, document: doc))
        }
        func element(_ node: NNAXNode) -> NNBoxAXCache {
            if NNAXElement.folded(node) { return none } // read as its named card's element
            // a form control or a native view: the control is the element (UIKit's text field, the select's menu button)
            if let hosted = box.hostedView, node.role != "image" {
                return NNBoxAXCache(generation: generation, node: node, isElement: false, elements: [(hosted as? NNFormControl)?.accessibilityTarget(node) ?? hosted])
            }
            return NNBoxAXCache(generation: generation, node: node, isElement: true, elements: nil)
        }
        guard let owner = box.owner else {
            // the page's fixed layer root: its boxes are their DOM parents' elements; an overlay's root (a sheet, a
            // popover or a centred modal UIKit presents, in its own NNDocumentView): its parts; the top layer's root (a
            // modal <dialog>, popovers: DOM/NNTopLayer): its elements, which the page's views do not reach
            if box === doc.positioning.fixedRoot { return none }
            let layer = box === doc.topLayer.positioning.fixedRoot ? doc.topLayer.readThroughRoot : nil // (its modal dialog only)
            var nodes: [NNAXNode] = []
            for item in box.items {
                guard let el = item.owner, !NNAccessibility.isExcluded(el), layer?.contains(where: { $0 === el }) ?? true else { continue }
                NNAccessibility.add(el, deep: false, in: doc, into: &nodes)
            }
            return container(nil, nodes)
        }
        if box.isAnonymous { // a run of text between blocks: its pieces
            var nodes: [NNAXNode] = []
            NNAccessibility.pieces(of: box, owner: owner, deep: false, in: doc, into: &nodes)
            if nodes.count == 1, nodes[0].leaf, nodes[0].range != nil { return element(nodes[0]) }
            return container(nil, nodes)
        }
        guard !NNAccessibility.isExcluded(owner), !NNFocus.outsideModal(owner, in: doc) else { return none }
        var out: [NNAXNode] = []
        NNAccessibility.add(owner, deep: false, in: doc, into: &out)
        if out.count == 1, out[0].element === owner {
            let n = out[0]
            if n.leaf { return element(n) }
            // a native view in the box (a web island's WKWebView, an override): it exposes its own elements
            if let hosted = box.hostedView { return NNBoxAXCache(generation: generation, node: n, isElement: false, elements: [hosted]) }
            let kids = NNAccessibility.children(of: owner, deep: false, in: doc)
            // a paragraph (or a generic element kept for its identifier) with nothing but text is that text
            if kids.count == 1, kids[0].role == "StaticText", Self.containerType(n.role) == .none, box.kind == .text {
                kids[0].identifier = n.identifier
                return element(kids[0])
            }
            // a card with an author's name or no content of its own (NNAccessibility.namedContainer): an element of its own
            // first (the card's content is folded into it), then its controls
            if NNAccessibility.namedContainer(owner, role: n.role) {
                let card = NNAccessibility.node(owner, role: n.role, in: doc)
                card.leaf = true; card.box = box
                return NNBoxAXCache(generation: generation, node: n, isElement: false,
                                    elements: [NNAXElement(node: card, host: self, document: doc)] + NNAXElement.objects(kids, in: self, document: doc))
            }
            return container(n, kids)
        }
        if box.kind == .text, out.count == 1, out[0].leaf, out[0].range != nil { return element(out[0]) }
        return container(nil, out)
    }

    static func containerType(_ role: String, named: Bool = true) -> UIAccessibilityContainerType {
        if NNAccessibility.landmarkRoles.contains(role) { return named || (role != "form" && role != "region") ? .landmark : .semanticGroup }
        switch role {
        case "list", "listbox", "menu", "menubar", "radiogroup", "tree", "feed": return .list // (a tablist: the tab bar trait)
        case "table", "grid", "treegrid": return .dataTable // rows, columns, cells and their headers (UIAccessibilityContainerDataTable)
        case "dialog", "alertdialog", "group", "figure", "toolbar", "article": return .semanticGroup
        default: return .none
        }
    }

    /// UI tests (XCUITest) find an element by its `data-testid` (else its `id`), as Playwright and Testing Library do
    /// on the web: containers keep it too. Read from the element when asked (a recycled list row answers for the
    /// element it shows now).
    public override var accessibilityIdentifier: String? {
        get {
            if let id = ax.node?.identifier { return id }
            guard let box, !box.isAnonymous, let props = box.owner?.props else { return nil }
            return props["data-testid"]?.string ?? props["id"]?.string
        }
        set {}
    }

    public override var isAccessibilityElement: Bool {
        get { ax.isElement }
        set {}
    }

    /// The accessible name (aria-labelledby, aria-label, alt, the label of a field, the content, title).
    /// A container is named only when VoiceOver announces it (a landmark, a list, a dialog).
    public override var accessibilityLabel: String? {
        get { announced.flatMap { NNAccessibility.nonEmpty($0.name) } }
        set {}
    }

    public override var accessibilityValue: String? {
        get { ax.isElement ? ax.node.flatMap(NNAXElement.value) : nil }
        set {}
    }

    public override var accessibilityHint: String? {
        get { announced?.hint }
        set {}
    }

    private var announced: NNAXNode? {
        let a = ax
        return a.isElement || a.node.map({ Self.containerType($0.role) != .none || $0.role == "tablist" }) == true ? a.node : nil
    }

    /// Link, button, header, image, static text; selected (`aria-current`, `aria-selected`), not enabled (disabled).
    public override var accessibilityTraits: UIAccessibilityTraits {
        get {
            if !ax.isElement, ax.node?.role == "tablist" { return .tabBar } // its tabs read "tab, 1 of 3" (UIKit's tab bar)
            return ax.isElement ? ax.node.map(NNAXElement.traits) ?? super.accessibilityTraits : super.accessibilityTraits
        }
        set { super.accessibilityTraits = newValue }
    }

    /// A heading's label carries its level (UIAccessibilityTextAttributeHeadingLevel), as the system's text headings.
    public override var accessibilityAttributedLabel: NSAttributedString? {
        get { accessibilityLabel.map { NNAXElement.attributed($0, ax.isElement ? ax.node : nil) } }
        set {}
    }

    /// `aria-expanded`, a `<summary>`'s details: VoiceOver says expanded / collapsed (iOS 18), as TalkBack's state.
    @available(iOS 18.0, *)
    public override var accessibilityExpandedStatus: UIAccessibility.ExpandedStatus {
        get { ax.isElement ? ax.node.map(NNAXElement.expandedStatus) ?? .unsupported : .unsupported }
        set {}
    }

    public override var accessibilityElements: [Any]? {
        get { ax.elements }
        set {}
    }

    public override var accessibilityContainerType: UIAccessibilityContainerType {
        get { ax.isElement ? .none : ax.node.map { Self.containerType($0.role, named: !$0.name.isEmpty) } ?? .none }
        set {}
    }

    public override var accessibilityViewIsModal: Bool {
        get {
            // the top layer's root while a modal <dialog> is open: VoiceOver stays in it (the page behind is inert)
            if let b = box, b.owner == nil, let doc = b.items.lazy.compactMap(\.owner).first.flatMap(NNDocument.of),
               b === doc.topLayer.positioning.fixedRoot { return doc.topLayer.hasModal }
            // an aria-modal dialog only while it is the modal scope (focus inside, NNFocus.scope): UIKit hides the view's
            // siblings from VoiceOver, for an in-flow dialog the page the tree keeps (juno-a11y-audit fix)
            guard let n = ax.node, n.role == "dialog" || n.role == "alertdialog", let el = n.element,
                  NNAccessibility.isTrue(el.props["aria-modal"]), let doc = NNDocument.of(el) else { return false }
            return NNFocus.modal(doc) === el
        }
        set {}
    }

    /// VoiceOver's double tap: the element's click (a link navigates, a button runs its handler), as a browser's
    /// accessibility activation does.
    public override func accessibilityActivate() -> Bool {
        guard ax.isElement, let node = ax.node else { return false }
        return NNAXElement.activate(node)
    }

    public override func accessibilityIncrement() { if ax.isElement, let node = ax.node { NNAXElement.step(node, up: true) } }
    public override func accessibilityDecrement() { if ax.isElement, let node = ax.node { NNAXElement.step(node, up: false) } }
}

/// An accessibility element that is not a box view: a piece of a text box (plain text, an inline link) or an element
/// without a box of its own (`display: contents` with a role). Its frame is read live (the page scrolls under it).
final class NNAXElement: UIAccessibilityElement {
    let node: NNAXNode
    private weak var host: NNBoxView?
    private var children: [Any]?

    init(node: NNAXNode, host: NNBoxView, document: NNDocument) {
        self.node = node
        self.host = host
        super.init(accessibilityContainer: host)
        isAccessibilityElement = node.leaf || node.children.isEmpty
        accessibilityLabel = NNAccessibility.nonEmpty(node.name)
        accessibilityValue = Self.value(node)
        accessibilityHint = node.hint
        accessibilityIdentifier = node.identifier
        accessibilityTraits = isAccessibilityElement ? Self.traits(node) : node.role == "tablist" ? .tabBar : []
        accessibilityAttributedLabel = accessibilityLabel.map { Self.attributed($0, isAccessibilityElement ? node : nil) }
        if !isAccessibilityElement {
            children = Self.objects(node.children, in: host, document: document)
            accessibilityContainerType = NNBoxView.containerType(node.role)
        }
        if #available(iOS 18.0, *) { accessibilityExpandedStatus = Self.expandedStatus(node) }
    }

    /// `label` with a heading's level (1-6) as UIAccessibilityTextAttributeHeadingLevel.
    static func attributed(_ label: String, _ n: NNAXNode?) -> NSAttributedString {
        guard let n, n.role == "heading", n.level > 0 else { return NSAttributedString(string: label) }
        return NSAttributedString(string: label, attributes: [.accessibilityTextHeadingLevel: NSNumber(value: min(n.level, 6))])
    }

    @available(iOS 18.0, *)
    static func expandedStatus(_ n: NNAXNode) -> UIAccessibility.ExpandedStatus {
        (n.expanded ?? card(of: n)?.expanded).map { $0 ? .expanded : .collapsed } ?? .unsupported
    }

    override var accessibilityElements: [Any]? {
        get { children }
        set {}
    }

    override var accessibilityFrame: CGRect {
        get { rects().reduce(CGRect.null) { $0.union($1) } }
        set {}
    }

    /// A link that wraps lines: its line pieces (VoiceOver outlines each).
    override var accessibilityPath: UIBezierPath? {
        get {
            let r = rects()
            guard r.count > 1 else { return nil }
            let path = UIBezierPath()
            r.forEach { path.append(UIBezierPath(rect: $0)) }
            return path
        }
        set {}
    }

    /// Screen rects: the characters of a text piece, else the children's.
    private func rects() -> [CGRect] {
        if let range = node.range, let tv = node.box?.view as? NNTextView, let text = node.box?.text, tv.window != nil {
            let origin = tv.contentRect.origin
            return text.rects(in: range).map { UIAccessibility.convertToScreenCoordinates($0.offsetBy(dx: origin.x, dy: origin.y), in: tv) }
        }
        if let v = node.box?.view, v.window != nil { return [UIAccessibility.convertToScreenCoordinates(v.bounds, in: v)] }
        return (children ?? []).compactMap { ($0 as? NSObject)?.accessibilityFrame }.filter { !$0.isEmpty }
    }

    override func accessibilityActivate() -> Bool { Self.activate(node) }
    override func accessibilityIncrement() { Self.step(node, up: true) }
    override func accessibilityDecrement() { Self.step(node, up: false) }

    /// VoiceOver's swipe up / down on an adjustable element (a slider, a spin button): DOM/NNFocus.step.
    static func step(_ node: NNAXNode, up: Bool) {
        guard node.role == "slider" || node.role == "spinbutton", !node.disabled, let el = node.element, let doc = NNDocument.of(el) else { return }
        NNFocus.step(el, up: up, in: doc)
    }

    static func activate(_ node: NNAXNode) -> Bool {
        if let card = card(of: node) { return activate(card) } // a card's text: the card (not a tap at the text's centre)
        guard let el = node.element, NNAccessibility.interactiveRoles.contains(node.role) || node.role == "image" && el.closest({ $0.tag == "a" }) != nil,
              let doc = NNDocument.of(el), !node.disabled else { return false }
        return activate(el, in: doc)
    }

    static func activate(_ element: NNElement, in document: NNDocument) -> Bool {
        // A click handler can move focus before VoiceOver sends any other input.
        document.pointerInput = false
        document.click(element)
        return true
    }

    /// The button or link that holds a non-interactive element (a card's text piece, heading or image): VoiceOver reads
    /// it with that one's role and state, and its double tap clicks that one, as TalkBack's node folds it into the card
    /// (NNAccessibilityProvider.stop) and Chrome clicks the activatable ancestor.
    static func card(of n: NNAXNode) -> NNAXNode? {
        guard !NNAccessibility.interactiveRoles.contains(n.role), n.leaf || n.children.isEmpty,
              let el = n.element ?? n.box?.owner, let c = el.closest({ NNAccessibility.interactiveRoles.contains(NNAccessibility.role($0)) }),
              let doc = NNDocument.of(c) else { return nil }
        return NNAccessibility.node(c, in: doc)
    }

    /// A node folded into a card that is an element of its own (NNAccessibility.namedContainer): not listed.
    static func folded(_ n: NNAXNode) -> Bool {
        guard let c = card(of: n), let el = c.element else { return false }
        return NNAccessibility.namedContainer(el, role: c.role)
    }

    static func traits(_ n: NNAXNode) -> UIAccessibilityTraits {
        var t: UIAccessibilityTraits = []
        switch n.role {
        case "link": t.insert(.link)
        case "slider", "spinbutton": t.insert(.adjustable) // VoiceOver's swipe up / down: accessibilityIncrement
        case "button", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option", "radio", "combobox": t.insert(.button)
        case "checkbox", "switch": t.formUnion([.button, .toggleButton]) // as UIKit's own toggles (XCUITest: a Toggle)
        case "heading": t.formUnion([.header, .staticText]) // as WebKit's headings (XCUITest: a StaticText)
        case "image": t.insert(.image)
        case "StaticText": t.insert(.staticText)
        case "searchbox": t.insert(.searchField)
        default: break
        }
        // a link or a button inside a heading's text is read as part of the heading, as Safari does
        if n.range != nil, n.role != "heading", n.element?.parent?.closest({ NNAccessibility.role($0) == "heading" }) != nil
            || (n.role == "StaticText" && n.box?.owner.map { NNAccessibility.role($0) == "heading" } == true) {
            t.insert(.header)
        }
        // UIKit maps .toggleButton to Switch. A pressed button keeps its role.
        if n.selected || n.pressed == "true" || ((n.role == "radio" || n.role == "menuitemradio") && n.checked == "true") { t.insert(.selected) }
        if n.disabled { t.insert(.notEnabled) }
        if let c = card(of: n) { t.remove(.staticText); t.formUnion(traits(c)) } // "Budget, button"
        return t
    }

    /// A checkbox's or switch's state as UIKit's toggle buttons say it ("1", "0"), else the value (a field's text).
    static func value(_ n: NNAXNode) -> String? {
        if n.role == "checkbox" || n.role == "switch" || n.role == "menuitemcheckbox" { return n.checked == "true" ? "1" : n.checked == "mixed" ? "mixed" : "0" }
        if n.pressed == "mixed" { return "mixed" }
        if n.role == "heading", n.level > 0 { return String(n.level) } // its level, as Safari's headings (XCUITest: value 3)
        return n.value.flatMap(NNAccessibility.nonEmpty) ?? card(of: n).flatMap(value) // a toggle card's text: its state
    }

    /// The accessibility elements for `nodes` in `host`: a node with a box of its own is that box's view (it answers
    /// for itself); the pieces of another text box are that box's view; the rest are NNAXElements of `host`. A view is
    /// listed once, and not inside one listed already: a text box's view holds all its pieces, an atomic inline among
    /// them (an inline-flex link) included, which split them into several runs; one listed before the text box that
    /// holds it (a badge that starts the line) gives way to it.
    static func objects(_ nodes: [NNAXNode], in host: NNBoxView, document: NNDocument) -> [Any] {
        var out: [Any] = []
        var listed: [UIView] = []
        let layer = Self.layer(of: host)
        for n in nodes where !folded(n) {
            if let b = n.box, b.view !== host, n.range == nil || b !== host.box {
                guard !listed.contains(where: { b.view.isDescendant(of: $0) }), b.view.window === host.window || b.view.window == nil,
                      Self.layer(of: b.view) === layer else { continue }
                if listed.contains(where: { $0.isDescendant(of: b.view) }) {
                    listed.removeAll { $0.isDescendant(of: b.view) }
                    out.removeAll { ($0 as? UIView)?.isDescendant(of: b.view) == true }
                }
                listed.append(b.view)
                // a box hidden under an ancestor's filter picture (hidePainting): on screen in it, but UIKit's accessibility
                // skips hidden views; an element of `host` stands for it
                out.append(Self.underFilter(b.view) ? NNAXElement(node: n, host: host, document: document) : b.view)
                continue
            }
            out.append(NNAXElement(node: n, host: host, document: document))
        }
        return out
    }

    /// Whether a view is hidden by an ancestor box's filter picture (UIView.isHiddenByFilter).
    private static func underFilter(_ view: UIView) -> Bool {
        var v: UIView? = view
        while let cur = v { if cur.isHiddenByFilter { return true }; v = cur.superview }
        return false
    }

    /// The overlay root a view is in (nil: the page, or its fixed layer).
    private static func layer(of view: UIView) -> UIView? {
        var v: UIView? = view
        while let cur = v {
            if cur is NNDocumentView { return nil }
            if let bv = cur as? NNBoxView, let b = bv.box, b.owner == nil, !(bv.superview is NNDocumentView) { return bv }
            v = cur.superview
        }
        return nil
    }
}

extension NNAXElement {
    /// What VoiceOver focuses for `el` (DOM/NNFocus): its box view (an element; a container hands VoiceOver its first
    /// element), a field's own UIKit view, else the piece of the nearest box's text that is the element (an inline link).
    @MainActor
    static func object(for el: NNElement, in document: NNDocument) -> Any? {
        if let v = el.boxView, v.window != nil {
            if let hosted = el.box?.hostedView { return hosted }
            return v
        }
        var e = el.parent
        while let cur = e, cur.boxView == nil { e = cur.parent }
        guard let host = e?.boxView else { return nil }
        func find(_ items: [Any]?) -> Any? {
            for item in items ?? [] {
                if let a = item as? NNAXElement {
                    if a.node.element === el { return a }
                    if let hit = find(a.accessibilityElements) { return hit }
                } else if let v = item as? NNBoxView, v.box?.isAnonymous == true, let hit = find(v.accessibilityElements) {
                    return hit
                }
            }
            return nil
        }
        return find(host.accessibilityElements) ?? host
    }
}

/// A table's box view is VoiceOver's data table (row / column navigation, "row 2, column 1", headers), its cells' box views
/// the cells (DOM/NNAccessibility.layOutGrid, Chrome's DOM indices; WebKit's tables). Other box views answer nothing.
extension NNBoxView: UIAccessibilityContainerDataTable, UIAccessibilityContainerDataTableCell {
    /// The table's grid while this view is a table's container (laid out once per layout of its document).
    private var axGrid: NNAXGrid? {
        let a = ax
        guard !a.isElement, let n = a.node, NNAccessibility.tableRoles.contains(n.role), let el = n.element, let doc = NNDocument.of(el) else { return nil }
        if let g = a.grid { return g }
        var deep: [NNAXNode] = []
        NNAccessibility.add(el, deep: true, in: doc, into: &deep)
        let g = NNAXGrid(deep.first { $0.element === el } ?? n)
        a.grid = g
        return g
    }

    /// A cell's accessibility object: its box view (a table cell has one), else what VoiceOver focuses for it.
    private func object(_ el: NNElement) -> Any? { el.boxView ?? NNDocument.of(el).flatMap { NNAXElement.object(for: el, in: $0) } }

    public func accessibilityRowCount() -> Int { axGrid?.rows ?? 0 }
    public func accessibilityColumnCount() -> Int { axGrid?.cols ?? 0 }

    public func accessibilityDataTableCellElement(forRow row: Int, column: Int) -> (any UIAccessibilityContainerDataTableCell)? {
        guard let c = axGrid?.cells.first(where: { row >= $0.row && row < $0.row + $0.rowSpan && column >= $0.col && column < $0.col + $0.colSpan }) else { return nil }
        return object(c.element) as? UIAccessibilityContainerDataTableCell
    }

    public func accessibilityHeaderElements(forColumn column: Int) -> [any UIAccessibilityContainerDataTableCell]? {
        axGrid?.cells.filter { $0.role == "columnheader" && column >= $0.col && column < $0.col + $0.colSpan }.compactMap { object($0.element) as? UIAccessibilityContainerDataTableCell }
    }

    public func accessibilityHeaderElements(forRow row: Int) -> [any UIAccessibilityContainerDataTableCell]? {
        axGrid?.cells.filter { $0.role == "rowheader" && row >= $0.row && row < $0.row + $0.rowSpan }.compactMap { object($0.element) as? UIAccessibilityContainerDataTableCell }
    }

    /// This cell's place in its table (NSNotFound when the view is no table's cell).
    private var axCell: (row: Int, rowSpan: Int, col: Int, colSpan: Int)? {
        guard let el = box?.owner, !(box?.isAnonymous ?? true), NNAccessibility.cellRoles.contains(NNAccessibility.role(el)),
              let table = el.closest({ NNAccessibility.tableRoles.contains(NNAccessibility.role($0)) }), let tv = table.boxView,
              let c = tv.axGrid?.cells.first(where: { $0.element === el }) else { return nil }
        return (c.row, c.rowSpan, c.col, c.colSpan)
    }

    public func accessibilityRowRange() -> NSRange { axCell.map { NSRange(location: $0.row, length: $0.rowSpan) } ?? NSRange(location: NSNotFound, length: 0) }
    public func accessibilityColumnRange() -> NSRange { axCell.map { NSRange(location: $0.col, length: $0.colSpan) } ?? NSRange(location: NSNotFound, length: 0) }
}

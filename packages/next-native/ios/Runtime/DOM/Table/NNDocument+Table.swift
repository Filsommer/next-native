// The document's side of tables (NNTable): which boxes table parts get, the grid built while the tree syncs, collapsed
// borders, and the rows of virtual row groups (a tbody with many rows is a virtual list whose rows its table measures
// and places).

import UIKit
import yoga

extension NNDocument {
    /// Box kind of a table or of a row group or row inside one (nil: not one; parts outside a table lay out as blocks).
    func tableKind(_ el: NNElement, display: String) -> NNBox.Kind? {
        switch display {
        case "table", "inline-table": return .table
        // (also outside a table: an anonymous table wraps them, syncItems; in a flex or grid container they are blockified)
        case "table-row-group", "table-header-group", "table-footer-group", "table-row": return .tablePart
        default: return nil
        }
    }

    /// A table-internal box whose parent is not its table parent (CSS 2.1 §17.2.1 rule 3, Tables 3 §3.2.3's missing
    /// parents): consecutive ones in a block container are wrapped in an anonymous table (syncItems), so `display:
    /// table-cell` divs in a block (or rows behind `display: contents`) lay out as a table, not as blocks. A caption keeps
    /// its own path (a shrink-to-fit block: NNDocument.placement), as NNTable's width does not take a caption's.
    static func misparentedTablePart(_ el: NNElement) -> Bool {
        guard !el.isText, let d = el.style?.display, d.hasPrefix("table-"), d != "table-caption" else { return false }
        return true
    }

    /// `display: table`: gathers captions, row groups, rows and cells into the table's grid, resolves collapsed borders
    /// and syncs every part's box.
    /// The widths `<col>` and `<colgroup>` elements give the columns they span (CSS Tables 3 §3.8: a column element's
    /// outer min-content and max-content widths are its `width`; HTML's `width` attribute is a presentational hint for
    /// it, `span` the number of columns): a column group with column children gives theirs, else its own to `span`
    /// columns. nil: auto.
    static func columnWidths(_ el: NNElement) -> [(fixed: CGFloat?, percent: CGFloat?)] {
        func span(_ e: NNElement) -> Int { min(max(Int(e.props["span"]?.number ?? Double(e.props["span"]?.string ?? "") ?? 1), 1), 1000) }
        func width(_ e: NNElement) -> (fixed: CGFloat?, percent: CGFloat?) {
            switch e.style?[.width] {
            case .number(let w)?: return (CGFloat(w), nil)
            case .percent(let p)?: return (nil, CGFloat(p))
            default: break
            }
            let a = e.props["width"]?.number.map { String($0) } ?? e.props["width"]?.string ?? ""
            if a.hasSuffix("%"), let p = Double(a.dropLast()) { return (nil, CGFloat(p)) }
            return (Double(a).map { CGFloat($0) }, nil)
        }
        let cols = el.children.filter { !$0.isText && $0.style?.display == "table-column" }
        if el.style?.display == "table-column-group", !cols.isEmpty { return cols.flatMap { c in Array(repeating: width(c), count: span(c)) } }
        return Array(repeating: width(el), count: span(el))
    }

    /// `heightBasis` of a table part (a cell's content, or content in an anonymous cell of `el`). As Chrome (Blink's
    /// ComputeCellBlockSize; CSS Tables 3 §3.10): percentages resolve against the cell when its height is a length, or
    /// when its table's height is not `auto` (and its rows grew: NNTable.place); a row's or a row group's height, a
    /// percentage cell height, a taller neighbour or a stretched table leave them auto (shadcn's `aspect-square h-full
    /// mt-2` calendar day in an auto row is as tall as it is wide, the row holds its margin too).
    func tableBasis(_ el: NNElement) -> HeightBasis {
        if el.style?.display == "table-caption" || el.style?.display == "table-cell" && el.style?[.height].number != nil { return .definite }
        var table: NNElement? = el
        while let t = table, let d = t.style?.display, d.hasPrefix("table-") || d == "contents" { table = t.parent }
        guard let s = table?.style, s.display == "table" || s.display == "inline-table" else { return .indefinite } // an anonymous table
        return s[.height] == .keyword("auto") ? .indefinite : .definite
    }

    /// `children`: an anonymous table's (the misparented parts it wraps; `el` is their parent, `s` the table's style).
    func syncTable(_ el: NNElement, _ box: NNBox, style s: NNComputedStyle, definiteWidth: Bool, children: [NNElement]? = nil) {
        let table = box.table ?? NNTable()
        table.box = box
        box.table = table
        let tablePlace = box.placement

        // Row groups in display order: the first header group first, the first footer group last; rows directly in the
        // table form anonymous groups, and so do the anonymous rows around its other children (CSS 2.1 §17.2.1).
        var groups: [(element: NNElement?, rows: [RowSource])] = [], captions: [NNElement] = []
        var loose: [NNElement] = [], columns: [(fixed: CGFloat?, percent: CGFloat?)] = []
        func addRow(_ row: RowSource) {
            if let last = groups.last, last.element == nil { groups[groups.count - 1].rows.append(row) } else { groups.append((nil, [row])) }
        }
        func flushLoose() { if !loose.isEmpty { addRow(RowSource(element: nil, content: loose)); loose = [] } }
        for child in children ?? tableChildren(el) {
            switch child.isText ? nil : child.style?.display {
            case "table-caption": flushLoose(); captions.append(child)
            case "table-header-group", "table-row-group", "table-footer-group":
                flushLoose()
                groups.append((child, child.virtual == nil ? rows(of: child) : []))
            case "table-row": flushLoose(); addRow(RowSource(element: child, content: []))
            case "table-column", "table-column-group": columns += Self.columnWidths(child) // not rendered: their widths
            default: loose.append(child)
            }
        }
        flushLoose()
        if let head = groups.firstIndex(where: { $0.element?.style?.display == "table-header-group" }), head > 0 { groups.insert(groups.remove(at: head), at: 0) }
        if let foot = groups.firstIndex(where: { $0.element?.style?.display == "table-footer-group" }), foot < groups.count - 1 { groups.append(groups.remove(at: foot)) }

        let tableStyle = children != nil ? s : el.style ?? s
        table.begin(style: tableStyle)
        let percentWidth: Bool
        switch s[.width] { case .percent: percentWidth = true; case .list(let l): percentWidth = l.contains { Self.isPercent($0) }; default: percentWidth = false }
        table.cyclicPercent = percentWidth && !definiteWidth
        table.columnWidths = columns
        var anonymous = table.anonymousGroups, anonymousRows = table.anonymousRows
        var groupBoxes: [NNBox] = []
        // Rows in table order (a virtual row group is one entry without a row): their neighbours for collapsed borders.
        var entries: [(context: NNTableRowContext, box: NNBox?, group: Int)] = []
        for (g, group) in groups.enumerated() {
            let groupBox: NNBox
            if let element = group.element { groupBox = ensureBox(element) } else {
                groupBox = anonymous.isEmpty ? NNBox(kind: .tablePart, owner: el, anonymous: true) : anonymous.removeFirst()
            }
            groupBoxes.append(groupBox)
            if groupBox.kind == .virtual {
                entries.append((NNTableRowContext(), nil, g))
                continue
            }
            for r in group.rows.indices where group.rows[r].element == nil {
                let rowBox = anonymousRows.isEmpty ? NNBox(kind: .tablePart, owner: el, anonymous: true) : anonymousRows.removeFirst()
                rowBox.owner = group.element ?? el // the element whose children it wraps
                rowBox.tablePart.content = group.rows[r].content
                groups[g].rows[r].box = rowBox
            }
            for r in group.rows.indices where group.rows[r].element != nil { groups[g].rows[r].box = ensureBox(group.rows[r].element!) }
            let rows = groups[g].rows
            let placed = NNTable.placeCells(rows.map { tableCells(of: $0.element.map(tableChildren) ?? $0.content, in: $0.box!) })
            for (row, cells) in zip(rows, placed) {
                row.box!.tablePart.cells = cells
                table.noteColumns(cells)
                entries.append((NNTableRowContext(row: row.element?.style, cells: cells), row.box, g))
            }
        }
        table.anonymousRows = groups.flatMap { $0.rows.compactMap { $0.element == nil ? $0.box : nil } }
        table.anonymousGroups = groupBoxes.filter(\.isAnonymous)

        // Collapsed borders of the rows the table lays out; a virtual row group keeps the rows around it for its own.
        func neighbor(_ j: Int, of i: Int) -> NNTableRowContext? {
            guard entries.indices.contains(j) else { return nil }
            var c = entries[j].context
            if entries[j].group != entries[i].group { c.group = groups[entries[j].group].element?.style ?? NNComputedStyle.initial }
            return c
        }
        var outer = [NNTableBorder](repeating: .none, count: 4)
        table.neighbors = [:]
        for (i, entry) in entries.enumerated() {
            guard entry.box != nil else {
                table.neighbors[ObjectIdentifier(groupBoxes[entry.group])] = (neighbor(i - 1, of: i), neighbor(i + 1, of: i))
                continue
            }
            guard table.collapse else {
                for cell in entry.context.cells { setPart(cell.box, borders: nil, cell: true) }
                continue
            }
            var row = entry.context
            row.group = groups[entry.group].element?.style
            let winners = NNTable.collapse(row, above: neighbor(i - 1, of: i), below: neighbor(i + 1, of: i), table: tableStyle,
                                           columns: table.columnCount)
            for (cell, w) in zip(row.cells, winners) {
                setPart(cell.box, borders: w.map(\.half), cell: true)
                if i == 0 { outer[0] = NNTableBorder.winner([outer[0], w[0]]) }
                if i == entries.count - 1 { outer[2] = NNTableBorder.winner([outer[2], w[2]]) }
                if cell.col == 0, outer[3].width == 0 { outer[3] = w[3] }
                if cell.col + cell.colSpan >= table.columnCount, outer[1].width == 0 { outer[1] = w[1] }
            }
        }
        if table.collapse {
            // the table's border is the outer half of the collapsed borders on its edges; it has no padding
            for side in 0..<4 where outer[side].width == 0 {
                outer[side] = NNTableBorder.winner([NNTableBorder(tableStyle, side: side, origin: 1), outer[side]])
            }
        }
        // With captions the element's box is the table wrapper and an anonymous frame is the table box (CSS 2.1 §17.4),
        // so the captions sit outside the table's border and background.
        let borders = table.collapse ? outer.map(\.half) : nil
        let frame = captions.isEmpty ? nil : table.frame ?? NNBox(kind: .tablePart, owner: el, anonymous: true)
        table.frame = frame
        if let frame {
            setPart(frame, borders: borders, padding: table.collapse)
            let style = NNTablePart.frameStyle(frame.tablePart.adjust(tableStyle))
            if frame.view.style != style { frame.view.apply(style, table: styles) }
        }
        if setPart(box, borders: frame == nil ? borders : nil, padding: frame == nil && table.collapse, wrapper: frame != nil) {
            if children == nil { reapply(el, box, place: tablePlace) } else if let tablePlace { applyAnonymous(box, s, tablePlace) }
        }
        let painted = (frame ?? box).tablePart.adjust(tableStyle)
        func px(_ p: NNProp) -> CGFloat { CGFloat(painted[p].number ?? 0) }
        table.edges = px(.paddingLeft) + px(.paddingRight) + px(.borderLeftWidth) + px(.borderRightWidth)
        table.frameInsets = frame == nil ? .zero : UIEdgeInsets(top: px(.paddingTop) + px(.borderTopWidth), left: px(.paddingLeft) + px(.borderLeftWidth),
                                                                bottom: px(.paddingBottom) + px(.borderBottomWidth), right: px(.paddingRight) + px(.borderRightWidth))
        // (its box-sizing box, as Yoga takes a table box's height without captions)
        let contentBox = tableStyle[.boxSizing].keyword == "content-box" ? table.frameInsets.top + table.frameInsets.bottom : 0
        table.frameMinHeight = frame == nil ? 0 : max(CGFloat(tableStyle[.height].number ?? 0), CGFloat(tableStyle[.minHeight].number ?? 0)) + contentBox

        // Sync the parts: groups and rows paint no borders; cells are Yoga roots.
        let partPlace = NNYoga.Placement(viewportHeight: env.height, viewportWidth: env.width)
        for (group, groupBox) in zip(groups, groupBoxes) {
            setPart(groupBox, borders: Self.noBorders)
            let list = groupBox.kind == .virtual ? group.element?.virtual : nil
            if let g = group.element {
                if g.style?[.position].keyword == "sticky" { positioning.addSticky(groupBox) }
                list?.rowLayout = table
                sync(g, groupBox, place: partPlace, definiteWidth: true)
            }
            // a positioned row group is the containing block of its cells' absolute boxes (NNBox.foreignBlock), a
            // transformed (or contained) one of their fixed boxes too (Transforms 1 §2; WPT
            // transform-transformed-tbody-contains-fixed-position): its rows sync after its own sync returned
            let groupFixed = group.element?.style.map { $0.containment(replaced: false).isContainer || NNStacking.transformsBlock($0) } == true
            let groupBlock = groupFixed || group.element?.style.map { $0[.position].keyword != "static" } == true
            if groupBlock { blockContainers += 1; blockContainerBoxes.append(groupBox) }
            if groupFixed { fixedContainers += 1 }
            defer { if groupBlock { blockContainers -= 1; blockContainerBoxes.removeLast() }; if groupFixed { fixedContainers -= 1 } }
            let rowBoxes = group.rows.compactMap { source -> NNBox? in
                guard let rowBox = source.box else { return nil }
                setPart(rowBox, borders: Self.noBorders)
                guard let row = source.element else { // an anonymous row: the table's (or group's) inherited style
                    let style = anonymousStyle("table-row", inheriting: group.element?.style ?? tableStyle)
                    if rowBox.view.style != style { rowBox.view.apply(style, table: styles) }
                    syncCells(rowBox, inheriting: style)
                    return rowBox
                }
                if row.style?[.position].keyword == "sticky" { positioning.addSticky(rowBox) }
                sync(row, rowBox, place: partPlace, definiteWidth: true)
                return rowBox
            }
            if list == nil { groupBox.setItems(rowBoxes) }
            table.addSection(groupBox, rows: rowBoxes, list: list)
        }
        for caption in captions {
            let captionBox = ensureBox(caption)
            sync(caption, captionBox, place: partPlace, definiteWidth: true)
            table.addCaption(captionBox, bottom: caption.style?[.captionSide].keyword == "bottom")
        }
        frame?.setItems(groupBoxes)
        let grid = frame.map { [$0] } ?? groupBoxes
        box.setItems(table.captions.filter { !$0.bottom }.map(\.box) + grid + table.captions.filter(\.bottom).map(\.box))
        table.measureColumns()
        // A table is as wide as its columns (NNTable.measure), never narrower than their minimum, and may overflow its
        // container; in block flow it is not stretched (a flex item is). A percentage min-width (Tailwind `min-w-full`)
        // against its containing block, the columns' minimum still the floor (applyTableMinWidth; the columns spread
        // over the width: measure exact).
        YGNodeStyleSetWidthAuto(box.yoga)
        // a percentage width (but 100 %, stretched below) against a content-sized container: auto while that container is
        // sized (the measure's cyclicPercent), then that share of its final width, which Yoga gives it (CalculateLayout.cpp:
        // a content-sized box with percentage children is laid out at its max-content width; CSS Sizing 3 §5.2.1): a
        // `w-1/2` table in a `w-fit` box was as wide as the box (Chrome: half)
        if table.cyclicPercent, case .percent(let p) = s[.width], p != 100 { YGNodeStyleSetWidthPercent(box.yoga, Float(p)) }
        if case .percent(let p) = s[.minWidth] {
            table.minWidthPercent = CGFloat(p)
            if !percentMinTables.contains(where: { $0.box === box }) { percentMinTables.append(WeakBox(box: box)) }
            applyTableMinWidth(box, force: true)
        } else {
            table.minWidthPercent = nil
            YGNodeStyleSetMinWidth(box.yoga, Float(max(table.minContentWidth + table.edges, CGFloat(s[.minWidth].number ?? 0))))
        }
        // (a 100 % table against a content-sized container is stretched to its final width: NNTable.cyclicPercent)
        if box.placement?.inBlockFlow == true, ["auto", "stretch", "normal"].contains(s[.alignSelf].keyword ?? "auto"),
           !(table.cyclicPercent && s[.width] == .percent(100)) {
            YGNodeStyleSetAlignSelf(box.yoga, .flexStart)
        } else if box.placement?.inFlexColumn == true, s[.width] != .keyword("auto"), !NNYoga.isStretch(s[.width]), let ps = flowParent(el)?.style,
                  Self.stretchedInColumn(s, ps), !(table.cyclicPercent && s[.width] == .percent(100)) {
            // a column flex item stretches only with an auto width (CSS Align 3 §6.1; Flexbox §9.4 step 11): a table of its
            // own width (`<table style="width: 100px">`, its width left to the measure above) is that wide at the start, as
            // in Chrome (it filled the column: WPT table-as-item-min-height-1)
            YGNodeStyleSetAlignSelf(box.yoga, .flexStart)
        }
        // An absolutely positioned table with both insets on an axis and an auto size there is as large as its content,
        // not stretched (CSS Position 3 §5.1: a table's automatic size is fit-content): the end inset is left to Yoga
        // undefined and the auto margins share what the insets leave (NNBox.autoMargins; WPT position-absolute-center-007).
        if let p = s[.position].keyword, p == "absolute" || p == "fixed" {
            let auto = NNStyleValue.keyword("auto")
            if s[.height] == auto, s[.top] != auto, s[.bottom] != auto { YGNodeStyleSetPosition(box.yoga, .bottom, .nan) }
            if s[.width] == auto, s[.left] != auto, s[.right] != auto { YGNodeStyleSetPosition(box.yoga, s.isRTL ? .left : .right, .nan) }
        }
        YGNodeMarkDirty(box.yoga) // its parts are separate Yoga trees: their changes do not reach it
        for b in [box] + groupBoxes { b.textDirty = false } // (their anonymous cells took it)
        table.appliedMinHeight = 0 // the style's min-height again (NNYoga.apply): resolveTableHeights decides after layout
        tableBoxes[ObjectIdentifier(box)] = WeakBox(box: box)
    }

    /// The element whose box lays `el` out: its parent, past `display: contents` ones.
    private func flowParent(_ el: NNElement) -> NNElement? {
        var p = el.parent
        while let cur = p, cur.style?.display == "contents" { p = cur.parent }
        return p
    }

    /// A table's percentage min-width (CSS 2.1 §10.4; Tables 3 §3.9.1): the larger of the percentage of its containing
    /// block (from the parent's last layout: NNYoga.containingBlock) and its columns' minimum with its edges, which
    /// Yoga's percentage alone would drop (`min-w-full` in a narrow flex row: the table no narrower than its columns).
    /// Checked again after each layout (resolveTableMinimums); true when the Yoga minimum changed.
    @discardableResult
    func applyTableMinWidth(_ box: NNBox, force: Bool = false) -> Bool {
        guard let table = box.table, let p = table.minWidthPercent, let place = box.placement, let s = box.owner?.style,
              s.display == "table" || s.display == "inline-table" else { return false }
        let block = NNYoga.containingBlock(s, box.yoga, place)?.width
        let minimum = max(table.minContentWidth + table.edges, block.map { $0 * p / 100 } ?? 0)
        guard force || abs(minimum - table.appliedMinWidth) > 0.01 else { return false }
        table.appliedMinWidth = minimum
        YGNodeStyleSetMinWidth(box.yoga, Float(minimum))
        return true
    }

    /// A table's cells and captions are Yoga trees of their own: a box in one changed after a layout (resolveRatioMinimums'
    /// height from a laid-out width, the other resolvers' styles) leaves that tree's root dirty but not the table's leaf,
    /// which then keeps its rows' heights (react-day-picker's `aspect-square` days in `display: flex` rows: 0 px tall).
    /// Before a layout such a table is marked dirty (an inner table's mark reaches the cell around it: again until none).
    func dirtyTablesOfDirtyParts() {
        var changed = true
        while changed {
            changed = false
            for entry in tableBoxes.values {
                guard let box = entry.box, let table = box.table, !YGNodeIsDirty(box.yoga) else { continue }
                let dirty = table.captions.contains { YGNodeIsDirty($0.box.yoga) }
                    || table.sections.contains { $0.rows.contains { $0.tablePart.cells.contains { YGNodeIsDirty($0.box.yoga) } } }
                if dirty { YGNodeMarkDirty(box.yoga); changed = true }
            }
        }
    }

    /// `display: table-row` (row groups' rows are synced by their table): a row of a virtual row group gets its cells
    /// and collapsed borders here; every row syncs its cells, which become its items.
    func syncTablePart(_ el: NNElement, _ box: NNBox) {
        guard el.style?.display == "table-row" else { return }
        if let group = el.parent, let list = group.virtual, let table = list.rowLayout as? NNTable {
            let cells = NNTable.placeCells([tableCells(of: tableChildren(el), in: box)])[0]
            box.tablePart.cells = cells
            table.noteColumns(cells)
            let rowPlace = box.placement
            if setPart(box, borders: Self.noBorders) { reapply(el, box, place: rowPlace) }
            if table.collapse, let tableStyle = table.box?.owner?.style, let groupBox = group.box {
                // Rows next to this one are taken to look like it (homogeneous rows); the group's first and last rows
                // meet the rows around the group.
                let me = NNTableRowContext(row: el.style, cells: cells)
                let around = table.neighbors[ObjectIdentifier(groupBox)]
                let position = list.position(of: el)
                let first = position?.index == 0, last = position.map { $0.index == $0.count - 1 } ?? false
                var row = me
                row.group = group.style
                let winners = NNTable.collapse(row, above: first ? around?.above : me, below: last ? around?.below : me,
                                               table: tableStyle, columns: table.columnCount)
                for (cell, w) in zip(cells, winners) { setPart(cell.box, borders: w.map(\.half), cell: true) }
            } else {
                for cell in cells { setPart(cell.box, borders: nil, cell: true) }
            }
        }
        syncCells(box, inheriting: el.style)
        box.textDirty = false // (its anonymous cells took it)
    }

    /// Syncs a row's cells, which become its items: an anonymous cell lays its content out as a block container with
    /// the row's inherited style (CSS 2.1 §17.2.1).
    private func syncCells(_ row: NNBox, inheriting parent: NNComputedStyle?) {
        let place = NNYoga.Placement(viewportHeight: env.height, viewportWidth: env.width)
        for cell in row.tablePart.cells {
            guard let c = cell.box.owner else { continue }
            guard cell.box.isAnonymous else {
                // a sticky cell (a table's first column in an `overflow-x-auto` box): rows sync their cells each flush
                if c.style?[.position].keyword == "sticky" { if overlayDepth == 0 { positioning.addSticky(cell.box) } else { positioning.presenting.append(cell.box) } }
                sync(c, cell.box, place: place, definiteWidth: true)
                continue
            }
            let s = cell.box.tablePart.adjust(anonymousStyle("table-cell", inheriting: parent))
            if cell.box.placement != place || cell.box.view.style != s {
                cell.box.placement = place
                NNYoga.apply(s, to: cell.box.yoga, place)
                cell.box.view.apply(s, table: styles)
            }
            if c.box?.textDirty == true { cell.box.textDirty = true } // its text is the element's (text changes mark it)
            // (a Yoga root as a cell element is: its absolute boxes resolve against a containing block outside it,
            // NNBox.foreignBlock; WPT contain-layout-011's misparented row group)
            cellMarks.append((blockContainerBoxes.count, cell.box))
            syncItems(c, cell.box, style: s, definiteWidth: true, content: cell.box.tablePart.content)
            cellMarks.removeLast()
            cell.box.needsSync = false
        }
        row.setItems(row.tablePart.cells.map(\.box))
    }

    /// An anonymous table around misparented table parts (`misparentedTablePart`), item of the block container `el`
    /// (style `s`) at `place`: its style the initial values and the container's inherited ones.
    func syncAnonymousTable(_ el: NNElement, _ box: NNBox, parts: [NNElement], in s: NNComputedStyle, place: NNYoga.Placement, definiteWidth: Bool) {
        let style = anonymousStyle("table", inheriting: s)
        if box.placement != place || box.view.style != box.tablePart.adjust(style) { applyAnonymous(box, style, place) }
        syncTable(el, box, style: style, definiteWidth: definiteWidth, children: parts)
    }

    private func applyAnonymous(_ box: NNBox, _ style: NNComputedStyle, _ place: NNYoga.Placement) {
        let s = box.tablePart.adjust(style)
        box.placement = place
        NNYoga.apply(s, to: box.yoga, place)
        box.view.apply(s, table: styles)
    }

    /// The style of an anonymous table box: the initial values and its parent box's inherited ones (CSS 2.1 §17.2.1).
    func anonymousStyle(_ display: String, inheriting parent: NNComputedStyle?) -> NNComputedStyle {
        var c = NNComputedStyle.initial
        if let parent { for p in styles.inheritedProps { c[p] = parent[p] } }
        c[.display] = .keyword(display)
        for p in NNTableBorder.widths { c[p] = .number(0) } // `medium` computes to 0 with `border-style: none`
        return c
    }

    // MARK: - Helpers

    private static let noBorders = [NNTableBorder](repeating: .none, count: 4)

    /// A row of a table or row group: a `table-row` element, or an anonymous row around `content` (its box set by
    /// syncTable).
    private struct RowSource {
        let element: NNElement?
        let content: [NNElement]
        var box: NNBox?
    }


    /// A row group's rows: its `table-row` children, and anonymous rows around the others (consecutive ones together).
    private func rows(of group: NNElement) -> [RowSource] {
        var out: [RowSource] = [], loose: [NNElement] = []
        for child in tableChildren(group) {
            if !child.isText, child.style?.display == "table-row" {
                if !loose.isEmpty { out.append(RowSource(element: nil, content: loose)); loose = [] }
                out.append(RowSource(element: child, content: []))
            } else { loose.append(child) }
        }
        if !loose.isEmpty { out.append(RowSource(element: nil, content: loose)) }
        return out
    }

    /// A row's cells in document order with their spans: its `table-cell` children, and an anonymous cell around each run
    /// of its other children (CSS 2.1 §17.2.1; boxes of the row's earlier anonymous cells reused in order).
    private func tableCells(of children: [NNElement], in row: NNBox) -> [NNTableCell] {
        var pool = row.tablePart.cells.map(\.box).filter(\.isAnonymous)
        var out: [NNTableCell] = [], run: [NNElement] = []
        let owner = row.owner // the element whose children the anonymous cells wrap
        func flush() {
            guard !run.isEmpty else { return }
            let cell = pool.isEmpty ? NNBox(kind: .container, owner: owner, anonymous: true) : pool.removeFirst()
            cell.owner = owner
            cell.tablePart.content = run
            out.append(NNTableCell(box: cell, colSpan: 1, rowSpan: 1))
            run = []
        }
        for cell in children {
            guard !cell.isText, cell.style?.display == "table-cell" else { run.append(cell); continue }
            flush()
            // HTML Living Standard §4.9.11: colSpan clamped to 1...1000, rowSpan clamped to 0...65534 (matches <col span> cap)
            func span(_ key: String, max limit: Int) -> Int {
                let raw = cell.props[key]?.number ?? Double(cell.props[key]?.string ?? "") ?? 1
                return min(max(raw.saturatingInt, 0), limit)
            }
            out.append(NNTableCell(box: ensureBox(cell), colSpan: max(span("colSpan", max: 1000), 1), rowSpan: span("rowSpan", max: 65534)))
        }
        flush()
        return out
    }

    /// A tabular container's children taking part in its layout: white space between table parts (or at either end
    /// next to one) is not rendered (CSS 2.1 §17.2.1, step 1), whatever its `white-space` (CSS Tables 3 §3.2.1: white
    /// space only; Blink drops it under `pre` / `break-spaces` too: WPT ws-break-spaces-applies-to-007's inline-table
    /// had anonymous cells of preserved line feeds).
    private func tableChildren(_ el: NNElement) -> [NNElement] {
        let kids = layoutChildren(el)
        func isPart(_ i: Int) -> Bool { !kids.indices.contains(i) || !kids[i].isText && kids[i].style?.display.hasPrefix("table-") == true }
        return kids.enumerated().compactMap { i, c in
            guard c.isText, Self.isWhiteSpaceOnly(c), isPart(i - 1), isPart(i + 1) else { return c }
            return nil
        }
    }

    /// A text node of white space only (spaces, tabs, line feeds, carriage returns, form feeds).
    static func isWhiteSpaceOnly(_ node: NNElement) -> Bool {
        guard let t = node.text else { return false }
        return t.utf8.allSatisfy { $0 == 0x20 || $0 == 0x0A || $0 == 0x09 || $0 == 0x0D || $0 == 0x0C }
    }

    /// Sets what the table replaces on a part's box; true when it changed (the box's style is applied again).
    @discardableResult
    private func setPart(_ box: NNBox, borders: [NNTableBorder]?, cell: Bool = false, padding: Bool = false, wrapper: Bool = false) -> Bool {
        let part = box.tablePart
        guard part.borders != borders || part.dropsMargins != cell || part.dropsPadding != padding || part.wrapper != wrapper else { return false }
        box.tablePart.borders = borders
        box.tablePart.dropsMargins = cell
        box.tablePart.dropsPadding = padding
        box.tablePart.wrapper = wrapper
        box.placement = nil
        return true
    }

    /// Applies a box's style again after its table changed what it replaces (the box was already synced at `place`).
    private func reapply(_ el: NNElement, _ box: NNBox, place: NNYoga.Placement?) {
        guard let computed = el.style, let place else { return }
        let s = box.tablePart.adjust(computed)
        box.placement = place
        NNYoga.apply(s, to: box.yoga, place)
        box.view.apply(s, table: styles)
    }
}

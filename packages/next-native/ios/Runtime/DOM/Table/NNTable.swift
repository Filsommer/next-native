// CSS table layout on top of Yoga, which has none (CSS 2.1 §17; column widths as in CSS Tables 3 §3.9, which Chrome
// follows). The table is a measured Yoga leaf. Row groups and rows are plain boxes the table positions, and every
// cell is a Yoga root laid out at its columns' width and its rows' height.
//
// * Column widths: `table-layout: auto` sizes columns from the cells' min-content and max-content widths (and
//   specified widths); `fixed` (with a table width) from the first row only. A row group that is a virtual list
//   (DOM/Virtual) contributes only its first `sample` rows, and its table then keeps the widths it measured while rows
//   scroll, sort or filter; see `NNTable.measureColumns`.
// * Borders: `border-collapse: collapse` resolves each grid line's winning border (CSS 2.1 §17.6.2.1) and gives each
//   cell half of it on each side, as its layout and painted border; the table gets the outer halves. Rows and row
//   groups never paint borders (they have none in the separated model, and lend theirs to cells when collapsed).
// * Vertical alignment: `vertical-align: middle | bottom` adds the free space to the cell's top padding; `baseline`
//   and the others align to the top.
// * Anonymous table objects (CSS 2.1 §17.2.1): other boxes directly in a table or row group are wrapped in anonymous
//   rows, other boxes in a row in anonymous cells (consecutive ones together); white space between table parts is not
//   rendered.
// * Captions: a table with captions is a table wrapper box (the element's box: captions, margins) around the table
//   box (`frame`: border, padding, background, row groups), as in CSS 2.1 §17.4.
// * Column elements: `<col>`/`<colgroup>` widths count as a cell's specified width with that min-content width in the
//   columns they span (CSS Tables 3 §3.8); a fixed table takes them before its first row's.
// Not done: row backgrounds in the border-spacing gaps, rows spanning rows of a virtual
// row group.

import UIKit
import yoga

/// A cell of a row: its box and where it sits in the table's grid.
struct NNTableCell {
    let box: NNBox
    var col = 0
    let colSpan: Int
    var rowSpan: Int
    /// The cell's own style for collapsed borders (an anonymous cell has none: CSS 2.1 §17.2.1).
    var style: NNComputedStyle? { box.isAnonymous ? nil : box.owner?.style }
}

/// What a table sets on its parts' boxes: a row's cells, a cell's layout caches, and the borders and padding it
/// replaces (`NNTablePart.adjust` applies them to the computed style before it reaches Yoga and the view).
struct NNTablePart {
    var cells: [NNTableCell] = []
    /// Borders that replace the computed ones (top, right, bottom, left), nil when the style's own are used.
    var borders: [NNTableBorder]?
    /// Collapsed tables have no padding; cells have no margins.
    var dropsPadding = false
    var dropsMargins = false
    /// The table wrapper box of a table with captions: its frame box (`NNTable.frame`) has the border, padding and
    /// background instead.
    var wrapper = false
    /// An anonymous row or cell (CSS 2.1 §17.2.1): the children of its parent element it wraps.
    var content: [NNElement] = []
    /// Cells: max-content and natural (at a width) border-box sizes, valid while the Yoga node stays clean, and the
    /// size and alignment offset of the last placement.
    var maxContent: CGFloat?
    var natural: CGSize?
    var placed: CGSize?
    var alignOffset: CGFloat = 0
    /// The top padding `alignOffset` left on the node: another one there is the style's, applied again since.
    var alignPadding: Float = 0
    /// What the bottom padding gave back of `alignOffset`, so that the content box is moved, not shortened (NNTable.place).
    var alignBottom: CGFloat = 0
    /// Its last placement laid out an absolute box whose containing block is outside it (NNBox.foreignBlock): that
    /// block can move or resize while the cell keeps its size, so the cell is laid out on every placement.
    var holdsForeign = false

    func adjust(_ s: NNComputedStyle) -> NNComputedStyle {
        guard borders != nil || dropsPadding || dropsMargins || wrapper else { return s }
        var s = s
        if let borders {
            for (i, b) in borders.enumerated() {
                s[NNTableBorder.widths[i]] = .number(Double(b.width))
                if let c = b.color { s[NNTableBorder.colors[i]] = .color(c) }
            }
            for (i, b) in borders.enumerated() { s[NNProp.borderStyles[i]] = .keyword(b.style) }
            // collapsed borders: no corner rounds them (CSS Backgrounds 3 §5.4: `border-radius` does not apply to a table
            // whose borders collapse; Chrome 158 squares its cells' collapsed borders too: a Tailwind `rounded-lg` table draws
            // a square border). Only the border layer: the radius still rounds the background, box-shadow, outline and clip
            // of the table and of its cells (a `rounded-l` / `rounded-r` pill row of filled cells). NNBoxView.squaresBorder
        }
        if dropsPadding { for p in [NNProp.paddingTop, .paddingRight, .paddingBottom, .paddingLeft] { s[p] = .number(0) } }
        if dropsMargins { for p in [NNProp.marginTop, .marginRight, .marginBottom, .marginLeft] { s[p] = .number(0) } }
        if wrapper {
            for p in Self.tableBoxProps { s[p] = NNComputedStyle.initial[p] }
            // a px height and min-height are the table box's (CSS 2.1 §17.4: captions add to them; NNTable.frameMinHeight)
            for p in [NNProp.height, .minHeight] where s[p].number != nil { s[p] = NNComputedStyle.initial[p] }
            for p in NNTableBorder.widths { s[p] = .number(0) } // the initial width is `medium`
        }
        return s
    }

    /// What the table box of a table with captions takes from the table's style (CSS 2.1 §17.4: the wrapper keeps
    /// position, margins and the effects that apply to the captions too).
    static func frameStyle(_ table: NNComputedStyle) -> NNComputedStyle {
        var s = NNComputedStyle.initial
        for p in tableBoxProps + [.boxSizing, .colorFilter, .transitionProperty, .transitionDuration, .transitionDelay,
                                  .transitionTimingFunction] { s[p] = table[p] }
        return s
    }

    private static let tableBoxProps: [NNProp] = [
        .paddingTop, .paddingRight, .paddingBottom, .paddingLeft, .borderTopWidth, .borderRightWidth, .borderBottomWidth,
        .borderLeftWidth, .borderTopStyle, .borderRightStyle, .borderBottomStyle, .borderLeftStyle, .borderTopColor, .borderRightColor, .borderBottomColor, .borderLeftColor,
        .borderTopLeftRadius, .borderTopRightRadius, .borderBottomRightRadius, .borderBottomLeftRadius, .backgroundColor,
        .backgroundImage, .boxShadow,
    ]
}

/// One side of a box's border as the collapsing model compares them.
struct NNTableBorder: Equatable {
    static let widths: [NNProp] = [.borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth]
    static let colors: [NNProp] = [.borderTopColor, .borderRightColor, .borderBottomColor, .borderLeftColor]
    static let none = NNTableBorder(width: 0, style: "none", color: nil, origin: 0)
    private static let styleRank = ["double": 8, "solid": 7, "dashed": 6, "dotted": 5, "ridge": 4, "outset": 3, "groove": 2, "inset": 1]

    var width: CGFloat
    var style: String
    var color: NNColor?
    /// Cell 4, row 3, row group 2, table 1: on a tie the more specific box wins.
    var origin: Int

    init(width: CGFloat, style: String, color: NNColor?, origin: Int) {
        self.width = width; self.style = style; self.color = color; self.origin = origin
    }

    init(_ s: NNComputedStyle?, side: Int, origin: Int) {
        guard let s else { self = .none; return }
        let style = s[NNProp.borderStyles[side]].keyword ?? "none"
        self.init(width: style == "none" || style == "hidden" ? 0 : CGFloat(s[Self.widths[side]].number ?? 0), style: style,
                  color: s[Self.colors[side]].color, origin: origin)
    }

    /// CSS 2.1 §17.6.2.1: `hidden` wins, then the wider border, then the style, then the more specific box; an earlier
    /// candidate (further up or left) keeps a full tie.
    func beats(_ other: NNTableBorder) -> Bool {
        if style == "hidden" || other.style == "hidden" { return style == "hidden" && other.style != "hidden" }
        if width != other.width { return width > other.width }
        let a = Self.styleRank[style] ?? 0, b = Self.styleRank[other.style] ?? 0
        return a != b ? a > b : origin > other.origin
    }

    static func winner(_ candidates: [NNTableBorder]) -> NNTableBorder {
        candidates.dropFirst().reduce(candidates.first ?? .none) { $1.beats($0) ? $1 : $0 }
    }

    /// The half on one side of the grid line.
    var half: NNTableBorder { var h = self; h.width /= 2; return h }
}

/// A row as its neighbours see it when borders collapse: its style, its cells and, across a row group boundary, its
/// group's style.
struct NNTableRowContext {
    var row: NNComputedStyle?
    var cells: [NNTableCell] = []
    var group: NNComputedStyle?

    func cell(at col: Int) -> NNTableCell? { cells.first { $0.col <= col && col < $0.col + $0.colSpan } }
}

final class NNTable {
    /// Rows of a virtual row group measured for column widths.
    static let sample = 32

    struct Section {
        let box: NNBox
        /// Rows the table lays out itself (empty for a virtual row group: its list builds and places rows).
        var rows: [NNBox]
        let list: NNVirtualList?
    }

    private struct Column {
        var min: CGFloat = 0
        var max: CGFloat = 0
        /// Specified width (px): a constrained column.
        var fixed: CGFloat?
        var percent: CGFloat?
    }

    weak var box: NNBox?
    /// Boxes of the anonymous row groups around rows placed directly in the table (kept across syncs).
    var anonymousGroups: [NNBox] = []
    /// Boxes of the anonymous rows around other boxes directly in the table or in a row group (kept across syncs).
    var anonymousRows: [NNBox] = []
    /// A table with captions: the table box inside the element's box (the wrapper), holding the row groups and painting
    /// the table's border and background, so captions sit outside them (`NNTablePart.wrapper`).
    var frame: NNBox?
    /// The frame's padding and border (zero without a frame: then they are the table box's own, which Yoga applies).
    var frameInsets = UIEdgeInsets.zero
    private(set) var sections: [Section] = []
    private(set) var captions: [(box: NNBox, bottom: Bool)] = []
    private(set) var columnCount = 0
    private(set) var collapse = false
    /// `border-spacing` (separated borders; zero when collapsed).
    private(set) var spacing = CGSize.zero
    private var fixedLayout = false
    private var specifiedWidth: NNStyleValue = .keyword("auto")
    /// The table's height is not `auto`: percentages in the cells of rows that grow resolve (NNDocument.tableBasis).
    private var specifiedHeight = false
    /// Horizontal padding and border of the table box, or of its frame (for a percentage width and its minimum width).
    var edges: CGFloat = 0
    /// A percentage `min-width` (nil: none) and the minimum it last gave the table box (NNDocument.applyTableMinWidth).
    var minWidthPercent: CGFloat?
    var appliedMinWidth: CGFloat = 0
    /// A percentage width against a container whose width depends on its content (a `w-fit` root around react-day-picker's
    /// `w-full` grid: NNDocument.placement's `definite` is false): while that container is sized the percentage behaves
    /// as auto (CSS Sizing 3 §5.2.1, cyclic percentages), then it resolves against the container's final width: a 100 %
    /// table is stretched to it (syncTable; its exact measure). Another percentage stays auto (Yoga reuses the at-most
    /// measure of the container's sizing pass for the final one; Chrome takes that percentage of the final width).
    var cyclicPercent = false
    /// The content height (captions, grid and the frame's edges) of the last measure, before rows grow into a taller
    /// box, and the minimum height it last gave the table box (NNDocument.resolveTableHeights; 0: none).
    private(set) var naturalHeight: CGFloat = 0
    var appliedMinHeight: CGFloat = 0
    /// A table with captions: the px height (or min-height) of its table box, which the wrapper does not take
    /// (`NNTablePart.wrapper`; WPT table-as-item-stretch-cross-size-3: a 90 px table with a 10 px caption is 100 tall).
    var frameMinHeight: CGFloat = 0

    private var columns: [Column] = []
    /// The widths of the column elements (`<col>`, `<colgroup>`) per column, set by every sync (nil: auto).
    var columnWidths: [(fixed: CGFloat?, percent: CGFloat?)] = []
    private var sampleKey: [Int] = []
    private var sampleColumns: [Column] = []
    private(set) var widths: [CGFloat] = []
    private var columnX: [CGFloat] = []
    private var measuredFor: CGFloat?
    private var rowHeights: [ObjectIdentifier: CGFloat] = [:]
    private var sectionHeights: [CGFloat] = []
    private var captionHeights: [CGFloat] = []

    var gridWidth: CGFloat { widths.reduce(0, +) + spacing.width * CGFloat(max(widths.count - 1, 0)) }

    /// What the agent tree shows of the table: its layout, border model and column widths, and where those came from.
    var inspection: [String: Any] {
        let virtual = sections.contains { $0.list != nil }
        return ["layout": fixedLayout ? "fixed" : "auto", "borders": collapse ? "collapse" : "separate",
                "columns": widths.map { ($0 * 10).rounded() / 10 },
                "columnsFrom": fixedLayout ? "first row" : virtual ? "rows laid out + first \(Self.sample) virtual rows (kept)" : "all rows"]
    }
    /// The table's min-content width (columns at their minimum).
    var minContentWidth: CGFloat {
        max(columns.reduce(0) { $0 + $1.min } + spacing.width * CGFloat(columns.count + 1), captionMinimum - frameInsets.left - frameInsets.right)
    }

    // MARK: - Structure (rebuilt by every sync of the table)

    func begin(style s: NNComputedStyle) {
        collapse = s[.borderCollapse].keyword == "collapse"
        spacing = collapse ? .zero : CGSize(width: s[.borderSpacingX].number ?? 0, height: s[.borderSpacingY].number ?? 0)
        specifiedWidth = s[.width]
        specifiedHeight = s[.height] != .keyword("auto")
        fixedLayout = s[.tableLayout].keyword == "fixed" && s[.width].keyword != "auto"
        sections = []
        captions = []
        columnCount = 0
    }

    func addCaption(_ box: NNBox, bottom: Bool) { captions.append((box, bottom)) }

    func addSection(_ box: NNBox, rows: [NNBox], list: NNVirtualList?) { sections.append(Section(box: box, rows: rows, list: list)) }

    /// Places a row group's cells in grid columns: a cell skips the columns that cells of the rows above still span.
    static func placeCells(_ rows: [[NNTableCell]]) -> [[NNTableCell]] {
        var spanned: [Int] = [] // rows still covered, per column
        return rows.enumerated().map { r, cells in
            var col = 0
            let placed = cells.map { cell -> NNTableCell in
                var c = cell
                while col < spanned.count, spanned[col] > 0 { col += 1 }
                c.col = col
                if c.rowSpan == 0 { c.rowSpan = rows.count - r } // rowspan="0": to the end of the group
                c.rowSpan = min(c.rowSpan, rows.count - r)
                while spanned.count < col + c.colSpan { spanned.append(0) }
                for i in col..<(col + c.colSpan) { spanned[i] = c.rowSpan }
                col += c.colSpan
                return c
            }
            spanned = spanned.map { max($0 - 1, 0) }
            return placed
        }
    }

    func noteColumns(_ cells: [NNTableCell]) {
        columnCount = max(columnCount, cells.map { $0.col + $0.colSpan }.max() ?? 0)
    }

    /// The rows next to a virtual row group (nil: the table's edge), for its first and last rows' collapsed borders.
    var neighbors: [ObjectIdentifier: (above: NNTableRowContext?, below: NNTableRowContext?)] = [:]

    /// Collapsed borders of one row's cells (CSS 2.1 §17.6.2): each cell edge's winner among the cell, the cell across
    /// the edge and, on the edges they share, the rows, row groups and the table. `above`/`below` nil: the table's edge;
    /// with a `group`: across a row group boundary. Returns the full winners (top, right, bottom, left) per cell.
    static func collapse(_ row: NNTableRowContext, above: NNTableRowContext?, below: NNTableRowContext?,
                         table: NNComputedStyle, columns: Int) -> [[NNTableBorder]] {
        let crossesAbove = above == nil || above?.group != nil, crossesBelow = below == nil || below?.group != nil
        return row.cells.map { cell in
            let s = cell.style
            func own(_ side: Int) -> [NNTableBorder] { [NNTableBorder(s, side: side, origin: 4), NNTableBorder(row.row, side: side, origin: 3)] }
            var top: [NNTableBorder] = [], bottom: [NNTableBorder] = []
            if let above {
                top += [NNTableBorder(above.cell(at: cell.col)?.style, side: 2, origin: 4), NNTableBorder(above.row, side: 2, origin: 3),
                        NNTableBorder(above.group, side: 2, origin: 2)]
            } else {
                top.append(NNTableBorder(table, side: 0, origin: 1))
            }
            if crossesAbove { top.append(NNTableBorder(row.group, side: 0, origin: 2)) }
            top += own(0)
            bottom += own(2)
            if crossesBelow { bottom.append(NNTableBorder(row.group, side: 2, origin: 2)) }
            if let below {
                bottom += [NNTableBorder(below.cell(at: cell.col)?.style, side: 0, origin: 4), NNTableBorder(below.row, side: 0, origin: 3),
                           NNTableBorder(below.group, side: 0, origin: 2)]
            } else {
                bottom.append(NNTableBorder(table, side: 2, origin: 1))
            }
            var left = [NNTableBorder(s, side: 3, origin: 4)], right = [NNTableBorder(s, side: 1, origin: 4)]
            if cell.col == 0 {
                left = [NNTableBorder(table, side: 3, origin: 1), NNTableBorder(row.group, side: 3, origin: 2),
                        NNTableBorder(row.row, side: 3, origin: 3)] + left
            } else if let neighbor = row.cell(at: cell.col - 1) {
                left.insert(NNTableBorder(neighbor.style, side: 1, origin: 4), at: 0)
            }
            if cell.col + cell.colSpan >= columns {
                right += [NNTableBorder(row.row, side: 1, origin: 3), NNTableBorder(row.group, side: 1, origin: 2),
                          NNTableBorder(table, side: 1, origin: 1)]
            } else if let neighbor = row.cell(at: cell.col + cell.colSpan) {
                right.append(NNTableBorder(neighbor.style, side: 3, origin: 4))
            }
            return [top, right, bottom, left].map(NNTableBorder.winner)
        }
    }

    // MARK: - Columns

    /// Min/max content of every column: from the rows the table lays out (every sync), and from the first `sample` rows
    /// of each virtual row group, measured once for a table shape (column count, row groups) and then kept, so columns
    /// do not move while those rows scroll, sort or filter. Fixed layout: the first row's specified widths.
    func measureColumns() {
        let virtual = sections.compactMap(\.list)
        if fixedLayout {
            let first = sections.first { !$0.rows.isEmpty || $0.list != nil }
            let row = first?.rows.first?.tablePart.cells ?? first?.list?.sampleRows(1).first?.box?.tablePart.cells ?? []
            var cols = [Column](repeating: Column(), count: columnCount)
            for cell in row where cell.col + cell.colSpan <= cols.count { // a spanning cell's width is split evenly
                let (fixed, percent) = Self.specifiedWidth(cell.box)
                for c in cell.col..<(cell.col + cell.colSpan) {
                    cols[c].fixed = fixed.map { $0 / CGFloat(cell.colSpan) }
                    cols[c].percent = percent.map { $0 / CGFloat(cell.colSpan) }
                }
            }
            for (c, w) in columnWidths.prefix(cols.count).enumerated() where w.fixed != nil || w.percent != nil { // the column elements first
                (cols[c].fixed, cols[c].percent) = w
            }
            for i in cols.indices { cols[i].min = cols[i].fixed ?? 0 } // lengths can make the table wider than its specified width
            columns = cols
            measuredFor = nil
            return
        }
        if !virtual.isEmpty {
            let key = virtual.map { ObjectIdentifier($0).hashValue }
            if key != sampleKey {
                sampleKey = key
                let rows = virtual.flatMap { $0.sampleRows(Self.sample).compactMap { $0.box?.tablePart.cells } } // notes their columns
                sampleColumns = accumulate(rows)
            }
            columnCount = max(columnCount, sampleColumns.count)
        }
        var cols = accumulate(sections.flatMap { $0.rows.map(\.tablePart.cells) })
        for (c, w) in columnWidths.prefix(cols.count).enumerated() { // a column element: as a cell of that width
            if let f = w.fixed { cols[c].min = max(cols[c].min, f); cols[c].max = max(cols[c].max, f); cols[c].fixed = max(cols[c].fixed ?? 0, f) }
            if let p = w.percent { cols[c].percent = max(cols[c].percent ?? 0, p) }
        }
        if !virtual.isEmpty {
            for (i, c) in sampleColumns.enumerated() {
                cols[i].min = max(cols[i].min, c.min)
                cols[i].max = max(cols[i].max, c.max)
                cols[i].fixed = [cols[i].fixed, c.fixed].compactMap { $0 }.max()
                cols[i].percent = [cols[i].percent, c.percent].compactMap { $0 }.max()
            }
        }
        if cols.map(\.min) != columns.map(\.min) || cols.map(\.max) != columns.map(\.max) { measuredFor = nil }
        columns = cols
    }

    /// Column contributions of rows' cells: single-column cells first, then cells spanning columns widen the columns
    /// they span when those are narrower (CSS 2.1 §17.5.2.2), in proportion to their max-content widths.
    private func accumulate(_ rows: [[NNTableCell]]) -> [Column] {
        var cols = [Column](repeating: Column(), count: columnCount)
        var spanning: [NNTableCell] = []
        for cell in rows.joined() {
            guard cell.colSpan == 1 else { spanning.append(cell); continue }
            guard cell.col < cols.count else { continue }
            let (lo, hi, fixed, percent) = contributions(cell.box)
            cols[cell.col].min = max(cols[cell.col].min, lo)
            cols[cell.col].max = max(cols[cell.col].max, hi)
            if let fixed { cols[cell.col].fixed = max(cols[cell.col].fixed ?? 0, fixed) }
            if let percent { cols[cell.col].percent = max(cols[cell.col].percent ?? 0, percent) }
        }
        for cell in spanning where cell.col + cell.colSpan <= cols.count {
            let range = cell.col..<(cell.col + cell.colSpan)
            let (lo, hi, _, _) = contributions(cell.box)
            let gaps = spacing.width * CGFloat(cell.colSpan - 1)
            for (need, path) in [(lo - gaps, \Column.min), (hi - gaps, \Column.max)] {
                let have = range.reduce(CGFloat(0)) { $0 + cols[$1][keyPath: path] }
                guard need > have else { continue }
                let weights = range.map { cols[$0].max }
                let total = weights.reduce(0, +)
                for (i, c) in range.enumerated() {
                    cols[c][keyPath: path] += (need - have) * (total > 0 ? weights[i] / total : 1 / CGFloat(range.count))
                }
            }
            for c in range { cols[c].max = max(cols[c].max, cols[c].min) }
        }
        return cols
    }

    /// A cell's contribution to its column: min-content and max-content border-box widths, and its specified width
    /// (px, as a border-box width: a content-box cell's padding and border count) or percentage. The px width is not a
    /// minimum (CSS Tables 3 §3.9.2, as Chrome 156: cells of `width: 60px / 800px` in a 300 px box are squeezed to
    /// 21 / 279; CSS 2.1 §17.5.2.2's "W is the minimum cell width" is not what browsers do); a px `min-width` is (Chrome:
    /// a `min-width: 800px` cell keeps 800 and the table overflows its box).
    /// A px `max-width` caps all three (as Chrome: Tailwind's `max-w-0 truncate` cell takes the width the other columns
    /// leave, not its text's), never below the cell's padding and border.
    private func contributions(_ cell: NNBox) -> (CGFloat, CGFloat, CGFloat?, CGFloat?) {
        var lo = Self.minContent(cell)
        var (fixed, percent) = Self.specifiedWidth(cell)
        let s = cell.view.style ?? cell.owner?.style
        let px = { (p: NNProp) in CGFloat(s?[p].number ?? 0) }
        let edges = px(.paddingLeft) + px(.paddingRight) + px(.borderLeftWidth) + px(.borderRightWidth)
        let contentBox = s?[.boxSizing].keyword != "border-box"
        if let m = s?[.minWidth].number { lo = max(lo, CGFloat(m) + (contentBox ? edges : 0)) }
        fixed = fixed.map { max($0 + (contentBox ? edges : 0), lo) }
        var hi = max(lo, fixed ?? Self.maxContent(cell))
        if let s, let m = s[.maxWidth].number {
            let cap = max(CGFloat(m) + (contentBox ? edges : 0), edges)
            (lo, hi, fixed) = (min(lo, cap), min(hi, cap), fixed.map { min($0, cap) })
        }
        return (lo, hi, fixed, percent)
    }

    /// A cell's specified width: px, or a percentage of the table.
    private static func specifiedWidth(_ cell: NNBox) -> (CGFloat?, CGFloat?) {
        switch (cell.view.style ?? cell.owner?.style)?[.width] {
        case .number(let w)?: return (CGFloat(w), nil)
        case .percent(let p)?: return (nil, CGFloat(p))
        default: return (nil, nil)
        }
    }

    /// Column widths for a content width of `available` (CSS Tables 3 §3.9.3: the min-content, min-content-percentage,
    /// min-content-specified and max-content sizing guesses, interpolated; space beyond the max-content guess goes to
    /// auto columns, else to constrained ones, else to percentage ones, in proportion to their widths).
    /// The content width the table's `width` asks for, nil when auto.
    private func specifiedContent(available: CGFloat) -> CGFloat? {
        switch specifiedWidth {
        case .number(let w): return CGFloat(w) - edges
        case .percent(let p): return (available + edges) * CGFloat(p) / 100 - edges
        // `calc(100% - 32px)` (NNStyleValue's %/px sum): of the containing block's width as a percentage is
        case .list(let l) where l.count == 2: if case .percent(let p) = l[0], case .number(let px) = l[1] {
            return (available + edges) * CGFloat(p) / 100 + CGFloat(px) - edges } else { return nil }
        default: return nil
        }
    }

    private func distribute(available: CGFloat) -> [CGFloat] {
        let n = columns.count
        guard n > 0 else { return [] }
        let gaps = spacing.width * CGFloat(n + 1)
        let target: CGFloat
        let specified = specifiedContent(available: available)
        let assignable = (specified ?? available) - gaps
        if fixedLayout {
            // Lengths have priority. Scale percentages together only if they would overflow the space left
            // after lengths and gaps. With spare space grow auto columns, then lengths, then percentages.
            var lengths: CGFloat = 0, percent: CGFloat = 0, autos = 0
            for c in columns {
                if let px = c.fixed { lengths += px }
                else if let p = c.percent, p > 0 { percent += p }
                else { autos += 1 }
            }
            let room = max(0, assignable - lengths)
            let share = autos == 0 && lengths == 0 && percent > 0 ? room : min(room, percent / 100 * max(assignable, 0))
            let free = room - share
            return columns.map { c in
                if let px = c.fixed {
                    if autos > 0 { return px }
                    return lengths > 0 ? px + free * px / lengths : free / CGFloat(n)
                }
                if let p = c.percent, p > 0 { return share * p / percent }
                return free / CGFloat(autos)
            }
        }
        let minGuess = columns.map(\.min)
        let pct = columns.map { c in c.percent.map { max(c.min, $0 / 100 * assignable) } ?? c.min }
        let spec = zip(columns, pct).map { c, p in c.percent == nil && c.fixed != nil ? c.max : p }
        let maxGuess = zip(columns, spec).map { c, s in c.percent == nil && c.fixed == nil ? c.max : s }
        let sumMax = maxGuess.reduce(0, +)
        // the used min-width is the larger of the columns' minimum and CAPMIN (CSS Tables 3 §3.9.1): the captions'
        // min-content widths (margin boxes) less the spacing and the table box's padding and border
        let gridMin = max(minGuess.reduce(0, +), captionMinimum - gaps - frameInsets.left - frameInsets.right)
        if let specified { target = max(specified - gaps, gridMin) }
        else { target = max(gridMin, min(assignable, sumMax)) }
        let guesses = [minGuess, pct, spec, maxGuess]
        if target <= minGuess.reduce(0, +) { return minGuess }
        for (a, b) in zip(guesses, guesses.dropFirst()) {
            let sa = a.reduce(0, +), sb = b.reduce(0, +)
            guard target <= sb else { continue }
            let t = sb > sa ? (target - sa) / (sb - sa) : 0
            return zip(a, b).map { $0 + ($1 - $0) * t }
        }
        // wider than every column's max-content
        var w = maxGuess
        let extra = target - sumMax
        let autos = columns.indices.filter { columns[$0].fixed == nil && columns[$0].percent == nil }
        let fixeds = columns.indices.filter { columns[$0].fixed != nil && columns[$0].percent == nil }
        let percents = columns.indices.filter { columns[$0].percent != nil }
        for group in [autos, fixeds, percents] where !group.isEmpty {
            let weights = group.map { group == percents ? columns[$0].percent ?? 0 : w[$0] }
            let total = weights.reduce(0, +)
            for (i, c) in group.enumerated() { w[c] += extra * (total > 0 ? weights[i] / total : 1 / CGFloat(group.count)) }
            return w
        }
        return w
    }

    // MARK: - Layout

    /// The table's content size (grid and captions) for a content width of `available` (`exact`: the table box is
    /// that wide, and its columns fill it).
    func measure(contentWidth available: CGFloat, exact: Bool = false) -> CGSize {
        let framed = frameInsets.left + frameInsets.right
        let avail = available.isFinite && available < .greatestFiniteMagnitude ? available - framed : sumOfMax
        let specified = specifiedWidth
        if exact { specifiedWidth = .number(Double(avail + edges)) }
        else if cyclicPercent { specifiedWidth = .keyword("auto") }
        let new = distribute(available: avail)
        // a table without columns is as wide as its width (Chrome: an empty `display: table` 100 px wide is 100 px wide;
        // WPT transform3d-perspective-008)
        let bare = new.isEmpty ? specifiedContent(available: avail).map { max($0, 0) } : nil
        specifiedWidth = specified
        if new != widths {
            widths = new
            for list in sections.compactMap(\.list) { list.remeasure() }
        }
        var x = spacing.width
        columnX = widths.map { w in defer { x += w + spacing.width }; return x }
        let width = (bare ?? gridWidth + spacing.width * (widths.isEmpty ? 0 : 2)) + framed
        measuredFor = width
        captionHeights = captions.map { Self.blockHeight($0.box, width: width) }
        rowHeights = [:]
        sectionHeights = sections.map { section in
            if let list = section.list { return CGFloat(list.size(forWidth: gridWidth).height) }
            let heights = rowHeights(section.rows)
            for (row, h) in zip(section.rows, heights) { rowHeights[ObjectIdentifier(row)] = h }
            return heights.reduce(0, +) + spacing.height * CGFloat(max(section.rows.count - 1, 0))
        }
        naturalHeight = captionHeights.reduce(0, +) + max(frameHeight, frameMinHeight)
        return CGSize(width: width, height: naturalHeight)
    }

    /// A table box taller than its rows (a `height`, or stretched as a flex item) gives the extra height to its rows
    /// (CSS 2.1 §17.5.3; Tables 3 §3.10.2, as Chrome: in proportion to their heights, equally when they have none), those
    /// of its bodies when it has any. Virtual groups distribute their share through their height index.
    private func growRows(to height: CGFloat) {
        var extra = height - frameHeight
        for section in sections { section.list?.fitTableRows(to: 0) }
        guard extra > 0.5 else { return }
        let bodies = sections.filter { !["table-header-group", "table-footer-group"].contains($0.box.isAnonymous ? "" : $0.box.owner?.style?.display ?? "") }
        let grown = bodies.contains { !$0.rows.isEmpty || ($0.list?.rowCount ?? 0) > 0 } ? bodies : sections
        let rows = grown.flatMap(\.rows)
        let lists = grown.compactMap(\.list)
        let virtualCount = lists.reduce(0) { $0 + $1.rowCount }
        let virtualHeight = lists.reduce(CGFloat.zero) { $0 + $1.naturalRowsHeight }
        guard !rows.isEmpty || virtualCount > 0 else { return }
        // The sizes below are for this placement only. A second layout at the same width can be shorter.
        measuredFor = nil
        let height = { (row: NNBox) in self.rowHeights[ObjectIdentifier(row)] ?? 0 }
        // a percentage height (the row's, or a cell's) is of the grown rows' height together, taken first (Blink's
        // DistributeExcessBlockSizbrokerws, step 1; no more than 100 % of it together: the first rows keep theirs)
        let basis = rows.reduce(extra + virtualHeight + spacing.height * CGFloat(rows.count + virtualCount - 1)) { $0 + height($1) }
        var left: CGFloat = 100
        let deficits = rows.map { row -> CGFloat in
            let p = min(Self.percentHeight(row), left)
            left -= p
            return max(p / 100 * basis - height(row), 0)
        }
        let deficit = deficits.reduce(0, +)
        if deficit > 0 {
            let given = min(deficit, extra)
            for (row, d) in zip(rows, deficits) { rowHeights[ObjectIdentifier(row)] = height(row) + given * d / deficit }
            extra -= given
        }
        // as Chrome (Tables 3 §3.10.2's open distribution): the rows without a specified height (theirs or a cell's) that
        // have content first, in proportion to their heights; else the empty rows, equally; else all of them, in
        // proportion (a 320 px `inline-table` of 64 / auto / 64 rows: the middle one takes the 192, WPT
        // border-image-repeat-round-stretch-001's reference)
        let constrained = { (row: NNBox) in
            Self.specifiedHeight(row) > 0 || Self.percentHeight(row) > 0 || row.tablePart.cells.contains { Self.specifiedHeight($0.box) > 0 }
        }
        if extra > 0 {
            var targets = rows.filter { !constrained($0) && height($0) > 0 }
            if targets.isEmpty && virtualHeight == 0 { targets = rows.filter { height($0) <= 0 } }
            if targets.isEmpty && virtualCount == 0 { targets = rows }
            let total = targets.reduce(virtualHeight) { $0 + height($1) }
            let count = CGFloat(targets.count + virtualCount)
            // Blink floors each proportional share to 1/64 px. The last eligible row takes the remainder.
            // Match Android's range of exact 1/64 px positions. Keep spans, zero or percentage heights,
            // fractional sizes and multiple sections on the existing path.
            func simple(_ box: NNBox) -> Bool {
                guard !box.isAnonymous, let value = (box.view.style ?? box.owner?.style)?[.height] else { return false }
                guard let px = value.number else { return value.keyword == "auto" }
                return px > 0 && px == px.rounded()
            }
            let exact = sections.count == 1 && lists.isEmpty && spacing.height == 0 && left == 100
                && basis > 0 && basis <= 262144 && extra == extra.rounded() && rows.allSatisfy { row in
                    let h = height(row), cells = row.tablePart.cells
                    return h > 0 && h == h.rounded() && simple(row) && !cells.isEmpty
                        && cells.allSatisfy { $0.rowSpan == 1 && simple($0.box) }
                }
            let units = exact ? Int64(extra) * 64 : 0
            var remaining = units
            for row in targets {
                let h = height(row)
                let share: CGFloat
                if exact {
                    let part = row === targets.last ? remaining : units * Int64(h) / Int64(total)
                    remaining -= part
                    share = CGFloat(part) / 64
                } else {
                    share = extra * (total > 0 ? h / total : 1 / count)
                }
                rowHeights[ObjectIdentifier(row)] = h + share
            }
            for list in lists {
                let h = list.naturalRowsHeight
                let share = extra * (total > 0 ? h / total : CGFloat(list.rowCount) / count)
                list.fitTableRows(to: h + share)
            }
        }
        sectionHeights = sections.map { section in
            section.list?.tableHeight
                ?? (section.rows.reduce(0) { $0 + (rowHeights[ObjectIdentifier($1)] ?? 0) } + spacing.height * CGFloat(max(section.rows.count - 1, 0)))
        }
    }

    /// CAPMIN (CSS Tables 3 §3.9.1): the largest min-content width of the captions' margin boxes (0 without captions);
    /// the table box is at least that wide (Chrome: a 120 px word in the caption of a 40 px column makes the table 120).
    private var captionMinimum: CGFloat {
        captions.reduce(0) { m, c in
            let s = c.box.owner?.style
            return max(m, NNIntrinsic.minContentWidth(c.box) + CGFloat((s?[.marginLeft].number ?? 0) + (s?[.marginRight].number ?? 0)))
        }
    }

    private var sumOfMax: CGFloat { columns.reduce(0) { $0 + $1.max } + spacing.width * CGFloat(columns.count + 1) }

    /// Height of the grid with its spacing, plus the frame's padding and border.
    private var frameHeight: CGFloat {
        let grid = sections.isEmpty ? 0 : sectionHeights.reduce(0, +) + spacing.height * CGFloat(sections.count + 1)
        return grid + frameInsets.top + frameInsets.bottom
    }

    /// Positions captions, row groups, rows and cells inside `content` (the table box's content rect); returns the
    /// bottom of the content.
    func applyLayout(content: CGRect) -> CGFloat {
        laidOutFor = content.size
        if let measured = measuredFor, abs(measured - content.width) < 0.5 {} else { _ = measure(contentWidth: content.width, exact: true) }
        growRows(to: content.height - captionHeights.reduce(0, +))
        var y = content.minY
        let width = content.width
        for (i, caption) in captions.enumerated() where !caption.bottom {
            YGNodeCalculateLayout(caption.box.yoga, Float(width), .nan, .LTR)
            caption.box.applyLayout(origin: CGPoint(x: content.minX, y: y))
            y += captionHeights[safe: i] ?? 0
        }
        // the row groups sit in the frame (its coordinates) when there is one
        var gridY = y, gridX = content.minX
        if let frame {
            frame.place(CGRect(x: content.minX, y: y, width: width, height: frameHeight))
            y += frameHeight
            (gridX, gridY) = (frameInsets.left, frameInsets.top)
        }
        if !sections.isEmpty { gridY += spacing.height }
        gridX += columnX.first ?? 0
        for (i, section) in sections.enumerated() {
            let height = sectionHeights[safe: i] ?? 0
            section.box.place(CGRect(x: gridX, y: gridY, width: gridWidth, height: height).shifted(relativeShift(section.box)))
            if section.list == nil {
                var rowY: CGFloat = 0
                for (r, row) in section.rows.enumerated() {
                    let h = rowHeights[ObjectIdentifier(row)] ?? 0
                    placeRow(row, frame: CGRect(x: 0, y: rowY, width: gridWidth, height: h), group: (r, section.rows))
                    rowY += h + spacing.height
                }
            }
            gridY += height + spacing.height
        }
        if frame == nil { y = gridY }
        for (i, caption) in captions.enumerated() where caption.bottom {
            YGNodeCalculateLayout(caption.box.yoga, Float(width), .nan, .LTR)
            caption.box.applyLayout(origin: CGPoint(x: content.minX, y: y))
            y += captionHeights[safe: i] ?? 0
        }
        return y
    }

    /// The content size of the last `applyLayout` (`firstBaseline` lays the parts out first when it is another).
    private var laidOutFor: CGSize?

    /// The table's first baseline, from its box's border-box top (CSS 2.1 §17.5.3, CSS Tables 3 §3.10.1, as Chrome): its
    /// first row's, the lowest first baseline of the row's cells aligned to `baseline` (their content's: NNIntrinsic),
    /// else the bottom of the lowest cell's content box; nil without a row (the caller synthesizes one). An inline-table on
    /// a line, a table as a baseline-aligned flex item. `size`: the table box's border-box size; Yoga asks a flex item's
    /// baseline before the item's own layout, so the parts are laid out at that size first when they are not.
    func firstBaseline(size: CGSize) -> CGFloat? {
        guard let box, let section = sections.first(where: { !$0.rows.isEmpty }), let row = section.rows.first else { return nil }
        let inset = { (e: YGEdge) in CGFloat(YGNodeLayoutGetPadding(box.yoga, e) + YGNodeLayoutGetBorder(box.yoga, e)) }
        let content = CGRect(origin: .zero, size: size).inset(by: UIEdgeInsets(top: inset(.top), left: inset(.left), bottom: inset(.bottom), right: inset(.right)))
        if laidOutFor != content.size { _ = applyLayout(content: content) }
        // the row's top in the table box (relative offsets are not part of the layout: CSS Position 3 §3.4)
        let top = (frame?.layoutFrame.minY ?? 0) + section.box.layoutFrame.minY - relativeShift(section.box).y + row.layoutFrame.minY - relativeShift(row).y
        var baseline: CGFloat?, bottom: CGFloat = 0
        for cell in row.tablePart.cells {
            let c = cell.box, y = c.layoutFrame.minY - relativeShift(c).y // a relative cell's place before its shift
            if (c.view.style ?? c.owner?.style)?[.verticalAlign].keyword ?? "baseline" == "baseline", let b = NNIntrinsic.firstBaseline(c) {
                baseline = max(baseline ?? 0, y + b)
            }
            bottom = max(bottom, y + c.layoutFrame.height - CGFloat(YGNodeLayoutGetPadding(c.yoga, .bottom) + YGNodeLayoutGetBorder(c.yoga, .bottom)) - c.tablePart.alignBottom)
        }
        return top + (baseline ?? bottom)
    }

    /// Heights of rows laid out together (row spans grow the last row they span).
    private func rowHeights(_ rows: [NNBox]) -> [CGFloat] {
        var heights = rows.map { row in
            row.tablePart.cells.filter { $0.rowSpan <= 1 }.reduce(Self.specifiedHeight(row)) { max($0, natural($1)) }
        }
        for (r, row) in rows.enumerated() {
            for cell in row.tablePart.cells where cell.rowSpan > 1 && r + cell.rowSpan <= rows.count {
                let have = heights[r..<(r + cell.rowSpan)].reduce(0, +) + spacing.height * CGFloat(cell.rowSpan - 1)
                let need = natural(cell)
                if need > have { heights[r + cell.rowSpan - 1] += need - have }
            }
        }
        return heights
    }

    /// Height of a single row (rows of a virtual row group).
    func rowHeight(_ row: NNBox) -> CGFloat {
        row.tablePart.cells.reduce(Self.specifiedHeight(row)) { max($0, natural($1)) }
    }

    /// Lays out a row at `frame` (its group's coordinates) and its cells inside it. `group`: the row's index in its
    /// group and the group's rows, for cells spanning rows.
    func placeRow(_ row: NNBox, frame: CGRect, group: (index: Int, rows: [NNBox])? = nil) {
        row.place(frame.shifted(relativeShift(row)))
        for cell in row.tablePart.cells {
            var height = frame.height
            if cell.rowSpan > 1, let (index, rows) = group, index + cell.rowSpan <= rows.count {
                height = rows[index..<(index + cell.rowSpan)].reduce(0) { $0 + (rowHeights[ObjectIdentifier($1)] ?? 0) }
                    + spacing.height * CGFloat(cell.rowSpan - 1)
            }
            // an rtl table's columns run from the right (CSS 2.1 §17.5: the column order follows the table's direction)
            let x = cellX(cell) - (columnX.first ?? 0)
            place(cell.box, in: CGRect(x: rtl ? gridWidth - x - cellWidth(cell) : x, y: 0, width: cellWidth(cell), height: height))
        }
        row.view.contentExtent = frame.size
    }

    /// A `position: relative` row group, row or cell is shifted by its insets once the table has placed it (CSS Position
    /// 3 §3.4: relative positioning applies to table parts, as in Chrome): its cells move with it, and so do their absolute
    /// descendants. `left` wins over `right` (in an rtl table `right`), `top` over `bottom`; percentages resolve against the
    /// table's grid, `top`/`bottom` ones against the parent's (the table's, a row group's, a row's) specified height
    /// when it is a length, not its used height (CSS 2.1 §9.3.2 with §10.5: against an auto height they are auto; Chrome,
    /// WPT position-relative-011…013). Sticky parts: NNPositioning.updateSticky.
    private func relativeShift(_ part: NNBox) -> CGPoint {
        guard !part.isAnonymous, let s = part.owner?.style, s[.position].keyword == "relative" else { return .zero }
        let height = part.owner?.parent?.style?[.height].number.map { CGFloat($0) } ?? .nan
        func px(_ v: NNStyleValue, _ basis: CGFloat) -> CGFloat? {
            switch v { case .number(let n): CGFloat(n); case .percent(let p) where !basis.isNaN: CGFloat(p) / 100 * basis; default: nil }
        }
        let left = px(s[.left], gridWidth), right = px(s[.right], gridWidth).map { -$0 }
        return CGPoint(x: (rtl ? right ?? left : left ?? right) ?? 0, y: px(s[.top], height) ?? px(s[.bottom], height).map { -$0 } ?? 0)
    }

    private func cellX(_ cell: NNTableCell) -> CGFloat { columnX[safe: cell.col] ?? 0 }
    private var rtl: Bool { box?.owner?.style?.isRTL == true }

    private func cellWidth(_ cell: NNTableCell) -> CGFloat {
        let end = min(cell.col + cell.colSpan, widths.count)
        guard cell.col < end else { return 0 }
        return widths[cell.col..<end].reduce(0, +) + spacing.width * CGFloat(end - cell.col - 1)
    }

    // MARK: - Cells

    /// The height a cell needs: its content's, at least its specified height as a border-box height (`height` sizes the
    /// content box unless `box-sizing: border-box`, CSS Tables 3 §3.10.4 with Sizing 3: an empty `height: 60px` cell with
    /// 1 px padding and 4 px collapsed borders is 66 px tall in Chrome, WPT ttwf-reftest-borderRadius).
    private func natural(_ cell: NNTableCell) -> CGFloat {
        let content = contentHeight(cell) // lays the cell out: its padding and (collapsed) borders below are current
        var specified = Self.specifiedHeight(cell.box)
        if specified > 0, (cell.box.view.style ?? cell.box.owner?.style)?[.boxSizing].keyword != "border-box" {
            let y = cell.box.yoga
            specified += CGFloat(YGNodeLayoutGetPadding(y, .top) + YGNodeLayoutGetPadding(y, .bottom) + YGNodeLayoutGetBorder(y, .top) + YGNodeLayoutGetBorder(y, .bottom))
                - cell.box.tablePart.alignOffset + cell.box.tablePart.alignBottom // (the paddings carry the vertical-align offset once placed)
        }
        return max(content, specified)
    }

    /// Border-box height of a cell's content at its column width (what `vertical-align` aligns).
    private func contentHeight(_ cell: NNTableCell) -> CGFloat {
        let box = cell.box, width = cellWidth(cell)
        if YGNodeIsDirty(box.yoga) { Self.invalidate(box) }
        if let n = box.tablePart.natural, n.width == width { return n.height }
        prepareForMeasuring(box)
        YGNodeStyleSetWidth(box.yoga, Float(width))
        YGNodeCalculateLayout(box.yoga, Float(width), .nan, .LTR)
        let height = CGFloat(YGNodeLayoutGetHeight(box.yoga))
        box.tablePart.natural = CGSize(width: width, height: height)
        box.tablePart.placed = nil
        return height
    }

    /// Lays the cell out to fill `frame` (row coordinates), its content aligned per `vertical-align`. Its height is
    /// definite for its content's percentages when it is a length, or when the row grew in a table whose height is not
    /// auto (NNDocument.tableBasis); else the cell is as tall as the row through a minimum height.
    private func place(_ box: NNBox, in frame: CGRect) {
        let natural = box.tablePart.natural?.height ?? frame.height
        let style = box.view.style ?? box.owner?.style, align = style?[.verticalAlign].keyword
        let aligned = { (content: CGFloat) in max(frame.height - content, 0) * (align == "middle" ? 0.5 : align == "bottom" ? 1 : 0) }
        var offset = aligned(natural)
        let definite = !box.isAnonymous && style?[.height].number != nil || specifiedHeight && frame.height > natural + 0.01
        // percentage children resolve only now: aligned by the height they come out at (`h-full` fills the cell)
        let percent = definite && offset > 0 && box.kind == .container && box.items.contains { !$0.isOutOfFlow && ($0.owner?.style).map(NNDocument.hasPercentHeight) == true }
        let target = CGSize(width: frame.width, height: frame.height)
        // a `position: relative` cell is shifted as rows are (relativeShift), not by its Yoga root's own offset
        let shift = relativeShift(box)
        if box.tablePart.placed == target, percent || box.tablePart.alignOffset == offset, !box.tablePart.holdsForeign, !YGNodeIsDirty(box.yoga) {
            box.place(CGRect(origin: CGPoint(x: frame.minX + shift.x, y: frame.minY + shift.y), size: box.layoutFrame.size))
            return
        }
        YGNodeStyleSetWidth(box.yoga, Float(frame.width))
        YGNodeStyleSetMinHeight(box.yoga, definite ? .nan : Float(frame.height))
        if definite { YGNodeStyleSetHeight(box.yoga, Float(frame.height)) } else { YGNodeStyleSetHeightAuto(box.yoga) }
        let layout = { YGNodeCalculateLayout(box.yoga, Float(frame.width), definite ? Float(frame.height) : .nan, .LTR) }
        if percent {
            Self.setAlignOffset(box, 0)
            layout()
            let bottom = box.items.filter { !$0.isOutOfFlow }.reduce(Float(0)) {
                max($0, YGNodeLayoutGetTop($1.yoga) + YGNodeLayoutGetHeight($1.yoga) + YGNodeLayoutGetMargin($1.yoga, .bottom))
            }
            offset = aligned(CGFloat(bottom + YGNodeLayoutGetPadding(box.yoga, .bottom) + YGNodeLayoutGetBorder(box.yoga, .bottom)))
        }
        // the content box those percentages are of keeps its height, moved down in the cell, which is its absolute
        // descendants' containing block as it is: what the top padding takes the bottom one gives back
        Self.setAlignOffset(box, offset, bottom: percent ? offset : 0)
        layout()
        let foreign = NNBox.foreignLayouts
        box.applyLayout(origin: CGPoint(x: frame.minX + shift.x - CGFloat(YGNodeLayoutGetLeft(box.yoga)),
                                        y: frame.minY + shift.y - CGFloat(YGNodeLayoutGetTop(box.yoga))))
        box.tablePart.holdsForeign = NNBox.foreignLayouts != foreign
        box.tablePart.placed = target
    }

    /// The cell's own sizing for measuring: auto height, its own top padding, border-box sizes.
    private func prepareForMeasuring(_ box: NNBox) {
        Self.setAlignOffset(box, 0)
        YGNodeStyleSetHeightAuto(box.yoga)
        YGNodeStyleSetBoxSizing(box.yoga, .borderBox)
        YGNodeStyleSetMinHeight(box.yoga, .nan)
        YGNodeStyleSetMaxHeight(box.yoga, .nan)
    }

    private static func setAlignOffset(_ box: NNBox, _ offset: CGFloat, bottom: CGFloat = 0) {
        let padding = YGNodeStyleGetPadding(box.yoga, .top)
        guard padding.unit == .point || padding.unit == .undefined else { return } // percentage padding: not aligned
        let value = padding.unit == .point ? padding.value : 0
        if value != box.tablePart.alignPadding { (box.tablePart.alignOffset, box.tablePart.alignBottom) = (0, 0) } // (a class or the environment changed)
        let end = YGNodeStyleGetPadding(box.yoga, .bottom)
        if box.tablePart.alignBottom != bottom, end.unit == .point || end.unit == .undefined {
            YGNodeStyleSetPadding(box.yoga, .bottom, (end.unit == .point ? end.value : 0) - Float(bottom - box.tablePart.alignBottom)) // (may be negative)
            box.tablePart.alignBottom = bottom
        }
        guard box.tablePart.alignOffset != offset else { return }
        YGNodeStyleSetPadding(box.yoga, .top, value + Float(offset - box.tablePart.alignOffset))
        box.tablePart.alignOffset = offset
        box.tablePart.alignPadding = YGNodeStyleGetPadding(box.yoga, .top).value
    }

    /// The cell's Yoga node changed (content, style): forget what was measured.
    private static func invalidate(_ box: NNBox) {
        box.tablePart.natural = nil
        box.tablePart.maxContent = nil
        box.tablePart.placed = nil
    }

    private static func maxContent(_ box: NNBox) -> CGFloat {
        if YGNodeIsDirty(box.yoga) { invalidate(box) }
        if let m = box.tablePart.maxContent { return m }
        setAlignOffset(box, 0)
        YGNodeStyleSetWidthAuto(box.yoga)
        YGNodeStyleSetHeightAuto(box.yoga)
        YGNodeStyleSetMinWidth(box.yoga, .nan)
        YGNodeStyleSetMaxWidth(box.yoga, .nan)
        YGNodeCalculateLayout(box.yoga, .nan, .nan, .LTR)
        let width = CGFloat(YGNodeLayoutGetWidth(box.yoga))
        box.tablePart.maxContent = width
        box.tablePart.natural = nil
        box.tablePart.placed = nil
        return width
    }

    private static func minContent(_ box: NNBox) -> CGFloat { NNIntrinsic.minContentWidth(box, ownWidth: false) }

    private static func specifiedHeight(_ box: NNBox) -> CGFloat {
        CGFloat((box.view.style ?? box.owner?.style)?[.height].number ?? 0)
    }

    /// A row's percentage height: its own, or the largest of its cells' (0: none).
    private static func percentHeight(_ row: NNBox) -> CGFloat {
        let own = { (box: NNBox) -> CGFloat in if !box.isAnonymous, case .percent(let p)? = (box.view.style ?? box.owner?.style)?[.height] { return CGFloat(p) }; return 0 }
        return row.tablePart.cells.filter { $0.rowSpan <= 1 }.reduce(own(row)) { max($0, own($1.box)) }
    }

    /// Height of a caption laid out at `width`.
    private static func blockHeight(_ box: NNBox, width: CGFloat) -> CGFloat {
        YGNodeCalculateLayout(box.yoga, Float(width), .nan, .LTR)
        return CGFloat(YGNodeLayoutGetHeight(box.yoga) + YGNodeLayoutGetMargin(box.yoga, .top) + YGNodeLayoutGetMargin(box.yoga, .bottom))
    }
}

extension NNTable: NNVirtualRowLayout {
    var rowGap: Double { Double(spacing.height) }

    func measure(_ row: NNBox) -> Double { Double(rowHeight(row)) }

    func needsMeasure(_ row: NNBox) -> Bool {
        row.tablePart.cells.contains { YGNodeIsDirty($0.box.yoga) || $0.box.tablePart.natural?.width != cellWidth($0) }
    }

    func place(_ row: NNBox, at origin: CGPoint, extent: Double) {
        placeRow(row, frame: CGRect(x: origin.x, y: origin.y, width: gridWidth, height: CGFloat(extent)))
    }

    func listResized() {
        guard let box else { return }
        measuredFor = nil
        YGNodeMarkDirty(box.yoga)
    }
}

private extension CGRect {
    func shifted(_ p: CGPoint) -> CGRect { offsetBy(dx: p.x, dy: p.y) }
}

extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}

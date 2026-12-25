// CSS grid on top of Yoga (which has none): the grid container is a measured Yoga leaf, its items are Yoga roots
// laid out into their grid areas. Covers what Tailwind apps use: grid-cols-N (repeat(N, minmax(0, 1fr))), fixed,
// %, fr and auto tracks, repeat(auto-fill|auto-fit), col-span/row-span and line placement, gaps, implicit rows
// from grid-auto-rows, row auto-flow (sparse), and justify/align-items/-self.
// `grid-template-columns: subgrid`: a grid item that is a grid itself lays its items out on the columns it spans of
// its parent; its items' max-content widths size those columns (with its padding and border at the edges), as in CSS.
// `grid-template-rows: subgrid` likewise: its items' heights (at their columns' widths) size the parent's rows it spans,
// with its padding and border on its edge rows and half its own gap's difference from the parent's in between (Grid 2
// §9); nested subgrids pass theirs up. Line names on a subgrid are not taken.
// Simplifications: `auto` tracks use the items' max-content size (shrunk toward their min-content when they overflow),
// a bare `1fr` (minmax(auto, 1fr)) is at least its items' min-content, column auto-flow and dense packing place like
// row flow; subgrid items count with their max-content only.

import UIKit
import yoga

struct NNGridLayout {
    /// Content-box size: the given width and the height of all rows.
    let size: CGSize
    /// Each item's grid area, in content-box coordinates (same order as the items).
    let areas: [CGRect]
    /// Its lines and line names: its absolutely positioned children's grid areas (Grid §9.1, NNBox.absoluteOrigin).
    let lines: NNGridLines
    let names: NNGridNames
    private let justifyItems: String
    private let alignItems: String
    /// Each item's rows (start, count), in the items' order (a row subgrid's contributions read its items').
    private let itemRows: [(start: Int, count: Int)]

    private struct Track { var min: Breadth; var max: Breadth }
    /// `fit`: fit-content(<length>)'s limit (a max only: min(max-content, max(auto, limit))).
    private enum Breadth: Equatable { case length(CGFloat), auto, fr(CGFloat), fit(CGFloat) }
    private struct Span { var start: Int; var count: Int }

    /// `subgrid`: the parent's columns the box spans, for a subgrid (`NNBox.subgridColumns`); `subgridRows` its rows
    /// for a row subgrid (`NNBox.subgridRows`).
    init(style s: NNComputedStyle, items: [NNBox], contentWidth width: CGFloat, contentHeight: CGFloat? = nil, subgrid: NNSubgridTracks? = nil,
         subgridRows: NNSubgridTracks? = nil) {
        // An undefined width (max-content: table cells, auto tracks, Yoga's `greatestFiniteMagnitude`) is indefinite:
        // columns size to their content, % tracks and repeat(auto-fill) resolve as with no width, as in CSS.
        let definiteWidth = width.isFinite && width < 1e9
        let w = definiteWidth ? width : 0
        let inherited = Self.isSubgrid(s) ? subgrid : nil
        // a subgrid uses its parent's column gap unless it sets its own
        let colGap = inherited.map { Self.hasLength(s[.columnGap]) ? Self.gap(s[.columnGap], basis: w) : $0.gap } ?? Self.gap(s[.columnGap], basis: w)
        let inheritedRows = Self.isRowSubgrid(s) ? subgridRows : nil
        // a row subgrid uses its parent's row gap unless it sets its own
        let rowGap = inheritedRows.map { Self.hasLength(s[.rowGap]) ? Self.gap(s[.rowGap], basis: 0) : $0.gap } ?? Self.gap(s[.rowGap], basis: 0)
        justifyItems = s[.justifyItems].keyword ?? "normal"
        alignItems = s[.alignItems].keyword ?? "normal"
        // content distribution (Box Alignment 3 §5.1): `normal` and `stretch` grow auto tracks into free space, the
        // others place the tracks in it
        let justifyContent = s[.justifyContent].keyword ?? "normal", alignContent = s[.alignContent].keyword ?? "normal"

        // (this layout repeats an auto repeat() once where the width is not definite, and in rows: so do its names)
        let names = NNGridNames(style: s, width: definiteWidth ? w : 0, height: 0)
        let autoColumns = Self.tracks(s[.gridAutoColumns], basis: w, gap: colGap)
        let autoRows = Self.tracks(s[.gridAutoRows], basis: 0, gap: rowGap)
        var columns = inherited?.sizes.map { Track(min: .length($0), max: .length($0)) }
            ?? Self.tracks(s[.gridTemplateColumns], basis: w, gap: colGap) + Self.areaTracks(names.columns, autoColumns)
        // (a row subgrid with no parent grid: `none`, Grid 2 §9)
        let rowTemplate = inheritedRows?.sizes.map { Track(min: .length($0), max: .length($0)) }
            ?? (Self.isRowSubgrid(s) ? [] : Self.tracks(s[.gridTemplateRows], basis: 0, gap: rowGap)) + Self.areaTracks(names.rows, autoRows)

        // 1. placement (row auto-flow, sparse)
        let explicitColumns = max(columns.count, 1)
        let placed = Self.placement(items, explicitColumns: explicitColumns, explicitRows: rowTemplate.count, names: names)
        let columnCount = max(explicitColumns, placed.map { $0.col.start + $0.col.count }.max() ?? 0)
        while columns.count < columnCount { columns.append(autoColumns.isEmpty ? Track(min: .auto, max: .auto) : autoColumns[(columns.count - explicitColumns) % autoColumns.count]) }
        let rowCount = max(rowTemplate.count, placed.map { $0.row.start + $0.row.count }.max() ?? 0)
        var rows = rowTemplate
        while rows.count < rowCount { rows.append(autoRows.isEmpty ? Track(min: .auto, max: .auto) : autoRows[(rows.count - rowTemplate.count) % autoRows.count]) }

        // 2. column sizes: single-column items' max-content widths, and what subgrid items' items need
        var contributions: [CGFloat]?, minContributions: [CGFloat]?
        // items spanning several columns (not a column subgrid's) grow its auto columns before `normal` / `stretch` gives
        // them the free space (Grid §12.5.3 before §12.8): sized without the stretch first when there are any
        let spanningColumns = zip(items, placed).filter { $0.1.col.count > 1 && $0.1.col.start >= 0 && !Self.isSubgrid($0.0) }
        let stretchColumns = Self.stretches(justifyContent)
        var colSizes = Self.size(columns, available: w, gap: colGap, definite: definiteWidth, stretch: stretchColumns && spanningColumns.isEmpty, content: { index in
            if contributions == nil { contributions = Self.columnContributions(items, placed, count: columns.count) }
            return contributions![index]
        }, minContent: { index in
            if minContributions == nil { minContributions = Self.minContributions(items, placed, count: columns.count) }
            return minContributions![index]
        })
        if colSizes.count == 0 { colSizes = [w] }
        if !spanningColumns.isEmpty, colSizes.count == columns.count {
            for (item, p) in spanningColumns.sorted(by: { $0.1.col.count < $1.1.col.count }) where p.col.start + p.col.count <= colSizes.count {
                let range = p.col.start..<(p.col.start + p.col.count)
                let have = range.reduce(0) { $0 + colSizes[$1] } + colGap * CGFloat(p.col.count - 1)
                let grow = range.filter { columns[$0].max == .auto }
                var need = Self.maxContentWidth(item) - have
                if definiteWidth { need = min(need, w - colSizes.reduce(0, +) - colGap * CGFloat(colSizes.count - 1)) }
                if need > 0, !grow.isEmpty { for c in grow { colSizes[c] += need / CGFloat(grow.count) } }
            }
            if definiteWidth, stretchColumns, !columns.contains(where: { if case .fr = $0.max { return true }; return false }) {
                let grow = columns.indices.filter { columns[$0].max == .auto }
                let free = w - colSizes.reduce(0, +) - colGap * CGFloat(colSizes.count - 1)
                if free > 0, !grow.isEmpty { for c in grow { colSizes[c] += free / CGFloat(grow.count) } }
            }
        }
        let colFree = definiteWidth ? w - colSizes.reduce(0, +) - colGap * CGFloat(colSizes.count - 1) : 0
        var colStarts = Self.starts(colSizes, gap: colGap, distribute: justifyContent, free: colFree)
        // a subgrid with a gap of its own: its lines are the parent's, each moved in by half the difference between the
        // two gaps on the sides between its tracks, a track never below 0 (Grid 2 §9; WPT subgrid/grid-gap-012)
        if let inherited, colGap != inherited.gap, colSizes.count == inherited.sizes.count {
            let d = (colGap - inherited.gap) / 2, n = colSizes.count
            var at: CGFloat = 0
            for i in 0..<n {
                let start = at + (i > 0 ? d : 0), end = at + inherited.sizes[i] - (i < n - 1 ? d : 0)
                colStarts[i] = start; colSizes[i] = max(0, end - start)
                at += inherited.sizes[i] + inherited.gap
            }
        }
        func spanWidth(_ c: Span) -> CGFloat {
            guard c.count > 0, c.start + c.count <= colSizes.count else { return 0 }
            return colStarts[c.start + c.count - 1] + colSizes[c.start + c.count - 1] - colStarts[c.start]
        }
        // subgrid items get the columns they span, less their margin, padding and border at the edges (Grid 2 §9)
        for (item, p) in zip(items, placed) where Self.isSubgrid(item) && p.col.start + p.col.count <= colSizes.count {
            var sizes = Array(colSizes[p.col.start..<(p.col.start + p.col.count)])
            let (lead, trail) = Self.inlineEdges(item), m = Self.marginsPx(item)
            sizes[0] = max(0, sizes[0] - lead - m.left)
            sizes[sizes.count - 1] = max(0, sizes[sizes.count - 1] - trail - m.right)
            item.subgridColumns = NNSubgridTracks(sizes: sizes, gap: colGap)
        }

        // 3. row sizes from the items' heights at their area widths; a row subgrid's from its items' (rowContributions)
        var heights = [CGFloat](repeating: 0, count: items.count)
        var subRows: [Int: CGFloat] = [:], subSpans: [(start: Int, count: Int, height: CGFloat)] = []
        var group: [BaselineItem] = [] // baseline-aligned items by their start row (with a row subgrid's)
        for (i, item) in items.enumerated() {
            if Self.isRowSubgrid(item), placed[i].row.count > 0 {
                let c = Self.rowContributions(item, width: spanWidth(placed[i].col), count: placed[i].row.count, parentGap: rowGap)
                for (k, h) in c.rows.enumerated() { subRows[placed[i].row.start + k] = max(subRows[placed[i].row.start + k] ?? 0, h) }
                subSpans += c.spans.map { (placed[i].row.start + $0.start, $0.count, $0.height) }
                group += c.baseline.map { BaselineItem(box: $0.box, row: placed[i].row.start + $0.row, ascent: $0.ascent, extent: $0.extent) }
                continue
            }
            heights[i] = Self.height(item, width: spanWidth(placed[i].col), justifyItems: justifyItems)
            if inheritedRows == nil, Self.isBaselineAligned(item, alignItems) {
                group.append(BaselineItem(box: item, row: placed[i].row.start, ascent: Self.ascent(item), extent: -1))
            }
        }
        // baseline-sharing groups (Grid §11.5 step 1, Align 3 §9.3): in each row the items' baselines meet the largest
        // ascent, each moved down by the difference (its shim), which grows the row; a row subgrid's laid out by its parent
        // (whose rows they share: Grid 2 §9, WPT subgrid-baseline-003) keeps the shims it set. NNGridCpp: nn_grid.cpp.
        if inheritedRows == nil {
            var top: [Int: CGFloat] = [:]
            for b in group { top[b.row] = max(top[b.row] ?? -.greatestFiniteMagnitude, b.ascent) }
            for b in group {
                let shim = (top[b.row] ?? b.ascent) - b.ascent
                b.box.gridBaselineShim = shim
                if b.extent >= 0 { subRows[b.row] = max(subRows[b.row] ?? 0, b.extent + shim) }
                else if let i = items.firstIndex(where: { $0 === b.box }) { heights[i] += shim }
            }
        }
        let available = contentHeight.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
        let rowContent = { (index: Int) in
            max(zip(heights, placed).filter { $0.1.row.start == index && $0.1.row.count == 1 }.map(\.0).max() ?? 0, subRows[index] ?? 0)
        }
        // (`normal` / `stretch` grow the auto rows into the free space after the spanning items: Grid §12.5 before §12.8)
        var rowSizes = Self.size(rows, available: available ?? 0, gap: rowGap, definite: available != nil, stretch: false,
                                 content: rowContent, minContent: rowContent)
        // items spanning several rows grow their content-sized rows when they do not fit
        let spanning = placed.enumerated().filter { $0.element.row.count > 1 && !Self.isRowSubgrid(items[$0.offset]) }
            .map { (start: $0.element.row.start, count: $0.element.row.count, height: heights[$0.offset]) } + subSpans
        for p in spanning where p.start + p.count <= rowSizes.count {
            let range = p.start..<(p.start + p.count)
            let have = range.reduce(0) { $0 + rowSizes[$1] } + rowGap * CGFloat(p.count - 1)
            let flexible = range.filter { rows[$0].max != rows[$0].min || rows[$0].max == .auto }
            if p.height > have, !flexible.isEmpty {
                for r in flexible { rowSizes[r] += (p.height - have) / CGFloat(flexible.count) }
            }
        }
        if let available, Self.stretches(alignContent), !rows.contains(where: { if case .fr = $0.max { return true }; return false }) {
            let grow = rows.indices.filter { rows[$0].max == .auto }
            let free = available - rowSizes.reduce(0, +) - rowGap * CGFloat(max(rowSizes.count - 1, 0))
            if free > 0, !grow.isEmpty { for i in grow { rowSizes[i] += free / CGFloat(grow.count) } }
        }
        let rowFree = available.map { $0 - rowSizes.reduce(0, +) - rowGap * CGFloat(max(rowSizes.count - 1, 0)) } ?? 0
        var rowStarts = Self.starts(rowSizes, gap: rowGap, distribute: alignContent, free: rowFree)
        // a row subgrid with a gap of its own: its lines are the parent's, moved in as a column subgrid's are
        if let inheritedRows, rowGap != inheritedRows.gap, rowSizes.count == inheritedRows.sizes.count {
            let d = (rowGap - inheritedRows.gap) / 2, n = rowSizes.count
            var at: CGFloat = 0
            for i in 0..<n {
                let start = at + (i > 0 ? d : 0), end = at + inheritedRows.sizes[i] - (i < n - 1 ? d : 0)
                rowStarts[i] = start; rowSizes[i] = max(0, end - start)
                at += inheritedRows.sizes[i] + inheritedRows.gap
            }
        }
        // row subgrid items get the rows they span, less their margin, padding and border at the edges
        for (item, p) in zip(items, placed) where Self.isRowSubgrid(item) && p.row.count > 0 && p.row.start + p.row.count <= rowSizes.count {
            var sizes = Array(rowSizes[p.row.start..<(p.row.start + p.row.count)])
            let (top, bottom) = Self.blockEdges(item), m = Self.marginsPx(item)
            sizes[0] = max(0, sizes[0] - top - m.top)
            sizes[sizes.count - 1] = max(0, sizes[sizes.count - 1] - bottom - m.bottom)
            item.subgridRows = NNSubgridTracks(sizes: sizes, gap: rowGap)
        }

        areas = placed.map { p in
            let x = p.col.start < colStarts.count ? colStarts[p.col.start] : 0
            let y = p.row.start < rowStarts.count ? rowStarts[p.row.start] : 0
            let hgt = p.row.start + p.row.count <= rowSizes.count
                ? rowStarts[p.row.start + p.row.count - 1] + rowSizes[p.row.start + p.row.count - 1] - y : 0
            return CGRect(x: x, y: y, width: spanWidth(p.col), height: hgt)
        }
        let total = inheritedRows.map { $0.sizes.reduce(0, +) + $0.gap * CGFloat(max($0.sizes.count - 1, 0)) }
            ?? rowSizes.reduce(0, +) + rowGap * CGFloat(max(rowSizes.count - 1, 0))
        size = CGSize(width: definiteWidth ? w : colSizes.reduce(0, +) + colGap * CGFloat(max(colSizes.count - 1, 0)), height: total)
        // nn_grid_last_lines' format: no implicit tracks before the explicit grid here; each line's start and end edge
        func axis(_ starts: [CGFloat], _ sizes: [CGFloat], explicit: Int) -> [Float] {
            let n = min(starts.count, sizes.count)
            var out: [Float] = [0, Float(explicit), Float(n + 1)]
            for i in 0...n {
                let end = i > 0 ? starts[i - 1] + sizes[i - 1] : (n > 0 ? starts[0] : 0)
                out += [Float(i < n ? starts[i] : end), Float(end)]
            }
            return out
        }
        lines = NNGridLines(data: axis(colStarts, colSizes, explicit: explicitColumns) + axis(rowStarts, rowSizes, explicit: rowTemplate.count))
        self.names = names
        itemRows = placed.map { ($0.row.start, $0.row.count) }
    }

    /// Lays the item out inside its area (stretch or start/center/end per axis); returns the origin to apply its
    /// layout at.
    /// `rtl`: the grid's columns run from the right (the area is already mirrored), and so do start/end alignments.
    func place(_ item: NNBox, in area: CGRect, rtl: Bool = false) -> CGPoint {
        let s = item.isAnonymous ? nil : item.owner?.style
        let justify = Self.justification(s, justifyItems)
        let align = s?[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? alignItems
        // `normal` is `stretch` except for a replaced item with a natural size (an image, an svg), which is sized as a
        // block-level one: `start` (Grid §6.2)
        let stretchX = Self.stretchesItem(item, justify), stretchY = Self.stretchesItem(item, align)
        let autoHeight = s.map { $0[.height].number == nil && $0[.aspectRatio].number == nil } ?? true
        let width = stretchX ? area.width : min(Self.maxContentWidth(item), area.width)
        NNGridCpp.areaPaddings(item, s, basis: area.width) // (`calc(% + px)` paddings against the area)
        // A Yoga root with an auto size and a max size is sized at most that (Yoga replaces ownerWidth with maxWidth):
        // pin the clamped width (area width when stretched, or shrink-to-fit clamped to the area) for this layout.
        let fillX = width.isFinite && width < 1e9 && Self.fills(s, .width, .maxWidth), fillY = stretchY && autoHeight && Self.fills(s, .height, .maxHeight)
        if fillX, let s { YGNodeStyleSetWidth(item.yoga, Self.stretched(s, width, horizontal: true)) }
        if fillY, let s { YGNodeStyleSetHeight(item.yoga, Self.stretched(s, area.height, horizontal: false)) }
        // a percentage height against the area (with a ratio too: `aspect-[2/1] h-full justify-self-stretch` is the area's)
        var percentHeight = false
        if case .percent? = s?[.height] { percentHeight = true }
        let percent = NNGridCpp.areaHeights(item, s, basis: area.height)
        NNGridEngine.yogaLayouts += 1
        YGNodeCalculateLayout(item.yoga, Float(width), stretchY && autoHeight || percentHeight ? Float(area.height) : Self.aspectHeight(item, width: width), .LTR)
        if percent { NNGridCpp.areaHeights(item, s, basis: nil) }
        if fillX { YGNodeStyleSetWidthAuto(item.yoga) }
        if fillY { YGNodeStyleSetHeightAuto(item.yoga) }
        let used = CGSize(width: CGFloat(YGNodeLayoutGetWidth(item.yoga)) + Self.margins(item.yoga, .left, .right),
                          height: CGFloat(YGNodeLayoutGetHeight(item.yoga)) + Self.margins(item.yoga, .top, .bottom))
        let x = Self.offset(justify, free: area.width - used.width)
        // a baseline-aligned item: below its shim (the row's baseline-sharing group, set by the layout of its row)
        let shim = align == "baseline" || align == "first baseline" ? item.gridBaselineShim : 0
        return CGPoint(x: rtl ? area.maxX - used.width - x : area.minX + x,
                       y: area.minY + shim + Self.offset(align, free: area.height - used.height - shim))
    }

    // MARK: - Helpers

    /// Row auto-flow placement (sparse), in CSS's order (§8.5): items placed on both axes first, then items locked to a
    /// row, then the rest in document order with the cursor (an item with a definite column moves it down). Each item's
    /// column and row span, in the items' order.
    private static func placement(_ items: [NNBox], explicitColumns: Int, explicitRows: Int, names: NNGridNames? = nil) -> [(col: Span, row: Span)] {
        var placed = items.map { item -> (col: Span, row: Span) in
            let ist = item.isAnonymous ? nil : item.owner?.style
            let (c0, c1) = names?.lines(ist, column: true) ?? (ist?[.gridColumnStart], ist?[.gridColumnEnd])
            let (r0, r1) = names?.lines(ist, column: false) ?? (ist?[.gridRowStart], ist?[.gridRowEnd])
            return (Self.span(c0, c1, explicit: explicitColumns), Self.span(r0, r1, explicit: explicitRows))
        }
        var occupied: [[Bool]] = []
        var cursor = (row: 0, col: 0)
        func isFree(_ row: Int, _ col: Span) -> Bool {
            row >= occupied.count || (col.start..<(col.start + col.count)).allSatisfy { $0 >= occupied[row].count || !occupied[row][$0] }
        }
        func fits(_ row: Span, _ col: Span) -> Bool { (row.start..<(row.start + row.count)).allSatisfy { isFree($0, col) } }
        func occupy(_ p: (col: Span, row: Span)) {
            for rr in p.row.start..<(p.row.start + p.row.count) {
                while occupied.count <= rr { occupied.append([]) }
                while occupied[rr].count < p.col.start + p.col.count { occupied[rr].append(false) }
                for cc in p.col.start..<(p.col.start + p.col.count) { occupied[rr][cc] = true }
            }
        }
        for p in placed where p.col.start >= 0 && p.row.start >= 0 { occupy(p) }
        for i in placed.indices where placed[i].col.start < 0 && placed[i].row.start >= 0 {
            let (col, row) = placed[i]
            var c = 0
            while c + col.count <= explicitColumns, !fits(row, Span(start: c, count: col.count)) { c += 1 }
            placed[i].col.start = c + col.count <= explicitColumns ? c : 0
            occupy(placed[i])
        }
        for i in placed.indices where placed[i].row.start < 0 {
            let (col, row) = placed[i]
            if col.start >= 0 {
                var r = cursor.row + (col.start < cursor.col ? 1 : 0)
                while !fits(Span(start: r, count: row.count), col) { r += 1 }
                placed[i].row.start = r
                cursor = (r, col.start + col.count)
            } else {
                var (r, c) = cursor
                let width = max(explicitColumns, col.count) // a span wider than the grid adds implicit columns
                while true {
                    if c + col.count > width { r += 1; c = 0; continue }
                    if fits(Span(start: r, count: row.count), Span(start: c, count: col.count)) { break }
                    c += 1
                }
                placed[i].col.start = c; placed[i].row.start = r
                cursor = (r, c + col.count)
            }
            occupy(placed[i])
        }
        return placed
    }

    /// The grid's min-content width (its content box; Grid §11.5 under a min-content constraint): fixed tracks, the
    /// min-content contributions of its single-column items in `auto` (min-content, max-content) and bare `fr`
    /// (minmax(auto, fr)) columns, nothing for a `minmax(0, …)` one (Tailwind's grid-cols-N), and the gaps. A flex
    /// item's automatic minimum and a grid or table cell's minimum (NNIntrinsic.minContentWidth). Subgrids: 0.
    static func minContentWidth(style s: NNComputedStyle, items: [NNBox]) -> CGFloat {
        guard !isSubgrid(s) else { return 0 }
        let colGap = gap(s[.columnGap], basis: 0)
        let names = NNGridNames(style: s, width: 0, height: 0)
        let autoColumns = tracks(s[.gridAutoColumns], basis: 0, gap: colGap)
        var columns = tracks(s[.gridTemplateColumns], basis: 0, gap: colGap) + areaTracks(names.columns, autoColumns)
        let explicitColumns = max(columns.count, 1)
        let placed = placement(items, explicitColumns: explicitColumns, explicitRows: tracks(s[.gridTemplateRows], basis: 0, gap: 0).count + names.rows.areaTracks,
                               names: names)
        let columnCount = max(explicitColumns, placed.map { $0.col.start + $0.col.count }.max() ?? 0)
        while columns.count < columnCount { columns.append(autoColumns.isEmpty ? Track(min: .auto, max: .auto) : autoColumns[(columns.count - explicitColumns) % autoColumns.count]) }
        let mins = minContributions(items, placed, count: columns.count)
        var total = colGap * CGFloat(max(columns.count - 1, 0))
        for (i, t) in columns.enumerated() {
            switch t.min {
            case .length(let l): total += t.max == .auto ? max(l, mins[i]) : max(l, 0)
            default: total += mins[i]
            }
        }
        return total
    }

    static func isSubgrid(_ s: NNComputedStyle) -> Bool { s[.gridTemplateColumns].keyword == "subgrid" }
    static func isRowSubgrid(_ s: NNComputedStyle) -> Bool { s[.gridTemplateRows].keyword == "subgrid" }
    static func isAnySubgrid(_ s: NNComputedStyle) -> Bool { isSubgrid(s) || isRowSubgrid(s) }
    private static func isRowSubgrid(_ item: NNBox) -> Bool { item.kind == .grid && item.gridStyle.map(isRowSubgrid) == true }

    /// What a row subgrid `item` spanning `count` rows needs of them (Grid 2 §9): per row the tallest of its single-row
    /// items at their columns' widths (its own layout's), its top padding and border added on its first row and its
    /// bottom ones on its last, and half the difference of its own row gap from the parent's (`parentGap`) on each side
    /// between its rows; its items spanning rows as (start, count, height); a nested row subgrid's own.
    private static func rowContributions(_ item: NNBox, width: CGFloat, count: Int, parentGap: CGFloat)
        -> (rows: [CGFloat], spans: [(start: Int, count: Int, height: CGFloat)], baseline: [BaselineItem]) {
        var rows = [CGFloat](repeating: 0, count: count), spans: [(start: Int, count: Int, height: CGFloat)] = []
        var baseline: [BaselineItem] = []
        guard let s = item.gridStyle else { return (rows, spans, baseline) }
        let flow = item.items.filter { !$0.isOutOfFlow }
        let (lead, trail) = inlineEdges(item), (ml, mr, mt, mb) = marginsPx(item)
        let inner = NNGridLayout(style: s, items: flow, contentWidth: max(0, width - lead - trail - ml - mr), subgrid: item.subgridColumns,
                                 subgridRows: NNSubgridTracks(sizes: rows, gap: parentGap))
        let gap = hasLength(s[.rowGap]) ? Self.gap(s[.rowGap], basis: 0) : parentGap
        // (its margins too: the edge items' extra layer of margin is the subgrid's margin, border and padding)
        let (top, bottom) = blockEdges(item), d = (gap - parentGap) / 2
        let above = { (k: Int) in (k == 0 ? top + mt : 0) + (k > 0 ? d : 0) } // what row k of the parent has above the subgrid's row k
        let edges = { (k: Int) in above(k) + (k == count - 1 ? bottom + mb : 0) + (k < count - 1 ? d : 0) }
        let alignItems = s[.alignItems].keyword ?? "normal"
        for (j, sub) in flow.enumerated() where j < inner.itemRows.count {
            let (r0, n) = inner.itemRows[j]
            guard r0 >= 0, r0 + n <= count else { continue }
            if isRowSubgrid(sub) {
                let c = rowContributions(sub, width: inner.areas[j].width, count: n, parentGap: gap)
                for (k, h) in c.rows.enumerated() { rows[r0 + k] = max(rows[r0 + k], h) }
                spans += c.spans.map { (r0 + $0.start, $0.count, $0.height) }
                baseline += c.baseline.map { BaselineItem(box: $0.box, row: r0 + $0.row, ascent: $0.ascent + above(r0 + $0.row), extent: $0.extent + edges(r0 + $0.row)) }
                continue
            }
            let h = height(sub, width: inner.areas[j].width, justifyItems: inner.justifyItems)
            if n == 1 { rows[r0] = max(rows[r0], h) } else { spans.append((r0, n, h)) }
            if isBaselineAligned(sub, alignItems) {
                baseline.append(BaselineItem(box: sub, row: r0, ascent: above(r0) + ascent(sub), extent: n == 1 ? h + edges(r0) : -1))
            }
        }
        rows[0] += top + mt
        rows[count - 1] += bottom + mb
        for k in 0..<count { rows[k] = max(0, rows[k] + (k > 0 ? d : 0) + (k < count - 1 ? d : 0)) }
        return (rows, spans, baseline)
    }

    /// A baseline-aligned item (NNGridLayout's groups): its start row (the grid's), its ascent from that row's top (its
    /// margin, and the edges of the row subgrids around it on that row), and the height it gives that row with its edges
    /// (-1: its own grid's item, its height is the grid's own `heights`; or an item spanning rows).
    struct BaselineItem { let box: NNBox; let row: Int; let ascent: CGFloat; let extent: CGFloat }

    /// `align-self: baseline` (`first baseline`), else the grid's `align-items`, with no auto block margin (Align 3 §9.3).
    private static func isBaselineAligned(_ item: NNBox, _ alignItems: String) -> Bool {
        let s = item.isAnonymous ? nil : item.owner?.style
        let a = s?[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? alignItems
        return (a == "baseline" || a == "first baseline") && s?[.marginTop] != .keyword("auto") && s?[.marginBottom] != .keyword("auto")
    }

    /// The item's top margin plus its first baseline, its Yoga root laid out (`height`).
    private static func ascent(_ item: NNBox) -> CGFloat { CGFloat(NNBaseline(item.yoga)) + marginsPx(item).top }

    /// A box's px margins (left, right, top, bottom; percentages and auto count as 0).
    private static func marginsPx(_ item: NNBox) -> (left: CGFloat, right: CGFloat, top: CGFloat, bottom: CGFloat) {
        guard !item.isAnonymous, let s = item.owner?.style else { return (0, 0, 0, 0) }
        func px(_ p: NNProp) -> CGFloat { CGFloat(s[p].number ?? 0) }
        return (px(.marginLeft), px(.marginRight), px(.marginTop), px(.marginBottom))
    }

    /// A box's top and bottom padding + border from its style (percentages count as 0).
    private static func blockEdges(_ item: NNBox) -> (CGFloat, CGFloat) {
        guard !item.isAnonymous, let s = item.owner?.style else { return (0, 0) }
        func px(_ p: NNProp) -> CGFloat { CGFloat(s[p].number ?? 0) }
        return (px(.paddingTop) + px(.borderTopWidth), px(.paddingBottom) + px(.borderBottomWidth))
    }
    private static func isSubgrid(_ item: NNBox) -> Bool { item.kind == .grid && item.gridStyle.map(isSubgrid) == true }
    private static func hasLength(_ v: NNStyleValue) -> Bool {
        switch v { case .number, .percent: return true; default: return false }
    }

    /// The max-content width each of `count` columns needs: single-column items', and for subgrid items, their own
    /// items' in the columns they span (with the subgrid's margin, padding and border on its edge columns: Grid 2 §9;
    /// nested subgrids too).
    private static func columnContributions(_ items: [NNBox], _ placed: [(col: Span, row: Span)], count: Int) -> [CGFloat] {
        var need = [CGFloat](repeating: 0, count: count)
        for (item, p) in zip(items, placed) where p.col.start + p.col.count <= count {
            if isSubgrid(item) {
                let flow = item.items.filter { !$0.isOutOfFlow }
                var inner = columnContributions(flow, placement(flow, explicitColumns: p.col.count, explicitRows: 0), count: p.col.count)
                let (lead, trail) = inlineEdges(item), m = marginsPx(item)
                inner[0] += lead + m.left
                inner[inner.count - 1] += trail + m.right
                for (k, v) in inner.enumerated() { need[p.col.start + k] = max(need[p.col.start + k], v) }
            } else if p.col.count == 1 {
                need[p.col.start] = max(need[p.col.start], maxContentWidth(item))
            }
        }
        return need
    }

    /// The min-content width each of `count` columns needs from its single-column items (`min-width: auto` of a grid
    /// item: its longest word, a nowrap line, a fixed width).
    private static func minContributions(_ items: [NNBox], _ placed: [(col: Span, row: Span)], count: Int) -> [CGFloat] {
        var need = [CGFloat](repeating: 0, count: count)
        for (item, p) in zip(items, placed) where p.col.count == 1 && p.col.start < count && !isSubgrid(item) {
            let s = item.isAnonymous ? nil : item.owner?.style
            let margins = CGFloat((s?[.marginLeft].number ?? 0) + (s?[.marginRight].number ?? 0))
            need[p.col.start] = max(need[p.col.start], minimumWidth(item, s) + margins)
        }
        return need
    }

    /// An item's minimum contribution's border box (Grid §6.6): its `min-width`; for `auto`, its min-content width, or
    /// none for a scroll container (`overflow` other than visible or clip). Padding and border are its floor.
    private static func minimumWidth(_ item: NNBox, _ s: NNComputedStyle?) -> CGFloat {
        guard let s else { return NNIntrinsic.minContentWidth(item) }
        let (lead, trail) = inlineEdges(item)
        switch s[.minWidth] {
        case .number(let n): return max(CGFloat(n) + (s[.boxSizing].keyword == "content-box" ? lead + trail : 0), lead + trail)
        case .percent: return lead + trail
        default:
            let scrolls = [s[.overflowX], s[.overflowY]].contains { $0.keyword != "visible" && $0.keyword != "clip" }
            return scrolls ? lead + trail : NNIntrinsic.minContentWidth(item)
        }
    }

    /// A box's left and right padding + border from its style (before its layout; percentages count as 0).
    private static func inlineEdges(_ item: NNBox) -> (CGFloat, CGFloat) {
        guard !item.isAnonymous, let s = item.owner?.style else { return (0, 0) }
        func px(_ p: NNProp) -> CGFloat { CGFloat(s[p].number ?? 0) }
        return (px(.paddingLeft) + px(.borderLeftWidth), px(.paddingRight) + px(.borderRightWidth))
    }

    /// An auto size with a max size along an axis (a Yoga root sizes it at most the max: it would shrink-wrap). Only
    /// `auto` stretches (Box Alignment 3 §6.1): a sizing keyword (`w-fit`, `w-max`, `w-min`) keeps its own size.
    static func fills(_ s: NNComputedStyle?, _ size: NNProp, _ maxSize: NNProp) -> Bool {
        guard let s, s[size] == .keyword("auto") else { return false }
        switch s[maxSize] { case .number, .percent: return true; default: return false }
    }

    /// A stretched item's size along an axis (`basis`: its area): the area less the item's margins, clamped by its min and
    /// max sizes (percentages of the area).
    private static func stretched(_ s: NNComputedStyle, _ basis: CGFloat, horizontal: Bool) -> Float {
        func px(_ v: NNStyleValue) -> CGFloat? {
            switch v { case .number(let n): return CGFloat(n); case .percent(let p): return CGFloat(p) / 100 * basis; default: return nil }
        }
        let (a, b, lo, hi): (NNProp, NNProp, NNProp, NNProp) = horizontal ? (.marginLeft, .marginRight, .minWidth, .maxWidth)
            : (.marginTop, .marginBottom, .minHeight, .maxHeight)
        var size = basis - (px(s[a]) ?? 0) - (px(s[b]) ?? 0)
        if s[.boxSizing].keyword == "content-box" {
            size -= horizontal ? NNIntrinsic.horizontalEdges(s) : NNIntrinsic.verticalEdges(s)
        }
        if let m = px(s[hi]) { size = min(size, m) }
        if let m = px(s[lo]) { size = max(size, m) }
        return Float(max(size, 0))
    }

    /// Whether the content distribution grows auto tracks (`normal`, `stretch`).
    private static func stretches(_ k: String) -> Bool { k == "normal" || k == "stretch" }

    private static func offset(_ alignment: String, free: CGFloat) -> CGFloat {
        // `safe`: an overflowing item at the start (CSS Align 3 §4.4)
        if alignment.hasPrefix("safe ") { return free < 0 ? 0 : offset(NNYoga.unsafe(alignment), free: free) }
        switch alignment {
        case "center": return free / 2
        case "flex-end", "end", "self-end": return free
        default: return 0
        }
    }

    private static func gap(_ v: NNStyleValue, basis: CGFloat) -> CGFloat {
        switch v {
        case .number(let n): return CGFloat(n)
        case .percent(let p): return CGFloat(p) / 100 * basis
        default: return 0 // normal
        }
    }

    private static func breadth(_ v: NNStyleValue, basis: CGFloat) -> Breadth {
        switch v {
        case .number(let n): return .length(CGFloat(n))
        case .percent(let p): return .length(CGFloat(p) / 100 * basis)
        case .keyword(let k) where k.hasSuffix("fr"): return .fr(CGFloat(Double(k.dropLast(2)) ?? 1))
        default: return .auto // auto, min-content, max-content
        }
    }

    private static func track(_ v: NNStyleValue, basis: CGFloat) -> Track {
        if case .object(let o) = v, let lo = o["min"], let hi = o["max"] { return Track(min: breadth(lo, basis: basis), max: breadth(hi, basis: basis)) }
        if case .object(let o) = v, let limit = o["fitContent"], case .length(let l) = breadth(limit, basis: basis) { return Track(min: .auto, max: .fit(l)) }
        let b = breadth(v, basis: basis)
        if case .fr = b { return Track(min: .auto, max: b) } // bare fr = minmax(auto, fr)
        return Track(min: b, max: b)
    }

    private static func tracks(_ v: NNStyleValue, basis: CGFloat, gap: CGFloat) -> [Track] {
        NNGridNames.tracks(v).flatMap { t -> [Track] in
            guard case .object(let o) = t, o["repeat"] != nil, let list = o["tracks"]?.list else { return [track(t, basis: basis)] }
            // repeat(auto-fill | auto-fit, …): as many repetitions of fixed tracks as fit (auto-fit only differs
            // from auto-fill for empty repetitions, which this layout does not collapse)
            let one = list.map { track($0, basis: basis) }
            let fixed = one.reduce(CGFloat(0)) { acc, t in if case .length(let l) = t.min { return acc + max(l, 0) }; return acc }
            let per = fixed + gap * CGFloat(one.count)
            let count = per > 0 && basis > 0 ? max(1, Int(min((basis + gap) / per, 1000))) : 1
            return Array(repeating: one, count: count).flatMap { $0 }
        }
    }

    /// The explicit tracks `grid-template-areas` adds beyond the template, sized as implicit ones (grid-auto-*).
    private static func areaTracks(_ a: NNGridNames.Axis, _ auto: [Track]) -> [Track] {
        (0..<a.areaTracks).map { auto.isEmpty ? Track(min: .auto, max: .auto) : auto[$0 % auto.count] }
    }

    /// `start`/`end` grid lines → a span (start -1 = auto-placed).
    private static func span(_ start: NNStyleValue?, _ end: NNStyleValue?, explicit: Int) -> Span {
        func line(_ v: NNStyleValue?) -> Int? {
            guard let n = v?.number.map(Int.init) else { return nil }
            return n > 0 ? n - 1 : explicit + 1 + n // -1 = the last explicit line
        }
        func spanCount(_ v: NNStyleValue?) -> Int? { if case .object(let o)? = v { return o["span"]?.number.map(Int.init) }; return nil }
        switch (line(start), line(end)) {
        case (let s?, let e?): return Span(start: min(s, e), count: max(abs(e - s), 1))
        case (let s?, nil): return Span(start: s, count: spanCount(end) ?? 1)
        case (nil, let e?): let n = spanCount(start) ?? 1; return Span(start: max(e - n, 0), count: n)
        case (nil, nil): return Span(start: -1, count: max(spanCount(start) ?? spanCount(end) ?? 1, 1))
        }
    }

    /// Track sizing: fixed tracks, then content-sized (auto) tracks, then fr tracks share the remaining space.
    /// `content(i)` is the largest single-track item contribution of track i (max-content), `minContent(i)` its
    /// min-content one: the floor of a bare `fr` (minmax(auto, fr)), and how far an auto track gives way before the grid
    /// overflows.
    private static func size(_ tracks: [Track], available: CGFloat, gap: CGFloat, definite: Bool, stretch: Bool, content: (Int) -> CGFloat,
                             minContent: (Int) -> CGFloat) -> [CGFloat] {
        var sizes = [CGFloat](repeating: 0, count: tracks.count)
        var flex: [(Int, CGFloat)] = [], autos: [Int] = []
        // a fixed max (minmax(auto | <length>, <length>)): the track grows into free space up to it (Grid §12.6, maximize
        // tracks); fit-content(): content-sized up to its limit, not stretched by `normal`
        var limited: [(Int, CGFloat)] = [], fits = Set<Int>()
        for (i, t) in tracks.enumerated() {
            switch (t.min, t.max) {
            case (.length(let l), .length(let hi)):
                sizes[i] = l
                if hi > l { limited.append((i, hi)) }
            case (_, .fr(let f)):
                if case .length(let l) = t.min { sizes[i] = l } else if t.min == .auto, definite { sizes[i] = minContent(i) }
                flex.append((i, f))
            case (.auto, .length(let hi)): // the automatic minimum clamped by the fixed max (Grid §6.6)
                sizes[i] = min(minContent(i), hi)
                limited.append((i, hi))
            case (_, .fit(let hi)):
                sizes[i] = max(minContent(i), min(content(i), hi))
                autos.append(i); fits.insert(i)
            case (.length(let l), .auto): // minmax(<length>, auto): its content, at least the length
                sizes[i] = max(l, content(i))
                autos.append(i)
            default:
                sizes[i] = content(i)
                autos.append(i)
            }
        }
        let gaps = gap * CGFloat(max(tracks.count - 1, 0))
        if definite {
            var free = available - sizes.reduce(0, +) - gaps
            if free < 0, !autos.isEmpty { // auto tracks give way, down to their min-content, before the grid overflows
                let floors = autos.map { min(minContent($0), sizes[$0]) }
                let room = zip(autos, floors).reduce(CGFloat(0)) { $0 + sizes[$1.0] - $1.1 }
                let k = room > 0 ? max(0, (room + free) / room) : 0
                for (i, floor) in zip(autos, floors) { sizes[i] = floor + (sizes[i] - floor) * k }
                free = available - sizes.reduce(0, +) - gaps
            }
            var open = free > 0 ? limited.filter { sizes[$0.0] < $0.1 } : [] // maximize tracks: equal shares up to each max
            while free > 0.01, !open.isEmpty {
                let share = free / CGFloat(open.count)
                for (i, hi) in open { let add = min(share, hi - sizes[i]); sizes[i] += add; free -= add }
                open = open.filter { sizes[$0.0] < $0.1 - 0.01 }
            }
            if !flex.isEmpty {
                // the size of one fr (CSS): fr tracks whose minimum is more than their share keep it, the others share
                // what is left
                var leftover = free + flex.reduce(CGFloat(0)) { $0 + sizes[$1.0] }
                var flexible = flex
                while !flexible.isEmpty {
                    let unit = max(leftover, 0) / max(flexible.reduce(CGFloat(0)) { $0 + $1.1 }, 1)
                    let kept = flexible.filter { sizes[$0.0] > unit * $0.1 }
                    if kept.isEmpty { for (i, f) in flexible { sizes[i] = unit * f }; break }
                    for (i, _) in kept { leftover -= sizes[i] }
                    flexible.removeAll { p in kept.contains { $0.0 == p.0 } }
                }
            } else if free > 0, stretch, case let grow = autos.filter({ !fits.contains($0) }), !grow.isEmpty {
                for i in grow { sizes[i] += free / CGFloat(grow.count) } // `normal` content distribution stretches auto tracks
            }
        } else {
            for (i, hi) in limited { sizes[i] = max(sizes[i], hi) } // indefinite: the free space is infinite (§12.6)
            if !flex.isEmpty { // one fr is the largest content per flex factor
                let unit = flex.map { content($0.0) / max($0.1, 0.0001) }.max() ?? 0
                for (i, f) in flex { sizes[i] = max(sizes[i], unit * f) }
            }
        }
        return sizes
    }

    /// Each track's start: the tracks placed in the free space by the content distribution (Box Alignment 3 §5.1; an
    /// overflowing grid falls back to start for space-between, safe center for space-around/-evenly, as browsers do).
    private static func starts(_ sizes: [CGFloat], gap: CGFloat, distribute: String = "normal", free: CGFloat = 0) -> [CGFloat] {
        let n = CGFloat(sizes.count)
        var lead: CGFloat = 0, between: CGFloat = 0
        // `safe`: overflowing tracks from the start (CSS Align 3 §4.4)
        switch distribute.hasPrefix("safe ") && free < 0 ? "start" : NNYoga.unsafe(distribute) {
        case "center": lead = free / 2
        case "end", "flex-end": lead = free
        case "space-between" where free > 0 && n > 1: between = free / (n - 1)
        case "space-around" where free > 0: between = free / n; lead = between / 2
        case "space-evenly" where free > 0: between = free / (n + 1); lead = between
        default: break
        }
        var x = lead
        return sizes.map { s in defer { x += s + gap + between }; return x }
    }

    private static func margins(_ n: YGNodeRef, _ a: YGEdge, _ b: YGEdge) -> CGFloat {
        CGFloat(YGNodeLayoutGetMargin(n, a) + YGNodeLayoutGetMargin(n, b))
    }

    static func maxContentWidth(_ item: NNBox) -> CGFloat {
        NNGridCpp.areaPaddings(item, item.isAnonymous ? nil : item.owner?.style, basis: nil) // (no area yet: the px part)
        NNGridEngine.yogaLayouts += 1; YGNodeCalculateLayout(item.yoga, .nan, .nan, .LTR)
        return CGFloat(YGNodeLayoutGetWidth(item.yoga)) + margins(item.yoga, .left, .right)
    }

    /// Yoga applies `aspect-ratio` to children only, and grid items are roots: the owner height it implies (else NaN).
    /// A non-replaced, non-scroll item with `min-height: auto` is at least its content's height (capped by a px
    /// max-height): the ratio's automatic minimum (Sizing 4 §5.1), as the C++ engine's `ratioMinimum`.
    private static func aspectHeight(_ item: NNBox, width: CGFloat) -> Float {
        // (a percentage height of a row being sized is indefinite: auto here, its height from the ratio; `place` gives it the area's)
        guard !item.isAnonymous, let s = item.owner?.style, let ratio = s[.aspectRatio].number, ratio > 0 else { return .nan }
        if case .percent = s[.height] {} else if s[.height] != .keyword("auto") { return .nan }
        func px(_ p: NNProp) -> CGFloat { CGFloat(s[p].number ?? 0) }
        let vertical = px(.marginTop) + px(.marginBottom)
        let h = Float((width - px(.marginLeft) - px(.marginRight)) / CGFloat(ratio) + vertical)
        guard item.kind == .container || item.kind == .text, s[.minHeight] == .keyword("auto"), !s.clips else { return h }
        NNGridEngine.yogaLayouts += 1; YGNodeCalculateLayout(item.yoga, Float(width), .nan, .LTR)
        var content = YGNodeLayoutGetHeight(item.yoga)
        if let m = s[.maxHeight].number { content = min(content, Float(m)) }
        return max(h, content + Float(vertical))
    }

    private static func justification(_ s: NNComputedStyle?, _ justifyItems: String) -> String {
        s?[.justifySelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? justifyItems
    }

    private static func stretchesItem(_ item: NNBox, _ alignment: String) -> Bool {
        alignment == "stretch" || alignment == "normal" && item.kind != .image && !(item.hostedView is NNInlineSVGView)
    }

    private static func height(_ item: NNBox, width: CGFloat, justifyItems: String) -> CGFloat {
        let s = item.isAnonymous ? nil : item.owner?.style
        NNGridCpp.areaPaddings(item, s, basis: width)
        // Without the same width as place(), Yoga can wrap at max-width and leave the row a line short.
        let pin = width.isFinite && width < 1e9 && fills(s, .width, .maxWidth)
        let basis = pin && !stretchesItem(item, justification(s, justifyItems)) ? min(maxContentWidth(item), width) : width
        if pin, let s { YGNodeStyleSetWidth(item.yoga, stretched(s, basis, horizontal: true)) }
        NNGridEngine.yogaLayouts += 1; YGNodeCalculateLayout(item.yoga, Float(width), aspectHeight(item, width: width), .LTR)
        if pin { YGNodeStyleSetWidthAuto(item.yoga) }
        return CGFloat(YGNodeLayoutGetHeight(item.yoga)) + margins(item.yoga, .top, .bottom)
    }
}

/// Named grid lines and areas (CSS Grid 1 §7.2.2, §7.3, §8.3), in front of both grid engines (NNGridLayout,
/// NNGridCpp): a container's line names (`[name]` entries of its track lists, `{names: […]}` in the table, and the
/// `<area>-start` / `<area>-end` lines its `grid-template-areas` implies) and an item's named lines resolved to line
/// numbers. Areas wider or taller than the template add explicit tracks (sized by grid-auto-columns/-rows). A
/// `repeat(auto-fill | auto-fit)` repeats as many times as fit the grid's definite content size (else its max size), as
/// the engines count (Grid §7.2.3.2); without either, once.
struct NNGridNames {
    struct Axis {
        /// name → its lines (1-based, ascending)
        var lines: [String: [Int]] = [:]
        /// tracks of the explicit grid (the template's, or the areas' when more); `areas`: the areas' tracks;
        /// `areaTracks`: how many the areas add to the template's
        var explicit = 0, areas = 0, areaTracks = 0
    }
    let columns: Axis, rows: Axis

    /// `width`, `height`: the grid's content size where it is definite (nil: its px max size, if any, bounds the
    /// repetitions of an auto repeat()).
    init(style s: NNComputedStyle, width: CGFloat? = nil, height: CGFloat? = nil) {
        func inner(_ p: NNProp, _ edges: [NNProp]) -> CGFloat? {
            s[p].number.map { CGFloat($0) - (s[.boxSizing].keyword == "border-box" ? edges.reduce(0) { $0 + CGFloat(s[$1].number ?? 0) } : 0) }
        }
        let horizontal: [NNProp] = [.paddingLeft, .paddingRight, .borderLeftWidth, .borderRightWidth]
        let vertical: [NNProp] = [.paddingTop, .paddingBottom, .borderTopWidth, .borderBottomWidth]
        var columns = Self.axis(s[.gridTemplateColumns], size: width ?? inner(.maxWidth, horizontal), gap: s[.columnGap])
        var rows = Self.axis(s[.gridTemplateRows], size: height ?? inner(.height, vertical) ?? inner(.maxHeight, vertical), gap: s[.rowGap])
        if case .list(let strings) = s[.gridTemplateAreas], !strings.isEmpty {
            let grid = strings.map { ($0.keyword ?? "").split(separator: " ").map(String.init) }
            var boxes: [String: (r0: Int, r1: Int, c0: Int, c1: Int, cells: Int)] = [:]
            for (r, row) in grid.enumerated() {
                for (c, name) in row.enumerated() where !name.allSatisfy({ $0 == "." }) {
                    let b = boxes[name] ?? (r, r, c, c, 0)
                    boxes[name] = (min(b.r0, r), max(b.r1, r), min(b.c0, c), max(b.c1, c), b.cells + 1)
                }
            }
            let width = grid[0].count
            // a valid template: rows of equal length, each area a filled rectangle (else the declaration is invalid)
            if width > 0, grid.allSatisfy({ $0.count == width }),
               boxes.values.allSatisfy({ $0.cells == ($0.r1 - $0.r0 + 1) * ($0.c1 - $0.c0 + 1) }) {
                for (name, b) in boxes {
                    columns.lines[name + "-start", default: []].append(b.c0 + 1); columns.lines[name + "-end", default: []].append(b.c1 + 2)
                    rows.lines[name + "-start", default: []].append(b.r0 + 1); rows.lines[name + "-end", default: []].append(b.r1 + 2)
                }
                for k in columns.lines.keys { columns.lines[k] = Array(Set(columns.lines[k]!)).sorted() }
                for k in rows.lines.keys { rows.lines[k] = Array(Set(rows.lines[k]!)).sorted() }
                columns.areas = width; columns.areaTracks = max(0, width - columns.explicit); columns.explicit = max(columns.explicit, width)
                rows.areas = grid.count; rows.areaTracks = max(0, grid.count - rows.explicit); rows.explicit = max(rows.explicit, grid.count)
            }
        }
        self.columns = columns; self.rows = rows
    }

    /// A track list's names: each `{names}` entry names the line before the next track; an auto repeat() repeats
    /// `repetitions` times.
    private static func axis(_ v: NNStyleValue, size: CGFloat?, gap: NNStyleValue) -> Axis {
        var a = Axis(), line = 1
        func name(_ names: [NNStyleValue]) {
            for n in names { if let k = n.keyword, a.lines[k]?.last != line { a.lines[k, default: []].append(line) } }
        }
        let list = v.list ?? []
        for t in list {
            guard case .object(let o) = t else { line += 1; continue }
            if let names = o["names"]?.list { name(names); continue }
            guard o["repeat"] != nil, let inner = o["tracks"]?.list else { line += 1; continue }
            for _ in 0..<repetitions(list, size: size, gap: gap) {
                for r in inner { if case .object(let ro) = r, let names = ro["names"]?.list { name(names) } else { line += 1 } }
            }
        }
        a.explicit = line - 1
        return a
    }

    /// How many times a `repeat(auto-fill | auto-fit)` of `list` repeats in `size` (Grid §7.2.3.2: the most that do not
    /// overflow it, at least 1; a track counts as its max size when definite, else its min size, else 0).
    private static func repetitions(_ list: [NNStyleValue], size: CGFloat?, gap: NNStyleValue) -> Int {
        guard let size else { return 1 }
        func fixed(_ v: NNStyleValue) -> CGFloat? {
            switch v { case .number(let n): return CGFloat(n); case .percent(let p): return CGFloat(p) / 100 * size; default: return nil }
        }
        func track(_ v: NNStyleValue) -> CGFloat {
            guard case .object(let o) = v else { return fixed(v) ?? 0 }
            if let limit = o["fitContent"] { return fixed(limit) ?? 0 }
            let lo = o["min"].flatMap(fixed), hi = o["max"].flatMap(fixed)
            return hi.map { max($0, lo ?? 0) } ?? lo ?? 0
        }
        let g = fixed(gap) ?? 0
        var other: CGFloat = 0, count = 0, per: CGFloat = 0, repCount = 0
        for t in list where !isNames(t) {
            if case .object(let o) = t, o["repeat"] != nil, let inner = o["tracks"]?.list {
                for r in inner where !isNames(r) { per += track(r); repCount += 1 }
            } else { other += track(t); count += 1 }
        }
        guard repCount > 0, per + CGFloat(repCount) * g > 0 else { return 1 }
        let first = other + per + CGFloat(max(count + repCount - 1, 0)) * g
        if first > size { return 1 }
        return Int(min(((size - first) / (per + CGFloat(repCount) * g)).rounded(.down), 1000)) + 1
    }

    static func isNames(_ v: NNStyleValue) -> Bool { if case .object(let o) = v { return o["names"] != nil }; return false }

    /// A track list without its line names (the engines' input).
    static func tracks(_ v: NNStyleValue) -> [NNStyleValue] {
        guard let list = v.list else { return [] }
        guard list.contains(where: { if case .object = $0 { return true }; return false }) else { return list }
        return list.compactMap { t in
            if isNames(t) { return nil }
            if case .object(var o) = t, let inner = o["tracks"]?.list { o["tracks"] = .list(inner.filter { !isNames($0) }); return .object(o) }
            return t
        }
    }

    /// An item's start and end lines on one axis, named lines resolved (a number, `{span: n}` or `auto`).
    func lines(_ s: NNComputedStyle?, column: Bool) -> (NNStyleValue?, NNStyleValue?) {
        let start = s?[column ? .gridColumnStart : .gridRowStart], end = s?[column ? .gridColumnEnd : .gridRowEnd]
        guard Self.named(start) != nil || Self.named(end) != nil else { return (start, end) }
        let a = column ? columns : rows, x = a.explicit
        // lines in origin-zero numbers (0: the explicit grid's first line; negative: implicit lines before it)
        func nth(_ name: String, _ n: Int) -> Int {
            let named = a.lines[name] ?? []
            if n > 0 { return n <= named.count ? named[n - 1] - 1 : x + n - named.count }
            let m = -n
            return m <= named.count ? named[named.count - m] - 1 : -(m - named.count)
        }
        func definite(_ v: NNStyleValue?, isStart: Bool) -> Int? {
            if let n = v?.number.map(Int.init), n != 0 { return n > 0 ? n - 1 : x + 1 + n }
            guard let (name, index, span) = Self.named(v), !span else { return nil }
            if let index { return nth(name, index) }
            if let first = a.lines[name + (isStart ? "-start" : "-end")]?.first { return first - 1 } // the area's edge
            return nth(name, 1)
        }
        // `span <n> <name>`: the n-th line so named from the opposite edge (implicit lines on that side count as named)
        func spanned(_ v: NNStyleValue?, from edge: Int, forward: Bool) -> Int? {
            guard let (name, index, span) = Self.named(v), span else { return nil }
            let n = max(index ?? 1, 1)
            let named = (a.lines[name] ?? []).map { $0 - 1 }.filter { forward ? $0 > edge : $0 < edge }
            if forward { return n <= named.count ? named[n - 1] : max(x, edge) + n - named.count }
            return n <= named.count ? named[named.count - n] : min(0, edge) - (n - named.count)
        }
        func css(_ oz: Int) -> NNStyleValue { .number(Double(oz >= 0 ? oz + 1 : oz - x - 1)) }
        var s0 = definite(start, isStart: true), e0 = definite(end, isStart: false)
        if s0 == nil, let e = e0 { s0 = spanned(start, from: e, forward: false) }
        if e0 == nil, let s = s0 { e0 = spanned(end, from: s, forward: true) }
        // a side without a name stays as written (the engines take numbers, spans, reversed or equal lines); a named
        // span against an automatic position is span 1 (§8.3.1)
        func side(_ v: NNStyleValue?, _ oz: Int?, auto: NNStyleValue) -> NNStyleValue? { Self.named(v) == nil ? v : oz.map(css) ?? auto }
        return (side(start, s0, auto: .object(["span": .number(1)])), side(end, e0, auto: s0 == nil ? .keyword("auto") : .object(["span": .number(1)])))
    }

    /// A named line as the table types it: `{name}` (an area's edge, else the first line so named), `{name, index}`,
    /// `{span, name}`.
    private static func named(_ v: NNStyleValue?) -> (String, Int?, Bool)? {
        guard case .object(let o)? = v, let name = o["name"]?.keyword else { return nil }
        if let n = o["span"]?.number { return (name, n.saturatingInt32, true) } // `x 1e20`: Kotlin's toInt; nn_grid clamps lines
        return (name, o["index"]?.number.map(\.saturatingInt32), false)
    }
}

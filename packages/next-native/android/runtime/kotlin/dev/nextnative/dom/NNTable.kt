// CSS table layout on top of Yoga, which has none: the port of ios/Runtime/DOM/Table/NNTable.swift and
// NNDocument+Table.swift (CSS 2.1 §17; column widths as in CSS Tables 3 §3.9, which Chrome follows). The table is a
// measured Yoga leaf; row groups and rows are boxes the table positions, and every cell is a Yoga root laid out at its
// columns' width and its rows' height.
//
// * Column widths: `table-layout: auto` from the cells' min-content and max-content widths (and specified widths);
//   `fixed` (with a table width) from the first row only.
// * Borders: `border-collapse: collapse` resolves each grid line's winning border (CSS 2.1 §17.6.2.1) and gives each
//   cell half of it on each side, as its layout and painted border; the table gets the outer halves. Rows and row
//   groups never paint borders.
// * Vertical alignment: `vertical-align: middle | bottom` adds the free space to the cell's top padding.
// * Anonymous table objects (CSS 2.1 §17.2.1): other boxes directly in a table or row group are wrapped in anonymous
//   rows, other boxes in a row in anonymous cells (consecutive ones together); white space between table parts is not
//   rendered.
// * Captions: a table with captions is a table wrapper box (the element's box: captions, margins) around the table box
//   (`frame`: border, padding, background, row groups), as in CSS 2.1 §17.4.
// * Column elements: `<col>`/`<colgroup>` widths count as a cell's specified width with that min-content width in the
//   columns they span (CSS Tables 3 §3.8); a fixed table takes them before its first row's.
// * Virtual row groups: a 64+ row group of a content-visibility list builds the rows near the screen (dom/NNVirtualList,
//   columns from the header + sampled rows: docs/LIMITS.md).

package dev.nextnative.dom

import dev.nextnative.layout.NNYoga
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.style.NNColor
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/** A cell of a row: its box and where it sits in the table's grid. */
class NNTableCell(val box: NNBox, var col: Int = 0, val colSpan: Int, var rowSpan: Int) {
    /** The cell's own style for collapsed borders (an anonymous cell has none: CSS 2.1 §17.2.1). */
    val style: NNComputedStyle? get() = if (box.isAnonymous) null else box.owner?.style
}

/** What a table sets on its parts' boxes: a row's cells, a cell's layout caches, and the borders and padding it
 *  replaces (`adjust` applies them to the computed style before it reaches Yoga and the paint). */
class NNTablePart {
    var cells: List<NNTableCell> = emptyList()
    /** Borders that replace the computed ones (top, right, bottom, left), null when the style's own are used. */
    var borders: List<NNTableBorder>? = null
    var dropsPadding = false
    var dropsMargins = false
    var wrapper = false
    /** An anonymous row or cell (CSS 2.1 §17.2.1): the children of its parent element it wraps. */
    var content: List<NNElement> = emptyList()
    var maxContent: Float? = null
    var naturalWidth = Float.NaN
    var naturalHeight = Float.NaN
    var placedW = Float.NaN
    var placedH = Float.NaN
    var alignOffset = 0f
    /** The top padding `alignOffset` left on the node: another one there is the style's, applied again since. */
    var alignPadding = 0f
    /** What the bottom padding gave back of `alignOffset`, so that the content box is moved, not shortened (NNTable.place). */
    var alignBottom = 0f
    /** Its last placement laid out an absolute box whose containing block is outside it (NNBox.foreignBlock): that
     *  block can move or resize while the cell keeps its size, so the cell is laid out on every placement. */
    var holdsForeign = false

    fun adjust(s: NNComputedStyle): NNComputedStyle {
        val b = borders
        if (b == null && !dropsPadding && !dropsMargins && !wrapper) return s
        val c = s.copy()
        if (b != null) {
            for ((i, border) in b.withIndex()) {
                c[NNTableBorder.widths[i]] = NNStyleValue.Num(border.width.toDouble())
                border.color?.let { c[NNTableBorder.colors[i]] = NNStyleValue.Color(it) }
            }
            for ((i, border) in b.withIndex()) c[NNProp.borderStyles[i]] = NNStyleValue.Keyword(border.style)
            // collapsed borders: no corner rounds them (CSS Backgrounds 3 §5.4: `border-radius` does not apply to a table
            // whose borders collapse; Chrome 158 squares its cells' collapsed borders too: a Tailwind `rounded-lg` table draws
            // a square border). Only the border layer: the radius still rounds the background, box-shadow, outline and clip
            // of the table and of its cells (a `rounded-l` / `rounded-r` pill row of filled cells). NNPaint.squareBorders
        }
        if (dropsPadding) for (p in listOf(NNProp.paddingTop, NNProp.paddingRight, NNProp.paddingBottom, NNProp.paddingLeft)) c[p] = NNStyleValue.Num(0.0)
        if (dropsMargins) for (p in listOf(NNProp.marginTop, NNProp.marginRight, NNProp.marginBottom, NNProp.marginLeft)) c[p] = NNStyleValue.Num(0.0)
        if (wrapper) {
            val initial = NNComputedStyle.initial
            for (p in tableBoxProps) c[p] = initial[p]
            // a px height and min-height are the table box's (CSS 2.1 §17.4: captions add to them; NNTable.frameMinHeight)
            for (p in listOf(NNProp.height, NNProp.minHeight)) if (c[p].number != null) c[p] = initial[p]
            for (p in NNTableBorder.widths) c[p] = NNStyleValue.Num(0.0) // the initial width is `medium`
        }
        return c
    }

    companion object {
        /** What the table box of a table with captions takes from the table's style (CSS 2.1 §17.4). */
        fun frameStyle(table: NNComputedStyle): NNComputedStyle {
            val s = NNComputedStyle.initial
            for (p in tableBoxProps + listOf(NNProp.boxSizing, NNProp.colorFilter, NNProp.transitionProperty, NNProp.transitionDuration,
                NNProp.transitionDelay, NNProp.transitionTimingFunction)) s[p] = table[p] // its painted props transition as the table's (iOS)
            s[NNProp.display] = NNStyleValue.Keyword("block")
            return s
        }

        private val tableBoxProps = listOf(
            NNProp.paddingTop, NNProp.paddingRight, NNProp.paddingBottom, NNProp.paddingLeft, NNProp.borderTopWidth, NNProp.borderRightWidth,
            NNProp.borderBottomWidth, NNProp.borderLeftWidth, NNProp.borderTopStyle, NNProp.borderRightStyle, NNProp.borderBottomStyle, NNProp.borderLeftStyle, NNProp.borderTopColor, NNProp.borderRightColor,
            NNProp.borderBottomColor, NNProp.borderLeftColor, NNProp.borderTopLeftRadius, NNProp.borderTopRightRadius,
            NNProp.borderBottomRightRadius, NNProp.borderBottomLeftRadius, NNProp.backgroundColor, NNProp.backgroundImage, NNProp.boxShadow,
        )
    }
}

/** One side of a box's border as the collapsing model compares them. */
data class NNTableBorder(val width: Float, val style: String, val color: NNColor?, /** cell 4, row 3, group 2, table 1 */ val origin: Int) {
    /** CSS 2.1 §17.6.2.1: `hidden` wins, then the wider border, then the style, then the more specific box. */
    fun beats(other: NNTableBorder): Boolean {
        if (style == "hidden" || other.style == "hidden") return style == "hidden" && other.style != "hidden"
        if (width != other.width) return width > other.width
        val a = styleRank[style] ?: 0
        val b = styleRank[other.style] ?: 0
        return if (a != b) a > b else origin > other.origin
    }

    /** The half on one side of the grid line. */
    val half: NNTableBorder get() = copy(width = width / 2)

    companion object {
        val widths = listOf(NNProp.borderTopWidth, NNProp.borderRightWidth, NNProp.borderBottomWidth, NNProp.borderLeftWidth)
        val colors = listOf(NNProp.borderTopColor, NNProp.borderRightColor, NNProp.borderBottomColor, NNProp.borderLeftColor)
        val none = NNTableBorder(0f, "none", null, 0)
        private val styleRank = mapOf("double" to 8, "solid" to 7, "dashed" to 6, "dotted" to 5, "ridge" to 4, "outset" to 3, "groove" to 2, "inset" to 1)

        fun of(s: NNComputedStyle?, side: Int, origin: Int): NNTableBorder {
            if (s == null) return none
            val style = s[NNProp.borderStyles[side]].keyword ?: "none"
            return NNTableBorder(if (style == "none" || style == "hidden") 0f else (s[widths[side]].number ?: 0.0).toFloat(), style, s[colors[side]].color, origin)
        }

        fun winner(candidates: List<NNTableBorder>): NNTableBorder {
            var w = candidates.firstOrNull() ?: none
            for (c in candidates.drop(1)) if (c.beats(w)) w = c
            return w
        }
    }
}

/** A row as its neighbours see it when borders collapse: its style, its cells and, across a row group boundary, its group's. */
class NNTableRowContext(var row: NNComputedStyle? = null, var cells: List<NNTableCell> = emptyList(), var group: NNComputedStyle? = null) {
    fun cell(col: Int): NNTableCell? = cells.firstOrNull { it.col <= col && col < it.col + it.colSpan }
    fun copy() = NNTableRowContext(row, cells, group)
}

class NNTable : NNVirtualRowLayout {
    /** `rows`: the rows the table lays out itself (empty for a virtual row group: its `list` builds and places rows). */
    class Section(val box: NNBox, val rows: List<NNBox>, val list: NNVirtualList? = null)

    private class Column(var min: Float = 0f, var max: Float = 0f, var fixed: Float? = null, var percent: Float? = null)

    var box: NNBox? = null
    var anonymousGroups: List<NNBox> = emptyList()
    /** Boxes of the anonymous rows around other boxes directly in the table or in a row group (kept across syncs). */
    var anonymousRows: List<NNBox> = emptyList()
    var frame: NNBox? = null
    /** The frame's padding and border: left, top, right, bottom. */
    var frameInsets = FloatArray(4)
    var sections: List<Section> = emptyList()
        private set
    private val sectionList = ArrayList<Section>()
    val captions = ArrayList<Pair<NNBox, Boolean>>()
    var columnCount = 0
        private set
    var collapse = false
        private set
    private var spacingX = 0f
    private var spacingY = 0f
    private var fixedLayout = false
    private var specifiedWidth: NNStyleValue = NNStyleValue.Keyword("auto")
    /** The table's height is not `auto`: percentages in the cells of rows that grow resolve (NNDocument.tableBasis). */
    private var specifiedHeight = false
    var edges = 0f

    private var columns: List<Column> = emptyList()
    /** The widths of the column elements (`<col>`, `<colgroup>`) per column, set by every sync (null: auto). */
    var columnWidths: List<Pair<Float?, Float?>> = emptyList()
    var widths: List<Float> = emptyList()
        private set
    private var columnX: List<Float> = emptyList()
    private var measuredFor: Float? = null
    private val rowHeights = java.util.IdentityHashMap<NNBox, Float>()
    private var sectionHeights: List<Float> = emptyList()
    private var captionHeights: List<Float> = emptyList()

    val gridWidth: Float get() = widths.sum() + spacingX * max(widths.size - 1, 0)
    /** A percentage `min-width` (null: none) and the minimum it last gave the table box (NNDocument.applyTableMinWidth). */
    var minWidthPercent: Float? = null
    var appliedMinWidth = 0f
    /** A percentage width against a container whose width depends on its content (a `w-fit` root around react-day-picker's
     *  `w-full` grid: NNDocument.placement's `definite` is false): while that container is sized the percentage behaves
     *  as auto (CSS Sizing 3 §5.2.1, cyclic percentages), then it resolves against the container's final width: a 100 %
     *  table is stretched to it (syncTable; its exact measure). Another percentage stays auto (Yoga reuses the at-most
     *  measure of the container's sizing pass for the final one; Chrome takes that percentage of the final width). */
    var cyclicPercent = false
    /** The content height (captions, grid and the frame's edges) of the last measure, before rows grow into a taller
     *  box, and the minimum height it last gave the table box (NNDocument.resolveTableHeights; 0: none). */
    var naturalHeight = 0f
        private set
    var appliedMinHeight = 0f
    /** A table with captions: the px height (or min-height) of its table box, which the wrapper does not take
     *  (`NNTablePart.wrapper`; WPT table-as-item-stretch-cross-size-3: a 90 px table with a 10 px caption is 100 tall). */
    var frameMinHeight = 0f
    val minContentWidth: Float get() =
        max(columns.fold(0f) { a, c -> a + c.min } + spacingX * (columns.size + 1), captionMinimum() - frameInsets[0] - frameInsets[2])

    fun begin(s: NNComputedStyle) {
        collapse = s[NNProp.borderCollapse].keyword == "collapse"
        spacingX = if (collapse) 0f else (s[NNProp.borderSpacingX].number ?: 0.0).toFloat()
        spacingY = if (collapse) 0f else (s[NNProp.borderSpacingY].number ?: 0.0).toFloat()
        specifiedWidth = s[NNProp.width]
        specifiedHeight = s[NNProp.height].keyword != "auto"
        fixedLayout = s[NNProp.tableLayout].keyword == "fixed" && s[NNProp.width].keyword != "auto"
        sectionList.clear()
        sections = sectionList
        captions.clear()
        columnCount = 0
    }

    fun addCaption(box: NNBox, bottom: Boolean) { captions.add(Pair(box, bottom)) }
    fun addSection(box: NNBox, rows: List<NNBox>, list: NNVirtualList? = null) { sectionList.add(Section(box, rows, list)) }

    /** The rows next to a virtual row group (null: the table's edge), for its first and last rows' collapsed borders. */
    val neighbors = java.util.IdentityHashMap<NNBox, Pair<NNTableRowContext?, NNTableRowContext?>>()
    private var sampleKey: List<Int> = emptyList()
    private var sampleColumns: List<Column> = emptyList()

    // MARK: NNVirtualRowLayout (the rows of a virtual row group)

    override val rowGap: Double get() = spacingY.toDouble()

    override fun measure(row: NNBox): Double = rowHeight(row).toDouble()

    override fun needsMeasure(row: NNBox): Boolean =
        row.tablePart.cells.any { NNYogaNative.isDirty(it.box.yoga) || it.box.tablePart.naturalWidth != cellWidth(it) }

    override fun place(row: NNBox, x: Float, y: Float, extent: Double) = placeRow(row, x, y, gridWidth, extent.toFloat(), 0, emptyList())

    override fun listResized() {
        val b = box ?: return
        measuredFor = null
        NNYogaNative.markDirty(b.yoga)
    }

    /** Height of a single row (rows of a virtual row group). */
    fun rowHeight(row: NNBox): Float = row.tablePart.cells.fold(specifiedHeight(row)) { a, c -> max(a, natural(c)) }
    fun noteColumns(cells: List<NNTableCell>) { columnCount = max(columnCount, cells.maxOfOrNull { it.col + it.colSpan } ?: 0) }

    // MARK: columns

    /** Min/max content of every column: from the rows the table lays out (every sync), and from the first [SAMPLE] rows of
     *  each virtual row group, measured once for a table shape and then kept, so columns do not move while those rows
     *  scroll, sort or filter. Fixed layout: the first row's specified widths. */
    fun measureColumns() {
        val virtual = sections.mapNotNull { it.list }
        if (fixedLayout) {
            val first = sections.firstOrNull { it.rows.isNotEmpty() || it.list != null }
            val row = first?.rows?.firstOrNull()?.tablePart?.cells ?: first?.list?.sampleRows(1)?.firstOrNull()?.box?.tablePart?.cells ?: emptyList()
            val cols = List(columnCount) { Column() }
            for (cell in row) {
                if (cell.col + cell.colSpan > cols.size) continue
                val (fixed, percent) = specifiedWidthOf(cell.box)
                for (c in cell.col until cell.col + cell.colSpan) {
                    cols[c].fixed = fixed?.div(cell.colSpan)
                    cols[c].percent = percent?.div(cell.colSpan)
                }
            }
            for ((c, w) in columnWidths.take(cols.size).withIndex()) if (w.first != null || w.second != null) { // the column elements first
                cols[c].fixed = w.first
                cols[c].percent = w.second
            }
            for (c in cols) c.min = c.fixed ?: 0f // lengths can make the table wider than its specified width
            columns = cols
            measuredFor = null
            return
        }
        if (virtual.isNotEmpty()) {
            val key = virtual.map { System.identityHashCode(it) }
            if (key != sampleKey) {
                sampleKey = key
                sampleColumns = accumulate(virtual.flatMap { l -> l.sampleRows(SAMPLE).mapNotNull { it.box?.tablePart?.cells } }) // notes their columns
            }
            columnCount = max(columnCount, sampleColumns.size)
        }
        val cols = accumulate(sections.flatMap { s -> s.rows.map { it.tablePart.cells } })
        for ((c, w) in columnWidths.take(cols.size).withIndex()) { // a column element: as a cell of that width
            w.first?.let { f -> cols[c].min = max(cols[c].min, f); cols[c].max = max(cols[c].max, f); cols[c].fixed = max(cols[c].fixed ?: 0f, f) }
            w.second?.let { pc -> cols[c].percent = max(cols[c].percent ?: 0f, pc) }
        }
        if (virtual.isNotEmpty()) {
            for ((i, c) in sampleColumns.withIndex()) {
                if (i >= cols.size) break
                cols[i].min = max(cols[i].min, c.min)
                cols[i].max = max(cols[i].max, c.max)
                cols[i].fixed = listOfNotNull(cols[i].fixed, c.fixed).maxOrNull()
                cols[i].percent = listOfNotNull(cols[i].percent, c.percent).maxOrNull()
            }
        }
        if (cols.map { it.min } != columns.map { it.min } || cols.map { it.max } != columns.map { it.max }) measuredFor = null
        columns = cols
    }

    private fun accumulate(rows: List<List<NNTableCell>>): List<Column> {
        val cols = List(columnCount) { Column() }
        val spanning = ArrayList<NNTableCell>()
        for (cell in rows.flatten()) {
            if (cell.colSpan != 1) { spanning.add(cell); continue }
            if (cell.col >= cols.size) continue
            val (lo, hi, fixed, percent) = contributions(cell.box)
            val c = cols[cell.col]
            c.min = max(c.min, lo)
            c.max = max(c.max, hi)
            if (fixed != null) c.fixed = max(c.fixed ?: 0f, fixed)
            if (percent != null) c.percent = max(c.percent ?: 0f, percent)
        }
        for (cell in spanning) {
            if (cell.col + cell.colSpan > cols.size) continue
            val range = cell.col until cell.col + cell.colSpan
            val (lo, hi, _, _) = contributions(cell.box)
            val gaps = spacingX * (cell.colSpan - 1)
            for (pass in 0..1) {
                val need = (if (pass == 0) lo else hi) - gaps
                val have = range.fold(0f) { a, i -> a + if (pass == 0) cols[i].min else cols[i].max }
                if (need <= have) continue
                val weights = range.map { cols[it].max }
                val total = weights.sum()
                for ((k, c) in range.withIndex()) {
                    val add = (need - have) * (if (total > 0) weights[k] / total else 1f / range.count())
                    if (pass == 0) cols[c].min += add else cols[c].max += add
                }
            }
            for (c in range) cols[c].max = max(cols[c].max, cols[c].min)
        }
        return cols
    }

    private data class Contribution(val lo: Float, val hi: Float, val fixed: Float?, val percent: Float?)

    /** The specified width (px) counts as a border-box width (a content-box cell's padding and border count); it is not
     *  a minimum (CSS Tables 3 §3.9.2, as Chrome 156: cells of `width: 60px / 800px` in a 300 px box are squeezed to
     *  21 / 279; CSS 2.1 §17.5.2.2's "W is the minimum cell width" is not what browsers do); a px `min-width` is (Chrome:
     *  a `min-width: 800px` cell keeps 800 and the table overflows its box).
     *  A px `max-width` caps all three (as Chrome: Tailwind's `max-w-0 truncate` cell takes the width the other columns
     *  leave, not its text's), never below the cell's padding and border. */
    private fun contributions(cell: NNBox): Contribution {
        var lo = NNIntrinsic.minContentWidth(cell, ownWidth = false)
        var (fixed, percent) = specifiedWidthOf(cell)
        val s = cell.style ?: cell.owner?.style
        fun px(p: NNProp) = (s?.get(p)?.number ?: 0.0).toFloat()
        val edges = px(NNProp.paddingLeft) + px(NNProp.paddingRight) + px(NNProp.borderLeftWidth) + px(NNProp.borderRightWidth)
        val contentBox = s?.get(NNProp.boxSizing)?.keyword != "border-box"
        s?.get(NNProp.minWidth)?.number?.let { lo = max(lo, it.toFloat() + (if (contentBox) edges else 0f)) }
        fixed = fixed?.let { max(it + (if (contentBox) edges else 0f), lo) }
        var hi = max(lo, fixed ?: maxContent(cell))
        val m = s?.get(NNProp.maxWidth)?.number
        if (s != null && m != null) {
            val cap = max(m.toFloat() + (if (contentBox) edges else 0f), edges)
            lo = min(lo, cap); hi = min(hi, cap); fixed = fixed?.let { min(it, cap) }
        }
        return Contribution(lo, hi, fixed, percent)
    }

    private fun specifiedWidthOf(cell: NNBox): Pair<Float?, Float?> = when (val w = (cell.style ?: cell.owner?.style)?.get(NNProp.width)) {
        is NNStyleValue.Num -> Pair(w.value.toFloat(), null)
        is NNStyleValue.Percent -> Pair(null, w.value.toFloat())
        else -> Pair(null, null)
    }

    /** Column widths for a content width of `available` (CSS Tables 3 §3.9.3 sizing guesses, interpolated). */
    /** CAPMIN (CSS Tables 3 §3.9.1): the largest min-content width of the captions' margin boxes (0 without captions);
     *  the table box is at least that wide (Chrome: a 120 px word in the caption of a 40 px column makes the table 120). */
    private fun captionMinimum(): Float = captions.fold(0f) { m, c ->
        val s = c.first.owner?.style
        max(m, NNIntrinsic.minContentWidth(c.first) + ((s?.get(NNProp.marginLeft)?.number ?: 0.0) + (s?.get(NNProp.marginRight)?.number ?: 0.0)).toFloat())
    }

    /** The content width the table's `width` asks for, null when auto. */
    private fun specifiedContent(available: Float): Float? = when (val sw = specifiedWidth) {
        is NNStyleValue.Num -> sw.value.toFloat() - edges
        is NNStyleValue.Percent -> (available + edges) * sw.value.toFloat() / 100 - edges
        // `calc(100% - 32px)` (NNStyleValue's %/px sum): of the containing block's width as a percentage is
        is NNStyleValue.Lst -> { val p = sw.items.getOrNull(0) as? NNStyleValue.Percent; val px = sw.items.getOrNull(1) as? NNStyleValue.Num
            if (sw.items.size == 2 && p != null && px != null) (available + edges) * p.value.toFloat() / 100 + px.value.toFloat() - edges else null }
        else -> null
    }

    private fun distribute(available: Float): List<Float> {
        val n = columns.size
        if (n == 0) return emptyList()
        val gaps = spacingX * (n + 1)
        val specified = specifiedContent(available)
        val assignable = (specified ?: available) - gaps
        if (fixedLayout) {
            // Lengths have priority. Scale percentages together only if they would overflow the space left
            // after lengths and gaps. With spare space grow auto columns, then lengths, then percentages.
            var lengths = 0f
            var percent = 0f
            var autos = 0
            for (c in columns) {
                val px = c.fixed
                val p = c.percent ?: 0f
                if (px != null) lengths += px
                else if (p > 0) percent += p
                else autos++
            }
            val room = max(0f, assignable - lengths)
            val share = if (autos == 0 && lengths == 0f && percent > 0) room else min(room, percent / 100 * max(assignable, 0f))
            val free = room - share
            return columns.map { c ->
                val px = c.fixed
                val p = c.percent ?: 0f
                if (px != null) {
                    if (autos > 0) return@map px
                    return@map if (lengths > 0) px + free * px / lengths else free / n
                }
                if (p > 0) share * p / percent else free / autos
            }
        }
        val minGuess = columns.map { it.min }
        val pct = columns.map { c -> c.percent?.let { max(c.min, it / 100 * assignable) } ?: c.min }
        val spec = columns.indices.map { i -> val c = columns[i]; if (c.percent == null && c.fixed != null) c.max else pct[i] }
        val maxGuess = columns.indices.map { i -> val c = columns[i]; if (c.percent == null && c.fixed == null) c.max else spec[i] }
        val sumMax = maxGuess.sum()
        // the used min-width is the larger of the columns' minimum and CAPMIN (CSS Tables 3 §3.9.1): the captions'
        // min-content widths (margin boxes) less the spacing and the table box's padding and border
        val gridMin = max(minGuess.sum(), captionMinimum() - gaps - frameInsets[0] - frameInsets[2])
        val target = if (specified != null) max(specified - gaps, gridMin) else max(gridMin, min(assignable, sumMax))
        if (target <= minGuess.sum()) return minGuess
        val guesses = listOf(minGuess, pct, spec, maxGuess)
        for (k in 0 until guesses.size - 1) {
            val a = guesses[k]
            val b = guesses[k + 1]
            val sa = a.sum()
            val sb = b.sum()
            if (target > sb) continue
            val t = if (sb > sa) (target - sa) / (sb - sa) else 0f
            return a.indices.map { a[it] + (b[it] - a[it]) * t }
        }
        val w = maxGuess.toMutableList()
        val extra = target - sumMax
        val autos = columns.indices.filter { columns[it].fixed == null && columns[it].percent == null }
        val fixeds = columns.indices.filter { columns[it].fixed != null && columns[it].percent == null }
        val percents = columns.indices.filter { columns[it].percent != null }
        for (group in listOf(autos, fixeds, percents)) {
            if (group.isEmpty()) continue
            val weights = group.map { if (group === percents) columns[it].percent ?: 0f else w[it] }
            val total = weights.sum()
            for ((i, c) in group.withIndex()) w[c] += extra * (if (total > 0) weights[i] / total else 1f / group.size)
            return w
        }
        return w
    }

    // MARK: layout

    /** The table's content size (width, height) for a content width (`exact`: the table box is that wide). */
    fun measure(available: Float, exact: Boolean): FloatArray {
        val framed = frameInsets[0] + frameInsets[2]
        val avail = if (available.isFinite() && available < 1e9f) available - framed else sumOfMax
        val saved = specifiedWidth
        if (exact) specifiedWidth = NNStyleValue.Num((avail + edges).toDouble())
        else if (cyclicPercent) specifiedWidth = NNStyleValue.Keyword("auto")
        val new = distribute(avail)
        // a table without columns is as wide as its width (Chrome: an empty `display: table` 100 px wide is 100 px wide;
        // WPT transform3d-perspective-008)
        val bare = if (new.isEmpty()) specifiedContent(avail)?.let { max(it, 0f) } else null
        specifiedWidth = saved
        if (new != widths) {
            widths = new
            for (s in sections) s.list?.remeasure() // its rows' heights depend on the column widths
        }
        var x = spacingX
        columnX = widths.map { w -> val v = x; x += w + spacingX; v }
        val width = (bare ?: (gridWidth + spacingX * (if (widths.isEmpty()) 0 else 2))) + framed
        measuredFor = width
        captionHeights = captions.map { blockHeight(it.first, width) }
        rowHeights.clear()
        sectionHeights = sections.map { section ->
            section.list?.let { return@map it.totalExtent().toFloat() }
            val heights = rowHeightsOf(section.rows)
            for ((i, row) in section.rows.withIndex()) rowHeights[row] = heights[i]
            heights.sum() + spacingY * max(section.rows.size - 1, 0)
        }
        naturalHeight = captionHeights.sum() + max(frameHeight, frameMinHeight)
        return floatArrayOf(width, naturalHeight)
    }

    /** A table box taller than its rows (a `height`, or stretched as a flex item) gives the extra height to its rows
     *  (CSS 2.1 §17.5.3; Tables 3 §3.10.2, as Chrome: in proportion to their heights, equally when they have none), those
     *  of its bodies when it has any. Virtual groups distribute their share through their height index. */
    private fun growRows(height: Float) {
        var extra = height - frameHeight
        for (section in sections) section.list?.fitTableRows(0f)
        if (extra <= 0.5f) return
        val bodies = sections.filter { (if (it.box.isAnonymous) "" else it.box.owner?.style?.display ?: "") !in setOf("table-header-group", "table-footer-group") }
        val grown = if (bodies.any { it.rows.isNotEmpty() || (it.list?.rowCount ?: 0) > 0 }) bodies else sections
        val rows = grown.flatMap { it.rows }
        val lists = grown.mapNotNull { it.list }
        val virtualCount = lists.sumOf { it.rowCount }
        val virtualHeight = lists.fold(0f) { a, list -> a + list.naturalRowsHeight }
        if (rows.isEmpty() && virtualCount == 0) return
        // The sizes below are for this placement only. A second layout at the same width can be shorter.
        measuredFor = null
        fun height(row: NNBox) = rowHeights[row] ?: 0f
        // a percentage height (the row's, or a cell's) is of the grown rows' height together, taken first (Blink's
        // DistributeExcessBlockSizbrokerws, step 1; no more than 100 % of it together: the first rows keep theirs)
        val basis = rows.fold(extra + virtualHeight + spacingY * (rows.size + virtualCount - 1)) { a, r -> a + height(r) }
        var left = 100f
        val deficits = rows.map { row ->
            val p = min(percentHeight(row), left)
            left -= p
            max(p / 100 * basis - height(row), 0f)
        }
        val deficit = deficits.sum()
        if (deficit > 0f) {
            val given = min(deficit, extra)
            for ((i, row) in rows.withIndex()) rowHeights[row] = height(row) + given * deficits[i] / deficit
            extra -= given
        }
        // as Chrome (Tables 3 §3.10.2's open distribution): the rows without a specified height (theirs or a cell's) that
        // have content first, in proportion to their heights; else the empty rows, equally; else all of them, in
        // proportion (a 320 px `inline-table` of 64 / auto / 64 rows: the middle one takes the 192, WPT
        // border-image-repeat-round-stretch-001's reference)
        fun constrained(row: NNBox) = specifiedHeight(row) > 0f || percentHeight(row) > 0f || row.tablePart.cells.any { specifiedHeight(it.box) > 0f }
        if (extra > 0f) {
            var targets = rows.filter { !constrained(it) && height(it) > 0f }
            if (targets.isEmpty() && virtualHeight == 0f) targets = rows.filter { height(it) <= 0f }
            if (targets.isEmpty() && virtualCount == 0) targets = rows
            val total = targets.fold(virtualHeight) { a, r -> a + height(r) }
            val count = targets.size + virtualCount
            // Blink floors each share to whole 1/64 px units. The last eligible row takes the remainder.
            // Every such step fits a Float only through 2^24 / 64 px. Leave spans, zero or percentage
            // declarations, fractional rows and mixed sections on the existing distribution path.
            fun simple(box: NNBox): Boolean {
                if (box.isAnonymous) return false
                val value = (box.style ?: box.owner?.style)?.get(NNProp.height) ?: return false
                val px = value.number ?: return value.keyword == "auto"
                return px > 0.0 && px % 1.0 == 0.0
            }
            val exact = sections.size == 1 && lists.isEmpty() && spacingY == 0f && left == 100f &&
                basis <= 262144f && extra % 1f == 0f && rows.all { r ->
                    height(r) > 0f && height(r) % 1f == 0f && simple(r) &&
                        r.tablePart.cells.isNotEmpty() && r.tablePart.cells.all { it.rowSpan == 1 && simple(it.box) }
                }
            val units = if (exact) extra.toLong() * 64 else 0L
            var remaining = units
            for (row in targets) {
                val h = height(row)
                val share = if (exact) {
                    val part = if (row === targets.last()) remaining else units * h.toLong() / total.toLong()
                    remaining -= part
                    part / 64f
                } else extra * (if (total > 0f) h / total else 1f / count)
                rowHeights[row] = h + share
            }
            for (list in lists) {
                val h = list.naturalRowsHeight
                val share = extra * (if (total > 0f) h / total else list.rowCount.toFloat() / count)
                list.fitTableRows(h + share)
            }
        }
        sectionHeights = sections.map { section ->
            section.list?.tableHeight ?: (section.rows.fold(0f) { a, r -> a + (rowHeights[r] ?: 0f) } + spacingY * max(section.rows.size - 1, 0))
        }
    }

    private val sumOfMax: Float get() = columns.fold(0f) { a, c -> a + c.max } + spacingX * (columns.size + 1)

    private val frameHeight: Float
        get() = (if (sections.isEmpty()) 0f else sectionHeights.sum() + spacingY * (sections.size + 1)) + frameInsets[1] + frameInsets[3]

    /** Positions captions, row groups, rows and cells inside the content rect; returns the bottom of the content. */
    fun applyLayout(cx: Float, cy: Float, cw: Float, ch: Float): Float {
        laidOutW = cw
        laidOutH = ch
        val m = measuredFor
        if (m == null || abs(m - cw) >= 0.5f) measure(cw, true)
        growRows(ch - captionHeights.sum())
        var y = cy
        for ((i, c) in captions.withIndex()) {
            if (c.second) continue
            NNYogaNative.calculate(c.first.yoga, cw, Float.NaN)
            c.first.applyLayout(cx, y)
            y += captionHeights.getOrElse(i) { 0f }
        }
        var gridY = y
        var gridX = cx
        frame?.let { f ->
            f.place(cx, y, cw, frameHeight)
            y += frameHeight
            gridX = frameInsets[0]; gridY = frameInsets[1]
        }
        if (sections.isNotEmpty()) gridY += spacingY
        gridX += columnX.firstOrNull() ?: 0f
        for ((i, section) in sections.withIndex()) {
            val height = sectionHeights.getOrElse(i) { 0f }
            val shift = relativeShift(section.box)
            section.box.place(gridX + shift[0], gridY + shift[1], gridWidth, height)
            var rowY = 0f
            if (section.list == null) for ((r, row) in section.rows.withIndex()) {
                val h = rowHeights[row] ?: 0f
                placeRow(row, 0f, rowY, gridWidth, h, r, section.rows)
                rowY += h + spacingY
            }
            gridY += height + spacingY
        }
        if (frame == null) y = gridY
        for ((i, c) in captions.withIndex()) {
            if (!c.second) continue
            NNYogaNative.calculate(c.first.yoga, cw, Float.NaN)
            c.first.applyLayout(cx, y)
            y += captionHeights.getOrElse(i) { 0f }
        }
        return y
    }

    /** The content size of the last `applyLayout` (`firstBaseline` lays the parts out first when it is another). */
    private var laidOutW = Float.NaN
    private var laidOutH = Float.NaN

    /** The table's first baseline, from its box's border-box top (CSS 2.1 §17.5.3, CSS Tables 3 §3.10.1, as Chrome): its
     *  first row's, the lowest first baseline of the row's cells aligned to `baseline` (their content's: NNIntrinsic),
     *  else the bottom of the lowest cell's content box; null without a row (the caller synthesizes one). An inline-table
     *  on a line, a table as a baseline-aligned flex item. `w` × `h`: the table box's border-box size; Yoga asks a flex
     *  item's baseline before the item's own layout, so the parts are laid out at that size first when they are not. */
    fun firstBaseline(w: Float, h: Float): Float? {
        val box = box ?: return null
        val section = sections.firstOrNull { it.rows.isNotEmpty() } ?: return null
        val row = section.rows.first()
        val l = box.readLayout()
        val (left, top, right, bottom) = listOf(l[8] + l[12], l[9] + l[13], l[10] + l[14], l[11] + l[15])
        val cw = w - left - right
        val ch = h - top - bottom
        if (laidOutW != cw || laidOutH != ch) applyLayout(left, top, cw, ch)
        // the row's top in the table box (relative offsets are not part of the layout: CSS Position 3 §3.4)
        val rowTop = (frame?.layoutFrame?.get(1) ?: 0f) + section.box.layoutFrame[1] - relativeShift(section.box)[1] + row.layoutFrame[1] - relativeShift(row)[1]
        var baseline: Float? = null
        var lowest = 0f
        for (cell in row.tablePart.cells) {
            val c = cell.box
            val y = c.layoutFrame[1] - relativeShift(c)[1] // a relative cell's place before its shift
            val align = (c.style ?: c.owner?.style)?.get(NNProp.verticalAlign)?.keyword ?: "baseline"
            if (align == "baseline") NNIntrinsic.firstBaseline(c)?.let { b -> baseline = max(baseline ?: 0f, y + b) }
            val cl = c.readLayout()
            lowest = max(lowest, y + c.layoutFrame[3] - cl[11] - cl[15] - c.tablePart.alignBottom)
        }
        return rowTop + (baseline ?: lowest)
    }

    private fun rowHeightsOf(rows: List<NNBox>): MutableList<Float> {
        val heights = rows.map { row -> row.tablePart.cells.filter { it.rowSpan <= 1 }.fold(specifiedHeight(row)) { a, c -> max(a, natural(c)) } }.toMutableList()
        for ((r, row) in rows.withIndex()) {
            for (cell in row.tablePart.cells) {
                if (cell.rowSpan <= 1 || r + cell.rowSpan > rows.size) continue
                val have = (r until r + cell.rowSpan).fold(0f) { a, i -> a + heights[i] } + spacingY * (cell.rowSpan - 1)
                val need = natural(cell)
                if (need > have) heights[r + cell.rowSpan - 1] += need - have
            }
        }
        return heights
    }

    private fun placeRow(row: NNBox, x: Float, y: Float, w: Float, h: Float, index: Int, rows: List<NNBox>) {
        val shift = relativeShift(row)
        row.place(x + shift[0], y + shift[1], w, h)
        for (cell in row.tablePart.cells) {
            var height = h
            if (cell.rowSpan > 1 && index + cell.rowSpan <= rows.size) {
                height = (index until index + cell.rowSpan).fold(0f) { a, i -> a + (rowHeights[rows[i]] ?: 0f) } + spacingY * (cell.rowSpan - 1)
            }
            // an rtl table's columns run from the right (CSS 2.1 §17.5: the column order follows the table's direction)
            val cx = cellX(cell) - (columnX.firstOrNull() ?: 0f)
            place(cell.box, if (rtl) gridWidth - cx - cellWidth(cell) else cx, 0f, cellWidth(cell), height)
        }
        row.contentExtent[0] = w // (iOS: row.view.contentExtent)
        row.contentExtent[1] = h
    }

    /** A `position: relative` row group, row or cell is shifted by its insets once the table has placed it (CSS Position
     *  3 §3.4: relative positioning applies to table parts, as in Chrome): its cells move with it, and so do their absolute
     *  descendants. `left` wins over `right` (in an rtl table `right`), `top` over `bottom`; percentages resolve against the
     *  table's grid, `top`/`bottom` ones against the parent's (the table's, a row group's, a row's) specified height
     *  when it is a length, not its used height (CSS 2.1 §9.3.2 with §10.5: against an auto height they are auto; Chrome,
     *  WPT position-relative-011…013). Sticky parts: NNPositioning.updateSticky. */
    private fun relativeShift(part: NNBox): FloatArray {
        val s = if (part.isAnonymous) null else part.owner?.style
        if (s == null || s[NNProp.position].keyword != "relative") return FloatArray(2)
        val height = part.owner?.parent?.style?.get(NNProp.height)?.number?.toFloat() ?: Float.NaN
        fun px(v: NNStyleValue, basis: Float): Float? = when (v) {
            is NNStyleValue.Num -> v.value.toFloat()
            is NNStyleValue.Percent -> if (basis.isNaN()) null else (v.value / 100).toFloat() * basis
            else -> null
        }
        val left = px(s[NNProp.left], gridWidth)
        val right = px(s[NNProp.right], gridWidth)?.let { -it }
        return floatArrayOf((if (rtl) right ?: left else left ?: right) ?: 0f, px(s[NNProp.top], height) ?: px(s[NNProp.bottom], height)?.let { -it } ?: 0f)
    }

    private fun cellX(cell: NNTableCell): Float = columnX.getOrElse(cell.col) { 0f }
    private val rtl: Boolean get() = box?.style?.isRTL == true

    private fun cellWidth(cell: NNTableCell): Float {
        val end = min(cell.col + cell.colSpan, widths.size)
        if (cell.col >= end) return 0f
        return (cell.col until end).fold(0f) { a, i -> a + widths[i] } + spacingX * (end - cell.col - 1)
    }

    /** The height a cell needs: its content's, at least its specified height as a border-box height (`height` sizes the
     *  content box unless `box-sizing: border-box`, CSS Tables 3 §3.10.4 with Sizing 3: an empty `height: 60px` cell with
     *  1 px padding and 4 px collapsed borders is 66 px tall in Chrome, WPT ttwf-reftest-borderRadius). iOS: natural. */
    private fun natural(cell: NNTableCell): Float {
        val content = contentHeight(cell) // lays the cell out: its padding and (collapsed) borders below are current
        var specified = specifiedHeight(cell.box)
        if (specified > 0f && (cell.box.style ?: cell.box.owner?.style)?.get(NNProp.boxSizing)?.keyword != "border-box") {
            val l = cell.box.readLayout()
            specified += l[9] + l[11] + l[13] + l[15] - cell.box.tablePart.alignOffset + cell.box.tablePart.alignBottom // padding and border, top and bottom (the paddings carry the vertical-align offset once placed)
        }
        return max(content, specified)
    }

    private fun contentHeight(cell: NNTableCell): Float {
        val box = cell.box
        val width = cellWidth(cell)
        if (NNYogaNative.isDirty(box.yoga)) invalidate(box)
        if (box.tablePart.naturalWidth == width) return box.tablePart.naturalHeight
        prepareForMeasuring(box)
        NNYogaNative.set(box.yoga, NNYogaNative.SET_WIDTH, 0, width)
        NNYogaNative.calculate(box.yoga, width, Float.NaN)
        val height = box.readLayout()[3]
        box.tablePart.naturalWidth = width
        box.tablePart.naturalHeight = height
        box.tablePart.placedW = Float.NaN
        return height
    }

    /** Lays the cell out to fill its place in the row, its content aligned per `vertical-align`. Its height is definite for
     *  its content's percentages when it is a length, or when the row grew in a table whose height is not auto
     *  (NNDocument.tableBasis); else the cell is as tall as the row through a minimum height. */
    private fun place(box: NNBox, x: Float, y: Float, w: Float, h: Float) {
        val natural = if (box.tablePart.naturalHeight.isNaN()) h else box.tablePart.naturalHeight
        val style = box.style ?: box.owner?.style
        val align = style?.get(NNProp.verticalAlign)?.keyword
        fun aligned(content: Float) = max(h - content, 0f) * (if (align == "middle") 0.5f else if (align == "bottom") 1f else 0f)
        var offset = aligned(natural)
        val definite = !box.isAnonymous && style?.get(NNProp.height)?.number != null || specifiedHeight && h > natural + 0.01f
        // percentage children resolve only now: aligned by the height they come out at (`h-full` fills the cell)
        val percent = definite && offset > 0f && box.kind == NNBox.Kind.CONTAINER && box.items.any { i -> !i.isOutOfFlow && i.owner?.style?.let { box.documentRef.hasPercentHeight(it) } == true }
        // a `position: relative` cell is shifted as rows are (relativeShift), not by its Yoga root's own offset
        val shift = relativeShift(box)
        if (box.tablePart.placedW == w && box.tablePart.placedH == h && (percent || box.tablePart.alignOffset == offset) && !box.tablePart.holdsForeign && !NNYogaNative.isDirty(box.yoga)) {
            box.place(x + shift[0], y + shift[1], box.layoutFrame[2], box.layoutFrame[3])
            return
        }
        NNYogaNative.set(box.yoga, NNYogaNative.SET_WIDTH, 0, w)
        NNYogaNative.set(box.yoga, NNYogaNative.SET_MIN_HEIGHT, 0, if (definite) Float.NaN else h)
        NNYogaNative.set(box.yoga, NNYogaNative.SET_HEIGHT, 0, if (definite) h else Float.NaN)
        fun layout() = NNYogaNative.calculate(box.yoga, w, if (definite) h else Float.NaN)
        if (percent) {
            setAlignOffset(box, 0f)
            layout()
            val bottom = box.items.filter { !it.isOutOfFlow }.maxOfOrNull { val l = it.readLayout(); l[1] + l[3] + l[7] } ?: 0f
            val l = box.readLayout()
            offset = aligned(bottom + l[11] + l[15])
        }
        // the content box those percentages are of keeps its height, moved down in the cell, which is its absolute
        // descendants' containing block as it is: what the top padding takes the bottom one gives back
        setAlignOffset(box, offset, if (percent) offset else 0f)
        layout()
        val l = box.readLayout()
        val foreign = NNBox.foreignLayouts
        box.applyLayout(x + shift[0] - l[0], y + shift[1] - l[1])
        box.tablePart.holdsForeign = NNBox.foreignLayouts != foreign
        box.tablePart.placedW = w
        box.tablePart.placedH = h
    }

    private fun prepareForMeasuring(box: NNBox) {
        setAlignOffset(box, 0f)
        NNYogaNative.set(box.yoga, NNYogaNative.SET_HEIGHT, 0, Float.NaN)
        NNYogaNative.set(box.yoga, NNYogaNative.SET_BOX_SIZING, 0, 0f)
        NNYogaNative.set(box.yoga, NNYogaNative.SET_MIN_HEIGHT, 0, Float.NaN)
        NNYogaNative.set(box.yoga, NNYogaNative.SET_MAX_HEIGHT, 0, Float.NaN)
    }

    private fun setAlignOffset(box: NNBox, offset: Float, bottom: Float = 0f) {
        val padding = NNYogaNative.stylePadding(box.yoga, NNYogaNative.EDGE_TOP)
        if (padding.isNaN()) return // percentage padding: not aligned
        if (padding != box.tablePart.alignPadding) { // (a class or the environment changed)
            box.tablePart.alignOffset = 0f
            box.tablePart.alignBottom = 0f
        }
        val end = NNYogaNative.stylePadding(box.yoga, NNYogaNative.EDGE_BOTTOM)
        if (box.tablePart.alignBottom != bottom && !end.isNaN()) {
            NNYogaNative.set(box.yoga, NNYogaNative.SET_PADDING, NNYogaNative.EDGE_BOTTOM, end - (bottom - box.tablePart.alignBottom)) // (may be negative)
            box.tablePart.alignBottom = bottom
        }
        if (box.tablePart.alignOffset == offset) return
        NNYogaNative.set(box.yoga, NNYogaNative.SET_PADDING, NNYogaNative.EDGE_TOP, padding + (offset - box.tablePart.alignOffset))
        box.tablePart.alignOffset = offset
        box.tablePart.alignPadding = NNYogaNative.stylePadding(box.yoga, NNYogaNative.EDGE_TOP)
    }

    private fun invalidate(box: NNBox) {
        box.tablePart.naturalWidth = Float.NaN
        box.tablePart.naturalHeight = Float.NaN
        box.tablePart.maxContent = null
        box.tablePart.placedW = Float.NaN
    }

    private fun maxContent(box: NNBox): Float {
        if (NNYogaNative.isDirty(box.yoga)) invalidate(box)
        box.tablePart.maxContent?.let { return it }
        setAlignOffset(box, 0f)
        NNYogaNative.set(box.yoga, NNYogaNative.SET_WIDTH, 0, Float.NaN)
        NNYogaNative.set(box.yoga, NNYogaNative.SET_HEIGHT, 0, Float.NaN)
        NNYogaNative.set(box.yoga, NNYogaNative.SET_MIN_WIDTH, 0, Float.NaN)
        NNYogaNative.set(box.yoga, NNYogaNative.SET_MAX_WIDTH, 0, Float.NaN)
        NNYogaNative.calculate(box.yoga, Float.NaN, Float.NaN)
        val width = box.readLayout()[2]
        box.tablePart.maxContent = width
        box.tablePart.naturalWidth = Float.NaN
        box.tablePart.placedW = Float.NaN
        return width
    }

    private fun specifiedHeight(box: NNBox): Float = ((box.style ?: box.owner?.style)?.get(NNProp.height)?.number ?: 0.0).toFloat()

    /** A row's percentage height: its own, or the largest of its cells' (0: none). */
    private fun percentHeight(row: NNBox): Float {
        fun own(box: NNBox): Float = if (box.isAnonymous) 0f else ((box.style ?: box.owner?.style)?.get(NNProp.height) as? NNStyleValue.Percent)?.value?.toFloat() ?: 0f
        return row.tablePart.cells.filter { it.rowSpan <= 1 }.fold(own(row)) { a, c -> max(a, own(c.box)) }
    }

    private fun blockHeight(box: NNBox, width: Float): Float {
        NNYogaNative.calculate(box.yoga, width, Float.NaN)
        val l = box.readLayout()
        return l[3] + l[5] + l[7]
    }

    companion object {
        /** Rows of a virtual row group measured for column widths. */
        const val SAMPLE = 32

        /** Places a row group's cells in grid columns: a cell skips the columns that cells of the rows above still span. */
        fun placeCells(rows: List<List<NNTableCell>>): List<List<NNTableCell>> {
            var spanned = ArrayList<Int>()
            return rows.mapIndexed { r, cells ->
                var col = 0
                val placed = cells.map { c ->
                    while (col < spanned.size && spanned[col] > 0) col++
                    c.col = col
                    if (c.rowSpan == 0) c.rowSpan = rows.size - r // rowspan="0": to the end of the group
                    c.rowSpan = min(c.rowSpan, rows.size - r)
                    while (spanned.size < col + c.colSpan) spanned.add(0)
                    for (i in col until col + c.colSpan) spanned[i] = c.rowSpan
                    col += c.colSpan
                    c
                }
                spanned = ArrayList(spanned.map { max(it - 1, 0) })
                placed
            }
        }

        /** Collapsed borders of one row's cells (CSS 2.1 §17.6.2): the full winners (top, right, bottom, left) per cell. */
        fun collapse(row: NNTableRowContext, above: NNTableRowContext?, below: NNTableRowContext?, table: NNComputedStyle, columns: Int): List<List<NNTableBorder>> {
            val crossesAbove = above == null || above.group != null
            val crossesBelow = below == null || below.group != null
            return row.cells.map { cell ->
                val s = cell.style
                fun own(side: Int) = listOf(NNTableBorder.of(s, side, 4), NNTableBorder.of(row.row, side, 3))
                val top = ArrayList<NNTableBorder>()
                val bottom = ArrayList<NNTableBorder>()
                if (above != null) {
                    top += listOf(NNTableBorder.of(above.cell(cell.col)?.style, 2, 4), NNTableBorder.of(above.row, 2, 3), NNTableBorder.of(above.group, 2, 2))
                } else top.add(NNTableBorder.of(table, 0, 1))
                if (crossesAbove) top.add(NNTableBorder.of(row.group, 0, 2))
                top += own(0)
                bottom += own(2)
                if (crossesBelow) bottom.add(NNTableBorder.of(row.group, 2, 2))
                if (below != null) {
                    bottom += listOf(NNTableBorder.of(below.cell(cell.col)?.style, 0, 4), NNTableBorder.of(below.row, 0, 3), NNTableBorder.of(below.group, 0, 2))
                } else bottom.add(NNTableBorder.of(table, 2, 1))
                var left = mutableListOf(NNTableBorder.of(s, 3, 4))
                val right = mutableListOf(NNTableBorder.of(s, 1, 4))
                if (cell.col == 0) {
                    left = (listOf(NNTableBorder.of(table, 3, 1), NNTableBorder.of(row.group, 3, 2), NNTableBorder.of(row.row, 3, 3)) + left).toMutableList()
                } else row.cell(cell.col - 1)?.let { left.add(0, NNTableBorder.of(it.style, 1, 4)) }
                if (cell.col + cell.colSpan >= columns) {
                    right += listOf(NNTableBorder.of(row.row, 1, 3), NNTableBorder.of(row.group, 1, 2), NNTableBorder.of(table, 1, 1))
                } else row.cell(cell.col + cell.colSpan)?.let { right.add(NNTableBorder.of(it.style, 3, 4)) }
                listOf(top, right, bottom, left).map { NNTableBorder.winner(it) }
            }
        }
    }
}

/** The document's side of tables (NNDocument+Table.swift): which boxes table parts get, the grid built while the tree
 *  syncs, and collapsed borders. */
internal object NNTableSync {
    private val noBorders = List(4) { NNTableBorder.none }

    fun kind(d: NNDocument, el: NNElement, display: String): NNBox.Kind? = when (display) {
        "table", "inline-table" -> NNBox.Kind.TABLE
        // (also outside a table: an anonymous table wraps them, syncItems; in a flex or grid container they are blockified)
        "table-row-group", "table-header-group", "table-footer-group", "table-row" -> NNBox.Kind.TABLE_PART
        else -> null
    }

    /** A table-internal box whose parent is not its table parent (CSS 2.1 §17.2.1 rule 3, Tables 3 §3.2.3's missing
     *  parents): consecutive ones in a block container are wrapped in an anonymous table (NNDocument.syncItems), so
     *  `display: table-cell` divs in a block (or rows behind `display: contents`) lay out as a table, not as blocks. A
     *  caption keeps its own path (a shrink-to-fit block: NNDocument.placement), as NNTable's width does not take a
     *  caption's. The port of iOS's NNDocument.misparentedTablePart. */
    fun misparentedTablePart(el: NNElement): Boolean {
        if (el.isText) return false
        val d = el.style?.display ?: return false
        return d.startsWith("table-") && d != "table-caption"
    }

    /** An anonymous table around misparented table parts, item of the block container `el` (style `s`) at `place`: its
     *  style the initial values and the container's inherited ones. */
    fun syncAnonymousTable(d: NNDocument, el: NNElement, box: NNBox, parts: List<NNElement>, s: NNComputedStyle, place: NNYoga.Placement, definiteWidth: Boolean) {
        val style = anonymousStyle(d, "table", s)
        if (box.placement != place || box.style != box.tablePart.adjust(style)) { box.placement = place; box.apply(box.tablePart.adjust(style), place) }
        syncTable(d, el, box, style, definiteWidth, parts)
    }

    /** The widths `<col>` and `<colgroup>` elements give the columns they span (CSS Tables 3 §3.8: a column element's
     *  outer min-content and max-content widths are its `width`; HTML's `width` attribute is a presentational hint for
     *  it, `span` the number of columns): a column group with column children gives theirs, else its own to `span`
     *  columns. Pairs of (px, percentage), null: auto. The port of NNDocument.columnWidths (iOS). */
    fun columnWidths(el: NNElement): List<Pair<Float?, Float?>> {
        fun span(e: NNElement): Int = (e.props["span"]?.let { it.number ?: it.string?.toDoubleOrNull() } ?: 1.0).toInt().coerceIn(1, 1000)
        fun width(e: NNElement): Pair<Float?, Float?> {
            when (val w = e.style?.get(NNProp.width)) {
                is NNStyleValue.Num -> return Pair(w.value.toFloat(), null)
                is NNStyleValue.Percent -> return Pair(null, w.value.toFloat())
                else -> {}
            }
            val a = e.props["width"]?.let { v -> v.number?.toString() ?: v.string } ?: ""
            if (a.endsWith("%")) a.dropLast(1).toDoubleOrNull()?.let { return Pair(null, it.toFloat()) }
            return Pair(a.toDoubleOrNull()?.toFloat(), null)
        }
        val cols = el.children.filter { !it.isText && it.style?.display == "table-column" }
        if (el.style?.display == "table-column-group" && cols.isNotEmpty()) return cols.flatMap { c -> List(span(c)) { width(c) } }
        return List(span(el)) { width(el) }
    }

    /** `children`: an anonymous table's (the misparented parts it wraps; `el` is their parent, `s` the table's style). */
    fun syncTable(d: NNDocument, el: NNElement, box: NNBox, s: NNComputedStyle, definiteWidth: Boolean, children: List<NNElement>? = null) {
        val table = box.table ?: NNTable()
        table.box = box
        box.table = table
        val tablePlace = box.placement

        // Row groups in display order: the first header group first, the first footer group last; rows directly in the
        // table form anonymous groups, and so do the anonymous rows around its other children (CSS 2.1 §17.2.1).
        val groups = ArrayList<Pair<NNElement?, MutableList<RowSource>>>()
        val captions = ArrayList<NNElement>()
        val loose = ArrayList<NNElement>()
        val columns = ArrayList<Pair<Float?, Float?>>()
        fun addRow(row: RowSource) {
            val last = groups.lastOrNull()
            if (last != null && last.first == null) last.second.add(row) else groups.add(Pair(null, mutableListOf(row)))
        }
        fun flushLoose() { if (loose.isNotEmpty()) { addRow(RowSource(null, ArrayList(loose))); loose.clear() } }
        for (child in children ?: tableChildren(d, el)) {
            when (if (child.isText) null else child.style?.display) {
                "table-caption" -> { flushLoose(); captions.add(child) }
                // a virtual row group builds and places its own rows (NNVirtualList, NNTable as its row layout)
                "table-header-group", "table-row-group", "table-footer-group" -> {
                    flushLoose()
                    groups.add(Pair(child, if (child.virtual == null) rows(d, child) else ArrayList()))
                }
                "table-row" -> { flushLoose(); addRow(RowSource(child, emptyList())) }
                "table-column", "table-column-group" -> columns.addAll(columnWidths(child)) // not rendered: their widths
                else -> loose.add(child)
            }
        }
        flushLoose()
        groups.indexOfFirst { it.first?.style?.display == "table-header-group" }.let { if (it > 0) groups.add(0, groups.removeAt(it)) }
        groups.indexOfFirst { it.first?.style?.display == "table-footer-group" }.let { if (it >= 0 && it < groups.size - 1) groups.add(groups.removeAt(it)) }

        val tableStyle = if (children != null) s else el.style ?: s
        table.begin(tableStyle)
        val percentWidth = when (val w = s[NNProp.width]) { is NNStyleValue.Percent -> true; is NNStyleValue.Lst -> w.items.any { it is NNStyleValue.Percent }; else -> false }
        table.cyclicPercent = percentWidth && !definiteWidth
        table.columnWidths = columns
        val anonymous = ArrayDeque(table.anonymousGroups)
        val anonymousRows = ArrayDeque(table.anonymousRows)
        val groupBoxes = ArrayList<NNBox>()
        class Entry(val context: NNTableRowContext, val box: NNBox?, val group: Int)
        val entries = ArrayList<Entry>()
        for ((g, group) in groups.withIndex()) {
            val element = group.first
            val groupBox = if (element != null) d.ensureBox(element) else anonymous.removeFirstOrNull() ?: NNBox(NNBox.Kind.TABLE_PART, el, true, d)
            groupBoxes.add(groupBox)
            if (groupBox.kind == NNBox.Kind.VIRTUAL) { entries.add(Entry(NNTableRowContext(), null, g)); continue }
            for (row in group.second) {
                val e = row.element
                row.box = if (e != null) d.ensureBox(e) else (anonymousRows.removeFirstOrNull() ?: NNBox(NNBox.Kind.TABLE_PART, el, true, d)).also {
                    it.owner = element ?: el // the element whose children it wraps
                    it.tablePart.content = row.content
                }
            }
            val placed = NNTable.placeCells(group.second.map { cellsOf(d, it.element?.let { e -> tableChildren(d, e) } ?: it.content, it.box!!) })
            for ((i, row) in group.second.withIndex()) {
                row.box!!.tablePart.cells = placed[i]
                table.noteColumns(placed[i])
                entries.add(Entry(NNTableRowContext(row.element?.style, placed[i]), row.box, g))
            }
        }
        for (a in anonymousRows) d.releaseLater(a)
        table.anonymousRows = groups.flatMap { g -> g.second.mapNotNull { if (it.element == null) it.box else null } }
        for (a in anonymous) d.releaseLater(a)
        table.anonymousGroups = groupBoxes.filter { it.isAnonymous }

        fun neighbor(j: Int, i: Int): NNTableRowContext? {
            if (j < 0 || j >= entries.size) return null
            val c = entries[j].context.copy()
            if (entries[j].group != entries[i].group) c.group = groups[entries[j].group].first?.style ?: NNComputedStyle.initial
            return c
        }
        val outer = MutableList(4) { NNTableBorder.none }
        table.neighbors.clear()
        for ((i, entry) in entries.withIndex()) {
            if (entry.box == null) { // a virtual row group: its rows meet these neighbours (syncTablePart)
                table.neighbors[groupBoxes[entry.group]] = Pair(neighbor(i - 1, i), neighbor(i + 1, i))
                continue
            }
            if (!table.collapse) {
                for (cell in entry.context.cells) setPart(cell.box, null, cell = true)
                continue
            }
            val row = entry.context.copy()
            row.group = groups[entry.group].first?.style
            val winners = NNTable.collapse(row, neighbor(i - 1, i), neighbor(i + 1, i), tableStyle, table.columnCount)
            for ((k, cell) in row.cells.withIndex()) {
                val w = winners[k]
                setPart(cell.box, w.map { it.half }, cell = true)
                if (i == 0) outer[0] = NNTableBorder.winner(listOf(outer[0], w[0]))
                if (i == entries.size - 1) outer[2] = NNTableBorder.winner(listOf(outer[2], w[2]))
                if (cell.col == 0 && outer[3].width == 0f) outer[3] = w[3]
                if (cell.col + cell.colSpan >= table.columnCount && outer[1].width == 0f) outer[1] = w[1]
            }
        }
        if (table.collapse) {
            for (side in 0 until 4) if (outer[side].width == 0f) outer[side] = NNTableBorder.winner(listOf(NNTableBorder.of(tableStyle, side, 1), outer[side]))
        }
        val borders = if (table.collapse) outer.map { it.half } else null
        val frame = if (captions.isEmpty()) null else table.frame ?: NNBox(NNBox.Kind.TABLE_PART, el, true, d)
        table.frame = frame
        if (frame != null) {
            setPart(frame, borders, padding = table.collapse)
            frame.applyPaint(NNTablePart.frameStyle(frame.tablePart.adjust(tableStyle)))
        }
        if (setPart(box, if (frame == null) borders else null, padding = frame == null && table.collapse, wrapper = frame != null)) {
            if (children == null) reapply(el, box, tablePlace)
            else if (tablePlace != null) { box.placement = tablePlace; box.apply(box.tablePart.adjust(s), tablePlace) }
        }
        val painted = (frame ?: box).tablePart.adjust(tableStyle)
        fun px(p: NNProp) = (painted[p].number ?: 0.0).toFloat()
        table.edges = px(NNProp.paddingLeft) + px(NNProp.paddingRight) + px(NNProp.borderLeftWidth) + px(NNProp.borderRightWidth)
        table.frameInsets = if (frame == null) FloatArray(4) else floatArrayOf(px(NNProp.paddingLeft) + px(NNProp.borderLeftWidth),
            px(NNProp.paddingTop) + px(NNProp.borderTopWidth), px(NNProp.paddingRight) + px(NNProp.borderRightWidth),
            px(NNProp.paddingBottom) + px(NNProp.borderBottomWidth))
        // (its box-sizing box, as Yoga takes a table box's height without captions)
        val contentBox = if (tableStyle[NNProp.boxSizing].keyword == "content-box") table.frameInsets[1] + table.frameInsets[3] else 0f
        table.frameMinHeight = if (frame == null) 0f else max((tableStyle[NNProp.height].number ?: 0.0).toFloat(), (tableStyle[NNProp.minHeight].number ?: 0.0).toFloat()) + contentBox

        // Sync the parts: groups and rows paint no borders; cells are Yoga roots.
        val partPlace = NNYoga.Placement(viewportHeight = d.env.height, viewportWidth = d.env.width.toDouble())
        for ((gi, group) in groups.withIndex()) {
            val groupBox = groupBoxes[gi]
            setPart(groupBox, noBorders)
            val g = group.first
            val list = if (groupBox.kind == NNBox.Kind.VIRTUAL) g?.virtual else null
            if (g != null) {
                if (g.style?.get(NNProp.position)?.keyword == "sticky") d.positioning.addSticky(groupBox)
                list?.rowLayout = table
                d.sync(g, groupBox, partPlace, true)
            } else groupBox.applyPaint(ANON)
            // a positioned row group is the containing block of its cells' absolute boxes (NNBox.foreignBlock), a
            // transformed (or contained) one of their fixed boxes too (Transforms 1 §2; WPT
            // transform-transformed-tbody-contains-fixed-position): its rows sync after its own sync returned
            val groupFixed = g?.style?.let { dev.nextnative.style.NNContainment.isContainer(it.containment(false)) || NNStacking.transformsBlock(it) } == true
            val groupBlock = groupFixed || g?.style?.get(NNProp.position)?.keyword.let { it != null && it != "static" }
            if (groupBlock) { d.blockContainers++; d.blockContainerBoxes.add(groupBox) }
            if (groupFixed) d.fixedContainers++
            val rowBoxes = try { group.second.mapNotNull { source ->
                val rowBox = source.box ?: return@mapNotNull null
                setPart(rowBox, noBorders)
                val row = source.element
                if (row == null) { // an anonymous row: the table's (or group's) inherited style
                    val style = anonymousStyle(d, "table-row", g?.style ?: tableStyle)
                    rowBox.applyPaint(style)
                    syncCells(d, rowBox, style)
                    return@mapNotNull rowBox
                }
                if (row.style?.get(NNProp.position)?.keyword == "sticky") d.positioning.addSticky(rowBox)
                d.sync(row, rowBox, partPlace, true)
                rowBox
            } } finally {
                if (groupBlock) { d.blockContainers--; d.blockContainerBoxes.removeAt(d.blockContainerBoxes.size - 1) }
                if (groupFixed) d.fixedContainers--
            }
            if (list == null) groupBox.setItems(rowBoxes)
            table.addSection(groupBox, rowBoxes, list)
        }
        for (caption in captions) {
            val captionBox = d.ensureBox(caption)
            d.sync(caption, captionBox, partPlace, true)
            table.addCaption(captionBox, caption.style?.get(NNProp.captionSide)?.keyword == "bottom")
        }
        frame?.setItems(groupBoxes)
        val grid = frame?.let { listOf(it) } ?: groupBoxes
        box.setItems(table.captions.filter { !it.second }.map { it.first } + grid + table.captions.filter { it.second }.map { it.first })
        table.measureColumns()
        // A table is as wide as its columns, never narrower than their minimum, and may overflow its container; in
        // block flow it is not stretched (a flex item is). A percentage min-width (Tailwind `min-w-full`) against its
        // containing block, the columns' minimum still the floor (NNDocument.applyTableMinWidth; the columns spread over
        // the width: measure exact).
        NNYogaNative.set(box.yoga, NNYogaNative.SET_WIDTH, 0, Float.NaN)
        // a percentage width (but 100 %, stretched below) against a content-sized container: auto while that container is
        // sized (the measure's cyclicPercent), then that share of its final width, which Yoga gives it (CalculateLayout.cpp:
        // a content-sized box with percentage children is laid out at its max-content width; CSS Sizing 3 §5.2.1): a
        // `w-1/2` table in a `w-fit` box was as wide as the box (Chrome: half)
        val percent = (s[NNProp.width] as? NNStyleValue.Percent)?.value
        if (table.cyclicPercent && percent != null && percent != 100.0) NNYogaNative.set(box.yoga, NNYogaNative.SET_WIDTH, 1, percent.toFloat())
        val minPercent = (s[NNProp.minWidth] as? dev.nextnative.style.NNStyleValue.Percent)?.value
        table.minWidthPercent = minPercent?.toFloat()
        if (minPercent != null) d.applyTableMinWidth(box, force = true)
        else NNYogaNative.set(box.yoga, NNYogaNative.SET_MIN_WIDTH, 0, max(table.minContentWidth + table.edges, (s[NNProp.minWidth].number ?: 0.0).toFloat()))
        // (a 100 % table against a content-sized container is stretched to its final width: NNTable.cyclicPercent)
        if (box.placement?.inBlockFlow == true && (s[NNProp.alignSelf].keyword ?: "auto") in setOf("auto", "stretch", "normal")
            && !(table.cyclicPercent && s[NNProp.width] == NNStyleValue.Percent(100.0))) {
            NNYogaNative.set(box.yoga, NNYogaNative.SET_ALIGN_SELF, 0, NNYoga.ALIGN_FLEX_START.toFloat())
        } else if (box.placement?.inFlexColumn == true && s[NNProp.width] != NNStyleValue.Keyword("auto") && !NNYoga.isStretch(s[NNProp.width])
            && !(table.cyclicPercent && s[NNProp.width] == NNStyleValue.Percent(100.0))) {
            // a column flex item stretches only with an auto width (CSS Align 3 §6.1): a table of its own width is that wide
            // at the start (WPT table-as-item-min-height-1; Swift: NNDocument+Table.syncTable)
            var p = el.parent
            while (p != null && p.style?.display == "contents") p = p.parent
            val ps = p?.style
            if (ps != null && d.stretchedInColumnItem(s, ps)) NNYogaNative.set(box.yoga, NNYogaNative.SET_ALIGN_SELF, 0, NNYoga.ALIGN_FLEX_START.toFloat())
        }
        // An absolutely positioned table with both insets on an axis and an auto size there is as large as its content,
        // not stretched (CSS Position 3 §5.1: a table's automatic size is fit-content): the end inset is left to Yoga
        // undefined and the auto margins share what the insets leave (NNBox auto margins; WPT position-absolute-center-007).
        val position = s[NNProp.position].keyword
        if (position == "absolute" || position == "fixed") {
            fun auto(p: NNProp) = s[p].keyword == "auto"
            if (auto(NNProp.height) && !auto(NNProp.top) && !auto(NNProp.bottom)) NNYogaNative.set(box.yoga, NNYogaNative.SET_POSITION, NNYogaNative.EDGE_BOTTOM, Float.NaN)
            if (auto(NNProp.width) && !auto(NNProp.left) && !auto(NNProp.right))
                NNYogaNative.set(box.yoga, NNYogaNative.SET_POSITION, if (s.isRTL) NNYogaNative.EDGE_LEFT else NNYogaNative.EDGE_RIGHT, Float.NaN)
        }
        NNYogaNative.markDirty(box.yoga) // its parts are separate Yoga trees: their changes do not reach it
        box.textDirty = false // (its anonymous cells took it)
        for (b in groupBoxes) b.textDirty = false
        table.appliedMinHeight = 0f // the style's min-height again (NNYoga.apply): resolveTableHeights decides after layout
        d.tableBoxes.add(box)
    }

    /** `display: table-row` (row groups' rows are synced by their table): a row of a virtual row group gets its cells and
     *  collapsed borders here; every row syncs its cells, which become its items. */
    fun syncTablePart(d: NNDocument, el: NNElement, box: NNBox) {
        if (el.style?.display != "table-row") return
        val group = el.parent
        val list = group?.virtual
        val table = list?.rowLayout as? NNTable
        if (list != null && table != null) {
            val cells = NNTable.placeCells(listOf(cellsOf(d, tableChildren(d, el), box)))[0]
            box.tablePart.cells = cells
            table.noteColumns(cells)
            val rowPlace = box.placement
            if (setPart(box, noBorders)) reapply(el, box, rowPlace)
            val tableStyle = table.box?.owner?.style
            val groupBox = group.box
            if (table.collapse && tableStyle != null && groupBox != null) {
                // rows next to this one are taken to look like it (homogeneous rows); the group's first and last rows
                // meet the rows around the group
                val me = NNTableRowContext(el.style, cells)
                val around = table.neighbors[groupBox]
                val position = list.position(el)
                val first = position?.index == 0
                val last = position != null && position.index == position.count - 1
                val row = me.copy()
                row.group = group.style
                val winners = NNTable.collapse(row, if (first) around?.first else me, if (last) around?.second else me, tableStyle, table.columnCount)
                for ((k, cell) in cells.withIndex()) setPart(cell.box, winners[k].map { it.half }, cell = true)
            } else {
                for (cell in cells) setPart(cell.box, null, cell = true)
            }
        }
        syncCells(d, box, el.style)
        box.textDirty = false // (its anonymous cells took it)
    }

    /** Syncs a row's cells, which become its items: an anonymous cell lays its content out as a block container with
     *  the row's inherited style (CSS 2.1 §17.2.1). */
    private fun syncCells(d: NNDocument, row: NNBox, parent: NNComputedStyle?) {
        val place = NNYoga.Placement(viewportHeight = d.env.height, viewportWidth = d.env.width.toDouble())
        for (cell in row.tablePart.cells) {
            val c = cell.box.owner ?: continue
            if (!cell.box.isAnonymous) {
                // a sticky cell (a table's first column in an `overflow-x-auto` box): rows sync their cells each flush
                if (c.style?.get(NNProp.position)?.keyword == "sticky") d.positioning.addSticky(cell.box)
                d.sync(c, cell.box, place, true)
                continue
            }
            val s = cell.box.tablePart.adjust(anonymousStyle(d, "table-cell", parent))
            if (cell.box.placement != place || cell.box.style != s) {
                cell.box.placement = place
                cell.box.apply(s, place)
            }
            if (c.box?.textDirty == true) cell.box.textDirty = true // its text is the element's (text changes mark it)
            // (a Yoga root as a cell element is: its absolute boxes resolve against a containing block outside it,
            // NNBox.foreignBlock; WPT contain-layout-011's misparented row group)
            d.cellMarks.add(Pair(d.blockContainerBoxes.size, cell.box))
            d.syncItems(c, cell.box, s, true, cell.box.tablePart.content)
            d.cellMarks.removeAt(d.cellMarks.size - 1)
        }
        row.setItems(row.tablePart.cells.map { it.box })
    }

    /** The style of an anonymous table box: the initial values and its parent box's inherited ones (CSS 2.1 §17.2.1). */
    fun anonymousStyle(d: NNDocument, display: String, parent: NNComputedStyle?): NNComputedStyle {
        val c = NNComputedStyle.initial
        if (parent != null) for (p in d.styles.inheritedProps) c[p] = parent[p]
        c[NNProp.display] = NNStyleValue.Keyword(display)
        for (p in NNTableBorder.widths) c[p] = NNStyleValue.Num(0.0) // `medium` computes to 0 with `border-style: none`
        return c
    }

    /** A row of a table or row group: a `table-row` element, or an anonymous row around `content` (its box set by
     *  syncTable). */
    private class RowSource(val element: NNElement?, val content: List<NNElement>) { var box: NNBox? = null }

    /** A row group's rows: its `table-row` children, and anonymous rows around the others (consecutive ones together). */
    private fun rows(d: NNDocument, group: NNElement): MutableList<RowSource> {
        val out = ArrayList<RowSource>()
        val loose = ArrayList<NNElement>()
        for (child in tableChildren(d, group)) {
            if (!child.isText && child.style?.display == "table-row") {
                if (loose.isNotEmpty()) { out.add(RowSource(null, ArrayList(loose))); loose.clear() }
                out.add(RowSource(child, emptyList()))
            } else loose.add(child)
        }
        if (loose.isNotEmpty()) out.add(RowSource(null, ArrayList(loose)))
        return out
    }

    /** A row's cells in document order with their spans: its `table-cell` children, and an anonymous cell around each run
     *  of its other children (CSS 2.1 §17.2.1; boxes of the row's earlier anonymous cells reused in order). */
    private fun cellsOf(d: NNDocument, children: List<NNElement>, row: NNBox): List<NNTableCell> {
        val pool = ArrayDeque(row.tablePart.cells.map { it.box }.filter { it.isAnonymous })
        val out = ArrayList<NNTableCell>()
        val run = ArrayList<NNElement>()
        val owner = row.owner // the element whose children the anonymous cells wrap
        fun flush() {
            if (run.isEmpty()) return
            val cell = pool.removeFirstOrNull() ?: NNBox(NNBox.Kind.CONTAINER, owner, true, d)
            cell.owner = owner
            cell.tablePart.content = ArrayList(run)
            out.add(NNTableCell(cell, 0, 1, 1))
            run.clear()
        }
        for (cell in children) {
            if (cell.isText || cell.style?.display != "table-cell") { run.add(cell); continue }
            flush()
            // HTML Living Standard §4.9.11: colSpan clamped to 1..1000, rowSpan clamped to 0..65534 (prevents 2.1B-column OOM)
            fun span(key: String, limit: Int): Int {
                val v = cell.props[key]
                val n = v?.number ?: v?.string?.toDoubleOrNull() ?: 1.0
                if (!n.isFinite()) return 1
                return n.toInt().coerceIn(0, limit)
            }
            out.add(NNTableCell(d.ensureBox(cell), 0, maxOf(span("colSpan", 1000), 1), span("rowSpan", 65534)))
        }
        flush()
        for (b in pool) d.releaseLater(b)
        return out
    }

    /** A tabular container's children taking part in its layout: white space between table parts (or at either end next
     *  to one) is not rendered (CSS 2.1 §17.2.1, step 1), whatever its `white-space` (CSS Tables 3 §3.2.1; Blink; the
     *  Swift twin's). */
    private fun tableChildren(d: NNDocument, el: NNElement): List<NNElement> {
        val kids = d.layoutChildren(el)
        fun isPart(i: Int) = i !in kids.indices || !kids[i].isText && kids[i].style?.display?.startsWith("table-") == true
        return kids.filterIndexed { i, c -> !(c.isText && isWhiteSpaceOnly(c) && isPart(i - 1) && isPart(i + 1)) }
    }

    /** A text node of white space only (spaces, tabs, line feeds, carriage returns, form feeds). */
    fun isWhiteSpaceOnly(node: NNElement): Boolean {
        val t = node.text ?: return false
        return t.all { it == ' ' || it == '\n' || it == '\t' || it == '\r' || it == '\u000C' }
    }

    /** Sets what the table replaces on a part's box; true when it changed (the box's style is applied again). */
    private fun setPart(box: NNBox, borders: List<NNTableBorder>?, cell: Boolean = false, padding: Boolean = false, wrapper: Boolean = false): Boolean {
        val part = box.tablePart
        if (part.borders == borders && part.dropsMargins == cell && part.dropsPadding == padding && part.wrapper == wrapper) return false
        // NNBox.paint takes square corners and dash scale from the border model, even
        // when a collapsed half-border equals the cell's separate border in every property.
        if ((part.borders == null) != (borders == null)) box.mark(NNBox.MOUNT_PAINT)
        part.borders = borders
        part.dropsMargins = cell
        part.dropsPadding = padding
        part.wrapper = wrapper
        box.placement = null
        return true
    }

    private fun reapply(el: NNElement, box: NNBox, place: NNYoga.Placement?) {
        val computed = el.style ?: return
        if (place == null) return
        box.placement = place
        box.apply(box.tablePart.adjust(computed), place)
    }

    private val ANON: NNComputedStyle = NNComputedStyle.initial.also { it[NNProp.display] = NNStyleValue.Keyword("block") }
}

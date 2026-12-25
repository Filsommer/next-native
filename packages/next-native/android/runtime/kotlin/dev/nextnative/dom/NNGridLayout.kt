// CSS grid on top of Yoga (which has none), the port of ios/Runtime/DOM/NNGridLayout.swift: the grid container is a
// measured Yoga leaf, its items are Yoga roots laid out into their grid areas. Covers what Tailwind apps use:
// grid-cols-N (repeat(N, minmax(0, 1fr))), fixed, %, fr and auto tracks, repeat(auto-fill|auto-fit), col-span/row-span
// and line placement, gaps, implicit rows from grid-auto-rows, row auto-flow (sparse), and justify/align-items/-self.
// `grid-template-columns: subgrid`: a grid item that is a grid itself lays its items out on the columns it spans of
// its parent; its items' max-content widths size those columns (with its padding and border at the edges), as in CSS.
// `grid-template-rows: subgrid` likewise: its items' heights size the parent's rows it spans (Grid 2 §9; iOS's twin).
// Simplifications as on iOS: `auto` tracks use the items' max-content size (shrunk toward their min-content when they
// overflow), a bare `1fr` (minmax(auto, 1fr)) is at least its items' min-content, column auto-flow and dense packing
// place like row flow; subgrid items count with their max-content only; line names on a subgrid are not taken.

package dev.nextnative.dom

import dev.nextnative.layout.NNYoga
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import dev.nextnative.model.NNSwift
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/** `subgrid`: the parent's columns the box spans, for a subgrid (`NNBox.subgridColumns`); `subgridRows` its rows for a
 *  row subgrid (`NNBox.subgridRows`). */
class NNGridLayout(s: NNComputedStyle, items: List<NNBox>, contentWidth: Float, contentHeight: Float? = null, subgrid: NNSubgridTracks? = null,
                   subgridRows: NNSubgridTracks? = null) {
    /** Content-box size: the given width and the height of all rows. */
    val width: Float
    val height: Float
    /** Each item's grid area (x, y, width, height) in content-box coordinates (same order as the items). */
    val areas: List<FloatArray>
    /** Its lines and line names: its absolutely positioned children's grid areas (Grid §9.1, NNBox.absoluteOrigin). */
    internal val lines: NNGridLines
    internal val names: NNGridNames
    private val justifyItems: String = s[NNProp.justifyItems].keyword ?: "normal"
    private val alignItems: String = s[NNProp.alignItems].keyword ?: "normal"
    /** Each item's rows (start, count), in the items' order (a row subgrid's contributions read its items'). */
    private val itemRows: List<IntArray>

    private sealed class Breadth {
        data class Length(val v: Float) : Breadth()
        object Auto : Breadth()
        data class Fr(val f: Float) : Breadth()
        /** fit-content(<length>)'s limit (a max only: min(max-content, max(auto, limit))). */
        data class Fit(val v: Float) : Breadth()
    }

    private class Track(val min: Breadth, val max: Breadth)
    private class Span(var start: Int, var count: Int)

    init {
        // An undefined width (max-content) is indefinite: columns size to their content, % tracks and
        // repeat(auto-fill) resolve as with no width, as in CSS.
        val definiteWidth = contentWidth.isFinite() && contentWidth < 1e9f
        val w = if (definiteWidth) contentWidth else 0f
        val inherited = if (isSubgrid(s)) subgrid else null
        // a subgrid uses its parent's column gap unless it sets its own
        val ownGap = s[NNProp.columnGap].let { it is NNStyleValue.Num || it is NNStyleValue.Percent }
        val colGap = if (inherited != null && !ownGap) inherited.gap else gap(s[NNProp.columnGap], w)
        val inheritedRows = if (isRowSubgrid(s)) subgridRows else null
        // a row subgrid uses its parent's row gap unless it sets its own
        val ownRowGap = s[NNProp.rowGap].let { it is NNStyleValue.Num || it is NNStyleValue.Percent }
        val rowGap = if (inheritedRows != null && !ownRowGap) inheritedRows.gap else gap(s[NNProp.rowGap], 0f)

        // (this layout repeats an auto repeat() once where the width is not definite, and in rows: so do its names)
        val names = NNGridNames(s, if (definiteWidth) w else 0f, 0f)
        val autoColumns = tracks(s[NNProp.gridAutoColumns], w, colGap)
        val autoRows = tracks(s[NNProp.gridAutoRows], 0f, rowGap)
        val columns = (inherited?.sizes?.map { Track(Breadth.Length(it), Breadth.Length(it)) }
            ?: (tracks(s[NNProp.gridTemplateColumns], w, colGap) + areaTracks(names.columns, autoColumns))).toMutableList()
        // (a row subgrid with no parent grid: `none`, Grid 2 §9)
        val rowTemplate = inheritedRows?.sizes?.map { Track(Breadth.Length(it), Breadth.Length(it)) }
            ?: ((if (isRowSubgrid(s)) emptyList() else tracks(s[NNProp.gridTemplateRows], 0f, rowGap)) + areaTracks(names.rows, autoRows))

        // 1. placement (row auto-flow, sparse)
        val explicitColumns = max(columns.size, 1)
        val placed = placement(items, explicitColumns, rowTemplate.size, names)
        val columnCount = max(explicitColumns, placed.maxOfOrNull { it.first.start + it.first.count } ?: 0)
        while (columns.size < columnCount) {
            columns.add(if (autoColumns.isEmpty()) Track(Breadth.Auto, Breadth.Auto) else autoColumns[(columns.size - explicitColumns).mod(autoColumns.size)])
        }
        val rowCount = max(rowTemplate.size, placed.maxOfOrNull { it.second.start + it.second.count } ?: 0)
        val rows = rowTemplate.toMutableList()
        while (rows.size < rowCount) rows.add(if (autoRows.isEmpty()) Track(Breadth.Auto, Breadth.Auto) else autoRows[(rows.size - rowTemplate.size).mod(autoRows.size)])

        // 2. column sizes
        var contributions: FloatArray? = null
        var minContributions: FloatArray? = null
        // content distribution (Box Alignment 3 §5.1): `normal` and `stretch` grow auto tracks into free space, the
        // others place the tracks in it
        val justifyContent = s[NNProp.justifyContent].keyword ?: "normal"
        val alignContent = s[NNProp.alignContent].keyword ?: "normal"
        // items spanning several columns (not a column subgrid's) grow its auto columns before `normal` / `stretch` gives
        // them the free space (Grid §12.5.3 before §12.8): sized without the stretch first when there are any. iOS's twin
        val spanningColumns = items.indices.filter { placed[it].first.count > 1 && placed[it].first.start >= 0 && !isSubgrid(items[it]) }
        val stretchColumns = stretches(justifyContent)
        var colSizes = size(columns, w, colGap, definiteWidth, stretchColumns && spanningColumns.isEmpty(), { index ->
            val c = contributions ?: columnContributions(items, placed, columns.size).also { contributions = it }
            c[index]
        }, { index ->
            val c = minContributions ?: minContributions(items, placed, columns.size).also { minContributions = it }
            c[index]
        })
        if (colSizes.isEmpty()) colSizes = floatArrayOf(w)
        if (spanningColumns.isNotEmpty() && colSizes.size == columns.size) {
            for (k in spanningColumns.sortedBy { placed[it].first.count }) {
                val c = placed[k].first
                if (c.start + c.count > colSizes.size) continue
                val range = c.start until c.start + c.count
                val have = range.sumOf { colSizes[it].toDouble() }.toFloat() + colGap * (c.count - 1)
                val grow = range.filter { columns[it].max is Breadth.Auto }
                var need = maxContentWidth(items[k]) - have
                if (definiteWidth) need = min(need, w - colSizes.sum() - colGap * (colSizes.size - 1))
                if (need > 0f && grow.isNotEmpty()) for (i in grow) colSizes[i] += need / grow.size
            }
            if (definiteWidth && stretchColumns && columns.none { it.max is Breadth.Fr }) {
                val grow = columns.indices.filter { columns[it].max is Breadth.Auto }
                val free = w - colSizes.sum() - colGap * (colSizes.size - 1)
                if (free > 0f && grow.isNotEmpty()) for (i in grow) colSizes[i] += free / grow.size
            }
        }
        val colFree = if (definiteWidth) w - colSizes.sum() - colGap * (colSizes.size - 1) else 0f
        val colStarts = starts(colSizes, colGap, justifyContent, colFree)
        // a subgrid with a gap of its own: its lines are the parent's, each moved in by half the difference between the
        // two gaps on the sides between its tracks, a track never below 0 (Grid 2 §9; WPT subgrid/grid-gap-012)
        if (inherited != null && colGap != inherited.gap && colSizes.size == inherited.sizes.size) {
            val d = (colGap - inherited.gap) / 2
            val n = colSizes.size
            var at = 0f
            for (i in 0 until n) {
                val start = at + (if (i > 0) d else 0f)
                val end = at + inherited.sizes[i] - (if (i < n - 1) d else 0f)
                colStarts[i] = start; colSizes[i] = maxOf(0f, end - start)
                at += inherited.sizes[i] + inherited.gap
            }
        }
        fun spanWidth(c: Span): Float {
            if (c.count <= 0 || c.start + c.count > colSizes.size) return 0f
            return colStarts[c.start + c.count - 1] + colSizes[c.start + c.count - 1] - colStarts[c.start]
        }

        // subgrid items get the columns they span, less their margin, padding and border at the edges (Grid 2 §9)
        for ((k, item) in items.withIndex()) {
            val c = placed[k].first
            if (!isSubgrid(item) || c.start + c.count > colSizes.size) continue
            val sizes = colSizes.copyOfRange(c.start, c.start + c.count)
            val (lead, trail) = inlineEdges(item)
            val m = marginsPx(item)
            sizes[0] = max(0f, sizes[0] - lead - m[0])
            sizes[sizes.size - 1] = max(0f, sizes[sizes.size - 1] - trail - m[1])
            item.subgridColumns = NNSubgridTracks(sizes.toList(), colGap)
        }

        // 3. row sizes from the items' heights at their area widths; a row subgrid's from its items' (rowContributions)
        val heights = FloatArray(items.size)
        val subRows = HashMap<Int, Float>()
        val subSpans = ArrayList<FloatArray>() // start, count, height
        val group = ArrayList<BaselineItem>() // baseline-aligned items by their start row (with a row subgrid's)
        for (k in items.indices) {
            val r = placed[k].second
            if (isRowSubgrid(items[k]) && r.count > 0) {
                val c = rowContributions(items[k], spanWidth(placed[k].first), r.count, rowGap)
                for ((j, h) in c.rows.withIndex()) subRows[r.start + j] = max(subRows[r.start + j] ?: 0f, h)
                for (sp in c.spans) subSpans.add(floatArrayOf(r.start + sp[0], sp[1], sp[2]))
                for (b in c.baseline) group.add(BaselineItem(b.box, r.start + b.row, b.ascent, b.extent))
                continue
            }
            heights[k] = heightOf(items[k], spanWidth(placed[k].first), justifyItems)
            if (inheritedRows == null && isBaselineAligned(items[k], alignItems)) group.add(BaselineItem(items[k], r.start, ascent(items[k]), -1f))
        }
        // baseline-sharing groups (Grid §11.5 step 1, Align 3 §9.3): in each row the items' baselines meet the largest
        // ascent, each moved down by the difference (its shim), which grows the row; a row subgrid's laid out by its parent
        // (whose rows they share: Grid 2 §9, WPT subgrid-baseline-003) keeps the shims it set. NNGridCpp: nn_grid.cpp.
        if (inheritedRows == null) {
            val top = HashMap<Int, Float>()
            for (b in group) top[b.row] = max(top[b.row] ?: -Float.MAX_VALUE, b.ascent)
            for (b in group) {
                val shim = (top[b.row] ?: b.ascent) - b.ascent
                b.box.gridBaselineShim = shim
                if (b.extent >= 0f) subRows[b.row] = max(subRows[b.row] ?: 0f, b.extent + shim)
                else { val i = items.indexOfFirst { it === b.box }; if (i >= 0) heights[i] += shim }
            }
        }
        val available = contentHeight?.takeIf { it.isFinite() && it > 0 }
        val rowContent = { index: Int ->
            var m = subRows[index] ?: 0f
            for (k in heights.indices) if (placed[k].second.start == index && placed[k].second.count == 1) m = max(m, heights[k])
            m
        }
        // (`normal` / `stretch` grow the auto rows into the free space after the spanning items: Grid §12.5 before §12.8)
        val rowSizes = size(rows, available ?: 0f, rowGap, available != null, false, rowContent, rowContent)
        // items spanning several rows grow their content-sized rows when they do not fit
        // (in the items' order, then the subgrids' items: iOS's twin)
        val spanning = placed.withIndex().filter { (i, p) -> p.second.count > 1 && !isRowSubgrid(items[i]) }
            .map { (i, p) -> floatArrayOf(p.second.start.toFloat(), p.second.count.toFloat(), heights[i]) } + subSpans
        for (sp in spanning) {
            val start = sp[0].toInt(); val count = sp[1].toInt(); val h = sp[2]
            if (start + count > rowSizes.size) continue
            val range = start until start + count
            val have = range.sumOf { rowSizes[it].toDouble() }.toFloat() + rowGap * (count - 1)
            val flexible = range.filter { rows[it].max != rows[it].min || rows[it].max is Breadth.Auto }
            if (h > have && flexible.isNotEmpty()) for (k in flexible) rowSizes[k] += (h - have) / flexible.size
        }
        if (available != null && stretches(alignContent) && rows.none { it.max is Breadth.Fr }) {
            val grow = rows.indices.filter { rows[it].max is Breadth.Auto }
            val free = available - rowSizes.sum() - rowGap * max(rowSizes.size - 1, 0)
            if (free > 0f && grow.isNotEmpty()) for (i in grow) rowSizes[i] += free / grow.size
        }
        val rowFree = if (available != null) available - rowSizes.sum() - rowGap * max(rowSizes.size - 1, 0) else 0f
        val rowStarts = starts(rowSizes, rowGap, alignContent, rowFree)
        // a row subgrid with a gap of its own: its lines are the parent's, moved in as a column subgrid's are
        if (inheritedRows != null && rowGap != inheritedRows.gap && rowSizes.size == inheritedRows.sizes.size) {
            val d = (rowGap - inheritedRows.gap) / 2
            val n = rowSizes.size
            var at = 0f
            for (i in 0 until n) {
                val start = at + (if (i > 0) d else 0f)
                val end = at + inheritedRows.sizes[i] - (if (i < n - 1) d else 0f)
                rowStarts[i] = start; rowSizes[i] = maxOf(0f, end - start)
                at += inheritedRows.sizes[i] + inheritedRows.gap
            }
        }
        // row subgrid items get the rows they span, less their margin, padding and border at the edges
        for ((k, item) in items.withIndex()) {
            val r = placed[k].second
            if (!isRowSubgrid(item) || r.count <= 0 || r.start + r.count > rowSizes.size) continue
            val sizes = rowSizes.copyOfRange(r.start, r.start + r.count)
            val (top, bottom) = blockEdges(item)
            val m = marginsPx(item)
            sizes[0] = max(0f, sizes[0] - top - m[2])
            sizes[sizes.size - 1] = max(0f, sizes[sizes.size - 1] - bottom - m[3])
            item.subgridRows = NNSubgridTracks(sizes.toList(), rowGap)
        }

        areas = placed.map { (col, row) ->
            val x = if (col.start < colStarts.size) colStarts[col.start] else 0f
            val y = if (row.start < rowStarts.size) rowStarts[row.start] else 0f
            val hgt = if (row.start + row.count <= rowSizes.size) rowStarts[row.start + row.count - 1] + rowSizes[row.start + row.count - 1] - y else 0f
            floatArrayOf(x, y, spanWidth(col), hgt)
        }
        height = if (inheritedRows != null) inheritedRows.sizes.sum() + inheritedRows.gap * max(inheritedRows.sizes.size - 1, 0)
            else rowSizes.sum() + rowGap * max(rowSizes.size - 1, 0)
        width = if (definiteWidth) w else colSizes.sum() + colGap * max(colSizes.size - 1, 0)
        // nn_grid_last_lines' format: no implicit tracks before the explicit grid here; each line's start and end edge
        fun axis(starts: FloatArray, sizes: FloatArray, explicit: Int): List<Float> {
            val n = min(starts.size, sizes.size)
            val out = mutableListOf(0f, explicit.toFloat(), (n + 1).toFloat())
            for (i in 0..n) {
                val end = if (i > 0) starts[i - 1] + sizes[i - 1] else if (n > 0) starts[0] else 0f
                out += listOf(if (i < n) starts[i] else end, end)
            }
            return out
        }
        lines = NNGridLines((axis(colStarts, colSizes, explicitColumns) + axis(rowStarts, rowSizes, rowTemplate.size)).toFloatArray())
        this.names = names
        itemRows = placed.map { intArrayOf(it.second.start, it.second.count) }
    }

    /** Lays the item out inside its area (stretch or start/center/end per axis); returns the origin to apply its layout at. */
    /** `rtl`: the grid's columns run from the right (the area is already mirrored), and so do start/end alignments. */
    fun place(item: NNBox, ax: Float, ay: Float, aw: Float, ah: Float, rtl: Boolean = false): FloatArray {
        val s = if (item.isAnonymous) null else item.owner?.style
        val justify = justification(s, justifyItems)
        val align = s?.get(NNProp.alignSelf)?.keyword?.takeIf { it != "auto" } ?: alignItems
        // `normal` is `stretch` except for a replaced item with a natural size (an image, an svg), which is sized as a
        // block-level one: `start` (Grid §6.2)
        val stretchX = stretchesItem(item, justify)
        val stretchY = stretchesItem(item, align)
        val autoHeight = s?.let { it[NNProp.height].number == null && it[NNProp.aspectRatio].number == null } ?: true
        val width = if (stretchX) aw else min(maxContentWidth(item), aw)
        NNGridCpp.areaPaddings(item, s, aw) // (`calc(% + px)` paddings against the area)
        // A Yoga root with an auto size and a max size is sized at most that (Yoga replaces ownerWidth with maxWidth):
        // pin the clamped width (area width when stretched, or shrink-to-fit clamped to the area) for this layout.
        val fillX = width.isFinite() && width < 1e9f && fills(s, NNProp.width, NNProp.maxWidth)
        val fillY = stretchY && autoHeight && fills(s, NNProp.height, NNProp.maxHeight)
        if (fillX && s != null) NNYogaNative.set(item.yoga, NNYogaNative.SET_WIDTH, 0, stretched(s, width, true))
        if (fillY && s != null) NNYogaNative.set(item.yoga, NNYogaNative.SET_HEIGHT, 0, stretched(s, ah, false))
        // a percentage height against the area (with a ratio too: `aspect-[2/1] h-full justify-self-stretch` is the area's)
        val percentHeight = s?.get(NNProp.height) is NNStyleValue.Percent
        val percent = NNGridCpp.areaHeights(item, s, ah)
        NNGridCpp.yogaLayouts++; NNYogaNative.calculate(item.yoga, width, if (stretchY && autoHeight || percentHeight) ah else aspectHeight(item, width))
        if (percent) NNGridCpp.areaHeights(item, s, null)
        if (fillX) NNYogaNative.set(item.yoga, NNYogaNative.SET_WIDTH, 0, Float.NaN)
        if (fillY) NNYogaNative.set(item.yoga, NNYogaNative.SET_HEIGHT, 0, Float.NaN)
        val l = item.readLayout()
        val usedW = l[2] + l[4] + l[6]
        val usedH = l[3] + l[5] + l[7]
        val x = offset(justify, aw - usedW)
        // a baseline-aligned item: below its shim (the row's baseline-sharing group, set by the layout of its row)
        val shim = if (align == "baseline" || align == "first baseline") item.gridBaselineShim else 0f
        return floatArrayOf(if (rtl) ax + aw - usedW - x else ax + x, ay + shim + offset(align, ah - usedH - shim))
    }

    companion object {
        /** Row auto-flow placement (sparse), in CSS's order (§8.5): items placed on both axes first, then items locked
         *  to a row, then the rest in document order with the cursor (an item with a definite column moves it down).
         *  Each item's (column, row) span, in the items' order. */
        private fun placement(items: List<NNBox>, explicitColumns: Int, explicitRows: Int, names: NNGridNames? = null): List<Pair<Span, Span>> {
            val placed = items.map { item -> // (col, row)
                val ist = if (item.isAnonymous) null else item.owner?.style
                val (c0, c1) = names?.lines(ist, true) ?: Pair(ist?.get(NNProp.gridColumnStart), ist?.get(NNProp.gridColumnEnd))
                val (r0, r1) = names?.lines(ist, false) ?: Pair(ist?.get(NNProp.gridRowStart), ist?.get(NNProp.gridRowEnd))
                Pair(span(c0, c1, explicitColumns), span(r0, r1, explicitRows))
            }
            val occupied = ArrayList<ArrayList<Boolean>>()
            var cursorRow = 0
            var cursorCol = 0
            fun isFree(row: Int, col: Span): Boolean =
                row >= occupied.size || (col.start until col.start + col.count).all { it >= occupied[row].size || !occupied[row][it] }
            fun fits(row: Span, col: Span): Boolean = (row.start until row.start + row.count).all { isFree(it, col) }
            fun occupy(col: Span, row: Span) {
                for (rr in row.start until row.start + row.count) {
                    while (occupied.size <= rr) occupied.add(ArrayList())
                    while (occupied[rr].size < col.start + col.count) occupied[rr].add(false)
                    for (cc in col.start until col.start + col.count) occupied[rr][cc] = true
                }
            }
            for ((col, row) in placed) if (col.start >= 0 && row.start >= 0) occupy(col, row)
            for ((col, row) in placed) {
                if (col.start >= 0 || row.start < 0) continue
                var c = 0
                while (c + col.count <= explicitColumns && !fits(row, Span(c, col.count))) c++
                col.start = if (c + col.count <= explicitColumns) c else 0
                occupy(col, row)
            }
            for ((col, row) in placed) {
                if (row.start >= 0) continue
                if (col.start >= 0) {
                    var r = cursorRow + if (col.start < cursorCol) 1 else 0
                    while (!fits(Span(r, row.count), col)) r++
                    row.start = r
                    cursorRow = r; cursorCol = col.start + col.count
                } else {
                    var r = cursorRow
                    var c = cursorCol
                    val width = max(explicitColumns, col.count) // a span wider than the grid adds implicit columns
                    while (true) {
                        if (c + col.count > width) { r++; c = 0; continue }
                        if (fits(Span(r, row.count), Span(c, col.count))) break
                        c++
                    }
                    col.start = c; row.start = r
                    cursorRow = r; cursorCol = c + col.count
                }
                occupy(col, row)
            }
            return placed
        }

        /** The grid's min-content width (its content box; Grid §11.5 under a min-content constraint): fixed tracks, the
         *  min-content contributions of its single-column items in `auto` (min-content, max-content) and bare `fr`
         *  (minmax(auto, fr)) columns, nothing for a `minmax(0, …)` one (Tailwind's grid-cols-N), and the gaps. A flex
         *  item's automatic minimum and a grid or table cell's minimum (NNIntrinsic.minContentWidth). Subgrids: 0. */
        fun minContentWidth(s: NNComputedStyle, items: List<NNBox>): Float {
            if (isSubgrid(s)) return 0f
            val colGap = gap(s[NNProp.columnGap], 0f)
            val names = NNGridNames(s, 0f, 0f)
            val autoColumns = tracks(s[NNProp.gridAutoColumns], 0f, colGap)
            val columns = (tracks(s[NNProp.gridTemplateColumns], 0f, colGap) + areaTracks(names.columns, autoColumns)).toMutableList()
            val explicitColumns = max(columns.size, 1)
            val placed = placement(items, explicitColumns, tracks(s[NNProp.gridTemplateRows], 0f, 0f).size + names.rows.areaTracks, names)
            val columnCount = max(explicitColumns, placed.maxOfOrNull { it.first.start + it.first.count } ?: 0)
            while (columns.size < columnCount) {
                columns.add(if (autoColumns.isEmpty()) Track(Breadth.Auto, Breadth.Auto) else autoColumns[(columns.size - explicitColumns).mod(autoColumns.size)])
            }
            val mins = minContributions(items, placed, columns.size)
            var total = colGap * max(columns.size - 1, 0)
            for ((i, t) in columns.withIndex()) {
                val lo = t.min
                total += if (lo is Breadth.Length) (if (t.max == Breadth.Auto) max(lo.v, mins[i]) else max(lo.v, 0f)) else mins[i]
            }
            return total
        }

        fun isSubgrid(s: NNComputedStyle): Boolean = s[NNProp.gridTemplateColumns].keyword == "subgrid"
        private fun isSubgrid(item: NNBox): Boolean = item.kind == NNBox.Kind.GRID && item.gridStyle?.let { isSubgrid(it) } == true
        fun isRowSubgrid(s: NNComputedStyle): Boolean = s[NNProp.gridTemplateRows].keyword == "subgrid"
        fun isAnySubgrid(s: NNComputedStyle): Boolean = isSubgrid(s) || isRowSubgrid(s)
        private fun isRowSubgrid(item: NNBox): Boolean = item.kind == NNBox.Kind.GRID && item.gridStyle?.let { isRowSubgrid(it) } == true

        /** What a row subgrid `item` spanning `count` rows needs of them (Grid 2 §9): per row the tallest of its single-row
         *  items at their columns' widths (its own layout's), its top padding and border added on its first row and its
         *  bottom ones on its last, half the difference of its own row gap from the parent's on each side between its
         *  rows; its items spanning rows (start, count, height); a nested row subgrid's own. iOS's twin. */
        private class Contributions(val rows: FloatArray, val spans: List<FloatArray>, val baseline: List<BaselineItem>)

        private fun rowContributions(item: NNBox, width: Float, count: Int, parentGap: Float): Contributions {
            val rows = FloatArray(count)
            val spans = ArrayList<FloatArray>()
            val baseline = ArrayList<BaselineItem>()
            val s = item.gridStyle ?: return Contributions(rows, spans, baseline)
            val flow = item.items.filter { !it.isOutOfFlow }
            val (lead, trail) = inlineEdges(item)
            val m = marginsPx(item)
            val inner = NNGridLayout(s, flow, max(0f, width - lead - trail - m[0] - m[1]), null, item.subgridColumns, NNSubgridTracks(List(count) { 0f }, parentGap))
            val own = s[NNProp.rowGap].let { it is NNStyleValue.Num || it is NNStyleValue.Percent }
            val g = if (own) gap(s[NNProp.rowGap], 0f) else parentGap
            // (its margins too: the edge items' extra layer of margin is the subgrid's margin, border and padding)
            val (top, bottom) = blockEdges(item)
            val d = (g - parentGap) / 2
            val above = { k: Int -> (if (k == 0) top + m[2] else 0f) + (if (k > 0) d else 0f) } // what row k of the parent has above the subgrid's row k
            val edges = { k: Int -> above(k) + (if (k == count - 1) bottom + m[3] else 0f) + (if (k < count - 1) d else 0f) }
            val alignItems = s[NNProp.alignItems].keyword ?: "normal"
            for ((j, sub) in flow.withIndex()) {
                if (j >= inner.itemRows.size) continue
                val r0 = inner.itemRows[j][0]; val n = inner.itemRows[j][1]
                if (r0 < 0 || r0 + n > count) continue
                if (isRowSubgrid(sub)) {
                    val c = rowContributions(sub, inner.areas[j][2], n, g)
                    for ((k, h) in c.rows.withIndex()) rows[r0 + k] = max(rows[r0 + k], h)
                    for (sp in c.spans) spans.add(floatArrayOf(r0 + sp[0], sp[1], sp[2]))
                    for (b in c.baseline) baseline.add(BaselineItem(b.box, r0 + b.row, b.ascent + above(r0 + b.row), b.extent + edges(r0 + b.row)))
                    continue
                }
                val h = heightOf(sub, inner.areas[j][2], inner.justifyItems)
                if (n == 1) rows[r0] = max(rows[r0], h) else spans.add(floatArrayOf(r0.toFloat(), n.toFloat(), h))
                if (isBaselineAligned(sub, alignItems)) baseline.add(BaselineItem(sub, r0, above(r0) + ascent(sub), if (n == 1) h + edges(r0) else -1f))
            }
            rows[0] += top + m[2]
            rows[count - 1] += bottom + m[3]
            for (k in 0 until count) rows[k] = max(0f, rows[k] + (if (k > 0) d else 0f) + (if (k < count - 1) d else 0f))
            return Contributions(rows, spans, baseline)
        }

        /** A baseline-aligned item (NNGridLayout's groups): its start row (the grid's), its ascent from that row's top (its
         *  margin, and the edges of the row subgrids around it on that row), and the height it gives that row with its
         *  edges (-1: its own grid's item, its height is the grid's own `heights`; or an item spanning rows). iOS's twin. */
        private class BaselineItem(val box: NNBox, val row: Int, val ascent: Float, val extent: Float)

        /** `align-self: baseline` (`first baseline`), else the grid's `align-items`, with no auto block margin (Align 3 §9.3). */
        private fun isBaselineAligned(item: NNBox, alignItems: String): Boolean {
            val s = if (item.isAnonymous) null else item.owner?.style
            val a = s?.get(NNProp.alignSelf)?.keyword?.takeIf { it != "auto" } ?: alignItems
            return (a == "baseline" || a == "first baseline") && s?.get(NNProp.marginTop)?.keyword != "auto" && s?.get(NNProp.marginBottom)?.keyword != "auto"
        }

        /** The item's top margin plus its first baseline, its Yoga root laid out (`heightOf`). */
        private fun ascent(item: NNBox): Float = NNYogaNative.firstBaseline(item.yoga) + marginsPx(item)[2]

        /** A box's px margins (left, right, top, bottom; percentages and auto count as 0). iOS's twin. */
        private fun marginsPx(item: NNBox): FloatArray {
            if (item.isAnonymous) return FloatArray(4)
            val s = item.owner?.style ?: return FloatArray(4)
            fun px(p: NNProp) = (s[p].number ?: 0.0).toFloat()
            return floatArrayOf(px(NNProp.marginLeft), px(NNProp.marginRight), px(NNProp.marginTop), px(NNProp.marginBottom))
        }

        /** A box's top and bottom padding + border from its style (percentages count as 0). */
        private fun blockEdges(item: NNBox): Pair<Float, Float> {
            if (item.isAnonymous) return 0f to 0f
            val s = item.owner?.style ?: return 0f to 0f
            fun px(p: NNProp) = (s[p].number ?: 0.0).toFloat()
            return (px(NNProp.paddingTop) + px(NNProp.borderTopWidth)) to (px(NNProp.paddingBottom) + px(NNProp.borderBottomWidth))
        }

        /** The max-content width each of `count` columns needs: single-column items', and for subgrid items, their own
         *  items' in the columns they span (with the subgrid's margin, padding and border on its edge columns: Grid 2 §9;
         *  nested subgrids too). */
        private fun columnContributions(items: List<NNBox>, placed: List<Pair<Span, Span>>, count: Int): FloatArray {
            val need = FloatArray(count)
            for ((k, item) in items.withIndex()) {
                val c = placed[k].first
                if (c.start + c.count > count) continue
                if (isSubgrid(item)) {
                    val flow = item.items.filter { !it.isOutOfFlow }
                    val inner = columnContributions(flow, placement(flow, c.count, 0), c.count)
                    val (lead, trail) = inlineEdges(item)
                    val m = marginsPx(item)
                    inner[0] += lead + m[0]
                    inner[inner.size - 1] += trail + m[1]
                    for (j in inner.indices) need[c.start + j] = max(need[c.start + j], inner[j])
                } else if (c.count == 1) {
                    need[c.start] = max(need[c.start], maxContentWidth(item))
                }
            }
            return need
        }

        /** The min-content width each of `count` columns needs from its single-column items (`min-width: auto` of a grid
         *  item: its longest word, a nowrap line, a fixed width). */
        private fun minContributions(items: List<NNBox>, placed: List<Pair<Span, Span>>, count: Int): FloatArray {
            val need = FloatArray(count)
            for ((k, item) in items.withIndex()) {
                val c = placed[k].first
                if (c.count != 1 || c.start >= count || isSubgrid(item)) continue
                val s = if (item.isAnonymous) null else item.owner?.style
                val margins = ((s?.get(NNProp.marginLeft)?.number ?: 0.0) + (s?.get(NNProp.marginRight)?.number ?: 0.0)).toFloat()
                need[c.start] = max(need[c.start], minimumWidth(item, s) + margins)
            }
            return need
        }

        /** An item's minimum contribution's border box (Grid §6.6): its `min-width`; for `auto`, its min-content width,
         *  or none for a scroll container (`overflow` other than visible or clip). Padding and border are its floor. */
        private fun minimumWidth(item: NNBox, s: NNComputedStyle?): Float {
            if (s == null) return NNIntrinsic.minContentWidth(item)
            val (lead, trail) = inlineEdges(item)
            return when (val v = s[NNProp.minWidth]) {
                is NNStyleValue.Num -> max(v.value.toFloat() + (if (s[NNProp.boxSizing].keyword == "content-box") lead + trail else 0f), lead + trail)
                is NNStyleValue.Percent -> lead + trail
                else -> {
                    val scrolls = listOf(s[NNProp.overflowX], s[NNProp.overflowY]).any { it.keyword != "visible" && it.keyword != "clip" }
                    if (scrolls) lead + trail else NNIntrinsic.minContentWidth(item)
                }
            }
        }

        /** An auto size with a max size along an axis (a Yoga root sizes it at most the max: it would shrink-wrap). Only
         *  `auto` stretches (Box Alignment 3 §6.1): a sizing keyword (`w-fit`, `w-max`, `w-min`) keeps its own size. */
        internal fun fills(s: NNComputedStyle?, size: NNProp, maxSize: NNProp): Boolean {
            if (s == null || s[size].keyword != "auto") return false
            val m = s[maxSize]
            return m is NNStyleValue.Num || m is NNStyleValue.Percent
        }

        /** A stretched item's size along an axis (`basis`: its area): the area less the item's margins, clamped by its
         *  min and max sizes (percentages of the area). */
        private fun stretched(s: NNComputedStyle, basis: Float, horizontal: Boolean): Float {
            fun px(v: NNStyleValue): Float? = when (v) {
                is NNStyleValue.Num -> v.value.toFloat()
                is NNStyleValue.Percent -> (v.value / 100).toFloat() * basis
                else -> null
            }
            val a = if (horizontal) NNProp.marginLeft else NNProp.marginTop
            val b = if (horizontal) NNProp.marginRight else NNProp.marginBottom
            var size = basis - (px(s[a]) ?: 0f) - (px(s[b]) ?: 0f)
            if (s[NNProp.boxSizing].keyword == "content-box") {
                size -= if (horizontal) NNIntrinsic.horizontalEdges(s) else NNIntrinsic.verticalEdges(s)
            }
            px(s[if (horizontal) NNProp.maxWidth else NNProp.maxHeight])?.let { size = min(size, it) }
            px(s[if (horizontal) NNProp.minWidth else NNProp.minHeight])?.let { size = max(size, it) }
            return max(size, 0f)
        }

        /** Whether the content distribution grows auto tracks (`normal`, `stretch`). */
        private fun stretches(k: String): Boolean = k == "normal" || k == "stretch"

        /** A box's left and right padding + border from its style (before its layout; percentages count as 0). */
        private fun inlineEdges(item: NNBox): Pair<Float, Float> {
            val s = (if (item.isAnonymous) null else item.owner?.style) ?: return Pair(0f, 0f)
            fun px(p: NNProp) = (s[p].number ?: 0.0).toFloat()
            return Pair(px(NNProp.paddingLeft) + px(NNProp.borderLeftWidth), px(NNProp.paddingRight) + px(NNProp.borderRightWidth))
        }

        // `safe`: an overflowing item at the start (CSS Align 3 §4.4)
        private fun offset(alignment: String, free: Float): Float =
            if (alignment.startsWith("safe ")) { if (free < 0) 0f else offset(NNYoga.unsafe(alignment), free) } else when (alignment) {
            "center" -> free / 2
            "flex-end", "end", "self-end" -> free
            else -> 0f
        }

        private fun gap(v: NNStyleValue, basis: Float): Float = when (v) {
            is NNStyleValue.Num -> v.value.toFloat()
            is NNStyleValue.Percent -> v.value.toFloat() / 100 * basis
            else -> 0f // normal
        }

        private fun breadth(v: NNStyleValue, basis: Float): Breadth = when {
            v is NNStyleValue.Num -> Breadth.Length(v.value.toFloat())
            v is NNStyleValue.Percent -> Breadth.Length(v.value.toFloat() / 100 * basis)
            v is NNStyleValue.Keyword && v.value.endsWith("fr") -> Breadth.Fr((NNSwift.double(v.value.dropLast(2)) ?: 1.0).toFloat())
            else -> Breadth.Auto // auto, min-content, max-content
        }

        private fun track(v: NNStyleValue, basis: Float): Track {
            val o = (v as? NNStyleValue.Obj)?.members
            if (o != null) {
                val lo = o["min"]
                val hi = o["max"]
                if (lo != null && hi != null) return Track(breadth(lo, basis), breadth(hi, basis))
                val limit = o["fitContent"]?.let { breadth(it, basis) }
                if (limit is Breadth.Length) return Track(Breadth.Auto, Breadth.Fit(limit.v))
            }
            val b = breadth(v, basis)
            if (b is Breadth.Fr) return Track(Breadth.Auto, b) // bare fr = minmax(auto, fr)
            return Track(b, b)
        }

        private fun tracks(v: NNStyleValue, basis: Float, gap: Float): List<Track> {
            val out = ArrayList<Track>()
            for (t in NNGridNames.tracks(v)) {
                val o = (t as? NNStyleValue.Obj)?.members
                val list = o?.get("tracks")?.list
                if (o == null || o["repeat"] == null || list == null) { out.add(track(t, basis)); continue }
                // repeat(auto-fill | auto-fit, …): as many repetitions of fixed tracks as fit
                val one = list.map { track(it, basis) }
                val fixed = one.fold(0f) { acc, tr -> if (tr.min is Breadth.Length) acc + max(tr.min.v, 0f) else acc }
                val per = fixed + gap * one.size
                val count = if (per > 0 && basis > 0) max(1, min((basis + gap) / per, 1000f).toInt()) else 1
                repeat(count) { out.addAll(one) }
            }
            return out
        }

        /** The explicit tracks `grid-template-areas` adds beyond the template, sized as implicit ones (grid-auto-*). */
        private fun areaTracks(a: NNGridNames.Axis, auto: List<Track>): List<Track> =
            List(a.areaTracks) { if (auto.isEmpty()) Track(Breadth.Auto, Breadth.Auto) else auto[it % auto.size] }

        /** `start`/`end` grid lines → a span (start -1 = auto-placed). */
        private fun span(start: NNStyleValue?, end: NNStyleValue?, explicit: Int): Span {
            fun line(v: NNStyleValue?): Int? {
                val n = v?.number?.toInt() ?: return null
                return if (n > 0) n - 1 else explicit + 1 + n // -1 = the last explicit line
            }
            fun spanCount(v: NNStyleValue?): Int? = (v as? NNStyleValue.Obj)?.members?.get("span")?.number?.toInt()
            val s = line(start)
            val e = line(end)
            return when {
                s != null && e != null -> Span(min(s, e), max(abs(e - s), 1))
                s != null -> Span(s, spanCount(end) ?: 1)
                e != null -> { val n = spanCount(start) ?: 1; Span(max(e - n, 0), n) }
                else -> Span(-1, max(spanCount(start) ?: spanCount(end) ?: 1, 1))
            }
        }

        /** Track sizing: fixed tracks, then content-sized (auto) tracks, then fr tracks share the remaining space.
         *  `content(i)` is the largest single-track item contribution of track i (max-content), `minContent(i)` its
         *  min-content one: the floor of a bare `fr` (minmax(auto, fr)), and how far an auto track gives way before the
         *  grid overflows. */
        private fun size(tracks: List<Track>, available: Float, gap: Float, definite: Boolean, stretch: Boolean, content: (Int) -> Float,
                         minContent: (Int) -> Float): FloatArray {
            val sizes = FloatArray(tracks.size)
            val flex = ArrayList<Pair<Int, Float>>()
            val autos = ArrayList<Int>()
            // a fixed max (minmax(auto | <length>, <length>)): the track grows into free space up to it (Grid §12.6,
            // maximize tracks); fit-content(): content-sized up to its limit, not stretched by `normal`
            val limited = ArrayList<Pair<Int, Float>>()
            val fits = HashSet<Int>()
            for ((i, t) in tracks.withIndex()) {
                val lo = t.min
                val hi = t.max
                when {
                    lo is Breadth.Length && hi is Breadth.Length -> { sizes[i] = lo.v; if (hi.v > lo.v) limited.add(Pair(i, hi.v)) }
                    hi is Breadth.Fr -> {
                        if (lo is Breadth.Length) sizes[i] = lo.v else if (lo is Breadth.Auto && definite) sizes[i] = minContent(i)
                        flex.add(Pair(i, hi.f))
                    }
                    lo is Breadth.Auto && hi is Breadth.Length -> { sizes[i] = min(minContent(i), hi.v); limited.add(Pair(i, hi.v)) } // the automatic minimum clamped by the fixed max (Grid §6.6)
                    hi is Breadth.Fit -> { sizes[i] = max(minContent(i), min(content(i), hi.v)); autos.add(i); fits.add(i) }
                    lo is Breadth.Length && hi is Breadth.Auto -> { sizes[i] = max(lo.v, content(i)); autos.add(i) } // minmax(<length>, auto)
                    else -> { sizes[i] = content(i); autos.add(i) }
                }
            }
            val gaps = gap * max(tracks.size - 1, 0)
            if (definite) {
                var free = available - sizes.sum() - gaps
                if (free < 0 && autos.isNotEmpty()) { // auto tracks give way, down to their min-content, before the grid overflows
                    val floors = autos.map { min(minContent(it), sizes[it]) }
                    var room = 0f
                    for ((n, i) in autos.withIndex()) room += sizes[i] - floors[n]
                    val k = if (room > 0) max(0f, (room + free) / room) else 0f
                    for ((n, i) in autos.withIndex()) sizes[i] = floors[n] + (sizes[i] - floors[n]) * k
                    free = available - sizes.sum() - gaps
                }
                var open = if (free > 0) limited.filter { sizes[it.first] < it.second } else emptyList() // maximize tracks: equal shares up to each max
                while (free > 0.01f && open.isNotEmpty()) {
                    val share = free / open.size
                    for ((i, hi) in open) { val add = min(share, hi - sizes[i]); sizes[i] += add; free -= add }
                    open = open.filter { sizes[it.first] < it.second - 0.01f }
                }
                if (flex.isNotEmpty()) {
                    // the size of one fr (CSS): fr tracks whose minimum is more than their share keep it, the others
                    // share what is left
                    var leftover = free + flex.fold(0f) { acc, p -> acc + sizes[p.first] }
                    val flexible = ArrayList(flex)
                    while (flexible.isNotEmpty()) {
                        val unit = max(leftover, 0f) / max(flexible.fold(0f) { acc, p -> acc + p.second }, 1f)
                        val kept = flexible.filter { sizes[it.first] > unit * it.second }
                        if (kept.isEmpty()) { for ((i, f) in flexible) sizes[i] = unit * f; break }
                        for ((i, _) in kept) leftover -= sizes[i]
                        flexible.removeAll { p -> kept.any { it.first == p.first } }
                    }
                } else if (free > 0 && stretch) { // `normal` content distribution stretches auto tracks
                    val grow = autos.filter { it !in fits }
                    for (i in grow) sizes[i] += free / grow.size
                }
            } else {
                for ((i, hi) in limited) sizes[i] = max(sizes[i], hi) // indefinite: the free space is infinite (§12.6)
                if (flex.isNotEmpty()) { // one fr is the largest content per flex factor
                    val unit = flex.maxOf { content(it.first) / max(it.second, 0.0001f) }
                    for ((i, f) in flex) sizes[i] = max(sizes[i], unit * f)
                }
            }
            return sizes
        }

        /** Each track's start: the tracks placed in the free space by the content distribution (Box Alignment 3 §5.1; an
         *  overflowing grid falls back to start for space-between, safe center for space-around/-evenly, as browsers do). */
        private fun starts(sizes: FloatArray, gap: Float, distribute: String = "normal", free: Float = 0f): FloatArray {
            val n = sizes.size.toFloat()
            var lead = 0f
            var between = 0f
            // `safe`: overflowing tracks from the start (CSS Align 3 §4.4)
            val distribute = if (distribute.startsWith("safe ") && free < 0) "start" else NNYoga.unsafe(distribute)
            when {
                distribute == "center" -> lead = free / 2
                distribute == "end" || distribute == "flex-end" -> lead = free
                distribute == "space-between" && free > 0 && n > 1 -> between = free / (n - 1)
                distribute == "space-around" && free > 0 -> { between = free / n; lead = between / 2 }
                distribute == "space-evenly" && free > 0 -> { between = free / (n + 1); lead = between }
            }
            var x = lead
            return FloatArray(sizes.size) { i -> val v = x; x += sizes[i] + gap + between; v }
        }

        fun maxContentWidth(item: NNBox): Float {
            NNGridCpp.areaPaddings(item, if (item.isAnonymous) null else item.owner?.style, null) // (no area yet: the px part)
            NNGridCpp.yogaLayouts++; NNYogaNative.calculate(item.yoga, Float.NaN, Float.NaN)
            val l = item.readLayout()
            return l[2] + l[4] + l[6]
        }

        /** Yoga applies `aspect-ratio` to children only, and grid items are roots: the owner height it implies (else NaN). */
        private fun aspectHeight(item: NNBox, width: Float): Float {
            if (item.isAnonymous) return Float.NaN
            val s = item.owner?.style ?: return Float.NaN
            val ratio = s[NNProp.aspectRatio].number ?: return Float.NaN
            // (a percentage height of a row being sized is indefinite: auto here, its height from the ratio; iOS's twin)
            if (ratio <= 0 || s[NNProp.height] != NNStyleValue.Keyword("auto") && s[NNProp.height] !is NNStyleValue.Percent) return Float.NaN
            fun px(p: NNProp) = (s[p].number ?: 0.0).toFloat()
            val vertical = px(NNProp.marginTop) + px(NNProp.marginBottom)
            val h = (width - px(NNProp.marginLeft) - px(NNProp.marginRight)) / ratio.toFloat() + vertical
            // the ratio's automatic minimum (Sizing 4 §5.1): at least the content's height, capped by a px max-height
            if (!(item.kind == NNBox.Kind.CONTAINER || item.kind == NNBox.Kind.TEXT) || s[NNProp.minHeight] != NNStyleValue.Keyword("auto") || s.clips) return h
            NNGridCpp.yogaLayouts++; NNYogaNative.calculate(item.yoga, width, Float.NaN)
            var content = item.readLayout()[3]
            s[NNProp.maxHeight].number?.let { content = min(content, it.toFloat()) }
            return max(h, content + vertical)
        }

        private fun justification(s: NNComputedStyle?, justifyItems: String): String =
            s?.get(NNProp.justifySelf)?.keyword?.takeIf { it != "auto" } ?: justifyItems

        private fun stretchesItem(item: NNBox, alignment: String): Boolean =
            alignment == "stretch" || alignment == "normal" && item.kind != NNBox.Kind.IMAGE && item.kind != NNBox.Kind.HOSTED

        private fun heightOf(item: NNBox, width: Float, justifyItems: String): Float {
            val s = if (item.isAnonymous) null else item.owner?.style
            NNGridCpp.areaPaddings(item, s, width)
            // Without the same width as place(), Yoga can wrap at max-width and leave the row a line short.
            val pin = width.isFinite() && width < 1e9f && fills(s, NNProp.width, NNProp.maxWidth)
            val basis = if (pin && !stretchesItem(item, justification(s, justifyItems))) min(maxContentWidth(item), width) else width
            if (pin && s != null) NNYogaNative.set(item.yoga, NNYogaNative.SET_WIDTH, 0, stretched(s, basis, true))
            NNGridCpp.yogaLayouts++; NNYogaNative.calculate(item.yoga, width, aspectHeight(item, width))
            if (pin) NNYogaNative.set(item.yoga, NNYogaNative.SET_WIDTH, 0, Float.NaN)
            val l = item.readLayout()
            return l[3] + l[5] + l[7]
        }
    }
}

/** Named grid lines and areas (CSS Grid 1 §7.2.2, §7.3, §8.3), in front of both grid engines (NNGridLayout,
 *  NNGridCpp): a container's line names (`[name]` entries of its track lists, `{names: […]}` in the table, and the
 *  `<area>-start` / `<area>-end` lines its `grid-template-areas` implies) and an item's named lines resolved to line
 *  numbers. Areas wider or taller than the template add explicit tracks (sized by grid-auto-columns/-rows). A
 *  `repeat(auto-fill | auto-fit)` repeats as many times as fit the grid's definite content size (else its max size), as
 *  the engines count (Grid §7.2.3.2); without either, once. `width`, `height`: the grid's content size where it is
 *  definite (null: its px max size, if any, bounds the repetitions). Swift twin: NNGridNames in NNGridLayout.swift. */
internal class NNGridNames(s: NNComputedStyle, width: Float? = null, height: Float? = null) {
    class Axis {
        /** name → its lines (1-based, ascending) */
        val lines = HashMap<String, MutableList<Int>>()
        /** tracks of the explicit grid (the template's, or the areas' when more); `areas`: the areas' tracks;
         *  `areaTracks`: how many the areas add to the template's */
        var explicit = 0; var areas = 0; var areaTracks = 0
    }
    val columns: Axis = axis(s[NNProp.gridTemplateColumns],
        width ?: inner(s, NNProp.maxWidth, NNProp.paddingLeft, NNProp.paddingRight, NNProp.borderLeftWidth, NNProp.borderRightWidth), s[NNProp.columnGap])
    val rows: Axis = axis(s[NNProp.gridTemplateRows], height ?: inner(s, NNProp.height, NNProp.paddingTop, NNProp.paddingBottom, NNProp.borderTopWidth,
        NNProp.borderBottomWidth) ?: inner(s, NNProp.maxHeight, NNProp.paddingTop, NNProp.paddingBottom, NNProp.borderTopWidth, NNProp.borderBottomWidth), s[NNProp.rowGap])

    init {
        val strings = s[NNProp.gridTemplateAreas].list
        if (!strings.isNullOrEmpty()) {
            val grid = strings.map { (it.keyword ?: "").split(' ').filter { w -> w.isNotEmpty() } }
            class Box(var r0: Int, var r1: Int, var c0: Int, var c1: Int, var cells: Int)
            val boxes = LinkedHashMap<String, Box>()
            for ((r, row) in grid.withIndex()) for ((c, name) in row.withIndex()) {
                if (name.all { it == '.' }) continue
                val b = boxes.getOrPut(name) { Box(r, r, c, c, 0) }
                b.r0 = min(b.r0, r); b.r1 = max(b.r1, r); b.c0 = min(b.c0, c); b.c1 = max(b.c1, c); b.cells++
            }
            val width = grid[0].size
            // a valid template: rows of equal length, each area a filled rectangle (else the declaration is invalid)
            if (width > 0 && grid.all { it.size == width } && boxes.values.all { it.cells == (it.r1 - it.r0 + 1) * (it.c1 - it.c0 + 1) }) {
                for ((name, b) in boxes) {
                    columns.lines.getOrPut("$name-start") { ArrayList() }.add(b.c0 + 1); columns.lines.getOrPut("$name-end") { ArrayList() }.add(b.c1 + 2)
                    rows.lines.getOrPut("$name-start") { ArrayList() }.add(b.r0 + 1); rows.lines.getOrPut("$name-end") { ArrayList() }.add(b.r1 + 2)
                }
                for (a in listOf(columns, rows)) for (k in a.lines.keys) a.lines[k] = a.lines[k]!!.toSortedSet().toMutableList()
                columns.areas = width; columns.areaTracks = max(0, width - columns.explicit); columns.explicit = max(columns.explicit, width)
                rows.areas = grid.size; rows.areaTracks = max(0, grid.size - rows.explicit); rows.explicit = max(rows.explicit, grid.size)
            }
        }
    }

    /** An item's start and end lines on one axis, named lines resolved (a number, `{span: n}` or `auto`). */
    fun lines(s: NNComputedStyle?, column: Boolean): Pair<NNStyleValue?, NNStyleValue?> {
        val start = s?.get(if (column) NNProp.gridColumnStart else NNProp.gridRowStart)
        val end = s?.get(if (column) NNProp.gridColumnEnd else NNProp.gridRowEnd)
        if (named(start) == null && named(end) == null) return Pair(start, end)
        val a = if (column) columns else rows
        val x = a.explicit
        // lines in origin-zero numbers (0: the explicit grid's first line; negative: implicit lines before it)
        fun nth(name: String, n: Int): Int {
            val lines: List<Int> = a.lines[name] ?: emptyList()
            if (n > 0) return if (n <= lines.size) lines[n - 1] - 1 else x + n - lines.size
            val m = -n
            return if (m <= lines.size) lines[lines.size - m] - 1 else -(m - lines.size)
        }
        fun definite(v: NNStyleValue?, isStart: Boolean): Int? {
            val n = v?.number?.toInt()
            if (n != null && n != 0) return if (n > 0) n - 1 else x + 1 + n
            val (name, index, span) = named(v) ?: return null
            if (span) return null
            if (index != null) return nth(name, index)
            a.lines[name + if (isStart) "-start" else "-end"]?.firstOrNull()?.let { return it - 1 } // the area's edge
            return nth(name, 1)
        }
        // `span <n> <name>`: the n-th line so named from the opposite edge (implicit lines on that side count as named)
        fun spanned(v: NNStyleValue?, edge: Int, forward: Boolean): Int? {
            val (name, index, span) = named(v) ?: return null
            if (!span) return null
            val n = max(index ?: 1, 1)
            val lines = (a.lines[name] ?: emptyList<Int>()).map { it - 1 }.filter { if (forward) it > edge else it < edge }
            if (forward) return if (n <= lines.size) lines[n - 1] else max(x, edge) + n - lines.size
            return if (n <= lines.size) lines[lines.size - n] else min(0, edge) - (n - lines.size)
        }
        fun css(oz: Int): NNStyleValue = NNStyleValue.Num((if (oz >= 0) oz + 1 else oz - x - 1).toDouble())
        var s0 = definite(start, true)
        var e0 = definite(end, false)
        if (s0 == null && e0 != null) s0 = spanned(start, e0, false)
        if (e0 == null && s0 != null) e0 = spanned(end, s0, true)
        // a side without a name stays as written (the engines take numbers, spans, reversed or equal lines); a named
        // span against an automatic position is span 1 (§8.3.1)
        val span1 = NNStyleValue.Obj(mapOf("span" to NNStyleValue.Num(1.0)))
        fun side(v: NNStyleValue?, oz: Int?, auto: NNStyleValue): NNStyleValue? = if (named(v) == null) v else oz?.let(::css) ?: auto
        return Pair(side(start, s0, span1), side(end, e0, if (s0 == null) NNStyleValue.Keyword("auto") else span1))
    }

    companion object {
        /** A px size less its padding and border when the box sizes its border box (the content box's). */
        private fun inner(s: NNComputedStyle, p: NNProp, vararg edges: NNProp): Float? {
            val v = s[p].number ?: return null
            return (v - if (s[NNProp.boxSizing].keyword == "border-box") edges.sumOf { s[it].number ?: 0.0 } else 0.0).toFloat()
        }

        /** A track list's names: each `{names}` entry names the line before the next track; an auto repeat() repeats
         *  `repetitions` times. */
        private fun axis(v: NNStyleValue, size: Float?, gap: NNStyleValue): Axis {
            val a = Axis()
            var line = 1
            fun name(names: List<NNStyleValue>) {
                for (n in names) n.keyword?.let { k -> val l = a.lines.getOrPut(k) { ArrayList() }; if (l.lastOrNull() != line) l.add(line) }
            }
            val list = v.list ?: emptyList()
            for (t in list) {
                val o = (t as? NNStyleValue.Obj)?.members
                if (o == null) { line++; continue }
                val names = o["names"]?.list
                if (names != null) { name(names); continue }
                val inner = o["tracks"]?.list
                if (o["repeat"] == null || inner == null) { line++; continue }
                repeat(repetitions(list, size, gap)) {
                    for (r in inner) { val rn = (r as? NNStyleValue.Obj)?.members?.get("names")?.list; if (rn != null) name(rn) else line++ }
                }
            }
            a.explicit = line - 1
            return a
        }

        /** How many times a `repeat(auto-fill | auto-fit)` of `list` repeats in `size` (Grid §7.2.3.2: the most that do
         *  not overflow it, at least 1; a track counts as its max size when definite, else its min size, else 0). */
        private fun repetitions(list: List<NNStyleValue>, size: Float?, gap: NNStyleValue): Int {
            if (size == null) return 1
            fun fixed(v: NNStyleValue?): Float? = when (v) {
                is NNStyleValue.Num -> v.value.toFloat()
                is NNStyleValue.Percent -> (v.value / 100).toFloat() * size
                else -> null
            }
            fun track(v: NNStyleValue): Float {
                val o = (v as? NNStyleValue.Obj)?.members ?: return fixed(v) ?: 0f
                o["fitContent"]?.let { return fixed(it) ?: 0f }
                val lo = fixed(o["min"])
                val hi = fixed(o["max"])
                return hi?.let { maxOf(it, lo ?: 0f) } ?: lo ?: 0f
            }
            val g = fixed(gap) ?: 0f
            var other = 0f; var count = 0; var per = 0f; var repCount = 0
            for (t in list) {
                if (isNames(t)) continue
                val o = (t as? NNStyleValue.Obj)?.members
                val inner = o?.get("tracks")?.list
                if (o?.get("repeat") != null && inner != null) {
                    for (r in inner) if (!isNames(r)) { per += track(r); repCount++ }
                } else { other += track(t); count++ }
            }
            if (repCount == 0 || !(per + repCount * g > 0)) return 1
            val first = other + per + maxOf(count + repCount - 1, 0) * g
            if (first > size) return 1
            return minOf(kotlin.math.floor((size - first) / (per + repCount * g)), 1000f).toInt() + 1
        }

        fun isNames(v: NNStyleValue): Boolean = (v as? NNStyleValue.Obj)?.members?.containsKey("names") == true

        /** A track list without its line names (the engines' input). */
        fun tracks(v: NNStyleValue): List<NNStyleValue> {
            val list = v.list ?: return emptyList()
            if (list.none { it is NNStyleValue.Obj }) return list
            return list.mapNotNull { t ->
                if (isNames(t)) return@mapNotNull null
                val o = (t as? NNStyleValue.Obj)?.members
                val inner = o?.get("tracks")?.list ?: return@mapNotNull t
                NNStyleValue.Obj(o + ("tracks" to NNStyleValue.Lst(inner.filter { !isNames(it) })))
            }
        }

        /** A named line as the table types it: `{name}` (an area's edge, else the first line so named), `{name, index}`,
         *  `{span, name}`. */
        private fun named(v: NNStyleValue?): Triple<String, Int?, Boolean>? {
            val o = (v as? NNStyleValue.Obj)?.members ?: return null
            val name = o["name"]?.keyword ?: return null
            o["span"]?.number?.let { return Triple(name, it.toInt(), true) }
            return Triple(name, o["index"]?.number?.toInt(), false)
        }
    }
}

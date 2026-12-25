// A long column of rows rendered below React, the port of ios/Runtime/DOM/Virtual/NNVirtualList.swift: only the rows
// near the viewport get styles, layout boxes, Yoga nodes and views. Rows of a column do not affect each other's layout,
// so each row is laid out on its own at the container's content width; the container is one Yoga leaf whose height is
// the sum of the rows' extents (NNHeightIndex: measured rows plus an estimate for the others).
//
// Rows come from one of two sources:
// * server rows still as Flight data (`Nodes`, or `Lazy`: rows the parser left unparsed, NNLazyRows): elements are built
//   when a row enters the window and freed when it leaves, so a long RSC list costs no elements, no Yoga and no views
//   until scrolled to (and, lazy, no parse either);
// * the container's own element children (`Elements`, e.g. a React `.map`): the elements stay (cheap data JS owns),
//   boxes and views exist only near the viewport, so scrolling never calls into JS.
//
// Android: everything here runs on nn-core. Main scrolls the page and reports where it
// is (NNScreen → NNDocument.setVisibleRect); the list builds the rows near it and places them by their frames, and the
// list box's view children (the built rows' views) go to main in the next mount transaction. Because rows reach the
// screen a frame or two after the scroll that needs them, the window reaches further ahead than on iOS (1.5 screens in
// the scroll direction, 0.75 behind, and the destination of a fling, which main reports when it starts).
// Server rows keep this window at rest. Trimming them as on iOS kept the same RenderNodes after a fling
// and cost frames on restart.
//
// Structural selectors (`:nth-child`, `odd:`, `divide-y`'s `* + *`) see a row's place among all rows (`position`), not
// among the built ones. A row leaving the window hands its boxes (views, Yoga nodes, anonymous text boxes) to a pool
// keyed by the row's tag structure; the next row of the same shape takes them over. A table row group's rows are
// measured and placed by their table (NNVirtualRowLayout: NNTable).

package dev.nextnative.dom

import dev.nextnative.flight.NNLazyRows
import dev.nextnative.flight.NNRowKey
import dev.nextnative.layout.NNYoga
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNHTMLFragment
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNTransform
import dev.nextnative.style.NNCounters
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNDecl
import dev.nextnative.style.NNInlineStyle
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleResolver
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import dev.nextnative.flight.NNLucideIcon
import java.util.BitSet
import java.util.IdentityHashMap
import java.util.TreeSet
import kotlin.math.max
import kotlin.math.min

/** Measures and places the rows of a list whose container is not a plain column: a table row group's rows are as wide
 *  as the table's columns (NNTable). */
interface NNVirtualRowLayout {
    /** Space between rows. */
    val rowGap: Double
    /** The row's extent. */
    fun measure(row: NNBox): Double
    /** The row's content changed since it was measured. */
    fun needsMeasure(row: NNBox): Boolean
    /** Lays the row out with its top-left corner at (`x`, `y`) (the list box's coordinates). */
    fun place(row: NNBox, x: Float, y: Float, extent: Double)
    /** The list's height changed: whatever measures the container lays it out again. */
    fun listResized()
}

class NNVirtualList(val container: NNElement, private val document: NNDocument, private val source: Source,
                    val scrollsItself: Boolean = false) {
    /** The container's children as the server gave them (`Nodes`): its rows and the white space between them, which
     *  `serverRows` leaves out of the rows. `dissolve` builds them back: rows that turn out to be inline (a long run of
     *  spans or links in a paragraph) keep the spaces between them (NNVirtualList.swift serverChildren). */
    var serverChildren: List<NNNode>? = null
    /** Set by the table of a row group (null: rows are blocks in a column). */
    var rowLayout: NNVirtualRowLayout? = null
    /** The document's flush round its first rows were built in (NNDocument.syncRow: rows of later rounds are not new); -1: none yet. */
    var firstRound = -1
    sealed class Source {
        class Nodes(val nodes: List<NNNode>) : Source()
        class Lazy(val rows: NNLazyRows) : Source()
        object Elements : Source()

        /** Server rows (`Nodes`, `Lazy`): how many. */
        val serverRowCount: Int?
            get() = when (this) {
                is Nodes -> nodes.size
                is Lazy -> rows.count
                Elements -> null
            }
    }

    class Update {
        /** The list's height changed: the document must be laid out again. */
        var heightChanged = false
        /** Rows above the visible ones changed height by this much: scroll by it to keep the content in place. */
        var shift = 0.0
        /** Every row of the window is built (false when the time budget ran out). */
        var complete = true
        /** Rows already on screen that were not built yet (shown blank until this update's transaction): a probe. */
        var late = 0
    }

    private var index = NNHeightIndex()
    /** `Elements`: the rows in order (rebuilt after the children change). */
    private var items: List<NNElement> = emptyList()
    /** `Elements`: last measured extents by element, so a reorder keeps them. */
    private var known = IdentityHashMap<NNElement, Edge>()
    /** What row `i` measured: its margin box's extent, and its own top and bottom margins (`collapses`). */
    class Edge(val extent: Double, val top: NNMargins = NNMargins.NONE, val bottom: NNMargins = NNMargins.NONE)
    private var edges = HashMap<Int, Edge>()
    /** The rows are blocks in block flow: the margins between them collapse (CSS 2.1 §8.3.1), so row `i`'s entry in the
     *  index is its extent less its `overlap` with the next row's (a column flex container's and a table's rows keep both). */
    private var collapses = container.style?.display?.endsWith("flex") != true
    private var needsReindex = true
    private val rows = HashMap<Int, Row>()
    /** Row index by element: every row of an element list, the built rows of a server list. */
    private var positions = IdentityHashMap<NNElement, Int>()
    private var hasWrapperRows = false
    private val pool = HashMap<Int, ArrayList<Row>>()
    /** The container's content box in its own box's coordinates (x, y, width, height), from the last layout. */
    private val content = FloatArray(4)
    /** How rows sit in the container's width (`align-items` of a column flex container; blocks stretch). */
    private var alignItems = NNYoga.ALIGN_STRETCH
    private var reportedTotal = -1.0
    // Overflow contributes to scrolling, never to the next row's position or the list's Yoga size.
    private var overflow = 0f
    private var placedBottom = 0f
    internal val contentHeight: Float get() = index.total.toFloat() + overflow
    /** Estimate from the rows' `contain-intrinsic-size` (border box plus margins). */
    private var intrinsicExtent: Double? = null

    init {
        val count = source.serverRowCount
        if (count != null) {
            needsReindex = false
            // A re-render of the same list (a refresh, a dev edit) starts from the extents measured so far, so the rows
            // on screen stay where they are.
            val previous = document.virtualLists.firstOrNull { old ->
                old.source.serverRowCount == count && old.container.tag == container.tag && old.container.className == container.className
            }
            index = previous?.index?.copy() ?: NNHeightIndex(count)
            previous?.let { edges = HashMap(it.edges) }
            intrinsicExtent = previous?.intrinsicExtent
            // the width those extents were measured at: only a different one makes them stale (updateContentBox)
            previous?.content?.copyInto(content)
        }
    }

    fun staysEnabled(el: NNElement, styles: NNStyleTable, css: String?): Boolean {
        if (el.listCheckedCount == -1) {
            val count = source.serverRowCount ?: el.listRows.size
            el.listCheckedCount = count
            reason = if (hasServerRows) {
                policy(el, styles, css) { firstServerRow?.let { declared(it, el, styles, document.env) } }
                    .enabledReason(el, count) ?: return false
            } else isList(el, el.style!!, styles, document.env) ?: return false
            return true
        }
        return when (el.props["data-native-virtual-list"]?.string ?: styles.virtualList) {
            "on" -> true
            "off" -> false
            "auto" -> (source.serverRowCount ?: el.listRows.size) >= NNLazyRows.threshold
            else -> css != "off"
        }
    }

    /** The rows are the server's nodes, built on demand (else the container's own elements, a list the flush found). */
    val hasServerRows: Boolean get() = source.serverRowCount != null

    /** Elements whose styles the document resolves with the container's: the built rows. */
    val styledRows: List<NNElement>
        get() = when (source) {
            is Source.Nodes, is Source.Lazy -> container.children
            Source.Elements -> if (scrollsItself) container.children else rows.values.mapNotNull { it.element }
        }

    /** The built rows in order (a server list's children are its built rows; rows JS removed since are not): the ones a
     *  walk for what is on screen visits (NNDocument.eachLink). iOS: builtRows (lockstep). */
    val builtRows: List<NNElement>
        get() {
            if (source != Source.Elements) return container.children
            reindexIfNeeded()
            return rows.keys.sorted().mapNotNull { rows[it]?.element }
        }

    /** Where `row` (a child of the container) is among all the rows and how many there are, for structural selectors;
     *  null when rows are client-component wrappers, whose children are the style siblings. */
    fun position(row: NNElement): dev.nextnative.style.NNSiblingPosition? {
        reindexIfNeeded()
        if (hasWrapperRows) return null
        val i = positions[row] ?: return null
        return dev.nextnative.style.NNSiblingPosition(i, index.count)
    }

    /** An element row without a box (out of the window): its border box where the list would put it (the extents
     *  measured and estimated above it; the content box's width), in the container box's coordinates, for element
     *  geometry in islands (forms/NNFormsBridge); null for server and wrapper rows. */
    fun rowFrame(row: NNElement): FloatArray? {
        reindexIfNeeded()
        if (source != Source.Elements || hasWrapperRows) return null
        val i = positions[row] ?: return null
        return floatArrayOf(content[0], content[1] + index.offset(i).toFloat(), content[2], index.extent(i).toFloat())
    }

    /** The rows' list-item ordinals, once a row shows a marker (`ordinal`). */
    private var ordinals: List<Int>? = null

    /** The ordinal of a built row's list marker among all the rows (`<ol start reversed>`, `<li value>`), as
     *  NNDocument.numberListItems numbers the items of a list that is not virtual. Every row counts as a list item (an
     *  `<ol>`'s rows are its items). Unparsed server rows (`Lazy`) of an `<ol>` are parsed once for their `value`s. */
    fun ordinal(row: NNElement): Int? {
        val i = position(row)?.index ?: return null
        val list = ordinals ?: run {
            fun value(n: NNNode?): NNValue? = when (n) {
                is NNNode.Element -> n.props["value"]
                is NNNode.Client -> n.props["value"]
                else -> null
            }
            val values: List<NNValue?> = when (val src = source) {
                Source.Elements -> items.map { it.props["value"] }
                is Source.Nodes -> src.nodes.map(::value)
                is Source.Lazy -> (0 until src.rows.count).map { if (container.tag == "ol") value(src.rows.row(it)) else null }
            }
            NNListMarker.ordinalsOfValues(container, values).also { ordinals = it }
        }
        return list.getOrNull(i)
    }

    /** Server rows: the container's children are the built rows, which the list adds and frees as it scrolls. That moves
     *  no row among all the rows (`position`), so the others keep their structural matches. */
    val buildsChildren: Boolean get() = source.serverRowCount != null

    /** The container's children were inserted, removed or moved. */
    fun childrenChanged() {
        if (source == Source.Elements) { needsReindex = true; cachedKinds = null }
    }

    /** Both are server lists of the same rows (a re-render patched in place keeps this list and its built rows). */
    fun sameRows(other: NNVirtualList): Boolean {
        val n = source.serverRowCount ?: return false
        if (other.source.serverRowCount != n || n > NNTreePatch.MAX_COMPARED_ROWS) return false
        fun nodes(s: Source): List<NNNode> = when (s) {
            is Source.Nodes -> s.nodes
            is Source.Lazy -> s.rows.nodes
            Source.Elements -> emptyList()
        }
        return nodes(source) == nodes(other.source)
    }

    /** What the agent tree shows of the list: how many rows it has and how many are built. */
    /** What `--native-virtual-list` on the list or its rows says (`choice`): the automatic rule, on, or off, with why. */
    sealed class Choice(val why: String?) {
        object Auto : Choice(null)
        class On(why: String) : Choice(why)
        class Off(why: String) : Choice(why)

        fun enabledReason(container: NNElement, count: Int): String? = when (this) {
            is Off -> { if (count >= NNLazyRows.threshold) log(container, count, kept = why); null }
            is On -> why
            Auto -> if (count >= NNLazyRows.threshold) AUTOMATIC else null
        }
    }

    /** Why the container is a list (`inspect`, the dev log): "64+ rows", "--native-virtual-list: on on the list"… */
    var reason = ""
    /** The dev log said it became a list (NNDocument.checkVirtual, once `fits` held). */
    var logged = false
    val rowCount: Int get() = index.count
    val builtCount: Int get() = rows.size
    /** How many rows have a measured extent (the others are estimates): the host tests. */
    internal val measuredRows: Int get() = index.measuredCount

    // MARK: - Detection

    // A scroll box needs an exact scroll range even before the first scroll.
    // Validate the resolved cascade, including unmounted rows. Re-index before
    // Yoga reads the total, retaining the top row across inserts above it.
    private var topRow: NNElement? = null
    private var topOffset = 0.0
    private var mismatch = false

    internal fun rowsDefinite(): Boolean {
        if (mismatch || container.pseudoBefore != null || container.pseudoAfter != null) return false
        for (row in container.children) {
            val extent = scrollExtent(row) ?: return false
            // A standalone Yoga root rounds each height independently. Normal flow rounds
            // cumulative edges, so a partial device pixel requires the whole column.
            val pixels = extent * document.density
            if (pixels != kotlin.math.round(pixels)) return false
            if (known[row]?.extent != extent) {
                known[row] = Edge(extent)
                needsReindex = true
            }
        }
        if (needsReindex) {
            reindexIfNeeded()
            container.box?.let { NNYogaNative.markDirty(it.yoga) }
        }
        return true
    }

    /** The container lays its rows out as one column of blocks: block flow or a column flex container that does not
     *  wrap, with block-level rows (inline rows of a block would flow into lines instead). */
    fun fits(s: NNComputedStyle, styles: NNStyleTable, env: NNStyleEnv): Boolean {
        fun scrolls(p: NNProp) = (s[p].keyword ?: "visible").let { it == "auto" || it == "scroll" }
        if (scrollsItself) return scrolls(NNProp.overflowY) && s.display in SCROLL_DISPLAYS &&
            (s[NNProp.scrollSnapType].keyword ?: "none") == "none" && s.containment() == 0 &&
            container.props["\$nnCarousel"] == null
        if (scrolls(NNProp.overflowX) || scrolls(NNProp.overflowY)) return false
        var tableRows = false
        var flex = false
        when (s.display) {
            "block", "flow-root", "inline-block" -> {}
            "flex", "inline-flex" -> {
                // its free space goes to no row: laid out on their own, `justify-content: space-between` rows stacked at
                // 0/30/60 (Chrome 0/85/170: virtual-list-explicit-optin-skeptic k16)
                if (s[NNProp.flexDirection].keyword != "column" || (s[NNProp.flexWrap].keyword ?: "nowrap") != "nowrap" ||
                    (s[NNProp.justifyContent].keyword ?: "normal") !in setOf("normal", "flex-start", "start", "stretch")) return false
                flex = true
            }
            "table-row-group", "table-header-group", "table-footer-group" -> { // rows placed by their table (NNTable)
                var p = container.parent
                while (p != null && p.style?.display == "contents") p = p.parent
                if (p?.style?.display?.endsWith("table") != true) return false
                tableRows = true
            }
            else -> return false
        }
        // every kind of row (its tag and classes; a row whose style attribute sets its display or position on its own):
        // 64+ rows of any kinds make a list (virtual-lists-on-demand), so each must be a block in flow. Absolutely placed
        // rows (`--native-virtual-list: on` on Edge's card: its photo and gradient) are no column of blocks: fully built
        // they are placed against the container, laid out on their own they had no height (virtual-list-explicit-optin).
        // A sticky row (a section header) stays stuck while rows below it scroll by: a list would free it with the rows
        // around it, so a list with one stays built. The first row's kind may not be `display: none` (a select's options: UA `option {display: none}`); hidden rows
        // among others are rows of no height. Rows that share lines (floated, inline-block: skeptic k20, k36) or that a
        // column flex moves (`order`: k29) or grows (`flex-grow`: laid out on their own `flex: 1` rows were 0 tall: k17)
        // are no column of blocks either. iOS: fits (lockstep).
        for ((k, kind) in rowKinds(styles).withIndex()) {
            val row = NNStyleResolver.compute(styles.rules(kind.first, kind.second, container.className), inline = kind.third,
                table = styles, env = env, parent = s, layoutParentDisplay = s.display)
            val position = row[NNProp.position].keyword
            if (position == "absolute" || position == "fixed" || position == "sticky") return false
            val ok = if (tableRows) row.display == "table-row" || k > 0 && row.display == "none"
                else !row.display.startsWith("inline") && row.display != "contents" && (k > 0 || row.display != "none")
            if (!ok) return false
            if (if (flex) (row[NNProp.order].number ?: 0.0) != 0.0 || (row[NNProp.flexGrow].number ?: 0.0) != 0.0
                else !tableRows && (row[NNProp.float].keyword ?: "none") != "none") return false
        }
        return true
    }

    /** The rows' kinds, the first row's first (`fits`): tag and classes, and a row's own style attribute when it sets
     *  `display`, `position`, `float`, `order` or `flex-grow` (ROW_PROPS). Element rows: found again after their children change, or the first row's classes. */
    private fun rowKinds(styles: NNStyleTable): List<Triple<String, String, List<NNDecl>>> {
        cachedKinds?.let { kinds ->
            val first = if (source == Source.Elements) container.listRows.firstOrNull()?.rowElement else null
            if (first == null || first.tag == kinds.firstOrNull()?.first && first.className == kinds.firstOrNull()?.second) return kinds
        }
        val kinds = ArrayList<Triple<String, String, List<NNDecl>>>()
        val seen = HashSet<String>()
        fun add(tag: String, className: String, inline: List<NNDecl>) {
            val own = inline.filter { it.prop in ROW_PROPS }
            val key = if (own.isEmpty()) "$tag\u0000$className" else "$tag\u0000$className\u0000" + own.joinToString(";") { "${it.prop}=${it.value}" }
            if (seen.add(key)) kinds.add(Triple(tag, className, if (own.isEmpty() && kinds.isNotEmpty()) emptyList() else inline))
        }
        fun decls(node: NNNode): List<NNDecl> {
            val raw = rowStyle(node) ?: return emptyList()
            if (kinds.isNotEmpty() && ROW_STYLE_KEYS.none { raw.containsKey(it) }) return emptyList()
            val m = LinkedHashMap<String, Any?>()
            for ((k, v) in raw) NNDocument.json(v)?.let { m[k] = it }
            return NNInlineStyle.decls(m, styles.fonts, styles.rem)
        }
        when (val src = source) {
            is Source.Nodes -> for (node in src.nodes) { val key = rowKey(node); add(key.tag, key.className, decls(node)) }
            is Source.Lazy -> { // (not parsed: their keys; the first row's style attribute)
                firstServerRow?.let { val key = rowKey(it); add(key.tag, key.className, decls(it)) }
                for (key in src.rows.distinctKeys) add(key.tag, key.className, emptyList())
            }
            Source.Elements -> for (row in container.listRows) { val e = row.rowElement; add(e.tag, e.className, e.inlineDecls) }
        }
        cachedKinds = kinds // (element rows: until their children change, or the first row's classes)
        return kinds
    }
    private var cachedKinds: List<Triple<String, String, List<NNDecl>>>? = null

    /** The first `count` rows, built (styles and boxes) but not measured: a table measures its columns from them. */
    fun sampleRows(count: Int): List<NNElement> {
        reindexIfNeeded()
        return document.duringListUpdate { (0 until min(count, index.count)).mapNotNull { build(it)?.element } }
    }

    /** Built row [element] must be laid out again (a float in it changed: dom/NNFloats). */
    fun remeasure(element: NNElement) {
        rows.values.firstOrNull { it.element === element }?.isMeasured = false
    }

    /** Every row must be measured again (a table's column widths changed). */
    fun remeasure() {
        measuredPrefix = 0
        index.clear()
        known = IdentityHashMap()
        edges = HashMap()
        for (row in rows.values) row.isMeasured = false
    }

    /** Checked on every flush: parsed once. */
    private val firstServerRow: NNNode? by lazy {
        when (source) {
            is Source.Nodes -> source.nodes.firstOrNull()
            is Source.Lazy -> if (source.rows.count > 0) source.rows.row(0) else null
            Source.Elements -> null
        }
    }

    // MARK: - Layout

    /** The container's content size for Yoga: every row's extent, measured or estimated (packed for the JNI). */
    /** `exact`: `width` is the list's width; else (a flex item's base size, a shrink-to-fit box's content) the list is
     *  as wide as its widest built row's max-content, up to `width`, as CSS sizes a block by its content: the rows that
     *  are not built are not measured (a list is as wide as its rows near the viewport). Before any row is built it
     *  takes the width, and the document lays out once more when the rows are there (`finish`). */
    fun size(width: Float, exact: Boolean = true): Long {
        reindexIfNeeded()
        reportedTotal = index.naturalTotal
        val available = if (width >= 0 && width.isFinite() && width < 1e9f) width else Float.NaN
        if (exact) return NNYogaNative.pack(if (available.isNaN()) content[2] else available, reportedTotal.toFloat())
        val fit = rowsMaxContent()
        if (fit == null) {
            fitPending = true
            // no width given (a row item's flex base size is its max-content width, Flexbox §9.2.3 E): the viewport's
            // until its rows are there, so they get built (a list 0 px wide builds none and stays 0 px)
            val stand = if (content[2] > 0f) content[2] else document.env.width.toFloat()
            return NNYogaNative.pack(if (available.isNaN()) stand else available, reportedTotal.toFloat())
        }
        return NNYogaNative.pack(if (available.isNaN()) fit else minOf(fit, available), reportedTotal.toFloat())
    }

    /** Measured by its content before any row was built (`size`). */
    private var fitPending = false
    private val rowScratch = FloatArray(16)

    /** The widest built row's max-content width (null when none is built): each row laid out at an undefined width,
     *  then set back to the content width (it is laid out there again when ensured). */
    private fun rowsMaxContent(): Float? {
        var widest: Float? = null
        for (row in rows.values) {
            if (row.box == null) continue
            NNYogaNative.set(row.host, NNYogaNative.SET_WIDTH, 0, Float.NaN)
            NNYogaNative.calculate(row.host, Float.NaN, Float.NaN)
            NNYogaNative.layout(row.host, rowScratch)
            widest = maxOf(widest ?: 0f, rowScratch[2])
            row.setWidth(content[2])
        }
        return widest
    }

    fun fitTableRows(height: Float) { index.tableRowsHeight = height.toDouble() }
    val naturalRowsHeight: Float get() = index.naturalRowsHeight.toFloat()
    val tableHeight: Float get() = index.total.toFloat()

    /** Every row's extent, measured or estimated (a table row group's height in its table). */
    fun totalExtent(): Double {
        reindexIfNeeded()
        reportedTotal = index.naturalTotal
        return reportedTotal
    }

    // A stationary live column needs two spare rows on either side. Give
    // further views back to the existing pool, so a geometry read, focus or
    // scroll builds from current props and never sees a stale mounted row.
    // Movement immediately restores directional and fling prefetch.
    private var lastTop = Double.NaN
    private var lastBottom = Double.NaN
    private var movedAt = 0L
    private var compact = false

    internal fun noteLiveFrame(now: Long = System.nanoTime()) {
        if (source == Source.Elements && rowLayout == null && now - movedAt > 250_000_000L)
            compact = true
    }

    /** Brings styles and boxes of the built rows up to date (part of the document's flush). */
    fun syncRows() {
        val s = container.style ?: return
        reindexIfNeeded()
        val isFlex = s.display.endsWith("flex")
        index.gap = rowLayout?.rowGap ?: if (isFlex) s[NNProp.rowGap].number ?: 0.0 else 0.0
        if ((rowLayout == null && !isFlex) != collapses) { // (`md:flex`: the rows' places are measured again)
            collapses = !collapses
            remeasure()
        }
        val align = if (isFlex) NNYoga.align(s[NNProp.alignItems].keyword, NNYoga.ALIGN_STRETCH) else NNYoga.ALIGN_STRETCH
        if (align != alignItems) {
            alignItems = align
            for (row in rows.values) NNYogaNative.set(row.host, NNYogaNative.SET_ALIGN_ITEMS, 0, align.toFloat())
        }
        for (row in rows.values) {
            val element = row.element ?: continue
            val mark = document.inlineBlockCount()
            row.attach(document.syncRow(element, container, false))
            // Inline alignment keeps its branch on the sync path. Align
            // these boxes during the row's own layout in ensure().
            row.inlineBlocks = document.takeInlineBlocks(mark)
        }
    }

    /** Builds the rows that intersect the visible part of the document (`visibleTop`…`visibleBottom`, document CSS px),
     *  then, until `deadline` (System.nanoTime(); 0: the visible rows only), the rows up to `ahead` screens ahead in the
     *  scroll `direction` and `behind` screens behind, and the rows around `destination` (where a fling will stop, or
     *  NaN); frees rows further out and positions the rest. */
    fun update(visibleTop: Double, visibleBottom: Double, direction: Int, deadline: Long, ahead: Double, behind: Double, destination: Double): Update {
        val box = container.box
        val result = Update()
        if (box == null || box.kind != NNBox.Kind.VIRTUAL) return result
        reindexIfNeeded()
        updateContentBox(box)
        val window = clip(box, visibleTop, visibleBottom)
        if (content[2] <= 0 || index.count == 0 || window == null) {
            for (i in rows.keys.toList()) if (i !in held) recycle(i)
            placeRows(box)
            return finish(box, result)
        }
        var lo = window[0]
        var hi = window[1]
        if (scrollsItself && lo > 0.5 && !box.touched && box.style?.get(NNProp.overflowAnchor)?.keyword != "none") {
            topRow?.let { positions[it] }?.let { at ->
                val delta = index.offset(at) - topOffset
                if (delta != 0.0) {
                    document.shiftBoxScroll(box, delta)
                    lo += delta
                    hi += delta
                }
            }
        }
        val pageScrolled = window[2] == 0.0
        val screen = hi - lo
        // inside an overflow box its own scroll leads: its direction, and how far its running fling still goes (as the
        // page's `destination`)
        val scroller = innerScroller
        val dir = if (scroller != null) document.scrollDirection(scroller) ?: direction else direction
        val flung = if (scroller != null) document.flingDistance(scroller) else destination - visibleTop
        if (lo != lastTop || hi != lastBottom || !flung.isNaN()) {
            lastTop = lo
            lastBottom = hi
            movedAt = System.nanoTime()
            compact = false
        }
        val scrolling = rows.isNotEmpty()
        // The row at the top of the screen (`count` when the list ends above it): rows above it changing height move what
        // is on screen, so the scroll position follows them.
        val anchor = if (lo < index.total) index.row(max(lo, 0.0)) else index.count
        val anchorTop = index.offset(anchor)
        fun shift() = index.offset(anchor) - anchorTop
        anchorRow = anchor
        if (scrollsItself) {
            topRow = if (lo > 0.5) items.getOrNull(anchor) else null
            topOffset = anchorTop
        }

        var below = anchor
        var above = anchor - 1
        while (below < index.count && index.offset(below) < hi) {
            if (scrolling && rows[below] == null) result.late++ // on screen already, not built: blank until the transaction
            ensure(below)
            below++
        }

        // a running fling: ahead reaches as far as it still goes (its remaining distance falls with its speed), up to
        // FLING_AHEAD screens, so the rows it passes are built before it gets there
        val reach = if (flung.isNaN()) screen * ahead else max(screen * ahead, min(Math.abs(flung), screen * FLING_AHEAD))
        val down = if (dir >= 0) reach else screen * behind
        val up = if (dir >= 0) screen * behind else reach
        val marginEnd = min(index.count, below + 2)
        val marginStart = max(0, above - 1)
        fun timeLeft() = deadline != 0L && System.nanoTime() < deadline
        fun fillBelow() {
            while (below < index.count && (if (compact) below < marginEnd else index.offset(below) < hi + shift() + down)) {
                if (rows[below] == null && !timeLeft()) { result.complete = false; return }
                ensure(below)
                below++
            }
        }
        fun fillAbove() {
            while (above >= 0 && (if (compact) above >= marginStart else index.offset(above + 1) > lo + shift() - up)) {
                if (rows[above] == null && !timeLeft()) { result.complete = false; return }
                ensure(above)
                above--
            }
        }
        if (dir >= 0) { fillBelow(); fillAbove() } else { fillAbove(); fillBelow() }
        // A fling's destination: its screen is built while the fling runs (after the rows around the visible ones).
        var keepDestination: ClosedFloatingPointRange<Double>? = null
        if (!flung.isNaN()) {
            val dLo = lo + flung
            val dHi = dLo + screen
            if (dHi > 0 && dLo < index.total) {
                keepDestination = (dLo - screen / 2)..(dHi + screen / 2)
                var i = index.row(max(dLo, 0.0))
                while (i < index.count && index.offset(i) < dHi) {
                    if (rows[i] == null && !timeLeft()) { result.complete = false; break }
                    ensure(i)
                    i++
                }
            }
        }

        val s = shift()
        val keepLo = if (compact) index.offset(marginStart) else lo + s - up - screen / 2
        val keepHi = if (compact) index.offset(marginEnd) else hi + s + down + screen / 2
        for (i in rows.keys.toList()) {
            val top = index.offset(i)
            val bottom = top + index.extent(i)
            val near = if (compact) i in marginStart until marginEnd else bottom >= keepLo && top <= keepHi
            val kept = near || keepDestination?.let { bottom >= it.start && top <= it.endInclusive } == true || i in held
            if (!kept) recycle(i)
        }
        keep = keepLo..keepHi
        placeRows(box)
        // inside an overflow box, the box scrolls by it (iOS: its scroller's contentOffset), so that rows measured above the
        // ones on screen do not move them; the box's own anchoring then keeps the list (NNScrollMath.anchoredOffset)
        if (pageScrolled) result.shift = s else if (s != 0.0) innerScroller?.let { document.shiftBoxScroll(it, s) }
        return finish(box, result)
    }

    // MARK: - On demand: JS asks where a row is

    /** The row at the top of the visible part at the last update (`count`: the list ends above it). */
    private var anchorRow = 0
    /** Every row above this one is measured (rows from here on are checked: `measurePrefix`). */
    private var measuredPrefix = 0
    /** Rows built because JS asked for them (`reveal`), the latest last: they stay built until nn-core's next turn (the
     *  script's next reads), at most HOLD_LIMIT of them. */
    private val held = ArrayList<Int>()
    /** The part of the list the last update keeps rows built in (its content coordinates): a row let go of here stays. */
    private var keep: ClosedFloatingPointRange<Double>? = null

    /** Margins between rows (`collapses`): how much of row `i`'s bottom margin and the next row's top margin is one
     *  (positive ones collapse to the largest, negative ones to the most negative: NNIntrinsic.collapseMargins). A next
     *  row never measured is taken to have row `i`'s own top margin (rows of one kind). iOS: overlap (lockstep). */
    private fun overlap(i: Int): Double {
        if (!collapses || i + 1 >= index.count) return 0.0
        val e = edges[i] ?: return 0.0
        val next = edges[i + 1]?.top ?: e.top
        return (e.bottom.value + next.value - e.bottom.joined(next).value).toDouble()
    }

    /** Row `i` stays built for the script's next reads; the earliest held row past HOLD_LIMIT is freed unless the window
     *  keeps it. */
    private fun hold(i: Int) {
        held.remove(i)
        held.add(i)
        if (held.size <= HOLD_LIMIT) return
        val k = held.removeAt(0)
        val top = index.offset(k)
        val kept = keep?.let { top + index.extent(k) >= it.start && top <= it.endInclusive } == true
        if (rows[k] != null && !kept) recycle(k)
    }
    private var holdScheduled = false

    /** Row `row`'s number among the rows (an element list's row, or a server list's built row). */
    fun indexOf(row: NNElement): Int? {
        reindexIfNeeded()
        return positions[row]
    }

    /** The server row whose element (or one inside it) has `id`, built or not: a fragment navigation to it, a script's
     *  getElementById. Parsed rows: from their ids, gathered once; unparsed ones (`parse`) parsed one by one. */
    fun serverRow(id: String, parse: Boolean = true): Int? {
        fun has(n: NNNode?): Boolean = when (n) {
            is NNNode.Element -> n.props["id"]?.string == id || n.children.any { has(it) }
            is NNNode.Client -> n.props["id"]?.string == id || n.children.any { has(it) }
            else -> false
        }
        return when (val src = source) {
            is Source.Nodes -> {
                val ids = serverIDs ?: HashMap<String, Int>().also { ids ->
                    fun collect(n: NNNode, i: Int) {
                        val (props, children) = when (n) {
                            is NNNode.Element -> n.props to n.children
                            is NNNode.Client -> n.props to n.children
                            else -> return
                        }
                        props["id"]?.string?.let { ids.putIfAbsent(it, i) }
                        for (c in children) collect(c, i)
                    }
                    for ((i, n) in src.nodes.withIndex()) collect(n, i)
                    serverIDs = ids
                }
                ids[id]
            }
            is Source.Lazy -> if (parse) (0 until src.rows.count).firstOrNull { has(src.rows.row(it)) } else null
            Source.Elements -> null
        }
    }
    private var serverIDs: HashMap<String, Int>? = null

    // Server rows have no elements outside the measured window. Index only semantic hints,
    // when Tab first asks. Unknown rows can still contain an ordinary stop.
    private class TabIndex(val count: Int) {
        val unknown = BitSet(count).apply { set(0, count) }
        val ordinary = BitSet(count).apply { set(0, count) }
        val priority = TreeSet<Stop>()

        fun read(i: Int, source: Source) {
            if (!unknown[i]) return
            unknown.clear(i)
            ordinary.clear(i)
            when (source) {
                is Source.Nodes -> visit(i, source.nodes[i])
                is Source.Lazy -> source.rows.row(i)?.let { visit(i, it) }
                Source.Elements -> Unit
            }
        }

        private fun visit(i: Int, node: NNNode) {
            val props: Map<String, NNValue>
            val children: List<NNNode>
            val tag: String
            when (node) {
                is NNNode.Element -> { tag = node.tag; props = node.props; children = node.children }
                is NNNode.Client -> { tag = rowKey(node).tag; props = node.props; children = node.children }
                else -> return
            }
            if (props["hidden"]?.bool == true || props["inert"]?.let { it.bool != false } == true) return
            val t = NNCounters.htmlInteger(props["tabIndex"])?.toInt()
            val candidate = when (tag) {
                "button" -> props["disabled"]?.bool != true
                "a", "area" -> props["href"] != null || t != null
                "summary", "input", "select", "textarea" -> true
                else -> t != null || props["contentEditable"]?.let { it.bool ?: (it.string != "false") } == true
            }
            if (candidate) {
                if (t == null || t == 0) ordinary.set(i)
                else if (t > 0) priority.add(Stop(t, i))
            }
            for (child in children) visit(i, child)
        }
    }

    private data class Stop(val priority: Int, val row: Int) : Comparable<Stop> {
        override fun compareTo(other: Stop): Int =
            if (priority != other.priority) priority.compareTo(other.priority) else row.compareTo(other.row)
    }

    private var tabIndex: TabIndex? = null

    /** One Tab key, resumable between rows. CSS and fieldsets still decide focusability
     *  through NNFocus.order. Keep only the indices of winners, never their views. */
    internal inner class TabSearch(private val from: Int?, private val forward: Boolean,
                                   priority: Int?, after: Boolean) {
        private val hints = tabIndex ?: TabIndex(source.serverRowCount!!).also { tabIndex = it }
        private val step = if (forward) 1 else -1
        private val edge = if (forward) 0 else hints.count - 1
        private var cursor = if (from != null && (priority ?: 0) <= 0) from + step else edge
        private var wrapped = false
        private var ordinary = -1
        private var searched = false
        private val priorities = priority != null
        private val origin = priority?.takeIf { it > 0 }?.let { Stop(it, from ?: if (after) -1 else hints.count) }
        private var last = origin
        private var wrappedPriority = false
        private var positive = -1
        private var scan = 0

        fun attached() = document.virtualLists.any { it === this@NNVirtualList } && NNFocus.isRendered(container)

        private fun accepts(i: Int, priority: Int): Boolean {
            fun acceptsRow(row: NNElement) = NNFocus.order(document, scope = row).any { (NNFocus.tabIndex(it) ?: 0) == priority }
            elementAt(i)?.let { return acceptsRow(it) }
            // Resolve real selectors (including :nth-child) without creating views or
            // changing scroll geometry for every hidden candidate. Only mount the winners.
            return document.duringListUpdate {
                val row = makeElement(i) ?: return@duringListUpdate false
                positions[row] = i
                try {
                    document.resolveRowStyles(row, container, force = true)
                    acceptsRow(row)
                } finally {
                    positions.remove(row)
                    document.remove(row)
                }
            }
        }

        fun advance(deadline: Long): Boolean {
            while (!searched) {
                val i = if (forward) hints.ordinary.nextSetBit(cursor) else hints.ordinary.previousSetBit(cursor)
                if (i < 0 || (wrapped && (i - from!!) * step >= 0)) {
                    if (i < 0 && !wrapped && from != null && priorities && origin == null) {
                        cursor = edge
                        wrapped = true
                        continue
                    }
                    searched = true
                    break
                }
                cursor = i + step
                hints.read(i, source)
                if (hints.ordinary[i] && accepts(i, 0)) {
                    ordinary = i
                    searched = true
                }
                if (System.nanoTime() >= deadline) return false
            }
            // Positive tabindex may reorder any row at entry, a group boundary, or wrap.
            // A scroller without ordinary stops also needs to know of positive descendants.
            if (!priorities && (ordinary >= 0 || from != null)) return true
            while (true) {
                val i = hints.unknown.nextSetBit(scan)
                if (i < 0) break
                hints.read(i, source)
                scan = i + 1
                if (System.nanoTime() >= deadline) return false
            }
            val stops = hints.priority
            if (stops.isEmpty()) return true
            while (true) {
                val prior = last
                val stop = if (prior == null) {
                    if (forward) stops.first() else stops.last()
                } else if (forward) stops.higher(prior) else stops.lower(prior)
                if (stop == null) {
                    if (origin == null || wrappedPriority) return true
                    wrappedPriority = true
                    last = null
                    continue
                }
                if (wrappedPriority && (if (forward) stop >= origin!! else stop <= origin!!)) return true
                last = stop
                if (accepts(stop.row, stop.priority)) {
                    positive = stop.row
                    return true
                }
                if (System.nanoTime() >= deadline) return false
            }
        }

        /** A fill between search slices can recycle an earlier winner. */
        fun prepare() {
            if (ordinary >= 0) document.tabRow(this@NNVirtualList, ordinary)
            if (positive >= 0) document.tabRow(this@NNVirtualList, positive)
        }
    }

    /** The built row `i`'s element. */
    fun elementAt(i: Int): NNElement? = rows[i]?.element

    /** JS asked for row `i`'s geometry or scrolls to it (NNDocument.buildRowAround): every row above it is measured, so
     *  its place is the one a browser gives (every row laid out, whatever their heights), and it is built and placed.
     *  Plain scrolling never comes here. Returns what the document lays out with (`measuring`). iOS: reveal (lockstep). */
    // Focus needs only the target row at its current position. It does not read an absolute offset.
    fun reveal(i: Int, measurePrefix: Boolean = true): Update = measuring {
        if (measurePrefix) this.measurePrefix { it < i }
        ensure(i)
        hold(i)
    }

    /** JS scrolls to `y` (the list's content coordinates, the far edge of the scrollport): every row above it is
     *  measured, so the rows shown there are the ones a browser shows. */
    fun revealOffset(y: Double): Update = measuring { measurePrefix { index.offset(it) < y } }

    /** An IntersectionObserver whose root reaches past the screen (its rootMargin) checks `lo`..`hi` (the list's content
     *  coordinates): the rows there are built, as the ones on screen are. */
    fun revealBand(lo: Double, hi: Double): Update {
        reindexIfNeeded() // (an observer checks on every scroll: a band that is built already costs no layout)
        var j = index.row(max(lo, 0.0))
        var built = true
        while (built && j < index.count && index.offset(j) < hi) { built = rows[j] != null; j++ }
        if (built) return Update()
        return revealBandRows(lo, hi)
    }

    private fun revealBandRows(lo: Double, hi: Double): Update = measuring {
        var k = index.row(max(lo, 0.0))
        var budget = REVEAL_LIMIT
        while (k < index.count && index.offset(k) < hi && budget > 0) {
            if (rows[k] == null) budget--
            ensure(k)
            if (k !in held) held.add(k) // (all of the band: at most REVEAL_LIMIT)
            k++
        }
    }

    /** Runs `body`, which builds and measures rows, then frees the rows it built that are not held, places the held ones,
     *  and returns the update: the list's height changed, and `shift`, how far rows above the ones on screen measured
     *  other than their estimate moved them (the page follows, as `update`'s anchoring; a list in an overflow box scrolls
     *  that box). iOS: measuring (lockstep). */
    private fun measuring(body: () -> Unit): Update {
        val result = Update()
        val box = container.box ?: return result
        if (box.kind != NNBox.Kind.VIRTUAL || box.isReleased) return result
        reindexIfNeeded()
        updateContentBox(box) // (a list in a row built just now has had no update)
        if (content[2] <= 0f) return result
        val anchor = min(anchorRow, index.count)
        val top = index.offset(anchor)
        document.duringListUpdate { body() }
        if (held.isNotEmpty() && !holdScheduled) {
            holdScheduled = true
            document.schedule(Runnable { held.clear(); holdScheduled = false })
        }
        placeRows(box)
        finish(box, result)
        val shift = index.offset(anchor) - top
        val inner = innerScroller
        if (shift != 0.0 && inner != null) document.shiftBoxScroll(inner, shift) else result.shift = shift
        return result
    }

    /** Measures the rows from the first one not measured while `more` says so, at most REVEAL_LIMIT of them; each one
     *  built for it is freed again. */
    private fun measurePrefix(more: (Int) -> Boolean) {
        var budget = REVEAL_LIMIT
        while (measuredPrefix < index.count && more(measuredPrefix)) {
            val k = measuredPrefix
            if (!index.isMeasured(k)) {
                if (budget == 0) return
                budget--
                val built = rows[k] != null
                ensure(k)
                if (!built && k !in held) recycle(k)
            }
            measuredPrefix++
        }
    }

    /** The overflow box around the list that scrolls it (null: the page), from the last update. */
    val scroller: NNBox? get() = innerScroller

    /** The top of the list's rows (its content box) in `port`'s content (null: the document), CSS px. */
    fun rowsTop(port: NNBox?): Double? {
        val box = container.box ?: return null
        if (box.kind != NNBox.Kind.VIRTUAL || box.isReleased) return null
        var y = content[1].toDouble()
        var b: NNBox? = box
        while (b != null && b !== port) {
            y += b.layoutFrame[1]
            val p = b.parentBox
            if (p != null && p !== port && p.scrollsVertically) y -= document.scrollOffset(p)
            b = p
        }
        return y
    }

    /** Frames of the built rows (in the list box's coordinates) and the list box's view children. */
    private fun placeRows(box: NNBox) {
        val order = rows.keys.sorted()
        val boxes = ArrayList<NNBox>(order.size)
        placedBottom = 0f
        for (i in order) {
            val row = rows[i] ?: continue
            val rowBox = row.box ?: continue
            rowBox.parentBox = box
            val y = content[1] + index.offset(i).toFloat()
            val layout = rowLayout
            if (layout != null) { // the table places the row and its cells
                val extent = index.extent(i)
                // Growing a table changes even the first row, whose top stays at zero.
                if (!row.laidOut || row.top != y || row.placedExtent != extent) layout.place(rowBox, content[0], y, extent)
                row.placedExtent = extent
                row.laidOut = true
                row.top = y
            } else if (!row.laidOut) {
                row.bottom = rowBox.overflowBottom(rowBox.applyLayout(content[0], y)) - y
                row.laidOut = true
                row.top = y
            } else if (row.top != y) {
                val f = rowBox.layoutFrame
                rowBox.place(f[0], f[1] + (y - row.top), f[2], f[3])
                row.top = y
            }
            if (layout == null) placedBottom = max(placedBottom, y + row.bottom)
            boxes.add(rowBox)
        }
        box.setRowBoxes(boxes)
    }

    private fun finish(box: NNBox, result: Update): Update {
        val over = max(0f, placedBottom - content[1] - index.total.toFloat())
        if (over != overflow) { overflow = over; result.heightChanged = true }
        if (fitPending && rows.isNotEmpty()) { // sized by its content: its rows are there now
            fitPending = false
            result.heightChanged = true
            NNYogaNative.markDirty(box.yoga)
        }
        if (index.naturalTotal != reportedTotal) {
            // once per change: a container of a definite height never measures the list (an absolutely positioned
            // one, a fixed height), and the document laid out four times on every flush
            reportedTotal = index.naturalTotal
            result.heightChanged = true
            NNYogaNative.markDirty(box.yoga)
            rowLayout?.listResized()
        }
        return result
    }

    /** The visible part of the list's content: [top, bottom, inner] where top/bottom are relative to the content box's
     *  top and `inner` is 1.0 when an overflow box between the list and the page scrolls it; null when nothing of it is
     *  visible. Lists in the fixed layer see the viewport. */
    private fun clip(box: NNBox, visibleTop: Double, visibleBottom: Double): DoubleArray? {
        val chain = ArrayList<NNBox>()
        var b: NNBox? = box
        while (b != null) { chain.add(b); b = b.parentBox }
        val fixed = chain.last() === document.positioning.fixedRoot
        var lo = if (fixed) 0.0 else visibleTop
        var hi = if (fixed) document.env.height + document.fixedBleed else visibleBottom
        var top = 0.0
        var inner = 0.0
        innerScroller = null
        for (k in chain.indices.reversed()) {
            val c = chain[k]
            if (c === document.positioning.fixedRoot) continue
            top += c.layoutFrame[1]
            if ((k > 0 || scrollsItself) && c.scrollsVertically) { // an overflow box around the list: its scrollport clips, its offset moves
                lo = max(lo, top)
                hi = min(hi, top + c.layoutFrame[3])
                top -= document.scrollOffset(c)
                inner = 1.0
                innerScroller = c
            }
        }
        if (hi <= lo) return null
        val contentTop = top + content[1]
        return doubleArrayOf(lo - contentTop, hi - contentTop, inner)
    }

    /** The innermost overflow box around the list that scrolls vertically (from the last `clip`). */
    private var innerScroller: NNBox? = null

    private fun updateContentBox(box: NNBox) {
        val f = box.layoutFrame
        val ins = box.insets // left, top, right, bottom
        val w = f[2] - ins[0] - ins[2]
        if (Math.abs(w - content[2]) > 0.25f) { // a new width makes every measured extent stale
            measuredPrefix = 0
            if (!scrollsItself) {
                index.clear()
                known = IdentityHashMap()
                edges = HashMap()
            }
            for (row in rows.values) row.setWidth(w)
        }
        content[0] = ins[0]
        content[1] = ins[1]
        content[2] = w
        content[3] = f[3] - ins[1] - ins[3]
    }

    // MARK: - Rows

    /** Builds row `i` (elements, styles, boxes) unless it is built. */
    private fun build(i: Int): Row? {
        rows[i]?.let { return it }
        val element = makeElement(i)
        if (element == null) { index.set(i, 0.0); return null }
        positions[element] = i
        val signature = signature(element)
        val row = pool[signature]?.removeLastOrNull() ?: Row(signature)
        row.adopt(element, document)
        rows[i] = row // before styles resolve: structural selectors ask for the row's position
        val mark = document.inlineBlockCount()
        row.attach(document.syncRow(element, container, true))
        document.animationEnds?.returned(element)
        row.inlineBlocks = document.takeInlineBlocks(mark) // aligned once the row is laid out (ensure)
        row.dropUnusedBoxes(document)
        row.setWidth(content[2])
        NNYogaNative.set(row.host, NNYogaNative.SET_ALIGN_ITEMS, 0, alignItems.toFloat())
        if (intrinsicExtent == null) element.style?.let { intrinsicExtent = intrinsicExtent(it) }
        return row
    }

    /** Builds row `i` (or lays it out again when its content changed) and records its extent. */
    private fun ensure(i: Int) {
        val row = build(i) ?: return
        val layout = rowLayout
        val rb = row.box
        val dirty = rb != null && (if (layout != null) layout.needsMeasure(rb) else NNYogaNative.isDirty(row.host))
        if (row.isMeasured && !dirty) return
        row.isMeasured = true
        row.laidOut = false
        var extent = 0.0
        val rowBox = row.box
        // inline-blocks alone on their lines (a rating's inline-flex, a status badge in a cell) sit on their line boxes,
        // as in the page: the row is laid out, they are aligned, and it is measured again (after it is built, and after
        // a flush synced them again: syncRows)
        val blocks = row.inlineBlocks
        row.inlineBlocks = emptyList()
        if (rowBox != null && layout != null) { // a table row: its cells at the table's column widths
            extent = layout.measure(rowBox)
            if (blocks.isNotEmpty()) {
                layout.place(rowBox, content[0], content[1], extent)
                val lines = NNIntrinsic.LineAlignment(blocks)
                while (lines.next()) {
                    extent = layout.measure(rowBox)
                    if (lines.more) layout.place(rowBox, content[0], content[1], extent) // an outer level reads the frames
                }
            }
        } else if (rowBox != null) {
            NNYogaNative.calculate(row.host, content[2], Float.NaN)
            if (blocks.isNotEmpty()) {
                rowBox.applyLayout()
                val lines = NNIntrinsic.LineAlignment(blocks)
                while (lines.next()) {
                    NNYogaNative.calculate(row.host, content[2], Float.NaN)
                    if (lines.more) rowBox.applyLayout()
                }
            }
            NNYogaNative.layout(row.host, scratch)
            extent = scratch[3].toDouble()
        }
        // its floats (a row is a formatting context root): placed, then the row laid out again until nothing moves, as the
        // document's float loop does outside rows (NNDocument.layout, dom/NNFloats)
        if (rowBox != null && !document.floats.isEmpty) {
            for (round in 0 until 6) {
                if (!document.floats.run(rowBox)) break
                if (layout != null) extent = layout.measure(rowBox) else {
                    NNYogaNative.calculate(row.host, content[2], Float.NaN)
                    NNYogaNative.layout(row.host, scratch)
                    extent = scratch[3].toDouble()
                }
            }
        }
        if (scrollsItself) {
            // rowsDefinite owns the entire index. Never replace just the mounted
            // rows with rounded measurements as the window moves.
            if (kotlin.math.abs(extent - index.extent(i)) >= 1.0 / document.density) {
                mismatch = true
                container.requestStyleWalk()
            }
            return
        }
        val edge = Edge(extent, rowBox?.collapsedTop ?: NNMargins.NONE, rowBox?.collapsedBottom ?: NNMargins.NONE)
        edges[i] = edge
        index.set(i, extent - overlap(i))
        if (i > 0) edges[i - 1]?.let { index.set(i - 1, it.extent - overlap(i - 1)) } // (its overlap with this row)
        if (source == Source.Elements) row.element?.let { known[it] = edge }
        val ie = intrinsicExtent
        if (ie != null) index.estimate = ie else if (index.measuredCount > 0) index.estimate = index.measuredSum / index.measuredCount
    }

    private val scratch = FloatArray(16)

    private fun makeElement(i: Int): NNElement? {
        val node: NNNode = when (source) {
            is Source.Nodes -> source.nodes[i]
            is Source.Lazy -> source.rows.row(i) ?: return null
            Source.Elements -> return items[i]
        }
        var next: NNElement? = null
        var nextIndex = Int.MAX_VALUE
        for ((k, r) in rows) if (k > i && k < nextIndex) { nextIndex = k; next = r.element }
        return document.buildRow(node, container, next)
    }

    /** Takes row `i` off screen; its boxes go to the pool unless the pool for its shape is full (then they are freed). */
    private fun recycle(i: Int) {
        // Dropping the focused view would blur it, including after focus({ preventScroll: true }).
        if (document.focusedElement != null) {
            val state = rows[i]?.element?.state
            if (state != null && (state.contains(NNElementState.focus) || state.contains(NNElementState.focusWithin))) return
        }
        val row = rows.remove(i) ?: return
        row.release()
        val element = row.element
        if (source.serverRowCount != null && element != null) {
            positions.remove(element)
            document.remove(element)
        }
        row.element = null
        val shelf = pool.getOrPut(row.signature) { ArrayList() }
        if (row.hostsControls || shelf.size >= POOL_SIZE) row.free(document) else shelf.add(row)
    }

    private fun reindexIfNeeded() {
        if (!needsReindex) return
        needsReindex = false
        if (source != Source.Elements) return
        ordinals = null
        items = container.listRows.filter { !it.isText }
        val p = IdentityHashMap<NNElement, Int>(items.size)
        for ((k, e) in items.withIndex()) p[e] = k
        positions = p
        hasWrapperRows = items.any { NNElement.WRAPPER_TAGS.contains(it.tag) }
        val kept = IdentityHashMap<NNElement, Edge>()
        for ((e, v) in known) if (p.containsKey(e)) kept[e] = v
        known = kept
        edges = HashMap()
        for ((k, e) in items.withIndex()) known[e]?.let { edges[k] = it }
        index.reset(DoubleArray(items.size) { k -> edges[k]?.let { it.extent - overlap(k) } ?: Double.NaN })
        measuredPrefix = 0
        held.clear() // (row numbers moved)
        val moved = HashMap<Int, Row>()
        for (row in rows.values) {
            // Rows JS removed are dropped: their elements already lost their boxes when JS removed them.
            val el = row.element
            val at = if (el != null) p[el] else null
            if (at != null) moved[at] = row else row.free(document)
        }
        rows.clear()
        rows.putAll(moved)
        for (row in moved.values) row.laidOut = false
    }

    /** Every row as the server gave it (null: rows JS made, `Elements`), built or not: what `dissolve` builds back, and
     *  what a web island is given when the list is in its server children (NNIslandScreen.webNodes: the built rows are
     *  only the ones near the screen). iOS: NNVirtualList.swift sourceNodes (lockstep). */
    val sourceNodes: List<NNNode>? get() = when (source) {
        is Source.Nodes -> serverChildren ?: source.nodes
        is Source.Lazy -> source.rows.nodes
        Source.Elements -> null
    }

    /** Every row becomes an ordinary child again (the container no longer lays them out as one column). */
    fun dissolve() {
        for (row in rows.values) { row.release(); row.free(document) }
        rows.clear()
        freePool()
        positions = IdentityHashMap()
        container.box?.setRowBoxes(emptyList())
        val nodes = sourceNodes ?: return
        for (c in container.children.toList()) document.remove(c)
        for (node in nodes) document.buildRow(node, container, null)
    }

    /** The list is going away with its container: built rows give their boxes back (their elements are freed by the
     *  document), pooled rows free theirs. */
    fun free() {
        for (row in rows.values) { row.release(); row.free(document) }
        rows.clear()
        freePool()
    }

    private fun freePool() {
        for (shelf in pool.values) for (row in shelf) row.free(document)
        pool.clear()
    }

    companion object {
        /** Recycled rows kept per shape. */
        private const val POOL_SIZE = 8
        /** One JS call measures at most this many rows not measured yet (`measurePrefix`; an observer's band builds at most
         *  as many): a scroll far down a long list costs a bounded time, the rows past them keep their estimate (a later
         *  call goes on from there). Rows a script reads one by one are measured as it goes. iOS: revealLimit. */
        const val REVEAL_LIMIT = 128
        /** Rows `reveal` holds built at once: a script that reads every row in one task frees them as it goes. */
        const val HOLD_LIMIT = 32
        /** How many screens ahead a running fling builds at most. */
        private const val FLING_AHEAD = 4.0

        /** Server rows worth building lazily: 64+ element children (any kinds), or rows `--native-virtual-list: on` opts
         *  in, with nothing inside that needs JS or the navigator (islands, Suspense, redirects). Rows the parser left
         *  unparsed passed the same test (NNLazyRows). Returns the rows and why they are a list. iOS's twin. */
        fun serverRows(children: List<NNNode>, container: NNElement, styles: NNStyleTable, env: NNStyleEnv): Pair<Source, String>? {
            if (children.size == 1) (children[0] as? NNNode.LazyRows)?.let { lazy ->
                val list = declared(container, styles, env)
                if (lazy.rows.count == 0) return null
                val first = lazy.rows.row(0) ?: return null
                val choice = policy(container, styles, list) { declared(first, container, styles, env) }
                val reason = choice.enabledReason(container, lazy.rows.count) ?: return null
                if (styles.hasSiblingVisibility && lazy.rows.distinctKeys.any { styles.needsSiblingElements(it.tag, it.className, container.className) }) return null
                return Source.Lazy(lazy.rows) to reason
            }
            if (children.size < 2) return null
            val rows = ArrayList<NNNode>(children.size)
            for (child in children) {
                when (child) {
                    is NNNode.Text -> if (child.value.all { dev.nextnative.model.NNSwift.isWhitespace(it) }) continue else return null
                    is NNNode.Element, is NNNode.Client -> rows.add(child)
                    else -> return null
                }
            }
            val first = rows.firstOrNull() ?: return null // (the container's rules only past the cheap tests: every server element comes here)
            val choice = policy(container, styles, declared(container, styles, env)) { declared(first, container, styles, env) }
            val reason = choice.enabledReason(container, rows.size) ?: return null
            if (!rows.all { isStatic(it) }) return null
            if (styles.hasSiblingVisibility) {
                val checked = HashSet<NNRowKey>()
                for (row in rows) {
                    val key = rowKey(row)
                    if (checked.add(key) && styles.needsSiblingElements(key.tag, key.className, container.className)) return null
                }
            }
            return Source.Nodes(rows) to reason
        }

        /** Element children that form a list: 64+ rows (any kinds), or rows `--native-virtual-list: on` opts in. Returns why
         *  (null: no list). `s`: the container's style. */
        fun isList(el: NNElement, s: dev.nextnative.style.NNComputedStyle, styles: NNStyleTable, env: NNStyleEnv): String? {
            val rows = el.listRows
            if (rows.size < 2) return null
            if (rows.any { it.isText }) return null
            val first = rows.first().rowElement
            val choice = policy(el, styles, s.native[PROPERTY]?.lowercase()) { declared(first, styles, env) }
            return choice.enabledReason(el, rows.size)
        }

        internal const val SCROLL_THRESHOLD = 24
        private val SCROLL_DISPLAYS = setOf("block", "flow-root")
        private val ROW_DISPLAYS = SCROLL_DISPLAYS + setOf("flex", "grid")
        private val MARGINS = arrayOf(NNProp.marginTop, NNProp.marginBottom, NNProp.marginLeft, NNProp.marginRight)
        private val INSETS = arrayOf(NNProp.paddingTop, NNProp.paddingBottom, NNProp.borderTopWidth, NNProp.borderBottomWidth)

        private fun scrollExtent(row: NNElement): Double? {
            if (row.isText || row.tag in NNElement.WRAPPER_TAGS) return null
            val s = row.style ?: return null
            if (s.display == "none") return 0.0
            if (s.display !in ROW_DISPLAYS || (s[NNProp.float].keyword ?: "none") != "none" ||
                MARGINS.any { s[it].number != 0.0 }) return null
            // The window only indexes each row's in-flow border box. A displaced
            // row or an unclipped child can be visible far outside that interval
            // and contribute to scrollHeight before the row is ever built.
            if (s[NNProp.position].keyword == "relative" || !NNTransform.isIdentity(s) ||
                row.flowChildren.isNotEmpty() && (s.overflowVisible(NNProp.overflowX) || s.overflowVisible(NNProp.overflowY))) return null
            val border = s[NNProp.boxSizing].keyword == "border-box"
            if (s[NNProp.width].keyword != "auto" && !(border && s[NNProp.width] == NNStyleValue.Percent(100.0)) ||
                s[NNProp.minWidth].keyword != "auto" && s[NNProp.minWidth].number != 0.0 ||
                s[NNProp.maxWidth].keyword != "none") return null
            var height = s[NNProp.height].number ?: return null
            if (s[NNProp.maxHeight].keyword != "none") height = min(height, s[NNProp.maxHeight].number ?: return null)
            if (s[NNProp.minHeight].keyword != "auto") height = max(height, s[NNProp.minHeight].number ?: return null)
            var inset = 0.0
            for (p in INSETS) inset += s[p].number ?: return null
            if (needsBoxes(row, false)) return null
            return if (border) max(height, inset) else height + inset
        }

        private fun needsBoxes(el: NNElement, contained: Boolean): Boolean {
            if (el.isText) return false
            val s = el.style ?: return true
            if (s.display == "none") return false
            val position = s[NNProp.position].keyword
            if (position == "fixed" || position == "sticky" || position == "absolute" && !contained ||
                dev.nextnative.forms.NNControl.kind(el) != 0 ||
                s[NNProp.overflowX].keyword.let { it == "scroll" || it == "auto" } ||
                s[NNProp.overflowY].keyword.let { it == "scroll" || it == "auto" } ||
                el.control != null || el.web != null || el.media != null || el.override != null || el.virtual != null ||
                s[NNProp.animationName].list.orEmpty().any { it.keyword != "none" }) return true
            val block = contained || NNStacking.isContainingBlock(s)
            return el.children.any { needsBoxes(it, block) }
        }

        private val AUTOMATIC = "${NNLazyRows.threshold}+ rows"

        /** `--native-virtual-list` (SPEC §10; not inherited, docs/REFERENCE.md "Long lists"): on the list or on its rows,
         *  `on` makes two or more rows a native virtual list whatever their count and kinds, `off` keeps every row built
         *  whatever the automatic rule (64+ rows of any kinds) says; `off` wins over `on`. Nothing else opts a
         *  list in: `content-visibility: auto` keeps only its web meaning (a toast stylesheet's `*[data-toast]` rule made
         *  Edge's cards virtual lists: virtual-list-explicit-optin). iOS: NNVirtualList.swift. */
        const val PROPERTY = dev.nextnative.style.NNNativeStyle.VIRTUAL_LIST
        /** What a row's own style attribute may set that decides `fits` (and its React keys). */
        private val ROW_PROPS = setOf(NNProp.display, NNProp.position, NNProp.float, NNProp.order, NNProp.flexGrow)
        private val ROW_STYLE_KEYS = listOf("display", "position", "float", "order", "flexGrow", "flex")

        // A local policy (including auto) replaces both legacy list and representative-row CSS.
        fun policy(el: NNElement, styles: NNStyleTable, list: String?, row: () -> String?): Choice {
            when (el.props["data-native-virtual-list"]?.string) {
                "off" -> return Choice.Off("data-native-virtual-list: off")
                "on" -> return Choice.On("data-native-virtual-list: on")
                "auto" -> return Choice.Auto
            }
            return when (styles.virtualList) {
                "off" -> Choice.Off("config virtualList: off")
                "on" -> Choice.On("config virtualList: on")
                "auto" -> Choice.Auto
                else -> choice(list, row)
            }
        }

        fun choice(list: String?, row: () -> String?): Choice {
            if (list == "off") return Choice.Off("$PROPERTY: off on the list")
            val r = row()
            if (r == "off") return Choice.Off("$PROPERTY: off on its rows")
            if (list == "on") return Choice.On("$PROPERTY: on on the list")
            if (r == "on") return Choice.On("$PROPERTY: on on its rows")
            return Choice.Auto
        }

        /** An element's `--native-virtual-list` before its style is resolved: its inline style's, else the last rule that
         *  applies to it (its selector matches it, no pseudo-element, its condition true now) as the cascade finds them
         *  (by its tag and classes, its parent's and ancestors' classes). A rule for other elements (`*[data-toast]`,
         *  filed under `*`) does not count (edge-blockers-8-12). `element` only when a rule has a selector to match. */
        private fun declared(tag: String, className: String, inline: String?, parent: NNElement?, element: () -> NNElement,
                             styles: NNStyleTable, env: NNStyleEnv): String? {
            if (inline != null) return inline.lowercase()
            var made: NNElement? = null
            val entries = styles.rules(tag, className, parent?.className ?: "", parent?.childAncestorClasses ?: emptyList()).entries
            for (i in entries.indices.reversed()) {
                val e = entries[i]
                val v = e.native.lastOrNull { it.name == PROPERTY }?.value ?: continue
                if (!e.condition.pseudo.isEmpty || !e.condition.matches(env, dev.nextnative.style.NNElementState.none)) continue
                val selector = e.selector
                if (selector != null && !selector.matches(made ?: element().also { made = it })) continue
                return v.trim().lowercase()
            }
            return null
        }

        /** An element's own (a row's, or a container not styled yet: the renderer asks before it builds the rows). */
        fun declared(el: NNElement, styles: NNStyleTable, env: NNStyleEnv): String? =
            declared(el.tag, el.className, el.inlineNative[PROPERTY], el.styleParentElement, { el }, styles, env)

        /** A server row's, as a probe under `container` (sibling relations and `:has()` see no built rows). */
        private fun declared(node: NNNode, container: NNElement, styles: NNStyleTable, env: NNStyleEnv): String? {
            val key = rowKey(node)
            val parent = if (NNElement.WRAPPER_TAGS.contains(container.tag)) container.styleParentElement else container
            return declared(key.tag, key.className, rowStyle(node)?.get(PROPERTY)?.string?.trim(), parent, { probe(node, key.tag, container) }, styles, env)
        }

        /** A list `--native-virtual-list: on` asked for that cannot be one (its rows are no column of blocks: a grid, a row
         *  flex, absolutely placed or inline rows): the dev log says so once. */
        fun unfit(container: NNElement, count: Int, reason: String) {
            if (reason == AUTOMATIC) return
            log(container, count, kept = "$reason, but its rows are not one column of blocks (a grid, a row flex, absolutely placed or inline rows)")
        }

        private val keptLogged = java.util.WeakHashMap<NNElement, Boolean>()

        /** The dev log's line for a list (`kept`: what kept its rows built), e.g. "ul.feed: 120 rows -> native virtual list
         *  (64+ rows)"; a kept line once per container. Dev builds only (NNDevHooks.log). */
        /** The route of the document whose flush or render runs now (its screen's), for the dev log's lines (nn-core). */
        @Volatile var logRoute: String? = null

        fun log(container: NNElement, count: Int, made: String? = null, kept: String? = null) {
            val log = dev.nextnative.app.NNDevHooks.log ?: return
            if (kept != null) synchronized(keptLogged) { if (keptLogged.put(container, true) != null) return }
            val name = StringBuilder(logRoute?.let { "$it: " } ?: "").append(container.tag) // "/orders: ul.feed: …"
            container.props["id"]?.string?.takeIf { it.isNotEmpty() }?.let { name.append('#').append(it) }
            for (c in container.className.split(' ').filter { it.isNotEmpty() }.take(2)) name.append('.').append(c)
            log("info", "next-native: " + (if (kept != null) "$name: $count rows kept built ($kept)" else "$name: $count rows -> native virtual list (${made ?: ""})"))
        }

        /** A server row as its first element would be, under the container and not in it, for its rules' selectors: its
         *  tag, classes, attributes and ancestors (built rows come later: sibling relations see none, `:has` no children). */
        private fun probe(node: NNNode, tag: String, container: NNElement): NNElement {
            val props = when (node) {
                is NNNode.Element -> node.props
                is NNNode.Client -> node.props
                else -> emptyMap()
            }
            return NNElement(0, tag, props, null).also { it.parent = container }
        }

        /** Tag (as the renderer builds it) and classes of a row node. */
        private fun rowKey(node: NNNode): NNRowKey = when (node) {
            is NNNode.Element -> NNRowKey(node.tag, node.props["className"]?.string ?: "")
            is NNNode.Client -> NNRowKey(when (node.ref.builtin) {
                "next/link" -> "a"
                "next/image" -> "img"
                NNLucideIcon.builtin -> "svg"
                else -> node.ref.id
            }, node.props["className"]?.string ?: "")
            else -> NNRowKey("", "")
        }

        private fun rowStyle(node: NNNode): Map<String, NNValue>? = when (node) {
            is NNNode.Element -> node.props["style"]?.obj
            is NNNode.Client -> node.props["style"]?.obj
            else -> null
        }

        /** Safe to recreate on demand. Fields, options and disclosures need persistent elements even without JS. */
        private fun isStatic(node: NNNode): Boolean = when (node) {
            is NNNode.Text -> true
            is NNNode.Element -> {
                val html = node.props["dangerouslySetInnerHTML"]?.obj?.get("__html")?.string
                // Comments, attributes and code samples can also contain a literal "<input".
                when {
                    node.tag in NNLazyRows.persistentTags -> false
                    html != null && NNLazyRows.possiblePersistentTag(html) -> NNHTMLFragment.parse(html).all { isStatic(it) }
                    else -> node.children.all { isStatic(it) }
                }
            }
            is NNNode.Client -> node.ref.builtin != null && node.children.all { isStatic(it) }
            else -> false
        }

        /** Hash of the row's tag structure: rows of the same shape can share boxes. */
        private fun signature(el: NNElement): Int {
            var h = 17
            fun walk(e: NNElement) {
                h = h * 31 + e.tag.hashCode()
                h = h * 31 + e.children.size
                for (c in e.children) walk(c)
            }
            walk(el)
            return h
        }

        /** `contain-intrinsic-size` (height) as a row extent: content height plus padding, borders and margins. */
        private fun intrinsicExtent(s: NNComputedStyle): Double? {
            val h = (s[NNProp.containIntrinsicHeight] as? NNStyleValue.Num)?.value ?: return null
            val props = arrayOf(NNProp.paddingTop, NNProp.paddingBottom, NNProp.borderTopWidth, NNProp.borderBottomWidth, NNProp.marginTop, NNProp.marginBottom)
            return h + props.sumOf { s[it].number ?: 0.0 }
        }
    }
}

/** A built (or pooled) row: its element, the boxes of its subtree, and the Yoga root it is laid out in, which stands in
 *  for the container (a column exactly the content width). */
private class Row(val signature: Int) {
    var bottom = 0f // relative to the row's placement, which can move without a new layout
    /** A plain column (flags 4: an anonymous block's column), freed with the row. */
    val host: Long = NNYogaNative.create(0, 0, 4)
    var element: NNElement? = null
    /** The row element's box. */
    var box: NNBox? = null
        private set
    /** While pooled: the boxes of the last subtree, in element pre-order. */
    private var boxes = ArrayList<NNBox?>()
    var isMeasured = false
    /** The inline-blocks alone on their lines that the row's subtree collected when it was built, until its first
     *  measurement aligns them (NNIntrinsic.LineAlignment). */
    var inlineBlocks: List<NNBox> = emptyList()
    /** Its frames were applied from the last measurement (placeRows). */
    var laidOut = false
    var placedExtent = Double.NaN
    /** Where it was placed (the list box's coordinates, CSS px). */
    var top = Float.NaN
    private var freed = false

    init { NNYogaNative.set(host, NNYogaNative.SET_FLEX_SHRINK, 0, 0f) }

    /** Rows with form controls or web islands are never pooled (a control's live state and an island's page belong to
     *  their element). */
    val hostsControls: Boolean get() = boxes.any { it?.kind == NNBox.Kind.CONTROL || it?.kind == NNBox.Kind.WEB }

    fun setWidth(width: Float) {
        NNYogaNative.set(host, NNYogaNative.SET_WIDTH, 0, width)
        isMeasured = false
    }

    /** Hands the pooled boxes to `element`'s subtree (same shape: same pre-order positions). They are restyled and their
     *  text rebuilt by the next sync. */
    fun adopt(element: NNElement, document: NNDocument) {
        this.element = element
        isMeasured = false
        laidOut = false
        var i = 0
        fun walk(e: NNElement) {
            if (i < boxes.size) {
                val b = boxes[i]
                if (b != null && !b.isReleased) {
                    e.box = b
                    b.owner = e
                    b.placement = null
                    b.textDirty = true
                    for (item in b.items) if (item.isAnonymous) item.textDirty = true
                }
            }
            i++
            for (c in e.children) walk(c)
        }
        walk(element)
        boxes = ArrayList()
    }

    /** The row element's (possibly new) box becomes the host's only child. */
    fun attach(new: NNBox?) {
        if (new === box) return
        box = new
        isMeasured = false
        laidOut = false
        if (new == null) NNYogaNative.setChildren(host, LongArray(0), 0)
        else NNYogaNative.setChildren(host, longArrayOf(new.yoga), 1)
    }

    /** Pooled boxes the new subtree did not use (an element now inline or hidden) are let go, so no element points at a
     *  box outside the tree. */
    fun dropUnusedBoxes(document: NNDocument) {
        val element = element ?: return
        val root = box ?: return
        val inTree = IdentityHashMap<NNBox, Boolean>()
        fun collect(b: NNBox) {
            inTree[b] = true
            for (c in b.items) collect(c)
        }
        collect(root)
        fun walk(e: NNElement) {
            val b = e.box
            if (b != null && !inTree.containsKey(b)) { e.box = null; document.releaseLater(b) }
            for (c in e.children) walk(c)
        }
        walk(element)
    }

    /** Takes the subtree's boxes back (pre-order) and off screen; the elements keep no boxes. */
    fun release() {
        boxes = ArrayList()
        inlineBlocks = emptyList()
        val element = element
        if (element != null) {
            fun walk(e: NNElement) {
                boxes.add(e.box)
                e.box = null
                for (c in e.children) walk(c)
            }
            walk(element)
        }
        box = null
        NNYogaNative.setChildren(host, LongArray(0), 0)
    }

    /** Frees the Yoga root and every box the row holds (never used again). */
    fun free(document: NNDocument) {
        if (freed) return
        freed = true
        inlineBlocks = emptyList()
        for (b in boxes) if (b != null) releaseTree(b, document)
        boxes = ArrayList()
        box?.let { releaseTree(it, document) }
        box = null
        NNYogaNative.free(host)
    }

    private fun releaseTree(b: NNBox, document: NNDocument) {
        if (b.isReleased) return
        for (c in b.items) if (c.isAnonymous) document.releaseLater(c)
        document.releaseLater(b)
    }
}

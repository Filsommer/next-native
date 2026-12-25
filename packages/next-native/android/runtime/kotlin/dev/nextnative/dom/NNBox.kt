// A layout box, the port of ios/Runtime/DOM/NNBox.swift: one Yoga node (through runtime/jni/nn_yoga.cpp) and, on main,
// one view. Elements that generate a box own one; a run of inline content between block-level siblings (or text
// directly inside a flex container) gets an anonymous box. Grid containers are Yoga leaves measured by NNGridLayout,
// whose items are Yoga roots of their own.
//
// Threads: everything here belongs to nn-core except [view], which only main touches.
// Layout records frames and paints; the document turns the boxes that changed into a mount transaction (render/NNMount),
// which main applies to the views.

package dev.nextnative.dom

import dev.nextnative.forms.NNControl
import dev.nextnative.layout.NNYoga
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.render.NNBackgroundDraw
import dev.nextnative.render.NNBoxView
import dev.nextnative.render.NNColors
import dev.nextnative.render.NNPaint
import dev.nextnative.render.NNTransform
import dev.nextnative.render.NNVector
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNContainment
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import dev.nextnative.text.NNTextLayout
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

class NNBox(val kind: Kind, owner: NNElement?, val isAnonymous: Boolean = false, private val document: NNDocument) : NNYogaNative.Measured {
    /** `grid`: a measured leaf whose items are separate Yoga roots (NNGridLayout). `virtual`: a virtualized list (phase
     *  C). `table`: a measured leaf laid out by NNTable; `tablePart`: a row group or row, positioned by its table.
     *  Ordinals are known to nn_yoga.cpp (text 2, virtual 5, table 6). `control`: a form control (forms/NNControl), a
     *  measured leaf whose widget main hosts (render/NNControlView). `web`: an `nn-web` element, a measured leaf whose
     *  page main hosts (web/NNWebIslandView). */
    enum class Kind { CONTAINER, GRID, TEXT, IMAGE, HOSTED, VIRTUAL, TABLE, TABLE_PART, CONTROL, WEB, NATIVE }

    /** The element this box renders; for an anonymous run, the element whose content it holds. */
    var owner: NNElement? = owner
        set(value) {
            if (field !== value) needsSync = true
            field = value
        }

    // Dirt follows the DOM, not Yoga's parent chain (inline content and virtual rows
    // have independent roots). Some branches collect work on every layout pass.
    internal var needsSync = true
    internal var keepsSyncing = true
    internal var syncedDefiniteWidth = false
    internal fun isSynced(place: NNYoga.Placement, definiteWidth: Boolean): Boolean =
        !needsSync && !keepsSyncing && placement == place && syncedDefiniteWidth == definiteWidth

    private var measureId: Int = if (kind != Kind.CONTAINER) NNYogaNative.register(this) else 0
    val yoga: Long = NNYogaNative.create(measureId, kind.ordinal,
        (if (kind != Kind.CONTAINER && kind != Kind.TABLE_PART) 1 else 0) or (if (kind == Kind.TEXT) 2 else 0) or (if (isAnonymous) 4 else 0))
    var items: List<NNBox> = emptyList()
        private set
    // A normal-flow branch without per-pass work. Mutations clear this up
    // the owner chain before the next read. Yoga still owns layout dirt.
    internal var retainedFlow = false
    internal var reuseLocalLayout = false
    private var appliedBottom = Float.NaN
    internal var reusedLayouts = 0
        private set

    /** Inline content (text kinds): rebuilt when `textDirty`. */
    var text: NNTextLayout?
        get() = runs
        set(value) {
            runs = value
            NNYogaNative.markDirty(yoga)
        }
    private var runs: NNTextLayout? = null
        set(value) {
            field = value
            textLaidWidth = Float.NaN // new runs (a restyle: dark mode) at the same width still need a new layout
            atomicsWidth = Float.NaN // new placeholders: their sizes are set again
            mark(MOUNT_CONTENT)
            // a hidden box's runs changed (a span inside shown or hidden): its paint record again (NNPaint.showsRuns)
            style?.let { s -> if (s[NNProp.visibility].keyword == "hidden" || s[NNProp.visibility].keyword == "collapse") mark(MOUNT_PAINT) }
        }
    var textDirty = true
        set(value) {
            field = value
            if (value) {
                textEdit = null
                if (!needsSync) owner?.let { document.markNeedsSync(it) }
            }
        }

    // Map one edited leaf into the current run. Reuse the mapping across
    // equal-length edits, never retain an alternate layout.
    private class TextEdit(var node: NNElement, var value: String, var offset: Int = -1)
    private var textEdit: TextEdit? = null

    internal val editedLeaf: NNElement? get() = textEdit?.node
    internal fun recordOffset(offset: Int) { textEdit?.offset = offset }

    internal fun changeText(node: NNElement, old: String) {
        val prior = textEdit
        val clean = !textDirty
        textDirty = true
        val current = text ?: return
        val next = node.text ?: return
        if (!clean || kind != Kind.TEXT || isAnonymous || !node.isText || current.text.size > 128 ||
            old.length !in 1..32 || next.length !in 1..32 || current.exclusions.isNotEmpty()) return
        val edit = prior ?: TextEdit(node, old)
        if (edit.node !== node || next.length != old.length) edit.offset = -1
        edit.node = node
        edit.value = old
        textEdit = edit
    }

    internal fun restoreText() {
        if (!textDirty) return
        val prior = textEdit ?: return
        val restored = text?.replacingDigits(prior.offset, prior.value, prior.node.text ?: return) ?: return
        // A mixed commit still walks the tree. A nowrap digit substitution can
        // keep Yoga's measures when the intrinsic size and the actual line agree.
        val old = text
        val before = laid
        if (!restored.wraps && items.isEmpty() && old != null && before != null &&
            prior.offset == 0 && prior.value.length == old.text.size && before.text === old.text &&
            !NNYogaNative.isDirty(yoga) &&
            restored.maxContentWidth == old.maxContentWidth && restored.minContentWidth == old.minContentWidth &&
            restored.fitsPreviousLine(old, before, layoutFrame[2] - insets[0] - insets[2],
                layoutFrame[3] - insets[1] - insets[3])) {
            runs = restored
            textDirty = false
            layoutText() // a clean virtual row may not receive another applyLayout
            return
        }
        text = restored
        textDirty = false
    }
    /** Top-level inline nodes of an anonymous run (to detect when the run changed). */
    var runNodes: List<NNElement> = emptyList()
    /** Placement the Yoga style was last applied with. */
    var placement: NNYoga.Placement? = null
    override val ignoresStretchedHeight: Boolean get() = placement?.indefiniteStretch == true
    /** An aspect-ratio flex item stretched to a definite height (Placement.stretchedHeight): the width its ratio gave
     *  it from its last laid-out height (NaN: none since its node's style was applied), and its content's automatic
     *  minimum width (NaN: none), which the ratio's width raises (NNDocument.resolveRatioMinimums). */
    var ratioWidth = Float.NaN
    var ratioContentMinimum = Float.NaN
    /** An aspect-ratio box laid out at its ratio's height for its in-flow percentage children, taller content: the
     *  height (and bottom padding) added to its node so that it is as tall as its content (NNDocument.resolveRatioContents). */
    var ratioExtra = 0f
    /** A flexible item of a content-sized row: the border-box width its line's flexible-length resolution gave it, set on
     *  its node until the row syncs again (NaN: none; NNDocument.resolveFlexShares). */
    var flexShare = Float.NaN
    /** The style with its running layout animations' values while they run (dom/NNLayoutAnimations), else null: what
     *  intrinsic sizes (NNIntrinsic) read. */
    var animatedStyle: NNComputedStyle? = null
    /** The style last applied to the box (NNBoxView.style on iOS). */
    var style: NNComputedStyle? = null
        private set(value) {
            field = value
            hasTransform = value != null && !NNTransform.isIdentity(value)
            scrollAxes = scriptAxes or (if (scrollsVertically) 2 else 0) or
                (if (value?.get(NNProp.overflowX)?.keyword.let { it == "auto" || it == "scroll" }) 1 else 0)
        }

    // Style-derived only. Read the actual offsets, sticky shift and transform
    // against the current frame on nn-core for every viewport query.
    internal var hasTransform = false
        private set
    internal var scrollAxes = 0
        private set
    /** The frame from the last layout in the parent box's coordinates, CSS px: x, y, width, height (before sticky
     *  offsets and transforms). Width < 0 until laid out. */
    val layoutFrame = floatArrayOf(0f, 0f, -1f, -1f)
    /** A sticky box's current shift from its place (CSS px x, y; main's NNScreen.updateSticky writes it as it scrolls):
     *  getBoundingClientRect counts it (forms/NNFormsBridge geometry), as Chrome's rect does. */
    @Volatile var stickyShift: FloatArray? = null
    /** A sticky box's insets and limits from the last layout (NNPositioning.stickySpecs): a view timeline's sticky
     *  subject (render/NNAnimator.geometry). */
    @Volatile var stickySpec: NNStickySpec? = null
    /** A finger is on this overflow box's scroll view (main writes, nn-core reads): its scroll anchoring waits, as the
     *  page's does under `pageTouched` (iOS: its UIScrollView's isTracking). */
    @Volatile var touched = false
    /** Padding + border, CSS px: left, top, right, bottom. */
    val insets = FloatArray(4)
    /** Scrollable overflow of the children (the content size of a scrolling box), CSS px. */
    val contentExtent = FloatArray(2)
    /** A right-to-left horizontal scroll container's overflow past its left padding edge, CSS px (applyLayout). */
    var contentLeft = 0f
    /** An inline-block alone on its line: the container's strut (CSS px above/below the baseline), its own margins
     *  (before NNIntrinsic.LineAlignment grows them to the line box) and the collapsed margins above the line. */
    var lineStrut: Pair<Float, Float>? = null
        set(v) {
            if ((v == null) != (field == null)) baselineCallback(v != null || kind == Kind.TEXT || kind == Kind.TABLE || kind == Kind.CONTROL || kind == Kind.GRID || (kind == Kind.CONTAINER && sizeContainment != 0))
            field = v
        }
    /** An atomic inline: the text box whose lines it sits on (it is one of that box's items, a Yoga root of its own). */
    var inlineHost: NNBox? = null
    /** An atomic inline, while `layoutAtomics` lays it out: the width of its lines, which an inline svg with a ratio and
     *  no natural width fills (CSS 2.1 §10.3.2: the block-level constraint equation when its containing block's width
     *  does not depend on it; Chrome): its shrink-to-fit max-content pass has no width of its own. 0 when the lines are
     *  not definite (a shrink-to-fit block's measure): as in Chrome it contributes nothing there, its width a share of the
     *  block's (an empty inline-block around it is 0 wide). NaN outside that layout. */
    var lineWidth = Float.NaN
    /** An atomic inline: its last measure filled `lineWidth` (a ratio-only inline svg), so the shrink-to-fit text box
     *  holding it takes its height at the width it ends up with (`measure`). */
    var fillsLine = false
        private set
    /** Text boxes: the width (CSS px, < 0 unconstrained) the atomic inlines were last laid out at (`layoutAtomics`). */
    private var atomicsWidth = Float.NaN
    private var atomicsDefinite = false
    /** Text boxes: their block's content height (CSS px) when it is definite, which the atomic inlines' percentage
     *  heights resolve against (NNDocument.definiteContentHeight, or the block's last layout where its container fixes its
     *  height: `atomicsHeightFromLayout`; NaN: they are `auto`, CSS 2.1 §10.5). */
    /** Floats: their containing block's content height (CSS px) when it is definite (NNDocument.definiteContentHeight),
     *  which their percentage heights resolve against (CSS 2.1 §10.5; WPT box-sizing-content-box-001); NaN: `auto`. */
    var floatBlockHeight = Float.NaN
    var atomicsBlockHeight = Float.NaN
        set(v) { if (!(field == v || field.isNaN() && v.isNaN())) { field = v; atomicsWidth = Float.NaN; NNYogaNative.markDirty(yoga) } }
    /** `atomicsBlockHeight` is the block's laid-out height (NNDocument.resolveAtomicBlockHeights); `unstable`: that height
     *  followed the atomics' (a cycle), they stay `auto`. */
    var atomicsHeightFromLayout = false
    var atomicsHeightUnstable = false
    var lineMarginTop = 0f
    var lineMarginBottom = 0f
    var lineGap = 0f
    /** Its `vertical-align` (NNIntrinsic.ALIGN_*) and that kind's value (a raise, the parent's x-height, ascent or
     *  descent; CSS px). */
    var lineAlign = 0
    var lineAlignValue = 0f
    /** Its baseline and the rest of its height below it when it was last aligned (a sync applies that alignment again,
     *  so an unchanged box needs no second layout pass). */
    var lineBaseline: FloatArray? = null
    /** Block flow (NNIntrinsic.collapseMargins): the margins adjoining the box's top and bottom border edges from
     *  outside, its own joined with those of the children it collapses with (null: a percentage or `auto`, applied by
     *  Yoga); `collapsesThrough`: its top and bottom margins adjoin (an empty block: `collapsedBottom` holds all of them,
     *  `collapsedTop` those at its top edge, which place it). */
    var collapsedTop: NNMargins? = null
    var collapsedBottom: NNMargins? = null
    var collapsesThrough = false
    /** A block whose `min-height` or `max-height` may change its auto height: its last child's bottom margin collapses
     *  with its own only when they leave the height at its content's (Chrome; NNIntrinsic.clampedCollapse), which only
     *  its layout tells: the decision its last layout gave (NNDocument.resolveClampedCollapses). */
    var clampedCollapse: Boolean? = null
    /** A box the margins collapse through, between in-flow boxes: how far below its top border edge the margins adjoining
     *  up to it (its own included) end; a float after it sits there (Chrome). 0 otherwise. */
    var strutBelow = 0f

    /** Grid containers: the container style the items are placed with. */
    var gridStyle: NNComputedStyle? = null
    /** Whether this grid container needs applyLayout to recompute its grid placement (cleared after applyLayout). */
    var gridLayoutDirty = true
    private var gridHoldsForeign = false
    private var lastGridW = Float.NaN
    private var lastGridH = Float.NaN
    private var lastGridTrackH = Float.NaN
    private val lastGridInsets = FloatArray(4)
    private var lastGridExtentW = 0f
    private var lastGridExtentH = 0f
    /** Subgrids (`grid-template-columns: subgrid`): the parent grid's columns the box spans, set by the parent's layout. */
    var subgridColumns: NNSubgridTracks? = null
        set(v) {
            if (v != field && kind == Kind.GRID) { NNYogaNative.markDirty(yoga); gridLayoutDirty = true }
            field = v
        }
    /** A grid item's grid area, width and height (its containing block, CSS Grid §6.1: what a `calc(% + px)` length of it
     *  resolves against, NNDocument.containingBlock), from its grid's last layout. iOS's twin. */
    var gridArea: FloatArray? = null
    /** A grid container's lines and line names from its last layout: the grid areas of absolute descendants whose
     *  containing block it is, laid out in roots of their own (Grid §9.1; `layoutInInline`; its children's: absoluteOrigin). iOS's twin. */
    internal var lastGridLines: Pair<NNGridLines, NNGridNames>? = null
    /** Row subgrids (`grid-template-rows: subgrid`): the parent grid's rows the box spans, set by the parent's layout. */
    var subgridRows: NNSubgridTracks? = null
        set(v) {
            if (v != field && kind == Kind.GRID) { NNYogaNative.markDirty(yoga); gridLayoutDirty = true }
            field = v
        }
    /** Baseline-aligned items of grids laid out by NNGridLayout: the space above the item that puts its baseline on its
     *  row's baseline-sharing group's (Grid §11.5 step 1; a row subgrid's items join their parent row's group: Grid 2 §9),
     *  set by the layout that sized the row. iOS's twin. */
    var gridBaselineShim: Float = 0f
        set(v) {
            if (v != field) parentBox?.let { if (it.kind == Kind.GRID) { NNYogaNative.markDirty(it.yoga); it.gridLayoutDirty = true } }
            field = v
        }
    /** Tables: the grid of a table box. */
    var table: NNTable? = null
    /** Floats (dom/NNFloats): the side the box floats to in its block container (null: in flow; a float is a Yoga root
     *  of its own, not its container's child), and where the float pass put its margin box (the container's border-box
     *  coordinates, CSS px). In-flow boxes: the margins the pass adds (clearance, a formatting context beside floats). A
     *  text box: the floats met in its text and where (the container's items; placed on their lines). A formatting
     *  context root with floats: the empty box after its content as tall as they reach (`spacerSize`: its width,
     *  height and min-width as set). iOS's twin. */
    var floatSide: NNFloats.Side? = null
    /** Discarded after a line-clamp's last line: Yoga's display none (NNDocument.resolveLineClamps). */
    internal var clampDiscarded = false
    /** Hidden by `position-visibility` (dom/NNAnchors: its anchor clipped away, no position option fits). */
    @Volatile internal var anchorHidden = false
    val floatOrigin = FloatArray(2)
    val floatShift = NNFloats.Shift()
    var runFloats: List<Pair<NNBox, Int>> = emptyList()
    /** An absolute box met in a run of inline content (NNDocument.isRunAbsolute): the text box it was met in and where
     *  (the length of the text before it); the line there gives its static position (CSS 2.1 §10.3.7, §10.6.4). A text
     *  box: the absolute boxes met in its text and where (their container's items). iOS's twin. */
    var staticText: NNBox? = null
    var staticOffset = 0
    /** Such a box whose containing block is an inline element of that run (NNDocument.inlineContainingBlock): its id.
     *  The box is the only child of a Yoga root of its own (`inlineRoot`), sized to that inline's line fragments once the
     *  text is laid out (`layoutInInline`), not one of its container's Yoga children. iOS's twin. */
    var inlineBlock: Int? = null
    /** An absolute box in a table cell whose containing block is outside the cell (a `relative` row: the stretched-link
     *  row; cells are Yoga roots, which Yoga would take): that box. Laid out in a root of its own too (`layoutInInline`),
     *  against that box's padding box (CSS 2.1 §10.1). iOS's twin. */
    var foreignBlock: NNBox? = null
    /** With `foreignBlock`: an absolute box inside a block of a positioned inline split around it (NNDocument.splitPieces)
     *  is laid out against that inline's fragments in `foreignBlock` (its id; `splitContainingBlock`), not its padding
     *  box. iOS's twin. */
    var foreignSplit: Int? = null
    /** A fieldset's rendered legend (HTML §15.3.13; NNDocument.renderedLegend): not in the fieldset's anonymous content
     *  box, which takes the fieldset's display (block flow, flex, grid), but over its block-start border, in a Yoga root
     *  of its own (`layoutLegend`). iOS's twin. */
    var isLegend = false
    /** A fieldset with a rendered legend: its background and border start `[0]` below the border box's top and the
     *  block-start border is not drawn from `[1]` to `[2]` (the legend's border box), CSS px (NNBoxView.legendCut). */
    var legendCut: FloatArray? = null
        set(v) { if (!(field contentEquals v)) { field = v; mark(MOUNT_PAINT) } }
    /** In a Yoga root of its own (`inlineBlock`, `foreignBlock`, `isLegend`), not one of its container's Yoga children. */
    val ownRoot: Boolean get() = inlineBlock != null || foreignBlock != null || isLegend
    private var inlineRoot = 0L
    private var inInlineRoot = false // its node is the root's child (setItems moves it out)
    var runAbsolutes: List<Pair<NNElement, Int>> = emptyList()
    var floatSpacer: NNBox? = null
    val spacerSize = FloatArray(3)
    internal val documentRef: NNDocument get() = document

    /** The text's lines changed (the floats beside it): measured and laid out again. */
    fun textChanged() {
        textLaidWidth = Float.NaN
        NNYogaNative.markDirty(yoga)
        mark(MOUNT_CONTENT)
    }
    /** Table parts: a row's cells, borders and padding the table replaces. */
    var tablePart = NNTablePart()
    /** Size containment (CSS Containment 2 §3.1, NNContainment SIZE/INLINE_SIZE bits, set by NNDocument.sync for
     *  container, text and grid boxes): the box is sized as if it had no content (SIZE), or none in its width
     *  (INLINE_SIZE). A container's children are then laid out in `contentRoot`, a Yoga root of their own at its content
     *  box, and the box is a measured leaf (the port of iOS's NNBox.sizeContainment). */
    var sizeContainment = 0
        set(v) {
            if (v == field) return
            val toggled = (field == 0) != (v == 0)
            field = v
            if (kind == Kind.CONTAINER && toggled) {
                moveItems()
                if (lineStrut == null) baselineCallback(v != 0) // its content's baseline (containedBaseline)
            }
            NNYogaNative.markDirty(yoga)
        }
    private var contentRoot = 0L
    /** The Yoga node a container's children are in. */
    private val itemParent: Long get() = if (kind == Kind.CONTAINER && sizeContainment != 0) contentRoot else yoga

    /** Size containment came or went: the children move between the box's node and its content root, and the box
     *  becomes (stops being) a measured leaf. */
    private fun moveItems() {
        if (sizeContainment == 0) {
            if (contentRoot != 0L) NNYogaNative.setChildren(contentRoot, LongArray(0), 0)
            NNYogaNative.setMeasured(yoga, measureId, kind.ordinal, false)
        } else {
            NNYogaNative.setChildren(yoga, LongArray(0), 0)
            if (measureId == 0) measureId = NNYogaNative.register(this)
            NNYogaNative.setMeasured(yoga, measureId, kind.ordinal, true)
            if (contentRoot == 0L) contentRoot = NNYogaNative.create(0, kind.ordinal, 0)
        }
        val inFlow = items.filter { it.floatSide == null && !it.ownRoot } // (floats and own roots stay out: setItems)
        val nodes = LongArray(inFlow.size) { inFlow[it].yoga }
        NNYogaNative.setChildren(itemParent, nodes, nodes.size)
    }

    /** Lays a size-contained container's children out in its content box (`height` NaN: as tall as they are); returns
     *  their height. */
    private fun layoutContentRoot(width: Float, height: Float): Float {
        if (contentRoot == 0L) return 0f
        NNYogaNative.copyFlexLayout(yoga, contentRoot) // the container's own flex layout of its children (a block is a column)
        NNYogaNative.set(contentRoot, NNYogaNative.SET_WIDTH, 0, width)
        NNYogaNative.set(contentRoot, NNYogaNative.SET_HEIGHT, 0, height)
        NNYogaNative.calculate(contentRoot, width, height)
        NNYogaNative.layout(contentRoot, scratch)
        return scratch[3]
    }

    // Replaced content.
    /** Images: intrinsic size (CSS px) once known: width/height attributes, an SVG's size, a raster's pixels. */
    var naturalSize: FloatArray? = null
    /** Images: the density of the srcset candidate shown (HTML §4.8.4.3.1): a raster's natural size is its pixels / it. */
    var imageDensity = 1f
    /** Images: an SVG file's natural dimensions when it lacks some of a width, a height and a ratio:
     *  measureContent sizes it by CSS Images 3's default sizing, not by `naturalSize`'s 300 × 150 stand-ins. */
    var partialNatural: dev.nextnative.render.NNNaturalSize? = null
    /** Images: the source, as the view loads it. */
    var imageSource: String? = null
    /** Images: the file's own size once read (NNDocument.imageLoaded's header, or its pixels once its view decoded it:
     *  NNDocument.imageNatural; an SVG's when `svg` is set), for layoutNatural. */
    var rasterSize: FloatArray? = null
    /** Images: an SVG file's elements and styles (drawn by the SVG engine, recolored by filter color functions). */
    var svg: NNSVGFile? = null
    /** Inline `<svg>` and SVG images: the drawing last built (for its size), the inline svg's signature (what its
     *  drawing depends on: NNInlineSVG) and intrinsic size with an unbounded width (CSS px). */
    var vector: NNVector? = null
    var svgSignature: NNInlineSVG.Signature? = null
    /** Once the drawing changes, record one-off revisions directly in the view's display list. */
    var dynamicSVG = false
    /** The url() references of an HTML box's style (filter, clip-path, mask: render/NNSVGBoxEffects), and the size they
     *  were mounted for. */
    var svgRefs: dev.nextnative.render.NNSVGRefKey? = null
    var svgRefsMounted: FloatArray? = null
    var vectorSize: FloatArray? = null
    /** Form controls: the content size (CSS px) NNControl measured. */
    var controlSize: FloatArray? = null

    // Mount state (nn-core): what changed since the last transaction.
    internal var mountFlags = 0
    /** The style and size (px) of the box's last transaction: the before-change style of its transitions (null: never
     *  on screen). */
    internal var mountedStyle: NNComputedStyle? = null
    /** The element it showed then (a virtual list row's box is handed to another element: NNVirtualList.adopt). */
    internal var mountedOwner: NNElement? = null
    internal var mountedW = 0f
    internal var mountedH = 0f
    /** Its running transitions (null: none). */
    internal var transitions: NNBoxTransitions? = null
    /** Its keyframe animations as last sent (NNOverlays waits for a popup's to end). */
    internal var animations: NNAnimationSet? = null
    /** Motion's layout animation drawn over the box (dom/NNLayoutProjection), for main. */
    internal var layoutTrack: NNLayoutTrack? = null
    /** Left the tree: freed after the next transaction (NNDocument.releaseLater). */
    internal var releasing = false
    var isReleased = false
        private set

    /** Main only: the view rendering this box. */
    @JvmField var view: NNBoxView? = null
    /** nn-core: the drag spec main was last given (dom/NNDrag); main writes what a drag draws over the box now, which a
     *  shared element's snapshot reads on nn-core (NNLayoutProjection). */
    internal var dragMounted: NNDragSpec? = null
    @Volatile internal var dragDrawn: NNDragDrawn? = null

    /** A list item's `outside` marker (dom/NNListMarker): its look (NNDocument.syncMarker), placed on the first line's
     *  baseline after each layout (`placeMarker`); `mountedMarker` is what main was last given. */
    internal var marker: NNMarkerDraw? = null
        set(value) {
            if (value == null && field == null) return
            field = value
            placeMarker()
        }
    internal var mountedMarker: NNMarkerDraw? = null

    /** Places the marker with its baseline on the box's first line (or at its content's top plus the marker's ascent
     *  when the box has no line) and hands main a new one when it changed. */
    internal fun placeMarker() {
        val m = marker
        val placed = m?.let { mk ->
            val d = document.density
            mk.placed(firstBaseline()?.let { b -> b * d } ?: (insets[1] * d + mk.ascent), layoutFrame[2] * d)
        }
        val old = mountedMarker
        if (placed == null && old == null || placed != null && placed.same(old)) return
        mountedMarker = placed
        mark(MOUNT_MARKER)
    }

    /** The baseline of the box's first line from its border box's top (CSS px; null: no line), as iOS's NNBox.firstBaseline:
     *  its own text's, else its first in-flow item's that has one. */
    internal fun firstBaseline(): Float? {
        if (kind == Kind.TEXT) {
            val l = laid ?: return null
            if (l.lineGeom.size < 2) return null
            return textTop() + l.lineGeom[1] / document.density
        }
        if (kind != Kind.CONTAINER && kind != Kind.GRID) return null // a grid's first item with one (CSS Align 3 §9.1)
        for (item in items) {
            if (item.isOutOfFlow) continue
            // an inline-block alone on its line: its line box's baseline (its last line's: CSS 2.1 §10.8.1), as iOS
            val b = if (item.lineStrut != null) NNIntrinsic.lineBaseline(item) else item.firstBaseline()
            b?.let { return item.layoutFrame[1] + it }
        }
        return null
    }

    init {
        if (isAnonymous) mark(MOUNT_PAINT)
        // text boxes and form controls (a field's text: controlBaseline; NaN for checkboxes and radios, Yoga's own)
        // and tables (their first row's: NNTable.firstBaseline)
        // and grids (their first row's item's: gridBaseline)
        if (kind == Kind.TEXT || kind == Kind.CONTROL || kind == Kind.TABLE) NNYogaNative.setBaseline(yoga, measureId, kind.ordinal, true)
        if (kind == Kind.GRID) baselineCallback(true)
    }

    /** The baseline callback (flex `align-items: baseline`) of text boxes and inline-blocks alone on their lines
     *  (`baseline`); a container gets a registry id for it. */
    private fun baselineCallback(on: Boolean) {
        if (on && measureId == 0) measureId = NNYogaNative.register(this)
        if (measureId != 0) NNYogaNative.setBaseline(yoga, measureId, kind.ordinal, on)
    }

    /** Yoga's baseline callback, from the border box's top (`width` × `height`, CSS px; `insetX` the horizontal padding
     *  and border, `insetTop` and `insetBottom` the top and bottom ones): a text's first line's baseline (a `<button>`'s
     *  text centered in it, textTop), a form control's text (controlBaseline), and where an inline-block's line box puts
     *  the line's baseline (its last alignment's; a text's last line as laid out now), as iOS's nnBaselineBox. NaN:
     *  Yoga's own (the first child's, or the bottom edge: a checkbox's). */
    override fun baseline(width: Float, height: Float, insetX: Float, insetTop: Float, insetBottom: Float): Float {
        val t = text
        val content = maxOf(width - insetX, 0f)
        if (lineStrut != null) {
            val own = if (kind == Kind.TEXT && t != null) t.laidOutAt(content).lineGeom.let { g -> if (g.size < 5) null else insetTop + g[g.size - 4] / document.density }
                else lineBaseline?.get(0)
            own ?: return Float.NaN
            // its height as last aligned: a measure pass asks before laying it out (0 then: a middle-aligned icon's point off)
            val last = lineBaseline
            if (kind != Kind.TEXT && last != null) return NNIntrinsic.alignPoint(this, last[0], last[1])
            return NNIntrinsic.alignPoint(this, own, height - own)
        }
        controlBaseline(height)?.let { return it }
        // a table: its first row's (NNTable.firstBaseline; a `display: table` flex item), else its bottom edge
        if (kind == Kind.TABLE) return table?.firstBaseline(width, height) ?: height
        if (kind == Kind.CONTAINER) containedBaseline(insetTop, content)?.let { return it } // size-contained
        // a grid: its first row's item's (Grid §10.7; gridBaseline), else its bottom edge
        if (kind == Kind.GRID) return gridBaseline(width, height, insetX, insetTop, insetBottom) ?: height
        if (kind != Kind.TEXT || t == null) return Float.NaN
        val laid = t.laidOutAt(content)
        val g = laid.lineGeom
        if (g.size < 5) return Float.NaN
        // a `<button>`'s text is centered in its content box (textTop)
        val room = if (!isAnonymous && owner?.tag == "button") height - insetTop - insetBottom - laid.height / document.density else 0f
        return insetTop + (if (room > 0) room / 2 else 0f) + g[1] / document.density
    }

    /** A grid's first baseline from its border box's top at border-box size `width` × `height` (Grid §10.7): its first
     *  row's first baseline-aligned item's, else that row's first item's (nn_grid.cpp; the item's own baseline,
     *  NNGridCpp's measure callback). Null: a subgrid engine grid (NNGridLayout: the bottom edge), no items, layout
     *  containment. iOS: NNBox.gridBaseline. */
    private fun gridBaseline(width: Float, height: Float, insetX: Float, insetTop: Float, insetBottom: Float): Float? {
        val s = gridStyle ?: return null
        if ((owner?.style?.containment() ?: 0) and NNContainment.LAYOUT != 0) return null
        val flow = items.filter { !it.isOutOfFlow }
        if (flow.isEmpty() || !NNGridCpp.usesCpp(s, flow)) return null
        val grid = NNGridCpp.timed { NNGridCpp(s, flow, maxOf(0f, width - insetX), true, maxOf(0f, height - insetTop - insetBottom), layout = true, grid = yoga, baseline = true) }
        return grid.firstBaseline?.let { insetTop + it }
    }

    /** A size-contained container keeps its content's first baseline (size containment does not suppress it, CSS
     *  Contain 2 §3.1; WPT contain-size-block-001): its first in-flow item's in its content root, laid out at the box's
     *  content `width` (a `size`-contained box's measure does not lay its content out), below `top`. Null: none (layout
     *  containment: Yoga's bottom edge; no content). iOS: NNBox.containedBaseline. */
    private fun containedBaseline(top: Float, width: Float): Float? {
        if (sizeContainment == 0 || (owner?.style?.containment() ?: 0) and NNContainment.LAYOUT != 0) return null
        var t = top
        // a `size`-contained fieldset's content starts below its rendered legend (NNDocument.legendPadding), laid out
        // here as its layout will (WPT contain-size-fieldset-004)
        val legend = items.firstOrNull { it.isLegend }
        val s = owner?.style
        if (sizeContainment and NNContainment.SIZE != 0 && legend != null && s != null) {
            layoutLegend(legend, width + insets[0] + insets[2])
            val il = legend.readLayout()
            t += document.legendInset(s, il[3], il[7])
        }
        layoutContentRoot(maxOf(width, 0f), Float.NaN)
        return childBaseline(items.filter { !it.isLegend })?.let { t + it }
    }

    /** The first in-flow box's baseline among `boxes` (siblings in one Yoga parent), from the parent's content top, as
     *  laid out now: its own (a baseline callback), else its first child's, else its bottom edge (iOS: nnChildBaseline). */
    private fun childBaseline(boxes: List<NNBox>): Float? {
        for (item in boxes) {
            if (item.isOutOfFlow) continue
            val l = item.readLayout()
            val (y, w, h) = Triple(l[1], l[2], l[3])
            val own = item.baseline(w, h, l[8] + l[12] + l[10] + l[14], l[9] + l[13], l[11] + l[15])
            val b = if (!own.isNaN()) own else item.childBaseline(item.items) ?: h
            return if ((y + b).isFinite()) y + b else null
        }
        return null
    }

    /** Frees the Yoga node (a released box is never used again). */
    fun release() {
        if (isReleased) return
        isReleased = true
        if (measureId != 0) NNYogaNative.unregister(measureId)
        NNYogaNative.free(yoga)
        if (contentRoot != 0L) NNYogaNative.free(contentRoot)
        if (inlineRoot != 0L) NNYogaNative.free(inlineRoot)
        // a box something still points at (a stale stickyParent of a box that outlived it) keeps no other box
        stickyParent = null
        staticParent = null
        staticAfter = null
        // and its items that outlive it (a parked island holder's box) no longer point at it: through it (its view) they
        // kept the page it was on
        for (b in items) if (b.stickyParent === this) b.stickyParent = null
        items = emptyList() // nor it at them (a disposed document's fixed layer kept its boxes' views, their activity)
    }

    internal fun mark(flags: Int) {
        if (mountFlags == 0) document.pendingMount.add(this)
        mountFlags = mountFlags or flags
    }

    /** Applies a computed style: Yoga style and paint (NNYoga.apply + NNBoxView.apply). */
    fun apply(s: NNComputedStyle, place: NNYoga.Placement) {
        NNYoga.apply(s, yoga, place)
        if (s != style || place.flexOrGridItem != paintedFlexOrGridItem || animatesStacking != paintedAnimatesStacking) {
            if (NNTransform.affectsChildren(style) || NNTransform.affectsChildren(s)) markChildGeometry() // perspective, preserve-3d
            style = s
            paintedFlexOrGridItem = place.flexOrGridItem // a flex or grid item's z-index applies (NNPaint)
            paintedAnimatesStacking = animatesStacking
            mark(MOUNT_PAINT or MOUNT_GEOMETRY)
            document.stacking.note(this, s, place.flexOrGridItem)
        }
    }
    private var paintedFlexOrGridItem = false
    private var paintedAnimatesStacking = false
    /** An animation or transition of a property that makes a stacking context is current (Web Animations 1 §5.4.6): the
     *  box is one (NNPaint.isStackingContext) until `stackingUntil` (System.nanoTime; Long.MAX_VALUE: while the style
     *  keeps it). Set by the sync before `apply` (NNDocument.animatedStacking). */
    var animatesStacking = false
    var stackingUntil: Long? = null
    internal val stackingClock = dev.nextnative.dom.NNStackingClock()

    /** The children's matrices read this box's perspective and 3D context (NNTransform.context): recomputed, and their
     *  children's through preserve-3d. */
    private fun markChildGeometry() {
        for (c in items) {
            c.mark(MOUNT_GEOMETRY)
            if (c.style?.let { NNTransform.preserves3D(it) } == true) c.markChildGeometry()
        }
    }

    /** Applies only the paint of a style (table frames, whose Yoga style the table owns). */
    fun applyPaint(s: NNComputedStyle) {
        if (s != style) { style = s; mark(MOUNT_PAINT or MOUNT_GEOMETRY) }
    }

    /** Replaces the child boxes (Yoga children and views, in document order) if they changed. */
    fun setItems(new: List<NNBox>, floatsChanged: Boolean = false) {
        if (!floatsChanged && new.size == items.size && new.indices.all { new[it] === items[it] }) return
        if (kind != Kind.GRID && kind != Kind.TABLE && kind != Kind.TABLE_PART && kind != Kind.TEXT) { // a text's atomics are roots
            // floats are roots too, and absolute boxes whose containing block is an inline (layoutInInline)
            val inFlow = if (new.any { it.floatSide != null || it.ownRoot }) new.filter { it.floatSide == null && !it.ownRoot } else new
            for (b in new) { if (b.floatSide != null || b.ownRoot) NNYogaNative.detach(b.yoga); b.inInlineRoot = false }
            val nodes = LongArray(inFlow.size) { inFlow[it].yoga }
            NNYogaNative.setChildren(itemParent, nodes, nodes.size)
            if (itemParent != yoga) NNYogaNative.markDirty(yoga)
        } else {
            for (b in new) NNYogaNative.detach(b.yoga)
            NNYogaNative.markDirty(yoga)
        }
        for (b in items) if (b.stickyParent === this) b.stickyParent = null // the ones that stay get it back below
        for (b in new) b.stickyParent = this
        items = new
        atomicsWidth = Float.NaN
        mark(MOUNT_CHILDREN)
    }

    /** The box whose items this box is (sticky boxes stay inside it), or the virtual list whose row it is. */
    var stickyParent: NNBox? = null
        internal set
    /** The parent box (`stickyParent`): virtual lists find where they are on the page through it. */
    var parentBox: NNBox?
        get() = stickyParent
        internal set(v) { stickyParent = v }

    /** An inline-level absolute box's line beside the floats where its static position is (dom/NNFloats), in its
     *  container's border box: left and right (null: the container's content box). */
    var staticBand: FloatArray? = null

    /** Stacking (dom/NNStacking): the ancestor this box is mounted in instead of its parent, and its offset there from
     *  its frame in the parent (px); `stackingCandidate`: the box is in the document's list; `offsetRelative`: a relative
     *  box moved by its insets (in the document's `seeds`); `guests`: the boxes a paint host holds. */
    var paintHost: NNBox? = null
    @JvmField val hostOffset = IntArray(2)
    var stackingCandidate = false
    var offsetRelative = false
    val guests = ArrayList<NNBox>(0)

    /** Virtual lists: the built rows' boxes, the view's children (they are laid out apart from Yoga's tree). */
    var rowBoxes: List<NNBox> = emptyList()
        private set

    fun setRowBoxes(new: List<NNBox>) {
        if (new.size == rowBoxes.size && new.indices.all { new[it] === rowBoxes[it] }) return
        rowBoxes = new
        mark(MOUNT_CHILDREN)
    }

    /** overflow-y auto|scroll: the box is a scroll view (an overflow box around a virtual list clips its window). */
    val scrollsVertically: Boolean
        get() = style?.get(NNProp.overflowY)?.keyword.let { it == "auto" || it == "scroll" }

    /** `overflow: hidden` (neither axis auto|scroll): the axes only scripts scroll (1 x, 2 y; CSS Overflow 3 §3.1:
     *  scrollTop/scrollLeft, scrollTo, scrollIntoView, focus()); `clip` does not scroll. render/NNClipView's
     *  scrollX/scrollY; iOS NNBoxView.scriptAxes. */
    val scriptAxes: Int
        get() {
            val s = style ?: return 0
            val x = s[NNProp.overflowX].keyword; val y = s[NNProp.overflowY].keyword
            if (x == "auto" || x == "scroll" || y == "auto" || y == "scroll") return 0
            return (if (x == "hidden") 1 else 0) or (if (y == "hidden") 2 else 0)
        }

    /**
     * CSS 2.1 §10.4's table: a replaced element with a ratio whose width and height are both auto keeps it under its
     * min-/max-height and min-width (px, as content-box sizes); `maxWidth` is what it may take (max-width and the
     * available width, NNYoga's measure). `max-h-12` on a logo narrows it instead of squashing it (WPT css-ui box-sizing-*).
     */
    /** A percentage max-width as a content-box width, from Yoga's at-most measure width `available`: none for a
     *  max-content measure (`available` < 0; CSS Sizing 3 §5.2.1 treats it as none). Yoga already lowered `available`
     *  to the cap (constrainMaxSizeForMode) when the cap is below the block's width less this box's margins, padding
     *  and border; otherwise `available` is that width and the cap is the percentage of the block it implies, the
     *  larger of the two: re-resolving a cap Yoga applied would apply it twice (50 % of 60 px: 15, Chrome 30). iOS's twin. */
    private fun percentMaxWidth(available: Float): Float {
        val s = style ?: return Float.MAX_VALUE
        val cap = s[NNProp.maxWidth] as? NNStyleValue.Percent ?: return Float.MAX_VALUE
        if (available < 0f) return Float.MAX_VALUE
        fun px(p: NNProp) = (s[p].number ?: 0.0).toFloat()
        val pb = px(NNProp.paddingLeft) + px(NNProp.paddingRight) + px(NNProp.borderLeftWidth) + px(NNProp.borderRightWidth)
        val border = s[NNProp.boxSizing].keyword != "content-box"
        return maxOf(available, (cap.value / 100).toFloat() * (available + px(NNProp.marginLeft) + px(NNProp.marginRight) + pb) - (if (border) pb else 0f))
    }

    /** (The node's own limits: a flex base size is measured with them removed, Flexbox §9.2.3: the natural size then, WPT
     *  flex-aspect-ratio-img-row-007; a percentage min-width against `available`'s containing block, WPT
     *  flex-aspect-ratio-img-column-007. iOS's twin.) */
    private fun replacedLimits(w: Float, h: Float, maxWidth: Float, available: Float = -1f): FloatArray {
        val s = style
        if (w <= 0f || h <= 0f || s == null) return floatArrayOf(w, h)
        val border = s[NNProp.boxSizing].keyword != "content-box"
        fun px(p: NNProp) = (s[p].number ?: 0.0).toFloat()
        val iw = if (border) px(NNProp.paddingLeft) + px(NNProp.paddingRight) + px(NNProp.borderLeftWidth) + px(NNProp.borderRightWidth) else 0f
        val ih = if (border) px(NNProp.paddingTop) + px(NNProp.paddingBottom) + px(NNProp.borderTopWidth) + px(NNProp.borderBottomWidth) else 0f
        fun set(which: Int) = NNYogaNative.styleWidth(yoga, which) != 0f // (removed for an unclamped measure)
        var minW = if (set(5)) s[NNProp.minWidth].number?.let { maxOf(0f, it.toFloat() - iw) } ?: 0f else 0f
        val pct = s[NNProp.minWidth] as? NNStyleValue.Percent
        if (pct != null && set(5) && available >= 0f) {
            val pb = px(NNProp.paddingLeft) + px(NNProp.paddingRight) + px(NNProp.borderLeftWidth) + px(NNProp.borderRightWidth)
            minW = maxOf(0f, (pct.value / 100).toFloat() * (available + px(NNProp.marginLeft) + px(NNProp.marginRight) + pb) - iw)
        }
        // a percentage min- or max-height: the px NNDocument resolved it to after a layout (a deferred height, set on the
        // node: WPT intrinsic-percent-replaced-017)
        fun height(p: NNProp, which: Int): Float? {
            s[p].number?.let { return if (set(which + 4)) maxOf(0f, it.toFloat() - ih) else null }
            val v = s[p]
            val pct = v is NNStyleValue.Percent || v is NNStyleValue.Lst && v.items.any { it is NNStyleValue.Percent }
            val point = NNYogaNative.styleWidth(yoga, which)
            // (an atomic inline's: of its line block's content height, `atomicsBlockHeight`, as calculateAtomic resolves it)
            val block = inlineHost?.atomicsBlockHeight ?: Float.NaN
            if (v is NNStyleValue.Percent && point.isNaN() && set(which + 4) && !block.isNaN()) return maxOf(0f, (v.value / 100).toFloat() * block - ih)
            return if (pct && !point.isNaN()) maxOf(0f, point - ih) else null
        }
        val minH = height(NNProp.minHeight, 3) ?: 0f
        // its own px max-width again: a max-content measure (no width from Yoga) kept the natural height under a clamped
        // width (an inline image's line in an inline-block 150 px tall for a 75 × 75 image, WPT box-sizing-replaced-003)
        val ownMax = if (set(6)) s[NNProp.maxWidth].number?.let { maxOf(0f, it.toFloat() - iw) } ?: Float.MAX_VALUE else Float.MAX_VALUE
        val maxW = maxOf(minOf(maxWidth, ownMax), minW)
        val maxH = maxOf(height(NNProp.maxHeight, 4) ?: Float.MAX_VALUE, minH)
        val wOver = w > maxW + 0.001f; val wUnder = w < minW - 0.001f; val hOver = h > maxH + 0.001f; val hUnder = h < minH - 0.001f
        return when {
            wOver && hOver -> if (maxW / w <= maxH / h) floatArrayOf(maxW, maxOf(minH, maxW * h / w)) else floatArrayOf(maxOf(minW, maxH * w / h), maxH)
            wUnder && hUnder -> if (minW / w <= minH / h) floatArrayOf(minOf(maxW, minH * w / h), minH) else floatArrayOf(minW, minOf(maxH, minW * h / w))
            wUnder && hOver -> floatArrayOf(minW, maxH)
            wOver && hUnder -> floatArrayOf(maxW, minH)
            wOver -> floatArrayOf(maxW, maxOf(maxW * h / w, minH))
            wUnder -> floatArrayOf(minW, minOf(minW * h / w, maxH))
            hOver -> floatArrayOf(maxOf(maxH * w / h, minW), maxH)
            hUnder -> floatArrayOf(minOf(minH * w / h, maxW), minH)
            else -> floatArrayOf(w, h)
        }
    }

    /** Content size for Yoga's measure callback: text, image intrinsic size, a hosted view, or the grid's height. */
    override fun measureContent(maxWidth: Float, exact: Boolean, height: Float): Long {
        val unconstrained = maxWidth < 0
        if (sizeContainment != 0) { // as if empty; inline-size: its content at the width it has (none when sized by it)
            // size: `contain-intrinsic-size` stands in for the content's size (CSS Sizing 4 §5; its width under inline-size
            // containment too: the box's width when sized by its content)
            val w = if (exact && !unconstrained) maxWidth else (style?.get(NNProp.containIntrinsicWidth)?.number ?: 0.0).toFloat()
            // an image keeps the aspect ratio of its width and height attributes (WPT contain-size-replaced-007)
            if (kind == Kind.IMAGE) {
                fun attr(k: String) = owner?.props?.get(k)?.let { it.number ?: it.string?.toDoubleOrNull() }
                val aw = attr("width"); val ah = attr("height")
                if (aw != null && ah != null && aw > 0) return NNYogaNative.pack(w, (ah / aw).toFloat() * w)
            }
            if (sizeContainment and NNContainment.SIZE != 0) return NNYogaNative.pack(w, (style?.get(NNProp.containIntrinsicHeight)?.number ?: 0.0).toFloat())
            return NNYogaNative.pack(w, when (kind) {
                Kind.TEXT -> text?.measure(w)?.second ?: 0f
                Kind.GRID -> gridStyle?.let { NNGridLayout(it, items.filter { i -> !i.isOutOfFlow }, w, subgrid = subgridColumns, subgridRows = subgridRows).height } ?: 0f
                // no natural width: the height from its ratio at the width it has
                Kind.IMAGE -> naturalSize?.let { n -> if (n[0] > 0f) n[1] * w / n[0] else 0f } ?: 0f
                else -> layoutContentRoot(w, Float.NaN)
            })
        }
        return when (kind) {
            Kind.TEXT -> {
                if (!exact && !unconstrained) fitContentWithPercentAtomics(maxWidth)?.let { return it }
                if (items.isNotEmpty()) layoutAtomics(if (unconstrained) -1f else maxWidth, exact)
                val t = text ?: return 0L
                val m = t.measure(if (unconstrained) -1f else maxWidth)
                // beside floats, a text narrower than offered (its intrinsic width ignores them) ends up as wide as its
                // container, at least itself and the floats side by side (its formatting context root's spacer): a
                // shrink-to-fit box takes this measure's height, so its lines wrap beside the floats there (iOS's twin)
                var h = m.second
                // a ratio-only inline svg adds nothing to this shrink-to-fit width but fills the lines at the width the box
                // then gets (Chrome): the height is the one at that width, which Yoga keeps when it lays the box out at it
                if (!exact && items.any { it.fillsLine }) {
                    layoutAtomics(m.first, true)
                    h = t.measure(m.first).second
                }
                if (!exact && !unconstrained && t.exclusions.any { !it.isZero } && m.first < maxWidth - 0.01f) {
                    var root = parentBox
                    while (root != null && root.floatSpacer == null) root = root.parentBox
                    h = t.measure(min(maxWidth, max(m.first, root?.floatSpacer?.spacerSize?.get(0) ?: 0f))).second
                }
                NNYogaNative.pack(m.first, h)
            }
            Kind.IMAGE -> {
                // CSS replaced sizing: a definite or capped width scales the natural height (`w-full`, max-width: 100%),
                // a definite height the natural width (`h-6`)
                val n = naturalSize ?: return 0L
                val p = partialNatural
                if (p != null && (p.ratioW == null || p.width != null || p.height != null)) {
                    // an SVG with only a width or a height (CSS Images 3 §5.3.1, the default object size 300 × 150): the
                    // missing side from the ratio, else the default's; a definite width or height leaves the other natural
                    val c = when {
                        !exact && height >= 0 -> p.concrete(null, height, 300f, 150f)
                        exact && !unconstrained -> p.concrete(maxWidth, null, 300f, 150f)
                        else -> p.concrete(null, null, 300f, 150f) // its natural width overflows a narrower box, as a picture's (below)
                    }
                    // without a ratio each axis is clamped alone (WPT box-sizing-012: a width-only SVG under max-height)
                    val z = if (!exact && height < 0 && p.ratioW != null) replacedLimits(c[0], c[1], percentMaxWidth(if (unconstrained) -1f else maxWidth), if (unconstrained) -1f else maxWidth) else c
                    return NNYogaNative.pack(z[0], z[1])
                }
                if (n[0] <= 0 || n[1] <= 0) return NNYogaNative.pack(n[0], n[1])
                if (!exact && height >= 0) return NNYogaNative.pack(n[0] * height / n[1], height)
                if (exact && !unconstrained) return NNYogaNative.pack(maxWidth, n[1] * maxWidth / n[0])
                // An auto width is the natural width, which overflows a narrower box (CSS 2.1 §10.3.2): only the image's
                // own max-/min-width clamp it (§10.4; a 32 × 16 marker image in a 10 px inline-block stays 32 × 16, WPT
                // css-pseudo/marker-content-012), `max-width: 100%` against its containing block. An SVG with only a
                // ratio has no natural width: it takes the width it has (§10.3.2's suggestion).
                val ratioOnly = p != null && p.ratioW != null && p.width == null && p.height == null
                val w = if (ratioOnly && !unconstrained) minOf(n[0], maxWidth) else n[0]
                val z = replacedLimits(w, n[1] * w / n[0], if (ratioOnly) (if (unconstrained) Float.MAX_VALUE else maxWidth) else percentMaxWidth(if (unconstrained) -1f else maxWidth), if (unconstrained) -1f else maxWidth)
                NNYogaNative.pack(z[0], z[1])
            }
            Kind.HOSTED -> owner?.let { el ->
                // a replaced element, as Chrome sizes an svg whose CSS width or height is auto (NNSVG.intrinsicSize)
                // (a percentage width is cyclic in a shrink-to-fit pass: auto, the svg's natural or default width, not the
                // line it would fill, Sizing 3 §5.2.2; WPT svg-intrinsic-size-006). iOS's twin.
                val percent = style?.get(NNProp.width).let { w -> w is NNStyleValue.Percent || w is NNStyleValue.Lst && w.items.any { it is NNStyleValue.Percent } }
                val line = if (unconstrained && inlineHost != null && !lineWidth.isNaN() && !percent) lineWidth else Float.POSITIVE_INFINITY
                val size = NNSVG.intrinsicSize(el, if (unconstrained) line else maxWidth, exact, height, document.rootRem.toFloat())
                fillsLine = line.isFinite() && size[0] == line
                NNYogaNative.pack(size[0], size[1])
            } ?: 0L
            Kind.CONTROL -> controlSize?.let { size ->
                // field-sizing: content (a textarea): its text's height at the width it is offered (NNControl.contentHeight)
                val c = owner?.control?.takeIf { it.growsWithContent(style) }
                NNYogaNative.pack(size[0], c?.contentHeight(style!!, document.fonts, if (unconstrained) size[0] else maxWidth) ?: size[1])
            } ?: 0L
            Kind.WEB -> owner?.web?.measure(if (unconstrained) -1f else maxWidth) ?: 0L
            Kind.NATIVE -> owner?.override?.measure(if (unconstrained) -1f else maxWidth, exact) ?: 0L
            Kind.GRID -> {
                gridLayoutDirty = true
                val s = gridStyle ?: return 0L
                val flow = items.filter { !it.isOutOfFlow }
                NNGridCpp.timed {
                    if (NNGridCpp.usesCpp(s, flow)) {
                        var g = NNGridCpp(s, flow, if (unconstrained) Float.POSITIVE_INFINITY else maxWidth, exact, layout = false, grid = yoga)
                        // fit-content is min(max-content, available) (CSS Sizing 3 §5.3): wider than the space (fr columns at
                        // max-content, as Taffy sizes them), it is laid out in it, its rows from those columns (launch-ui's
                        // auto-rows-fr items: rows from 544 px of columns in 395; NNBox.swift)
                        if (!exact && !unconstrained && g.width > maxWidth + 0.01f) g = NNGridCpp(s, flow, maxWidth, true, layout = false, grid = yoga)
                        NNYogaNative.pack(g.width, g.height)
                    } else {
                        // not given its width (a flex item's base size, a shrink-to-fit box's content): it fits its
                        // content into the space, min(max-content, available) as the C++ engine does (CSS Sizing 3
                        // §5.3), not all of it
                        var g: NNGridLayout? = null
                        if (!exact) {
                            val fit = NNGridLayout(s, flow, Float.POSITIVE_INFINITY, subgrid = subgridColumns, subgridRows = subgridRows)
                            if (unconstrained) g = fit
                            else if (fit.width < maxWidth - 0.01f) g = NNGridLayout(s, flow, fit.width, subgrid = subgridColumns, subgridRows = subgridRows)
                        }
                        if (g == null) g = NNGridLayout(s, flow, if (unconstrained) Float.POSITIVE_INFINITY else maxWidth, subgrid = subgridColumns, subgridRows = subgridRows)
                        NNYogaNative.pack(g.width, g.height)
                    }
                }
            }
            Kind.TABLE -> table?.measure(if (unconstrained) Float.POSITIVE_INFINITY else maxWidth, exact)?.let { NNYogaNative.pack(it[0], it[1]) } ?: 0L
            Kind.VIRTUAL -> owner?.virtual?.size(if (unconstrained) -1f else maxWidth, exact) ?: 0L
            Kind.CONTAINER, Kind.TABLE_PART -> 0L
        }
    }

    private val scratch = FloatArray(16)

    /** Reads the node's computed layout: left, top, width, height, margin ×4, padding ×4, border ×4. */
    fun readLayout(): FloatArray {
        NNYogaNative.layout(yoga, scratch)
        return scratch
    }

    /** Copies the computed layout into frames (recursively); returns the bottom-most extent in this box's coordinate
     *  space (for the scroll content size). `ox`/`oy` offset Yoga roots (grid items inside their area). */
    fun applyLayout(ox: Float = 0f, oy: Float = 0f): Float {
        val l = scratch
        val changed = NNYogaNative.layout(yoga, l, consume = true, checkChildren = reuseLocalLayout)
        // The parent can move clean siblings (including pixel rounding).
        // Keep their local inline layout only at identical dimensions.
        if (reuseLocalLayout) {
            reuseLocalLayout = false
            if (!changed && l[2] == layoutFrame[2] && l[3] == layoutFrame[3] && !appliedBottom.isNaN() &&
                (0 until 4).all { insets[it] == l[8 + it] + l[12 + it] }) {
                place(ox + l[0], oy + l[1], l[2], l[3])
                reusedLayouts++
                return appliedBottom
            }
        }
        for (i in 0 until 4) insets[i] = l[8 + i] + l[12 + i]
        place(ox + l[0], oy + l[1], l[2], l[3])
        val w = layoutFrame[2] // as placed: finite (the extents below reach the scroll content size)
        val h = layoutFrame[3]
        var extentW = 0f // of the items, in this box's coordinates
        var extentH = 0f
        val t = table
        if (kind == Kind.TABLE && t != null) {
            extentH = max(extentH, t.applyLayout(insets[0], insets[1], w - insets[0] - insets[2], h - insets[1] - insets[3]))
        } else if (kind == Kind.GRID && gridStyle != null) {
            val cw = w - insets[0] - insets[2]
            val ch = h - insets[1] - insets[3]
            val flow = items.filter { !it.isOutOfFlow }
            val usesCpp = NNGridCpp.usesCpp(gridStyle!!, flow)
            // Yoga's speculative measure pass (performLayout=false) can overwrite measuredHeight on a clean node when
            // an ancestor hits cachedLayout; only use the unrounded measuredHeight when it tracks the laid-out height.
            val measuredH = if (usesCpp) NNYogaNative.measuredHeight(yoga) else Float.NaN
            val trackHeight = if (usesCpp && kotlin.math.abs(measuredH - h) <= 1f) max(0f, measuredH - insets[1] - insets[3]) else ch
            val canReuse = !gridLayoutDirty && !gridHoldsForeign && lastGridW == cw && lastGridH == ch && lastGridTrackH == trackHeight &&
                lastGridInsets[0] == insets[0] && lastGridInsets[1] == insets[1] && lastGridInsets[2] == insets[2] && lastGridInsets[3] == insets[3] &&
                items.none { (it.kind == Kind.GRID && it.gridLayoutDirty) || NNYogaNative.isDirty(it.yoga) }
            if (canReuse) {
                extentW = lastGridExtentW
                extentH = lastGridExtentH
            } else {
                val foreignBefore = foreignLayouts
                var lines: NNGridLines? = null
                var names: NNGridNames? = null
                if (usesCpp) {
                    // A ratio item can transfer rounding in the row height back to the column width.
                    val grid = NNGridCpp.timed { NNGridCpp(gridStyle!!, flow, cw, true, trackHeight, layout = true, grid = yoga) }
                    val rtl = gridStyle!!.isRTL // columns from the right: each frame (and its area) mirrored in the content box
                    lines = grid.lines; names = grid.names // (rtl: mirrored in absoluteOrigin)
                    for ((i, item) in flow.withIndex()) {
                        val f = grid.rect(i, 0)
                        val area = grid.rect(i, 4)
                        item.gridArea = floatArrayOf(area[2], area[3])
                        if (rtl) { f[0] = cw - f[0] - f[2]; area[0] = cw - area[0] - area[2] }
                        f[0] += insets[0]; f[1] += insets[1]
                        val placed = NNGridCpp.timed { NNGridCpp.place(item, f, area) }
                        extentH = max(extentH, item.overflowBottom(item.applyLayout(placed[0], placed[1])))
                        extentW = max(extentW, gridRight(item, insets[0] + area[0] + area[2])) // (overflowing tracks: tw-safe-alignment)
                    }
                } else {
                    val grid = NNGridCpp.timed { NNGridLayout(gridStyle!!, flow, cw, ch, subgridColumns, subgridRows) }
                    val rtl = gridStyle!!.isRTL // columns from the right: each area mirrored in the content box
                    lines = grid.lines; names = grid.names // (rtl: mirrored in absoluteOrigin)
                    for ((i, item) in flow.withIndex()) {
                        val a = grid.areas[i]
                        item.gridArea = floatArrayOf(a[2], a[3])
                        val ax = if (rtl) cw - a[0] - a[2] else a[0]
                        val placed = NNGridCpp.timed { grid.place(item, ax + insets[0], a[1] + insets[1], a[2], a[3], rtl) }
                        extentH = max(extentH, item.overflowBottom(item.applyLayout(placed[0], placed[1])))
                        extentW = max(extentW, gridRight(item, ax + insets[0] + a[2]))
                    }
                }
                lastGridLines = if (lines != null && names != null) Pair(lines, names) else null
                for (item in items) if (item.isOutOfFlow) {
                    val o = if (item.isLegend) layoutLegend(item, w) else absoluteOrigin(item, w, h, gridStyle!!, lines, names)
                    item.applyLayout(o[0], o[1])
                }
                gridHoldsForeign = foreignLayouts != foreignBefore
                gridLayoutDirty = false
                lastGridW = cw; lastGridH = ch; lastGridTrackH = trackHeight
                for (i in 0 until 4) lastGridInsets[i] = insets[i]
                lastGridExtentW = extentW; lastGridExtentH = extentH
            }
        } else if (kind == Kind.CONTAINER && sizeContainment != 0) {
            // a fieldset's rendered legend in its top border; under `contain: size` its height leaves the legend out, and
            // the content starts below it (NNDocument.legendPadding)
            val legend = items.firstOrNull { it.isLegend }
            var legendExtent = 0f
            var top = insets[1]
            if (legend != null) {
                val o = layoutLegend(legend, w)
                legendExtent = legend.applyLayout(o[0], o[1])
                val s = owner?.style
                if (sizeContainment and NNContainment.SIZE != 0 && s != null) top += document.legendInset(s, legend)
            }
            layoutContentRoot(max(w - insets[0] - insets[2], 0f), max(h - insets[1] - insets[3], 0f))
            for (item in items) {
                val bottom = item.overflowBottom(if (item === legend) legendExtent else if (item.floatSide != null) item.applyLayout(item.floatOrigin[0], item.floatOrigin[1]) else item.applyLayout(insets[0], top))
                extentH = max(extentH, bottom)
                extentW = max(extentW, item.layoutFrame[0] + item.layoutFrame[2])
            }
        } else if (kind == Kind.TEXT) {
            // A pre stays as narrow as its containing block, but its line can extend a parent's scroll range.
            val line = text?.unwrappedRight ?: 0f
            if (line > 0f && line + insets[0] + insets[2] >= w + 1f) extentW = insets[0] + line
            if (items.isNotEmpty()) { // atomic inlines where their placeholders are
                val cw = w - insets[0] - insets[2]
                layoutAtomics(maxOf(cw, 0f), true)
                layoutText()
                val g = laid?.atomicGeom
                val top = textTop()
                for ((i, item) in items.withIndex()) {
                    // on no line (after a line-clamp's last): below the text, where the box's overflow clips it
                    val placed = g != null && i * 2 < g.size && !g[i * 2].isNaN()
                    val x = if (placed) g!![i * 2] / document.density else 0f
                    val y = if (placed) g!![i * 2 + 1] / document.density else (laid?.height ?: 0f) / document.density
                    extentH = max(extentH, item.overflowBottom(item.applyLayout(insets[0] + x, top + y)))
                    extentW = max(extentW, item.layoutFrame[0] + item.layoutFrame[2])
                }
            }
        } else if (kind == Kind.VIRTUAL) { // a virtual list places its rows itself (NNVirtualList.update)
            extentH = insets[1] + (owner?.virtual?.contentHeight ?: 0f)
        } else {
            // block flow: an absolute box with auto `top` and `bottom` sits below the in-flow boxes before it (its static
            // position, CSS 2.1 §10.6.4: a dropdown's `absolute mt-2` under its trigger); Yoga puts it at the content's
            // top. A flex container's absolute children are placed by Yoga as CSS places them (Flexbox §4.1).
            val block = kind == Kind.CONTAINER && owner?.style?.display?.endsWith("flex") != true
            var flowBottom = Float.NaN // the margin edge below the last in-flow box
            for (item in items) {
                var oy = 0f
                var ox = 0f
                val st = if (item.isOutOfFlow) item.positionedStyle else item.owner?.style // (an area's insets are not auto: dom/NNAnchors)
                if (item.ownRoot) {
                    val o = if (item.isLegend) layoutLegend(item, w) else layoutInInline(item, w, h, flowBottom)
                    extentH = max(extentH, item.overflowBottom(item.applyLayout(o[0], o[1])))
                    extentW = max(extentW, item.overflowRight())
                    continue
                }
                if (block && item.floatSide == null && !flowBottom.isNaN() && item.isOutOfFlow && st != null &&
                    st[NNProp.top].keyword == "auto" && st[NNProp.bottom].keyword == "auto") oy = flowBottom - insets[1]
                // an inline-level one starts a line there (CSS 2.1 §10.3.7): beside the floats (the float pass's band),
                // where `text-align` puts a zero-width inline; in rtl its right edge is there
                val cs = owner?.style
                if (block && item.floatSide == null && item.isOutOfFlow && st != null && cs != null && st.inlineLevel &&
                    st[NNProp.left].keyword == "auto" && st[NNProp.right].keyword == "auto") {
                    ox = inlineStartX(item, w, firstLine = flowBottom.isNaN()) - item.readLayout()[0]
                }
                // met in a line of text: where the text before it ends on that line (an inline-level box), or below the
                // line (a block-level one after content; Blink's NGInlineLayoutAlgorithm) at the content's start edge, not
                // the line's `text-align`ed start: Yoga's own x (CSS 2.1 §10.3.7, a block's static position)
                val t = item.staticText
                val at = if (block && t != null && item.isOutOfFlow && item.floatSide == null && st != null) t.staticPoint(item.staticOffset, !st.inlineLevel) else null
                if (t != null && at != null && st != null) {
                    val il = item.readLayout()
                    if (st[NNProp.top].keyword == "auto" && st[NNProp.bottom].keyword == "auto") oy = t.layoutFrame[1] + at[1] + il[5] - il[1]
                    // (in an rtl paragraph its right margin edge, CSS 2.1 §10.3.7: Chrome goes by the paragraph's direction,
                    // whatever the box's own)
                    if (st.inlineLevel && st[NNProp.left].keyword == "auto" && st[NNProp.right].keyword == "auto")
                        ox = t.layoutFrame[0] + at[0] - il[0] + if (at[2] == 1f) -il[6] - il[2] else il[4]
                }
                if (block && item.isInFlow && item.placement?.inlineAlign != null) ox += startShift(item, w)
                if (block && item.isInFlow && item.placement?.autoMarginsStretch == true) ox += autoMarginShift(item, w)
                // a float: placed by the float pass (dom/NNFloats)
                val shift = if (item.isOutOfFlow && item.floatSide == null) autoMargins(item, w, h) else null
                val bottom = item.overflowBottom(if (item.floatSide != null) item.applyLayout(item.floatOrigin[0], item.floatOrigin[1])
                    else item.applyLayout(ox + (shift?.get(0) ?: 0f), oy + (shift?.get(1) ?: 0f)))
                if (item === floatSpacer) continue
                extentH = max(extentH, bottom)
                extentW = max(extentW, item.overflowRight())
                if (block && item.isInFlow) flowBottom = item.flowBottom
            }
        }
        // the scroll content: the items' extent plus the end padding and border, at least the box (only content that
        // overflows makes an overflow box scroll, as on the web; the box's own size plus its insets scrolled by them)
        val ew = max(w, extentW + insets[2])
        val eh = max(h, extentH + insets[3])
        if (ew != contentExtent[0] || eh != contentExtent[1]) {
            contentExtent[0] = ew
            contentExtent[1] = eh
            mark(MOUNT_FRAME)
        }
        // a right-to-left scroll container's scrollable overflow runs leftwards (CSSOM View: scrollLeft 0 at its start,
        // negative towards its end): what its items put past its left padding edge; main shifts its children by it in
        // the horizontal scroll view (render/NNBoxView.scrollOrigin; iOS: NNBoxView.contentLeftOverflow)
        var left = 0f
        val os = if (isAnonymous) null else style
        if (os != null && os.isRTL && os[NNProp.overflowX].keyword.let { it == "auto" || it == "scroll" } &&
            owner?.props?.get("\$nnCarousel") == null) { // (a carousel's offsets are its own: render/NNCarousel)
            for (item in items) left = max(left, insets[0] - item.layoutFrame[0])
        }
        if (left != contentLeft) {
            contentLeft = left
            mark(MOUNT_FRAME)
            for (item in items) item.mark(MOUNT_FRAME)
            for (guest in guests) guest.mark(MOUNT_FRAME) // re-hosted into it (dom/NNStacking): shifted too (NNDocument.emit)
        }
        if (kind == Kind.TEXT && items.isEmpty()) layoutText()
        if (marker != null) placeMarker()
        appliedBottom = max(h, extentH)
        return appliedBottom
    }

    /** Text boxes: lays the atomic inlines out for lines `available` CSS px wide (< 0: unconstrained; CSS 2.1 §10.3.9:
     *  shrink-to-fit, their max-content width up to the available width, their own width when they have one; their
     *  percentages against the line's width and the block's definite height, nn_inline.h) and gives the text their margin
     *  boxes and baselines (NNIntrinsic.inlineBaseline; a replaced element's is its bottom margin edge, a control's its
     *  text's, `controlBaseline`). Their frames are applied at the origin meanwhile (the baselines are read from them);
     *  `applyLayout` places them on their lines. The twin of iOS's NNBox.layoutAtomics. */
    /** A shrink-to-fit measure (at most `maxWidth`) of text whose atomic inlines have percentage widths (full-calendar's
     *  `inline-flex w-full` pill content beside an absolutely positioned spinner): while the box is sized the percentage
     *  is cyclic and computes to auto (CSS Sizing 3 §5.2.1), so its line is the atomics' content widths; laid out at the
     *  width that gives, they resolve against it. null when there is none, or the line does not fit (then: the width).
     *  The twin of NNBox.swift's. */
    private fun fitContentWithPercentAtomics(maxWidth: Float): Long? {
        if (items.isEmpty() || items.none { it.owner?.style?.get(NNProp.width).let { w -> w is NNStyleValue.Percent || w is NNStyleValue.Lst && w.items.any { p -> p is NNStyleValue.Percent } } }) return null
        layoutAtomics(-1f)
        val natural = text?.measure(-1f) ?: return null
        if (natural.first > maxWidth) return null
        return NNYogaNative.pack(natural.first, natural.second)
    }

    /** `definite`: the lines are as wide as `available` (the block's laid-out or fixed width), not at most that wide (a
     *  shrink-to-fit measure), which is what a ratio-only inline svg fills (`lineWidth`). */
    fun layoutAtomics(available: Float, definite: Boolean = false) {
        val t = text ?: return
        if (available == atomicsWidth && definite == atomicsDefinite && items.none { NNYogaNative.isDirty(it.yoga) }) return
        atomicsWidth = available
        atomicsDefinite = definite
        val sizes = FloatArray(items.size * 3)
        val line = if (available < 0) Float.NaN else available
        for ((i, item) in items.withIndex()) {
            item.lineWidth = if (definite && !line.isNaN()) line else 0f
            NNYogaNative.calculateAtomic(item.yoga, line, atomicsBlockHeight) // a percentage height's containing block
            item.lineWidth = Float.NaN
            item.applyLayout()
            val l = item.readLayout()
            val h = l[3]
            // a textarea's baseline on a line is its bottom margin edge, as a replaced box's (CSS 2.1 §10.8.1: Chrome's
            // textarea is an inline-block scroll container, even with `overflow: visible`; its first line is its baseline
            // only in baseline-aligned flex rows: controlBaseline). iOS's twin.
            val replaced = item.kind == Kind.IMAGE || item.kind == Kind.HOSTED || item.isTextArea
            val own = if (replaced) h + l[7] else item.controlBaseline(h) ?: NNIntrinsic.inlineBaseline(item) ?: h
            sizes[i * 3] = l[2] + l[4] + l[6]
            sizes[i * 3 + 1] = h + l[5] + l[7]
            sizes[i * 3 + 2] = own + l[5]
        }
        if (t.setAtomics(sizes)) textLaidWidth = Float.NaN
    }

    /** A form control's baseline from its border box's top, as Chrome's: a field's, a select's or a button's text,
     *  centered in it; a textarea's first line, at the top of its content box (null: a checkbox or a radio, whose
     *  baseline is its border box's bottom, Yoga's own; other boxes). Atomic inlines on their lines and `items-baseline`
     *  rows (`baseline`) align with it. iOS's twin. */
    fun controlBaseline(height: Float): Float? {
        if (!isTextControl) return null
        val s = style ?: owner?.style ?: return null
        if (owner?.tag != "textarea") return (height + 0.71f * s.fontSize.toFloat()) / 2
        return ((s[NNProp.paddingTop].number ?: 0.0) + (s[NNProp.borderTopWidth].number ?: 0.0)).toFloat() +
            dev.nextnative.text.NNInlineContent.strut(s, document.fonts).first
    }
    val isTextArea: Boolean get() = kind == Kind.CONTROL && !isAnonymous && owner?.tag == "textarea"
    private val isTextControl: Boolean
        get() = kind == Kind.CONTROL && owner?.let { NNControl.kind(it) }.let { it != null && it != 0 && it != NNControl.CHECK && it != NNControl.RADIO && !NNControl.isDrawn(it) }

    /** The bottom of what the box shows in its parent's coordinates, given its content's extent: a box that clips or
     *  scrolls (overflow other than visible) keeps its content inside it, so a long table in an `overflow: auto` box
     *  does not make the page scroll. */
    internal fun overflowBottom(contentExtent: Float): Float =
        layoutFrame[1] + if (contentExtent == layoutFrame[3] || isAnonymous || style?.overflowVisible(NNProp.overflowY) == true)
            contentExtent else layoutFrame[3]

    // A clip on the other axis still lets descendants extend the scroll range.
    private fun overflowRight(): Float {
        val width = layoutFrame[2]
        return layoutFrame[0] + if (contentExtent[0] > width &&
            (isAnonymous || style?.overflowVisible(NNProp.overflowX) == true)) max(width, contentExtent[0] - insets[2]) else width
    }

    /** A grid item's right edge for its grid's scroll extent: its frame's, but at its area's edge when it passes that by
     *  less than a device pixel. The item is a Yoga root of its own, its size rounded to the pixel grid apart from its
     *  origin: under a fractional track the last column ends up to half a pixel past the content edge, which is no
     *  overflow (Chrome: scrollWidth == clientWidth) but was a sideways scroll range (tw-safe-alignment-skeptic). */
    private fun gridRight(item: NNBox, area: Float): Float {
        val right = item.layoutFrame[0] + item.layoutFrame[2]
        return if (right > area && right - area < 1f / density) area else right
    }

    /** Sets the frame (parent coordinates, CSS px) without Yoga: table row groups and rows are placed by their table.
     *  A frame a layout bug left NaN or infinite (a Yoga node no box laid out) is placed with those values 0: the mount
     *  would throw on it (pixelFrame's roundToInt). */
    fun place(x: Float, y: Float, w: Float, h: Float) {
        if (!x.isFinite() || !y.isFinite() || !w.isFinite() || !h.isFinite()) { // as iOS's NNBox.place (notFinite)
            if (!reportedNotFinite) {
                reportedNotFinite = true
                android.util.Log.w("next-native", "a box of <${owner?.tag} class=\"${owner?.className}\"> was laid out at ($x, $y, $w, $h) " +
                    "(a layout bug); placed with 0 instead (reported once)")
            }
            return place(if (x.isFinite()) x else 0f, if (y.isFinite()) y else 0f, if (w.isFinite()) w else 0f, if (h.isFinite()) h else 0f)
        }
        val f = layoutFrame
        if (f[0] == x && f[1] == y && f[2] == w && f[3] == h) return
        val resized = f[2] != w || f[3] != h
        f[0] = x; f[1] = y; f[2] = w; f[3] = h
        // a box under a parent's perspective or 3D context: its offset is in its matrix (NNTransform.context)
        mark(MOUNT_FRAME or if (resized || NNTransform.affectsChildren(parentBox?.style)) MOUNT_GEOMETRY else 0)
        if (resized && NNTransform.affectsChildren(style)) markChildGeometry()
        if (resized && (kind == Kind.TEXT)) textLaidWidth = Float.NaN
    }

    /** The extra height of a bottom bar's background below the viewport (fixed boxes, NNPositioning). */
    var bleedBottom = 0f
        set(v) { if (field != v) { field = v; mark(MOUNT_FRAME or MOUNT_GEOMETRY) } }

    private var textLaidWidth = Float.NaN
    /** The text laid out at the content box's width (what main draws). */
    var laid: NNTextLayout.Laid? = null
        private set

    internal fun layoutText() {
        val t = text
        val width = layoutFrame[2] - insets[0] - insets[2]
        if (t == null) { if (laid != null) { laid = null; mark(MOUNT_CONTENT) }; return }
        if (width == textLaidWidth && laid != null) return
        textLaidWidth = width
        laid = t.laidOutAt(max(width, 0f))
        mark(MOUNT_CONTENT)
    }

    /** The static position of an absolute box met at `offset` in this text box's text, in its border box: the end of
     *  the text before it on its line, at the line's top; `block` (a block-level box): the next line's top when that
     *  line has content before it (its x is the container's content start, not this: the caller keeps Yoga's). null
     *  before a layout. iOS's twin. */
    /** An absolute box whose containing block is an inline element of a line of this block (CSS 2.1 §10.1,
     *  `inlineBlock`): laid out as the only child of a Yoga root as large as that inline's padding box
     *  (NNTextLayout.containingBlock; no text: a point at the content's start), which its insets, percentages and auto
     *  margins resolve against; on an axis whose insets are both auto it sits at its static position (where it is met on
     *  its line, as a block's absolute boxes do). Returns the origin `applyLayout` places it at, in this box's
     *  coordinates. iOS's twin. */
    /** The containing block of an inline split around blocks (CSS 2.1 §10.1 4.1 as Blink: from its first fragment's start
     *  and top to its last one's end and bottom): its pieces in order are its parts' line fragments (a part without a
     *  line has none) and its blocks (one fragment each, as Blink's block-in-inline); where Yoga put them (a later
     *  part's text is placed after an absolute box met in an earlier one). null: fewer than two. iOS's twin. */
    private fun splitContainingBlock(id: Int, item: NNBox, alone: Boolean = false): FloatArray? {
        var e = item.owner?.parent
        while (e != null && e.id != id) e = e.parent
        val pieces = e?.split?.pieces ?: return null
        val frags = ArrayList<FloatArray>() // first l, t, r, b, last l, t, r, b, rtl
        for (b in items) {
            val t = b.text
            if (b.isAnonymous && b.kind == Kind.TEXT && t != null && t.inlineBoxes.any { it.element == id }) {
                val l = b.readLayout().copyOf()
                val f = t.containingFragments(id, max(l[2], 0f)) ?: continue
                frags.add(FloatArray(9) { k -> if (k == 8) (if (t.isRtl) 1f else 0f) else f[k] + (if (k % 2 == 0) l[0] else l[1]) })
            } else if (!b.isAnonymous && b.owner != null && pieces.any { it === b.owner }) {
                val l = b.readLayout()
                val r = floatArrayOf(l[0], l[1], l[0] + l[2], l[1] + l[3])
                frags.add(floatArrayOf(r[0], r[1], r[2], r[3], r[0], r[1], r[2], r[3], 0f))
            }
        }
        if (frags.size < (if (alone) 1 else 2)) return null
        val a = frags.first(); val z = frags.last()
        val rtl = a[8] == 1f || z[8] == 1f
        val minX = if (rtl) z[4] else a[0]
        val maxX = if (rtl) a[2] else z[6]
        return floatArrayOf(minX, a[1], max(0f, maxX - minX), max(0f, z[7] - a[1]))
    }

    /** The owner's style with the insets, sizes and margins an anchor placed (dom/NNAnchors): what an absolute box's own
     *  placement reads (its Yoga style has them already: NNDocument.sync). */
    internal val positionedStyle: NNComputedStyle?
        get() { val el = owner ?: return null; val s = el.style ?: return null; return document.anchors.usedStyle(el, s) }

    private fun layoutInInline(item: NNBox, w: Float, h: Float, flowBottom: Float): FloatArray {
        val id = item.inlineBlock
        val s = item.positionedStyle ?: return floatArrayOf(0f, 0f)
        val t = item.staticText
        val tl = t?.text
        val r = if (id != null && t != null && tl != null && t.kind == Kind.TEXT && t.layoutFrame[2] >= 0f)
            tl.containingBlock(id, max(t.layoutFrame[2] - t.insets[0] - t.insets[2], 0f)) else null
        val top0 = if (flowBottom.isNaN()) insets[1] else flowBottom
        // a split inline (NNDocument.splitPieces): from its first part's first fragment to its last part's last one
        val spans = if (r != null && id != null) splitContainingBlock(id, item) else null
        var foreign = if (spans == null && r == null) item.foreignBlock?.let { b -> item.foreignSplit?.let { foreignSplitBlock(b, it, item) } ?: foreignPaddingBox(b, item.placement) } else null
        // a grid container's: the grid area of the box's grid-placement properties (Grid §9.1, for descendants too;
        // lines as absoluteOrigin's; iOS's twin)
        val fb = item.foreignBlock; val grid = fb?.lastGridLines; val gs = fb?.owner?.style
        val pad = foreign
        if (pad != null && item.foreignSplit == null && fb != null && grid != null && gs != null && (gs.display == "grid" || gs.display == "inline-grid")) {
            val bl = fb.readLayout()
            val cx = pad[0] + bl[8]; val cy = pad[1] + bl[9]; val cw = max(0f, pad[2] - bl[8] - bl[10])
            val (c0, c1) = grid.second.lines(s, true)
            val (r0, r1) = grid.second.lines(s, false)
            var (x0, x1) = grid.first.edges(c0, c1, true)
            val (y0, y1) = grid.first.edges(r0, r1, false)
            if (gs.isRTL) { val m0 = x1?.let { cw - it }; x1 = x0?.let { cw - it }; x0 = m0 }
            val minX = x0?.let { cx + it } ?: pad[0]; val maxX = x1?.let { cx + it } ?: (pad[0] + pad[2])
            val minY = y0?.let { cy + it } ?: pad[1]; val maxY = y1?.let { cy + it } ?: (pad[1] + pad[3])
            foreign = floatArrayOf(minX, minY, max(0f, maxX - minX), max(0f, maxY - minY))
        }
        val cb = if (spans != null) spans
            else if (r != null && t != null) floatArrayOf(t.layoutFrame[0] + t.insets[0] + r[0], t.layoutFrame[1] + t.textTop() + r[1], r[2], r[3])
            else foreign ?: floatArrayOf(insets[0], top0, 0f, 0f)
        if (r == null && item.foreignBlock != null) foreignLayouts++
        if (inlineRootOf(item) == 0L) return floatArrayOf(cb[0], cb[1])
        val root = item.inlineRoot
        NNYogaNative.set(root, NNYogaNative.SET_WIDTH, 0, cb[2])
        NNYogaNative.set(root, NNYogaNative.SET_HEIGHT, 0, cb[3])
        var ox = cb[0]; var oy = cb[1]
        val autoY = s[NNProp.top].keyword == "auto" && s[NNProp.bottom].keyword == "auto"
        val autoX = s[NNProp.left].keyword == "auto" && s[NNProp.right].keyword == "auto"
        // both horizontal insets auto: shrink-to-fit from its static position to the containing block's end (CSS 2.1
        // §10.3.7 rule 3; a block container's block-level static x, the right one in rtl), as a left (rtl: right) offset
        // (iOS's twin)
        val fromStatic = r == null && spans == null && foreign != null && autoX && !s.inlineLevel &&
            (owner?.style?.display ?: "") !in setOf("flex", "inline-flex", "grid", "inline-grid")
        val rtlStatic = owner?.style?.isRTL == true
        if (autoX) {
            NNYogaNative.set(item.yoga, NNYogaNative.SET_POSITION, NNYogaNative.EDGE_LEFT, if (fromStatic && !rtlStatic) insets[0] - cb[0] else Float.NaN)
            NNYogaNative.set(item.yoga, NNYogaNative.SET_POSITION, NNYogaNative.EDGE_RIGHT, if (fromStatic && rtlStatic) cb[0] + cb[2] - (w - insets[2]) else Float.NaN)
        }
        NNYogaNative.calculate(root, cb[2], cb[3])
        if (autoX || autoY) {
            val p = staticOrigin(item, w, h, flowBottom)
            val il = item.readLayout()
            if (autoY) oy = p[1] - il[1]
            if (autoX) ox = p[0] - il[0]
        }
        val shift = autoMargins(item, cb[2], cb[3], floatArrayOf(0f, 0f, cb[2], cb[3]))
        return floatArrayOf(ox + (shift?.get(0) ?: 0f), oy + (shift?.get(1) ?: 0f))
    }

    /** The static position (CSS 2.1 §10.3.7, §10.6.4) of an absolute box laid out in a root of its own (`layoutInInline`:
     *  Yoga places the others), as it is laid out: its border box's origin in this box's (`w` × `h`) coordinates. In a
     *  flex container as its sole flex item (Flexbox §4.1: justify-content and align-self, mapped as NNYoga maps them,
     *  the distributed ones as Yoga's fallbacks); in block flow where it is met: after the text before it on its line
     *  (`staticText`; a block-level one below that line), else below the in-flow boxes before it (`flowBottom`), at the
     *  content's start edge (the right one in rtl), an inline-level one where `text-align` puts it. iOS's twin. */
    private fun staticOrigin(item: NNBox, w: Float, h: Float, flowBottom: Float): FloatArray {
        val il = item.readLayout()
        val ml = il[4]; val mt = il[5]
        val iw = il[2] + il[4] + il[6]; val ih = il[3] + il[5] + il[7]
        val left = insets[0]; val top = insets[1]; val right = w - insets[2]; val bottom = h - insets[3]
        val ps = owner?.style
        val rtl = ps?.isRTL == true
        if (ps != null && (ps.display == "flex" || ps.display == "inline-flex")) {
            val dir = ps[NNProp.flexDirection].keyword ?: "row"
            val row = dir.startsWith("row")
            var main = when (NNYoga.flexJustify(ps) ?: "normal") {
                "center", "space-around", "space-evenly" -> 0.5f
                "flex-end", "end" -> 1f
                else -> 0f
            }
            val selfAlign = item.owner?.style?.get(NNProp.alignSelf)?.keyword?.takeIf { it != "auto" }
            var cross = when (NNYoga.unsafe(selfAlign ?: ps[NNProp.alignItems].keyword ?: "normal")) {
                "center" -> 0.5f
                "flex-end", "end", "self-end" -> 1f
                else -> 0f
            }
            if (dir.endsWith("reverse")) main = 1f - main
            if (ps[NNProp.flexWrap].keyword == "wrap-reverse") cross = 1f - cross
            val fx = if (row) main else cross
            val fy = if (row) cross else main
            return floatArrayOf(left + (right - left - iw) * (if (rtl) 1f - fx else fx) + ml, top + (bottom - top - ih) * fy + mt)
        }
        val inline = item.owner?.style?.inlineLevel == true
        val t = item.staticText
        val at = t?.staticPoint(item.staticOffset, !inline)
        val ax = if (t != null && at != null) t.layoutFrame[0] + at[0] else Float.NaN
        val ay = if (t != null && at != null) t.layoutFrame[1] + at[1] else Float.NaN
        val x = if (inline) (if (at != null) (if (at[2] == 1f) ax - iw + ml else ax + ml) else inlineStartX(item, w)) else if (rtl) right - iw + ml else left + ml
        // (a button's content is centred: NNYoga's centersContent)
        val centred = at == null && flowBottom.isNaN() && placement?.centersContent == true
        val y = if (centred) top + (bottom - top - ih) / 2f + mt else (if (at != null) ay else if (!flowBottom.isNaN()) flowBottom else top) + mt
        return floatArrayOf(x, y)
    }

    /** An inline-level absolute box's static x when it starts a line in this block (CSS 2.1 §10.3.7): beside the floats
     *  (the float pass's band), where `text-align` puts a zero-width inline; in rtl its right edge is there. Its border
     *  box's left, in this box's (`w` wide) coordinates. iOS's twin. */
    /** An inline-level box alone on its line (NNYoga.Placement.inlineAlign) wider than the line overflows its end edge,
     *  start-aligned whatever text-align says (CSS Text 3 §7.1; Yoga's alignSelf centres or end-aligns it past the
     *  start): how far it moves there (the Swift twin's startShift). */
    private fun startShift(item: NNBox, w: Float): Float {
        val il = item.readLayout()
        val x = il[0] - il[4]
        val mw = il[2] + il[4] + il[6]
        val left = insets[0]
        val right = w - insets[2]
        if (mw <= right - left + 1f) return 0f
        return if (owner?.style?.isRTL == true) right - (x + mw) else left - x
    }

    /** A stretched `mx-auto` block (NNYoga.Placement.autoMarginsStretch) its max-width keeps narrower than the content
     *  box: where its auto side margins put it, centred for both (CSS 2.1 §10.3.3; Chrome 157: a `max-w-[400px] mx-auto`
     *  block at 150 in a 700 px inline-block; Yoga's stretch leaves it at the start). The Swift twin's autoMarginShift. */
    private fun autoMarginShift(item: NNBox, w: Float): Float {
        val s = item.owner?.style ?: return 0f
        val il = item.readLayout()
        val left = insets[0]
        val free = w - insets[2] - left - il[2]
        val rtl = owner?.style?.isRTL == true
        val start = if (rtl) free else 0f
        // Yoga measures the relative inset in the child's direction, then positions from the parent's start.
        // When those disagree, reverse the offset already in the frame.
        val correction = if (rtl != s.isRTL && s[NNProp.position].keyword == "relative")
            -2 * (il[0] - left - start) else 0f
        if (free <= 0.5f) return correction
        val autoLeft = s[NNProp.marginLeft].keyword == "auto"
        val autoRight = s[NNProp.marginRight].keyword == "auto"
        val marginLeft = if (autoLeft && autoRight) free / 2 else if (autoLeft) free else 0f
        return marginLeft - start + correction
    }

    /** `firstLine`: nothing in flow before it, its line is the block's first, which `text-indent` indents on its start
     *  side (CSS Text 3 §8.1; WPT text-indent-with-absolute-pos-child), unless `hanging` leaves that line alone (WPT
     *  text-indent-abspos-hanging-001). iOS's twin. */
    private fun inlineStartX(item: NNBox, w: Float, firstLine: Boolean = false): Float {
        var band = item.staticBand ?: floatArrayOf(insets[0], w - insets[2])
        val cs = owner?.style
        val rtl = cs?.isRTL == true
        if (firstLine && cs != null && cs[NNProp.textIndentLines].keyword != "hanging") {
            val ti = cs[NNProp.textIndent]
            val sum = (ti as? NNStyleValue.Lst)?.items?.takeIf { it.size == 2 && it[0] is NNStyleValue.Percent && it[1] is NNStyleValue.Num }
            val pct = ((ti as? NNStyleValue.Percent)?.value ?: (sum?.get(0) as? NNStyleValue.Percent)?.value ?: 0.0).toFloat()
            val px = (ti.number ?: (sum?.get(1) as? NNStyleValue.Num)?.value ?: 0.0).toFloat() // CSS px, as the box
            val indent = px + pct * maxOf(0f, w - insets[0] - insets[2]) / 100f
            if (indent != 0f) { band = band.copyOf(); if (rtl) band[1] -= indent else band[0] += indent }
        }
        val f = when (cs?.get(NNProp.textAlign)?.keyword ?: "start") {
            "left" -> 0f
            "right" -> 1f
            "center" -> 0.5f
            "end" -> if (rtl) 0f else 1f
            else -> if (rtl) 1f else 0f
        }
        val point = band[0] + (band[1] - band[0]) * f // its margin edge (border box: after the margin)
        val il = item.readLayout()
        return if (rtl) point - il[6] - il[2] else point + il[4]
    }

    /** A split inline's containing block in `block`, an ancestor box (`foreignSplit`), in this box's coordinates. iOS's twin. */
    private fun foreignSplitBlock(block: NNBox, id: Int, item: NNBox): FloatArray? {
        var x = 0f; var y = 0f
        var b: NNBox? = this
        while (b != null && b !== block) {
            if (b.layoutFrame[2] < 0f) return null
            x += b.layoutFrame[0]; y += b.layoutFrame[1]
            b = b.parentBox
        }
        if (b == null) return null
        val r = block.splitContainingBlock(id, item, alone = true) ?: return null
        return floatArrayOf(r[0] - x, r[1] - y, r[2], r[3])
    }

    /** An ancestor box's padding box in this box's coordinates (its own and the boxes' between laid out), null when it
     *  is not one. iOS's twin. */
    /** `initial`: the item's placement when `block` is the root's box standing for the initial containing block
     *  (NNYoga.Placement.initialBlock): the viewport at the root's origin (at the top of this box's tree when the root
     *  is not above it: a tree laid out apart, an overlay's). */
    private fun foreignPaddingBox(block: NNBox, initial: NNYoga.Placement? = null): FloatArray? {
        var x = 0f; var y = 0f
        var b: NNBox? = this
        while (b != null && b !== block) {
            if (b.layoutFrame[2] < 0f) return null
            x += b.layoutFrame[0]; y += b.layoutFrame[1]
            b = b.parentBox
        }
        if (initial != null && initial.initialBlock && (b == null || block.parentBox == null)) {
            val tx = x + (b?.layoutFrame?.get(0) ?: 0f); val ty = y + (b?.layoutFrame?.get(1) ?: 0f)
            return floatArrayOf(-tx, -ty, initial.viewportWidth.toFloat(), initial.viewportHeight.toFloat())
        }
        if (b == null || block.layoutFrame[2] < 0f) return null
        val s = block.owner?.style
        fun w(p: NNProp) = (s?.get(p)?.number ?: 0.0).toFloat()
        return floatArrayOf(w(NNProp.borderLeftWidth) - x, w(NNProp.borderTopWidth) - y,
            max(block.layoutFrame[2] - w(NNProp.borderLeftWidth) - w(NNProp.borderRightWidth), 0f),
            max(block.layoutFrame[3] - w(NNProp.borderTopWidth) - w(NNProp.borderBottomWidth), 0f))
    }

    /** The rendered legend (`isLegend`): laid out in the fieldset's content width as in block flow (shrink-to-fit, its
     *  margins: auto ones centre it or push it to the end), its border box centred on the block-start border when the
     *  border is the thicker, else at the border edge (HTML §15.3.13; the fieldset's padding starts below it:
     *  NNDocument.resolveLegends). The border and background then start at the legend's middle, the border line
     *  interrupted under it (`legendCut`). iOS's twin. */
    private fun layoutLegend(item: NNBox, w: Float): FloatArray {
        val width = max(0f, w - insets[0] - insets[2])
        val root = inlineRootOf(item)
        if (root == 0L) return floatArrayOf(insets[0], 0f)
        NNYogaNative.set(root, NNYogaNative.SET_WIDTH, 0, width)
        NNYogaNative.set(root, NNYogaNative.SET_DIRECTION, 0, if (owner?.style?.isRTL == true) 2f else 1f) // rtl: on the right
        NNYogaNative.calculate(root, width, Float.NaN)
        val border = (owner?.style?.get(NNProp.borderTopWidth)?.number ?: 0.0).toFloat()
        val il = item.readLayout()
        val height = il[3]
        val x = insets[0] + il[0]
        val top = max(0f, (border - height) / 2)
        legendCut = floatArrayOf(max(0f, top + height / 2 - border / 2), x, x + il[2])
        return floatArrayOf(insets[0], top - il[1])
    }

    /** `item`'s inline root, created and holding its node (0: released). */
    private fun inlineRootOf(item: NNBox): Long {
        if (item.isReleased) return 0L
        if (item.inlineRoot == 0L) item.inlineRoot = NNYogaNative.create(0, Kind.CONTAINER.ordinal, 0)
        if (!item.inInlineRoot) {
            NNYogaNative.detach(item.yoga)
            NNYogaNative.setChildren(item.inlineRoot, longArrayOf(item.yoga), 1)
            item.inInlineRoot = true
        }
        return item.inlineRoot
    }

    fun staticPoint(offset: Int, block: Boolean): FloatArray? {
        val t = text ?: return null
        if (kind != Kind.TEXT || layoutFrame[2] < 0f) return null
        val p = t.staticPoint(offset, max(layoutFrame[2] - insets[0] - insets[2], 0f)) ?: return floatArrayOf(insets[0], textTop(), 0f)
        // [2] = 1: an inline-level box's right edge goes at the point (NNTextLayout.staticPoint: a right-to-left paragraph's)
        return if (block && p[2] > 0.01f) floatArrayOf(insets[0] + p[1], textTop() + p[4], 0f) else floatArrayOf(insets[0] + p[0], textTop() + p[3], p[5])
    }

    /** Text content box top: a `<button>`'s text is centered in it vertically (HTML rendering §15.5.3). */
    val density: Float get() = document.density

    fun textTop(): Float {
        val l = laid ?: return insets[1]
        val contentH = layoutFrame[3] - insets[1] - insets[3]
        if (isAnonymous || owner?.tag != "button") return insets[1]
        val h = l.height / document.density
        return if (h < contentH) insets[1] + (contentH - h) / 2 else insets[1]
    }

    /** Absolutely positioned items of a grid take no grid area: placed by their insets against the padding box. */
    /** Laid out in its container's flow: not absolute or fixed, not `display: none`. */
    val isInFlow: Boolean get() = !isOutOfFlow && (isAnonymous || owner?.style?.display != "none")

    /** The margin edge below this in-flow box in its container's flow, from the last layout: where an absolute or
     *  fixed box after it has its static position in block flow. A box the margins collapse through sits below the
     *  margins above it already: the strut of those adjoining up to it ends `strutBelow` below its top (Chrome: the last
     *  border edge plus the margin strut; WPT margin-collapse-012). */
    val flowBottom: Float
        get() {
            if (collapsesThrough && !isAnonymous && lineStrut == null) return layoutFrame[1] + layoutFrame[3] + strutBelow
            val margin = if (isAnonymous || lineStrut != null) null else collapsedBottom?.value
            return layoutFrame[1] + layoutFrame[3] + (margin ?: readLayout()[7])
        }

    /** A fixed box in the fixed layer: the box it would be laid out in and the in-flow item before it there (its
     *  static position, NNPositioning.placeStatic). */
    var staticParent: NNBox? = null
    var staticAfter: NNBox? = null
    /** A `position: fixed` box placed in the fixed layer (or the top layer); a fixed box placed in a container (its
     *  containing block: a transform or containment, NNDocument.fixedContainers) paints as an absolute one there
     *  (NNStacking.note). */
    var inFixedLayer = false
    /** A root laid out apart from the document (the fixed layer's, the top layer's, a sheet's) that places the floats
     *  in its items itself (NNFloats.Pass.runLayer): the document's float pass leaves them. */
    var floatScope = false

    val isOutOfFlow: Boolean
        get() {
            if (floatSide != null || isLegend) return true // a float: not in the block flow (its margins collapse with nothing)
            if (isAnonymous) return false
            val p = owner?.style?.get(NNProp.position)?.keyword ?: return false
            return p == "absolute" || p == "fixed"
        }

    /** An absolutely positioned box's auto margins (CSS 2.1 §10.3.7, §10.6.4), which Yoga leaves at 0: on an axis with
     *  both insets set, the margins that are `auto` take what the containing block (its padding box: `absoluteBlock`) leaves,
     *  shared equally when both are (horizontally not below 0: the start margin is then 0). `absolute inset-0 m-auto`
     *  centres the box. The shift from where Yoga put it, null without auto margins (iOS's NNBox.autoMargins). */
    /** `block`: the containing block's padding box (x, y, width, height) when it is not this box's (an inline's,
     *  `layoutInInline`). */
    /** An absolute item's containing block's padding box in this box's coordinates when this box is not it (CSS 2.1 §10.1:
     *  a positioned, transformed or contained ancestor's; the initial containing block, the viewport, when there is none):
     *  its insets and auto margins resolve against it, not this box (WPT fit-content-block-size-abspos: `top: 50%` and
     *  `margin: auto` of a box under a 0-tall body). null: this box's own (iOS's NNBox.absoluteBlock). */
    private fun absoluteBlock(item: NNBox): FloatArray? {
        val place = item.placement ?: return null
        if (item.owner?.style?.get(NNProp.position)?.keyword != "absolute") return null
        if (formsContainingBlock) return null
        val r = absoluteChildrenBlock()
        if (place.initialBlock) { r[2] = place.viewportWidth.toFloat(); r[3] = place.viewportHeight.toFloat() }
        return r
    }

    private fun autoMargins(item: NNBox, w: Float, h: Float, block: FloatArray? = null): FloatArray? {
        val s = item.owner?.style ?: return null
        val auto = NNStyleValue.Keyword("auto")
        val horizontal = s[NNProp.marginLeft] == auto || s[NNProp.marginRight] == auto
        val vertical = s[NNProp.marginTop] == auto || s[NNProp.marginBottom] == auto
        if (!horizontal && !vertical) return null
        val cb = block ?: absoluteBlock(item)
        val l = if (cb == null) readLayout() else null
        val padX = cb?.get(0) ?: l!![12]; val padY = cb?.get(1) ?: l!![13]
        val padW = cb?.get(2) ?: (w - l!![12] - l[14]); val padH = cb?.get(3) ?: (h - l!![13] - l[15])
        fun px(v: NNStyleValue, basis: Float): Float? = when (v) {
            is NNStyleValue.Num -> v.value.toFloat()
            is NNStyleValue.Percent -> v.value.toFloat() / 100 * basis
            else -> null
        }
        val il = item.readLayout()
        fun axis(start: NNProp, end: NNProp, ms: NNProp, me: NNProp, length: Float, box: Float, placed: Float, origin: Float, clamp: Boolean): Float {
            val a = px(s[start], length) ?: return 0f
            val z = px(s[end], length) ?: return 0f
            val autoStart = s[ms] == auto
            val autoEnd = s[me] == auto
            if (!autoStart && !autoEnd) return 0f
            val fixed = (if (autoStart) 0f else px(s[ms], padW) ?: 0f) + (if (autoEnd) 0f else px(s[me], padW) ?: 0f)
            val free = length - a - z - box - fixed
            val margin = if (autoStart && autoEnd) (if (clamp) max(free / 2, 0f) else free / 2) else if (autoStart) free else px(s[ms], padW) ?: 0f
            return origin + a + margin - placed
        }
        return floatArrayOf(if (horizontal) axis(NNProp.left, NNProp.right, NNProp.marginLeft, NNProp.marginRight, padW, il[2], il[0], padX, true) else 0f,
            if (vertical) axis(NNProp.top, NNProp.bottom, NNProp.marginTop, NNProp.marginBottom, padH, il[3], il[1], padY, false) else 0f)
    }

    /** An absolutely positioned child of a grid container (Grid §9.1, §10.2): its containing block is the grid area its
     *  lines give (`lines`, either engine's; a side that is auto is the padding edge; an rtl grid: the padding box); percentages and both insets set (`inset-0`, `top-0 bottom-0`) size it against that area; on an axis with
     *  both insets auto it sits at its static position, aligned in that area as the area's sole item by `justify-self` /
     *  `align-self` (start, center, end; auto margins are 0 there, CSS 2.1 §10.3.7: Chrome; WPT positioned-grid-items-024).
     *  Its margins are outside its border box.
     *  A grid that is not its containing block (static, no transform or containment): its lines do not apply (§9.1);
     *  its insets resolve against the containing block's padding box (the nearest positioned ancestor's) and its static
     *  position is aligned in the grid's content box (§9.2; Chrome). */
    private fun absoluteOrigin(item: NNBox, w: Float, h: Float, gs: NNComputedStyle, lines: NNGridLines?, names: NNGridNames?): FloatArray {
        val l = readLayout()
        val padX = l[12]
        val padY = l[13]
        val padW = w - l[12] - l[14]
        val padH = h - l[13] - l[15]
        val contentX = l[8] + l[12]
        val contentY = l[9] + l[13]
        val contentW = max(0f, w - contentX - l[10] - l[14])
        val contentH = max(0f, h - contentY - l[11] - l[15])
        val s = if (item.isAnonymous) null else item.positionedStyle
        val isBlock = formsContainingBlock
        var cbX = padX; var cbY = padY; var cbW = padW; var cbH = padH
        if (!isBlock) { val c = containingBlockPaddingBox(); cbX = c[0]; cbY = c[1]; cbW = c[2]; cbH = c[3] }
        if (isBlock && lines != null && names != null && s != null) {
            val (c0, c1) = names.lines(s, true)
            val (r0, r1) = names.lines(s, false)
            var (x0, x1) = lines.edges(c0, c1, true)
            val (y0, y1) = lines.edges(r0, r1, false)
            // an rtl grid's columns run from the right: its lines mirrored in the content box (iOS's twin)
            if (gs.isRTL) { val m0 = x1?.let { contentW - it }; x1 = x0?.let { contentW - it }; x0 = m0 }
            val minX = x0?.let { contentX + it } ?: padX; val maxX = x1?.let { contentX + it } ?: (padX + padW)
            val minY = y0?.let { contentY + it } ?: padY; val maxY = y1?.let { contentY + it } ?: (padY + padH)
            cbX = minX; cbY = minY; cbW = max(0f, maxX - minX); cbH = max(0f, maxY - minY)
        }
        val areaX = if (isBlock) cbX else contentX
        val areaY = if (isBlock) cbY else contentY
        val areaW = if (isBlock) cbW else contentW
        val areaH = if (isBlock) cbH else contentH
        fun px(v: NNStyleValue?, basis: Float): Float? = when (v) {
            is NNStyleValue.Num -> v.value.toFloat()
            is NNStyleValue.Percent -> v.value.toFloat() / 100 * basis
            else -> null
        }
        val left = px(s?.get(NNProp.left), cbW)
        val right = px(s?.get(NNProp.right), cbW)
        val top = px(s?.get(NNProp.top), cbH)
        val bottom = px(s?.get(NNProp.bottom), cbH)
        val pw = s?.get(NNProp.width) is NNStyleValue.Percent
        val ph = s?.get(NNProp.height) is NNStyleValue.Percent
        val stretchX = left != null && right != null && s?.get(NNProp.width)?.number == null && !pw
        val stretchY = top != null && bottom != null && s?.get(NNProp.height)?.number == null && !ph
        val ownerW = if (stretchX) cbW - left!! - right!! else if (pw) cbW else Float.NaN
        val ownerH = if (stretchY) cbH - top!! - bottom!! else if (ph) cbH else Float.NaN
        NNYogaNative.calculate(item.yoga, ownerW, ownerH)
        val il = item.readLayout()
        val iw = il[2]
        val ih = il[3]
        val ml = il[4]; val mt = il[5]; val mr = il[6]; val mb = il[7] // auto: 0
        /** The static position on one axis: the margin box aligned in the area. */
        fun aligned(start: Float, length: Float, size: Float, m0: Float, m1: Float, keyword: String, rtl: Boolean): Float {
            var at = when (keyword) {
                "center" -> 0.5f
                "end", "flex-end", "self-end", "last baseline" -> 1f
                "right" -> 1f // (physical: the area's x runs left to right in an rtl grid too; CSS Box Alignment 3 §4.1)
                "left" -> 0f
                else -> 0f
            }
            if (rtl && keyword != "left" && keyword != "right") at = 1 - at
            return start + m0 + (length - size - m0 - m1) * at
        }
        val justify = NNYoga.unsafe(s?.get(NNProp.justifySelf)?.keyword?.takeIf { it != "auto" } ?: gs[NNProp.justifyItems].keyword ?: "normal")
        val align = NNYoga.unsafe(s?.get(NNProp.alignSelf)?.keyword?.takeIf { it != "auto" } ?: gs[NNProp.alignItems].keyword ?: "normal")
        val x = left?.let { cbX + it + ml } ?: right?.let { cbX + cbW - it - mr - iw }
            ?: aligned(areaX, areaW, iw, ml, mr, justify, gs.isRTL)
        val y = top?.let { cbY + it + mt } ?: bottom?.let { cbY + cbH - it - mb - ih }
            ?: aligned(areaY, areaH, ih, mt, mb, align, false)
        return floatArrayOf(x - il[0], y - il[1])
    }

    /** The padding box of this box's nearest ancestor that is the containing block of absolute descendants (positioned,
     *  transformed, contained: NNStacking.isContainingBlock; `fixed`: of fixed ones, transformed or contained), else
     *  the root's, in this box's coordinates (the ancestors are placed before their items): x, y, width, height. */
    /** The padding box of the containing block of this box's absolute children, in this box's coordinates: its own when
     *  it is one (positioned, transformed, contained), else its nearest such ancestor's (`containingBlockPaddingBox`). */
    internal fun absoluteChildrenBlock(): FloatArray {
        if (formsContainingBlock) {
            val b = readLayout()
            return floatArrayOf(b[12], b[13], max(0f, layoutFrame[2] - b[12] - b[14]), max(0f, layoutFrame[3] - b[13] - b[15]))
        }
        return containingBlockPaddingBox()
    }

    /** The box is the containing block of its absolute descendants (NNStacking.isContainingBlock); the document's root not
     *  by a filter or `will-change: filter` (Filter Effects 1 §5: Yoga's mapping, `transformsBlock(s, root = true)`; Chrome). */
    internal val formsContainingBlock: Boolean
        get() = !isAnonymous && owner?.style?.let { NNStacking.isContainingBlock(it, placement?.isRoot == true) } == true

    internal fun containingBlockPaddingBox(fixed: Boolean = false): FloatArray {
        var box = this
        var ox = 0f
        var oy = 0f
        while (true) {
            val p = box.parentBox ?: break
            ox += box.layoutFrame[0]; oy += box.layoutFrame[1]
            box = p
            if (if (fixed) !p.isAnonymous && p.owner?.style?.let { NNStacking.containsFixed(it) } == true
                else p.formsContainingBlock) break
        }
        val b = box.readLayout()
        val f = box.layoutFrame
        // the document's static root: the initial containing block, the viewport's height (CSS 2.1 §10.1; Yoga's STEP 11)
        val document = NNGridCpp.document?.get()
        val initial = !fixed && document != null && document.env.height > 0 && box === document.root?.box && !box.formsContainingBlock
        return floatArrayOf(b[12] - ox, b[13] - oy, max(0f, f[2] - b[12] - b[14]),
            if (initial) document!!.env.height.toFloat() else max(0f, f[3] - b[13] - b[15]))
    }

    // MARK: mount ops

    /** The layout-dependent drawing data: the transform matrix and the background images at the current size (px). */
    fun geometry(density: Float): Pair<FloatArray?, NNBackgroundDraw?> {
        val s = style ?: return Pair(null, null)
        val w = (layoutFrame[2] * density)
        val h = ((layoutFrame[3] + bleedBottom) * density)
        val matrix = NNTransform.matrix(s, w, layoutFrame[3] * density, density, context = NNTransform.context(this),
            reference = NNTransform.reference(s, this))
        // the canvas's background images (CSS Backgrounds 3 §2.11.2): the root box paints them over the whole canvas,
        // positioned against itself, with the root's or the body's background properties; that element's box paints none
        val canvasSource = if (placement?.isRoot == true || paintsCanvas) document.canvasBackground() else null
        var images = if (canvasSource != null && placement?.isRoot == true) {
            val src = canvasSource.style ?: s
            val merged = s.copy().also { m -> for (p in NNBackgroundDraw.CANVAS_PROPS) m[p] = src[p] }
            val cw = maxOf(document.contentWidth, document.env.width.toFloat())
            val ch = maxOf(document.contentHeight, document.env.height.toFloat())
            NNBackgroundDraw.of(merged, w, h, density, { document.backgroundImage(this, it) },
                canvas = floatArrayOf(-layoutFrame[0], -layoutFrame[1], cw - layoutFrame[0], ch - layoutFrame[1]),
                viewport = if (NNBackgroundDraw.anyFixed(merged)) floatArrayOf(document.env.width.toFloat(), document.env.height.toFloat()) else null) { src2, pw, ph ->
                document.backgroundSvg(src2, pw, ph, density)
            }
        } else if (canvasSource != null && canvasSource === owner) null
        else if (s[NNProp.backgroundImage] is NNStyleValue.Lst) {
            NNBackgroundDraw.of(s, w, h, density, { document.backgroundImage(this, it) },
                viewport = if (NNBackgroundDraw.anyFixed(s) && !NNBackgroundDraw.transformed(owner)) floatArrayOf(document.env.width.toFloat(), document.env.height.toFloat())
                    else null) { src, pw, ph -> document.backgroundSvg(src, pw, ph, density) }
        } else null
        if (s[NNProp.borderImageSource] is NNStyleValue.Lst) { // the border image travels with the background layers
            dev.nextnative.render.NNBorderImage.of(s, w, layoutFrame[3] * density, density, { document.backgroundImage(this, it) }) { src, pw, ph ->
                document.backgroundSvg(src, pw, ph, density)
            }?.let { images = NNBackgroundDraw(images?.layers ?: emptyList(), it, images?.canvas == true) }
        }
        if (placement?.isRoot == true && document.rootClipsCanvas) { // the canvas colour inside the root's clip-path
            val c = document.propagatedCanvasColor?.takeIf { it.a > 0 } ?: document.defaultCanvas
            images = NNBackgroundDraw(images?.layers ?: emptyList(), images?.borderImage, images?.canvas == true, NNColors.argb(c) or (0xFF shl 24))
        }
        return Pair(matrix, images)
    }

    /** The `mask-image` layers at the current size (px), as the background's (NNLayerProps.MASK). */
    fun maskGeometry(density: Float): NNBackgroundDraw? {
        val s = style ?: return null
        if (s[NNProp.maskImage] !is NNStyleValue.Lst) return null
        // a layer's `url(#m)`: an SVG <mask> of the document, its coverage over the border box (NNDocument.maskLayer)
        val w = layoutFrame[2]; val h = layoutFrame[3]
        return NNBackgroundDraw.of(s, w * density, h * density, density, {
            if (it.startsWith("#")) dev.nextnative.render.NNBackgroundSource(it, dev.nextnative.render.NNNaturalSize(w, h), null)
            else document.backgroundImage(this, it)
        }, dev.nextnative.render.NNLayerProps.MASK) { src, pw, ph ->
            if (src.source.startsWith("#")) document.maskLayer(src.source.substring(1), pw, ph, w, h) else document.backgroundSvg(src, pw, ph, density)
        }
    }

    /** Whether an element below `e` (inline content) has `visibility: visible` (NNPaint.showsRuns). */
    private fun hasVisibleInline(e: NNElement): Boolean =
        e.children.any { !it.isText && (it.style?.get(NNProp.visibility)?.keyword == "visible" || hasVisibleInline(it)) }

    // A tighter clip keeps its child mounted here. If the clip paints nothing else,
    // draw the pair at the child's negative level (iOS singleClippedChild). Resolve after
    // stacking, since a redundant clip can lose its child to the outer stacking context.
    private fun clippedChildZ(s: NNComputedStyle): Float? {
        if (kind != Kind.CONTAINER || items.size != 1 || placement?.isRoot == true ||
            s[NNProp.overflowX].keyword != "clip" || s[NNProp.overflowY].keyword != "clip" || guests.isNotEmpty()) return null
        val child = items[0]
        val st = child.style ?: return null
        if (child.paintHost != null || st[NNProp.position].keyword == "fixed" ||
            st[NNProp.position].keyword == "absolute" && !NNStacking.isContainingBlock(s)) return null
        return NNPaint.zOrder(st, child.placement?.flexOrGridItem == true, child.animatesStacking).takeIf { it < 0f }
    }

    /** The paint record of the applied style. */
    fun paint(): NNPaint = style?.let { s ->
        NNPaint.from(s, placement?.isRoot == true || paintsCanvas, placement?.flexOrGridItem == true, inlineAlpha, isolatesBlending, animatesStacking,
            onCanvas = paintsCanvas && document.canvasBackground() === owner, clippedChildZ = clippedChildZ(s))
            .also { p ->
                if (tablePart.borders != null) { p.dashScale = 2f; p.squareBorders = true } // a collapsed border's half (iOS's NNBoxView.layoutBorders)
                if (!p.visible && kind == Kind.CONTAINER && !clampDiscarded && owner?.children?.any { !it.isText } == true) p.ownHidden = true
                // a hidden text box whose inline content has a `visibility: visible` element shows that run (CSS 2.1 §11.2)
                if (!p.visible && kind == Kind.TEXT && !clampDiscarded && owner?.let(::hasVisibleInline) == true) { p.ownHidden = true; p.showsRuns = true }
                if (inFixedLayer && parentBox === document.positioning.topRoot) owner?.let { p.modalDepth = document.overlays.modalDepth(it) }
                if (!isAnonymous) p.carousel = dev.nextnative.render.NNCarouselSpec.of(owner?.props?.get("\$nnCarousel")?.obj)
                if (!isAnonymous) owner?.let { o -> o.platformLook?.let { p.look = dev.nextnative.render.NNLookSpec.of(o, it, document) } }
                if (p.scroll and 3 != 0 || placement?.isRoot == true) p.snap = dev.nextnative.render.NNSnapSpec.of(s) // the root's: the page's
                if (!isAnonymous) p.snapArea = dev.nextnative.render.NNSnapArea.of(s)
            }
    } ?: NNPaint.NONE

    /** A box inside it blends (`mix-blend-mode`) with no stacking context between them (NNDocument: isolation groups). */
    var blendsInside = false
    /** A stacking context with a box blending inside it: an isolated group (NNPaint.isolatesBlending). */
    var isolatesBlending = false
        set(v) { if (field != v) { field = v; mark(MOUNT_PAINT) } }

    /** An atomic inline's: the opacity of the inline elements around it on its line (an inline box has no view of its
     *  own; CSS applies its opacity to all its content: a `content-header-link` anchor at opacity 0 hides its icon),
     *  multiplied into its own (iOS's NNBoxView.inlineAlpha). */
    var inlineAlpha = 1f
    /** The part of each split inline among `runNodes` (NNDocument.splitPieces), in order. */
    internal var runParts: List<Int> = emptyList()
        set(v) { if (field != v) { field = v; mark(MOUNT_PAINT) } }

    /** A <body> whose background is the canvas's (NNDocument.paintsCanvas): its negative z-index children paint above
     *  its painting, as the root's. */
    var paintsCanvas = false
        set(v) { if (field != v) { field = v; mark(MOUNT_PAINT) } }

    /** Frame in px relative to the parent view: left, top, right, bottom (edges rounded separately, so adjacent boxes
     *  share their edge pixels). */
    fun pixelFrame(density: Float): IntArray {
        val f = layoutFrame
        val l = (f[0] * density).roundToInt()
        val t = (f[1] * density).roundToInt()
        return intArrayOf(l, t, ((f[0] + f[2]) * density).roundToInt(), ((f[1] + f[3] + bleedBottom) * density).roundToInt())
    }

    override fun toString(): String = "NNBox($kind ${owner ?: ""}${if (isAnonymous) " anonymous" else ""})"

    companion object {
        /** Absolute boxes laid out against a `foreignBlock` so far: a table cell whose placement lays one out is not
         *  skipped when its size stays (NNTablePart.holdsForeign). */
        var foreignLayouts = 0
        const val MOUNT_PAINT = 1
        const val MOUNT_FRAME = 2
        const val MOUNT_CHILDREN = 4
        const val MOUNT_CONTENT = 8
        const val MOUNT_GEOMETRY = 16
        /** The outside list marker (`marker`) changed or moved. */
        const val MOUNT_MARKER = 32
        /** Its layout animation track (`layoutTrack`) changed. */
        const val MOUNT_LAYOUT_TRACK = 64
        /** Its element's `$drag` / `$mv` changed (dom/NNDrag). */
        const val MOUNT_DRAG = 128
        /** A frame that was not finite was placed (place): logged once. */
        private var reportedNotFinite = false
    }
}

/** The columns a subgrid lays its items out on: the widths of the parent's columns it spans (its padding and border
 *  taken off the edge ones) and the parent's column gap. */
data class NNSubgridTracks(val sizes: List<Float>, val gap: Float)

// The JNI half of Yoga (runtime/jni/nn_yoga.cpp): node handles are `Long` pointers, styles go down packed in one float
// array per node (NNYoga.apply), layouts come back 16 floats at a time, and measure callbacks come up through
// [measure] to the box registered under the node's id. nn-core only.

package dev.nextnative.layout

object NNYogaNative {
    /** Something Yoga can measure: text, an image, a hosted view, a grid, a table (width and height in dp). */
    interface Measured {
        /** `maxWidth` < 0: unconstrained. `exact`: the box is `maxWidth` wide. `height` ≥ 0: the box's definite height. */
        fun measureContent(maxWidth: Float, exact: Boolean, height: Float): Long
        /** The baseline from the border box's top for a flex container's baseline alignment (`setBaseline`); NaN:
         *  Yoga's own. `insetX`: the horizontal padding + border, `insetTop` and `insetBottom` the top and bottom ones
         *  (CSS px). */
        fun baseline(width: Float, height: Float, insetX: Float, insetTop: Float, insetBottom: Float): Float = Float.NaN
        /** Yoga's exact height is not a definite one for it (NNYoga.Placement.indefiniteStretch): measured without it. */
        val ignoresStretchedHeight: Boolean get() = false
    }

    private var slots = arrayOfNulls<Measured>(256)
    private val free = ArrayList<Int>()
    private var next = 1

    @Volatile private var loaded = false
    val isLoaded: Boolean get() = loaded

    /** Loads libnn.so and configures Yoga for `scale` device pixels per dp (pixel-grid rounding). Idempotent. */
    @Synchronized
    fun load(scale: Float) {
        if (loaded) return
        System.loadLibrary("nn")
        init(scale)
        loaded = true
        dev.nextnative.dom.NNGridCpp.applyModes() // the C++ grid's modes, if the activity set them before the library loaded
    }

    /** The display's density changed while the app runs: Yoga rounds to the new pixel grid (every node: one config).
     *  nn-core, before the documents lay out again. */
    @Synchronized
    fun setScale(scale: Float) { if (loaded) init(scale) }

    /** A registry slot for a measured node's box (ids are what the native context carries). */
    fun register(m: Measured): Int {
        val id = if (free.isNotEmpty()) free.removeAt(free.size - 1) else next++
        if (id >= slots.size) slots = slots.copyOf(slots.size * 2)
        slots[id] = m
        return id
    }

    fun unregister(id: Int) {
        if (id <= 0 || id >= slots.size || slots[id] == null) return
        slots[id] = null
        free.add(id)
    }

    /** Packs a measured size (dp) for the native callback. */
    fun pack(width: Float, height: Float): Long =
        (java.lang.Float.floatToRawIntBits(width).toLong() shl 32) or (java.lang.Float.floatToRawIntBits(height).toLong() and 0xffffffffL)

    @JvmStatic
    fun measure(id: Int, maxWidth: Float, exact: Boolean, height: Float): Long {
        val m = if (id in 1 until slots.size) slots[id] else null
        return m?.measureContent(maxWidth, exact, if (m.ignoresStretchedHeight) -1f else height) ?: 0L
    }

    @JvmStatic
    fun baseline(id: Int, width: Float, height: Float, insetX: Float, insetTop: Float, insetBottom: Float): Float {
        val m = if (id in 1 until slots.size) slots[id] else null
        return m?.baseline(width, height, insetX, insetTop, insetBottom) ?: Float.NaN
    }

    @JvmStatic external fun init(scale: Float)
    /** Turns the baseline callback (`baseline`, the box registered as `id`) on or off for a node of box kind `kind`. */
    @JvmStatic external fun setBaseline(node: Long, id: Int, kind: Int, on: Boolean)
    /** flags: 1 measured leaf, 2 text node, 4 anonymous block. `kind` is the NNBox.Kind ordinal. */
    @JvmStatic external fun create(id: Int, kind: Int, flags: Int): Long
    @JvmStatic external fun free(node: Long)
    @JvmStatic external fun apply(node: Long, packed: FloatArray)
    @JvmStatic external fun setChildren(node: Long, children: LongArray, count: Int)
    @JvmStatic external fun detach(node: Long)
    @JvmStatic external fun markDirty(node: Long)
    /** Size containment (NNBox.sizeContainment): a container becomes a measured leaf (`id` registered) or stops being one. */
    @JvmStatic external fun setMeasured(node: Long, id: Int, kind: Int, on: Boolean)
    /** A size-contained container's content root takes the container's flex layout of its children. */
    @JvmStatic external fun copyFlexLayout(from: Long, to: Long)
    /** NaN = undefined. */
    @JvmStatic external fun calculate(node: Long, width: Float, height: Float)
    /** An atomic inline's layout (nn_inline.h): shrink-to-fit on lines `lineWidth` wide, its percentages against them and
     *  `blockHeight` (NaN: unbounded, auto). */
    @JvmStatic external fun calculateAtomic(node: Long, lineWidth: Float, blockHeight: Float)
    /** left, top, width, height, margin ×4, padding ×4, border ×4 (left, top, right, bottom). */
    /** Only applying frames consumes Yoga's new-layout bit. With checkChildren,
     *  return whether any child subtree has new frames. */
    @JvmStatic external fun layout(node: Long, out: FloatArray, consume: Boolean = false, checkChildren: Boolean = false): Boolean
    /** Whether a laid-out flex item is on the line its container's first baseline comes from: the first, the last
     *  under wrap-reverse (nn_inline.h's NNOnFirstBaselineLine). */
    @JvmStatic external fun onFirstBaselineLine(node: Long): Boolean
    /** A laid-out node's first baseline from its border box's top, as a flex row aligns it (nn_inline.h's NNBaseline):
     *  a grid item's (NNGridCpp.baseline). */
    @JvmStatic external fun firstBaseline(node: Long): Float
    /** prop: 0 margin (edge 0..3 = left, top, right, bottom), 1 min-width (edge 1: a percentage), 2 flex-shrink, 3 width (edge 1: a percentage), 4 height, 5 align-self,
     *  6 box-sizing (1 content-box), 7 min-height, 8 max-height, 9 max-width (NaN = unset/auto; edge 1: a percentage), 10 padding (edge),
     *  11 align-items (a virtual list row's root), 12 position (edge), 13 aspect-ratio (NaN = none), 14 justify-content
     *  (a <button>'s content: NNDocument.syncItems), 15 display (1 none), 16 direction, 17 the initial containing
     *  block's height of a static document root (NaN: none; NNDocument.layout). */
    @JvmStatic external fun set(node: Long, prop: Int, edge: Int, value: Float)
    @JvmStatic external fun styleMargin(node: Long, edge: Int): Float
    /** The style width (which 0), min-width (1), max-width (2), min-height (3) or max-height (4) in points; NaN unless a
     *  point value. 5-8: 1 when min-width, max-width, min-height, max-height is set at all (any unit), else 0. */
    @JvmStatic external fun styleWidth(node: Long, which: Int): Float
    /** The style aspect-ratio when the style width is a length or a percentage; NaN otherwise or without one. */
    @JvmStatic external fun ratioWithWidth(node: Long): Float
    @JvmStatic external fun isDirty(node: Long): Boolean
    /** Laid-out root `node`'s border-box width before pixel-grid rounding (nn_inline.h NNMeasuredWidth: NNFloats.place). */
    @JvmStatic external fun measuredWidth(node: Long): Float
    /** Border-box height before pixel rounding, for grid track sizing. */
    @JvmStatic external fun measuredHeight(node: Long): Float
    /** The border-box height `node` takes at border-box `width` with an auto height and no min- or max-height (nn_inline.h's
     *  NNContentHeight: the content height intrinsic min-/max-height keywords resolve to); its style put back, dirty. */
    @JvmStatic external fun contentHeight(node: Long, width: Float): Float
    /** The content height of ratio grid item `node` with a child of a percentage height, laid out at the ratio's border-box
     *  `height` so that percentage resolves against it (nn_inline.h's NNRatioContentHeight); its style put back, dirty. */
    @JvmStatic external fun ratioContentHeight(node: Long, width: Float, owner: Float, height: Float): Float
    /** 0 when unset, NaN for a percentage. */
    @JvmStatic external fun stylePadding(node: Long, edge: Int): Float

    const val SET_MARGIN = 0
    const val SET_MIN_WIDTH = 1
    const val SET_FLEX_SHRINK = 2
    const val SET_WIDTH = 3
    const val SET_HEIGHT = 4
    const val SET_ALIGN_SELF = 5
    const val SET_BOX_SIZING = 6
    const val SET_POSITION = 12
    const val SET_MIN_HEIGHT = 7
    const val SET_MAX_HEIGHT = 8
    const val SET_MAX_WIDTH = 9
    const val SET_PADDING = 10
    const val SET_ALIGN_ITEMS = 11
    const val SET_ASPECT_RATIO = 13
    const val SET_JUSTIFY = 14
    /** display: 1 none (a box after a line-clamp's last line: NNDocument.resolveLineClamps), 0 flex. */
    const val SET_DISPLAY = 15
    /** YGDirection: 1 ltr, 2 rtl (a fieldset's legend root: NNBox.layoutLegend). */
    const val SET_DIRECTION = 16
    /** A laid-out root's border-box height, its children's layout kept (nn_inline.h's NNSetLayoutHeight). */
    const val SET_LAYOUT_HEIGHT = 18
    /** flex-basis in points (NaN: auto; a content-sized row's base while its items hold their shares: NNFlexShares.kt). */
    const val SET_FLEX_BASIS = 19

    const val EDGE_LEFT = 0
    const val EDGE_TOP = 1
    const val EDGE_RIGHT = 2
    const val EDGE_BOTTOM = 3
}

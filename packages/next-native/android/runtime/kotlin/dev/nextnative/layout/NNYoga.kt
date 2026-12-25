// Computed CSS style → Yoga node style, the port of ios/Runtime/DOM/NNYoga.swift. The style is packed into one float
// array and applied by one JNI call (runtime/jni/nn_yoga.cpp `apply`; slot layout below, units 0 auto, 1 point, 2 %).

package dev.nextnative.layout

import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNContainment
import dev.nextnative.style.NNEnvLength
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue

object NNYoga {
    // Yoga enum values (yoga/YGEnums.h).
    const val ALIGN_AUTO = 0
    const val ALIGN_FLEX_START = 1
    const val ALIGN_CENTER = 2
    const val ALIGN_FLEX_END = 3
    const val ALIGN_STRETCH = 4
    const val ALIGN_BASELINE = 5
    const val ALIGN_SPACE_BETWEEN = 6
    const val ALIGN_SPACE_AROUND = 7
    const val ALIGN_SPACE_EVENLY = 8
    private const val DIR_COLUMN = 0
    private const val DIR_COLUMN_REVERSE = 1
    const val JUSTIFY_CENTER = 1
    const val JUSTIFY_SPACE_EVENLY = 5
    private const val DIR_ROW = 2
    private const val DIR_ROW_REVERSE = 3

    // Packed slots (nn_yoga.cpp S_*).
    private const val S_DISPLAY = 0
    private const val S_FLEX_DIRECTION = 1
    private const val S_WRAP = 2
    private const val S_JUSTIFY = 3
    private const val S_ALIGN_ITEMS = 4
    private const val S_ALIGN_CONTENT = 5
    private const val S_ALIGN_SELF = 6
    private const val S_GROW = 7
    private const val S_SHRINK = 8
    private const val S_BASIS = 9
    private const val S_ROW_GAP = 11
    private const val S_COLUMN_GAP = 12
    private const val S_WIDTH = 13
    private const val S_HEIGHT = 15
    private const val S_MIN_WIDTH = 17
    private const val S_MIN_HEIGHT = 19
    private const val S_MAX_WIDTH = 21
    private const val S_MAX_HEIGHT = 23
    private const val S_ASPECT = 25
    private const val S_BOX_SIZING = 26
    private const val S_MARGIN = 27
    private const val S_PADDING = 35
    private const val S_BORDER = 43
    private const val S_POSITION = 47
    private const val S_POSITION_TYPE = 55
    private const val S_OVERFLOW = 56
    private const val S_DIRECTION = 57
    private const val S_ROW_GAP_UNIT = 58
    private const val S_COLUMN_GAP_UNIT = 59
    private const val S_WIDTH_OFFSET = 60
    private const val S_SAFE_ALIGN = 61
    const val S_COUNT = 62

    /** How a box sits in its container; decides the CSS-vs-Yoga adjustments below (NNYoga.Placement in Swift). */
    data class Placement(
        val isRoot: Boolean = false,
        /** A block inside split inlines: their relative offsets, which move it too (NNDocument.splitCarry). */
        var splitDx: Float = 0f,
        var splitDy: Float = 0f,
        /** An absolute box whose containing block is the initial containing block (no positioned, transformed or
         *  contained ancestor): its height-axis percentages and insets resolve against the viewport (CSS 2.1 §10.1), not
         *  the root box Yoga positions it in (as tall as the page's content). */
        var initialBlock: Boolean = false,
        /** The container lays out block-level children (CSS block flow), not flex items. */
        val inBlockFlow: Boolean = false,
        /** `width: 100%` in a shrink-to-fit column container resolves to auto in Yoga; `alignSelf: stretch` gives CSS's. */
        var stretchFullWidth: Boolean = false,
        /** `width: 100%` in a row flex container as wide as its content: CSS treats the percentage as auto while sizing
         *  the container, Yoga resolves it against the space around it; an auto width that grows gives CSS's. */
        var growFullWidth: Boolean = false,
        /** A block-level box with `width: auto` and an auto horizontal margin (`mx-auto max-w-2xl`) fills its container. */
        var autoMarginsFill: Boolean = false,
        /** A content-box block or a block in a content-sized container: stretch with zero auto side margins,
         *  then resolve those margins after max-width (NNBox.autoMarginShift). */
        var autoMarginsStretch: Boolean = false,
        /** The container is a column flex container. */
        val inFlexColumn: Boolean = false,
        /** A flex or grid item: its z-index applies though it is not positioned (CSS Flexbox §4.3, Grid §9.5). */
        val flexOrGridItem: Boolean = false,
        /** An inline-level box alone in block flow: shrink-to-fit, placed per the container's `text-align` (an ALIGN_*). */
        var inlineAlign: Int? = null,
        /** A block-level replaced box (an svg, an image) with an auto width, or a box with `width: fit-content`:
         *  shrink-to-fit at the start, not stretched. */
        var replacedAlign: Int? = null,
        /** An atomic inline on a line of text: a Yoga root of its own, laid out shrink-to-fit by its text box
         *  (NNBox.layoutAtomics). */
        var atomic: Boolean = false,
        /** A float (dom/NNFloats): a Yoga root of its own too, laid out shrink-to-fit in its containing block. */
        var floating: Boolean = false,
        val viewportHeight: Double = 0.0,
        /** The root's: the viewport's width (a positioned root element's `left` and `right`). */
        val viewportWidth: Double = 0.0,
        /** What a length mixing % and px (`max-w-[calc(100%-2rem)]`) resolves against: the containing block's width and
         *  height (-1: not definite); NaN while unknown (the px part is used). NNDocument.containingBlock. */
        var blockWidth: Double = Double.NaN,
        /** The containing block is sized from its content (a float, an atomic or lone inline-level box, a `w-fit` box of
         *  auto width, or an auto-width box inside one): a max-width mixing % and px is `none` (a cyclic percentage, CSS
         *  Sizing 3 §5.2.1), not resolved against its last width. iOS: Placement.contentSizedBlock. */
        var contentSizedBlock: Boolean = false,
        var blockHeight: Double = Double.NaN,
        /** The containing block's height is not definite (NNDocument.heightBasis INDEFINITE: an auto-height block): a
         *  relatively positioned box's percentage `top` or `bottom` then computes to auto (CSS 2.1 §9.3.2, §10.6.4). */
        var autoHeightContainer: Boolean = false,
        /** The containing block's height is not definite (an auto-height block, or a height known only after layout: NNDocument.heightBasis): a
         *  percentage height computes to auto, a percentage min-height to 0 and max-height to none (CSS 2.1 §10.5,
         *  Sizing 3 §5.2.1), where Yoga resolves them against the height the parent was laid out at. */
        var percentHeightAuto: Boolean = false,
        /** A non-replaced box (a container or text): aspect-ratio's automatic minimum applies to it (Sizing 4 §5.1, see
         *  `ratioMinimum`). */
        var nonReplaced: Boolean = false,
        /** A `<button>` laid out as a block container: its in-flow content is centred vertically in it (HTML §15.5.2's
         *  anonymous button content box; Radix's radio indicator `span.flex` in a 16 px button); safely: content taller
         *  than the button stays at its top, as in Chrome: space-evenly, which centres a lone item and falls back to the
         *  start when it overflows (both engines); NNDocument.syncItems gives a group of items `center`. */
        var centersContent: Boolean = false,
        /** A flex item of a row container as wide as its content (`w-fit`, an inline-flex on its own line, a float, an
         *  absolutely positioned box with an auto width): its content size is its flex basis. CSS sizes such a container
         *  from its items' max-content contributions (Flexbox §9.9.1) where Yoga adds up their bases: shadcn's Tabs list
         *  of `flex-1` (0 basis) triggers was 34 px wide (Chrome 160); with content bases and their automatic minimums
         *  the items get their content widths, as in Chrome for labels that do not wrap. */
        var contentBasis: Boolean = false,
        /** A column flex item with a percentage flex basis in a column whose height is not definite: the percentage is
         *  `auto` there (Flexbox §9.2.3; Yoga resolved it against the column's laid-out height: `flex: 1 1 0%; height:
         *  100px; min-height: 0` items were 0 tall, Chrome 100; WPT percentage-heights-018). */
        var percentBasisAuto: Boolean = false,
        /** A positive basis in a definite column needs a separate content minimum (Flexbox §4.5). */
        var percentBasisMinimum: Boolean = false,
        /** A flex container whose height is not definite (NNDocument.heightBasis INDEFINITE, an auto-height block) with a
         *  percentage row-gap: the gap is 0 (Box Alignment 3 §8.3: a percentage of an indefinite size; Chrome 157 sizes
         *  and lays out such a wrapping row or column with no gap). Yoga resolved it against the height the box was laid
         *  out at, its own content's (Yoga's row_gap_percent_determines_parent_height: 0 in Chrome, 30 px). A grid's
         *  resolves against its laid-out height in Chrome too (as Yoga): not set for grids. */
        var percentRowGapZero: Boolean = false,
        /** A grid item (laid out by a grid engine, NNGridCpp / NNGridLayout). */
        var gridItem: Boolean = false,
        /** A flex item as wide as its content: not stretched in a column, or keeping its content size in a row (no grow
         *  from an auto basis), with an auto or fit-content width (NNDocument.contentSized). */
        var shrinkToFit: Boolean = false,
        /** An aspect-ratio flex item stretched to a definite height (NNYoga.stretchesToDefinite and a definite container
         *  height, Flexbox §9.8): its height is its line's, its ratio gives its width (Flexbox §9.2.3.B) after layout
         *  (NNDocument.resolveRatioMinimums), not a minimum height; Yoga's ratio would size it again from its flexed width. */
        var stretchedHeight: Boolean = false,
        /** A replaced item with an auto height stretched in a row whose height is not definite (Flexbox §9.8): its measure
         *  ignores the line height Yoga gives it on later passes (WPT flex-aspect-ratio-img-row-007). iOS's twin. */
        var indefiniteStretch: Boolean = false,
        /** A row flex item with a percentage height (`h-full`) and `align-self` stretch: CSS stretches an item whose height
         *  computes to `auto` only (CSS Align 3 §6.1, Flexbox §9.4 step 11), so it is not stretched (flex-start), also where
         *  the percentage behaves as auto (an auto-height row: Chrome keeps it its content's height; WPT
         *  stretch-requires-computed-auto-size). Yoga stretches the auto height `percentHeightAuto` gives it. */
        var percentHeightNoStretch: Boolean = false,
        /** A block-level box in block flow whose parent has no top (bottom) border or padding and is not an independent
         *  formatting context: a block-axis `stretch` treats its top (bottom) margin as zero (Sizing 4 §3.1: it would
         *  collapse through the parent's edge; Chrome 156: a 120 px parent, child `margin: 10px`, 120). NNIntrinsic.stretchCollapsing. */
        var stretchNoMarginTop: Boolean = false,
        var stretchNoMarginBottom: Boolean = false,
        /** An absolutely positioned box's static position in its containing block's padding box (from the last layout;
         *  NNDocument.containingBlock): where `stretch` starts on an axis whose insets are both auto (Position 3 §4.1). */
        var staticX: Double = 0.0,
        var staticY: Double = 0.0,
    )

    /** aspect-ratio's automatic minimum (Sizing 4 §5.1, Flexbox §4.5): a non-replaced box whose height its ratio gives
     *  (an auto height), with `min-height: auto`, not a scroll container, is at least as tall as its content: the ratio's
     *  height is its min-height (Yoga's ratio would fix its height). Block-level, absolutely positioned, floating and
     *  inline-block boxes and flex items (a stretched row item takes its line's height, as in CSS); grid items are their
     *  engines'. With a max-height only under a px width (the minimum is then capped by it: WPT grid-aspect-ratio-042);
     *  with an auto width the ratio transfers the max-height to a max-width (WPT block-aspect-ratio-020: a 1/1 box under
     *  `max-height: 100%` of 100 px is 100 × 100), which Yoga's ratio does. A percentage width of a containing block not
     *  sized from its content is definite as a px one (commerce's gallery `aspect-square w-full max-h-[550px]` at 690 px:
     *  Chrome 690 × 550; Yoga's ratio carried the clamped height back to the width, 550 × 550).
     *  Not for an absolutely positioned box between a top and a bottom inset (`insetsGiveRatio`): Yoga's ratio sizes it. */
    fun ratioMinimum(s: NNComputedStyle, place: Placement): Boolean {
        val r = s[NNProp.aspectRatio].number ?: return false
        if (!place.nonReplaced || place.gridItem || place.stretchedHeight || !(r > 0) || insetsGiveRatio(s)) return false
        val percentWidth = s[NNProp.width] is NNStyleValue.Percent && !place.contentSizedBlock
        val maxHeight = s[NNProp.maxHeight].keyword == "none" || s[NNProp.maxHeight].number != null && (s[NNProp.width].number != null || percentWidth)
        // (a percentage height against an indefinite one is auto, CSS 2.1 §10.5: commerce's gallery is `h-full` too; an
        // intrinsic keyword is the ratio's height too, Sizing 4 §5.1: WPT intrinsic-size-010; not a column flex item's, whose
        // keyword is its flex basis and keeps the ratio's height: `h-min w-[100px] aspect-[10/1]` in a `flex-col`, Chrome 100 × 10)
        val autoHeight = s[NNProp.height] == AUTO || intrinsicSize(s[NNProp.height]) && !place.inFlexColumn
            || place.percentHeightAuto && s[NNProp.height] is NNStyleValue.Percent
        // a scroll container has no content minimum: under a percentage width the ratio's height is its height
        // (NNDocument.resolveRatioMinimums; commerce's gallery is `overflow-hidden`); a px width's: the block-flow branch
        return autoHeight && s[NNProp.minHeight] == AUTO && maxHeight && (!s.isScrollContainer || percentWidth)
    }

    /** An absolutely positioned box with an aspect ratio between a top and a bottom inset (CSS Sizing 4 §5.1, Position 3
     *  §5.1): with an auto width the ratio gives the width from the height the insets leave, clamped by min-/max-width,
     *  and the height follows that width; with a width from left + right (or a px width) the ratio gives the height and
     *  the insets do not stretch it (Chrome: `inset: 0; aspect-video` in 300 × 100 is 300 × 168.75; `top: 0; bottom: 4px;
     *  aspect-square min-w-0` over a 200 px child in 104 px, 100 × 100). Yoga's ratio (AbsoluteLayout, next-native's
     *  change) does it; the content-height minimum (`ratioMinimum`) does not apply. */
    fun insetsGiveRatio(s: NNComputedStyle): Boolean {
        val p = s[NNProp.position].keyword
        return (p == "absolute" || p == "fixed") && s[NNProp.top] != AUTO && s[NNProp.bottom] != AUTO
    }

    /** A row item sized from its content (`contentBasis`) that cannot shrink below its px flex basis: the basis is the
     *  least it contributes, as its min-width (Flexbox §9.9.1; WPT css-flexbox/intrinsic-size/row-002). Swift: NNYoga.unshrinkableBasis. */
    fun unshrinkableBasis(s: NNComputedStyle, place: Placement): Float? {
        if (!place.contentBasis || s[NNProp.flexShrink].number != 0.0) return null
        val b = s[NNProp.flexBasis].number ?: return null
        if (b <= 0) return null
        if (s[NNProp.maxWidth].keyword == "none") return b.toFloat()
        return s[NNProp.maxWidth].number?.let { kotlin.math.min(b, it).toFloat() } // (clamped by a px max-width; none under a percentage)
    }

    /** The same item when it cannot grow (`flex-grow: 0`): its px flex basis is the most it contributes, as its max-width
     *  (Flexbox §9.9.1, Chrome; WPT css-flexbox/intrinsic-size/row-004). Swift: NNYoga.ungrowableBasis. */
    fun ungrowableBasis(s: NNComputedStyle, place: Placement): Float? {
        if (!place.contentBasis || (s[NNProp.flexGrow].number ?: 0.0) != 0.0) return null
        val b = s[NNProp.flexBasis].number ?: return null
        if (b < 0) return null
        if (s[NNProp.maxWidth].keyword == "none") return b.toFloat()
        return s[NNProp.maxWidth].number?.let { kotlin.math.min(b, it).toFloat() }
    }

    /** A flex item of row container `parent` whose height is its line's, stretched (Flexbox §9.4 step 11) in a single-line
     *  container (`flex h-10 > aspect-square`: Chrome 40 × 40), when the container's height is definite (the caller's
     *  NNDocument.heightBasis; Flexbox §9.8: the item's height is definite then). Its aspect-ratio gives its width, not
     *  a minimum height (`stretchedHeight`); in a wrapping or auto-height row its width is its content's (Chrome 0 × 40). */
    fun stretchesToDefinite(s: NNComputedStyle, parent: NNComputedStyle): Boolean {
        if (!((s[NNProp.aspectRatio].number ?: 0.0) > 0) || s[NNProp.height] != AUTO || (parent[NNProp.flexWrap].keyword ?: "nowrap") != "nowrap" ||
            s[NNProp.marginTop] == AUTO || s[NNProp.marginBottom] == AUTO) return false
        val align = s[NNProp.alignSelf].keyword?.takeIf { it != "auto" } ?: parent[NNProp.alignItems].keyword ?: "normal"
        return align == "stretch" || align == "normal"
    }

    /** The height `aspect-ratio` gives a box `width` wide (both in its box-sizing box), at most its px max-height. */
    fun ratioHeight(s: NNComputedStyle, width: Float): Float =
        minOf(width / (s[NNProp.aspectRatio].number ?: 1.0).toFloat(), s[NNProp.maxHeight].number?.toFloat() ?: Float.POSITIVE_INFINITY)

    /** The style has a box length mixing % and px (NNProp.boxLengths). */
    fun hasMixedLengths(s: NNComputedStyle): Boolean = NNProp.boxLengths.any { s[it] is NNStyleValue.Lst || isStretch(s[it]) }
        || cappedFit(s, false) || cappedFit(s, true)

    /** Whether a box's mixed lengths read its containing block's width (`horizontal`) or height: NNDocument.resolveMixedLengths
     *  applies the style again only when an axis they read changed (a deferred percentage height changes the block's
     *  height every flush; a width-only `max-w-[calc(100%-2rem)]` does not need another layout for it). iOS's twin. */
    fun mixedAxis(s: NNComputedStyle, place: Placement, horizontal: Boolean): Boolean {
        val props = if (horizontal) listOf(NNProp.width, NNProp.minWidth, NNProp.maxWidth, NNProp.left, NNProp.right, NNProp.marginTop, NNProp.marginRight,
            NNProp.marginBottom, NNProp.marginLeft, NNProp.paddingTop, NNProp.paddingRight, NNProp.paddingBottom, NNProp.paddingLeft)
            else listOf(NNProp.height, NNProp.minHeight, NNProp.maxHeight, NNProp.top, NNProp.bottom)
        fun mixed(p: NNProp) = s[p] is NNStyleValue.Lst || isStretch(s[p])
        return props.any { mixed(it) } || (place.inFlexColumn != horizontal && mixed(NNProp.flexBasis)) || cappedFit(s, horizontal)
            || horizontal && percentWidthLimits(s)
    }

    /** An absolutely positioned box of shrink-to-fit width with a percentage min- or max-width: its min-content floor
     *  (NNDocument.absoluteMinimumWidth) resolves them against its containing block (`blockWidth`, after its first
     *  layout; CSS 2.1 §10.4 over §10.3.7: `left: 280px; max-width: 80%` of 300 px over two 40 px words is 40 wide, the
     *  words on two lines, as Chrome; Yoga's percentage alone gave 20). iOS's twin. */
    fun percentWidthLimits(s: NNComputedStyle): Boolean {
        val p = s[NNProp.position].keyword
        if (p != "absolute" && p != "fixed" || s[NNProp.width] != AUTO) return false
        return s[NNProp.minWidth] is NNStyleValue.Percent || s[NNProp.maxWidth] is NNStyleValue.Percent
    }

    /** `min-content`, `max-content`, `fit-content` (CSS Sizing 3 §3.2). */
    fun intrinsicSize(v: NNStyleValue): Boolean = v.keyword == "fit-content" || v.keyword == "min-content" || v.keyword == "max-content"

    /** `min-height` / `max-height: min-content | max-content | fit-content` (`min-h-fit`, `max-h-max`; Yoga has none)
     *  where they decide the height: over a definite height (`h-[200px] max-h-fit`, `h-10 min-h-fit`, `h-full`) or a
     *  growing column flex item's (`flex-1 max-h-max`). In the block axis all three are the content height (CSS Sizing 3
     *  §5.2: the height with `height: auto`), which NNDocument.resolveIntrinsicHeights measures after each layout
     *  (NNContentHeight). Elsewhere they change nothing and stay `none`: an auto height is the content's already, a column
     *  item's `min-height: min-content` its content size as its automatic minimum is (`contentMin`); grid items are their
     *  engines'. Swift: NNYoga.intrinsicHeightLimit. */
    /** `flex-basis: auto | content`: the item's flex base size is its content's (Flexbox §9.2.3 E). */
    fun contentFlexBasis(s: NNComputedStyle): Boolean = s[NNProp.flexBasis] == AUTO || s[NNProp.flexBasis].keyword == "content"

    fun intrinsicHeightLimit(s: NNComputedStyle, place: Placement): Boolean {
        if (place.percentBasisMinimum) return true
        if (place.gridItem || !(intrinsicSize(s[NNProp.minHeight]) || intrinsicSize(s[NNProp.maxHeight]))) return false
        return when (val h = s[NNProp.height]) {
            is NNStyleValue.Num, is NNStyleValue.Percent, is NNStyleValue.Lst -> true
            else -> isStretch(h) || place.inFlexColumn && intrinsicSize(s[NNProp.maxHeight]) && (s[NNProp.flexGrow].number ?: 0.0) > 0
                || place.inFlexColumn && intrinsicSize(s[NNProp.minHeight]) && (s.isScrollContainer || !contentFlexBasis(s))
        }
    }

    /** An absolutely positioned box with an auto size between two insets under an intrinsic max size (`inset-0
     *  max-h-fit`): the stretched size capped at the content's, min(stretch, fit-content) (NNYoga.swift). */
    fun cappedFit(s: NNComputedStyle, horizontal: Boolean): Boolean {
        val position = s[NNProp.position].keyword
        if (position != "absolute" && position != "fixed") return false
        return if (horizontal) s[NNProp.width] == AUTO && intrinsicSize(s[NNProp.maxWidth]) && s[NNProp.left] != AUTO && s[NNProp.right] != AUTO
        else s[NNProp.height] == AUTO && intrinsicSize(s[NNProp.maxHeight]) && s[NNProp.top] != AUTO && s[NNProp.bottom] != AUTO
    }

    /** A block-axis size (height, min-height, max-height) is `stretch`. */
    fun hasBlockStretch(s: NNComputedStyle): Boolean = isStretch(s[NNProp.height]) || isStretch(s[NNProp.minHeight]) || isStretch(s[NNProp.maxHeight])

    /** `stretch` and its prefixed aliases (a style prop set at runtime keeps the author's spelling; the converter writes `stretch`). */
    fun isStretch(v: NNStyleValue): Boolean = v.keyword.let { it == "stretch" || it == "-webkit-fill-available" || it == "-moz-available" }

    /** `stretch` (`-webkit-fill-available`, CSS Sizing 4 §3.1) as a length mixing % and px: the margin box fills the
     *  containing block (an absolutely positioned box's, less its px insets), so the box's size is 100% of it less the
     *  margins (auto ones are 0; in the block axis not those that collapse through the parent's edge, `stretchNoMargin*`)
     *  and, in a content-box box, the padding and border; resolved against the containing block as `calc(% + px)` is
     *  (auto where its height is not definite). Chrome 156 fills a definite block parent too (60 px: plain, bordered,
     *  flow-root, relative, clipping), except in a block item of an auto-height column flex container (its content's
     *  height, unless the item has `min-height: 0`, `flex-shrink: 0`, a px basis or scrolls): not followed. Other values as they are. */
    fun stretchFit(v: NNStyleValue, s: NNComputedStyle, horizontal: Boolean, place: Placement): NNStyleValue {
        if (!isStretch(v)) return v
        if (place.blockWidth.isNaN()) return AUTO // (until it is laid out)
        fun px(p: NNProp): Double { // (percentages of the width, but top and bottom insets of the height)
            val basis = if (p == NNProp.top || p == NNProp.bottom) (if (place.initialBlock) place.viewportHeight else maxOf(place.blockHeight, 0.0)) else place.blockWidth
            return when (val x = s[p]) { is NNStyleValue.Num -> x.value; is NNStyleValue.Percent -> x.value / 100 * basis; else -> 0.0 }
        }
        var less = if (horizontal) px(NNProp.marginLeft) + px(NNProp.marginRight)
            else (if (place.stretchNoMarginTop) 0.0 else px(NNProp.marginTop)) + (if (place.stretchNoMarginBottom) 0.0 else px(NNProp.marginBottom))
        val position = s[NNProp.position].keyword
        if (position == "absolute" || position == "fixed") {
            less += if (horizontal) px(NNProp.left) + px(NNProp.right) else px(NNProp.top) + px(NNProp.bottom)
            // both insets auto: the inset-modified containing block runs from the static position to the far edge
            if (if (horizontal) s[NNProp.left] == AUTO && s[NNProp.right] == AUTO else s[NNProp.top] == AUTO && s[NNProp.bottom] == AUTO) {
                less += if (horizontal) place.staticX else place.staticY
            }
        }
        if (s[NNProp.boxSizing].keyword == "content-box") {
            less += if (horizontal) px(NNProp.paddingLeft) + px(NNProp.paddingRight) + px(NNProp.borderLeftWidth) + px(NNProp.borderRightWidth)
                else px(NNProp.paddingTop) + px(NNProp.paddingBottom) + px(NNProp.borderTopWidth) + px(NNProp.borderBottomWidth)
        }
        return NNStyleValue.Lst(listOf(NNStyleValue.Percent(100.0), NNStyleValue.Num(-less)))
    }

    private val edges = arrayOf(NNProp.marginLeft, NNProp.marginTop, NNProp.marginRight, NNProp.marginBottom)
    private val paddings = arrayOf(NNProp.paddingLeft, NNProp.paddingTop, NNProp.paddingRight, NNProp.paddingBottom)
    /** Paddings and borders (a content-box ratio box's, `apply`). */
    private val ratioEdges = arrayOf(NNProp.paddingLeft, NNProp.paddingTop, NNProp.paddingRight, NNProp.paddingBottom,
        NNProp.borderLeftWidth, NNProp.borderTopWidth, NNProp.borderRightWidth, NNProp.borderBottomWidth)
    private val borders = arrayOf(NNProp.borderLeftWidth, NNProp.borderTopWidth, NNProp.borderRightWidth, NNProp.borderBottomWidth)
    private val insets = arrayOf(NNProp.left, NNProp.top, NNProp.right, NNProp.bottom)
    private val scratch = FloatArray(S_COUNT)

    /** An inline element wrapping blocks laid out as one block box (NNDocument.layoutChildren: not split, not spliced,
     *  `<a class="my-4"><div/></a>`): an inline box's vertical margins do not apply (CSS 2.1 §10.6.1; Chrome's too), so
     *  they are 0 here and in the margin collapsing (NNIntrinsic.ownMargins). */
    fun inlineWrapper(s: NNComputedStyle, place: Placement): Boolean =
        place.inBlockFlow && place.nonReplaced && !place.atomic && !place.floating && s.display == "inline"

    /** Applies `s` to the node (nn-core only: shares one scratch array). */
    fun apply(s: NNComputedStyle, node: Long, place: Placement) {
        val p = scratch
        val display = s.display
        p[S_DISPLAY] = if (display == "none") 1f else 0f
        val isFlex = display == "flex" || display == "inline-flex"
        // Block containers lay out their children like a column flex container with stretched items.
        p[S_FLEX_DIRECTION] = (if (isFlex) flexDirection(s[NNProp.flexDirection].keyword) else DIR_COLUMN).toFloat()
        p[S_WRAP] = (if (isFlex) wrap(s[NNProp.flexWrap].keyword) else 0).toFloat()
        p[S_JUSTIFY] = (if (isFlex) justify(flexJustify(s)) else if (place.centersContent) JUSTIFY_SPACE_EVENLY else 0).toFloat()
        p[S_ALIGN_ITEMS] = (if (isFlex) align(s[NNProp.alignItems].keyword, ALIGN_STRETCH) else ALIGN_STRETCH).toFloat()
        p[S_ALIGN_CONTENT] = (if (isFlex) align(s[NNProp.alignContent].keyword, ALIGN_STRETCH) else ALIGN_FLEX_START).toFloat()
        // (`align-self` does not apply in block flow, CSS Align 3 §6.1: a block-level `self-end` box stays at the start; WPT
        // flexbox-align-self-vert-rtl-001's 200 px flex container was at the right edge)
        val ownSelf = !place.stretchFullWidth && !place.percentHeightNoStretch && place.inlineAlign == null && place.replacedAlign == null && !place.inBlockFlow
        p[S_ALIGN_SELF] = (if (place.stretchFullWidth) ALIGN_STRETCH else if (place.percentHeightNoStretch) ALIGN_FLEX_START else place.inlineAlign ?: place.replacedAlign
            ?: if (place.inBlockFlow) ALIGN_AUTO else if (s[NNProp.alignSelf].keyword == "normal") ALIGN_STRETCH else align(s[NNProp.alignSelf].keyword, ALIGN_AUTO)).toFloat()
        // (a flex item's `align-self: normal` is stretch, not its container's align-items: CSS Align 3 §6.1)
        // `safe center` / `safe flex-end` (Tailwind's `*-center-safe`): overflowing content sits at the start (Yoga's
        // YGNodeSetSafeAlignment, CSS Align 3 §4.4). iOS: NNYoga.apply.
        val safe = { prop: NNProp -> s[prop].keyword?.startsWith("safe ") == true }
        p[S_SAFE_ALIGN] = ((if (isFlex) (if (safe(NNProp.justifyContent)) 1 else 0) or (if (safe(NNProp.alignItems)) 2 else 0) or (if (safe(NNProp.alignContent)) 8 else 0) else 0)
            or (if (ownSelf && safe(NNProp.alignSelf)) 4 else 0)).toFloat()

        if (place.inBlockFlow) { // block-level children never flex
            p[S_GROW] = 0f
            p[S_SHRINK] = 0f
            p[S_BASIS] = 0f; p[S_BASIS + 1] = 0f
        } else {
            // A column item with `min-height: auto` (and not a scroll container) is never shorter than its content, and a
            // percentage flex-basis in a column of indefinite height means `content` (`flex-1` is `1 1 0%`). Yoga has
            // neither. With a measured minimum the item can shrink from its basis down to that minimum.
            // Otherwise use a content basis without shrink for the automatic minimum.
            // (a scroll container's automatic minimum is 0, Flexbox §4.5; `overflow: clip` is not one: WPT min-size-auto-overflow-clip)
            var contentMin = place.inFlexColumn && !place.percentBasisMinimum && !s.isScrollContainer
            val minH = s[NNProp.minHeight]
            if (minH is NNStyleValue.Num || minH is NNStyleValue.Percent) contentMin = false
            p[S_GROW] = maxOf(float(s[NNProp.flexGrow]) ?: 0f, if (place.growFullWidth) 1f else 0f)
            p[S_SHRINK] = if (contentMin) 0f else float(s[NNProp.flexShrink]) ?: 1f
            // a % and px flex-basis against the flex container's inner main size
            when (val b = if (place.contentBasis || place.percentBasisAuto) AUTO else mixed(s[NNProp.flexBasis], if (place.inFlexColumn) place.blockHeight else place.blockWidth)) {
                is NNStyleValue.Num -> { p[S_BASIS] = b.value.toFloat(); p[S_BASIS + 1] = 1f }
                // Indefinite percentages are already auto above. Keep the content floor
                // for flex-1 (0%), but honor positive bases in definite columns.
                is NNStyleValue.Percent -> if (!contentMin || b.value > 0) { p[S_BASIS] = b.value.toFloat(); p[S_BASIS + 1] = 2f } else { p[S_BASIS + 1] = 0f }
                else -> p[S_BASIS + 1] = 0f
            }
        }
        // a percentage gap against the container's content box in its axis (Box Alignment 3 §8.3; 0 where indefinite);
        // gaps are flex and grid containers' (§8): a block's `gap-12` (full-calendar's hero) puts none between its blocks
        val gaps = isFlex || display.endsWith("grid")
        for ((slot, prop) in listOf(S_ROW_GAP to NNProp.rowGap, S_COLUMN_GAP to NNProp.columnGap)) {
            val g = s[prop]
            p[slot] = if (!gaps) 0f else if (g is NNStyleValue.Percent) (if (slot == S_ROW_GAP && place.percentRowGapZero && isFlex) 0f else g.value.toFloat()) else float(g) ?: 0f
            p[if (slot == S_ROW_GAP) S_ROW_GAP_UNIT else S_COLUMN_GAP_UNIT] = if (g is NNStyleValue.Percent) 2f else 1f
        }

        // The root's percentages resolve against the viewport (initial containing block), and the root is laid out with
        // an undefined owner height so that it can still grow with its content.
        fun rootPx(v: NNStyleValue): NNStyleValue =
            if ((place.isRoot || place.initialBlock) && v is NNStyleValue.Percent) NNStyleValue.Num(v.value / 100 * place.viewportHeight) else v
        // `calc(% + px)`: px against the containing block (`blockWidth`/`blockHeight`); its px part while that is unknown
        fun w(v: NNStyleValue) = mixed(v, place.blockWidth)
        fun h(v: NNStyleValue) = if (place.percentHeightAuto && v is NNStyleValue.Percent) AUTO
            // in the initial containing block, against the viewport (as `rootPx` resolves plain percentages)
            else mixed(v, if (place.percentHeightAuto) -1.0 else if (place.initialBlock) place.viewportHeight else place.blockHeight)
        fun sw(prop: NNProp) = stretchFit(s[prop], s, true, place)
        fun sh(prop: NNProp) = stretchFit(s[prop], s, false, place)
        val width = if (place.stretchFullWidth || place.growFullWidth) AUTO else if (place.autoMarginsFill) FULL else sw(NNProp.width)
        // a `calc(% ± px)` width in a container sized from its content: a percentage with its px part as an offset
        // (YGNodeSetPercentWidthOffset): auto while the container is sized, `% ± px` of its final width afterwards (WPT
        // calc-width-block-intrinsic-1). iOS's twin.
        val linear = if (place.contentSizedBlock) linearPercent(width) else null
        if (linear != null) { p[S_WIDTH] = linear.first.toFloat(); p[S_WIDTH + 1] = 2f; p[S_WIDTH_OFFSET] = linear.second.toFloat() }
        else { length(p, S_WIDTH, w(width)); p[S_WIDTH_OFFSET] = 0f }
        // a percentage flex basis in a column of indefinite height is `content` (Flexbox §7.2.3): the flex base size is the
        // content's height, not `height` (§9.2.3 E), so Yoga gets none (a `flex-1 h-[22px]` text field with a 32 px line is
        // 32 tall in Chrome 157). iOS's twin
        val contentHeight = place.percentBasisAuto && place.inFlexColumn
        length(p, S_HEIGHT, if (contentHeight) AUTO else h(rootPx(sh(NNProp.height))))
        // an absolute box's percentage min-/max-width as px against its containing block once that is known
        // (`percentWidthLimits`): the content measure clamps its lines by a px limit only (`max-width: 20%` text wrapped
        // at the containing block's width, its box at 20 %)
        fun limit(v: NNStyleValue): NNStyleValue =
            if (v is NNStyleValue.Percent && place.blockWidth >= 0 && percentWidthLimits(s)) NNStyleValue.Num(v.value / 100 * place.blockWidth) else v
        length(p, S_MIN_WIDTH, w(limit(sw(NNProp.minWidth))))
        // a min-height's percentage against an indefinite height is 0 (CSS 2.1 §10.7), in a calc() too: its length stays
        // (`calc(25px + 50%)` in an auto-height block is 25px; WPT calc-min-height-block-1), not 0 as a whole
        val minH = s[NNProp.minHeight]
        length(p, S_MIN_HEIGHT, if (place.percentHeightAuto && minH is NNStyleValue.Lst)
            NNEnvLength.resolve(minH, 0.0)?.let { NNStyleValue.Num(maxOf(it, 0.0)) } ?: AUTO else h(rootPx(sh(NNProp.minHeight))))
        // a max size with a percentage whose containing block is not known yet (a shrink-to-fit box's: an inline-flex input
        // group's `max-w-[calc(100%-1rem)]` child) is `none` for now, as a plain percentage is in Yoga and a cyclic one in
        // intrinsic sizes (CSS Sizing 3 §5.2.1); not its px part alone (-1rem: 0, the group collapsed; WPT calc-rounding-002)
        val maxWidth = limit(sw(NNProp.maxWidth))
        length(p, S_MAX_WIDTH, if (maxWidth is NNStyleValue.Lst && (place.blockWidth.isNaN() || place.contentSizedBlock)) AUTO else w(maxWidth))
        length(p, S_MAX_HEIGHT, h(rootPx(sh(NNProp.maxHeight))))
        // CSS Sizing 4 §5.1: the ratio only gives an `auto` side; with both sides set it is unused (Yoga would still
        // resize one: `aspect-square h-[30vh] w-2/3` stays 2/3 × 30vh)
        val bothSet = p[S_WIDTH + 1] != 0f && p[S_HEIGHT + 1] != 0f
        p[S_ASPECT] = if (bothSet) Float.NaN else float(s[NNProp.aspectRatio]) ?: Float.NaN
        // A definite width or height gives the other side here, in the box-sizing box as CSS does (Sizing 4 §5.1; Yoga's
        // ratio is the border box's), for boxes that are not flex or grid items: an atomic inline (a Yoga root, and Yoga
        // applies `aspect-ratio` to children only: `<img style="width: 100px; aspect-ratio: 1">`, 100 × 100), a block-level
        // box (a definite width under a smaller max-height keeps its width; Yoga gave it the max-height's) and an
        // absolutely positioned one (its insets do not stretch the side the ratio gives), a float (a Yoga root too)
        val r = p[S_ASPECT]
        val absolute = s[NNProp.position].keyword.let { it == "absolute" || it == "fixed" }
        if (place.stretchedHeight) { // its width from its stretched height (NNDocument.resolveRatioMinimums)
            p[S_ASPECT] = Float.NaN
        } else if (r > 0 && ratioMinimum(s, place)) { // NaN: false (both sizes set)
            // the ratio's height is a minimum: from a px width here, else from the laid-out width
            // (NNDocument.resolveRatioMinimums)
            p[S_ASPECT] = Float.NaN
            if (p[S_WIDTH + 1] == 1f) { p[S_MIN_HEIGHT] = ratioHeight(s, p[S_WIDTH]); p[S_MIN_HEIGHT + 1] = 1f }
        } else if ((place.atomic || place.floating || place.inBlockFlow || absolute) && r > 0) { // NaN: false
            if (p[S_HEIGHT + 1] == 0f && p[S_WIDTH + 1] == 1f) { p[S_HEIGHT] = p[S_WIDTH] / r; p[S_HEIGHT + 1] = 1f; p[S_ASPECT] = Float.NaN }
            else if (p[S_WIDTH + 1] == 0f && p[S_HEIGHT + 1] == 1f) {
                // the height min-/max-height leave (they transfer to the width through the ratio, Sizing 4 §5.1: WPT
                // block-aspect-ratio-032's `aspect-ratio: 4/1; height: 300px; max-height: 25px` is 100 × 25)
                var height = p[S_HEIGHT]
                if (p[S_MAX_HEIGHT + 1] == 1f) height = minOf(height, p[S_MAX_HEIGHT])
                if (p[S_MIN_HEIGHT + 1] == 1f) height = maxOf(height, p[S_MIN_HEIGHT])
                p[S_WIDTH] = height * r; p[S_WIDTH + 1] = 1f; p[S_ASPECT] = Float.NaN
            }
        } else if (place.inFlexColumn && r > 0 && p[S_WIDTH + 1] == 1f && p[S_HEIGHT + 1] == 0f) { // NaN: false (both sizes set)
            // a column flex item with a px width (its cross size): the ratio gives its flex base size, which min- and
            // max-height then clamp (Flexbox §9.2.3.B, §9.3); Yoga's ratio would carry the clamped height back to the
            // width (`aspect-video w-[200px] min-h-[150px]`: 267 × 150, Chrome 200 × 150)
            // (clamped here: Yoga sizes an auto-height column from the unclamped bases and then shrinks a sibling by the
            // difference, a `min-h-[50px]` card under a `min-h-[150px]` one lost 37.5 px)
            var height = p[S_WIDTH] / r
            if (p[S_MAX_HEIGHT + 1] == 1f) height = minOf(height, p[S_MAX_HEIGHT])
            if (p[S_MIN_HEIGHT + 1] == 1f) height = maxOf(height, p[S_MIN_HEIGHT])
            p[S_HEIGHT] = height; p[S_HEIGHT + 1] = 1f; p[S_ASPECT] = Float.NaN
        }
        // Yoga's ratio is the border box's: a content-box box with padding or border (also `aspect-ratio: auto <ratio>`
        // under border-box, laid out content-box: dom/NNAutoRatio) gets the side a px size gives here, in the content box
        // (a row item `height: 10px; padding-top: 15px; aspect-ratio: 19` is 190 + 10 wide, Yoga's 475: WPT
        // flex-aspect-ratio-025), the px size clamped by its min-/max- first
        val ar = p[S_ASPECT]
        if (ar > 0 && s[NNProp.boxSizing].keyword == "content-box" && ratioEdges.any { ((s[it] as? NNStyleValue.Percent)?.value ?: s[it].number ?: 0.0) != 0.0 }) { // NaN: false; percentage edges too
            fun clamp(v: Float, lo: Int, hi: Int) = maxOf(minOf(v, if (p[hi + 1] == 1f) p[hi] else Float.POSITIVE_INFINITY), if (p[lo + 1] == 1f) p[lo] else 0f)
            if (p[S_HEIGHT + 1] == 1f && p[S_WIDTH + 1] == 0f) {
                p[S_WIDTH] = clamp(p[S_HEIGHT], S_MIN_HEIGHT, S_MAX_HEIGHT) * ar; p[S_WIDTH + 1] = 1f; p[S_ASPECT] = Float.NaN
            } else if (p[S_WIDTH + 1] == 1f && p[S_HEIGHT + 1] == 0f) {
                p[S_HEIGHT] = clamp(p[S_WIDTH], S_MIN_WIDTH, S_MAX_WIDTH) / ar; p[S_HEIGHT + 1] = 1f; p[S_ASPECT] = Float.NaN
            }
        }
        p[S_BOX_SIZING] = if (s[NNProp.boxSizing].keyword == "content-box") 1f else 0f
        // a px max-height transfers through the ratio to an auto width as its maximum (Sizing 4 §5.1; NNIntrinsic.
        // transferredMaxWidth): `max-h-[50px] aspect-[2/1]` over 200 px of content is 100 × 50 (WPT flex-aspect-ratio-039);
        // a percentage max-width is kept as it is; a row flex item's only when it does not grow and its flex basis is its
        // content (csswg 10997: WPT aspect-ratio-transferred-max-size; not a definite flex base size); not a grid item's
        // (Yoga's ratio carries its clamped height back to its stretched width; a max-width stops the stretch). iOS's twin.
        val ratio = float(s[NNProp.aspectRatio]) ?: 0f
        val maxH = s[NNProp.maxHeight].number
        val flexRow = place.flexOrGridItem && !place.gridItem && !place.inFlexColumn && !place.inBlockFlow
        val contentBasis = s[NNProp.flexBasis] == AUTO || s[NNProp.flexBasis] == NNStyleValue.Keyword("content")
        if (place.nonReplaced && !place.gridItem && ratio > 0 && s[NNProp.width] == AUTO && s[NNProp.height] == AUTO && maxH != null && p[S_MAX_WIDTH + 1] != 2f &&
            (!flexRow || (float(s[NNProp.flexGrow]) ?: 0f) == 0f && contentBasis)) {
            val t = maxOf(maxH, s[NNProp.minHeight].number ?: 0.0).toFloat() * ratio
            p[S_MAX_WIDTH] = if (p[S_MAX_WIDTH + 1] == 1f) minOf(p[S_MAX_WIDTH], t) else t; p[S_MAX_WIDTH + 1] = 1f
        }
        val inlineWrapper = inlineWrapper(s, place)
        for (i in 0 until 4) {
            // margins and paddings: percentages of the containing block's width on both axes, as in CSS; an inline-level
            // box's auto margins are 0 (CSS 2.1 §10.3.9: an `inline-block mx-auto` is not centred)
            val margin = s[edges[i]]
            length(p, S_MARGIN + 2 * i, w(if ((place.inlineAlign != null || place.atomic || place.floating || place.autoMarginsStretch && i % 2 == 0) && margin == AUTO ||
                inlineWrapper && i % 2 == 1) ZERO else margin))
            length(p, S_PADDING + 2 * i, w(s[paddings[i]]))
            p[S_BORDER + i] = float(s[borders[i]]) ?: 0f
            val inset = if (i % 2 == 1) h(rootPx(s[insets[i]])) else w(s[insets[i]])
            length(p, S_POSITION + 2 * i, if (i % 2 == 1 && place.autoHeightContainer && s[NNProp.position].keyword == "relative" &&
                inset is NNStyleValue.Percent) AUTO else inset)
        }
        // `w-fit` / `h-fit` (and min-/max-content) of an absolutely positioned box with both insets on that axis (`fixed
        // inset-0 m-auto w-fit h-fit`, a centred dialog): its content's size, not the space the insets leave (Sizing 3
        // §3.2; CSS 2.1 §10.3.7, §10.6.4: shrink-to-fit). Yoga stretches a box between two insets, so the end inset is
        // left out of its layout (a width then fits the space after the start inset); auto margins still centre it
        // (NNBox.autoMargins reads both insets). A block's fit-content height is its content's (its min- and max-content
        // heights are equal: the insets never cap it; Chrome 156 too, lab /ratiomin).
        val positioned = s[NNProp.position].keyword == "absolute" || s[NNProp.position].keyword == "fixed"
        // an auto size under an intrinsic max size (`max-height: fit-content`, cappedFit): the content's, at most the
        // stretched size (NNYoga.swift)
        val cappedHeight = cappedFit(s, false)
        val cappedWidth = cappedFit(s, true)
        val fitHeight = cappedHeight || positioned && intrinsicSize(s[NNProp.height]) && s[NNProp.top] != AUTO && s[NNProp.bottom] != AUTO
        if (fitHeight) length(p, S_POSITION + 2 * 3, AUTO)
        if (cappedWidth || positioned && intrinsicSize(s[NNProp.width]) && s[NNProp.left] != AUTO && s[NNProp.right] != AUTO) {
            length(p, S_POSITION + 2 * (if (s.isRTL) 0 else 2), AUTO)
        }
        val stretch = NNStyleValue.Keyword("stretch")
        if (cappedHeight) (h(rootPx(stretchFit(stretch, s, false, place))) as? NNStyleValue.Num)?.let { length(p, S_MAX_HEIGHT, it) }
        if (cappedWidth) (w(stretchFit(stretch, s, true, place)) as? NNStyleValue.Num)?.let { length(p, S_MAX_WIDTH, it) }
        // in the initial containing block, `top` and `bottom` with an auto height: as tall as the viewport leaves (Yoga
        // would stretch it over the root box, the page's content)
        // so is a positioned root element, and `left` and `right` with an auto width give its width (NNYoga.swift)
        val positionedRoot = place.isRoot && positioned
        val left = s[NNProp.left] as? NNStyleValue.Num
        val right = s[NNProp.right] as? NNStyleValue.Num
        if (positionedRoot && !intrinsicSize(s[NNProp.width]) && p[S_WIDTH + 1] == 0f && left != null && right != null) {
            fun pt(at: Int) = if (p[at + 1] == 1f) p[at] else 0f
            var margins = pt(S_MARGIN + 0) + pt(S_MARGIN + 4) // left, right
            if (p[S_BOX_SIZING] == 1f) margins += pt(S_PADDING + 0) + pt(S_PADDING + 4) + p[S_BORDER + 0] + p[S_BORDER + 2] // the content box's
            p[S_WIDTH] = maxOf(0f, (place.viewportWidth - left.value - right.value).toFloat() - margins)
            p[S_WIDTH + 1] = 1f
        }
        val top = rootPx(s[NNProp.top]) as? NNStyleValue.Num
        val bottom = rootPx(s[NNProp.bottom]) as? NNStyleValue.Num
        if ((place.initialBlock || positionedRoot) && !fitHeight && p[S_HEIGHT + 1] == 0f && top != null && bottom != null) {
            fun pt(at: Int) = if (p[at + 1] == 1f) p[at] else 0f
            var margins = pt(S_MARGIN + 2) + pt(S_MARGIN + 6) // top, bottom
            if (p[S_BOX_SIZING] == 1f) margins += pt(S_PADDING + 2) + pt(S_PADDING + 6) + p[S_BORDER + 1] + p[S_BORDER + 3] // the content box's
            p[S_HEIGHT] = maxOf(0f, (place.viewportHeight - top.value - bottom.value).toFloat() - margins)
            p[S_HEIGHT + 1] = 1f
        }
        p[S_POSITION_TYPE] = when (s[NNProp.position].keyword) {
            "absolute", "fixed" -> 2f
            "relative" -> 1f
            // its insets are where it sticks (NNScreen.updateSticky), not an offset from its place (CSS Position 3 §3.4):
            // at rest a `sticky top-14` box is where a static box would be, as in Chrome. iOS: NNYoga.swift (lockstep)
            "sticky" -> { for (i in 0 until 4) length(p, S_POSITION + 2 * i, AUTO); 1f }
            // a transform (`translate-y-*`; a filter, `backdrop-blur`, `will-change-transform`…: NNStacking.transformsBlock)
            // or layout/paint containment makes the box the containing block of its absolute descendants, as position
            // does (CSS Transforms 1 §2, Containment 2 §3.2): relative in Yoga, its insets ignored as a static box's are
            else -> if (!dev.nextnative.dom.NNStacking.transformsBlock(s, place.isRoot) && !NNContainment.isContainer(s.containment())) 0f else {
                for (i in 0 until 4) length(p, S_POSITION + 2 * i, AUTO)
                1f
            }
        }
        if ((place.splitDx != 0f || place.splitDy != 0f) && p[S_POSITION_TYPE] != 2f) {
            if (p[S_POSITION_TYPE] == 0f) { p[S_POSITION_TYPE] = 1f; for (i in 0 until 4) length(p, S_POSITION + 2 * i, AUTO) }
            for ((e, o, d) in listOf(Triple(0, 2, place.splitDx), Triple(1, 3, place.splitDy))) {
                if (d == 0f) continue
                val v = S_POSITION + 2 * e; val ov = S_POSITION + 2 * o
                if (p[v + 1] != 1f && p[ov + 1] == 1f) p[ov] -= d
                else { p[v] = (if (p[v + 1] == 1f) p[v] else 0f) + d; p[v + 1] = 1f }
            }
        }
        val scrolls = s[NNProp.overflowX].keyword.let { it == "auto" || it == "scroll" } ||
            s[NNProp.overflowY].keyword.let { it == "auto" || it == "scroll" }
        // (`overflow: clip` is not a scroll container: Yoga's visible keeps a column item's automatic minimum, Flexbox §4.5)
        p[S_OVERFLOW] = if (scrolls) 2f else if (s.isScrollContainer) 1f else 0f
        // rtl: flex rows, cross-axis start (a block's shrink-wrapped children) and static positions from the right
        p[S_DIRECTION] = if (s.isRTL) 2f else 1f
        NNYogaNative.apply(node, p)
    }

    /** A length mixing % and px that is linear in its basis (`calc(50% - 3px)`: 50, -3); null for others. iOS's twin. */
    fun linearPercent(v: NNStyleValue): Pair<Double, Double>? {
        if (v !is NNStyleValue.Lst) return null
        val b = NNEnvLength.resolve(v, 0.0) ?: return null
        val c = NNEnvLength.resolve(v, 100.0) ?: return null
        val e = NNEnvLength.resolve(v, 300.0) ?: return null
        return if (kotlin.math.abs(e - (3 * (c - b) + b)) < 0.001) Pair(c - b, b) else null
    }

    private val AUTO = NNStyleValue.Keyword("auto")
    private val ZERO = NNStyleValue.Num(0.0)
    private val FULL = NNStyleValue.Percent(100.0)

    private fun float(v: NNStyleValue): Float? = v.number?.toFloat()

    /** A length mixing % and px (`Lst([Percent, Num])`, or min()/max()/clamp() of a percentage: NNEnvLength) as px
     *  against `basis` (NaN: unknown, its percentages taken as 0; negative: not definite, auto). */
    /** A horizontal `stretch` size (`p`: width, min-width, max-width) as `apply` gives it to Yoga, in px (null: not
     *  stretch, or its containing block is not known yet): what the float pass narrows beside floats (NNFloats.avoid). */
    fun stretchWidth(p: NNProp, s: NNComputedStyle, place: Placement): Float? {
        if (!isStretch(s[p]) || place.blockWidth.isNaN()) return null
        return (mixed(stretchFit(s[p], s, true, place), place.blockWidth) as? NNStyleValue.Num)?.value?.toFloat()
    }

    private fun mixed(v: NNStyleValue, basis: Double): NNStyleValue {
        if (v !is NNStyleValue.Lst) return v
        if (basis < 0) return AUTO
        return NNEnvLength.resolve(v, if (basis.isNaN()) 0.0 else basis)?.let { NNStyleValue.Num(it) } ?: AUTO
    }

    private fun length(p: FloatArray, at: Int, v: NNStyleValue) {
        when (v) {
            is NNStyleValue.Num -> { p[at] = minOf(v.value, 1e9).toFloat(); p[at + 1] = 1f }
            is NNStyleValue.Percent -> { p[at] = v.value.toFloat(); p[at + 1] = 2f }
            is NNStyleValue.Keyword -> {
                val px = calcPx(v.value)
                if (px != null) { p[at] = px.toFloat(); p[at + 1] = 1f } else { p[at] = 0f; p[at + 1] = 0f } // auto, none, normal
            }
            else -> { p[at] = 0f; p[at + 1] = 0f }
        }
    }

    /** `env(safe-area-inset-*)` values (CSS px; the screen's viewport already excludes the system bars, as iOS's
     *  safe area does, so they are 0 unless the environment says otherwise). */
    @JvmField var safeArea: DoubleArray = DoubleArray(4)

    /** A `calc()` the converter left as text (`calc(24px + env(safe-area-inset-top))`, Tailwind's
     *  `pt-[calc(env(safe-area-inset-top)+1.5rem)]`) when it adds and subtracts only px, rem and safe-area insets;
     *  null otherwise (percentages need Yoga's calc, which it has not). */
    fun calcPx(text: String): Double? {
        if (!text.startsWith("calc(") || !text.endsWith(")")) return null
        val body = text.substring(5, text.length - 1).replace("(", " ( ").replace(")", " ) ")
        var total = 0.0
        var sign = 1.0
        val tokens = body.split(' ', '\t').filter { it.isNotEmpty() }
        var i = 0
        while (i < tokens.size) {
            val t = tokens[i]
            when {
                t == "+" -> sign = 1.0
                t == "-" -> sign = -1.0
                t == "env" && i + 3 < tokens.size && tokens[i + 1] == "(" -> {
                    val side = listOf("top", "right", "bottom", "left").indexOfFirst { tokens[i + 2].endsWith("inset-$it") }
                    if (side < 0) return null
                    total += sign * safeArea[side]
                    i += 3 // env ( name )
                }
                t.endsWith("px") -> total += sign * (t.dropLast(2).toDoubleOrNull() ?: return null)
                t.endsWith("rem") -> total += sign * 16 * (t.dropLast(3).toDoubleOrNull() ?: return null)
                t.toDoubleOrNull() == 0.0 -> {}
                else -> return null
            }
            i++
        }
        return total
    }

    private fun flexDirection(k: String?): Int = when (k) {
        "column" -> DIR_COLUMN
        "column-reverse" -> DIR_COLUMN_REVERSE
        "row-reverse" -> DIR_ROW_REVERSE
        else -> DIR_ROW
    }

    private fun wrap(k: String?): Int = when (k) {
        "wrap" -> 1
        "wrap-reverse" -> 2
        else -> 0
    }

    /** justify-content's keyword with its logical and physical positions made flex-relative (CSS Align 3 §5.1, §4.4;
     *  Flexbox §9.5): `start`/`end` are the writing mode's ends of the main axis, so flex-end/flex-start in a reversed
     *  container; `left`/`right` are the row's physical sides and behave as `start` in a column. iOS: NNYoga.flexJustify. */
    fun flexJustify(s: NNComputedStyle): String? {
        var k = s[NNProp.justifyContent].keyword?.let(::unsafe) ?: return null
        val dir = s[NNProp.flexDirection].keyword ?: "row"
        if (k == "left" || k == "right") k = if (dir.startsWith("column") || (k == "left") != s.isRTL) "start" else "end"
        if (k == "start" || k == "end") k = if ((k == "start") != dir.endsWith("reverse")) "flex-start" else "flex-end"
        return k
    }

    /** An alignment keyword without its `safe ` (the converter's `safe center`; apply's S_SAFE_ALIGN places it). */
    fun unsafe(k: String): String = if (k.startsWith("safe ")) k.substring(5) else k

    private fun justify(k: String?): Int = when (k) {
        "center" -> 1
        "flex-end", "end" -> 2
        "space-between" -> 3
        "space-around" -> 4
        "space-evenly" -> 5
        else -> 0
    }

    fun align(k: String?, normal: Int): Int = when (k?.let(::unsafe)) {
        "flex-start", "start", "self-start" -> ALIGN_FLEX_START
        "center" -> ALIGN_CENTER
        "flex-end", "end", "self-end" -> ALIGN_FLEX_END
        "stretch" -> ALIGN_STRETCH
        "baseline" -> ALIGN_BASELINE
        "space-between" -> ALIGN_SPACE_BETWEEN
        "space-around" -> ALIGN_SPACE_AROUND
        "space-evenly" -> ALIGN_SPACE_EVENLY
        else -> normal // normal, auto
    }
}

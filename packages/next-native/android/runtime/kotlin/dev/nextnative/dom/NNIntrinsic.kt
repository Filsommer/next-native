// CSS sizing rules Yoga does not have, the port of ios/Runtime/DOM/NNIntrinsic.swift: the min-content width behind
// `min-width: auto` of flex items (a flex item never shrinks below its longest word), vertical margin collapsing in
// block flow (siblings, parent and child, empty blocks), and the line box around an inline-block alone on its line.

package dev.nextnative.dom

import dev.nextnative.forms.NNControl
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNContainment
import dev.nextnative.style.NNEnvLength
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

object NNIntrinsic {
    /** Min-content width of a box's border box (hosted views count as compressible: 0; an image only with a percentage
     *  width or max-width, else its natural width: Sizing 3 §5.2.2).
     *  `ownWidth: false` ignores the box's own specified width (table cells: a column can be narrower than it); `ratio:
     *  false` its aspect-ratio's width (its content's alone: `ratioFloor`). */
    fun minContentWidth(box: NNBox, ownWidth: Boolean = true, ratio: Boolean = true): Float {
        val s = if (box.isAnonymous) null else box.animatedStyle ?: box.style ?: box.owner?.style
        val edges = horizontalEdges(s)
        // a compressible replaced element's px width under a percentage max-width: min(width, the max-width resolved
        // against 0) = 0 (Sizing 3 §5.2.2; next/image's `width=544` presentational width under preflight's `max-w-full`:
        // starter-blog's cards shrink with their flex line on the iPhone, as in Chrome)
        if (box.kind == NNBox.Kind.IMAGE && ownWidth && s?.get(NNProp.width)?.number != null && s[NNProp.maxWidth].let { it is NNStyleValue.Percent || it is NNStyleValue.Lst }) return edges
        // its specified width, in its box-sizing (a content-box one adds its padding and border)
        if (ownWidth) s?.get(NNProp.width)?.number?.let { return it.toFloat() + if (s[NNProp.boxSizing].keyword == "content-box") edges else 0f }
        // `width: max-content` contributes its max-content as its min-content too (Sizing 3 §5.2; WPT
        // grid-max-content-size-with-max-content-item; the Swift twin's)
        if (ownWidth && s?.get(NNProp.width)?.keyword == "max-content") return maxContentWidth(box, ownWidth = false)
        if (box.sizeContainment != 0) return edges + containedWidth(s) // sized as if empty in its width (or contain-intrinsic-width's)
        if (ratio) ratioWidth(box, s, ownWidth)?.let { return ratioFloor(box, s!!, it) }
        return when (box.kind) {
            // its atomic inlines are pieces of their own; a block that does not wrap has no break opportunity, around them
            // either: each of its lines (one per forced break) its text at max-content and its atomics at their min-content
            // contributions, the widest (NNIntrinsic.swift)
            NNBox.Kind.TEXT -> if (box.text?.wraps == false) {
                // (never laid out: nothing placed yet to move, a measurement sizes them first)
                if (!box.text!!.atomicsSized && box.items.isNotEmpty()) box.measureContent(-1f, false, -1f)
                box.text!!.nowrapWidth { contribution(box.items[it], minContentWidth(box.items[it])) } + edges
            } else
                max(box.text?.minContentWidth ?: 0f, box.items.maxOfOrNull { contribution(it, minContentWidth(it)) } ?: 0f) + edges
            NNBox.Kind.GRID -> (box.gridStyle?.let { NNGridLayout.minContentWidth(it, box.items.filter { i -> !i.isOutOfFlow }) } ?: 0f) + edges
            // a compressible replaced element (a percentage width or max-width: Tailwind's preflight `max-width: 100%`)
            // contributes 0; another its natural width (a block <img> in a `width: min-content` box was 0 wide and not
            // drawn: WPT css-box/margin-trim/block-container-replaced-block*, wpt-remeasure-2 §3)
            NNBox.Kind.IMAGE -> if (listOf(s?.get(NNProp.width), s?.get(NNProp.maxWidth)).any { it is NNStyleValue.Percent || it is NNStyleValue.Lst }) edges
                // (through its ratio from a px height: `h-[100px] w-max` of a 200 × 200 picture is 100, WPT intrinsic-size-022)
                // (or a definite percentage height: WPT intrinsic-percent-replaced-026)
                else java.lang.Float.intBitsToFloat((box.measureContent(-1f, false, pictureHeight(box, s)) ushr 32).toInt()) + edges
            NNBox.Kind.HOSTED, NNBox.Kind.WEB, NNBox.Kind.NATIVE, NNBox.Kind.VIRTUAL, NNBox.Kind.TABLE_PART -> edges
            NNBox.Kind.TABLE -> (box.table?.minContentWidth ?: 0f) + edges
            // A field sized against its parent contributes only its edges to that parent's minimum
            // (Sizing 3 §5.2.2). Keep the intrinsic suggestion for the field itself and for auto widths.
            NNBox.Kind.CONTROL -> {
                val el = box.owner
                val width = s?.get(NNProp.width)
                if (el?.platformLook != null && (width is NNStyleValue.Percent || width is NNStyleValue.Lst)) return edges
                if (ownWidth && width is NNStyleValue.Percent && el != null) {
                    if (el.tag == "textarea" || el.tag == "select") return edges
                    if (el.tag == "input") when (NNControl.inputType(el)) {
                        "text", "search", "tel", "url", "email", "password", "number", "file", "range" -> return edges
                    }
                }
                (box.controlSize?.get(0) ?: 0f) + edges
            }
            NNBox.Kind.CONTAINER -> {
                val row = s?.let {
                    (it.display == "flex" || it.display == "inline-flex") && !(it[NNProp.flexDirection].keyword ?: "row").startsWith("column") &&
                        it[NNProp.flexWrap].keyword == "nowrap"
                } ?: false
                val widths = box.items.filter { !it.isOutOfFlow || it.floatSide != null }.map { fixedFlexSize(it, contribution(it, minContentWidth(it)), s) } // absolute boxes take no room (floats do)
                val gap = (s?.get(NNProp.columnGap)?.number ?: 0.0).toFloat() * max(widths.size - 1, 0)
                max(if (row) widths.sum() + gap else widths.maxOrNull() ?: 0f, legendWidth(box) { b -> minContentWidth(b) }) + edges
            }
        }
    }

    /** A non-replaced box with an aspect-ratio, an auto width and a px height: both its intrinsic widths are the width the
     *  ratio transfers from that height after its px min-/max-height, in its box-sizing box (Sizing 4 §5.1; WPT
     *  intrinsic-size-013). Its border box; null otherwise. `ownWidth: false` (a flex item's content size suggestion,
     *  Flexbox §4.5) whatever its width (WPT flex-aspect-ratio-054); a percentage width (or one mixing % and px) is
     *  cyclic in a contribution and behaves as auto there (Sizing 3 §5.2.1; WPT grid-aspect-ratio-025). iOS's twin. */
    private fun ratioWidth(box: NNBox, s: NNComputedStyle?, ownWidth: Boolean = true): Float? {
        if (s == null || !(box.kind == NNBox.Kind.CONTAINER || box.kind == NNBox.Kind.TEXT)) return null
        val w = s[NNProp.width]
        if (ownWidth && w != NNStyleValue.Keyword("auto") && !(w is NNStyleValue.Percent || w is NNStyleValue.Lst && w.items.any { it is NNStyleValue.Percent })) return null
        val r = s[NNProp.aspectRatio].number?.takeIf { it > 0 } ?: return null
        // (a percentage of a definite height too: WPT intrinsic-size-006; the Swift twin's)
        val b = ratioBasisHeight(s, s[NNProp.height].number ?: definitePercentHeight(box, s[NNProp.height]) ?: return null) ?: return null
        return (b * r).toFloat() + if (s[NNProp.boxSizing].keyword == "content-box") horizontalEdges(s) else 0f
    }

    /** The ratio's width `w` floored by the box's automatic minimum, its content's min-content width capped by its px
     *  max-width (Sizing 4 §5.1; WPT block-aspect-ratio-056). iOS's twin. */
    private fun ratioFloor(box: NNBox, s: NNComputedStyle, w: Float): Float {
        if (s[NNProp.minWidth] != NNStyleValue.Keyword("auto") || s.isScrollContainer) return w
        var floor = minContentWidth(box, ownWidth = false, ratio = false)
        s[NNProp.maxWidth].number?.let { floor = minOf(floor, it.toFloat() + if (s[NNProp.boxSizing].keyword == "content-box") horizontalEdges(s) else 0f) }
        return maxOf(w, floor)
    }

    /** A picture's definite height for its ratio: a px height, or a percentage of a definite container height
     *  (`definitePercentHeight`); -1 otherwise. iOS's twin. */
    /** An auto height between a definite min- or max-height is the natural height clamped by them: they transfer to the
     *  width through the ratio too (Sizing 4 §5.1; WPT image-nested-within-definite-column-flexbox). iOS's twin. */
    private fun pictureHeight(box: NNBox, s: NNComputedStyle?): Float {
        if (s == null) return -1f
        fun px(v: NNStyleValue): Double? = v.number ?: definitePercentHeight(box, v)
        val lo = px(s[NNProp.minHeight]); val hi = px(s[NNProp.maxHeight])
        var h = px(s[NNProp.height]) ?: (if (lo != null || hi != null)
            java.lang.Float.intBitsToFloat((box.measureContent(-1f, false, -1f) and 0xffffffffL).toInt()).toDouble() else null) ?: return -1f
        if (hi != null) h = minOf(h, hi)
        if (lo != null) h = maxOf(h, lo)
        return h.toFloat()
    }

    /** A fieldset's rendered legend (NNBox.isLegend: out of its content's flow) at its intrinsic margin width: the
     *  fieldset is at least that wide, as Blink's fieldset min/max sizes (HTML §15.3.13); 0 without one. iOS's twin. */
    /** (Up to a whole CSS px: Yoga rounds the fieldset to the device-pixel grid, to the nearest; a fraction less than the
     *  legend's max-content wraps its last word.) */
    private fun legendWidth(box: NNBox, width: (NNBox) -> Float): Float =
        box.items.firstOrNull { it.isLegend }?.let { kotlin.math.ceil(width(it) + horizontalMargins(it) - 0.001f) } ?: 0f

    /** The content width of a box with size or inline-size containment: `contain-intrinsic-width` (CSS Sizing 4 §5.1). */
    fun containedWidth(s: NNComputedStyle?): Float = (s?.get(NNProp.containIntrinsicWidth)?.number ?: 0.0).toFloat()

    /** Max-content width of a box's border box (CSS Sizing 3 §5.1): its content laid out without a width (a text's
     *  widest line, a picture's natural width, a flex row's items side by side). `ownWidth: false` ignores the box's
     *  own specified width. */
    fun maxContentWidth(box: NNBox, ownWidth: Boolean = true): Float {
        val s = if (box.isAnonymous) null else box.animatedStyle ?: box.style ?: box.owner?.style
        val edges = horizontalEdges(s)
        if (ownWidth) s?.get(NNProp.width)?.number?.let { return it.toFloat() + if (s[NNProp.boxSizing].keyword == "content-box") edges else 0f }
        if (ownWidth && s?.get(NNProp.width)?.keyword == "min-content") return minContentWidth(box, ownWidth = false) // (and `w-min` its min-content as its max-content)
        if (box.sizeContainment != 0) return edges + containedWidth(s)
        ratioWidth(box, s, ownWidth)?.let { return ratioFloor(box, s!!, it) }
        return when (box.kind) {
            NNBox.Kind.CONTAINER -> {
                val row = s?.let { (it.display == "flex" || it.display == "inline-flex") && !(it[NNProp.flexDirection].keyword ?: "row").startsWith("column") } ?: false
                val items = box.items.filter { !it.isOutOfFlow }
                val widths = items.map { fixedFlexSize(it, contribution(it, maxContentWidth(it)), if (row) s else null) }
                val columns = if (!row && s != null) wrappedColumns(s, items, widths) else null
                val gap = (s?.get(NNProp.columnGap)?.number ?: 0.0).toFloat() * max(widths.size - 1, 0)
                max(columns ?: if (row) widths.sum() + gap else max(widths.maxOrNull() ?: 0f, floatRows(box)), legendWidth(box) { b -> maxContentWidth(b) }) + edges
            }
            NNBox.Kind.TABLE_PART -> edges
            NNBox.Kind.IMAGE -> java.lang.Float.intBitsToFloat((box.measureContent(-1f, false, pictureHeight(box, s)) ushr 32).toInt()) + edges
            else -> java.lang.Float.intBitsToFloat((box.measureContent(-1f, false, -1f) ushr 32).toInt()) + edges
        }
    }

    /** A block container's floats side by side at their max-content margin widths (CSS 2.1 §10.3.5; Blink's block
     *  min/max sizes): a row runs until an in-flow box or a float that clears. The float pass's spacer counts them only
     *  in a content-sized root; a percentage-width flex item holding floats needs them too (WPT col-wrap-015). */
    private fun floatRows(box: NNBox): Float {
        var run = 0f
        var widest = 0f
        for (item in box.items) {
            if (item === box.floatSpacer) continue
            if (item.floatSide != null) {
                if ((item.owner?.style?.get(NNProp.clear)?.keyword ?: "none") != "none") run = 0f
                run += maxContentWidth(item) + horizontalMargins(item)
                widest = max(widest, run)
            } else if (!item.isOutOfFlow) run = 0f
        }
        return widest
    }

    /** A column-wrap flex container's max-content width (Flexbox §9.9.1): its items broken into columns by its px height
     *  (each item's hypothetical height: a px flex-basis or height clamped by px min/max-heights, else its last laid-out
     *  height), the columns' widest items and the column gaps summed (`w-max flex-col flex-wrap h-[100px]` of three
     *  40 px items was one column wide). null when it is not one, or its height is not a px length. */
    private fun wrappedColumns(s: NNComputedStyle, items: List<NNBox>, widths: List<Float>): Float? {
        if (!(s.display == "flex" || s.display == "inline-flex") || s[NNProp.flexWrap].keyword == "nowrap") return null
        val height = s[NNProp.height].number ?: return null
        fun px(st: NNComputedStyle?, p: NNProp): Float? = st?.get(p)?.number?.toFloat()
        fun vertical(st: NNComputedStyle?): Float =
            listOf(NNProp.paddingTop, NNProp.paddingBottom, NNProp.borderTopWidth, NNProp.borderBottomWidth).sumOf { (px(st, it) ?: 0f).toDouble() }.toFloat()
        val limit = height.toFloat() - if (s[NNProp.boxSizing].keyword == "content-box") 0f else vertical(s)
        val rowGap = px(s, NNProp.rowGap) ?: 0f
        var total = 0f; var columns = 0; var used = 0f; var widest = 0f; var open = false
        for ((item, width) in items.zip(widths)) {
            val st = if (item.isAnonymous) null else item.animatedStyle ?: item.owner?.style
            var h = px(st, NNProp.flexBasis) ?: px(st, NNProp.height)?.let { it + if (st?.get(NNProp.boxSizing)?.keyword == "content-box") vertical(st) else 0f }
                ?: maxOf(item.layoutFrame[3], 0f)
            px(st, NNProp.maxHeight)?.let { h = minOf(h, it) }
            px(st, NNProp.minHeight)?.let { h = maxOf(h, it) }
            h += (px(st, NNProp.marginTop) ?: 0f) + (px(st, NNProp.marginBottom) ?: 0f)
            if (open && used + rowGap + h > limit) { total += widest; columns += 1; used = 0f; widest = 0f; open = false }
            used += (if (open) rowGap else 0f) + h; widest = maxOf(widest, width); open = true
        }
        if (open) { total += widest; columns += 1 }
        return total + (s[NNProp.columnGap].number ?: 0.0).toFloat() * max(columns - 1, 0)
    }

    /** `width`/`min-width`/`max-width: min-content | max-content` and `min-width: fit-content` (CSS Sizing 3 §3.2, §5.3;
     *  Yoga has none): the box's intrinsic widths from its synced content, set on its node in its box-sizing box after
     *  each sync; with a preferred aspect ratio (a picture's, `aspect-ratio`) and a definite height, the width the ratio
     *  gives it (Sizing 4 §5.1). `width: fit-content` stays shrink-to-fit by alignment (NNDocument.placement). */
    fun hasSizingKeyword(s: NNComputedStyle): Boolean =
        isIntrinsic(s[NNProp.width]) || isIntrinsic(s[NNProp.minWidth]) || isIntrinsic(s[NNProp.maxWidth]) || s[NNProp.minWidth].keyword == "fit-content"

    private fun isIntrinsic(v: NNStyleValue): Boolean = v is NNStyleValue.Keyword && (v.value == "min-content" || v.value == "max-content")

    fun applySizingKeywords(box: NNBox, s: NNComputedStyle) {
        val inset = if (s[NNProp.boxSizing].keyword == "content-box") horizontalEdges(s) else 0f // border box -> its box-sizing box
        // a ratio and a definite height: both intrinsic widths are the width it transfers (a picture's natural ratio)
        val h = s[NNProp.height].number
        val transferred: Float? = when {
            box.kind == NNBox.Kind.IMAGE || box.kind == NNBox.Kind.HOSTED -> {
                // (a px height, or a percentage of a definite one: WPT replaced-aspect-ratio-stretch-fit-003)
                val ph = h?.toFloat() ?: if (s[NNProp.height] is NNStyleValue.Percent) pictureHeight(box, s) else -1f
                if (ph < 0) null else java.lang.Float.intBitsToFloat((box.measureContent(-1f, false, ph) ushr 32).toInt()) + horizontalEdges(s) - inset
            }
            h == null -> null
            // (the height min-/max-height leave: WPT block-aspect-ratio-032's `width: min-content; height: 300px; max-height: 25px`)
            else -> s[NNProp.aspectRatio].number?.takeIf { it > 0 }?.let { r -> ratioBasisHeight(s, h)?.let { (it * r).toFloat() } }
        }
        var minC = Float.NaN
        var maxC = Float.NaN
        fun lo(): Float { if (minC.isNaN()) minC = transferred?.let { it + inset } ?: minContentWidth(box, false); return minC }
        fun hi(): Float { if (maxC.isNaN()) maxC = transferred?.let { it + inset } ?: maxContentWidth(box, false); return max(maxC, lo()) }
        fun px(v: NNStyleValue): Float? = when {
            v is NNStyleValue.Keyword && v.value == "min-content" -> lo() - inset
            v is NNStyleValue.Keyword && v.value == "max-content" -> hi() - inset
            else -> null
        }
        px(s[NNProp.width])?.let { NNYogaNative.set(box.yoga, NNYogaNative.SET_WIDTH, 0, max(it, 0f)) }
        // `min-width: fit-content` (`min-w-fit`): its max-content (the available width that would cap it is not known here)
        (if (s[NNProp.minWidth].keyword == "fit-content") hi() - inset else px(s[NNProp.minWidth]))?.let { NNYogaNative.set(box.yoga, NNYogaNative.SET_MIN_WIDTH, 0, max(it, 0f)) }
        px(s[NNProp.maxWidth])?.let { NNYogaNative.set(box.yoga, NNYogaNative.SET_MAX_WIDTH, 0, max(it, 0f)) }
    }

    /** A percentage height as px against the box's container (its parent element) when that container's height is a px
     *  length, null otherwise: of its content box (a border-box height less its vertical padding and border). */
    /** The content-box height of a flex item with an auto height that a single-line row container of px height stretches
     *  (Flexbox §9.4 step 11; definite then, §9.8): the container's content height less the item's px margins, padding
     *  and border, clamped by its px min- and max-height; null otherwise. */
    fun stretchedContentHeight(box: NNBox, s: NNComputedStyle): Double? {
        if (s[NNProp.height] != NNStyleValue.Keyword("auto") || s[NNProp.marginTop] == NNStyleValue.Keyword("auto") ||
            s[NNProp.marginBottom] == NNStyleValue.Keyword("auto")) return null
        val ps = box.parentBox?.animatedStyle ?: box.owner?.parent?.style ?: return null
        if (ps.display != "flex" && ps.display != "inline-flex") return null
        if ((ps[NNProp.flexDirection].keyword ?: "row").startsWith("column") || (ps[NNProp.flexWrap].keyword ?: "nowrap") != "nowrap") return null
        // (a px height, or a percentage of a definite one: definite too, Flexbox §9.8; WPT
        // flexbox-definite-cross-size-constrained-percentage: a 60 × 60 picture in a `height: 50%` row of 50 px is 25 × 25)
        var h = ps[NNProp.height].number ?: box.parentBox?.let { definitePercentHeight(it, ps[NNProp.height]) } ?: return null
        val align = s[NNProp.alignSelf].keyword?.takeIf { it != "auto" } ?: ps[NNProp.alignItems].keyword ?: "normal"
        if (align != "stretch" && align != "normal") return null
        fun vertical(st: NNComputedStyle) = arrayOf(NNProp.paddingTop, NNProp.paddingBottom, NNProp.borderTopWidth, NNProp.borderBottomWidth).sumOf { st[it].number ?: 0.0 }
        if (ps[NNProp.boxSizing].keyword != "content-box") h -= vertical(ps)
        h -= (s[NNProp.marginTop].number ?: 0.0) + (s[NNProp.marginBottom].number ?: 0.0)
        val edges = if (s[NNProp.boxSizing].keyword == "content-box") 0.0 else vertical(s) // min/max-height in the box-sizing box
        s[NNProp.maxHeight].number?.let { h = minOf(h, it + edges) }
        s[NNProp.minHeight].number?.let { h = maxOf(h, it + edges) }
        return maxOf(0.0, h - vertical(s))
    }

    /** The maximum width a non-replaced box's aspect-ratio transfers from its px max-height (Sizing 4 §5.1), in its
     *  box-sizing box; null without one. NNYoga.apply sets it as the node's max-width. iOS's twin. */
    fun transferredMaxWidth(box: NNBox, s: NNComputedStyle): Float? {
        if (box.kind != NNBox.Kind.CONTAINER && box.kind != NNBox.Kind.TEXT || s[NNProp.width] != NNStyleValue.Keyword("auto") || s[NNProp.height] != NNStyleValue.Keyword("auto")) return null
        val r = s[NNProp.aspectRatio].number?.takeIf { it > 0 } ?: return null
        val m = s[NNProp.maxHeight].number ?: return null
        return (maxOf(m, s[NNProp.minHeight].number ?: 0.0) * r).toFloat()
    }

    fun definitePercentHeight(box: NNBox, v: NNStyleValue?): Double? {
        if (v !is NNStyleValue.Percent) return null
        // (the parent element's style: a flex item's minimum is set before its container's box holds it)
        val ps = box.parentBox?.animatedStyle ?: box.owner?.parent?.style ?: return null
        // (a flex item stretched to a definite height: its content height, Flexbox §9.8)
        // (a percentage of a definite percentage height: that one resolved first, CSS 2.1 §10.5)
        val pv = ps[NNProp.height]
        val parent = box.parentBox
        if (pv is NNStyleValue.Percent && parent != null) {
            var ph = definitePercentHeight(parent, pv)
            if (ph != null) {
                if (ps[NNProp.boxSizing].keyword != "content-box") for (q in arrayOf(NNProp.paddingTop, NNProp.paddingBottom, NNProp.borderTopWidth, NNProp.borderBottomWidth)) ph = ph!! - (ps[q].number ?: 0.0)
                return v.value / 100 * maxOf(ph!!, 0.0)
            }
        }
        val ratioHeight = (box.parentBox?.owner ?: box.owner?.parent)?.let { ratioGivenHeight(it, ps) }
        var h = ps[NNProp.height].number ?: ratioHeight ?: return box.parentBox?.let { stretchedContentHeight(it, ps) }?.let { v.value / 100 * it }
        if (ps[NNProp.boxSizing].keyword != "content-box") {
            for (q in arrayOf(NNProp.paddingTop, NNProp.paddingBottom, NNProp.borderTopWidth, NNProp.borderBottomWidth)) h -= ps[q].number ?: 0.0
        }
        return v.value / 100 * maxOf(h, 0.0)
    }

    /** The height (its box-sizing box) the aspect-ratio of `el` (style `s`) gives its auto height from a px width, definite
     *  before any layout (Sizing 4 §5.1: `w-[200px] aspect-[2/1]` over `h-full` boxes, WPT intrinsic-percent-replaced-016),
     *  both within px limits. null where only the layout knows it: a limit of another kind (`max-w-full`), a flex or grid
     *  item that may be flexed or stretched (NNDocument.isDefiniteHeight, stretchedContentHeight), a table or inline box
     *  (none). iOS's twin. */
    fun ratioGivenHeight(el: NNElement, s: NNComputedStyle): Double? {
        if (s[NNProp.height].keyword != "auto") return null
        val r = s[NNProp.aspectRatio].number ?: return null
        var w = s[NNProp.width].number ?: return null
        if (!(r > 0) || s.display == "inline" || s.display.startsWith("table")) return null
        for (p in arrayOf(NNProp.minWidth, NNProp.maxWidth, NNProp.minHeight, NNProp.maxHeight)) {
            if (s[p].number == null && s[p].keyword != "auto" && s[p].keyword != "none") return null
        }
        val position = s[NNProp.position].keyword
        if (position != "absolute" && position != "fixed") {
            var parent = el.parent
            while (parent != null && parent.style?.display == "contents") parent = parent.parent
            val ps = parent?.style
            val align = s[NNProp.alignSelf].keyword?.takeIf { it != "auto" } ?: ps?.get(NNProp.alignItems)?.keyword ?: "normal"
            // (grid `normal` is start for a ratio box, Grid §6.2; a flex row's stretches it)
            when (ps?.display) {
                "grid", "inline-grid" -> if (align == "stretch") return null
                "flex", "inline-flex" -> if (align == "stretch" || align == "normal" || (s[NNProp.flexGrow].number ?: 0.0) != 0.0 ||
                    (s[NNProp.flexShrink].number ?: 1.0) != 0.0 || s[NNProp.flexBasis].keyword != "auto" ||
                    (ps[NNProp.flexDirection].keyword ?: "row").startsWith("column")) return null
            }
        }
        s[NNProp.maxWidth].number?.let { w = minOf(w, it) }
        s[NNProp.minWidth].number?.let { w = maxOf(w, it) }
        if (s[NNProp.boxSizing].keyword != "content-box") w = maxOf(w, horizontalEdges(s).toDouble())
        var h = w / r
        s[NNProp.maxHeight].number?.let { h = minOf(h, it) }
        s[NNProp.minHeight].number?.let { h = maxOf(h, it) }
        return h
    }

    /** The automatic minimum width of a box whose width its aspect-ratio gives (an auto width, a px height; Sizing 4
     *  §5.1): a non-replaced block-level, absolutely positioned, floating or inline-block box with `min-width: auto` and
     *  visible overflow is never narrower than its min-content (capped by its px max-width); its node's min-width, set
     *  after each sync (WPT block-aspect-ratio-056: a 1/2 box 100 px tall over a 100 px wide child is 100 × 100).
     *  Flex and grid items have their own minimums. */
    fun applyRatioMinWidth(box: NNBox, s: NNComputedStyle, place: dev.nextnative.layout.NNYoga.Placement) {
        if (box.kind != NNBox.Kind.CONTAINER && box.kind != NNBox.Kind.TEXT || place.flexOrGridItem || s.clips) return
        // (or an intrinsic width keyword: the ratio's width is its min-/max-content there, floored the same; WPT intrinsic-size-010)
        if (s[NNProp.minWidth].keyword != "auto" || s[NNProp.width].keyword != "auto" && !dev.nextnative.layout.NNYoga.intrinsicSize(s[NNProp.width]) ||
            !((s[NNProp.aspectRatio].number ?: 0.0) > 0) || s[NNProp.height].number == null) return
        val contentBox = s[NNProp.boxSizing].keyword == "content-box"
        // (its content's min-content, not the ratio's width: a percentage max-width still caps that, WPT intrinsic-percent-non-replaced-007)
        var minimum = minContentWidth(box, ownWidth = false, ratio = false)
        s[NNProp.maxWidth].number?.let { minimum = min(minimum, it.toFloat() + if (contentBox) horizontalEdges(s) else 0f) }
        if (contentBox) minimum -= horizontalEdges(s)
        NNYogaNative.set(box.yoga, NNYogaNative.SET_MIN_WIDTH, 0, max(minimum, 0f))
    }

    /** An item's intrinsic size contribution (CSS Sizing 3 §5.1): its min- or max-content border box `size` clamped by
     *  its px max-width and min-width (in its box-sizing), plus its margins. A `flex-1 max-w-[100px]` item over 500 px of
     *  content gave its content-sized row a 550 px minimum (Chrome 150). A table is never narrower than its min-content
     *  (CSS Tables 3 §3.9.3: a `max-width: 50px` table over a 200 px cell is 200 wide, so is its `min-content` parent). */
    /** A row flex item that neither grows nor shrinks is its px flex basis wide whatever its content (Flexbox §9.9.1: its
     *  contribution is at most and at least its flex base size), clamped by its px min-/max-width or its automatic minimum, plus its margins
     *  (WPT gap-019). One that grows but does not shrink contributes at least its basis (Chrome 158, min- and max-content:
     *  a `w-max` row over an empty `flex: 1 0 100px` item is 100 wide). `c` otherwise. `container`: the row's style (null:
     *  not a row flex container). iOS's twin. */
    private fun fixedFlexSize(item: NNBox, c: Float, container: NNComputedStyle?): Float {
        val cs = container ?: return c
        if (!(cs.display == "flex" || cs.display == "inline-flex") || (cs[NNProp.flexDirection].keyword ?: "row").startsWith("column")) return c
        val s = (if (item.isAnonymous) null else item.animatedStyle ?: item.style ?: item.owner?.style) ?: return c
        if (item.isOutOfFlow) return c
        val basis = s[NNProp.flexBasis].number ?: return c
        // (Flexbox §9.9.1 as Chrome: an item that cannot grow contributes at most its flex base size, one that cannot
        // shrink at least it: WPT css-flexbox/intrinsic-size/row-004; the Swift twin's)
        val grows = (s[NNProp.flexGrow].number ?: 0.0) != 0.0
        val shrinks = (s[NNProp.flexShrink].number ?: 1.0) != 0.0
        if (grows && shrinks) return c
        val size = contribution(item, basis.toFloat() + if (s[NNProp.boxSizing].keyword == "content-box") horizontalEdges(s) else 0f)
        if (grows) return max(c, size)
        val capped = if (shrinks) min(c, size) else size
        // its automatic minimum still floors it (WPT intrinsic-size/row-006: `flex: 0 0 0px` over 80 px of content and
        // 10 px borders contributes 100)
        if (s[NNProp.minWidth] != NNStyleValue.Keyword("auto") || s.isScrollContainer) return capped
        return max(capped, contribution(item, minContentWidth(item)))
    }

    fun contribution(item: NNBox, size: Float): Float {
        val s = if (item.isAnonymous) null else item.animatedStyle ?: item.style ?: item.owner?.style
        val extra = if (s?.get(NNProp.boxSizing)?.keyword == "content-box") horizontalEdges(s) else 0f
        var w = size
        val maxW = s?.get(NNProp.maxWidth)?.number
        if (maxW != null) w = min(w, maxW.toFloat() + extra) else s?.let { keywordWidth(item, it[NNProp.maxWidth]) }?.let { w = min(w, it) }
        val minW = s?.get(NNProp.minWidth)?.number
        if (minW != null) w = max(w, minW.toFloat() + extra) else s?.let { keywordWidth(item, it[NNProp.minWidth]) }?.let { w = max(w, it) }
        if (item.kind == NNBox.Kind.TABLE && w < size) w = max(w, minContentWidth(item))
        return w + horizontalMargins(item)
    }

    /** A `min-width` / `max-width` of `min-content`, `max-content` or `fit-content` as the item's border box (its content's
     *  intrinsic width, its own width ignored; fit-content as max-content, as `applySizingKeywords` sets it): it clamps the
     *  item's contributions too (CSS Sizing 3 §5.1; WPT flex-item-content-is-min-width-max-content); null for other
     *  values. iOS's twin. */
    private fun keywordWidth(item: NNBox, v: NNStyleValue): Float? = when (v.keyword) {
        "min-content" -> minContentWidth(item, ownWidth = false)
        "max-content", "fit-content" -> maxContentWidth(item, ownWidth = false)
        else -> null
    }

    /** Horizontal padding and border (px). */
    fun horizontalEdges(s: NNComputedStyle?): Float {
        fun px(p: NNProp) = (s?.get(p)?.number ?: 0.0).toFloat()
        return px(NNProp.paddingLeft) + px(NNProp.paddingRight) + px(NNProp.borderLeftWidth) + px(NNProp.borderRightWidth)
    }

    /** Vertical padding and border (px). */
    fun verticalEdges(s: NNComputedStyle?): Float {
        fun px(p: NNProp) = (s?.get(p)?.number ?: 0.0).toFloat()
        return px(NNProp.paddingTop) + px(NNProp.paddingBottom) + px(NNProp.borderTopWidth) + px(NNProp.borderBottomWidth)
    }

    /** An item's horizontal margins in its intrinsic size contribution: px, a percentage as 0 (cyclic: CSS Sizing 3
     *  §5.2.1), `calc(% + px)` as its px part (WPT calc-margins-table-caption: 100 px of `calc(10% + 100px)`). */
    internal fun horizontalMargins(item: NNBox): Float {
        val m = if (item.isAnonymous) null else item.animatedStyle ?: item.owner?.style
        fun px(p: NNProp): Double { val v = m?.get(p) ?: return 0.0; return if (v is NNStyleValue.Lst) NNEnvLength.resolve(v, 0.0) ?: 0.0 else v.number ?: 0.0 }
        return (px(NNProp.marginLeft) + px(NNProp.marginRight)).toFloat()
    }

    /** A flex item's automatic minimum width (`min-width: auto`, CSS Flexbox §4.5): its content's min-content width, or
     *  the smaller of that and its specified width (a `w-40` card in an overflowing row shrinks to its content, as in
     *  Chrome; it was held at 160). Replaced elements, hosted views and grids keep their specified width (their content size
     *  suggestion is their natural size, not known here). An item that does not shrink (`shrink-0`: a carousel's cards)
     *  never goes below its width, so its content is not walked. A percentage width is a specified width too (a `w-full`
     *  item over a `truncate` title is as wide as its row, not as its title): against `containerWidth`, the flex
     *  container's content width from the last layout (null before it: the content's minimum; NNDocument resolves it
     *  again after the layout). The result is Yoga's min-width, in the box's box-sizing (a content-box item's padding
     *  and border are not counted twice). */
    /** The block size a ratio transfers to the inline axis (Sizing 4 §5.1): `height` (px, null: auto) clamped by a px
     *  min- and max-height; a px min-height when the height is auto; null when nothing is definite. */
    fun ratioBasisHeight(s: NNComputedStyle, height: Double?): Double? {
        val lo = s[NNProp.minHeight].number
        val hi = s[NNProp.maxHeight].number
        var h = height ?: lo ?: return null
        if (hi != null) h = min(h, hi)
        if (lo != null) h = max(h, lo)
        return h
    }

    fun autoMinWidth(box: NNBox, containerWidth: Float? = null): Float {
        val s = if (box.isAnonymous) null else box.animatedStyle ?: box.style ?: box.owner?.style
        val contentBox = s?.get(NNProp.boxSizing)?.keyword == "content-box"
        val edges = horizontalEdges(s)
        val width = s?.get(NNProp.width)
        val specified = when (width) {
            is NNStyleValue.Num -> width.value.toFloat()
            is NNStyleValue.Percent -> containerWidth?.let { (width.value / 100).toFloat() * it }
            is NNStyleValue.Lst -> containerWidth?.let { NNEnvLength.resolve(width, it.toDouble())?.toFloat() } // calc(% + px)
            else -> null
        }
        val n = box.naturalSize
        // (an item that does not shrink keeps its width only when that width is its basis: `flex: 0 0 0%` does go below it)
        val basis = s?.get(NNProp.flexBasis)
        val shrinks = s?.get(NNProp.flexShrink)?.number != 0.0 || !(basis == NNStyleValue.Keyword("auto") || basis?.keyword == "content")
        val minimum = if (box.kind == NNBox.Kind.IMAGE && n != null && n[0] > 0 && n[1] > 0 && shrinks) {
            // a picture's content size suggestion: its natural width (through its ratio from a definite height: an
            // `h-6 w-auto` logo), capped by a definite max-width (`max-w-full`: against the container), and at most its
            // specified width (Flexbox §4.5); a percentage max-width before the container is laid out: none yet
            // (or from the height a single-line row of definite height stretches it to: WPT flex-minimum-width-flex-items-013)
            // (the height, specified or natural, clamped by a px min- and max-height first: Flexbox §4.5 converts the
            // suggestions through the ratio "by any definite min and max cross sizes": `height: 60px; max-height: 30px`
            // is 30 wide, WPT flexbox-min-width-auto-002c; the Swift twin's)
            val vEdges = if (contentBox) 0f else verticalEdges(s)
            // (through its preferred ratio, `aspect-ratio`'s over the natural one: WPT flex-aspect-ratio-055; the Swift twin's)
            val ratio = s?.get(NNProp.aspectRatio)?.number?.takeIf { it > 0 }?.toFloat() ?: (n[0] / n[1])
            var height = s?.get(NNProp.height)?.number?.let { it.toFloat() - vEdges } ?: s?.let { stretchedContentHeight(box, it) }?.toFloat() ?: (n[0] / ratio)
            s?.get(NNProp.maxHeight)?.number?.let { height = min(height, it.toFloat() - vEdges) }
            s?.get(NNProp.minHeight)?.number?.let { height = max(height, it.toFloat() - vEdges) }
            var suggestion = max(0f, height) * ratio
            when (val m = s?.get(NNProp.maxWidth)) {
                is NNStyleValue.Num -> suggestion = min(suggestion, m.value.toFloat() - if (contentBox) 0f else edges)
                is NNStyleValue.Percent -> suggestion = containerWidth?.let { min(suggestion, (m.value / 100).toFloat() * it - if (contentBox) 0f else edges) } ?: 0f
                else -> {}
            }
            min(max(0f, suggestion) + edges, specified?.let { it + if (contentBox) edges else 0f } ?: Float.MAX_VALUE)
        } else if (specified != null && (box.kind == NNBox.Kind.CONTAINER || box.kind == NNBox.Kind.TEXT || box.kind == NNBox.Kind.WEB) &&
            (shrinks || width is NNStyleValue.Percent || width is NNStyleValue.Lst && width.items.any { it is NNStyleValue.Percent })) {
            // (an item that does not shrink keeps a px width as its minimum without walking its content; a percentage width
            // is the content-based minimum's specified size suggestion too (Flexbox 4.5), never alone: it is of the
            // container, which a shrink-to-fit row sizes from its items: three `w-1/2 shrink-0` boxes in a `min-w-[60px]`
            // float were 45 px each, the row 90, as each minimum took half the row's last width; Chrome 157 30 / 60, Yoga's
            // percent_of_min_main_multiple)
            // (a web island stands in for its root, a block: `w-full` content is `width: 100%` (NNWebIsland.adjust) and
            // its content size suggestion is its min-content, which the page does not report: none, as before; its
            // specified size, the row's width, kept it from shrinking: a box beside it overflowed the row)
            min(specified + if (contentBox) edges else 0f, minContentWidth(box, ownWidth = false))
        } else if (specified != null && width is NNStyleValue.Percent) { // replaced and other leaves: as with a px width
            val asWidth = specified + if (contentBox) edges else 0f
            // a form field's content size suggestion is its intrinsic width (Flexbox §4.5): a `w-full` date field in a
            // row shrinks down to it, as Chrome's (native-inputs §5; it kept the whole row)
            val field = box.controlSize?.takeIf { box.kind == NNBox.Kind.CONTROL && box.owner?.tag.let { it == "input" || it == "select" || it == "textarea" } }
            if (field != null) min(asWidth, field[0] + edges) else asWidth
        } else minContentWidth(box, ownWidth = box.kind != NNBox.Kind.TABLE)
        // a non-replaced item with an aspect-ratio, an auto width and a px height: its min-content width is the width the
        // ratio transfers from that height (Sizing 4 §5.1, Flexbox §4.5): an `h-10 aspect-square` item of an overflowing
        // row stays 40 × 40, as in Chrome (it shrank)
        val r = s?.get(NNProp.aspectRatio)?.number
        // The height is clamped by a px min- and max-height first, and a px min-height alone transfers too (WPT
        // flex-aspect-ratio-025: an 8/1 item with `min-height: 25px`, or `height: 100px; max-height: 25px`, is 200 wide)
        val h = s?.let { ratioBasisHeight(it, it[NNProp.height].number ?: definitePercentHeight(box, it[NNProp.height])) } // (WPT flex-aspect-ratio-047)
        val ratioMinimum = if ((box.kind == NNBox.Kind.CONTAINER || box.kind == NNBox.Kind.TEXT) && width == NNStyleValue.Keyword("auto") && r != null && r > 0 && h != null)
            (h * r).toFloat() + if (contentBox) edges else 0f else 0f
        // "In all cases, the size is clamped by the maximum main size if it's definite" (Flexbox §4.5): a `max-width: 50px`
        // item over 80 px of content shrinks to 50 (WPT flexbox-min-width-auto-001)
        var maxWidth = when (val m = s?.get(NNProp.maxWidth)) {
            is NNStyleValue.Num -> m.value.toFloat()
            is NNStyleValue.Percent -> containerWidth?.let { (m.value / 100).toFloat() * it }
            else -> null
        }
        // (and by the maximum a ratio transfers from a px max-height to an auto width, Sizing 4 §5.1: WPT flex-aspect-ratio-039;
        // not when a definite-height row stretches it: Sizing 4 §5.2, iOS's twin)
        val transferred = s?.let { if (stretchedContentHeight(box, it) == null) transferredMaxWidth(box, it) else null }
        if (transferred != null) maxWidth = min(maxWidth ?: transferred, transferred)
        var result = max(minimum, ratioMinimum)
        if (maxWidth != null) result = min(result, maxWidth + if (contentBox) edges else 0f)
        // but a table is never narrower than its min-content (CSS Tables 3 §3.9.3, as in `contribution`): a `max-width:
        // 50px` table over a 200 px cell in a row is 200 wide (Chrome), it was 50
        // (its content's: its specified width is its preferred size, not another minimum: WPT table-as-item-specified-width)
        if (box.kind == NNBox.Kind.TABLE) result = max(result, minContentWidth(box, ownWidth = false))
        return if (contentBox) max(0f, result - edges) else result
    }

    /** Block flow (CSS 2.1 §8.3.1), the port of NNIntrinsic.collapseMargins (iOS). Yoga lays the in-flow children
     *  `items` of a block container out as a column; their vertical margins are set here so that adjoining margins
     *  collapse: positive ones to the largest, negative ones to the most negative, mixed ones to their sum. A child's top
     *  margin adjoins the previous child's bottom margin, or the container's own top margin when `top` (the container
     *  collapses with its first child: see `collapsing`); a last child's bottom margin adjoins the container's bottom
     *  margin when `bottom`. An empty block (no content, height, padding or border: a self-closing `<form id=… />` in a
     *  `space-y-*` stack) lets the margins collapse through it, and so does a container of nothing but such blocks when
     *  `through`. A line of text or an inline-block separates the margins around it. The margins the container takes
     *  over join its own (`collapsedTop`, `collapsedBottom`: what its own container's pass collapses). Percentages and
     *  `auto` are left to Yoga. Returns whether margins adjoin the end of its content (a last child's bottom margin,
     *  nothing after it): what `bottom` decides on. */
    fun collapseMargins(items: List<NNBox>, box: NNBox, top: Boolean, bottom: Boolean, through: Boolean, clamped: Boolean = false,
                        trimStart: Boolean = false, trimEnd: Boolean = false): Boolean {
        fun set(item: NNBox, edge: Int, v: Float) = NNYogaNative.set(item.yoga, 0, edge, v)
        fun margin(item: NNBox, edge: Int) = NNYogaNative.styleMargin(item.yoga, edge).let { if (it.isNaN()) 0f else it }
        // the margins adjoining since the last content, and how much of their collapsed sum Yoga already applies above
        // (the last content box's bottom margin, the empty boxes' top margins); the boxes they belong to
        var adjoining = NNMargins.NONE
        var applied = 0f
        var trailing = ArrayList<NNBox>()
        // while only empty boxes came: the margins that join the container's top margin
        var leading: NNMargins? = if (top) NNMargins.NONE else null
        var takenTop = NNMargins.NONE
        // margin-trim (CSS Box 4 §3): the first content box's top margin and every margin collapsing into it through the
        // empty boxes before it are 0; at the end, the last content box's bottom margin and the margins after it
        val flow = items.filter { !it.isOutOfFlow }
        fun content(b: NNBox) = b.isAnonymous || b.placement?.inlineAlign != null || !b.collapsesThrough
        val first = if (trimStart) flow.indexOfFirst { content(it) }.let { if (it < 0) flow.size else it } else -1
        val last = if (trimEnd) flow.indexOfLast { content(it) } else flow.size
        for ((index, item) in flow.withIndex()) {
            val line = item.isAnonymous || item.placement?.inlineAlign != null
            item.strutBelow = 0f
            var t = if (item.isAnonymous) NNMargins.NONE else item.collapsedTop
            var b = if (item.isAnonymous) NNMargins.NONE else item.collapsedBottom
            if (t != null && (index <= first || index > last)) t = NNMargins.NONE
            if (b != null && (index < first || index >= last)) b = NNMargins.NONE
            val l = leading
            if (line || t == null) { // a line box (its margins inside it) or a percentage margin: nothing collapses across
                if (l != null) { takenTop = l; leading = null }
                if (line && t != null) set(item, NNYogaNative.EDGE_TOP, t.value + adjoining.value - applied) // the margins above it, then its own
            } else if (l != null) { // its top margin joins the container's
                val joined = l.joined(t)
                set(item, NNYogaNative.EDGE_TOP, 0f)
                if (item.collapsesThrough && b != null) {
                    leading = joined.joined(b)
                    set(item, NNYogaNative.EDGE_BOTTOM, 0f)
                    continue
                }
                takenTop = joined
                leading = null
            } else {
                val joined = adjoining.joined(t)
                set(item, NNYogaNative.EDGE_TOP, joined.value - applied)
                if (item.collapsesThrough && b != null) { // the next box's top margin joins these; Yoga adds no bottom margin here
                    applied = joined.value
                    adjoining = joined.joined(b)
                    item.strutBelow = adjoining.value - applied
                    set(item, NNYogaNative.EDGE_BOTTOM, 0f)
                    trailing.add(item)
                    continue
                }
            }
            if (b != null) set(item, NNYogaNative.EDGE_BOTTOM, b.value) // as declared (it may have been collapsed into before)
            if (line || b == null) {
                adjoining = NNMargins.NONE; applied = 0f; trailing = ArrayList()
            } else {
                adjoining = b; applied = b.value; trailing = arrayListOf(item)
            }
        }
        var takenBottom = NNMargins.NONE
        val l = leading
        val collapsesThrough = through && l != null
        if (l != null) takenTop = l // nothing but empty boxes: all their margins join the container's top margin
        // `clamped` (a min-height or max-height decides): its height is its content's without these margins, clamped,
        // whether they collapse out (`bottom`) or not (Chrome 156: then lost inside it; min-height 40 → 40, not 54)
        if (!collapsesThrough && (bottom || clamped)) {
            if (bottom) takenBottom = adjoining // they join the container's bottom margin instead of ending its content
            // its content ends at the last content box's border edge; an empty box after it still sits where the margins
            // above it put it (CSS 2.1 §8.3.1: as if it had a bottom border; its absolute children's static position),
            // and the last one's negative bottom margin takes the extent back to that edge
            var shift = 0f
            for (item in trailing) {
                if (!item.collapsesThrough) {
                    shift = margin(item, NNYogaNative.EDGE_BOTTOM)
                    set(item, NNYogaNative.EDGE_BOTTOM, 0f)
                } else if (shift != 0f) {
                    set(item, NNYogaNative.EDGE_TOP, margin(item, NNYogaNative.EDGE_TOP) + shift)
                    shift = 0f
                }
            }
            val last = trailing.lastOrNull()
            if (last != null && last.collapsesThrough) set(last, NNYogaNative.EDGE_BOTTOM, -applied)
        } else {
            val last = trailing.lastOrNull()
            if (last != null && last.collapsesThrough) set(last, NNYogaNative.EDGE_BOTTOM, adjoining.value - applied) // the rest of the margins after the last content
        }
        box.collapsesThrough = collapsesThrough
        val ownTop = box.collapsedTop
        val ownBottom = box.collapsedBottom
        if (collapsesThrough && ownTop != null && ownBottom != null) {
            // all its margins adjoin (`collapsedBottom`); it sits below those at its top edge, as if it had a bottom border
            box.collapsedTop = ownTop.joined(takenTop)
            box.collapsedBottom = ownTop.joined(ownBottom).joined(takenTop)
        } else {
            if (top) box.collapsedTop = ownTop?.joined(takenTop)
            if (bottom) box.collapsedBottom = ownBottom?.joined(takenBottom)
        }
        return !collapsesThrough && adjoining != NNMargins.NONE
    }

    /** The box's own vertical margins before any child joins them (lengths; null: a percentage or `auto`, but an
     *  inline-level box's `auto` is 0). */
    fun ownMargins(box: NNBox, s: NNComputedStyle) {
        val inline = box.placement?.inlineAlign != null || box.placement?.atomic == true
        fun own(v: NNStyleValue): NNMargins? =
            if (v is NNStyleValue.Percent && zeroBasis(box)) NNMargins.NONE
            else v.number?.let { NNMargins.of(it.toFloat()) } ?: if (inline && v.keyword == "auto") NNMargins.NONE else null
        val wrapper = box.placement?.let { dev.nextnative.layout.NNYoga.inlineWrapper(s, it) } ?: false // (its vertical margins do not apply)
        box.collapsedTop = if (wrapper) NNMargins.NONE else own(s[NNProp.marginTop])
        box.collapsedBottom = if (wrapper) NNMargins.NONE else own(s[NNProp.marginBottom])
        box.collapsesThrough = false
    }

    /** Which margins of a block container collapse with its children's (CSS 2.1 §8.3.1): not when it establishes a
     *  formatting context of its own (the root, flex and grid items, inline-blocks, absolute boxes, `overflow` other than
     *  visible, `display` other than block, query containers, layout or paint containment) or is a virtual list row (laid out on its own); the top
     *  one without top padding or border; the bottom one without bottom padding or border, with an auto height and no
     *  min-height or max-height that changes that height (`clamped`: they may; `box.clampedCollapse` decides, from the
     *  last layout); `through`: neither, nor a height or min-height (an empty block). Returns (top, bottom, through, clamped). */
    /** A box whose containing block is 0 wide (a `width: 0` parent): its percentage margins and paddings are 0, and
     *  collapse as such (WPT margin-collapse-028). Not when the parent's used width is not its `width`: a min-width, or
     *  a flex item of a row that grows or has a basis (`w-0 flex-1`). iOS's twin. */
    fun zeroBasis(box: NNBox): Boolean {
        val p = box.owner?.parent ?: return false
        val s = p.style ?: return false
        if (s[NNProp.width].number != 0.0) return false
        fun none(v: NNStyleValue) = if (v is NNStyleValue.Percent) v.value == 0.0 else v.number == 0.0 || v == NNStyleValue.Keyword("auto")
        if (!none(s[NNProp.minWidth])) return false
        val place = p.box?.placement
        if (place != null && place.flexOrGridItem && !place.gridItem && !place.inFlexColumn)
            return (s[NNProp.flexGrow].number ?: 0.0) == 0.0 && none(s[NNProp.flexBasis])
        return true
    }

    fun collapsing(box: NNBox, el: NNElement, s: NNComputedStyle): BooleanArray {
        val place = box.placement
        if (place == null || !place.inBlockFlow || place.inlineAlign != null || el.listParent?.virtual != null || s.display != "block" ||
            makesBlockContext(el, s) || s[NNProp.containerType].keyword != "normal" || NNContainment.isContainer(s.containment()) ||
            box.isOutOfFlow) return BooleanArray(4)
        val zeroPercent = zeroBasis(box)
        fun zero(p: NNProp) = s[p].number == 0.0 || zeroPercent && (p == NNProp.paddingTop || p == NNProp.paddingBottom) && s[p] is NNStyleValue.Percent
        // `fit-content`, `min-content` and `max-content` heights behave as auto (Sizing 3 §3.2: CSS 2's "computes to auto"
        // is legacy prose; WPT margin-collapse-with-indefinite-block-size-004, Tailwind's `h-fit`); so do such min-heights
        // (the content height: Chrome 157 collapses a last child's bottom margin through `min-h-min`, scripts/ih-collapse.html)
        val autoHeight = s[NNProp.height].keyword in setOf("auto", "fit-content", "min-content", "max-content")
        val noMinHeight = zero(NNProp.minHeight) || s[NNProp.minHeight].keyword in setOf("auto", "fit-content", "min-content", "max-content")
        val top = box.collapsedTop != null && zero(NNProp.paddingTop) && zero(NNProp.borderTopWidth)
        val bottomEdge = box.collapsedBottom != null && zero(NNProp.paddingBottom) && zero(NNProp.borderBottomWidth)
        // a min-height or max-height, px (`min-h-screen` is one: vh is computed) or a percentage (as the layout resolves
        // it against the containing block): decided after layout
        val clamped = bottomEdge && autoHeight && hasHeightLimits(s)
        val bottom = if (clamped) box.clampedCollapse ?: clampedGuess(s) else bottomEdge && autoHeight && noMinHeight
        // (not a box its aspect-ratio makes tall: WPT aspect-ratio-percentage-height's empty 50 × 30 box kept its margin-bottom)
        val ratio = (s[NNProp.aspectRatio].number ?: 0.0) > 0.0
        return booleanArrayOf(top, bottom, top && bottomEdge && noMinHeight && (autoHeight || zero(NNProp.height)) && !ratio, clamped)
    }

    /** A min-height above 0 or a max-height, px or a percentage: they may change an auto height. */
    fun hasHeightLimits(s: NNComputedStyle): Boolean {
        val max = s[NNProp.maxHeight]
        if (max is NNStyleValue.Num || max is NNStyleValue.Percent) return true
        return when (val min = s[NNProp.minHeight]) { is NNStyleValue.Num -> min.value > 0.0; is NNStyleValue.Percent -> min.value > 0.0; else -> false }
    }

    /** The decision before a first layout: px limits as before (no collapse); percentages collapse (Chrome's usual
     *  case: against an auto-height containing block they are none). */
    fun clampedGuess(s: NNComputedStyle): Boolean = s[NNProp.minHeight].number == null && s[NNProp.maxHeight].number == null

    /** After a layout: whether a `clamped` block's last child's bottom margin collapses with its own (Chrome's block
     *  layout: only when min-height and max-height leave its height at its content's, which ends at its last in-flow
     *  content box's bottom border edge: no bottom padding or border). The layout applied the limits (px or resolved
     *  percentages) to the content without those margins: they collapse when the laid-out height is the content's. */
    fun clampedCollapse(box: NNBox, s: NNComputedStyle): Boolean {
        var end = 0f
        for (item in box.items) if (!item.isOutOfFlow && !item.collapsesThrough && item.layoutFrame[2] >= 0f) end = max(end, item.layoutFrame[1] + item.layoutFrame[3])
        return abs(box.layoutFrame[3] - max(end, box.insets[1])) < 0.5f
    }

    /** Sizing 4 §3.1: a block-axis `stretch` of a block-level box in block flow treats its top (bottom) margin as zero
     *  where the parent (`box`, style `s`) has no top (bottom) border or padding and is not an independent formatting
     *  context (flow-root, inline-block, a scroll container, a flex or grid item, out of flow, contained, the root):
     *  whether the margins would collapse through the parent's edge, not whether they do (a fixed height, a sibling
     *  before; Chrome 156: 120 px parent, child `margin: 10px`, 120 tall; a bordered or flow-root parent 100). */
    fun stretchCollapsing(box: NNBox, el: NNElement, s: NNComputedStyle, cs: NNComputedStyle): BooleanArray {
        val place = box.placement
        val pos = cs[NNProp.position].keyword
        if (place == null || !place.inBlockFlow || place.isRoot || place.inlineAlign != null || place.atomic || place.floating ||
            el.listParent?.virtual != null || s.display != "block" || makesBlockContext(el, s) || s[NNProp.containerType].keyword != "normal" ||
            NNContainment.isContainer(s.containment()) || box.isOutOfFlow ||
            cs.display.startsWith("inline") || (cs[NNProp.float].keyword ?: "none") != "none" || pos == "absolute" || pos == "fixed") return BooleanArray(2)
        fun zero(p: NNProp) = s[p].number == 0.0
        return booleanArrayOf(zero(NNProp.paddingTop) && zero(NNProp.borderTopWidth), zero(NNProp.paddingBottom) && zero(NNProp.borderBottomWidth))
    }

    /** A scroll container (`overflow` hidden, auto or scroll on either axis; not `clip`, which makes no formatting
     *  context: Rallly's `overflow-y-clip` AnimatedHeight lets its child's margin collapse through, as in Chrome) makes a
     *  formatting context. A <body> whose overflow applies to the viewport has a used value of visible
     *  (NNDocument.propagateOverflow): `body { overflow: hidden }` still collapses its margins with its first child's,
     *  as in Chrome (WPT grid-as-flex-item-should-not-shrink-to-fit-005). A <fieldset> is one too (HTML §15.3.13): no
     *  margin collapses through it or with its children, with Tailwind preflight's `padding: 0; border: 0` too (a
     *  legend-only fieldset was collapsed through; a first child's `mt-*` pushed the legend down). */
    fun makesBlockContext(el: NNElement, s: NNComputedStyle): Boolean = s.isScrollContainer || el.tag == "fieldset"

    /** After a layout: each inline-block alone on its line (CSS 2.1 §10.8) holds the strut and the block's margin box,
     *  aligned on the baseline; its margins become the space between its border box and the line box's edges:
     *  max(strut above − baseline, margin-top) and max(strut below − (height − baseline), margin-bottom), after the margins
     *  above the line (`lineGap`). The baselines are `inlineBaseline`'s. An inline-block inside another one (a status dot
     *  or an avatar in a `span.inline-block`) goes first: the outer box's height and baseline are known only once the
     *  inner box took up its line box, so the boxes are aligned by nesting level, innermost first, each on the layout
     *  after the level inside it: `next()` aligns the next level that moves a margin and returns true when the tree must
     *  be laid out again before going on (`more`: a level follows, whose frames must then be current). Without nesting
     *  (most pages): one alignment pass and at most one layout, as before. The document runs it after its root's layout,
     *  NNPositioning after the fixed layer's, a virtual list after a row's: each on the inline-blocks synced into that
     *  Yoga tree (the twin of iOS's LineAlignment). */
    class LineAlignment(private val boxes: List<NNBox>) {
        // nesting level: the line boxes around each box (another box's count is lower whenever it holds this one)
        private val levels = IntArray(boxes.size) { i ->
            var n = 0
            var a = boxes[i].stickyParent
            while (a != null) {
                if (a.lineStrut != null) n++
                a = a.stickyParent
            }
            n
        }
        private var level = levels.maxOrNull() ?: -1

        /** A level is left to align after the layout `next()` asked for. */
        val more: Boolean get() = level >= 0

        /** Aligns the levels from the deepest one left until one moves a margin: true when the tree must be laid out
         *  again, false when every level is aligned. */
        fun next(): Boolean {
            while (level >= 0) {
                var moved = false
                for (i in boxes.indices) if (levels[i] == level && align(boxes[i])) moved = true
                level--
                if (moved) return true
            }
            return false
        }
    }

    /** One inline-block on its line box, from the last layout: whether its margins changed. */
    internal fun align(box: NNBox): Boolean {
        if (box.lineStrut == null) return false
        if (box.layoutFrame[3] < 0) return false // not laid out yet: no baseline to align
        val above = inlineBaseline(box) ?: return false
        val below = box.layoutFrame[3] - above
        box.lineBaseline = floatArrayOf(above, below)
        val top = lineTop(box, above, below)
        val bottom = lineBottom(box, above, below)
        val curTop = NNYogaNative.styleMargin(box.yoga, NNYogaNative.EDGE_TOP)
        val curBottom = NNYogaNative.styleMargin(box.yoga, NNYogaNative.EDGE_BOTTOM)
        var moved = false
        if (curTop != top) { NNYogaNative.set(box.yoga, 0, NNYogaNative.EDGE_TOP, top); moved = true }
        if (curBottom != bottom) { NNYogaNative.set(box.yoga, 0, NNYogaNative.EDGE_BOTTOM, bottom); moved = true }
        if (!moved) return false
        // grid items, table cells and atomic inlines are Yoga roots: the measured grid, table or text above must measure
        // them again
        var a = box.stickyParent
        while (a != null) {
            if (a.kind == NNBox.Kind.GRID || a.kind == NNBox.Kind.TABLE || a.kind == NNBox.Kind.TEXT) NNYogaNative.markDirty(a.yoga)
            a = a.stickyParent
        }
        return true
    }

    /** The alignment point: where the line's baseline crosses a box `baseline` below its top edge and `rest` above its
     *  bottom edge, from its border-box top, for its `vertical-align` (`lineAlign`; NNLineBox.point on iOS). The box's
     *  baseline unless `vertical-align` says otherwise; a box at the line box's top has the strut's baseline `above`
     *  below its margin box's top, one at the bottom `below` above its margin box's bottom (the line box as tall as the
     *  strut or the margin box; Chrome). An inline-block's baseline is its last line box's (CSS 2.1 §10.8.1): this point
     *  of the inline-block alone on that line, not that box's baseline. */
    internal fun alignPoint(box: NNBox, baseline: Float, rest: Float): Float {
        val h = baseline + rest
        val v = box.lineAlignValue
        return when (box.lineAlign) {
            ALIGN_MIDDLE -> (box.lineMarginTop + h + box.lineMarginBottom) / 2 + v / 2 - box.lineMarginTop
            ALIGN_TEXT_TOP -> v - box.lineMarginTop
            ALIGN_TEXT_BOTTOM -> h + box.lineMarginBottom - v
            ALIGN_TOP -> (box.lineStrut?.first ?: 0f) - box.lineMarginTop
            ALIGN_BOTTOM -> h + box.lineMarginBottom - (box.lineStrut?.second ?: 0f)
            else -> baseline + v // raised
        }
    }

    /** The margins that put an inline-block `baseline` below its top edge and `rest` above its bottom edge on its line:
     *  max(strut above − alignment point, margin-top) after the margins above the line, max(strut below − rest below that
     *  point, margin-bottom). */
    fun lineTop(box: NNBox, baseline: Float, rest: Float): Float =
        box.lineGap + max((box.lineStrut?.first ?: 0f) - alignPoint(box, baseline, rest), box.lineMarginTop)
    fun lineBottom(box: NNBox, baseline: Float, rest: Float): Float =
        max((box.lineStrut?.second ?: 0f) - (baseline + rest - alignPoint(box, baseline, rest)), box.lineMarginBottom)

    /** The baseline of the line box an inline-block alone on its line sits in, from the box's border-box top (the twin
     *  of iOS's lineBaseline): where its `vertical-align` puts the line's baseline. */
    internal fun lineBaseline(box: NNBox): Float? {
        val b = inlineBaseline(box) ?: return null
        return alignPoint(box, b, box.layoutFrame[3] - b)
    }

    /** `vertical-align` kinds of an inline-block alone on its line (NNBox.lineAlign; its value in `lineAlignValue`). */
    const val ALIGN_RAISE = 0 // the box's baseline raised by the value (baseline, sub, super, lengths, percentages)
    const val ALIGN_MIDDLE = 1 // its margin box's middle at the parent's x-height (the value) / 2 above the baseline
    const val ALIGN_TEXT_TOP = 2 // its margin box's top at the parent's ascent (the value) above the baseline
    const val ALIGN_TEXT_BOTTOM = 3 // its margin box's bottom at the parent's descent (the value) below the baseline
    const val ALIGN_TOP = 4
    const val ALIGN_BOTTOM = 5

    /** Distance from a laid-out inline-level box's border-box top to its baseline on its line (null: not aligned), the
     *  twin of iOS's inlineBaseline:
     *  * an inline-block (a block container): its last line box's baseline in the normal flow, or its bottom margin edge
     *    when it has none or is a scroll container (CSS 2.1 §10.8.1; `overflow: clip` keeps the last line, as in Chrome);
     *  * an inline-flex or inline-grid: its first item's baseline, synthesized from that item's border box when it has
     *    none (Flexbox §8.5, Grid §10.7), else its bottom margin edge (an empty box);
     *  * a replaced element (an image, a hosted view): its bottom edge; a textarea: its bottom margin edge. */
    fun inlineBaseline(box: NNBox): Float? {
        val s = if (box.isAnonymous) null else box.style
        val marginEdge = box.layoutFrame[3] + (s?.get(NNProp.marginBottom)?.number ?: 0.0).toFloat()
        return when (box.kind) {
            NNBox.Kind.IMAGE, NNBox.Kind.HOSTED, NNBox.Kind.WEB, NNBox.Kind.NATIVE -> box.layoutFrame[3]
            // layout containment: no baseline of its own (CSS Contain 2 §3.2), synthesized from the margin box's bottom
            NNBox.Kind.TEXT, NNBox.Kind.CONTAINER, NNBox.Kind.GRID -> if (s != null && s.containment() and dev.nextnative.style.NNContainment.LAYOUT != 0) marginEdge else
                if (box.kind != NNBox.Kind.GRID && !isFlex(s)) { // a block container
                    if (s?.isScrollContainer == true) marginEdge else lastBaseline(box) ?: marginEdge
                } else firstBaseline(box) ?: marginEdge
            NNBox.Kind.TABLE -> box.table?.firstBaseline(box.layoutFrame[2], box.layoutFrame[3]) ?: marginEdge // an inline-table
            // a textarea: its bottom margin edge, a text control: its text's baseline, the others their bottom edge (as on
            // a line of text: NNBox.layoutAtomics)
            NNBox.Kind.CONTROL -> if (box.isTextArea) marginEdge else box.controlBaseline(box.layoutFrame[3]) ?: box.layoutFrame[3]
            else -> null
        }
    }

    private fun isFlex(s: NNComputedStyle?): Boolean = s?.display == "flex" || s?.display == "inline-flex"

    /** A text box's first or last line's baseline, in its coordinates. */
    private fun textBaseline(box: NNBox, last: Boolean): Float? = box.laid?.let { l ->
        val g = l.lineGeom // per line: y, baseline, bottom, x, width (px)
        if (g.size < 5) null else box.textTop() + g[if (last) g.size - 4 else 1] / box.density
    }

    /** A box's last baseline in a block container's flow (CSS 2.1 §10.8.1, as Chrome's inline-block baseline): a text
     *  box's last line; a nested block's last baseline, or its bottom margin edge when it is a scroll container; a flex
     *  or grid container's first baseline; an inline-block alone on its line, where its line box puts it. Boxes without
     *  line boxes are skipped (an empty spacer after the text); null when there is none. */
    private fun lastBaseline(box: NNBox): Float? {
        return when (box.kind) {
            NNBox.Kind.TEXT -> textBaseline(box, true)
            NNBox.Kind.GRID -> firstBaseline(box)
            NNBox.Kind.CONTAINER -> {
                val s = if (box.isAnonymous) null else box.style
                if (isFlex(s)) return firstBaseline(box)
                for (i in box.items.indices.reversed()) {
                    val item = box.items[i]
                    if (item.isOutOfFlow) continue
                    val st = if (item.isAnonymous) null else item.style
                    val inner = when {
                        item.lineStrut != null -> lineBaseline(item) // its line box's baseline
                        st != null && item.kind != NNBox.Kind.GRID && !isFlex(st) && st.isScrollContainer ->
                            item.layoutFrame[3] + (st[NNProp.marginBottom].number ?: 0.0).toFloat()
                        else -> lastBaseline(item)
                    }
                    if (inner != null) return item.layoutFrame[1] + inner
                }
                null
            }
            else -> null
        }
    }

    /** A box's first baseline (a flex or grid item's alignment baseline): a text box's first line; a flex or grid
     *  container's first in-flow item's, synthesized from that item's border box when it has none; a block's first
     *  in-flow box that has one. Null without one. */
    fun firstBaseline(box: NNBox): Float? {
        return when (box.kind) {
            NNBox.Kind.TEXT -> textBaseline(box, false)
            NNBox.Kind.TABLE -> box.table?.firstBaseline(box.layoutFrame[2], box.layoutFrame[3])
            NNBox.Kind.CONTAINER, NNBox.Kind.GRID -> {
                val s = if (box.isAnonymous) null else box.style
                if (box.kind == NNBox.Kind.GRID || isFlex(s)) {
                    // a row flex container: its first line's first item that participates in baseline alignment (align-self
                    // baseline, no auto block margin), else that line's first item (Flexbox §8.5; WPT
                    // flexbox-align-self-horiz-001-table: an inline-flex was 5 px low). The first line is the last one under
                    // wrap-reverse (onFirstBaselineLine: the line on the box's start side, Chrome 157; WPT
                    // flexbox-baseline-multi-line-vert-002: a column's 16 px item, not the 12 px first item of its far line)
                    var inFlow = box.items.filter { !it.isOutOfFlow }
                    if (box.kind != NNBox.Kind.GRID) inFlow = inFlow.filter { NNYogaNative.onFirstBaselineLine(it.yoga) }
                    val row = box.kind != NNBox.Kind.GRID && !(s?.get(NNProp.flexDirection)?.keyword ?: "row").startsWith("column")
                    val aligned = if (!row) null else inFlow.firstOrNull { item ->
                        val st = if (item.isAnonymous) null else item.style
                        val self = st?.get(NNProp.alignSelf)?.keyword
                        (self?.takeIf { it != "auto" } ?: s?.get(NNProp.alignItems)?.keyword) == "baseline" &&
                            st?.get(NNProp.marginTop)?.keyword != "auto" && st?.get(NNProp.marginBottom)?.keyword != "auto"
                    }
                    val first = aligned ?: inFlow.firstOrNull() ?: return null
                    return first.layoutFrame[1] + (firstBaseline(first) ?: first.layoutFrame[3])
                }
                for (item in box.items) {
                    if (item.isOutOfFlow) continue
                    val b = if (item.lineStrut != null) lineBaseline(item) else firstBaseline(item)
                    if (b != null) return item.layoutFrame[1] + b
                }
                null
            }
            else -> null
        }
    }
}

/** A set of adjoining vertical margins (CSS 2.1 §8.3.1): they collapse into the largest positive one plus the most
 *  negative one. */
data class NNMargins(val pos: Float, val neg: Float) {
    val value: Float get() = pos + neg
    fun joined(o: NNMargins) = NNMargins(max(pos, o.pos), min(neg, o.neg))
    companion object {
        val NONE = NNMargins(0f, 0f)
        /** Zero margins (most boxes' two) share one instance: no allocation per box and sync. */
        fun of(m: Float) = if (m == 0f) NONE else NNMargins(max(m, 0f), min(m, 0f))
    }
}

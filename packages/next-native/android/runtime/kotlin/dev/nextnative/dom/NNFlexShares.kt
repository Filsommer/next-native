// CSS Flexbox §9.7 "Resolving Flexible Lengths" for a content-sized row of flexible items (wpt-flexgrid-4 §1; the twin
// of ios/Runtime/DOM/NNFlexShares.swift).
//
// A row container as wide as its content (`w-fit`, an inline-flex alone on its line, a float, an absolute box) of
// `flex-1` items is laid out by Yoga with content bases (NNYoga.Placement.contentBasis), which gives it Chrome's width:
// its items' max-content contributions side by side. The items themselves then share that width from their declared
// bases (0 for `flex-1`): equal shares where every label fits, the longer label wrapping where it does not. Yoga
// clamps each base with its automatic minimum before it distributes the free space (CSS clamps only the result), so it
// keeps every item at its content width. After a layout the document resolves such rows itself and gives the items
// whose share differs their widths (NNDocument.resolveFlexShares); the next sync of the row takes them back.

package dev.nextnative.dom

import dev.nextnative.layout.NNYogaNative
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNEnvLength
import dev.nextnative.style.NNStyleValue
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

object NNFlexShares {
    /** One item of the line, in border-box px: its flex base size, min and max main sizes, flex factors, margins and
     *  horizontal padding + border (`edges`: flex-shrink is scaled by the inner base size, §9.7 step 4c). */
    data class Item(
        val base: Float,
        val minimum: Float = 0f,
        val maximum: Float = Float.POSITIVE_INFINITY,
        val grow: Float = 0f,
        val shrink: Float = 1f,
        val margins: Float = 0f,
        val edges: Float = 0f,
    )

    /** The items' target main sizes (border boxes) in a single line whose inner main size, gaps taken, is `space`
     *  (CSS Flexbox §9.7 steps 1–5). */
    fun resolve(items: List<Item>, space: Float): FloatArray {
        fun clamp(i: Item, v: Float) = max(i.minimum, min(i.maximum, v))
        val hypothetical = FloatArray(items.size) { clamp(items[it], items[it].base) }
        var outer = 0f
        for (k in items.indices) outer += hypothetical[k] + items[k].margins
        val growing = outer < space
        val target = hypothetical.copyOf()
        // step 2: inflexible items frozen at their hypothetical sizes
        val frozen = BooleanArray(items.size) { k ->
            val i = items[k]
            val factor = if (growing) i.grow else i.shrink
            factor == 0f || (if (growing) i.base > hypothetical[k] else i.base < hypothetical[k])
        }
        var margins = 0f
        for (i in items) margins += i.margins
        fun free(): Float {
            var used = 0f
            for (k in items.indices) used += if (frozen[k]) target[k] else items[k].base
            return space - margins - used
        }
        val initial = free()
        for (round in 0..items.size) { // each round freezes at least one item
            val open = items.indices.filter { !frozen[it] }
            if (open.isEmpty()) break
            var remaining = free()
            var factors = 0f
            for (k in open) factors += if (growing) items[k].grow else items[k].shrink
            if (factors < 1f && abs(initial * factors) < abs(remaining)) remaining = initial * factors
            if (growing) {
                for (k in open) target[k] = items[k].base + (if (factors > 0f) remaining * items[k].grow / factors else 0f)
            } else {
                var scaled = 0f
                fun inner(k: Int) = max(0f, items[k].base - items[k].edges)
                for (k in open) scaled += items[k].shrink * inner(k)
                for (k in open) target[k] = items[k].base - (if (scaled > 0f) abs(remaining) * items[k].shrink * inner(k) / scaled else 0f)
            }
            var violation = 0f
            val clamped = target.copyOf()
            for (k in open) { clamped[k] = clamp(items[k], target[k]); violation += clamped[k] - target[k] }
            for (k in open) {
                val fix = clamped[k] != target[k]
                if (abs(violation) < 0.001f || violation > 0f && fix && clamped[k] > target[k] || violation < 0f && fix && clamped[k] < target[k]) {
                    frozen[k] = true
                }
                target[k] = clamped[k]
            }
            if (abs(violation) < 0.001f) break
        }
        return target
    }
}

private val AUTO = NNStyleValue.Keyword("auto")

/** syncItems: the row's items take their content widths again for the next layout (resolveFlexShares gives them their
 *  shares after it); a content-sized row with a flexible item of a declared basis is checked after every layout. */
internal fun NNDocument.noteFlexShares(box: NNBox, items: List<NNBox>, contentRow: Boolean) {
    unpinFlexShares(box, items)
    // (a percentage basis too: Yoga's content bases give the row its width, the declared percentage then resolves against
    // it (Flexbox 9.2.3 A once the container's width is known): [12 words `basis-[30%]`, 12 words] in a float of 300 px
    // is 50 / 250 in Chrome 157, the content bases gave 150 / 150)
    val flexible = contentRow && items.any { item ->
        val st = item.owner?.style
        if (item.placement?.contentBasis != true || st == null) false
        else (st[NNProp.flexGrow].number ?: 0.0) > 0.0 || st[NNProp.flexBasis].let { it is NNStyleValue.Percent || it is NNStyleValue.Lst && it.items.any { p -> p is NNStyleValue.Percent } }
    }
    if (flexible) flexShareRows.add(box) else flexShareRows.remove(box)
}

/** Before a layout: items given their shares by the last one take their content widths again (the shares follow the row's
 *  content width, so a later layout at another width must start from it: a `max-w-full` fit row of a 40 % column kept
 *  the width a narrower layout clamped it to). */
internal fun NNDocument.releaseFlexShares() {
    for (row in flexShareRows) unpinFlexShares(row, row.items)
}

private fun unpinFlexShares(row: NNBox, items: List<NNBox>) {
    var pinned = false
    for (item in items) if (!item.flexShare.isNaN()) {
        NNYogaNative.set(item.yoga, NNYogaNative.SET_WIDTH, 0, Float.NaN)
        item.flexShare = Float.NaN
        pinned = true
    }
    if (pinned && flexedByParentRow(row)) NNYogaNative.set(row.yoga, NNYogaNative.SET_FLEX_BASIS, 0, Float.NaN) // (its style's: shrinkToFit)
}

/** A row as wide as its parent row's flexible length from a content base (a shrink-to-fit item: no grow, an auto basis).
 *  Its items' shares would be its content width at the next layout, so its flex base while they hold them is its
 *  max-content width (Flexbox §9.2.3 E): a 300 px row > [X: row > (`flex-1 min-w-0` over 300 px, 300 px), 500 px box]
 *  gave X 74 (Chrome 164). */
private fun flexedByParentRow(row: NNBox): Boolean {
    val p = row.placement ?: return false
    return p.shrinkToFit && p.flexOrGridItem && !p.inFlexColumn && !p.gridItem
}

/** After a layout: each registered row's items resolved by CSS's flexible-length rules against the row's inner width (its
 *  items' max-content contributions, as Yoga laid it out with content bases); items whose share differs get it as their
 *  width (only `width: auto` ones; a wrapping row is left to Yoga). True when one changed and the document lays out
 *  once more. */
internal fun NNDocument.resolveFlexShares(): Boolean {
    if (flexShareRows.isEmpty()) return false
    var changed = false
    val rows = flexShareRows.iterator()
    while (rows.hasNext()) {
        val row = rows.next()
        val s = row.owner?.style
        if (row.isReleased || row.releasing || s == null) { rows.remove(); continue }
        if (!(row.layoutFrame[2] >= 0f) || s[NNProp.flexWrap].keyword != "nowrap") continue
        val items = row.items.filter { it.isInFlow }
        val inner = row.layoutFrame[2] - row.insets[0] - row.insets[2]
        val gaps = (s[NNProp.columnGap].number ?: 0.0).toFloat() * max(items.size - 1, 0)
        val line = items.mapNotNull { flexShareItem(it, inner) }
        if (line.size != items.size) continue // (registered for a growing item or a percentage basis)
        val targets = NNFlexShares.resolve(line, inner - gaps)
        // the shares must fill the row, else the content-sized row takes their sum as its width at the next layout
        // (an absolute row of two `basis-full` items over 100 / 200 px: 300 wide in Chrome, the shares 300 / 300 made it 600)
        if (abs(targets.sum() + line.sumOf { it.margins.toDouble() }.toFloat() + gaps - inner) > 0.5f) continue
        val moved = items.indices.filter { abs(items[it].layoutFrame[2] - targets[it]) > 0.5f }
        if (moved.isEmpty() || !moved.all { items[it].isAnonymous || items[it].owner?.style?.get(NNProp.width) == AUTO }) continue
        if (flexedByParentRow(row)) {
            val base = NNIntrinsic.maxContentWidth(row) // (in the row's box-sizing, as Yoga's flex-basis)
            NNYogaNative.set(row.yoga, NNYogaNative.SET_FLEX_BASIS, 0, if (s[NNProp.boxSizing].keyword == "content-box") base - NNIntrinsic.horizontalEdges(s) else base)
        }
        for (k in moved) {
            val item = items[k]
            val st = if (item.isAnonymous) null else item.animatedStyle ?: item.style ?: item.owner?.style
            val contentBox = st?.get(NNProp.boxSizing)?.keyword == "content-box"
            NNYogaNative.set(item.yoga, NNYogaNative.SET_WIDTH, 0, if (contentBox) targets[k] - NNIntrinsic.horizontalEdges(st) else targets[k])
            item.flexShare = targets[k]
            changed = true
        }
    }
    return changed
}

/** A flex item's sizes for its line's resolution (border-box px), null when it has a margin that is neither a px length
 *  nor `auto`. Auto margins count as 0 while the flexible lengths are resolved (Flexbox §8.1, §9.7) and take only the
 *  space left after (Yoga places them): tailnext's iPad hero, a `mx-auto basis-[56%]` text column beside a `flex-1`
 *  picture column, was left to Yoga's content bases and lost 47 px to the picture. */
private fun NNDocument.flexShareItem(item: NNBox, w: Float): NNFlexShares.Item? {
    val s = (if (item.isAnonymous) null else item.animatedStyle ?: item.style ?: item.owner?.style)
        // anonymous text: content-sized, not flexible
        ?: return NNFlexShares.Item(base = NNIntrinsic.maxContentWidth(item), minimum = NNIntrinsic.autoMinWidth(item))
    val edges = NNIntrinsic.horizontalEdges(s)
    val contentBox = s[NNProp.boxSizing].keyword == "content-box"
    fun border(v: NNStyleValue): Float? = when (v) { // a length in the item's box-sizing, as a border-box size
        is NNStyleValue.Num -> v.value.toFloat() + (if (contentBox) edges else 0f)
        is NNStyleValue.Percent -> (v.value / 100).toFloat() * w + (if (contentBox) edges else 0f)
        is NNStyleValue.Lst -> NNEnvLength.resolve(v, w.toDouble())?.let { it.toFloat() + if (contentBox) edges else 0f } // calc(% + px)
        else -> null
    }
    fun margin(p: NNProp): Double? = if (s[p] == AUTO) 0.0 else s[p].number
    val left = margin(NNProp.marginLeft) ?: return null
    val right = margin(NNProp.marginRight) ?: return null
    val basis = s[NNProp.flexBasis]
    val base = max(edges, border(basis) ?: (if (basis == AUTO) border(s[NNProp.width]) else null) ?: NNIntrinsic.maxContentWidth(item))
    val automatic = item.placement?.let { autoMinimumWidth(s, it) } ?: false
    // (autoMinWidth is in the item's box-sizing, as Yoga's min-width)
    val auto = if (automatic) NNIntrinsic.autoMinWidth(item, w) + (if (contentBox) edges else 0f) else null
    return NNFlexShares.Item(
        base = base,
        minimum = max(edges, auto ?: border(s[NNProp.minWidth]) ?: 0f),
        maximum = border(s[NNProp.maxWidth]) ?: Float.POSITIVE_INFINITY,
        grow = (s[NNProp.flexGrow].number ?: 0.0).toFloat(),
        shrink = (s[NNProp.flexShrink].number ?: 1.0).toFloat(),
        margins = (left + right).toFloat(),
        edges = edges,
    )
}

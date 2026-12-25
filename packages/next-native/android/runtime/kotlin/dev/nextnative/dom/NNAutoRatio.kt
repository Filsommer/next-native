package dev.nextnative.dom

import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue

/** `aspect-ratio: auto <ratio>` (CSS Sizing 4 §5.1; the converter's and NNCSSText's `[auto, r]`), which no layout site
 *  reads: the style pass resolves it per element (NNDocument.resolveStylesIn, beside imageFallbackStyle) into what layout
 *  already handles. A replaced element whose natural ratio is known (a loaded `<img>`, a `<video>`'s frames or poster,
 *  an outer `<svg>` with a viewBox or both sizes) takes that ratio: `auto`, re-resolved when a picture's natural size
 *  arrives (`NNElement.autoRatio`); until then, and on every other element, the given ratio, which then applies to the
 *  content box whatever `box-sizing` says (plain `<ratio>`: the box-sizing box). Under `border-box` with padding or border
 *  that differs: the element is laid out as `content-box` with its px and percentage sizes made content-box ones
 *  (`calc(% - edges)`; a percentage padding is of the width, so a vertical one keeps the border box under a definite
 *  height), which every ratio site already handles (Tailwind preflight: `aspect-[auto_16/9] p-4`).
 *  Only layout reads the resolved style (`NNElement.style`): children inherit, transitions compare and getComputedStyle
 *  answers the cascade's (`NNElement.cascadeStyle`: `auto <ratio>`, the author's box-sizing and sizes); an animated
 *  box's values are resolved again over the cascade's (NNLayoutAnimations.layoutStyle).
 *  A page without the form pays one type test per styled element. iOS: NNAutoRatio.swift. */
internal object NNAutoRatio {
    private val AUTO = NNStyleValue.Keyword("auto")

    /** How an element's style resolves: its ratio, a known natural ratio, the main axis of its flex container. */
    data class Layout(val ratio: Double, val natural: Boolean, val flexRow: Boolean?)

    fun resolve(s: NNComputedStyle, l: Layout) = resolve(s, l.ratio, l.natural) { l.flexRow }

    /** The ratio of an `auto <ratio>` value, null for any other. */
    fun ratio(v: NNStyleValue): Double? {
        val l = (v as? NNStyleValue.Lst)?.items ?: return null
        return if (l.size == 2 && l[0] == AUTO) l[1].number else null
    }

    /** `natural`: a replaced element whose natural ratio is known; `flexRow`: the main axis of the flex container the
     *  element is an item of is horizontal (null: no flex item), for its flex-basis. */
    fun resolve(s: NNComputedStyle, r: Double, natural: Boolean, flexRow: () -> Boolean?) {
        if (natural) { s[NNProp.aspectRatio] = AUTO; return }
        s[NNProp.aspectRatio] = NNStyleValue.Num(r)
        if (s[NNProp.boxSizing].keyword == "content-box") return
        // the edges of each axis: px, and percentages (of the containing block's width, as a width's percentages)
        fun edges(vararg props: NNProp): DoubleArray? {
            val e = doubleArrayOf(0.0, 0.0)
            for (p in props) when (val v = s[p]) {
                is NNStyleValue.Num -> e[0] += v.value
                is NNStyleValue.Percent -> e[1] += v.value
                else -> return null
            }
            return e
        }
        val x = edges(NNProp.paddingLeft, NNProp.paddingRight, NNProp.borderLeftWidth, NNProp.borderRightWidth) ?: return
        val y = edges(NNProp.paddingTop, NNProp.paddingBottom, NNProp.borderTopWidth, NNProp.borderBottomWidth) ?: return
        if (x[0] == 0.0 && x[1] == 0.0 && y[0] == 0.0 && y[1] == 0.0) return
        val row = if (s[NNProp.flexBasis] == AUTO) null else flexRow() // a flex item's basis: on its main axis
        // a vertical percentage padding is of the width: a definite height cannot be made a content-box one (the border box
        // keeps the ratio then)
        fun definite(v: NNStyleValue) = when (v) { is NNStyleValue.Num -> v.value != 0.0; is NNStyleValue.Percent -> v.value != 0.0; else -> v is NNStyleValue.Lst }
        val vertical = if (row == false) listOf(NNProp.height, NNProp.minHeight, NNProp.maxHeight, NNProp.flexBasis) else listOf(NNProp.height, NNProp.minHeight, NNProp.maxHeight)
        if (y[1] != 0.0 && vertical.any { definite(s[it]) }) return
        // a size less the axis' edges: `calc(% - edges)` with a percentage in either (a 0 or 0 % size stays: the border box
        // is never smaller than its edges)
        fun inner(v: NNStyleValue, e: DoubleArray): NNStyleValue = when {
            v is NNStyleValue.Num -> if (e[1] == 0.0) NNStyleValue.Num(maxOf(0.0, v.value - e[0])) else if (v.value == 0.0) v
                else NNStyleValue.Lst(listOf(NNStyleValue.Percent(-e[1]), NNStyleValue.Num(v.value - e[0])))
            v is NNStyleValue.Percent -> if (v.value == 0.0 || e[0] == 0.0 && e[1] == 0.0) v
                else NNStyleValue.Lst(listOf(NNStyleValue.Percent(v.value - e[1]), NNStyleValue.Num(-e[0])))
            v is NNStyleValue.Lst && v.items.size == 2 && v.items[0] is NNStyleValue.Percent && v.items[1] is NNStyleValue.Num -> // calc(% + px)
                NNStyleValue.Lst(listOf(NNStyleValue.Percent((v.items[0] as NNStyleValue.Percent).value - e[1]), NNStyleValue.Num(v.items[1].number!! - e[0])))
            else -> v // auto, none, stretch, fit-content…
        }
        s[NNProp.boxSizing] = NNStyleValue.Keyword("content-box")
        for (p in arrayOf(NNProp.width, NNProp.minWidth, NNProp.maxWidth)) s[p] = inner(s[p], x)
        for (p in arrayOf(NNProp.height, NNProp.minHeight, NNProp.maxHeight)) s[p] = inner(s[p], y)
        if (row != null) s[NNProp.flexBasis] = inner(s[NNProp.flexBasis], if (row) x else y)
    }
}

// Port of ios/Runtime/Style/NNStyleResolver.swift (lockstep:).
// Cascade, inheritance and runtime units: a port of src/compiler/test-fixtures/styles/resolve-reference.mjs
// (validated against Chrome by ios/Tests/Style and android/tests on the conformance fixtures), plus structural selectors
// and the composed values (shadows, filters, transforms, gradients) finished from element-local vars after the cascade.

package dev.nextnative.style

import dev.nextnative.model.NNSwift

/** Computed values for every [NNProp] (lengths in px except `%`/`auto`, `em`/`vh`/`vw` resolved). A mutable value:
 *  Swift copies the struct on assignment, so Kotlin code copies ([copy]) before changing a style it did not create. */
class NNComputedStyle internal constructor(
    /** The properties before NNProp.SVG_START. */
    internal val values: Array<NNStyleValue>,
    /** The SVG properties (NNProp.SVG_START…), null while every one has its initial value: SVG elements and the elements
     *  that set (or inherit) one allocate them, the others' styles stay as small and quick to compute as without SVG.
     *  Shared with the parent's until written (`ownsSVG`). */
    internal var svg: Array<NNStyleValue>? = null,
) {
    private var ownsSVG = false

    /** `--native-*` custom properties (SPEC §10), inherited like CSS custom properties except `--native-material`. */
    var native: Map<String, String> = emptyMap()
        internal set
    /** What the element's surface becomes natively (decided from `native`, backdrop-filter and the background). */
    var material: NNMaterial = NNMaterial.none
        internal set
    /** `display: list-item` (laid out as `block`, with a marker). */
    var listItem: Boolean = false
        internal set
    /** An absolutely positioned box that was inline-level before blockification (CSS 2.1 §9.7): its static position is
     *  where a zero-width inline would start a line there (§10.3.7: beside floats, by `text-align`; NNBox.applyLayout). */
    var inlineLevel: Boolean = false
        internal set
    /** Layout takes the basis keyword. Only transitions need to distinguish calc-size from a bare keyword. */
    internal var calcWidth = false
    internal var calcHeight = false
    /** The lines `-webkit-line-clamp` clamps the box to (0: none): its value on a `display: -webkit-box` (or
     *  `-webkit-inline-box`) box with `-webkit-box-orient: vertical`, which the resolver makes a block (inline-block)
     *  box; on any other box the property computes but does not apply (CSS Overflow 4 §4.2; NNInlineContent,
     *  NNDocument.resolveLineClamps). */
    var lineClamp: Int = 0
        internal set
    /** Custom properties the element's children inherit: those it inherited plus the ones it sets, except
     *  element-local (`@property … inherits: false`) ones. Base UI's `--transform-origin` on a positioner reaches its
     *  popup this way. */
    var inheritedVars: Map<String, String> = emptyMap()
        internal set
    /** The element's own custom properties, kept while it has an animation: its @keyframes read them
     *  (tw-animate-css's `--tw-enter-opacity`, `--tw-enter-scale`…). */
    var animationVars: Map<String, String> = emptyMap()
        internal set
    /** The registered `<color>` / `<length>` custom properties (NNStyleTable.syntax) its transition-property names, with
     *  their values as the cascade computes them (never the animated ones): NNLayoutAnimations transitions them (Tailwind
     *  4's `transition` / `transition-colors` name `--tw-gradient-from/via/to`). Empty for nearly every element. */
    var transitionVars: Map<String, String> = emptyMap()
        internal set
    /** A value read `env(keyboard-inset-height)` or `env(safe-area-inset-bottom)` (NNCSSText.movesWithKeyboard): the element restyles when the keyboard moves (NNDocument). */
    var readsKeyboard: Boolean = false
        internal set
    /** Which ::first-line properties (bit i: [firstLineProps][i]) the element declares itself, not by `inherit` (or
     *  `color: currentcolor`): on a block's first line these keep the element's value, the others take the
     *  ::first-line's (NNInlineContent.onFirstLine; CSS Pseudo 4 §2.2.1; NNStyleResolver.swift). */
    var declaresFirstLine: Long = 0L
        internal set
    /** The font size as a multiple of `medium` when it comes from it (the initial value, inherited, or em/percentages of
     *  it); null after an absolute size. The default font size is 13 px for the generic `monospace` alone (the browsers'
     *  default fixed font, which Blink keeps through such sizes: `font: 1.5em monospace` is 19.5 px), 16 px otherwise. */
    var mediumFactor: Double? = 1.0
        internal set
    /** The effective zoom (CSS Viewport 1 §5): the product of the element's and its ancestors' `zoom`, which its lengths
     *  are scaled by (as Chrome 157 lays them out; getComputedStyle reads them unscaled in Chrome, here scaled). */
    var zoomFactor: Double = 1.0
        internal set
    /** The font size as a multiple of the parent's (1: inherited; an em or percentage size; null: absolute): on a block's
     *  first line an inline's relative size applies to the ::first-line's (NNInlineContent.onFirstLine). */
    var fontScale: Double? = 1.0
        internal set
    /** Color properties (not \`color\`) computed from currentcolor: currentcolor computes to itself (CSS Color 4 §6.4,
     *  Color 5 §3), so a child's \`inherit\` takes the value before it was resolved and resolves it with the child's own
     *  color. The \`currentColor\` keyword (the initial value of the border, outline and text-decoration colors: every
     *  element has some) is a bit (i: [currentColorKeywordProps][i]); a value computed from it
     *  (\`color-mix(in srgb, currentcolor 50%, var(--c))\`) its text with the element's custom properties substituted,
     *  in [currentColorTemplates] (null for nearly every element; NNStyleResolver.swift). */
    var currentColorKeywords: Int = 0
        internal set
    var currentColorTemplates: Map<NNProp, String>? = null
        internal set
    /** The properties an `!important` declaration set: running animations leave them alone (CSS Cascade 5 §6.1: the
     *  animation origin is below the important ones; NNAnimations, NNLayoutAnimations). */
    var important: Set<NNProp> = emptySet()
        internal set

    /** The value a child's \`inherit\` of [p] takes when the element computed [p] from currentcolor (null otherwise). */
    internal fun currentColorValue(p: NNProp): NNStyleValue? {
        if (currentColorKeywords != 0) {
            val i = currentColorKeywordProps.indexOf(p)
            if (i >= 0 && currentColorKeywords and (1 shl i) != 0) return NNStyleValue.Keyword("currentColor")
        }
        return currentColorTemplates?.get(p)?.let { NNStyleValue.Template(it) }
    }

    operator fun get(p: NNProp): NNStyleValue {
        val i = p.ordinal
        if (i < NNProp.SVG_START) return values[i]
        return svg?.get(i - NNProp.SVG_START) ?: NNProp.initial[i]
    }

    operator fun set(p: NNProp, value: NNStyleValue) {
        val i = p.ordinal
        if (i < NNProp.SVG_START) { values[i] = value; return }
        var a = svg
        if (a == null) {
            if (value == NNProp.initial[i]) return
            a = NNProp.initial.copyOfRange(NNProp.SVG_START, NNProp.count)
        } else if (!ownsSVG) {
            a = a.copyOf()
        }
        svg = a
        ownsSVG = true
        a[i - NNProp.SVG_START] = value
    }

    /** Takes the parent's SVG properties as a whole (copied when one is written). */
    internal fun inheritSVG(from: NNComputedStyle) { svg = from.svg; ownsSVG = false }

    fun copy(): NNComputedStyle = NNComputedStyle(values.copyOf(), svg).also {
        ownsSVG = false // both copy the shared SVG properties before writing one
        it.native = native; it.material = material; it.inheritedVars = inheritedVars; it.animationVars = animationVars
        it.transitionVars = transitionVars
        it.readsKeyboard = readsKeyboard; it.declaresFirstLine = declaresFirstLine
        it.currentColorKeywords = currentColorKeywords; it.currentColorTemplates = currentColorTemplates
        it.important = important
        it.mediumFactor = mediumFactor
        it.zoomFactor = zoomFactor
        it.fontScale = fontScale
        it.inlineLevel = inlineLevel
        it.calcWidth = calcWidth; it.calcHeight = calcHeight
        it.lineClamp = lineClamp
        it.listItem = listItem
    }

    override fun equals(other: Any?): Boolean = other is NNComputedStyle && matches(other, ignoreInheritedVars = false)

    /** A variable-only restyle compares the parent before checking which variables its child reads. */
    internal fun matches(other: NNComputedStyle, ignoreInheritedVars: Boolean): Boolean =
        values.contentEquals(other.values) && svg.contentEquals(other.svg) && native == other.native &&
            material == other.material && (ignoreInheritedVars || inheritedVars == other.inheritedVars) && animationVars == other.animationVars &&
            transitionVars == other.transitionVars &&
            readsKeyboard == other.readsKeyboard && declaresFirstLine == other.declaresFirstLine &&
            currentColorKeywords == other.currentColorKeywords && currentColorTemplates == other.currentColorTemplates &&
            calcWidth == other.calcWidth && calcHeight == other.calcHeight && inlineLevel == other.inlineLevel && lineClamp == other.lineClamp && important == other.important &&
            // every stored property, as Swift's synthesized ==: equal styles are shared (NNDocument.sharedStyle)
            listItem == other.listItem && mediumFactor == other.mediumFactor && zoomFactor == other.zoomFactor && fontScale == other.fontScale

    override fun hashCode(): Int = values.contentHashCode()

    val display: String get() = this[NNProp.display].keyword ?: "inline"
    val fontSize: Double get() = this[NNProp.fontSize].number ?: 16.0
    val fontWeight: Double get() = this[NNProp.fontWeight].number ?: 400.0
    val color: NNColor get() = this[NNProp.color].color ?: NNColor.black

    /** `line-height` in px, null for `normal` (port of `lineHeightPx`). */
    val lineHeightPx: Double?
        get() = when (val v = this[NNProp.lineHeight]) {
            is NNStyleValue.Num -> v.value
            is NNStyleValue.Multiplier -> NNSwift.rounded(v.value * fontSize * 64) / 64 // layout units: 1.4286 × 14px is 20px
            else -> null
        }

    /** `letter-spacing` in px (`normal` = 0). */
    /** letter-spacing in px: a percentage (`10%`, `calc(0.05em + 5%)`: CSS Text 4 §8.2) of the element's own font
     *  size, as the computed value keeps it (a child inherits the percentage). */
    val letterSpacing: Double get() = NNEnvLength.resolve(this[NNProp.letterSpacing], fontSize) ?: 0.0

    /** The color matrix of this element's and its ancestors' `filter` color functions. */
    val colorMatrix: NNColorMatrix get() = NNColorMatrix.fromValue(this[NNProp.colorFilter]) ?: NNColorMatrix.identity

    /** Filter Effects 2 §3 (Backdrop Root), from the computed values (NNBackdropView.isBackdropRoot on iOS): a filter
     *  other than `none` (identity functions too: `grayscale(0)`), opacity below 1, a mask, a clip-path, a
     *  backdrop-filter or a mix-blend-mode, or a `will-change` naming one of them (willChangeRoots). A backdrop inside
     *  one shows only what it holds. */
    val isBackdropRoot: Boolean get() {
        val none = NNStyleValue.Keyword("none")
        return !(this[NNProp.filter].list ?: emptyList()).isEmpty() || (this[NNProp.opacity].number ?: 1.0) < 1 || this[NNProp.mask] != none ||
            this[NNProp.maskImage].list?.any { it is NNStyleValue.Obj } == true || this[NNProp.clipPath] != none ||
            !(this[NNProp.backdropFilter].list ?: emptyList()).isEmpty() || (this[NNProp.mixBlendMode].keyword ?: "normal") != "normal" ||
            (this[NNProp.willChange].keyword ?: "auto").split(' ').any { it in willChangeRoots }
    }

    /** `overflow` clips the box when either axis is not visible. */
    val clips: Boolean get() = this[NNProp.overflowX].keyword != "visible" || this[NNProp.overflowY].keyword != "visible"

    /** CSS Overflow §3: visible computes to auto unless the other axis is visible or clip. */
    fun overflowVisible(axis: NNProp): Boolean {
        if (this[axis].keyword != "visible") return false
        val other = this[if (axis == NNProp.overflowX) NNProp.overflowY else NNProp.overflowX].keyword
        return other == "visible" || other == "clip"
    }

    /** `direction: rtl`: the inline base direction runs from the right. */
    val isRTL: Boolean get() = this[NNProp.direction].keyword == "rtl"

    /** `text-align` as a physical side: `start`/`end` (and `match-parent`) by the direction; `center`, `justify` as they are. */
    val textAlignSide: String get() {
        val k = this[NNProp.textAlign].keyword ?: "start"
        return when (k) {
            "left", "right", "center", "justify" -> k
            "end" -> if (isRTL) "left" else "right"
            else -> if (isRTL) "right" else "left"
        }
    }

    /** The box's content is clipped to its padding box: `overflow` other than visible, or paint containment. */
    val clipsContent: Boolean get() = clips || containment() and NNContainment.PAINT != 0

    /** Its scrollbars hidden, as Chrome: `scrollbar-width: none`; else, while `scrollbar-width` and `scrollbar-color`
     *  are both `auto` (CSS Scrollbars 1 §3; Chrome 121+), a `::-webkit-scrollbar` rule gives it custom scrollbars,
     *  which show only a painted thumb and nothing with `display: none` (measured on Chrome 156 for Android:
     *). Native scrollbars stand in for a painted thumb (its colours are not drawn).
     *  The twin of iOS's. */
    val hidesScrollbars: Boolean get() {
        val width = this[NNProp.scrollbarWidth].keyword ?: "auto"
        if (width != "auto" || (this[NNProp.scrollbarColor].keyword ?: "auto") != "auto") return width == "none"
        if (this[NNProp.webkitScrollbar].keyword != "custom") return false
        return this[NNProp.webkitScrollbarDisplay].keyword == "none" || this[NNProp.webkitScrollbarThumb].keyword != "visible"
    }

    /** `content-visibility: hidden` where it applies: a box size containment can apply to (CSS Contain 2 §4), not one
     *  without a principal box (`display: none | contents`), a non-atomic inline, an internal table box other than a cell,
     *  a ruby box (the Swift twin: NNComputedStyle.hidesContents). */
    val hidesContents: Boolean get() {
        if (this[NNProp.contentVisibility] != NNStyleValue.Keyword("hidden")) return false
        val d = display
        return !(d == "none" || d == "contents" || d == "inline" || d.startsWith("ruby") || d.startsWith("table-") && d != "table-cell" && d != "table-caption")
    }

    /** The containment types of `contain` that apply to the box (CSS Containment 2 §3), NNContainment bits: none without
     *  a principal box (`display: none | contents`) or for a non-atomic inline box (`replaced`: an image or svg is
     *  atomic); layout and paint not for internal table boxes other than cells, size not for any of them nor for tables;
     *  none for internal ruby boxes. */
    fun containment(replaced: Boolean = false): Int {
        // `content-visibility: hidden` (CSS Contain 2 §4) adds size, layout, style and paint containment (NNDocument.skipsContents)
        val hidden = hidesContents
        val w = (this[NNProp.contain] as? NNStyleValue.Keyword)?.value?.takeIf { it != "none" }
        val k = if (w != null) (if (hidden) "$w size layout style paint" else w) else if (hidden) "size layout style paint" else return 0
        val d = display
        if (d == "none" || d == "contents" || d == "inline" && !replaced || d.startsWith("ruby-")) return 0
        var c = NNContainment.parse(k)
        if (d.startsWith("table-") && d != "table-caption") {
            c = c and (NNContainment.SIZE or NNContainment.INLINE_SIZE).inv()
            if (d != "table-cell") c = c and (NNContainment.LAYOUT or NNContainment.PAINT).inv()
        } else if (d == "table" || d == "inline-table") {
            c = c and (NNContainment.SIZE or NNContainment.INLINE_SIZE).inv()
        }
        return c
    }

    /** Style containment (CSS Contain 2 §3.3), which applies to every box, inline ones included: counters changed
     *  inside are scoped to the subtree, and its list items belong to no list outside it. */
    val styleContained: Boolean get() {
        if (hidesContents) return true
        val k = (this[NNProp.contain] as? NNStyleValue.Keyword)?.value ?: return false
        return display != "none" && NNContainment.parse(k) and NNContainment.STYLE != 0
    }

    /** A scroll container (CSS Overflow 3 §3.1): `hidden`, `auto` or `scroll` on either axis. `clip` clips without being
     *  one: it makes no formatting context (margins collapse through it, as in Chrome) and keeps an inline-block's
     *  baseline on its last line. */
    val isScrollContainer: Boolean get() = scrolls(this[NNProp.overflowX].keyword) || scrolls(this[NNProp.overflowY].keyword)
    private fun scrolls(k: String?) = k == "hidden" || k == "auto" || k == "scroll"

    companion object {
        /** A fresh style with every initial value (Swift's `NNComputedStyle.initial`, a value). */
        val initial: NNComputedStyle get() = NNComputedStyle(NNProp.initial.copyOfRange(0, NNProp.SVG_START))

        /** The color properties whose initial value is \`currentColor\` (bit i of [currentColorKeywords]); the outline
         *  color last (NNStyleResolver.swift NNProp.currentColorKeywords). */
        internal val currentColorKeywordProps = arrayOf(NNProp.borderTopColor, NNProp.borderRightColor, NNProp.borderBottomColor,
            NNProp.borderLeftColor, NNProp.textDecorationColor, NNProp.backgroundColor, NNProp.outlineColor)

        /** The properties ::first-line sets (CSS Pseudo 4 §2.2; NNStyleResolver.swift NNProp.firstLine). */
        val firstLineProps = listOf(NNProp.color, NNProp.fontFamily, NNProp.fontSize, NNProp.fontWeight, NNProp.fontStyle, NNProp.lineHeight,
            NNProp.letterSpacing, NNProp.wordSpacing, NNProp.textShadow, NNProp.textDecorationLine, NNProp.textDecorationColor,
            NNProp.textDecorationStyle, NNProp.textDecorationThickness, NNProp.textUnderlineOffset, NNProp.textDecorationSkipInk,
            NNProp.fontVariantLigatures, NNProp.fontVariantCaps, NNProp.fontVariantNumeric, NNProp.fontVariantEastAsian,
            NNProp.fontVariantPosition, NNProp.fontFeatureSettings, NNProp.fontKerning, NNProp.fontSynthesisWeight,
            NNProp.fontSynthesisStyle, NNProp.fontSynthesisSmallCaps, NNProp.fontVariationSettings, NNProp.textEmphasisStyle,
            NNProp.textEmphasisColor, NNProp.textEmphasisPosition)

        /** The properties whose non-initial values make a Backdrop Root: `will-change` naming one makes one too
         *  (Filter Effects 2 §3; NNBackdropView.willChangeRoots on iOS). */
        val willChangeRoots = setOf("filter", "opacity", "mask", "mask-image", "mask-border", "clip-path", "backdrop-filter", "mix-blend-mode")
    }
}

/** The types of `contain` (CSS Containment 2 §2) as bits, from the converter's canonical list (`strict`/`content`
 *  expanded): the port of Swift's NNContainment. */
object NNContainment {
    const val SIZE = 1
    const val INLINE_SIZE = 2
    const val LAYOUT = 4
    const val STYLE = 8
    const val PAINT = 16
    private val ORDER = listOf("size", "inline-size", "layout", "style", "paint")

    fun parse(keywords: String): Int {
        var c = 0
        for (w in keywords.split(' ')) { val i = ORDER.indexOf(w); if (i >= 0) c = c or (1 shl i) }
        return c
    }

    /** The canonical list of a `contain` value (the converter's `containKeywords`): null when invalid. */
    fun keywords(text: String): String? {
        val words = text.lowercase().split(' ', '\t', '\n').filter { it.isNotEmpty() }
        if (words == listOf("none")) return "none"
        if (words == listOf("strict")) return "size layout style paint"
        if (words == listOf("content")) return "layout style paint"
        if (words.isEmpty() || words.toSet().size != words.size || !words.all { it in ORDER } ||
            ("size" in words && "inline-size" in words)) return null
        return ORDER.filter { it in words }.joinToString(" ")
    }

    /** A containing block for absolutely and fixed positioned descendants, a stacking context and an independent
     *  formatting context (layout and paint containment, §3.2 and §3.4). */
    fun isContainer(c: Int): Boolean = c and (LAYOUT or PAINT) != 0
}

object NNStyleResolver {
    /** A border or outline width (> 0, CSS px) snapped as Chrome's (CSS Values 4 "snap as a border width"; Blink
     *  StyleBuilderConverter::ConvertBorderWidth → ClampLineWidth on the zoomed width, the device scale factor being part
     *  of the zoom): in device px, between 0 and 1 is 1, wider ones floor to whole device px. Chrome 157 at DSF 3:
     *  `border-[0.5px]` 0.333333px (one device row), 1.5px 1.33333px, 3.9px 3.66667px; at 2.625 even 1px is 0.761905px. */
    fun snapWidth(w: Double, scale: Double): Double {
        val d = w * scale
        return if (d < 1) 1 / scale else Math.floor(d + 1e-4) / scale
    }

    /** Whether a value holds an em length (in a list, at any depth). */
    /** Whether a value is font-relative (em, or a runtime length with em / ch / ex / lh / cap / ic units): under `zoom` it
     *  follows the scaled font size already (NNStyleResolver.swift). */
    /** A composed value's px and rem lengths × `z` (shadows' {x, y, blur, spread}, grid tracks with their minmax(),
     *  fit-content() and repeat()); em ones follow the zoomed font, percentages, fr and keywords stay (iOS, lockstep). */
    internal fun zoomed(v: NNStyleValue, z: Double, rem: Double): NNStyleValue = when (v) {
        is NNStyleValue.Num -> NNStyleValue.Num(v.value * z)
        is NNStyleValue.Rem -> NNStyleValue.Num(v.value * rem * z)
        is NNStyleValue.Lst -> NNStyleValue.Lst(v.items.map { zoomed(it, z, rem) })
        is NNStyleValue.Obj -> NNStyleValue.Obj(v.members.mapValues { zoomed(it.value, z, rem) })
        else -> v
    }

    /** Whether an element has an `svg` ancestor (SVG content, foreignObject's included; iOS insideSVG). */
    internal fun insideSVG(node: NNStyleNode?): Boolean {
        var p = node?.styleParent
        while (p != null) { if (p.styleTag == "svg") return true; p = p.styleParent }
        return false
    }
    internal fun fontRelative(v: NNStyleValue): Boolean =
        v is NNStyleValue.Em || (v is NNStyleValue.Keyword && NNEnvLength.isRuntime(v.value) && fontRelative(v.value))
    internal fun fontRelative(k: String): Boolean = FONT_RELATIVE.containsMatchIn(k) // (`2rem` is not)
    private val FONT_RELATIVE = Regex("\\d(em|ex|ch|lh|cap|ic)\\b")
    internal fun hasEm(v: NNStyleValue): Boolean = v is NNStyleValue.Em || v is NNStyleValue.Rem || v is NNStyleValue.Viewport || // `10vh` in a list
        (v is NNStyleValue.Lst && v.items.any(::hasEm)) ||
        (v is NNStyleValue.Obj && v.members.values.any(::hasEm)) || // a grid track's minmax(16rem, 1fr)
        (v is NNStyleValue.Keyword && NNEnvLength.isRuntime(v.value)) // `2ch`, `1lh` in a list (background-size: 2ch 2ch)

    /** text-decoration-thickness and text-underline-offset: a percentage is of 1em (CSS Text Decoration 4 §2.4, §2.5); a
     *  calc() with one becomes em, which the per-property loop then computes. Kept out of that loop (NNStyleResolver.swift). */
    internal fun decorationPercents(c: NNComputedStyle, fontSize: Double) {
        for (p in decorationPercentProps) {
            val d = c[p]
            if (d is NNStyleValue.Percent) c[p] = NNStyleValue.Num(d.value / 100 * fontSize)
            else if (d is NNStyleValue.Keyword && d.value.contains('%')) c[p] = NNStyleValue.Keyword(percentAsEm(d.value))
        }
    }
    private val decorationPercentProps = arrayOf(NNProp.textDecorationThickness, NNProp.textUnderlineOffset)

    /** `calc(50% + 4px)` as `calc(0.5em + 4px)`: the percentages of a length relative to the font size (NNStyleResolver.swift). */
    internal fun percentAsEm(s: String): String =
        Regex("(-?[0-9]*\\.?[0-9]+(?:e-?[0-9]+)?)%").replace(s) { m -> "${NNSwift.description(m.groupValues[1].toDouble() / 100)}em" }

    /** The value with its rem lengths in px at `rem`: keyframe values the animations read without the resolver
     *  (NNAnimations, NNLayoutAnimations; a table with runtime rem keeps them as `Rem`). */
    fun remResolved(v: NNStyleValue, rem: Double): NNStyleValue = when (v) {
        is NNStyleValue.Rem -> NNStyleValue.Num(v.value * rem)
        is NNStyleValue.Lst -> NNStyleValue.Lst(v.items.map { remResolved(it, rem) })
        else -> v
    }

    /** The value with its em lengths in px at `fontSize`. */
    internal fun emResolved(v: NNStyleValue, fontSize: Double): NNStyleValue = when (v) {
        is NNStyleValue.Em -> NNStyleValue.Num(v.value * fontSize)
        is NNStyleValue.Lst -> NNStyleValue.Lst(v.items.map { emResolved(it, fontSize) })
        else -> v
    }

    /** `svg`: whether an SVG property is declared. */
    /** Constant keyframes (CSS Animations 1 §3, CSS Cascade 5 §6.1): an animation whose keyframes give a property one
     *  value at 0 %, at 100 % and at every stop that sets it holds that value over its whole active interval; when that
     *  interval is every moment (no delay unless it fills backwards; infinite unless it fills forwards) the value is in
     *  the animation origin: above the normal declarations, below the `!important` ones. Set as specified values, so the
     *  properties no native animation drives (color, border colours…) take it too; a later animation of the list wins.
     *  The Swift twin is NNStyleResolver.constantKeyframes. */
    internal fun constantKeyframes(spec: Array<NNStyleValue?>, table: NNStyleTable, important: Set<NNProp>, rtl: Boolean) {
        val names = spec[NNProp.animationName.ordinal]?.list ?: return
        fun at(p: NNProp, i: Int): NNStyleValue? = spec[p.ordinal]?.list?.let { if (it.isEmpty()) null else it[i % it.size] }
        val held = ArrayList<Pair<NNProp, NNStyleValue>>()
        for ((i, n) in names.withIndex()) {
            val name = n.keyword ?: continue
            val frames = table.keyframes[name] ?: continue
            if (frames.isEmpty()) continue
            val fill = at(NNProp.animationFillMode, i)?.keyword ?: "none"
            val count = at(NNProp.animationIterationCount, i)
            if ((at(NNProp.animationDelay, i)?.number ?: 0.0) > 0 && fill != "backwards" && fill != "both") continue
            if (count?.keyword != "infinite" && fill != "forwards" && fill != "both") continue
            val value = LinkedHashMap<NNProp, NNStyleValue>()
            val first = HashMap<NNProp, Double>()
            val last = HashMap<NNProp, Double>()
            val mixed = HashSet<NNProp>()
            for (f in frames) for (d in f.decls) {
                val p = if (d.flips && rtl) d.prop.mirrored else d.prop
                if (p == NNProp.animationTimingFunction) continue
                // the author's value at that stop; a named range's stop: placed by its timeline (not known here)
                if (d.value == NNStyleValue.Keyword("revert-layer") || f.range != null) { mixed.add(p); continue }
                value[p]?.let { if (it != d.value) mixed.add(p) }
                value[p] = d.value
                first[p] = minOf(first[p] ?: f.offset, f.offset)
                last[p] = maxOf(last[p] ?: f.offset, f.offset)
            }
            for ((p, v) in value) if (p !in mixed && first[p] == 0.0 && last[p] == 1.0 && p !in important) held.add(Pair(p, v))
        }
        for ((p, v) in held) spec[p.ordinal] = v
    }

    internal class Specified(val values: Array<NNStyleValue?>, val vars: Map<String, String>, val native: Map<String, String>,
                             val svg: Boolean, val important: Set<NNProp>)

    /** Declared values after the cascade: matching entries in order, then inline declarations (`style={{…}}`), plus the
     *  element-local and `--native-*` vars the matching entries set. Entries with structural selectors need `node`. */
    /** `pseudo` (`before`, `after`): the declared values of that pseudo-element, from the entries with its atom only. */
    /** `presentation`: an SVG element's presentation attributes, the lowest author-level declarations (before every entry). */
    internal fun specified(rules: NNRuleSet, inline: List<NNDecl>, inlineVars: Map<String, String> = emptyMap(), env: NNStyleEnv,
                           state: NNElementState, node: NNStyleNode?, containers: NNContainers? = null,
                           pseudo: NNElementState = NNElementState.none, presentation: List<NNDecl> = emptyList(),
                           uaEntries: Long = 0, parentRTL: Boolean = false, importantEntries: Long = Long.MAX_VALUE): Specified {
        // logical declarations (NNDecl.flips) land on the side the element's direction gives: the parent's until its own
        // `direction` is known, so the cascade runs again when the element's differs and it has one (rare: `dir` on a box
        // with `ps-4`)
        var rtl = parentRTL
        var flipped = false
        val s = arrayOfNulls<NNStyleValue>(NNProp.count)
        val vars = HashMap<String, String>()
        val native = LinkedHashMap<String, String>()
        var svg = false
        val important = HashSet<NNProp>()
        // presentation attributes: the lowest author-level declarations, after the user agent's entries (SVG 2 §6.6)
        var presented = presentation.isEmpty()
        fun present() {
            presented = true
            for (d in presentation) {
                s[d.prop.ordinal] = d.value
                if (d.prop.ordinal >= NNProp.SVG_START) svg = true
            }
        }
        if (!presented && uaEntries == 0L) present()
        val st = state.union(pseudo)
        fun applies(entry: NNStyleEntry): Boolean {
            if (entry.condition.pseudo != pseudo || !entry.condition.matches(env, st, containers)) return false
            val selector = entry.selector
            return selector == null || (node != null && selector.matches(node))
        }
        /** `revert-layer:<order>` (the converter's revert and revert-layer): the value of the matching declarations below
         *  that cascade order (and the presentation attributes below every entry), null when none. */
        fun rolledBack(p: NNProp, below: Long): NNStyleValue? {
            var v = presentation.lastOrNull { it.prop == p }?.value
            for (entry in rules.entries) {
                if (entry.order >= below || entry.decls.none { it.prop == p } || !applies(entry)) continue
                for (d in entry.decls) if (d.prop == p) {
                    val r = revertOrder(d.value)
                    v = if (r != null) rolledBack(p, minOf(r, entry.order)) else d.value
                }
            }
            return v
        }
        /** The same for a custom property (`--a: revert-layer`): the earlier layers' value, null when none (then it inherits). */
        fun rolledBackVar(name: String, below: Long): String? {
            var v: String? = null
            for (entry in rules.entries) {
                if (entry.order >= below || entry.vars.none { it.name == name } || !applies(entry)) continue
                for (d in entry.vars) if (d.name == name) {
                    val r = revertOrder(d.value)
                    v = if (r != null) rolledBackVar(name, minOf(r, entry.order)) else d.value
                }
            }
            return v
        }
        // the style attribute's declarations: above the author's normal ones, below the `!important` ones (CSS Cascade 5 §6.1)
        // and its `!important` ones (NNDecl.important) above every author declaration
        fun applyInline(wanted: Boolean = false) {
            for (d in inline) {
                if (d.important != wanted) continue
                var p = d.prop
                if (d.flips) { flipped = true; if (rtl) p = p.mirrored }
                // `revert` in the style attribute: the user agent's value (NNInlineStyle; null: none, i.e. unset)
                s[p.ordinal] = if (d.value == NNStyleValue.Keyword("revert")) rolledBack(d.prop, uaEntries) else d.value
                if (d.prop.ordinal >= NNProp.SVG_START) svg = true
                if (wanted) important.add(p)
            }
        }
        val importantInline = inline.any { it.important }
        fun cascade() {
            var inlined = false
            for (entry in rules.entries) {
                if (!applies(entry)) continue
                if (!presented && !entry.isUA(uaEntries)) present()
                if (!inlined && entry.isImportant(importantEntries)) { if (!presented) present(); inlined = true; applyInline() }
                for (d in entry.decls) {
                    val r = revertOrder(d.value)
                    var p = d.prop
                    if (d.flips) { flipped = true; if (rtl) p = p.mirrored }
                    s[p.ordinal] = if (r != null) rolledBack(d.prop, minOf(r, entry.order)) else d.value
                    if (d.prop.ordinal >= NNProp.SVG_START) svg = true
                    if (inlined) important.add(p)
                }
                for (v in entry.vars) {
                    val r = revertOrder(v.value)
                    vars[v.name] = if (r != null) rolledBackVar(v.name, minOf(r, entry.order)) ?: "revert-layer" else v.value
                }
                for (v in entry.native) native[v.name] = v.value
            }
            if (!presented) present()
            if (!inlined) applyInline()
            if (importantInline) applyInline(true)
        }
        cascade()
        if (flipped) {
            val own = when ((s[NNProp.direction.ordinal] as? NNStyleValue.Keyword)?.value) {
                "rtl" -> true
                "ltr", "initial" -> false
                else -> parentRTL
            }
            if (own != rtl) {
                rtl = own
                s.fill(null)
                vars.clear(); native.clear(); svg = false; important.clear(); presented = presentation.isEmpty()
                if (!presented && uaEntries == 0L) present()
                cascade()
            }
        }
        // the user agent's themed control frame (ua.ts: a `border-image` on input / button) gives way to any author border,
        // border-radius or background, as Chrome drops the theme then (LayoutTheme::IsControlStyled): the UA border shows
        val frame = s[NNProp.borderImageSource.ordinal]
        if (frame != null && frame != NNStyleValue.Keyword("none") && uaEntries > 0L && inline.none { it.prop == NNProp.borderImageSource }) {
            val author = rules.entries.filter { e -> !e.isUA(uaEntries) && e.decls.any { it.prop in THEME_DROPPING } && applies(e) }
            if (author.none { e -> e.decls.any { it.prop == NNProp.borderImageSource } } &&
                (author.isNotEmpty() || inline.any { it.prop in THEME_DROPPING })) s[NNProp.borderImageSource.ordinal] = null
        }
        vars.putAll(inlineVars)
        return Specified(s, vars, native, svg, important)
    }

    /** Author properties that drop a control's theme (Blink's HasAuthorBorder / HasAuthorBorderRadius / HasAuthorBackground). */
    private val THEME_DROPPING: Set<NNProp> = java.util.EnumSet.of(NNProp.borderTopWidth, NNProp.borderRightWidth, NNProp.borderBottomWidth,
        NNProp.borderLeftWidth, NNProp.borderTopStyle, NNProp.borderRightStyle, NNProp.borderBottomStyle, NNProp.borderLeftStyle,
        NNProp.borderTopColor, NNProp.borderRightColor, NNProp.borderBottomColor, NNProp.borderLeftColor, NNProp.borderTopLeftRadius,
        NNProp.borderTopRightRadius, NNProp.borderBottomRightRadius, NNProp.borderBottomLeftRadius, NNProp.borderImageSource,
        NNProp.borderImageSlice, NNProp.borderImageWidth, NNProp.borderImageOutset, NNProp.borderImageRepeat, NNProp.backgroundColor,
        NNProp.backgroundImage, NNProp.backgroundSize, NNProp.backgroundPosition, NNProp.backgroundRepeat, NNProp.backgroundClip,
        NNProp.backgroundOrigin, NNProp.backgroundAttachment)

    /** The cascade order of a `revert-layer:<order>` value. */
    internal fun revertOrder(v: NNStyleValue): Long? {
        val k = (v as? NNStyleValue.Keyword)?.value ?: return null
        return if (k.startsWith("revert-layer:")) NNSwift.int(k.substring(13)) else null
    }

    /** The same for a custom property's text (most values end at their first byte). */
    internal fun revertOrder(v: String): Long? =
        if (v.isNotEmpty() && v[0] == 'r' && v.startsWith("revert-layer:")) NNSwift.int(v.substring(13)) else null

    /** Whether the element's used color scheme is dark (CSS Color Adjust 1 §2.1): `color-scheme: dark`, or `light dark`
     *  while the document is dark (its theme, else the device's); `light` is light, and `normal` is the page's supported
     *  schemes (the color-scheme meta, `env.pageScheme`: as Chrome, the computed value stays `normal`), light without
     *  one. light-dark() and the system colors resolve against it. */
    internal fun usesDark(c: NNComputedStyle, env: NNStyleEnv): Boolean = when (c[NNProp.colorScheme].keyword) {
        "dark" -> true
        "light dark" -> env.dark
        "light" -> false
        else -> env.pageScheme == "dark" || (env.pageScheme == "light dark" && env.dark)
    }

    internal val animationProps = listOf(NNProp.animationName, NNProp.animationDuration, NNProp.animationTimingFunction,
        NNProp.animationDelay, NNProp.animationIterationCount, NNProp.animationDirection, NNProp.animationFillMode,
        NNProp.animationPlayState)

    private val borderWidths = arrayOf(NNProp.borderTopWidth, NNProp.borderRightWidth, NNProp.borderBottomWidth, NNProp.borderLeftWidth)
    private val snappedWidths = borderWidths + NNProp.outlineWidth
    private val currentColor = NNStyleValue.Keyword("currentColor")
    private val noProps = emptyArray<NNProp>()
    // Filter once in declaration order. Layer lengths need both the plain and composed passes.
    private val plainTemplateProps = NNProp.allCases.filter { !it.isComposed && !it.isColor }.toTypedArray()
    private val colorTemplateProps = NNProp.allCases.filter { it.isColor && it != NNProp.color }.toTypedArray()
    private val composedTemplateProps = NNProp.allCases.filter { it.isComposed || it in NNProp.layerLengths }.toTypedArray()

    /** `parent` is the inheritance parent; `layoutParentDisplay` the display of the nearest box ancestor
     *  (differs from the parent's when the parent is `display: contents`), used for blockification.
     *  `inlineNative`: `--native-*` properties of the inline style.
     *  `inlineVars`: custom properties of the inline style (and native's own, e.g. a positioned popup's
     *  `--transform-origin`), set after the entries' ones.
     *  `containers`: the query containers around the element (`@container` conditions, cq* units).
     *  `pseudo`: the element's `::before` or `::after` box instead (its entries only, `parent` = the element's style).
     *  `presentation`: an SVG element's presentation attributes (NNInlineStyle.presentation), below every entry.
     *  `rootVars`: whether var() falls back to the table's `:root` custom properties (an element of the page: `fill=
     *  "var(--chart-1)"`); an svg file drawn by `<img>` is a document of its own, without the page's. */
    fun compute(rules: NNRuleSet, inline: List<NNDecl> = emptyList(), inlineNative: Map<String, String> = emptyMap(),
                inlineVars: Map<String, String> = emptyMap(), table: NNStyleTable,
                env: NNStyleEnv, state: NNElementState = NNElementState.none, node: NNStyleNode? = null, parent: NNComputedStyle?,
                layoutParentDisplay: String? = null, containers: NNContainers? = null,
                pseudo: NNElementState = NNElementState.none, presentation: List<NNDecl> = emptyList(),
                rootVars: Boolean = true, animatedVars: Map<String, String> = emptyMap()): NNComputedStyle {
        val spec = specified(rules, inline, inlineVars, env, state, node, containers, pseudo, presentation, table.uaEntries, parent?.isRTL ?: false,
            table.importantEntries)
        if (table.keyframes.isNotEmpty() && spec.values[NNProp.animationName.ordinal] != null) {
            constantKeyframes(spec.values, table, spec.important, parent?.isRTL ?: false)
        }
        val c = NNComputedStyle.initial
        if (spec.important.isNotEmpty()) c.important = spec.important
        val all = NNProp.allCases
        if (parent != null) {
            for (p in table.inheritedProps) c[p] = parent[p]
            if (parent.svg != null) { // the SVG properties as a whole, then the ones that do not inherit
                c.inheritSVG(parent)
                for (p in table.svgResets) if (c[p] != NNProp.initial[p.ordinal]) c[p] = NNProp.initial[p.ordinal]
            }
        }
        // the content language (HTML §3.2.6.2): the element's `lang`, else its parent's (NNProp.contentLanguage)
        val lang = node?.styleAttribute("lang")
        if (lang != null) c[NNProp.contentLanguage] = NNStyleValue.Keyword(lang.lowercase())
        else if (parent != null) c[NNProp.contentLanguage] = parent[NNProp.contentLanguage]
        // whether any declared value is a template: the passes that finish them are skipped otherwise (most elements)
        var templates = false
        // an inherited color computed from currentcolor (`fill-current/50` on an <svg>) inherits as computed, currentcolor
        // in it (CSS Color 5 §3): resolved again with this element's color, as an explicit `inherit` (currentColorValue)
        parent?.currentColorTemplates?.let { inherited ->
            for ((p, text) in inherited) {
                if (if (p.ordinal >= NNProp.SVG_START) p in table.svgResets else p !in table.inheritedProps) continue
                c[p] = NNStyleValue.Template(text)
                templates = true
            }
        }
        for (p in if (spec.svg) all else NNProp.coreCases) {
            val v = spec.values[p.ordinal] ?: continue
            if (v is NNStyleValue.Template) templates = true
            val k = (v as? NNStyleValue.Keyword)?.value
            // a color computed from currentcolor: resolved again with this element's color
            val inheritedCurrent = if (k == "inherit") parent?.currentColorValue(p) else null
            if (inheritedCurrent is NNStyleValue.Template) templates = true
            c[p] = when {
                inheritedCurrent != null -> inheritedCurrent
                k == "inherit" -> parent?.get(p) ?: NNProp.initial[p.ordinal]
                k == "initial" -> NNProp.initial[p.ordinal]
                k == "unset" -> c[p] // (a style attribute's) the inherited value or the initial one, as `c` holds it
                // `color: currentColor` (Tailwind's text-current) is the inherited color
                k != null && p == NNProp.color && k.lowercase() == "currentcolor" -> parent?.get(p) ?: NNProp.initial[p.ordinal]
                else -> v
            }
        }
        for ((i, p) in NNComputedStyle.firstLineProps.withIndex()) {
            val v = spec.values[p.ordinal] ?: continue
            val k = (v as? NNStyleValue.Keyword)?.value
            if (k == "inherit" || (p == NNProp.color && k?.lowercase() == "currentcolor")) continue
            c.declaresFirstLine = c.declaresFirstLine or (1L shl i)
        }

        // custom properties: the element's own, then the ones it inherits (all but element-local ones inherit, as in CSS),
        // then `:root`'s for the scheme (every element inherits them; an ancestor that sets one wins, as in the cascade)
        // a CSS-wide keyword as a custom property's value (CSS Variables 1 §2.3): inherit, unset (custom properties
        // inherit) and revert take the parent's value, initial the registered initial value; else the guaranteed-invalid one
        var vars = spec.vars
        for ((k, v) in spec.vars) {
            val first = if (v.isEmpty() || v.length > 12) 0 else v[0].code or 0x20
            if (first != 0x69 && first != 0x75 && first != 0x72) continue
            val w = when (v.lowercase()) {
                "inherit", "unset", "revert", "revert-layer" ->
                    parent?.inheritedVars?.get(k) ?: (if (rootVars) table.rootVar(k, env.dark) else null) ?: NNStyleTable.INVALID_VAR
                "initial" -> table.initialVars[k] ?: NNStyleTable.INVALID_VAR
                else -> continue
            }
            if (vars === spec.vars) vars = HashMap(spec.vars)
            (vars as HashMap)[k] = w
        }
        // a registered `<color>` / `<length>` custom property whose computed value does not match its syntax (`red green`,
        // a lowered light-dark()'s two fallbacks) is invalid at computed-value time: unset (CSS Properties and Values 1
        // §2.4), the parent's value for an inheriting one, else the registered initial value; never the invalid text
        // (MAIN painted `background: var(--t)` transparent). iOS: NNStyleResolver.swift (lockstep)
        if (table.syntax.isNotEmpty()) {
            for ((k, v) in spec.vars) {
                val syntax = table.syntax[k] ?: continue
                if (vars[k] != v) continue
                val known = vars
                val text = if (v.contains("var(")) NNCSSText.substitute(v, { n ->
                    if (n == k) null else (known[n] ?: parent?.inheritedVars?.get(n) ?: if (rootVars) table.rootVar(n, env.dark) else null)?.takeIf { it != NNStyleTable.INVALID_VAR }
                }, table.initialVars) else v
                if (text != null && NNCSSText.matchesSyntax(syntax, text)) continue
                if (vars === spec.vars) vars = HashMap(spec.vars)
                (vars as HashMap)[k] = (if (table.localVars.contains(k)) null else parent?.inheritedVars?.get(k) ?: if (rootVars) table.rootVar(k, env.dark) else null)
                    ?: table.initialVars[k] ?: NNStyleTable.INVALID_VAR
            }
        }
        // registered custom properties a running transition animates (NNLayoutAnimations.animatedVars): the element's
        // values over its cascade's, which `transitionVars` keeps
        val cascadeVars = vars
        if (animatedVars.isNotEmpty()) vars = HashMap(vars).apply { putAll(animatedVars) }
        // the parent's map itself when the element changes none (most elements), else its own values over it (NNVarChain):
        // a copy per element was ~26 KB of heap per box under a theme's few hundred variables (android-heap-per-box)
        val parentVars = parent?.inheritedVars ?: emptyMap()
        var ownVars: HashMap<String, String>? = null
        fun inherit(k: String, v: String) {
            val own = ownVars
            if ((own?.get(k) ?: parentVars[k]) == v) return
            (own ?: HashMap<String, String>().also { ownVars = it })[k] = v
        }
        for ((k, v) in vars) if (!table.localVars.contains(k)) inherit(k, v)
        // a custom property declared with var()s computes on the element that declares it (CSS Variables §3): what its
        // descendants inherit is that value (a theme preset's `--ring: var(--primary)` on <html>), invalid stays invalid
        if (vars.values.any { it.contains("var(") }) {
            val declared: (String) -> String? = { vars[it] ?: parent?.inheritedVars?.get(it) ?: if (rootVars) table.rootVar(it, env.dark) else null }
            for ((k, v) in vars) {
                if (!v.contains("var(") || table.localVars.contains(k)) continue
                val value = NNCSSText.substitute(v, { n -> if (n == k) null else declared(n)?.takeIf { it != NNStyleTable.INVALID_VAR } },
                    table.initialVars) ?: NNStyleTable.INVALID_VAR
                // a CSS-wide keyword the substitution produced (`--c: var(--none, unset)`) applies to the custom property
                // as if declared (CSS Variables 1 §3; Chrome 158, WPT wide-keyword-fallback-002): the parent's value
                when (value.trim().lowercase()) {
                    "inherit", "unset", "revert", "revert-layer" ->
                        inherit(k, parent?.inheritedVars?.get(k) ?: (if (rootVars) table.rootVar(k, env.dark) else null) ?: NNStyleTable.INVALID_VAR)
                    "initial" -> inherit(k, table.initialVars[k] ?: NNStyleTable.INVALID_VAR)
                    else -> inherit(k, value)
                }
            }
        }
        // root templates (root vars reading other vars: `--default-font-family: var(--font-geist-sans)`) resolve on the root
        // element, against its own vars (next/font's class on <html>, or not): every element inherits what it has
        if (parent == null && rootVars && table.rootTemplates.isNotEmpty()) {
            val own: (String) -> String? = { vars[it] ?: table.rootVar(it, env.dark) }
            for (name in table.rootTemplates) {
                if (vars.containsKey(name)) continue
                val text = table.rootVar(name, env.dark) ?: continue
                inherit(name, NNCSSText.substitute(text, own, table.initialVars) ?: NNStyleTable.INVALID_VAR)
            }
        }
        val inheritedVars: Map<String, String> = ownVars?.let { NNVarChain.of(it, parentVars) } ?: parentVars
        c.inheritedVars = inheritedVars
        val lookup: (String) -> String? = {
            val v = vars[it] ?: inheritedVars[it] ?: if (rootVars) table.rootVar(it, env.dark) else null
            if (v == NNStyleTable.INVALID_VAR) null else v
        }
        val names = c[NNProp.transitionProperty].list
        if (table.syntax.isNotEmpty() && names != null && names.any { it.keyword?.startsWith("--") == true }) {
            val out = HashMap<String, String>()
            for (n in names) {
                val k = n.keyword?.takeIf { table.syntax.containsKey(it) } ?: continue
                val v = cascadeVars[k] ?: (if (table.localVars.contains(k)) null else parentVars[k]) ?: (if (rootVars) table.rootVar(k, env.dark) else null)
                    ?: table.initialVars[k]
                if (v == null || v == NNStyleTable.INVALID_VAR) continue
                (if (v.contains("var(")) NNCSSText.substitute(v, { if (it == k) null else lookup(it) }, table.initialVars) else v)?.let { out[k] = it }
            }
            c.transitionVars = out
        }
        // a template finished for the element: its vars substituted, light-dark() resolved by its used color-scheme
        // (a style attribute's light-dark() too: its templates are the element's own)
        val lightDark = table.lightDark || inline.isNotEmpty()
        val dark = lightDark && usesDark(c, env)
        val ownRem = if (parent == null && table.remRuntime) table.medium else null // the root's templates: rem of the initial size
        fun finish(text: String): String? {
            val t = table.finish(text, lookup, ownRem)
            return if (lightDark) t?.let { NNCSSText.lightDark(it, dark) } else t
        }
        /** A declaration invalid at computed-value time (a var() without fallback is missing) is unset. */
        fun unset(p: NNProp): NNStyleValue =
            if (table.inherited[p.ordinal]) parent?.get(p) ?: NNProp.initial[p.ordinal] else NNProp.initial[p.ordinal]
        // shorthands left to the runtime (`background: var(--button-bg)`, `border: 1px solid var(--x)`): finished (vars,
        // rem at the table's) and expanded once, each longhand takes its part (or its initial value); invalid when a var is missing
        val expanded = HashMap<String, Map<NNProp, NNStyleValue>?>()
        val withTemplates = if (templates) all else noProps
        for (p in withTemplates) {
            val v = c[p] as? NNStyleValue.Template ?: continue
            val (key, body) = NNCSSText.shorthandParts(v.text) ?: continue
            val values = if (expanded.containsKey(v.text)) expanded[v.text] else {
                finish(body)
                    ?.let { NNCSSText.viewportUnits(NNCSSText.containerUnits(NNCSSText.environment(it, env), containers, env), env.width, env.height) }
                    ?.let { NNCSSText.shorthand(key, it, table.fonts) }
                    .also { expanded[v.text] = it }
            }
            c[p] = if (values != null) values[p] ?: NNProp.initial[p.ordinal] else unset(p)
        }
        // runtime templates of plain properties (`transform-origin: var(--transform-origin)`), before units resolve
        for (p in if (templates) plainTemplateProps else noProps) {
            val v = c[p]
            if (v !is NNStyleValue.Template || animationProps.contains(p)) continue
            if (p == NNProp.fontFamily) { // a family var (next/font's class var): one family, as the converter picks it
                val family = finish(v.text)?.let { NNInlineStyle.fontFamily(it, table.fonts) }
                c[p] = if (family == "inherit") parent?.get(p) ?: NNProp.initial[p.ordinal] else family?.let { NNStyleValue.Keyword(it) } ?: unset(p)
                continue
            }
            val t = finish(v.text)
            // background / mask sizes and positions with font-relative units (shadcn-v4's shimmer `calc(200% + (3ch +
            // 40px) * 2)`): with the composed properties, in the element's font
            if (p in NNProp.layerLengths && t != null && NNCSSText.hasFontUnits(t)) continue
            val plain = t?.let {
                NNCSSText.plain(p, NNCSSText.viewportUnits(NNCSSText.containerUnits(NNCSSText.environment(it, env), containers, env), env.width, env.height))
            }
            c[p] = plain ?: unset(p)
            if ((p == NNProp.width || p == NNProp.height) && plain is NNStyleValue.Keyword && t != null && t.trimStart().startsWith("calc-size(", true)) {
                if (p == NNProp.width) c.calcWidth = true else c.calcHeight = true
            }
            if (plain != null && t != null && NNCSSText.movesWithKeyboard(t)) c.readsKeyboard = true
        }
        // an animation longhand's template (Radix Themes' `animation-delay: calc(var(--d) * -1)`): its own list; the
        // shorthand's (tw-animate-css's `animate-in` reads `--tw-duration`) expanded with the shorthands above
        for (p in if (templates) animationProps else emptyList()) {
            val v = c[p] as? NNStyleValue.Template ?: continue
            c[p] = finish(v.text)?.let { NNCSSText.plain(p, NNCSSText.viewportUnits(NNCSSText.environment(it, env), env.width, env.height)) } ?: unset(p)
        }
        if ((c[NNProp.animationName].list ?: emptyList()).any { it.keyword != "none" }) c.animationVars = vars

        // zoom (CSS Viewport 1 §5): the element's lengths × the product of its and its ancestors' zooms; a length it
        // inherits (its parent's, already scaled by the parent's product) × its own zoom; em follows the scaled font size
        val ownZoom = (c[NNProp.zoom] as? NNStyleValue.Num)?.value?.takeIf { it > 0 } ?: 1.0
        c.zoomFactor = (parent?.zoomFactor ?: 1.0) * ownZoom
        // an SVG element inside an svg: its lengths are user units, which the outer svg's viewBox (or its zoom: NNSVG
        // build) scales (Blink LayoutSVGRoot); zoomed here too they were scaled twice (iOS, lockstep; edge-logged-in-fix)
        val zooms = (c.zoomFactor != 1.0 || ownZoom != 1.0) && !insideSVG(node)
        // the factor of a length property: declared here (not `inherit`) or its initial value (a non-inherited one's: a
        // default `medium` border) × the product, else (inherited) × the own zoom (iOS, lockstep)
        fun zoomOf(p: NNProp): Double {
            val d = spec.values[p.ordinal]
            val k = (d as? NNStyleValue.Keyword)?.value
            return when {
                k == "inherit" -> ownZoom
                d == null || k == "unset" -> if (table.inherited[p.ordinal]) ownZoom else c.zoomFactor
                else -> c.zoomFactor
            }
        }

        // (the root's parent: the initial font size, Android's text-scale opt-in's too: NNStyleTable.medium)
        val parentFont = parent?.get(NNProp.fontSize)?.number ?: table.medium
        // math-depth (MathML Core §3.2): `add(n)` from the parent's; `auto-add` adds 1 only under `math-style: compact`,
        // which the runtimes do not take (the parent's)
        val parentDepth = parent?.get(NNProp.mathDepth)?.number ?: 0.0
        (c[NNProp.mathDepth] as? NNStyleValue.Keyword)?.value?.let { k ->
            c[NNProp.mathDepth] = NNStyleValue.Num(parentDepth + (if (k.startsWith("add(")) k.substring(4, k.length - 1).toDoubleOrNull() ?: 0.0 else 0.0))
        }
        val parentFactor = if (parent == null) 1.0 else parent.mediumFactor
        val medium = (if (c[NNProp.fontFamily].keyword == "monospace") 13.0 else 16.0) * table.medium / 16
        val declared = spec.values[NNProp.fontSize.ordinal]
        c.mediumFactor = when {
            declared == null || (declared as? NNStyleValue.Keyword)?.value == "inherit" -> parentFactor
            declared is NNStyleValue.Em -> parentFactor?.let { it * declared.value }
            declared is NNStyleValue.Percent -> parentFactor?.let { it * declared.value / 100 }
            (declared as? NNStyleValue.Keyword)?.value.let { it == "initial" || it == "medium" } -> 1.0
            else -> null
        }
        c.fontScale = when {
            declared == null || (declared as? NNStyleValue.Keyword)?.value == "inherit" -> 1.0
            declared is NNStyleValue.Em -> declared.value
            declared is NNStyleValue.Percent -> declared.value / 100
            else -> null
        }
        val factor = c.mediumFactor
        if (factor != null && (medium != 16.0 || parent?.get(NNProp.fontFamily)?.keyword == "monospace")) {
            c[NNProp.fontSize] = NNStyleValue.Num(factor * medium) // to or from the default fixed font's size
        } else when (val fs = c[NNProp.fontSize]) {
            is NNStyleValue.Em -> c[NNProp.fontSize] = NNStyleValue.Num(fs.value * parentFont)
            // rem of the root's own font size: the initial one (CSS Values 4 §6.1.1.1)
            is NNStyleValue.Rem -> c[NNProp.fontSize] = NNStyleValue.Num(fs.value * (if (parent == null) table.medium else table.rem))
            is NNStyleValue.Percent -> c[NNProp.fontSize] = NNStyleValue.Num(fs.value / 100 * parentFont)
            is NNStyleValue.Viewport -> c[NNProp.fontSize] = NNStyleValue.Num(fs.value / 100 * (if (fs.height) env.height else env.width))
            // `font-size: math` (MathML Core §3.3; Blink's MathScriptScaleFactor): the parent's size × 0.71 per math-depth
            // step down from the parent's (÷ per step up), the scale-downs of a font without a MATH table
            is NNStyleValue.Keyword -> if (fs.value == "math") {
                c[NNProp.fontSize] = NNStyleValue.Num(minOf(parentFont * NNStyleValue.mathScale((c[NNProp.mathDepth].number ?: 0.0) - parentDepth), 10_000.0))
            } else if (NNEnvLength.isRuntime(fs.value)) { // `5cqi`, `max(16px, min(5cqi, 48px))`, `2ch`: the parent's font
                val font = NNFontContext(parent, parentFont, table, remOverride = if (parent == null) table.medium else null)
                c[NNProp.fontSize] = NNStyleValue.Num(NNEnvLength.evaluate(fs.value, env, containers, font) ?: parentFont)
            }
            else -> {}
        }
        if (zooms) (c[NNProp.fontSize] as? NNStyleValue.Num)?.value?.let { n ->
            // relative to the parent's (scaled) size: × the own zoom; an absolute size (px, rem, vw, a keyword of medium): × the product
            val k = (declared as? NNStyleValue.Keyword)?.value
            c[NNProp.fontSize] = NNStyleValue.Num(n * when {
                factor != null && (medium != 16.0 || parent?.get(NNProp.fontFamily)?.keyword == "monospace") -> c.zoomFactor
                declared == null || declared is NNStyleValue.Em || declared is NNStyleValue.Percent ||
                    k == "inherit" || k == "unset" || k == "math" || k == "larger" || k == "smaller" -> ownZoom
                else -> c.zoomFactor
            })
        }
        val parentWeight = parent?.get(NNProp.fontWeight)?.number ?: 400.0
        when (c[NNProp.fontWeight].keyword) {
            "bolder" -> c[NNProp.fontWeight] = NNStyleValue.Num(
                if (parentWeight < 350) 400.0 else if (parentWeight < 550) 700.0 else if (parentWeight < 900) 900.0 else parentWeight)
            "lighter" -> c[NNProp.fontWeight] = NNStyleValue.Num(if (parentWeight < 550) 100.0 else if (parentWeight < 750) 400.0 else 700.0)
            "normal" -> c[NNProp.fontWeight] = NNStyleValue.Num(400.0)
            "bold" -> c[NNProp.fontWeight] = NNStyleValue.Num(700.0)
        }

        val fontSize = c[NNProp.fontSize].number ?: 16.0
        // rem: the root element's font size (the root's own, as it computes now)
        val rem = if (node?.styleTag == "html") fontSize else table.rem
        when (val lh = c[NNProp.lineHeight]) {
            is NNStyleValue.Em -> c[NNProp.lineHeight] = NNStyleValue.Num(lh.value * fontSize)
            is NNStyleValue.Rem -> c[NNProp.lineHeight] = NNStyleValue.Num(lh.value * rem)
            is NNStyleValue.Percent -> c[NNProp.lineHeight] = NNStyleValue.Num(lh.value / 100 * fontSize)
            // \`2lh\`, \`calc(1lh + 4px)\`, \`3ch\`: the element's font, \`lh\` the parent's line height (CSS Values 4 §6.1.1)
            is NNStyleValue.Keyword -> if (NNEnvLength.isRuntime(lh.value)) {
                val inherited = parent?.let { p -> p.lineHeightPx ?: NNFontContext(p, parentFont, table).units.lineHeight }
                val own = NNFontContext(c, fontSize, table, inherited ?: NNFontContext(c, fontSize, table).units.lineHeight)
                c[NNProp.lineHeight] = NNEnvLength.evaluate(lh.value, env, containers, own)?.let { NNStyleValue.Num(it) }
                    ?: (parent?.get(NNProp.lineHeight) ?: NNStyleValue.Keyword("normal"))
            }
            else -> {}
        }
        if (zooms) (c[NNProp.lineHeight] as? NNStyleValue.Num)?.value?.let { n ->
            when (val d = spec.values[NNProp.lineHeight.ordinal]) {
                is NNStyleValue.Em, is NNStyleValue.Percent -> {} // of the scaled font size
                is NNStyleValue.Keyword -> if (!NNEnvLength.isRuntime(d.value)) c[NNProp.lineHeight] = NNStyleValue.Num(n * zoomOf(NNProp.lineHeight))
                else -> c[NNProp.lineHeight] = NNStyleValue.Num(n * zoomOf(NNProp.lineHeight))
            }
        }
        var font: NNFontContext? = null // the element's own font, for the font-relative units: made for an element that uses one
        decorationPercents(c, fontSize)
        // zoom's lengths inside composed values: shadows' offsets, blur and spread, grid track sizes (iOS, lockstep)
        if (zooms) for (p in NNProp.zoomedComposed) { val z = zoomOf(p); if (z != 1.0) c[p] = zoomed(c[p], z, rem) }
        for (p in if (c.svg == null) NNProp.coreCases else all) {
            if (p == NNProp.fontSize || p == NNProp.lineHeight) continue
            val z = if (zooms && p in NNProp.zoomedLengths) zoomOf(p) else 1.0
            when (val v = c[p]) {
                is NNStyleValue.Em -> c[p] = NNStyleValue.Num(v.value * fontSize)
                is NNStyleValue.Rem -> c[p] = NNStyleValue.Num(v.value * rem * z)
                is NNStyleValue.Num -> if (z != 1.0) c[p] = NNStyleValue.Num(v.value * z)
                // a %/px sum (`calc(100% - 2rem)`): its px part
                is NNStyleValue.Lst -> if (z != 1.0 && v.items.none { fontRelative(it) || (it is NNStyleValue.Keyword && NNEnvLength.isRuntime(it.value)) }) {
                    c[p] = NNStyleValue.Lst(v.items.map { x ->
                        when (x) {
                            is NNStyleValue.Num -> NNStyleValue.Num(x.value * z)
                            is NNStyleValue.Rem -> NNStyleValue.Num(x.value * rem * z)
                            is NNStyleValue.Viewport -> NNStyleValue.Num(x.value / 100 * (if (x.height) env.height else env.width) * z)
                            else -> x
                        }
                    })
                } else if (v.items.any(::hasEm)) {
                    // em inside lists (`transform-origin: 5em 10em`, background positions): computed, so `inherit` takes px
                    // and the runtime lengths in it (font-relative units, env(), cq*), as a lone value's below
                    fun resolved(x: NNStyleValue): NNStyleValue = when {
                        x is NNStyleValue.Em -> NNStyleValue.Num(x.value * fontSize)
                        x is NNStyleValue.Rem -> NNStyleValue.Num(x.value * rem)
                        x is NNStyleValue.Viewport -> NNStyleValue.Num(x.value / 100 * (if (x.height) env.height else env.width))
                        x is NNStyleValue.Lst -> NNStyleValue.Lst(x.items.map { resolved(it) })
                        x is NNStyleValue.Obj && x.members.values.any(::hasEm) -> NNStyleValue.Obj(x.members.mapValues { (_, m) -> resolved(m) })
                        x is NNStyleValue.Keyword && NNEnvLength.isRuntime(x.value) -> {
                            if (font == null) font = NNFontContext(c, fontSize, table)
                            NNEnvLength.evaluateLength(x.value, env, containers, font, false)?.value ?: x
                        }
                        else -> x
                    }
                    c[p] = resolved(v)
                }
                is NNStyleValue.Viewport -> c[p] = NNStyleValue.Num(v.value / 100 * (if (v.height) env.height else env.width) * z)
                // env(), cq*, viewport and font-relative units, calc()/max()/min() of them; a box length's percentage
                // stays one (`calc(100% - 4ch)`: NNYoga resolves it against the containing block)
                is NNStyleValue.Keyword -> if (NNEnvLength.isRuntime(v.value)) {
                    if (font == null) font = NNFontContext(c, fontSize, table)
                    // (vertical-align's percentages: of the line height, NNInlineContent.verticalAlign)
                    // (letter-spacing's percentages: of the font size, kept to inherit as percentages, CSS Text 4 §8.2)
                    NNEnvLength.evaluateLength(v.value, env, containers, font,
                        p in NNProp.percentLengths || p == NNProp.verticalAlign || p == NNProp.letterSpacing || p == NNProp.textIndent)?.let {
                        c[p] = it.value
                        // (a font-relative part follows the scaled font already: such a mix is left as computed)
                        val n = (it.value as? NNStyleValue.Num)?.value
                        if (z != 1.0 && n != null && !fontRelative(v.value)) c[p] = NNStyleValue.Num(n * z)
                    }
                    if (NNCSSText.movesWithKeyboard(v.value)) c.readsKeyboard = true
                }
                // an elliptical corner (`{x, y}`): its two radii computed the same way
                is NNStyleValue.Obj -> if (p in NNProp.radii) {
                    c[p] = NNStyleValue.Obj(v.members.mapValues { (_, m) ->
                        when (m) {
                            is NNStyleValue.Em -> NNStyleValue.Num(m.value * fontSize)
                            is NNStyleValue.Rem -> NNStyleValue.Num(m.value * rem * z)
                            is NNStyleValue.Num -> NNStyleValue.Num(m.value * z)
                            is NNStyleValue.Viewport -> NNStyleValue.Num(m.value / 100 * (if (m.height) env.height else env.width) * z)
                            is NNStyleValue.Keyword -> if (NNEnvLength.isRuntime(m.value)) {
                                if (font == null) font = NNFontContext(c, fontSize, table)
                                NNEnvLength.evaluateLength(m.value, env, containers, font, true)?.value ?: NNStyleValue.Num(0.0)
                            } else m
                            else -> m
                        }
                    })
                }
                else -> {}
            }
        }

        // colors computed from currentcolor (`color-mix(in oklab, currentcolor 50%, transparent)`): `color` mixes the
        // inherited color, the other color properties the element's own
        val colorValue = c[NNProp.color]
        if (colorValue is NNStyleValue.Template) {
            c[NNProp.color] = finish(colorValue.text)
                ?.let { NNCSSText.colorValue(NNProp.color, it, parent?.color ?: NNColor.black) } ?: unset(NNProp.color)
        }
        for (p in if (templates) colorTemplateProps else noProps) {
            val v = c[p]
            if (v is NNStyleValue.Template) {
                val finished = finish(v.text)
                c[p] = finished?.let { NNCSSText.colorValue(p, it, c.color) } ?: unset(p)
                // kept with this element's custom properties: a child's `inherit` substitutes only currentcolor
                if (finished != null && finished.contains("currentcolor", ignoreCase = true)) {
                    c.currentColorTemplates = (c.currentColorTemplates ?: emptyMap()) + (p to finished)
                }
            }
        }
        val own = c[NNProp.color]
        if (own is NNStyleValue.Color) {
            for (i in 0 until 6) { // the outline color below
                val p = NNComputedStyle.currentColorKeywordProps[i]
                if (c[p] == currentColor) { c[p] = own; c.currentColorKeywords = c.currentColorKeywords or (1 shl i) }
            }
        }
        for (i in 0 until 4) { // a side without a style has no width
            val k = c[NNProp.borderStyles[i]].keyword
            if (k == "none" || k == "hidden") c[borderWidths[i]] = NNStyleValue.Num(0.0)
        }
        for (p in snappedWidths) {
            val w = (c[p] as? NNStyleValue.Num)?.value ?: continue
            if (w > 0) c[p] = NNStyleValue.Num(snapWidth(w, env.scale))
        }
        if (c[NNProp.outlineColor] == currentColor) { c[NNProp.outlineColor] = c[NNProp.color]; c.currentColorKeywords = c.currentColorKeywords or (1 shl 6) }
        // `outline-width` keeps its value under `outline-style: none` (CSS UI 4 §5.2; `inherit` reads it): not drawn then

        // a basic shape's font-relative and viewport lengths (`polygon(0 0, 20em 0, 50vw 20px)`) in px as the element
        // computes them (Masking 1 §5.1 <length-percentage>s); NNClipShape resolves the percentages against the box
        val clip = (c[NNProp.clipPath] as? NNStyleValue.Keyword)?.value
        if (clip != null && clip != "none" && !clip.startsWith("url(") && !clip.startsWith("path(") && NNEnvLength.hasRelativeLength(clip)) {
            val f = font ?: NNFontContext(c, fontSize, table).also { font = it }
            c[NNProp.clipPath] = NNStyleValue.Keyword(NNCSSText.fontUnits(NNCSSText.viewportUnits(clip, env.width, env.height), f))
        }
        // the legacy `clip`'s rect() too (CSS Masking 1 §8: <length>s)
        val legacy = (c[NNProp.clip] as? NNStyleValue.Keyword)?.value
        if (legacy != null && legacy.startsWith("rect(") && NNEnvLength.hasRelativeLength(legacy)) {
            val f = font ?: NNFontContext(c, fontSize, table).also { font = it }
            c[NNProp.clip] = NNStyleValue.Keyword(NNCSSText.fontUnits(NNCSSText.viewportUnits(legacy, env.width, env.height), f))
        }
        // overflow-clip-margin's length in a font-relative or viewport unit (`content-box 1em`, CSS Overflow 4 §3.3)
        val margin = (c[NNProp.overflowClipMargin] as? NNStyleValue.Keyword)?.value
        if (margin != null && !margin.endsWith("px")) {
            val f = font ?: NNFontContext(c, fontSize, table).also { font = it }
            c[NNProp.overflowClipMargin] = NNStyleValue.Keyword(NNInlineStyle.clipMargin(NNCSSText.fontUnits(NNCSSText.viewportUnits(margin, env.width, env.height), f)) ?: "padding-box 0px")
        }
        val current = c.color
        for (p in if (templates) composedTemplateProps else noProps) {
            val v = c[p]
            if (v is NNStyleValue.Template) {
                val f = font ?: NNFontContext(c, fontSize, table).also { font = it }
                val t = finish(v.text)
                // env(keyboard-inset-height) in a composed value restyles with the keyboard too (NNDocument)
                if (t != null && NNCSSText.movesWithKeyboard(t)) c.readsKeyboard = true
                // viewport and container units and env() in px too (`translateY(100vh)`, `translate: 0 50dvh`, a gradient
                // stop's `5cqw`), as the other templates
                val units = { s: String -> NNCSSText.fontUnits(NNCSSText.viewportUnits(NNCSSText.containerUnits(NNCSSText.environment(s, env), containers, env), env.width, env.height), f) }
                if (p in NNProp.layerLengths) { // a plain value, its units resolved first
                    c[p] = t?.let { NNCSSText.plain(p, units(it)) } ?: unset(p)
                    continue
                }
                c[p] = t?.let { NNCSSText.value(p, units(it), current) } ?: unset(p)
                // zoom: a shadow's lengths finished here (Tailwind's shadow-* are var() templates); em ones follow the
                // zoomed font, so a text with any is left as computed (iOS, lockstep; edge-logged-in-fix)
                if (zooms && t != null && p in NNProp.zoomedComposed && !fontRelative(t)) { val z = zoomOf(p); if (z != 1.0) c[p] = zoomed(c[p], z, rem) }
            }
        }
        derivePaint(c, parent, null)

        // `display: list-item` lays out as a block with a marker
        // (an inline list item as an inline or inline-block box)
        val dk = (c[NNProp.display] as? NNStyleValue.Keyword)?.value
        if (dk != null && dk.endsWith("list-item")) {
            c[NNProp.display] = NNStyleValue.Keyword(if (dk == "inline-list-item") "inline" else if (dk == "inline-block-list-item") "inline-block" else "block")
            c.listItem = true
        }
        // `display: -webkit-box` / `-webkit-inline-box` (Compatibility §3; CSS Overflow 4 §4.2): a block (inline-block)
        // box whose `-webkit-line-clamp` applies with `-webkit-box-orient: vertical` only; on any other box it does not
        // (Tailwind's `line-clamp-1 flex` is a flex container, WPT webkit-line-clamp-002 a horizontal box)
        val wk = (c[NNProp.display] as? NNStyleValue.Keyword)?.value
        if (wk == "-webkit-box" || wk == "-webkit-inline-box") {
            c[NNProp.display] = NNStyleValue.Keyword(if (wk == "-webkit-box") "block" else "inline-block")
            if (c[NNProp.boxOrient].keyword == "vertical") c.lineClamp = maxOf(0, (c[NNProp.numberOfLines].number ?: 0.0).toInt())
        }
        // Blockification (CSS 2.1 §9.7): flex and grid items and absolutely positioned boxes are blocks (an inline
        // `absolute` badge must not join its parent's line of text); the root element is never inline.
        val display = c[NNProp.display].keyword
        val container = layoutParentDisplay ?: parent?.get(NNProp.display)?.keyword
        val outOfFlow = c[NNProp.position].keyword == "absolute" || c[NNProp.position].keyword == "fixed"
        // a float is blockified too; an absolutely positioned box does not float (CSS 2.1 §9.7)
        if (outOfFlow && c[NNProp.float] != NNStyleValue.Keyword("none")) c[NNProp.float] = NNStyleValue.Keyword("none")
        val floated = c[NNProp.float] != NNStyleValue.Keyword("none")
        if (outOfFlow && display != null && display.startsWith("inline")) c.inlineLevel = true
        if (outOfFlow || floated || container == "flex" || container == "inline-flex" || container == "grid" || container == "inline-grid") {
            if (display == "inline" || display == "inline-block") c[NNProp.display] = NNStyleValue.Keyword("block")
            else if (display == "inline-flex") c[NNProp.display] = NNStyleValue.Keyword("flex")
            else if (display == "inline-grid") c[NNProp.display] = NNStyleValue.Keyword("grid")
            // and layout-internal boxes are block containers, an inline-table a table (CSS Display 3 §2.7): a `td` in a
            // `display: flex` row (react-day-picker's weeks) is a block flex item, not a table cell
            else if (display == "inline-table") c[NNProp.display] = NNStyleValue.Keyword("table")
            else if (display != null && display.startsWith("table-")) c[NNProp.display] = NNStyleValue.Keyword("block")
        }
        if (parent == null && (display == "inline" || display == "inline-block")) c[NNProp.display] = NNStyleValue.Keyword("block")

        c.native = NNNativeStyle.cascade(parent?.native ?: emptyMap(), spec.native, inlineNative)
        c.material = NNMaterial.decide(c, env)
        return c
    }

    /** What the resolver derives from `filter` and `backdrop-filter` (again for their animated values:
     *  NNLayoutAnimations.paintStyle): the color matrix of the element's and its ancestors' color functions, which apply
     *  to everything the element and its descendants paint; with `env`, the material. */
    fun derivePaint(c: NNComputedStyle, parent: NNComputedStyle?, env: NNStyleEnv?) {
        val ownMatrix = NNColorMatrix.fromFilters(c[NNProp.filter].list ?: emptyList())
        val inheritedMatrix = parent?.colorMatrix ?: NNColorMatrix.identity
        c[NNProp.colorFilter] = if (ownMatrix.isIdentity && inheritedMatrix.isIdentity) NNStyleValue.Lst(emptyList())
            else ownMatrix.after(inheritedMatrix).value
        if (env != null) c.material = NNMaterial.decide(c, env)
    }
}

/** Lengths the compiler leaves with `env(safe-area-inset-*)` or `env(keyboard-inset-height)` in them
 *  (src/compiler/styles/values.ts): "env(safe-area-inset-top)", "-env(…)", "calc(68px + max(env(safe-area-inset-bottom),
 *  12px))", and cq* units ("10cqw", "max(16px, 5cqi)"), vmin/vmax. Sums, differences, products and quotients by numbers,
 *  unary minus, calc(), max(), min(), clamp() of px (rem and absolute units in inline styles), viewport units, container
 *  units and the insets; anything else (a percentage: Yoga has no calc) leaves the value unresolved. */
internal object NNEnvLength {
    /** The environment variables the runtime knows (SPEC §10.5); null for others. */
    fun variable(name: String, env: NNStyleEnv): Double? = when (name) {
        "safe-area-inset-top" -> env.safeArea[0]
        "safe-area-inset-right" -> env.safeArea[1]
        "safe-area-inset-bottom" -> maxOf(0.0, env.safeArea[2] - env.covered)
        "safe-area-inset-left" -> env.safeArea[3]
        "keyboard-inset-height" -> env.keyboard
        else -> null
    }

    fun evaluate(text: String, env: NNStyleEnv, containers: NNContainers? = null, font: NNFontContext? = null): Double? =
        evaluateLength(text, env, containers, font, false)?.px

    /** With `percent`, the value keeps its percentages (a box length): `Num`, `Lst([Percent, Num])` for a sum
     *  (`calc(50% + 2em)`), and for min()/max()/clamp() of a percentage (`min(80%, 56ch)`, `calc(100% - max(10%, 2rem))`)
     *  the expression over those, every other unit in px: `Lst([Keyword(op), operands…])` with op `min`, `max`, `calc`
     *  (a sum) or `*` (a number times an operand), which `resolve` evaluates. */
    fun evaluateLength(text: String, env: NNStyleEnv, containers: NNContainers?, font: NNFontContext?, percent: Boolean): Length? {
        val p = Parser(text.toByteArray(Charsets.UTF_8), env, containers ?: NNContainers(), font, percent)
        val v = p.sum() ?: return null
        p.spaces()
        return if (p.i == p.s.size) v else null
    }

    /** A box length the layout resolves (`Num`, `Percent`, a `Lst` of `evaluateLength` with `percent`) in px, its
     *  percentages of `basis`; null for anything else. */
    fun resolve(v: NNStyleValue, basis: Double): Double? = when (v) {
        is NNStyleValue.Num -> v.value
        is NNStyleValue.Percent -> v.value / 100 * basis
        is NNStyleValue.Lst -> {
            val parts = v.items
            val op = (parts.firstOrNull() as? NNStyleValue.Keyword)?.value
            if (op == null) {
                val p = parts.getOrNull(0) as? NNStyleValue.Percent
                val px = parts.getOrNull(1) as? NNStyleValue.Num
                if (parts.size == 2 && p != null && px != null) p.value / 100 * basis + px.value else null
            } else {
                val args = ArrayList<Double>()
                var ok = true
                for (k in 1 until parts.size) { val a = resolve(parts[k], basis); if (a == null) { ok = false; break }; args.add(a) }
                if (!ok) null else when (op) {
                    "calc" -> args.fold(0.0) { a, b -> a + b }
                    "min" -> args.minOrNull()
                    "max" -> args.maxOrNull()
                    "*" -> if (args.size == 2) args[0] * args[1] else null
                    else -> null
                }
            }
        }
        else -> null
    }

    /** A length while it is computed: px, and a percentage kept apart where the caller resolves one later; past a
     *  min()/max()/clamp() of a percentage, the expression (`calc`, the `Lst` form of `evaluateLength`). */
    /** `typed`: it had a percentage term, a <length-percentage> even where its percentages cancel (`calc(40px + 10% -
     *  20% / 2)` is `calc(0% + 40px)`, CSS Values 4 §10.9), so an indefinite basis still makes it `auto`. */
    class Length(val px: Double, val pct: Double = 0.0, val calc: NNStyleValue? = null, val typed: Boolean = false) {
        val linear: Boolean get() = calc == null
        /** A number (no unit, no percentage): a factor. */
        val plain: Boolean get() = calc == null && pct == 0.0 && !typed
        val value: NNStyleValue get() = calc ?: if (pct == 0.0 && !typed) NNStyleValue.Num(px) else if (px == 0.0 && pct != 0.0) NNStyleValue.Percent(pct)
            else NNStyleValue.Lst(listOf(NNStyleValue.Percent(pct), NNStyleValue.Num(px)))
        /** The operands of a sum. */
        val terms: List<NNStyleValue> get() {
            val c = calc
            if (c is NNStyleValue.Lst && c.items.firstOrNull() == NNStyleValue.Keyword("calc")) return c.items.drop(1)
            return listOf(value)
        }
        operator fun plus(b: Length): Length {
            if (linear && b.linear) return Length(px + b.px, pct + b.pct, typed = typed || b.typed)
            return Length(0.0, 0.0, NNStyleValue.Lst(listOf<NNStyleValue>(NNStyleValue.Keyword("calc")) + terms + b.terms))
        }
        operator fun unaryMinus() = scaled(-1.0)
        fun scaled(k: Double): Length =
            if (linear) Length(px * k, pct * k, typed = typed) else Length(0.0, 0.0, NNStyleValue.Lst(listOf(NNStyleValue.Keyword("*"), NNStyleValue.Num(k), value)))
    }

    private val containerUnits = listOf("cqw", "cqh", "cqi", "cqb", "cqmin", "cqmax")

    /** A length the converter left for the runtime: env(safe-area-inset-*), cq* units, calc()/max()/min() of them.
     *  It runs for every keyword value of every element (`flex`, `auto`, `relative`…), so the first and last characters
     *  rule those out before any string search: a function ends in `)`, a cq length starts like a number. */
    fun isRuntime(k: String): Boolean {
        if (k.isEmpty()) return false
        if (k[k.length - 1] == ')') {
            return k.startsWith("env(") || k.startsWith("-env(") || k.startsWith("calc(") || k.startsWith("max(") || k.startsWith("min(")
                || k.startsWith("-max(") || k.startsWith("-min(") || k.startsWith("clamp(")
        }
        val first = k[0]
        if (first != '-' && first != '.' && first !in '0'..'9') return false
        return containerUnits.any { k.endsWith(it) } || k.endsWith("vmin") || k.endsWith("vmax") || fontUnits.any { k.endsWith(it) }
    }

    /** Whether CSS text has a font-relative or viewport length (`20em`, `50vw`): a digit or `.` before the unit. */
    fun hasRelativeLength(text: String): Boolean {
        for (i in 1 until text.length) {
            val d = text[i - 1]
            if ((d in '0'..'9' || d == '.') && relativeUnits.any { text.startsWith(it, i) }) return true
        }
        return false
    }
    private val relativeUnits = listOf("em", "rem", "ex", "ch", "cap", "ic", "lh", "vw", "vh", "vmin", "vmax", "dv", "sv", "lv", "rch", "rex", "rcap", "ric", "rlh")

    /** The font-relative units the converter leaves to the runtime (`4ch`, `2ex`, `1lh`), alone or in calc(). */
    private val fontUnits = listOf("ch", "ex", "cap", "ic", "lh")

    /** A declared value with cq* units: its element is styled again when its container's size changes. */
    fun usesContainerUnits(v: NNStyleValue): Boolean {
        val k = (v as? NNStyleValue.Keyword)?.value ?: (v as? NNStyleValue.Template)?.text ?: return false // a composed value's text too (a gradient)
        if (!k.contains("cq")) return false
        return containerUnits.any { k.contains(it) }
    }

    private class Parser(val s: ByteArray, val env: NNStyleEnv, val containers: NNContainers, val font: NNFontContext?, val percents: Boolean) {
        var i = 0

        private fun at(k: Int): Int = s[k].toInt() and 0xFF
        private fun isDigit(b: Int) = b in 0x30..0x39

        fun spaces() { while (i < s.size && at(i) == 0x20) i += 1 }
        fun eat(c: Char): Boolean {
            spaces()
            if (i >= s.size || at(i) != c.code) return false
            i += 1
            return true
        }
        fun word(): String {
            val start = i
            while (i < s.size && (at(i) == 0x2D || at(i) in 0x61..0x7A || at(i) in 0x41..0x5A)) i += 1
            return String(s, start, i - start, Charsets.UTF_8).lowercase()
        }

        fun sum(): Length? {
            var v = product() ?: return null
            while (true) {
                if (eat('+')) { v += product() ?: return null }
                else if (eat('-')) { v += -(product() ?: return null) }
                else return v
            }
        }

        /** `a * b`, `a / b` (one side a number in valid CSS: a factor has no percentage, and the converter writes a
         *  number's px; a product of two lengths is not resolved). */
        fun product(): Length? {
            var v = term() ?: return null
            while (true) {
                if (eat('*')) {
                    val t = term() ?: return null
                    v = if (v.plain) t.scaled(v.px) else if (t.plain) v.scaled(t.px) else return null
                } else if (eat('/')) {
                    val t = term(); if (t == null || !t.plain || t.px == 0.0) return null
                    v = v.scaled(1 / t.px)
                } else return v
            }
        }

        fun term(): Length? {
            spaces()
            if (i >= s.size) return null
            if (at(i) == 0x2D && i + 1 < s.size && !isDigit(at(i + 1)) && at(i + 1) != 0x2E) { // -env(…), -max(…)
                i += 1
                return term()?.let { -it }
            }
            if (isDigit(at(i)) || at(i) == 0x2E || at(i) == 0x2D) return number()
            val name = word()
            if (!eat('(')) return null
            return when (name) {
                "env" -> {
                    spaces()
                    val value = NNEnvLength.variable(word(), env)
                    // a fallback (`env(x, 0px)`) is not needed: the variables always exist
                    while (i < s.size && at(i) != 0x29) i += 1
                    if (value == null || !eat(')')) null else Length(value)
                }
                "calc", "" -> { // calc(), and parentheses inside one (`calc((100% - 2rem) / 3)`)
                    val v = sum() ?: return null
                    if (!eat(')')) null else v
                }
                "max", "min", "clamp" -> {
                    val args = ArrayList<Length>()
                    do { args.add(sum() ?: return null) } while (eat(','))
                    if (!eat(')')) return null
                    if (name == "clamp") { // max(MIN, min(VAL, MAX))
                        if (args.size != 3) return null
                        val upper = compare("min", listOf(args[1], args[2])) ?: return null
                        return compare("max", listOf(args[0], upper))
                    }
                    compare(name, args)
                }
                else -> null
            }
        }

        /** min()/max() of lengths; with a percentage (a box length's: comparing one needs the containing block) the
         *  expression, which the layout resolves. */
        fun compare(name: String, args: List<Length>): Length? {
            if (args.all { it.linear && it.pct == 0.0 && !it.typed }) {
                val px = args.map { it.px }
                return (if (name == "max") px.maxOrNull() else px.minOrNull())?.let { Length(it) }
            }
            if (!percents || args.isEmpty()) return null
            return Length(0.0, 0.0, NNStyleValue.Lst(listOf<NNStyleValue>(NNStyleValue.Keyword(name)) + args.map { it.value }))
        }

        fun number(): Length? {
            val start = i
            if (at(i) == 0x2D) i += 1
            while (i < s.size && (isDigit(at(i)) || at(i) == 0x2E)) i += 1
            if (i < s.size && at(i) == 0x25) { // %
                i += 1
                if (!percents) return null
                return Length(0.0, NNSwift.double(String(s, start, i - 1 - start, Charsets.UTF_8)) ?: return null, typed = true)
            }
            val n = NNSwift.double(String(s, start, i - start, Charsets.UTF_8)) ?: return null
            return px(n, word())?.let { Length(it) }
        }

        fun px(n: Double, unit: String): Double? {
            return when (unit) {
                "px" -> n
                "rem" -> n * (font?.rem ?: 16.0)
                "" -> n // 0, or a factor of a product
                "em" -> font?.let { n * it.em }
                "ch" -> font?.let { n * it.units.ch }
                "ex" -> font?.let { n * it.units.ex }
                "cap" -> font?.let { n * it.units.cap }
                "ic" -> font?.let { n * it.units.ic }
                "lh" -> font?.let { n * it.units.lineHeight }
                "rch" -> font?.let { n * it.rootUnits.ch }
                "rex" -> font?.let { n * it.rootUnits.ex }
                "rcap" -> font?.let { n * it.rootUnits.cap }
                "ric" -> font?.let { n * it.rootUnits.ic }
                "rlh" -> font?.let { n * it.rootUnits.lineHeight }
                "vh", "dvh", "svh", "lvh" -> n / 100 * env.height
                "vw", "dvw", "svw", "lvw" -> n / 100 * env.width
                "vmin" -> n / 100 * minOf(env.width, env.height)
                "vmax" -> n / 100 * maxOf(env.width, env.height)
                in NNCSSText.ABSOLUTE_UNITS -> n * NNCSSText.ABSOLUTE_UNITS.getValue(unit)
                else -> if (unit.startsWith("cq")) containers.unit(unit, env)?.let { n / 100 * it } else null
            }
        }
    }
}

/** Font-relative units of one font in px (CSS Values 4 §6.1.1): the advance of "0" (`ch`), the x-height (`ex`), the cap
 *  height (`cap`), the advance of "水" (`ic`) and the element's line height (`lh`: its computed `line-height`, the font's
 *  normal line height for `normal`). Without the font's metrics, CSS's fallbacks: ½ em, ½ em, the ascent (taken as
 *  0.8 em), 1 em, 1.2 em. */
data class NNFontUnits(val ch: Double, val ex: Double, val cap: Double, val ic: Double, val lineHeight: Double) {
    companion object {
        fun fallback(fontSize: Double) = NNFontUnits(fontSize / 2, fontSize / 2, fontSize * 0.8, fontSize, fontSize * 1.2)
    }
}

/** The font an element's lengths are relative to (its own, or its parent's for `font-size`): `em` and `rem` in px, and its
 *  other units, measured on first use through the table's `fontUnits` (`lh` is the style's line height when it is not
 *  `normal`). */
/** \`lh\`: what \`lh\` is instead of the style's line height (the parent's, in \`line-height\` itself). */
/** `rem`: what rem is instead of the root's font size (the root's own font-size: the initial size). */
internal class NNFontContext(s: NNComputedStyle?, val em: Double, private val table: NNStyleTable, lh: Double? = null, remOverride: Double? = null) {
    val rem = remOverride ?: table.rem
    private val family = s?.get(NNProp.fontFamily)?.keyword ?: "system"
    private val weight = s?.fontWeight ?: 400.0
    private val italic = s?.get(NNProp.fontStyle)?.keyword.let { it == "italic" || it == "oblique" }
    private val lineHeight = lh ?: s?.lineHeightPx
    private val adjust = s?.get(NNProp.fontSizeAdjust)?.keyword
    private val measure = if (s == null) null else table.fontUnits

    val units: NNFontUnits by lazy(LazyThreadSafetyMode.NONE) {
        val u = measure?.invoke(family, em, weight, italic, adjust) ?: NNFontUnits.fallback(em)
        if (lineHeight != null) u.copy(lineHeight = lineHeight) else u
    }

    /** The root font units (CSS Values 4 §6.1.1.2: `rch`, `rex`, `rcap`, `ric`, `rlh`): the root element's font at `rem`. */
    val rootUnits: NNFontUnits by lazy(LazyThreadSafetyMode.NONE) {
        table.rootStyle?.let { NNFontContext(it, rem, table).units } ?: NNFontUnits.fallback(rem)
    }
}

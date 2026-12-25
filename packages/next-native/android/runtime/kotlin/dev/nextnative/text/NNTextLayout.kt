// One CSS inline formatting context on Android's public text primitives (API 29), the
// twin of ios/Runtime/DOM/NNTextLayout.swift (TextKit there): `MeasuredText` style runs per inline element, CSS's greedy
// line breaking over ICU's break opportunities (nextBreak), and our own line boxes: every run contributes its font's
// rounded ascent/descent plus the half-leading of its line-height around a shared baseline, the block's strut
// included (Blink's model). Inline-box backgrounds ("chips", a `<code>` with padding), text decorations and the
// line-clamp / `truncate` ellipsis are drawn here too.
//
// Threads: built, measured and laid out on nn-core (Minikin takes global locks per word, so text stays on one thread);
// a layout at a width is an immutable [Laid] that main only draws (`Canvas.drawTextRun`), never measures.
// Units: device pixels inside, CSS px (dp) at the measuring API.

package dev.nextnative.text

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.text.MeasuredText
import android.text.TextPaint
import dev.nextnative.model.NNSwift
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/** One CSS text decoration line: color, `text-decoration-style`, thickness and underline offset in px (NaN = from the font). */
class NNTextDecoration(val color: Int, val style: String, val thickness: Float, val offset: Float, val skipInk: Boolean = true,
                        /** How far the decorating box's baseline is raised (px; vertical-align): its line stays there under raised
                         *  descendants (CSS Text Decoration 3 §2.1, NNTextLayout.swift NNTextDecoration.shift). */
                        val shift: Float = 0f,
                        /** The decorating box's font size (px; NaN = the run's): an `auto` thickness is a tenth of it on every run
                         *  (CSS Text Decoration 4 §2.2, NNTextLayout.swift NNTextDecoration.fontSize). */
                        val fontSize: Float = Float.NaN,
                        /** The decorating inline box's first character (-1: a block's): a wavy line's waves start at that box's
                         *  start on each line, a block's at its content box's start (NNTextLayout.swift NNTextDecoration.from). */
                        val from: Int = -1,
                        /** `text-underline-position` of the decorating box: `auto`, `from-font` or `under` ([underlineTop]). */
                        val position: String = "auto",
                        /** `text-decoration-thickness: from-font`: the font's underline thickness (the Swift twin's lineThickness);
                         *  `auto` where Paint reports none (Android 37 gives 0 for the WPT underline font, whose position it
                         *  reports), as CSS has it for a font without the metric. */
                        val fromFont: Boolean = false) {
    /** The same line under `text-decoration-skip-ink: none` (one instance, so runs still merge by identity). */
    val inkThrough: NNTextDecoration by lazy { if (!skipInk) this else NNTextDecoration(color, style, thickness, offset, false, shift, fontSize, from, position, fromFont) }

    /** An underline's top edge from the alphabetic baseline (CSS px) in `paint`, `t` CSS px thick: Blink's
     *  ComputeUnderlineOffset (NNTextLayout.swift NNTextDecoration.underlineTop): `auto` a gap of max(1, ⌈t/2⌉) or a set
     *  text-underline-offset rounded; `from-font` the font's underline position (its top) plus the offset, rounded;
     *  `under` the content area's bottom plus the offset, floored, + 1. */
    fun underlineTop(paint: android.graphics.Paint, t: Float, density: Float): Float {
        val off = if (offset.isNaN()) 0f else offset / density
        return when (position) {
            "from-font" -> NNSwift.rounded((paint.underlinePosition / density + off).toDouble()).toFloat()
            "under" -> {
                val fm = paint.fontMetrics
                floor(-fm.ascent / density + fm.descent / density + off) - Math.round(-fm.ascent / density) + 1
            }
            else -> if (offset.isNaN()) max(1f, ceil(t / 2)) else NNSwift.rounded((offset / density).toDouble()).toFloat()
        }
    }

    companion object {
        /** A wavy line `t` CSS px thick: Blink's waves (MakeWave): one cubic every [0] CSS px, its control points [1] off
         *  the axis (the first one down), the thickness at least 1 (NNTextLayout.swift NNTextDecoration.wave). */
        fun wave(t: Float): FloatArray {
            val c = max(1f, t)
            return floatArrayOf(1 + 2 * NNSwift.rounded((2 * c + 0.5f).toDouble()).toFloat(), 0.5f + NNSwift.rounded((3 * c + 0.5f).toDouble()).toFloat())
        }
    }
}

class NNTextLayout internal constructor(
    /** The context's characters: collapsed text, U+2028 for `<br>`, `\n` in `pre`, U+00A0 carrying inline-box padding. */
    val text: CharArray,
    private val baseRuns: Array<Run>,
    private val chips: Array<Chip>,
    /** The block container's line box contribution (its font and line height): px above and below the baseline. */
    private val strutAbove: Float,
    private val strutBelow: Float,
    /** The block wraps its lines (white-space / text-wrap-mode): false, its min-content is its max-content (NNIntrinsic). */
    internal val wraps: Boolean,
    /** line-clamp (0 = none): the last line ends with an ellipsis (set again by [clamp]). */
    private var maxLines: Int,
    /** `text-overflow: ellipsis` (a block whose overflow is not visible): a line that does not wrap (Tailwind `truncate`) or
     *  a wrapped one that still overflows (an unbreakable word) ends with an ellipsis at the end edge. */
    private val ellipsizes: Boolean,
    /** 0 left, 1 center, 2 right, 3 justify. */
    private val align: Int,
    private val density: Float,
    /** The atomic inlines, in text order. */
    val atomics: Array<Atomic> = emptyArray(),
    /** Ruby annotations and emphasis marks, drawn over (under) the glyphs. */
    private val marks: Array<Mark> = emptyArray(),
    /** ::first-line: the runs as the first line styles them and its strut (NNTextLayout.swift FirstLine). */
    private val firstLine: FirstLine? = null,
    /** An outside list marker's ascent with its half-leading (px): the first line's baseline is at least that far down,
     *  as Blink pushes a list item's content down for a taller marker (NGUnpositionedListMarker::AddToBox). */
    private val markerAbove: Float = 0f,
    /** Line breaking (CSS Text 3 §5, the Swift twin's NNTextLayout.Lines): `breakAll` (word-break: break-all) breaks
     *  between any two letters; `wrapAnywhere` 1 (overflow-wrap: break-word) or 2 (anywhere, word-break: break-word:
     *  min-content too) breaks a word too long for its line where it must, which otherwise overflows; `balance`
     *  (text-wrap: balance) evens out the lines of a short text. */
    private val breakAll: Boolean = false,
    private val wrapAnywhere: Int = 0,
    /** line-break: anywhere (CSS Text 3 §5.3): a break between any two graphemes, UAX #14's prohibitions (no-break
     *  spaces, punctuation) and word-break ignored; min-content breaks there too. The Swift twin: character wrapping. */
    private val anywhere: Boolean = false,
    private val balance: Boolean = false,
    /** text-indent of the context's first line (px; the block's first formatted line), and a percentage of the
     *  containing block's width it adds to, resolved at the layout width (0 when unconstrained: a cyclic percentage). */
    private val indentPx: Float = 0f,
    private val indentPercent: Float = 0f,
    /** The same for the other lines (`text-indent: … hanging`, CSS Text 3 §8.1; 0 without). */
    private val restPx: Float = 0f,
    private val restPercent: Float = 0f,
    /** text-align-last: -1 auto (text-align, start for justify), else as [align]. */
    private val alignLast: Int = -1,
    /** The paragraphs' base direction (the box's `direction`), and `unicode-bidi: plaintext` (each paragraph's from its
     *  first strong character): right-to-left text is reordered per line (NNBidiLines). */
    private val rtl: Boolean = false,
    private val plaintext: Boolean = false,
    /** `text-align: start` in a plaintext box: each paragraph's lines start on its own direction's side. */
    private val alignByParagraph: Boolean = false,
    /** text-justify: `auto`, `none`, `inter-word`, `inter-character` ([opportunity]). */
    private val justify: String = "auto",
    /** white-space: break-spaces (CSS Text 3 §3): preserved spaces take room also at a line's end (they do not hang)
     *  and a line may break after each ([breaks], [hangs]; the Swift twin's NNInlineContent.wrapSpaces). */
    private val breakSpaces: Boolean = false,
    /** white-space: pre: preserved spaces at a line's end take room too (only pre-wrap's hang, CSS Text 3 §4.1.3: a float
     *  of four `pre` spaces is 4ch wide, WPT text-overflow-006; the Swift twin's TextKit keeps them on a line that does
     *  not wrap). */
    private val keepsSpaces: Boolean = false,
    /** text-wrap: pretty ([prettyLines]): the block's font size (CSS px), 0 when it does not apply. */
    private val pretty: Float = 0f,
    /** white-space: pre-wrap: a line's hanging spaces belong to the inline boxes that reach the line's end (their
     *  backgrounds cover them, past the line box, as Blink paints them; collapsible spaces at a break are removed). */
    private val hangingPainted: Boolean = false,
    /** word-break: keep-all (CSS Text 3 §5.2): no break between two letters ([NNBreakAll.keepsAll]), in min-content
     *  ([betweenLetters]) and on the lines ([breaks]). The Swift twin's Lines.keepAll. */
    private val keepAll: Boolean = false,
    /** The paint of the ellipses (text-overflow's and line-clamp's): the block container's font and colour (null: the
     *  cut run's; NNTextLayout.swift ellipsisText). */
    private val ellipsisPaint: TextPaint? = null,
) {
    /** The ellipsis paint of line `li` (the first line's under ::first-line). */
    private fun ellipsisPaintOf(li: Int): TextPaint? = (if (li == 0) firstLine?.ellipsisPaint else null) ?: ellipsisPaint

    /** ::first-line (CSS Pseudo 4 §2.2): runs over the same ranges as the context's, styled as on the first line, and the
     *  first line's strut (px). At each width the first line breaks as it would with that style throughout; its
     *  characters then take it ([layout]). */
    class FirstLine(@JvmField val runs: Array<Run>, @JvmField val strutAbove: Float, @JvmField val strutBelow: Float,
                    /** ::first-line's background (ARGB, 0 none) around its font's content area (px), over the line's text. */
                    @JvmField val background: Int = 0, @JvmField val ascent: Float = 0f, @JvmField val descent: Float = 0f,
                    /** the first line's ellipsis paint: the block as ::first-line styles it (Chrome 157: its colour and size) */
                    @JvmField val ellipsisPaint: TextPaint? = null)

    /** The runs laid out: the context's, or with a first line, the composition for the width last laid out. */
    private var runs: Array<Run> = baseRuns

    private fun useRuns(r: Array<Run>) {
        if (r === runs) return
        runs = r
        for (p in paras) { p.measured = null; p.width = -1f; p.advances = null }
        balanceFor = Float.NaN
    }

    /** The first line's runs up to `end`, the context's after it. */
    private fun compose(first: Array<Run>, end: Int): Array<Run> {
        val out = ArrayList<Run>(baseRuns.size + 1)
        for (i in baseRuns.indices) {
            val f = first[i]
            val b = baseRuns[i]
            when {
                f.end <= end -> out.add(f)
                b.start >= end -> out.add(b)
                else -> { out.add(f.slice(f.start, end)); out.add(b.slice(end, b.end)) }
            }
        }
        return out.toTypedArray()
    }

    /** Text drawn over (or under) the glyphs of [start, end), outside the line's text (the twin of NNTextMarks in
     *  NNTextLayout.swift): a ruby annotation centered over its base, or an emphasis mark over (under) each character
     *  that takes one. Its baseline is the base's ascent (descent) edge plus the mark's descent (ascent), where Blink
     *  places a ruby annotation's box and an emphasis mark; the line box grows to hold it. Metrics in px, rounded. */
    class Mark(
        @JvmField val start: Int,
        @JvmField val end: Int,
        @JvmField val text: String,
        @JvmField val paint: TextPaint,
        @JvmField val width: Float,
        @JvmField val ascent: Float,
        @JvmField val descent: Float,
        /** The base text's rounded ascent and descent. */
        @JvmField val baseAscent: Float,
        @JvmField val baseDescent: Float,
        @JvmField val emphasis: Boolean,
        @JvmField val under: Boolean,
    ) {
        /** The line box room it needs above (below) the baseline. */
        val above: Float get() = if (under) 0f else baseAscent + ascent + descent
        val below: Float get() = if (under) baseDescent + ascent + descent else 0f
    }

    /** An atomic inline on the lines (CSS 2.1 §9.2.2: an inline-block, inline-flex or inline-grid box, or a replaced
     *  element), the twin of iOS's NNTextLayout.Atomic: one unbreakable box laid out on its own (NNBox.layoutAtomics) and
     *  placed where its placeholder lands. The placeholder is a U+FFFC replacement run as wide as the margin box (a break
     *  opportunity on each side, as Chrome breaks aaaa<b>…</b>cccc); its line box makes room for the margin box where
     *  `vertical-align` puts it (`align`, NNIntrinsic.ALIGN_*, and its value in CSS px, from the parent inline box's font). */
    class Atomic(@JvmField var index: Int, @JvmField val align: Int, @JvmField val value: Float) {
        /** Its place in the text's atomics (the box's items). */
        @JvmField var ordinal = 0
        /** The margin box's width and height and its baseline from its top, in px (set by `setAtomics`). */
        @JvmField var width = 0f
        @JvmField var height = 0f
        @JvmField var baseline = 0f
        /** The `position: relative` offsets of the inline boxes around it (px): the box is painted that far from its place. */
        @JvmField var dx = 0f
        @JvmField var dy = 0f
        /** px above the line's baseline (`below` = height − above); NaN for top / bottom (aligned with the line box). */
        fun above(density: Float): Float = when (align) {
            dev.nextnative.dom.NNIntrinsic.ALIGN_MIDDLE -> value * density / 2 + height / 2
            dev.nextnative.dom.NNIntrinsic.ALIGN_TEXT_TOP -> value * density
            dev.nextnative.dom.NNIntrinsic.ALIGN_TEXT_BOTTOM -> height - value * density
            dev.nextnative.dom.NNIntrinsic.ALIGN_TOP, dev.nextnative.dom.NNIntrinsic.ALIGN_BOTTOM -> Float.NaN
            else -> baseline + value * density
        }
    }

    /** A style run: a range of [text] drawn with one paint. `pad`: a U+00A0 that only carries an inline box's padding
     *  (or an atomic inline's placeholder: `atomic`). */
    class Run(
        @JvmField val start: Int,
        @JvmField val end: Int,
        @JvmField val paint: TextPaint,
        /** px above / below the baseline this run's inline box needs (its font's rounded metrics + half-leading). */
        @JvmField val above: Float,
        @JvmField val below: Float,
        /** Id of the innermost inline element (hit testing), 0 for the block's own text. */
        @JvmField val element: Int,
        @JvmField val underline: NNTextDecoration?,
        @JvmField val strike: NNTextDecoration?,
        @JvmField val pad: Boolean,
        @JvmField val overline: NNTextDecoration? = null,
        @JvmField val atomic: Atomic? = null,
        /** The text run's style, decorations (NNInlineContent.Decorations) and family (NNFonts.segments; null: the first
         *  available font), for ::first-line. */
        @JvmField val style: dev.nextnative.style.NNComputedStyle? = null,
        @JvmField val decorations: Any? = null,
        @JvmField val family: String? = null,
        /** A tab's width (px, NNInlineContent.appendTab): measured as a replacement of that width; NaN otherwise. */
        @JvmField val width: Float = Float.NaN,
        /** How far its baseline is raised above the line's (px; vertical-align sub, super, lengths, percentages), and
         *  how far it is painted higher still (`position: relative`). */
        @JvmField val shift: Float = 0f,
        @JvmField val lift: Float = 0f,
        /** Its inline boxes' horizontal `position: relative` offsets (px, right: positive): its glyphs and decoration
         *  lines are painted that far over, its line keeps them where they were (CSS 2 §9.4.3; NNTextLayout.swift nnShiftX). */
        @JvmField val liftX: Float = 0f,
        /** Under `line-height: normal`, a run with characters its family may lack (NNInlineContent.addRun): [above] /
         *  [below] are of its whole text, these of its own font(s) only; each line grows by the fonts the platform falls
         *  back to for its characters there ([lineBoxOf]), as Chrome 157 grows only the line an emoji or CJK word is on.
         *  NaN: no such characters. */
        @JvmField val baseAbove: Float = Float.NaN,
        @JvmField val baseBelow: Float = Float.NaN,
        /** A [pad] of an inline box's end edge (its right padding, border or margin: NNInlineContent.addPad), which stays
         *  with the word before a space it follows ([computeMinContent]). */
        @JvmField val closes: Boolean = false,
    ) {
        fun slice(start: Int, end: Int, atomic: Atomic? = this.atomic) = Run(start, end, paint, above, below, element, underline, strike, pad, overline, atomic, style, decorations, family, width, shift, lift, liftX,
            baseAbove, baseBelow, closes)
    }

    /** One text-shadow in px (offset, Skia blur radius) and ARGB. */
    class Shadow(@JvmField val dx: Float, @JvmField val dy: Float, @JvmField val radius: Float, @JvmField val color: Int)

    /** The paint of a run with several text-shadows (CSS order: the first on top): drawn by [Laid.draw] as passes of
     *  their own beneath the text; one shadow stays the paint's shadow layer (NNInlineContent.runPaint). */
    class ShadowPaint(base: TextPaint, @JvmField val shadows: List<Shadow>) : TextPaint(base) {
        /** The paint of shadow `i`: its color, the blur as a mask filter, no shadow layer. */
        private val passes = arrayOfNulls<TextPaint>(shadows.size)
        fun pass(i: Int): TextPaint = passes[i] ?: TextPaint(this).also { p ->
            p.clearShadowLayer()
            p.color = shadows[i].color
            if (shadows[i].radius > 0.01f) p.maskFilter = android.graphics.BlurMaskFilter(shadows[i].radius, android.graphics.BlurMaskFilter.Blur.NORMAL)
            passes[i] = p
        }
    }

    /** Background and border of an inline element, drawn around its glyphs' content area like a CSS inline box. */
    class Chip(
        @JvmField val start: Int,
        @JvmField val end: Int,
        @JvmField val color: Int,
        @JvmField val borderColor: Int,
        @JvmField val borderWidth: Float,
        @JvmField val radius: Float,
        /** Vertical padding + border: paint only, as in CSS. */
        @JvmField val padTop: Float,
        @JvmField val padBottom: Float,
        @JvmField val ascent: Float,
        @JvmField val descent: Float,
        /** Space after it inside its characters' advance (an inside list marker's shape and the gap after it). */
        @JvmField val marginRight: Float = 0f,
        /** A polygon filled instead of the rectangle (unit-square x, y pairs: a list marker's disclosure triangle). */
        @JvmField val polygon: FloatArray? = null,
        /** `background-clip: text` (Backgrounds 4 §2.1): the gradient layer and the color drawn through the range's own
         *  glyphs, over the chip's area (Laid.drawClipText). */
        @JvmField val clip: dev.nextnative.style.NNStyleValue? = null,
        @JvmField val clipColor: Int = 0,
        @JvmField val matrix: dev.nextnative.style.NNColorMatrix? = null,
        /** The inline box's outline (Laid.drawOutline): width, color, offset (px). */
        @JvmField val outlineWidth: Float = 0f,
        @JvmField val outlineColor: Int = 0,
        @JvmField val outlineOffset: Float = 0f,
        /** `box-decoration-break: clone`: each fragment drawn as a whole box (radii and border on every side); `slice`
         *  (false, the initial value): one box cut at the line breaks, open on the broken sides (Fragmentation 3 §5.4). */
        @JvmField val clone: Boolean = false,
        /** Its outer box-shadows (px), first on top (Laid.drawShadows). */
        @JvmField val shadows: Array<BoxShadow> = emptyArray(),
        /** `outline-style: auto`: Chrome's focus ring (Laid.drawOutline). */
        @JvmField val outlineAuto: Boolean = false,
        /** The box's horizontal `position: relative` offset (its own and its inline ancestors', px): painted that far over. */
        @JvmField val shiftX: Float = 0f,
        /** Borders whose sides differ in width, color or style, or are not solid: drawn by the boxes' border painter
         *  (render/NNBorders) per fragment instead of [borderWidth]'s ring (NNTextLayout.swift Chip.sides). */
        @JvmField val sides: Sides? = null,
        /** A split inline's part (NNInlineContent.Part) that does not hold the box's start (end): open there too. */
        @JvmField val openStart: Boolean = false,
        @JvmField val openEnd: Boolean = false,
        /** The box's vertical `position: relative` offset (its own and its inline ancestors', px, up): painted that far up,
         *  with its glyphs (iOS: the chip's rects from the moved glyphs). */
        @JvmField val liftY: Float = 0f,
        /** An empty box laid out before the collapsible space that preceded it (NNInlineContent.append): painted after
         *  that space where the space is not at the line's end, as Chrome 157 places it. */
        @JvmField val beforeSpace: Boolean = false,
    ) {
        /** The same chip over other characters. */
        fun moved(start: Int, end: Int) = Chip(start, end, color, borderColor, borderWidth, radius, padTop, padBottom, ascent, descent, marginRight, polygon,
            clip, clipColor, matrix, outlineWidth, outlineColor, outlineOffset, clone, shadows, outlineAuto, shiftX, sides, openStart, openEnd, liftY, beforeSpace)
        val clipsText: Boolean get() = clip != null || clipColor != 0
    }

    /** An inline box's border sides: widths (px), styles and colors (ARGB), top, right, bottom, left. */
    class Sides(@JvmField val w: FloatArray, @JvmField val styles: Array<String>, @JvmField val colors: IntArray)

    /** An outer box-shadow of an inline box (CSS Backgrounds 3 §7.1), px. */
    class BoxShadow(@JvmField val dx: Float, @JvmField val dy: Float, @JvmField val blur: Float, @JvmField val spread: Float, @JvmField val color: Int)

    /** An inline box's shadows: its fragments' rectangles (px: left, top, right, bottom each, in its order), its radius,
     *  whether it is cloned and its paragraph's direction. */
    class InlineShadows(@JvmField val rects: FloatArray, @JvmField val chip: Chip, @JvmField val rtl: Boolean)

    /** An inline box's outline: its fragments' rectangles (px: left, top, right, bottom each), width, color, offset. */
    class InlineOutline(@JvmField val rects: FloatArray, @JvmField val width: Float, @JvmField val color: Int, @JvmField val offset: Float,
                        /** The effect whose layer draws it (-1: none; Laid.drawEffect). */
                        @JvmField val owner: Int = -1,
                        /** `auto`: Chrome's focus ring; its corner radius on the offset edge (px, at least 3 CSS px). */
                        @JvmField val auto: Boolean = false, @JvmField val radius: Float = 0f)

    /** A positioned inline box that is the containing block of absolute boxes met in it (NNInlineContent.addInlineBox):
     *  its element, its geometry as a chip's (no paint; empty: where it is), its border widths (px: left, top, right,
     *  bottom) and its relative offset (px). iOS's twin: NNTextLayout.InlineBox. */
    class InlineBox(@JvmField val element: Int, @JvmField val chip: Chip, @JvmField val border: FloatArray, @JvmField val dx: Float, @JvmField val dy: Float,
                    /** Its content starts with collapsible white space: its start stays on the line before when that space
                     *  is a line break (boxRects). */
                    @JvmField val glue: Boolean = false)
    var inlineBoxes: Array<InlineBox> = emptyArray()

    /** An inline box with a `clip-path`, `mask`, `filter` (blur, drop-shadow, url()) or `mix-blend-mode`: a stacking
     *  context, painted after the line's other content (CSS 2.1 Appendix E step 8) as a layer of its own over its
     *  fragments' union (NNInlineEffects.kt, Laid.drawEffect). Its geometry as a chip's (no paint) and its element's
     *  style; the outermost only. The Swift twin's NNTextLayout.Effect. */
    class Effect(@JvmField val chip: Chip, @JvmField val style: dev.nextnative.style.NNComputedStyle)
    var effects: Array<Effect> = emptyArray()
    /** The document url() references resolve in (`filter: url(#f)` on an inline box). */
    var document: dev.nextnative.dom.NNDocument? = null

    /** blur() (`drop` false: σ px) or drop-shadow() (offset and σ in px, its color) of an inline box's filter. */
    class EffectFilter(@JvmField val drop: Boolean, @JvmField val x: Float, @JvmField val y: Float, @JvmField val sigma: Float, @JvmField val color: Int)

    /** An effect at one width (NNInlineEffects.draw): its characters, its fragments' union (px: left, top, right,
     *  bottom), its clip path (px from the union's corner; against its first fragment: Blink's and Gecko's reference box), mask gradients, filters with the room they take, blend mode
     *  and url() filter. */
    class EffectDraw(@JvmField val start: Int, @JvmField val end: Int, @JvmField val rect: FloatArray, @JvmField val clip: Path?,
                     @JvmField val masks: List<dev.nextnative.render.NNGradientDraw>?, @JvmField val filters: List<EffectFilter>,
                     @JvmField val pad: Float, @JvmField val blend: android.graphics.BlendMode?,
                     @JvmField val svg: dev.nextnative.render.NNSVGBoxEffects?, @JvmField val density: Float,
                     /** The group's opacity (an inline box's `opacity`, the layer's alpha). */
                     @JvmField val alpha: Float = 1f)

    /** A range of the text under `line-break: strict | normal | loose` (CSS Text 3 §5.3) in content language `lang`. */
    class LineBreaks(@JvmField val start: Int, @JvmField val end: Int, @JvmField val value: String, @JvmField val lang: String?)
    /** The text's tailored line-break ranges ([breaks]: ICU's `lb` rules there, as Blink's break iterator per style). */
    var lineBreaks: Array<LineBreaks> = emptyArray()

    /** An inline box's `background-clip: text`: its characters, its line fragments (px: left, top, right, bottom each) and
     *  its paints (the gradients' strip is the fragments end to end). */
    class ClipText(@JvmField val start: Int, @JvmField val end: Int, @JvmField val frags: FloatArray,
                   @JvmField val gradients: List<dev.nextnative.render.NNGradientDraw?>, @JvmField val color: Int)

    /** A layout at one width: what main draws. All values in px relative to the content box's top-left. */
    class Laid internal constructor(
        val width: Float,
        val height: Float,
        @JvmField internal val text: CharArray,
        /** Per drawn segment: run index, start, end, x, baseline. */
        @JvmField internal val segRun: IntArray,
        @JvmField internal val segStart: IntArray,
        @JvmField internal val segEnd: IntArray,
        @JvmField internal val segX: FloatArray,
        @JvmField internal val segY: FloatArray,
        @JvmField internal val paints: Array<TextPaint>,
        /** Decorations: x0, x1, top, thickness per line (Blink's geometry, whole CSS px); color and style apart. */
        @JvmField internal val decoGeom: FloatArray,
        @JvmField internal val decoColor: IntArray,
        @JvmField internal val decoStyle: Array<String>,
        /** Chips: left, top, right, bottom, radius, border width per rect; fill and border colors apart. */
        @JvmField internal val chipGeom: FloatArray,
        @JvmField internal val chipFill: IntArray,
        @JvmField internal val chipStroke: IntArray,
        /** Line boxes: top, baseline, bottom, x, width per line (hit testing, frames of inline elements). */
        @JvmField val lineGeom: FloatArray,
        /** The atomics' margin-box origins: x, y per atomic (px; NaN: on no line, after a line-clamp's last). */
        @JvmField val atomicGeom: FloatArray,
        /** Marks: x, baseline per drawn mark; its text and paint apart. */
        @JvmField internal val markGeom: FloatArray = FloatArray(0),
        @JvmField internal val markText: Array<String> = emptyArray(),
        @JvmField internal val markPaint: Array<TextPaint> = emptyArray(),
        /** Per decoration line: where a double line's second line is, in px from the first (down, or up for overlines). */
        @JvmField internal val decoOut: FloatArray = FloatArray(0),
        /** Per decoration line: a wavy line's axis from its top, its wave length and control point distance, and the x its
         *  waves are in phase from (the decorating box's start), in px. */
        @JvmField internal val decoWave: FloatArray = FloatArray(0),
        @JvmField internal val decoUnit: FloatArray = FloatArray(0),
        @JvmField internal val decoControl: FloatArray = FloatArray(0),
        @JvmField internal val decoAnchor: FloatArray = FloatArray(0),
        /** Per decoration line: its run's several text-shadows (null: none, or one drawn by the shadow layer). */
        @JvmField internal val decoShadow: Array<ShadowPaint?> = emptyArray(),
        /** Per decoration line: x0, x1 pairs (px) where it skips the glyphs' ink (text-decoration-skip-ink), or null. */
        @JvmField internal val decoGaps: Array<FloatArray?> = emptyArray(),
        /** Beside floats (exclusions): each line's first character, and the px of each line the floats take (what the
         *  lines' positions asked for: the breaks are redone until they agree). */
        @JvmField internal val lineStarts: IntArray = IntArray(0),
        @JvmField internal val wantIndents: IntArray? = null,
        /** Per line: the px a justification opportunity on it adds (0: not justified; bidiPoint). */
        @JvmField internal val lineJustify: FloatArray = FloatArray(0),
        /** Per chip: the polygon it fills instead (NNTextLayout.Chip.polygon), or null. */
        @JvmField internal val chipPoly: Array<FloatArray?> = emptyArray(),
        @JvmField internal val clipTexts: Array<ClipText> = emptyArray(),
        @JvmField internal val outlines: Array<InlineOutline> = emptyArray(),
        /** Per segment: drawn right to left (a reordered line's rtl piece, NNBidiLines); null: every segment left to right. */
        @JvmField internal val segRtl: BooleanArray? = null,
        /** The inline boxes' (inlineBoxes) fragments: element id to left, top, right, bottom per line (px). */
        @JvmField internal val boxRects: Map<Int, FloatArray> = emptyMap(),
        /** Per chip rect (chipGeom): its open sides under `box-decoration-break: slice` (1: left, 2: right). */
        @JvmField internal val chipOpen: IntArray = IntArray(0),
        /** Per chip rect: its sides (Chip.sides) or null. */
        @JvmField internal val chipSides: Array<Sides?> = emptyArray(),
        @JvmField internal val shadows: Array<InlineShadows> = emptyArray(),
        /** Tree order (draw): per line its first segment and its first chip rect (one more entry: the ends); per chip rect
         *  the character it is painted at (where its box starts on the line), its box's shadows (an index in [shadows],
         *  -1: none) and which of their fragments it is. */
        @JvmField internal val lineSeg: IntArray = IntArray(0),
        @JvmField internal val lineChip: IntArray = IntArray(0),
        @JvmField internal val chipKey: IntArray = IntArray(0),
        @JvmField internal val chipShadow: IntArray = IntArray(0),
        @JvmField internal val chipShadowFrag: IntArray = IntArray(0),
        /** Per chip rect: the `background-clip: text` whose fragment it is ([clipTexts] index, -1: none), drawn after its
         *  own fill, so its clipped background is under its glyphs, in tree order (the Swift twin's drawInTreeOrder; WPT
         *  clip-text-inline), over an outer box's background on its line. [chipClipFrag]: which of its fragments. */
        @JvmField internal val chipClip: IntArray = IntArray(0),
        @JvmField internal val chipClipFrag: IntArray = IntArray(0),
        /** Per chip rect: the effect whose layer draws it (-1: none); the effects (Effect, EffectDraw), at the layout's
         *  indices (null: on no line, e.g. a span of one space the line broke at). */
        @JvmField internal val chipOwner: IntArray = IntArray(0),
        @JvmField internal val effects: Array<EffectDraw?> = emptyArray(),
        /** Per decoration line and per mark: the effect whose layer draws it (-1: none). */
        @JvmField internal val decoOwner: IntArray = IntArray(0),
        @JvmField internal val markOwner: IntArray = IntArray(0),
        /** Device px per CSS px (the dash pattern's thresholds are in CSS px). */
        @JvmField internal val density: Float = 1f,
    ) {
        private fun rtl(s: Int) = segRtl != null && segRtl[s]
        // Paints made on first use: most text draws none of them (a Paint is a native object and a Cleaner; one text
        // layout per text box, by the ten thousand on a long page: ios-heap-per-box)
        private var chipPaint0: Paint? = null
        private val chipPaint: Paint get() = chipPaint0 ?: Paint(Paint.ANTI_ALIAS_FLAG).also { chipPaint0 = it }
        private var sidePaint0: Paint? = null
        private val sidePaint: Paint get() = sidePaint0 ?: Paint(Paint.ANTI_ALIAS_FLAG).also { sidePaint0 = it }
        private var sideStroke0: Paint? = null
        private val sideStroke: Paint get() = sideStroke0 ?: Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }.also { sideStroke0 = it }
        private var clipInPaint0: Paint? = null
        private val clipInPaint: Paint get() = clipInPaint0 ?: Paint().apply { xfermode = android.graphics.PorterDuffXfermode(android.graphics.PorterDuff.Mode.SRC_IN) }.also { clipInPaint0 = it }
        private var decoPaint0: Paint? = null
        private val decoPaint: Paint get() = decoPaint0 ?: Paint(Paint.ANTI_ALIAS_FLAG).also { decoPaint0 = it }
        private val rect = RectF()

        /** The glyphs alone in opaque black at (`left`, `top`): the mask of `background-clip: text` (NNBoxView); its
         *  decoration lines too, whatever their colour (Backgrounds 4 §2.1: the text's painted shape; WPT
         *  clip-text-text-decorations: `color: transparent` decorations clip the background as Chrome). */
        fun drawGlyphMask(canvas: Canvas, left: Float, top: Float) {
            for (d in decoColor.indices) drawDecoration(canvas, d, left, top, -0x1000000)
            for (s in segRun.indices) {
                val count = segEnd[s] - segStart[s]
                if (count <= 0) continue
                val mask = glyphMaskPaint
                mask.set(paints[segRun[s]])
                mask.shader = null
                mask.color = -0x1000000
                canvas.drawTextRun(text, segStart[s], count, segStart[s], count, left + glyphX(s), top + segY[s], rtl(s), mask)
            }
        }

        /** Fast containment check for a small blend group. A line box alone doesn't bound its glyphs
         *  (overhang, small line-height, negative letter-spacing). Check the same ink as effectInk,
         *  at the drawTextRun origin. More complex runs keep the full overflow layer. */
        internal fun plainInkInside(left: Float, top: Float, area: RectF): Boolean {
            if (segRun.size > 8 || text.size > 128 || chipFill.isNotEmpty() || effects.isNotEmpty() ||
                decoColor.isNotEmpty() || markText.isNotEmpty() || outlines.isNotEmpty()) return false
            val bounds = android.graphics.Rect()
            for (s in segRun.indices) {
                val count = segEnd[s] - segStart[s]
                if (count <= 0) continue
                val p = paints[segRun[s]]
                if (rtl(s) || p is ShadowPaint || p.shadowLayerRadius > 0f) return false
                p.getTextBounds(text, segStart[s], count, bounds)
                val x = left + glyphX(s)
                val y = top + segY[s]
                if (!area.contains(x + bounds.left, y + bounds.top, x + bounds.right, y + bounds.bottom)) return false
            }
            return true
        }

        /** Draws at (`left`, `top`) in px. Main thread. */
        fun draw(canvas: Canvas, left: Float, top: Float) {
            if (chipFill.isEmpty() && effects.isEmpty()) { // no inline box paints: the text's shadows under it, then the text
                drawTextShadows(canvas, 0, segRun.size, left, top, decorations = true)
                drawSegments(canvas, 0, segRun.size, left, top)
            } else drawInTreeOrder(canvas, left, top, -1)
            drawMarksAndDecorations(canvas, left, top, -1)
            for (o in outlines) if (o.owner < 0) drawOutline(canvas, o, left, top)
            for (k in effects.indices) drawEffect(canvas, k, left, top)
        }

        /** The emphasis marks, ruby annotations and decoration lines of effect `owner`'s layer (-1: the rest). */
        private fun drawMarksAndDecorations(canvas: Canvas, left: Float, top: Float, owner: Int) {
            for (m in markText.indices) if (markOwnerOf(m) == owner) canvas.drawText(markText[m], left + markGeom[m * 2], top + markGeom[m * 2 + 1], markPaint[m])
            for (d in decoColor.indices) if (decoOwnerOf(d) == owner) drawDecoration(canvas, d, left, top, decoColor[d])
        }
        private fun markOwnerOf(m: Int) = if (m < markOwner.size) markOwner[m] else -1
        private fun decoOwnerOf(d: Int) = if (d < decoOwner.size) decoOwner[d] else -1

        /** Per segment: the effect whose layer draws it (-1: none); null without effects. */
        private val segOwner: IntArray? by lazy {
            if (effects.isEmpty()) null else IntArray(segRun.size) { k -> effects.indexOfFirst { it != null && segStart[k] >= it.start && segEnd[k] <= it.end } }
        }
        private fun owner(k: Int) = segOwner?.get(k) ?: -1

        /** Effect `k`'s layer (NNInlineEffects.kt): its content in tree order, clipped by its clip path, filtered (a
         *  RenderNode's RenderEffect, or its url() filter's graph on a picture of it), masked and blended. */
        private fun drawEffect(canvas: Canvas, k: Int, left: Float, top: Float) {
            val e = effects[k] ?: return
            if (android.os.Build.VERSION.SDK_INT >= 31 && canvas.isHardwareAccelerated) {
                // a node over the content's ink (its shadows, outlines, text-shadows, underlines reach past its fragments)
                // and the filter's reach around it, composited as a layer with the blend mode: a saveLayer on the view's
                // canvas is bounded by the view's box, which cut the ink past it and offset a filter node reaching past it
                val ink = effectInk(k)
                val x0 = kotlin.math.floor(left + ink.left - e.pad).toInt(); val y0 = kotlin.math.floor(top + ink.top - e.pad).toInt()
                val x1 = ceil(left + ink.right + e.pad).toInt(); val y1 = ceil(top + ink.bottom + e.pad).toInt()
                val node = android.graphics.RenderNode("nn-inline-effect")
                node.setPosition(x0, y0, x1, y1)
                node.setUseCompositingLayer(true, e.blend?.let { m -> Paint().also { it.blendMode = m } })
                if (e.alpha < 1f) node.alpha = e.alpha.coerceIn(0f, 1f) // the group's opacity (an inline box's `opacity`)
                val rc = node.beginRecording()
                rc.translate(-x0.toFloat(), -y0.toFloat())
                drawEffectLayer(rc, e, k, left, top, intArrayOf(x0, y0, x1, y1))
                node.endRecording()
                canvas.drawRenderNode(node) // (at its position: drawRenderNode moves it there)
                return
            }
            val save = canvas.saveLayer(null, if (e.blend == null && e.alpha >= 1f) null
                else layerPaint.also { it.blendMode = e.blend; it.alpha = (e.alpha.coerceIn(0f, 1f) * 255).roundToInt() })
            drawEffectLayer(canvas, e, k, left, top, null)
            canvas.restoreToCount(save)
        }

        /** Effect `k`'s content in its layer: clipped by its clip path, filtered (`node`: the layer's bounds, px; a
         *  RenderNode's RenderEffect, or its url() filter's graph on a picture of it), masked. */
        private fun drawEffectLayer(canvas: Canvas, e: EffectDraw, k: Int, left: Float, top: Float, node: IntArray?) {
            val l = left + e.rect[0]; val t = top + e.rect[1]; val r = left + e.rect[2]; val b = top + e.rect[3]
            val content = { c: Canvas ->
                drawInTreeOrder(c, left, top, k)
                drawMarksAndDecorations(c, left, top, k)
                for (o in outlines) if (o.owner == k) drawOutline(c, o, left, top)
            }
            canvas.save()
            e.clip?.let { canvas.translate(l, t); canvas.clipPath(it); canvas.translate(-l, -t) }
            val svg = e.svg?.node
            if (svg != null) {
                drawSvgFiltered(canvas, e, svg, l, t, content)
            } else if (e.filters.isNotEmpty() && node != null) { // (API 31: RenderEffect)
                val (x0, y0, x1, y1) = node
                val filtered = android.graphics.RenderNode("nn-inline-filter")
                filtered.setPosition(x0, y0, x1, y1)
                val rc = filtered.beginRecording()
                rc.translate(-x0.toFloat(), -y0.toFloat())
                content(rc)
                filtered.endRecording()
                filtered.setRenderEffect(NNInlineEffects.renderEffect(e.filters))
                canvas.drawRenderNode(filtered) // (at its position, as the layer's)
            } else content(canvas)
            e.masks?.let { masks -> // the mask layers over the reference box, kept where they are (DST_IN): none outside it
                val m = canvas.saveLayer(null, maskInPaint) // (mask-clip: border-box, CSS Masking 1 §7.3: the ink past it masked out)
                canvas.translate(l, t)
                for (g in masks.asReversed()) { chipPaint.style = Paint.Style.FILL; chipPaint.color = -0x1000000; chipPaint.shader = g.shader(); canvas.drawRect(0f, 0f, r - l, b - t, chipPaint) }
                chipPaint.shader = null
                canvas.restoreToCount(m)
            }
            canvas.restore()
        }

        /** `filter: url(#f)`: the content recorded over the filters' grid (CSS px from the reference box's corner), played
         *  into a bitmap, the graph run on it (NNSVGBoxDrawer.run, here on main: an inline box's picture is small). */
        private fun drawSvgFiltered(canvas: Canvas, e: EffectDraw, n: dev.nextnative.render.NNSVGNode, l: Float, t: Float, content: (Canvas) -> Unit) {
            val d = e.density
            val grid = android.graphics.RectF()
            var any = false
            for (f in n.filters) { if (f.region.isEmpty) return; if (any) grid.union(f.region) else { grid.set(f.region); any = true } }
            if (!any || grid.isEmpty) return
            val w = ceil(grid.width() * d).toInt(); val h = ceil(grid.height() * d).toInt()
            if (w <= 0 || h <= 0 || w.toLong() * h > 4_000_000L) return
            val picture = android.graphics.Picture()
            val pc = picture.beginRecording(w, h)
            pc.translate(-grid.left * d - l, -grid.top * d - t)
            content(pc)
            picture.endRecording()
            val image = dev.nextnative.render.NNSVGBoxDrawer.filtered(picture, n, grid, w, h, d) ?: return
            canvas.drawBitmap(image, null, android.graphics.RectF(l + grid.left * d, t + grid.top * d, l + grid.right * d, t + grid.bottom * d), effectPaint.also { it.blendMode = null })
        }
        private var effectPaint0: Paint? = null
        private val effectPaint: Paint get() = effectPaint0 ?: Paint(Paint.FILTER_BITMAP_FLAG).also { effectPaint0 = it }
        private var layerPaint0: Paint? = null
        private val layerPaint: Paint get() = layerPaint0 ?: Paint().also { layerPaint0 = it }

        /** What effect `k`'s layer draws, px from the content box's corner (CSS Overflow 3 §2.2 ink overflow): its
         *  fragments, its glyphs with their text-shadows, its decoration lines and marks, its boxes' shadows and outlines.
         *  The Swift twin's NNTextLayout.effectBox `ink`. */
        private fun effectInk(k: Int): RectF = inks.getOrPut(k) {
            val e = effects.getOrNull(k)
            val ink = if (e == null) RectF() else RectF(e.rect[0], e.rect[1], e.rect[2], e.rect[3])
            val b = android.graphics.Rect()
            val r = RectF()
            fun shadowed(p: Paint, out: Float = 0f) { // r and its text-shadows into ink
                var o = out
                ink.union(r.left - o, r.top - o, r.right + o, r.bottom + o)
                if (p is ShadowPaint) for (sh in p.shadows) { o = out + 2 * sh.radius; ink.union(r.left + sh.dx - o, r.top + sh.dy - o, r.right + sh.dx + o, r.bottom + sh.dy + o) }
                else if (android.os.Build.VERSION.SDK_INT >= 29 && p.shadowLayerRadius > 0f) {
                    o = out + 2 * p.shadowLayerRadius
                    ink.union(r.left + p.shadowLayerDx - o, r.top + p.shadowLayerDy - o, r.right + p.shadowLayerDx + o, r.bottom + p.shadowLayerDy + o)
                }
            }
            for (s in segRun.indices) if (owner(s) == k && segEnd[s] > segStart[s]) {
                val p = paints[segRun[s]]
                p.getTextBounds(text, segStart[s], segEnd[s] - segStart[s], b)
                r.set(b); r.offset(if (k < 0) glyphX(s) else segX[s], segY[s]); shadowed(p)
            }
            for (d in decoColor.indices) if (decoOwnerOf(d) == k) {
                val g = d * 4
                // a double line's second line (down, or up for an overline), a wavy line's waves around its axis
                val second = decoOut.getOrElse(d) { 0f }.takeIf { decoStyle[d] == "double" } ?: 0f
                val wave = if (decoStyle[d] == "wavy") abs(decoWave.getOrElse(d) { 0f }) + decoControl.getOrElse(d) { 0f } else 0f
                r.set(decoGeom[g], decoGeom[g + 2] + min(second, 0f) - wave, decoGeom[g + 1], decoGeom[g + 2] + decoGeom[g + 3] + max(second, 0f) + wave)
                shadowed(decoShadow.getOrNull(d) ?: decoPaint)
            }
            for (m in markText.indices) if (markOwnerOf(m) == k) {
                markPaint[m].getTextBounds(markText[m], 0, markText[m].length, b)
                r.set(b); r.offset(markGeom[m * 2], markGeom[m * 2 + 1]); ink.union(r)
            }
            for (sh in shadows) if (chipOwnerOf(sh.chip) == k) for (bs in sh.chip.shadows) {
                val o = bs.blur + bs.spread
                for (q in sh.rects.indices step 4) ink.union(sh.rects[q] + bs.dx - o, sh.rects[q + 1] + bs.dy - o, sh.rects[q + 2] + bs.dx + o, sh.rects[q + 3] + bs.dy + o)
            }
            for (o in outlines) if (o.owner == k) {
                val w = o.width + max(o.offset, 0f)
                for (q in o.rects.indices step 4) ink.union(o.rects[q] - w, o.rects[q + 1] - w, o.rects[q + 2] + w, o.rects[q + 3] + w)
            }
            ink
        }
        /** A fading ancestor includes unfiltered runs (-1) and each inline effect's padded layer. */
        internal fun includeInk(x: Float, y: Float, out: RectF) {
            for (k in -1 until effects.size) {
                if (k >= 0 && effects[k] == null) continue
                val pad = effects.getOrNull(k)?.pad ?: 0f
                val r = effectInk(k)
                out.union(x + r.left - pad, y + r.top - pad, x + r.right + pad, y + r.bottom + pad)
            }
        }
        private val inks = HashMap<Int, RectF>()
        /** The effect a chip's characters are in (-1: none). */
        private fun chipOwnerOf(c: Chip) = effects.indexOfFirst { it != null && c.start >= it.start && c.end <= it.end }
        private var maskInPaint0: Paint? = null
        private val maskInPaint: Paint get() = maskInPaint0 ?: Paint().apply { xfermode = android.graphics.PorterDuffXfermode(android.graphics.PorterDuff.Mode.DST_IN) }.also { maskInPaint0 = it }

        /** The inline boxes and the text in tree order, line by line (CSS 2.1 Appendix E step 7, Blink's fragment order):
         *  on each line, each box's fragment (its shadows, then its background and border) before the text from where the
         *  box starts, so it covers the text of the boxes before it (`box-shadow-overlapping-001`) and an inner box's
         *  background is over its outer one's (a highlighted span inside a link with a background). The Swift twin's
         *  NNTextLayout.drawInTreeOrder. */
        /** `owner`: the effect whose layer this is (its segments and chip rects only), -1: the rest. */
        private fun drawInTreeOrder(canvas: Canvas, left: Float, top: Float, owner: Int) {
            drawDecorationShadows(canvas, left, top, owner = owner)
            val n = lineSeg.size - 1
            for (li in 0 until n) {
                var g = lineSeg[li]
                val sEnd = lineSeg[li + 1]
                var c = lineChip[li]
                val cEnd = lineChip[li + 1]
                for (k in lineSeg[li] until sEnd) {
                    if (c >= cEnd || chipKey[c] > segStart[k]) continue
                    drawTextShadows(canvas, g, k, left, top, decorations = false, owner = owner)
                    drawSegments(canvas, g, k, left, top, owner)
                    g = k
                    while (c < cEnd && chipKey[c] <= segStart[k]) { if (ownerOfChip(c) == owner) drawChipAndClip(canvas, c, li, left, top); c++ }
                }
                drawTextShadows(canvas, g, sEnd, left, top, decorations = false, owner = owner)
                drawSegments(canvas, g, sEnd, left, top, owner)
                while (c < cEnd) { if (ownerOfChip(c) == owner) drawChipAndClip(canvas, c, li, left, top); c++ }
            }
            val rest = if (n >= 0) lineSeg[n] else 0 // an ellipsis or a hyphen drawn as a segment of its own
            drawTextShadows(canvas, rest, segRun.size, left, top, decorations = false, owner = owner)
            drawSegments(canvas, rest, segRun.size, left, top, owner)
        }
        private fun ownerOfChip(c: Int) = if (c < chipOwner.size) chipOwner[c] else -1
        private fun drawChipAndClip(canvas: Canvas, c: Int, line: Int, left: Float, top: Float) {
            drawChipRect(canvas, c, left, top)
            if (c < chipClip.size && chipClip[c] >= 0) drawClipText(canvas, clipTexts[chipClip[c]], chipClipFrag[c], line, left, top)
        }

        /** Where segment `s`'s glyphs are drawn: Minikin puts half of a paint's letter-spacing before each cluster and
         *  half after, Blink and TextKit's kern all of it after (CSS Text 3 §8.2 leaves the side to the UA; Chrome 157
         *  draws `XX` at letter-spacing 20px at 0 and 40): the run is drawn that half to the left. Its advances, and so
         *  segX, decorations and hit tests, are the same either way. */
        private fun glyphX(s: Int): Float = paints[segRun[s]].let { segX[s] - it.letterSpacing * it.textSize / 2 }

        private fun drawSegments(canvas: Canvas, from: Int, to: Int, left: Float, top: Float, owner: Int = -1) {
            for (s in from until to) {
                val count = segEnd[s] - segStart[s]
                if (count <= 0 || owner(s) != owner) continue
                canvas.drawTextRun(text, segStart[s], count, segStart[s], count, left + glyphX(s), top + segY[s], rtl(s), paints[segRun[s]])
            }
        }

        /** Several text-shadows of a run (CSS Text Decoration 3 §4: beneath the text, the last at the bottom, each with
         *  the decoration lines), as NNTextLayout.swift's drawShadows: the segments [from, to)'s, and the decoration
         *  lines' when `decorations`. */
        private fun drawTextShadows(canvas: Canvas, from: Int, to: Int, left: Float, top: Float, decorations: Boolean, owner: Int = -1) {
            var most = 0
            for (p in paints) if (p is ShadowPaint) most = max(most, p.shadows.size)
            for (k in most - 1 downTo 0) {
                for (s in from until to) {
                    val p = paints[segRun[s]] as? ShadowPaint ?: continue
                    val count = segEnd[s] - segStart[s]
                    if (k >= p.shadows.size || count <= 0 || owner(s) != owner) continue
                    val sh = p.shadows[k]
                    canvas.drawTextRun(text, segStart[s], count, segStart[s], count, left + glyphX(s) + sh.dx, top + segY[s] + sh.dy, rtl(s), p.pass(k))
                }
                if (decorations) drawDecorationShadows(canvas, left, top, k)
            }
        }

        private fun drawDecorationShadows(canvas: Canvas, left: Float, top: Float, only: Int = -1, owner: Int = -1) {
            for (d in decoShadow.indices) {
                val p = decoShadow[d] ?: continue
                if (decoOwnerOf(d) != owner) continue
                for (k in p.shadows.size - 1 downTo 0) {
                    if (only >= 0 && k != only) continue
                    val sh = p.shadows[k]
                    decoPaint.maskFilter = p.pass(k).maskFilter
                    drawDecoration(canvas, d, left + sh.dx, top + sh.dy, sh.color)
                }
            }
            decoPaint0?.maskFilter = null
        }

        /** Chip rect `i` (chipGeom): its box's shadows there, then its background and border. */
        private fun drawChipRect(canvas: Canvas, i: Int, left: Float, top: Float) {
            if (i < chipShadow.size && chipShadow[i] >= 0) drawShadows(canvas, shadows[chipShadow[i]], left, top, chipShadowFrag[i])
            val g = i * 6
            rect.set(left + chipGeom[g], top + chipGeom[g + 1], left + chipGeom[g + 2], top + chipGeom[g + 3])
            val r = min(chipGeom[g + 4], min(rect.height() / 2, rect.width() / 2))
            val poly = if (i < chipPoly.size) chipPoly[i] else null
            if (poly != null) { // a disclosure triangle
                chipPaint.style = Paint.Style.FILL
                chipPaint.color = chipFill[i]
                val path = android.graphics.Path()
                for (k in poly.indices step 2) {
                    val x = rect.left + poly[k] * rect.width()
                    val y = rect.top + poly[k + 1] * rect.height()
                    if (k == 0) path.moveTo(x, y) else path.lineTo(x, y)
                }
                path.close()
                canvas.drawPath(path, chipPaint)
                return
            }
            val open = if (i < chipOpen.size) chipOpen[i] else 0
            val sides = if (i < chipSides.size) chipSides[i] else null
            if (sides != null) { // the background, then the sides as a box's (the open ones without a border)
                // on the device pixel grid, as Blink paints a box's pixel-snapped border rect (the Swift twin's paintChip)
                rect.set(Math.round(rect.left).toFloat(), Math.round(rect.top).toFloat(), Math.round(rect.right).toFloat(), Math.round(rect.bottom).toFloat())
                if (chipFill[i] != 0) {
                    chipPaint.style = Paint.Style.FILL
                    chipPaint.color = chipFill[i]
                    canvas.drawPath(chipPath(rect, r, open), chipPaint)
                }
                val w = sides.w.copyOf()
                if (open and 1 != 0) w[3] = 0f
                if (open and 2 != 0) w[1] = 0f
                if (w.any { it > 0f } && rect.width() > 0f && rect.height() > 0f)
                    dev.nextnative.render.NNBorders.draw(canvas, RectF(rect), w, FloatArray(8) { if (open != 0) 0f else r }, sides.styles, sides.colors, sidePaint, sideStroke)
                return
            }
            if (open != 0) { // a slice of a box broken across lines: no radii and no border on the open sides
                if (chipFill[i] != 0) {
                    chipPaint.style = Paint.Style.FILL
                    chipPaint.color = chipFill[i]
                    canvas.drawPath(chipPath(rect, r, open), chipPaint)
                }
                val w = chipGeom[g + 5]
                if (chipStroke[i] != 0 && w > 0) {
                    val ring = chipPath(rect, r, open)
                    val inner = RectF(rect.left + (if (open and 1 != 0) 0f else w), rect.top + w, rect.right - (if (open and 2 != 0) 0f else w), rect.bottom - w)
                    if (inner.width() > 0 && inner.height() > 0) ring.addPath(chipPath(inner, max(0f, r - w), open))
                    ring.fillType = android.graphics.Path.FillType.EVEN_ODD
                    chipPaint.style = Paint.Style.FILL
                    chipPaint.color = chipStroke[i]
                    canvas.drawPath(ring, chipPaint)
                }
                return
            }
            if (chipFill[i] != 0) {
                chipPaint.style = Paint.Style.FILL
                chipPaint.color = chipFill[i]
                canvas.drawRoundRect(rect, r, r, chipPaint)
            }
            val bw = chipGeom[g + 5]
            if (chipStroke[i] != 0 && bw > 0) {
                chipPaint.style = Paint.Style.STROKE
                chipPaint.strokeWidth = bw
                chipPaint.color = chipStroke[i]
                rect.inset(bw / 2, bw / 2)
                val rr = max(0f, r - bw / 2)
                canvas.drawRoundRect(rect, rr, rr, chipPaint)
            }
        }

        /** A fragment's outline with its radius `r` on the sides `open` (1: left, 2: right) does not hold. */
        private fun chipPath(rc: RectF, r: Float, open: Int): android.graphics.Path {
            val p = android.graphics.Path()
            val lr = if (open and 1 != 0) 0f else r
            val rr = if (open and 2 != 0) 0f else r
            p.addRoundRect(rc, floatArrayOf(lr, lr, rr, rr, rr, rr, lr, lr), android.graphics.Path.Direction.CW)
            return p
        }

        /** An inline box's outer shadows (CSS Backgrounds 3 §7.1), not under its own fragments (§7.1.1: clipped by the
         *  border box). `slice`: the fragments are one box laid end to end (Fragmentation 3 §5.4): each shows that box's
         *  shadows within its own extent, cut at its broken sides (Blink's); `clone`: each fragment's own. The Swift
         *  twin's NNTextLayout.drawShadows. */
        private fun drawShadows(canvas: Canvas, sh: InlineShadows, left: Float, top: Float, only: Int = -1) {
            val c = sh.chip
            val f = sh.rects
            val n = f.size / 4
            if (n == 0) return
            var total = 0f
            for (k in 0 until n) total += f[k * 4 + 2] - f[k * 4]
            var before = 0f
            val far = 1e5f
            for (k in 0 until n) {
                val l = left + f[k * 4]; val t = top + f[k * 4 + 1]; val rt = left + f[k * 4 + 2]; val b = top + f[k * 4 + 3]
                if (only >= 0 && k != only) { before += rt - l; continue } // another line's fragment (drawInTreeOrder)
                val starts = k == 0 && !sh.chip.openStart; val ends = k == n - 1 && !sh.chip.openEnd
                val open = if (c.clone || (starts && ends)) 0 else if (sh.rtl) (if (!ends) 1 else 0) or (if (!starts) 2 else 0)
                    else (if (!starts) 1 else 0) or (if (!ends) 2 else 0)
                val w = rt - l
                val boxL = if (open == 0) l else if (sh.rtl) rt + before - total else l - before
                val boxR = if (open == 0) rt else boxL + total
                val radius = min(c.radius, min((b - t) / 2, w / 2))
                canvas.save()
                canvas.clipRect(if (open and 1 != 0) l else -far, -far, if (open and 2 != 0) rt else far, far)
                val own = chipPath(RectF(l, t, rt, b), radius, open)
                canvas.clipOutPath(own)
                for (q in c.shadows.indices.reversed()) { // the first on top
                    val s = c.shadows[q]
                    val shape = chipPath(RectF(boxL - s.spread + s.dx, t - s.spread + s.dy, boxR + s.spread + s.dx, b + s.spread + s.dy),
                        if (radius > 0) radius + s.spread else 0f, 0)
                    chipPaint.style = Paint.Style.FILL
                    chipPaint.color = s.color
                    chipPaint.maskFilter = if (s.blur > 0) android.graphics.BlurMaskFilter(dev.nextnative.render.NNColors.skiaRadius(s.blur), android.graphics.BlurMaskFilter.Blur.NORMAL) else null
                    canvas.drawPath(shape, chipPaint)
                    chipPaint.maskFilter = null
                }
                canvas.restore()
                before += w
            }
        }

        /** An inline box's outline (CSS UI 4 §5.1): the outer edge of the union of its fragments (outset by the offset),
         *  `outline-width` wide, as Chrome draws a wrapped inline's. A negative offset shrinks each fragment at most to its
         *  centre line, per axis: no shape's outside gets smaller than twice the width (§5.4, Blink's AdjustedOutlineOffset;
         *  NNTextLayout.swift drawOutline). */
        private fun drawOutline(canvas: Canvas, o: InlineOutline, left: Float, top: Float) {
            fun union(w: Float): android.graphics.Path {
                val p = android.graphics.Path()
                var k = 0
                while (k < o.rects.size) {
                    val r = android.graphics.Path()
                    val dx = max(o.offset, -(o.rects[k + 2] - o.rects[k]) / 2) + w
                    val dy = max(o.offset, -(o.rects[k + 3] - o.rects[k + 1]) / 2) + w
                    r.addRect(left + o.rects[k] - dx, top + o.rects[k + 1] - dy, left + o.rects[k + 2] + dx, top + o.rects[k + 3] + dy, android.graphics.Path.Direction.CW)
                    p.op(r, android.graphics.Path.Op.UNION)
                    k += 4
                }
                return p
            }
            // `auto`: Chrome's focus ring, as a box's (NNBoxView): 2 px centred on the offset edge, corners at least 3 px
            fun rounded(d: Float, r: Float): android.graphics.Path {
                val p = android.graphics.Path()
                var k = 0
                while (k < o.rects.size) {
                    val q = android.graphics.Path()
                    q.addRoundRect(left + o.rects[k] - d, top + o.rects[k + 1] - d, left + o.rects[k + 2] + d, top + o.rects[k + 3] + d, r, r, android.graphics.Path.Direction.CW)
                    p.op(q, android.graphics.Path.Op.UNION)
                    k += 4
                }
                return p
            }
            val cr = o.radius
            val ring = if (o.auto) rounded(o.offset + o.width / 2, cr + o.width / 2) else union(o.width)
            ring.op(if (o.auto) rounded(o.offset - o.width / 2, max(cr - o.width / 2, 0f)) else union(0f), android.graphics.Path.Op.DIFFERENCE)
            chipPaint.style = Paint.Style.FILL
            chipPaint.color = o.color
            canvas.drawPath(ring, chipPaint)
        }

        /** An inline box's `background-clip: text`: its glyphs as a mask, its color and gradient composited into it. */
        private fun drawClipText(canvas: Canvas, c: ClipText, frag: Int, line: Int, left: Float, top: Float) {
            val f = frag * 4
            val l = left + c.frags[f]; val t = top + c.frags[f + 1]; val r = left + c.frags[f + 2]; val b = top + c.frags[f + 3]
            if (r <= l || b <= t) return
            val outer = canvas.save()
            // (the layers cover the whole clip, in device px: glyph ink past the fill is masked out, not left black)
            canvas.clipRect(kotlin.math.floor(l), kotlin.math.floor(t), ceil(r), ceil(b))
            canvas.saveLayer(null, null)
            for (s in lineSeg[line] until lineSeg[line + 1]) {
                val from = max(segStart[s], c.start); val to = minOf(segEnd[s], c.end)
                if (to <= from) continue
                val mask = glyphMaskPaint
                mask.set(paints[segRun[s]])
                mask.shader = null
                mask.color = -0x1000000
                // the segment's glyphs from `from` (its x advanced over the ones before; right to left: after)
                val dx = if (rtl(s)) (if (to < segEnd[s]) paints[segRun[s]].measureText(text, to, segEnd[s] - to) else 0f)
                    else if (from > segStart[s]) paints[segRun[s]].measureText(text, segStart[s], from - segStart[s]) else 0f
                canvas.drawTextRun(text, from, to - from, segStart[s], segEnd[s] - segStart[s], left + glyphX(s) + dx, top + segY[s], rtl(s), mask)
            }
            canvas.saveLayer(null, clipInPaint)
            if (c.color != 0) { chipPaint.style = Paint.Style.FILL; chipPaint.color = c.color; canvas.drawRect(l, t, r, b, chipPaint) }
            // box-decoration-break: slice (Backgrounds 3 §5.4): the gradients over the fragments laid end to end
            var x = 0f
            for (k in 0 until f step 4) x += max(0f, c.frags[k + 2] - c.frags[k])
            canvas.translate(l - x, t)
            for (g in c.gradients.asReversed()) { if (g == null) continue // bottom layer first
                chipPaint.style = Paint.Style.FILL
                chipPaint.color = -0x1000000
                chipPaint.shader = g.shader()
                canvas.drawRect(x, 0f, x + (r - l), b - t, chipPaint)
                chipPaint.shader = null
            }
            canvas.restoreToCount(outer)
        }

        private fun drawDecoration(canvas: Canvas, d: Int, left: Float, top: Float, color: Int) {
                val g = d * 4
                val x0 = left + decoGeom[g]
                val x1 = left + decoGeom[g + 1]
                val y = top + decoGeom[g + 2]
                val t = decoGeom[g + 3]
                decoPaint.color = color
                decoPaint.style = Paint.Style.FILL
                decoPaint.pathEffect = null
                val gaps = decoGaps.getOrNull(d)
                if (gaps != null) {
                    canvas.save()
                    var k = 0
                    while (k < gaps.size) { canvas.clipOutRect(left + gaps[k], y - 1e4f, left + gaps[k + 1], y + 1e4f); k += 2 }
                }
                drawLine(canvas, d, x0, x1, y, t)
                if (gaps != null) canvas.restore()
        }

        private fun drawLine(canvas: Canvas, d: Int, x0: Float, x1: Float, y: Float, t: Float) {
                when (decoStyle[d]) {
                    "double" -> {
                        canvas.drawRect(x0, y, x1, y + t, decoPaint)
                        val second = y + decoOut[d]
                        canvas.drawRect(x0, second, x1, second + t, decoPaint)
                    }
                    "dotted", "dashed" -> { // Blink's dots and dashes (dashes), centred on the top
                        val p = NNDashes.of(decoStyle[d], x1 - x0, t)
                        if (p == null) canvas.drawRect(x0, y - t / 2, x1, y + t / 2, decoPaint)
                        else {
                            var x = x0
                            while (x < x1 - 0.01f) { canvas.drawRect(x, y - t / 2, min(x + p[0], x1), y + t / 2, decoPaint); x += p[0] + p[1] }
                        }
                    }
                    "wavy" -> { // Blink's cubic waves (NNTextDecoration.wave), the axis ⌊t + 1⌋ out from the line's top (a
                        // line-through's on its middle), in phase from the decorating box's start
                        decoPaint.style = Paint.Style.STROKE
                        decoPaint.strokeWidth = t
                        decoPaint.strokeCap = Paint.Cap.BUTT
                        val period = decoUnit[d]
                        val control = decoControl[d]
                        val axis = y + decoWave[d]
                        val anchor = x0 - decoGeom[d * 4] + decoAnchor[d] // (x0 is the line's own left plus the text's)
                        val path = Path()
                        var x = anchor - Math.ceil(((anchor - x0) / period).toDouble()).toFloat() * period
                        path.moveTo(x, axis)
                        while (x < x1) {
                            path.cubicTo(x + period / 2, axis + control, x + period / 2, axis - control, x + period, axis)
                            x += period
                        }
                        canvas.save()
                        canvas.clipRect(x0, axis - control, x1, axis + control)
                        canvas.drawPath(path, decoPaint)
                        canvas.restore()
                    }
                    else -> canvas.drawRect(x0, y, x1, y + t, decoPaint)
                }
        }
    }

    private class Para(val start: Int, val end: Int) {
        var measured: MeasuredText? = null
        /** Advance sums from the paragraph's start (px; [measured]'s character widths), size length + 1. */
        var advances: FloatArray? = null
        /** Line break opportunities: absolute offsets a line may end at, ascending, the paragraph's end last. */
        var breaks: IntArray? = null
        /** Width of the whole paragraph on one line, trailing spaces excluded (px). */
        var width = -1f
        /** Its embedding levels (NNBidiLines.paragraph), null without right-to-left text in an ltr box. */
        var bidi: java.text.Bidi? = null
        var bidiDone = false
    }

    private fun bidi(p: Para): java.text.Bidi? {
        if (!p.bidiDone) { p.bidi = NNBidiLines.paragraph(text, p.start, p.end, rtl, plaintext); p.bidiDone = true }
        return p.bidi
    }

    private val paras: Array<Para>
    private var cached: Laid? = null
    private var cachedWidth = Float.NaN
    private var measuredFor = Float.NaN
    private var measuredSize = 0L

    init {
        for ((i, a) in atomics.withIndex()) a.ordinal = i
        val list = ArrayList<Para>()
        var start = 0
        for (i in text.indices) {
            val c = text[i]
            if (c == ' ' || c == '\n' || c == ' ' || c == '\r') {
                list.add(Para(start, i))
                start = i + 1
            }
        }
        // a trailing break ends its line; it does not open an empty one (CSS)
        if (start < text.size || list.isEmpty()) list.add(Para(start, text.size))
        paras = list.toTypedArray()
    }

    val string: String get() = String(text)

    /** Compare actual lines, not rounded Yoga sizes. An inline replacement
     *  (e.g. an SVG after the price) must stay at the same origin too. */
    internal fun fitsPreviousLine(old: NNTextLayout, prior: Laid, width: Float, height: Float): Boolean {
        if (width <= 0 || height <= 0 || firstLine != null || old.firstLine != null ||
            maxLines != 0 || old.maxLines != 0 || exclusions.isNotEmpty() || old.exclusions.isNotEmpty() ||
            inlineBoxes.isNotEmpty() || old.inlineBoxes.isNotEmpty() || effects.isNotEmpty() || old.effects.isNotEmpty()) return false
        val next = laidOutAt(width)
        val a = prior.lineGeom
        val b = next.lineGeom
        return a.size == 5 && b.size == 5 && a[0] == b[0] && a[1] == b[1] && a[2] == b[2] &&
            b[2] <= height * density && a[4] <= width * density && b[4] <= width * density &&
            a[3] == b[3] && a[4] == b[4] && prior.atomicGeom.contentEquals(next.atomicGeom)
    }

    /** Reuse style runs, never advances or line breaks. Only ASCII digit substitutions
     *  at a recorded leaf range qualify. Each published layout owns its character
     *  buffer and mutable placeholders, including when a previous frame is drawing. */
    internal fun replacingDigits(at: Int, old: String, next: String): NNTextLayout? {
        if (at < 0 || old.length != next.length || at + old.length > text.size || firstLine != null ||
            marks.isNotEmpty() || exclusions.isNotEmpty() || maxLines != 0 || ellipsisAfter) return null
        for (i in old.indices) {
            if (text[at + i] != old[i] || old[i] != next[i] && (old[i] !in '0'..'9' || next[i] !in '0'..'9')) return null
        }
        val chars = text.copyOf()
        next.toCharArray(chars, at)
        val copies = Array(atomics.size) { i ->
            val a = atomics[i]
            Atomic(a.index, a.align, a.value).also {
                it.dx = a.dx; it.dy = a.dy
                it.width = a.width; it.height = a.height; it.baseline = a.baseline
            }
        }
        val styles = if (copies.isEmpty()) baseRuns else Array(baseRuns.size) { i ->
            val r = baseRuns[i]
            r.atomic?.let { r.slice(r.start, r.end, copies[it.ordinal]) } ?: r
        }
        return NNTextLayout(chars, styles, chips, strutAbove, strutBelow, wraps, maxLines, ellipsizes, align, density,
            copies, marks, firstLine, markerAbove, breakAll, wrapAnywhere, anywhere, balance, indentPx, indentPercent,
            restPx, restPercent, alignLast, rtl, plaintext, alignByParagraph, justify, breakSpaces, keepsSpaces, pretty,
            hangingPainted, keepAll, ellipsisPaint).also {
            it.atomicsSized = atomicsSized
            it.inlineBoxes = inlineBoxes; it.effects = effects; it.document = document
            it.lineBreaks = lineBreaks; it.clears = clears; it.noWrapRoots = noWrapRoots
        }
    }

    // MARK: measuring

    /** Size in CSS px for a maximum width (< 0: unconstrained). Like CSS fit-content: text that wraps takes the
     *  available width it was given, capped by its max-content width. */
    fun measure(maxWidth: Float): Pair<Float, Float> {
        if (maxWidth == measuredFor) return unpack(measuredSize)
        // with a ::first-line, Blink measures the intrinsic widths in its style throughout (every paragraph, also after a
        // <br>) and lays the text out at the box's width for the height: lines in a smaller style may then wrap
        firstLine?.let { useRuns(it.runs) }
        val maxContent = maxContentPx()
        val px = if (maxWidth < 0 || maxWidth >= 1e9f) Float.POSITIVE_INFINITY else maxWidth * density
        var w = if (px.isInfinite()) maxContent else min(maxContent, px)
        val laid = laidOut(if (firstLine != null) w else px)
        // a word wider than the line (overflow-wrap: normal) overflows it (nextBreak), as a line that does not wrap (nowrap,
        // pre; not one an ellipsis ends) does: the box is as wide as that line, as fit-content's min-content floor makes it
        // (the Swift twin's measure; next-learn NL-4's 'Jan' in a 19 px column)
        if (!px.isInfinite() && wrapAnywhere == 0 && laid.width > px + 0.5f * density) w = min(maxContent, laid.width)
        val size = pack(w / density, laid.height / density)
        measuredFor = maxWidth
        measuredSize = size
        return unpack(size)
    }

    /** The widest paragraph on one line, CSS px (scrollWidth of a text box: NNFormsBridge). */
    val maxContentWidth: Float get() = maxContentPx() / density

    /** Rightward extent of an unwrapped line in CSS pixels, excluding ink (NNTextLayout.swift). */
    internal val unwrappedRight: Float get() = if (!wraps && !ellipsizes && maxLines == 0 && !rtl) maxContentWidth else 0f
    /** The widest of its paragraphs on one line (a block that does not wrap: one per forced break), CSS px, with each
     *  atomic inline's placeholder, as last laid out, replaced by `contribution(ordinal)` (NNIntrinsic: their min-content
     *  contributions). Atomics in different paragraphs are not added up; the atomics are not laid out again, which
     *  would move their views off their lines (NNTextLayout.swift's nowrapWidth). */
    fun nowrapWidth(contribution: (Int) -> Float): Float {
        var widest = 0f
        for (p in paras) {
            var w = width(p)
            var c = 0f
            for (a in atomics) if (a.index >= p.start && a.index < p.end) { w -= a.width; c += contribution(a.ordinal) }
            widest = max(widest, max(0f, w / density) + c)
        }
        return widest
    }

    /** The widest paragraph on one line (px), the first with its first line's text-indent (its px part: a percentage is
     *  0 for the intrinsic sizes; the iOS twin's TextKit width includes it: a shrink-to-fit box over an indented line). */
    private fun maxContentPx(): Float {
        var w = 0f
        for ((i, p) in paras.withIndex()) w = max(w, width(p) + if (i == 0) max(0f, indentPx) else 0f)
        return w
    }

    /** The widest unbreakable piece (spaces and after hyphens break), in CSS px; the whole text when it does not wrap.
     *  Atomic inlines are left out: they break on both sides, and their min-content widths are their boxes'
     *  (NNIntrinsic.minContentWidth). */
    val minContentWidth: Float
        get() {
            if (cachedMinContent < 0) cachedMinContent = computeMinContent()
            return cachedMinContent
        }
    private var cachedMinContent = -1f

    private fun computeMinContent(): Float {
        firstLine?.let { useRuns(it.runs) } // in the first line's style throughout, as max-content (measure)
        if (!wraps) return pixelCeil(maxContentPx() / density)
        var widest = 0f
        for (p in paras) {
            val mt = measured(p) ?: continue
            var start = p.start
            fun word(end: Int) {
                if (end > start) widest = max(widest, mt.getWidth(start - p.start, end - p.start))
            }
            val between = if (keepAll && !mixedModes) null else betweenLetters(p)
            var i = p.start
            while (i < p.end) {
                val c = text[i]
                val m = if (mixedModes && i > p.start) modeAt(i - 1) else blockMode
                if (between != null && i > start && between.contains(i) && m != MODE_KEEP_ALL) { word(i); start = i } // 中文, ไทย: the line breaker's opportunities
                if (wrapAnywhere == 2 || breakAll && !mixedModes || anywhere && !mixedModes) { word(i); start = i } // any character may end a line (graphemes: close enough)
                else if (mixedModes && i > start && (m == MODE_ANYWHERE || m == MODE_BREAK_ALL && NNBreakAll.between(Character.codePointBefore(text, i), Character.codePointAt(text, i)))) { word(i); start = i }
                else if (wrapRuns && i > start && overflowWrapAt(i - 1) == 2 && !Character.isLowSurrogate(text[i])) { word(i); start = i } // a run's overflow-wrap: anywhere
                if ((c == ' ' || c == '\t') && hasNoWrap && noWrapAt(i + 1)) { i++; continue } // a no-wrap space
                if (c == ' ' || c == '\t' || c == '\u200B' && !(hasNoWrap && noWrapAt(i + 1))) {
                    // the end edges of inline boxes closing after the space (their pads) stay with the word before it, as
                    // Chrome's min-content (WPT slice-intrinsic-size: `<span class="px-2">aaa </span><span>…`); the start
                    // edges of boxes opening there go with the word after (the Swift twin's nnBoxSpace less nnBoxLead)
                    var j = i + 1
                    while (j < p.end && text[j] == '\u00A0' && runs[runAt(j)].let { it.pad && it.closes }) j++
                    if (j == i + 1) word(i)
                    else widest = max(widest, (if (i > start) mt.getWidth(start - p.start, i - p.start) else 0f) + mt.getWidth(i + 1 - p.start, j - p.start))
                    start = j; i = j; continue
                }
                else if (c == '\uFFFC' && atomics.any { it.index == i }) { word(i); start = i + 1 }
                else if (c == '-' && i > start && i + 1 < p.end && !(hasNoWrap && noWrapAt(i + 1))) { word(i + 1); start = i + 1 }
                else if (c == '\u00AD' && i > start && i + 1 < p.end && softBreak(i)) { // with the hyphen it shows there
                    widest = max(widest, mt.getWidth(start - p.start, i + 1 - p.start) + hyphen(i).second); start = i + 1
                }
                i++
            }
            word(p.end)
        }
        return pixelCeil(widest / density)
    }

    /** The line breaks min-content takes between two characters that are not spaces, in scripts written without spaces
     *  between words (CJK ideographs and kana, Hangul, Thai, Lao, Khmer, Myanmar: UAX #14 and its dictionaries): the
     *  line breaker's own opportunities ([breaks], `line-break` included), as Blink's min-content. Null (no break
     *  iterator) for other text: its words end at spaces and hyphens. The Swift twin's breaksBetweenLetters. */
    private fun betweenLetters(p: Para): java.util.TreeSet<Int>? {
        fun spaceless(c: Char) = c in '\u0E00'..'\u0EFF' || c in '\u1000'..'\u109F' || c in '\u1100'..'\u11FF' || c in '\u1780'..'\u17FF' ||
            c in '\u2E80'..'\u9FFF' || c in '\uA960'..'\uA97F' || c in '\uAC00'..'\uD7FF' || c in '\uF900'..'\uFAFF' ||
            c in '\uFE30'..'\uFE4F' || c in '\uFF00'..'\uFFEF' || Character.isSurrogate(c) || c == '\u1361' // (the Ethiopic wordspace)
        fun separator(c: Char) = c == ' ' || c == '\t' || c == '\n' || c == '\u2028' || c == '\u200B' || c == '\u2060' || c == '\u00A0'
        var any = false
        for (i in p.start until p.end) if (spaceless(text[i])) { any = true; break }
        if (!any) return null
        val out = java.util.TreeSet<Int>()
        for (b in breaks(p)) {
            if (b <= p.start || b >= p.end) continue
            val a = text[b - 1]; val c = text[b]
            if ((spaceless(a) || spaceless(c)) && !separator(a) && !separator(c)) out.add(b)
        }
        return out
    }

    /** New margin boxes of the atomics (NNBox.layoutAtomics; CSS px: width, height, baseline per atomic, in order): the
     *  placeholders take their widths, the line boxes their heights. Returns whether anything changed (the box's layout
     *  at its width must then be taken again). */
    /** Its atomic inlines have been laid out once ([setAtomics]): their placeholders have their widths. */
    var atomicsSized = false
        private set

    fun setAtomics(sizes: FloatArray): Boolean {
        atomicsSized = true
        var widths = false
        var heights = false
        for ((i, a) in atomics.withIndex()) {
            val w = sizes[i * 3] * density
            val h = sizes[i * 3 + 1] * density
            val b = sizes[i * 3 + 2] * density
            if (a.width != w) { a.width = w; widths = true }
            if (a.height != h || a.baseline != b) { a.height = h; a.baseline = b; heights = true }
        }
        if (!widths && !heights) return false
        if (widths) { for (p in paras) { p.measured = null; p.width = -1f; p.advances = null }; balanceFor = Float.NaN }
        cached = null
        cachedWidth = Float.NaN
        measuredFor = Float.NaN
        cachedMinContent = -1f
        return true
    }

    /** Space above and below the baseline of a one-line text, in CSS px (null with several paragraphs). */
    val singleLine: Pair<Float, Float>?
        get() {
            if (paras.size != 1) return null
            var above = max(strutAbove, markerAbove)
            var below = strutBelow
            for (r in runs) { val box = lineBoxOf(r, r.start, r.end); above = max(above, box.first + r.shift); below = max(below, box.second - r.shift) }
            return Pair(above / density, below / density)
        }

    private fun pixelCeil(v: Float): Float = ceil(v * density - 0.01f) / density

    private fun measured(p: Para): MeasuredText? {
        p.measured?.let { return it }
        if (p.end <= p.start) return null
        val chars = text.copyOfRange(p.start, p.end)
        val b = MeasuredText.Builder(chars).setComputeLayout(false)
        @Suppress("DEPRECATION") b.setComputeHyphenation(false)
        val bidi = bidi(p)
        var at = p.start
        for (r in runs) {
            val s = max(r.start, p.start)
            val e = min(r.end, p.end)
            if (e <= s) continue
            if (s > at) { b.appendStyleRun(runs[0].paint, s - at, false) } // never: runs cover the text
            val a = r.atomic
            if (a != null) b.appendReplacementRun(r.paint, e - s, a.width)
            else if (!r.width.isNaN()) b.appendReplacementRun(r.paint, e - s, r.width)
            else if (bidi == null) appendSpaced(b, r.paint, s, e, false)
            else { // shaped in each level run's direction
                var k = s
                while (k < e) {
                    val run = bidi.getLevelAt(k - p.start)
                    var j = k + 1
                    while (j < e && bidi.getLevelAt(j - p.start) == run) j++
                    appendSpaced(b, r.paint, k, j, run and 1 == 1)
                    k = j
                }
            }
            at = e
        }
        if (at < p.end) b.appendStyleRun(runs[runs.size - 1].paint, p.end - at, false)
        val mt = b.build()
        p.measured = mt
        return mt
    }

    /** Text [from, to) as a style run, its word separators (U+0020, U+00A0) under `word-spacing` each a replacement
     *  run of the space's advance plus the spacing: Minikin's MeasuredText leaves Paint.wordSpacing out of its widths,
     *  which drawTextRun adds (MAIN: the text after a spaced word overlapped it, shrink-to-fit boxes missed the spacing;
     *  the Swift twin kerns each separator, NNInlineContent.addWordSpacing). */
    private fun appendSpaced(b: MeasuredText.Builder, paint: TextPaint, from: Int, to: Int, rtl: Boolean) {
        if (paint.wordSpacing == 0f) { b.appendStyleRun(paint, to - from, rtl); return }
        val plain = TextPaint(paint).also { it.wordSpacing = 0f }
        var k = from
        while (k < to) {
            val space = text[k] == ' ' || text[k] == '\u00A0'
            var j = k + 1
            if (!space) while (j < to && text[j] != ' ' && text[j] != '\u00A0') j++
            if (space) b.appendReplacementRun(paint, 1, plain.measureText(text, k, 1) + paint.wordSpacing) else b.appendStyleRun(paint, j - k, rtl)
            k = j
        }
    }

    private fun width(p: Para): Float {
        if (p.width >= 0) return p.width
        val mt = measured(p)
        var end = p.end
        while (end > p.start && text[end - 1] == ' ' && !breakSpacesAt(end - 1) && !keepsSpaces) end-- // (other space separators count: as iOS's)
        p.width = if (mt == null || end <= p.start) 0f else mt.getWidth(0, end - p.start)
        return p.width
    }

    // MARK: layout

    /** The layout at a content width in px (infinite: unconstrained). Cached for the last width. */
    fun laidOut(widthPx: Float): Laid {
        if (widthPx == cachedWidth) cached?.let { return it }
        val laid = layout(widthPx)
        cached = laid
        cachedWidth = widthPx
        return laid
    }

    /** The layout for a content box of `width` CSS px. */
    fun laidOutAt(width: Float): Laid = laidOut(if (width >= 1e9f) Float.POSITIVE_INFINITY else width * density)

    /** The floats beside the text (dom/NNFloats), in its content box's CSS px: from `top` to `bottom` the lines are
     *  shortened by `left` and `right`; a line whose first word does not fit beside them moves down past them (CSS 2.1
     *  §9.5). Intrinsic sizes ignore them. Empty for most texts. `at`: the character its float was met at in this text
     *  (-1: before the text), for a clearing `<br>`'s line ([cleared]); `side` its float's (1 left, 2 right). In a text
     *  with [clears], a float met before it that does not reach into its box is one too, 0 wide ([isZero]): it shortens
     *  no line, a clearing `<br>` still clears it (CSS 2.1 §9.5.2: every earlier float of the formatting context). iOS's twin. */
    class Exclusion(@JvmField val top: Float, @JvmField val bottom: Float, @JvmField val left: Float, @JvmField val right: Float, @JvmField val at: Int = -1,
                    @JvmField val side: Int = 1) {
        val isZero get() = left <= 0f && right <= 0f
        override fun equals(other: Any?) = other is Exclusion && other.top == top && other.bottom == bottom && other.left == left && other.right == right && other.at == at && other.side == side
        override fun hashCode() = java.util.Objects.hash(top, bottom, left, right, at, side)
    }

    /** The `<br>`s whose `clear` clears floats: their U+2028's index → the sides (1 left, 2 right, 3 both; NNInlineContent). */
    var clears: Map<Int, Int> = emptyMap()

    /** The top (CSS px) of a line starting at character `start` after a clearing `<br>` ([clears]): below the bottom of the
     *  floats met before the break on those sides (CSS 2.1 §9.5.2 clearance, which Chrome and Firefox give a clearing
     *  `<br>`'s next line); NaN for another line or none of those floats. iOS: NNTextContainer.cleared. */
    private fun cleared(start: Int): Float {
        val sides = (if (start > 0) clears[start - 1] else null) ?: return Float.NaN
        var bottom = Float.NaN
        for (e in exclusions) if (e.at < start && e.side and sides != 0) bottom = if (bottom.isNaN()) e.bottom else max(bottom, e.bottom)
        return bottom
    }
    var exclusions: List<Exclusion> = emptyList()
        set(v) {
            if (v == field) return
            field = v
            cached = null; cachedWidth = Float.NaN; measuredFor = Float.NaN
        }

    /** The line a float met at character `offset` would sit beside, laid out at `width` CSS px: its top and bottom, how
     *  much of it the content before the float takes (logical order) and the line's text-indent, in CSS px, then the line
     *  before it's top, bottom and content with its indent (iOS: line(at:)'s previous; infinite after a forced break, NaN
     *  without one); `hang`: a float's fit, the spaces right before the offset do not count (they hang at a line's end,
     *  CSS Text 3 §4.1.3). Null without lines. */
    fun line(offset: Int, width: Float, hang: Boolean = false): FloatArray? {
        val laid = laidOutAt(width)
        val starts = laid.lineStarts
        val n = laid.lineGeom.size / 5
        if (n == 0) return null
        // after a forced break that ends the text (`<br>` then a float or an absolute box): the next line, empty, at the
        // break's line's bottom (CSS 2.1 §9.5.1 rule 6; WPT flexbox-baseline-multi-line-vert-001's reference). iOS: line(at:)
        val trailingBreak = offset >= text.size && text.isNotEmpty() && (text[text.size - 1] == '\u2028' || text[text.size - 1] == '\n')
        val at = if (trailingBreak) text.size - 1 else offset
        var li = 0
        while (li + 1 < n && li + 1 < starts.size && starts[li + 1] <= at) li++
        val g = laid.lineGeom
        val start = if (li < starts.size) starts[li] else 0
        val pi = paras.indexOfFirst { start >= it.start && start <= it.end }.coerceAtLeast(0)
        val p = paras[pi]
        val mt = measured(p)
        // what the content of a line from `from` takes up to `to`, not counting the spaces right before it (they hang at a
        // line's end: CSS Text 3 §4.1.3)
        fun taken(from: Int, to: Int): Float {
            var e = min(to, p.end)
            while (hang && wraps && e > from && text[e - 1] == ' ') e--
            return if (mt == null || e <= from) 0f else mt.getWidth(from - p.start, e - p.start)
        }
        val before = if (mt == null || min(offset, p.end) <= start) (if (offset >= text.size) g[li * 5 + 4] else 0f) else taken(start, offset)
        // a float that starts its line was met at the end of the line before it (none after a forced break: its before
        // infinite; iOS: line(at:)'s previous): its top, bottom and indent + content, NaN on the first line
        val prev = if (trailingBreak) floatArrayOf(g[li * 5] / density, g[li * 5 + 2] / density, Float.POSITIVE_INFINITY)
            else if (before >= 0.01f * density || li == 0 || offset >= text.size) floatArrayOf(Float.NaN, Float.NaN, Float.NaN)
            // (after a clearing `<br>`: its line starts below the cleared floats, and so does the float)
            else floatArrayOf(g[(li - 1) * 5] / density, cleared(start).let { c -> if (c.isNaN()) g[(li - 1) * 5 + 2] / density else max(g[(li - 1) * 5 + 2] / density, c) },
                if (start <= p.start) Float.POSITIVE_INFINITY else (indentAt(li - 1) + taken(starts[li - 1], start)) / density)
        if (trailingBreak) { // (below the floats a clearing `<br>` clears)
            val top = cleared(text.size).let { c -> if (c.isNaN()) g[li * 5 + 2] / density else max(g[li * 5 + 2] / density, c) }
            prev[1] = top
            return floatArrayOf(top, top, 0f, 0f, *prev)
        }
        return floatArrayOf(g[li * 5] / density, g[li * 5 + 2] / density, before / density, indentAt(li) / density, *prev)
    }

    /** Where character `offset` is, laid out at `width` CSS px: its x, the start of its line, what the content before it
     *  takes there, and the line's top and bottom, in CSS px (an absolute box's static position; null without lines).
     *  iOS's twin. */
    fun staticPoint(offset: Int, width: Float): FloatArray? {
        val l = line(offset, width) ?: return null
        val laid = laidOutAt(width)
        // after a forced break that ends the text: the start of the next, empty line (its indent: a later line's;
        // aligned as an empty line; WPT text-indent-with-absolute-pos-child's `foobar<br><abs>`; iOS's staticPoint)
        if (offset >= text.size && text.isNotEmpty() && (text[text.size - 1] == '\u2028' || text[text.size - 1] == '\n')) {
            val box = width * density - rest
            val a = if (alignLast >= 0) alignLast else if (align == 3) (if (rtl) 2 else 0) else align
            val x = ((if (rtl) 0f else rest) + when (a) { 1 -> box / 2; 2 -> box; else -> 0f }) / density // (rtl: the indent on the right)
            return floatArrayOf(x, x, 0f, l[0], l[1], if (rtl) 1f else 0f)
        }
        val starts = laid.lineStarts
        val n = laid.lineGeom.size / 5
        var li = 0
        while (li + 1 < n && li + 1 < starts.size && starts[li + 1] <= offset) li++
        val x0 = laid.lineGeom[li * 5 + 3] / density
        if (offset < text.size) bidiPoint(offset, if (li < starts.size) starts[li] else 0, if (li + 1 < starts.size) starts[li + 1] else text.size,
                if (li < laid.lineJustify.size) laid.lineJustify[li] else 0f)?.let { (b, r) ->
            val x = x0 + b / density
            val lw = laid.lineGeom[li * 5 + 4] / density
            return floatArrayOf(x, x0, if (r) x0 + lw - x else x - x0, l[0], l[1], if (r) 1f else 0f)
        }
        // a right-to-left line starts at its right end: the point is the content before it in from there (its left end
        // after all of it; the box's right edge goes there: [5] = 1, NNBox.staticPoint), unless strong left-to-right
        // letters are on both sides of it on the line: inside a left-to-right run the box is one too (UAX #9 N1), its left
        // edge at the point (Chrome). Not reordered further (iOS's twin)
        if (rtl && !ltrAround(offset, if (li < starts.size) starts[li] else 0, if (li + 1 < starts.size) starts[li + 1] else text.size)) {
            val lw = laid.lineGeom[li * 5 + 4] / density
            return floatArrayOf(x0 + lw - min(l[2], lw), x0, l[2], l[0], l[1], 1f)
        }
        return floatArrayOf(x0 + l[2], x0, l[2], l[0], l[1], 0f)
    }

    /** An absolute box's static point on the line [from, to) of mixed directions (strong characters of both, or bidi
     *  controls), as Chrome places it: the box is a neutral (U+FFFC) resolved with the runs around it (UAX #9 N1/N2, an
     *  override's direction inside one), at its visual place: px from the line's left edge, and whether it resolved
     *  right-to-left (its right edge goes there). Null on a line of one direction (staticPoint's rules) or with atomic
     *  inlines. `add`: the px each justification opportunity of a justified line adds (the gaps left of the point count,
     *  as the line's glyphs are placed). iOS: NNTextLayout.bidiPoint. */
    private fun bidiPoint(offset: Int, from: Int, to: Int, add: Float): Pair<Float, Boolean>? {
        var end = minOf(to, text.size)
        while (end > from && (text[end - 1] == ' ' || text[end - 1] == '\n' || text[end - 1] == '\u2028' || text[end - 1] == '\t' || text[end - 1] == '\u200B')) end--
        if (offset <= from || offset >= end) return null
        var l = false; var r = false; var controls = false
        for (i in from until end) {
            val c = text[i]
            if (c == '\uFFFC') return null
            if (c in '\u202A'..'\u202E' || c in '\u2066'..'\u2069') controls = true
            else if (NNBidi.isRTL(c.code)) r = true else if (Character.isLetter(c)) l = true
        }
        if (!controls && !(l && r)) return null
        val p = paras.firstOrNull { from >= it.start && from <= it.end } ?: return null
        val mt = measured(p) ?: return null
        val k = offset - from
        val n = end - from + 1
        val chars = CharArray(n) { i -> if (i < k) text[from + i] else if (i == k) '\uFFFC' else text[from + i - 1] }
        val bidi = java.text.Bidi(chars, 0, null, 0, n, if (rtl) java.text.Bidi.DIRECTION_RIGHT_TO_LEFT else java.text.Bidi.DIRECTION_LEFT_TO_RIGHT)
        // the advance of the inserted text's [a, b) (the neutral itself none), with the justification its opportunities add
        fun o(i: Int) = from + (if (i <= k) i else i - 1)
        fun w(a: Int, b: Int): Float {
            if (b <= a || o(b) <= o(a)) return 0f
            var x = mt.getWidth(o(a) - p.start, o(b) - p.start)
            if (add != 0f) for (i in o(a) until min(o(b), end - 1)) if (opportunity(i)) x += add
            return x
        }
        val runs = bidi.runCount
        val levels = ByteArray(runs) { bidi.getRunLevel(it).toByte() }
        val order = Array<Any>(runs) { it }
        java.text.Bidi.reorderVisually(levels, 0, order, 0, runs)
        var x = 0f
        for (j in 0 until runs) {
            val ri = order[j] as Int
            val a = bidi.getRunStart(ri); val b = bidi.getRunLimit(ri)
            val runRtl = levels[ri].toInt() and 1 == 1
            if (k in a until b) return Pair(x + if (runRtl) w(k + 1, b) else w(a, k), runRtl)
            x += w(a, b)
        }
        return null
    }

    /** Whether the nearest strong characters before and after `offset` on the line [from, to) are both left-to-right
     *  letters (iOS: NNTextLayout.ltrAround). */
    private fun ltrAround(offset: Int, from: Int, to: Int): Boolean {
        fun strong(start: Int, step: Int): Boolean? {
            var i = start
            while (i >= from && i < to && i < text.size) {
                when (Character.getDirectionality(text[i])) {
                    Character.DIRECTIONALITY_RIGHT_TO_LEFT, Character.DIRECTIONALITY_RIGHT_TO_LEFT_ARABIC -> return false
                    Character.DIRECTIONALITY_LEFT_TO_RIGHT -> if (Character.isLetter(text[i])) return true
                }
                i += step
            }
            return null
        }
        return offset < text.size && strong(offset - 1, -1) == true && strong(offset, 1) == true
    }

    /** The containing block inline element `id` gives its absolute descendants, laid out at `width` CSS px (CSS 2.1
     *  §10.1): from the top-left of the padding box of its first line fragment to the bottom-right of its last one's (rtl:
     *  the first one's right, the last one's left), no narrower than 0 (as Blink): x, y, width, height in CSS px of the
     *  content box; null: not one of this text's. iOS's twin. */
    fun containingBlock(id: Int, width: Float): FloatArray? {
        val f = containingFragments(id, width) ?: return null
        val minX = if (rtl) f[4] else f[0]
        val maxX = if (rtl) f[2] else f[6]
        return floatArrayOf(minX, f[1], max(0f, maxX - minX), max(0f, f[7] - f[1]))
    }

    /** The padding boxes of inline box `id`'s first and last fragments here (left, top, right, bottom each, CSS px of the
     *  content box, its offset applied): its containing block's corners (`containingBlock`; a split inline's spans
     *  texts: NNBox.layoutInInline). iOS's twin (containingFragments). */
    fun containingFragments(id: Int, width: Float): FloatArray? {
        val b = inlineBoxes.firstOrNull { it.element == id } ?: return null
        val r = laidOutAt(width).boxRects[id] ?: return null
        if (r.size < 4) return null
        val n = r.size
        val bl = b.border
        return floatArrayOf((r[0] + bl[0] + b.dx) / density, (r[1] + bl[1] + b.dy) / density, (r[2] - bl[2] + b.dx) / density, (r[3] - bl[3] + b.dy) / density,
            (r[n - 4] + bl[0] + b.dx) / density, (r[n - 3] + bl[1] + b.dy) / density, (r[n - 2] - bl[2] + b.dx) / density, (r[n - 1] - bl[3] + b.dy) / density)
    }
    /** Whether the paragraph runs right to left (a split inline's containing block). */
    val isRtl: Boolean get() = rtl

    /** The width a line may take (px): beside floats the indents it was broken with (the last for the lines after), the
     *  first line less its text-indent. */
    private fun lineWidth(line: Int, avail: Float, indents: IntArray?): Float {
        var w = avail
        if (indents != null && indents.isNotEmpty()) w -= indents[min(line, indents.size - 1)]
        w -= indentAt(line)
        return w
    }

    /** Advance sums of a paragraph from its start (px). */
    private fun advances(p: Para): FloatArray {
        p.advances?.let { return it }
        val mt = measured(p)
        val a = FloatArray(p.end - p.start + 1)
        if (mt != null) for (i in 0 until p.end - p.start) a[i + 1] = a[i] + mt.getCharWidthAt(i)
        p.advances = a
        return a
    }

    /** A space or another space separator (character `i`) at a line's end hangs (takes no room) but under break-spaces. */
    private fun hangs(i: Int) = (text[i] == ' ' || otherSpace(text[i])) && !breakSpacesAt(i) && !keepsSpaces
    /** white-space: break-spaces of the text's own run where some run's is not the block's (CSS Text 3 §3: inherited, it
     *  applies to the text of inline boxes and `display: contents` elements too; the Swift twin's wrapSpaces). */
    private val mixedSpaces: Boolean by lazy { runs.any { r -> r.style?.let { (it[dev.nextnative.style.NNProp.whiteSpace].keyword == "break-spaces") != breakSpaces } == true } }
    /** Character `i` is a break-spaces space right after a collapsible space or tab (a break before it is Chrome's). */
    private fun beforePreserved(i: Int): Boolean =
        mixedSpaces && i > 0 && i < text.size && text[i] == ' ' && breakSpacesAt(i) && (text[i - 1] == ' ' || text[i - 1] == '\t') && !breakSpacesAt(i - 1)
    private fun breakSpacesAt(i: Int): Boolean =
        if (!mixedSpaces) breakSpaces else runs[runAt(i)].style?.let { it[dev.nextnative.style.NNProp.whiteSpace].keyword == "break-spaces" } ?: breakSpaces
    /** CSS Text 3 §4.1.3's other space separators (Zs but U+0020 and the no-break ones: U+3000 ideographic space, …):
     *  not collapsible; at a line's end they hang and are painted (their inline box's background covers them). */
    private fun otherSpace(c: Char) = c == '\u3000' || c == '\u1680' || c in '\u2000'..'\u200A' && c != '\u2007' || c == '\u205F'

    /** A justification opportunity after character `i` (CSS Text 3 §6.4, as Blink; NNTextLayout.swift opportunity): after
     *  a word separator (U+0020, U+00A0), and with text-justify auto between a CJK ideograph or kana and its neighbour (a space too);
     *  inter-character between any two typographic character units (grapheme clusters: a Khmer vowel sign stays with its
     *  letter). By the `text-justify` of the character's own run ([justifyAt]). */
    private fun opportunity(i: Int): Boolean {
        // bidi controls are not characters to justification (Blink skips them): no gap after one, the one before them by
        // the character after them (the Swift twin's)
        fun control(u: Char) = u in '\u2066'..'\u2069' || u in '\u202A'..'\u202E' || u == '\u200E' || u == '\u200F'
        // (nor are the no-break spaces that stand for an inline box's padding: a padded `<code>` in a justified paragraph took
        // two gaps more than Chrome and iOS, which kerns it)
        fun skipped(k: Int) = control(text[k]) || text[k] == '\u00A0' && runs[runAt(k)].pad
        val c = text[i]
        if (skipped(i)) return false
        var j = i + 1
        while (j < text.size - 1 && skipped(j)) j++
        val next = text[j]
        // no gap between two atomic inlines (Blink; WPT text-justify-inter-character-atomic-inline; the Swift twin's)
        if (c == '\uFFFC' && next == '\uFFFC') return false
        val justify = justifyAt(i)
        if (c == ' ' || c == '\u00A0') return justify != "none"
        return when (justify) {
            "inter-character", "distribute" -> graphemeEnds.get(i + 1) // (distribute: an inline style's; the legacy alias)
            "auto" -> (isCJK(c) || isCJK(next)) && graphemeEnds.get(i + 1)
            else -> false
        }
    }

    /** A run's own text-justify in a block whose is another (CSS Text 3 §6.4: inherited). */
    private fun justifyAt(i: Int): String = runs[runAt(i)].style?.get(dev.nextnative.style.NNProp.textJustify)?.keyword ?: justify
    /** Where the text's grapheme clusters end. */
    private val graphemeEnds: java.util.BitSet by lazy {
        val out = java.util.BitSet(text.size + 1)
        val chars = android.icu.text.BreakIterator.getCharacterInstance()
        chars.setText(String(text))
        var b = chars.next()
        while (b != android.icu.text.BreakIterator.DONE) { out.set(b); b = chars.next() }
        out
    }

    /** Where a line may end (CSS Text 3 §5.1): ICU's line breaking (UAX #14, as Blink: after spaces and hyphens, around
     *  CJK and atomic inlines, at a zero-width space), and between any two graphemes with word-break: break-all; absolute
     *  offsets, the paragraph's end last. At a soft hyphen only under `hyphens: manual | auto` ([softBreak]: the line
     *  then ends with a hyphen). */
    private fun breaks(p: Para): IntArray {
        p.breaks?.let { return it }
        val str = String(text, p.start, p.end - p.start)
        val out = java.util.TreeSet<Int>()
        val lines = android.icu.text.BreakIterator.getLineInstance()
        lines.setText(str)
        var b = lines.next()
        while (b != android.icu.text.BreakIterator.DONE) {
            // not after a slash before a letter or digit (`and/or`, URL paths: as browsers, NNTextLayout.swift's
            // shouldBreakLineByWordBeforeCharacterAt), at a soft hyphen as `hyphens` allows
            if (b == str.length || (if (str[b - 1] == '\u00AD') softBreak(p.start + b - 1) else !(str[b - 1] == '/' && Character.isLetterOrDigit(str[b])))) out.add(p.start + b)
            b = lines.next()
        }
        // after a hyphen-minus between a letter or digit and a digit (`12-34`): UAX #14 LB25 keeps `-3` (a negative
        // number), Chrome 157 and iOS's TextKit break there (`12-` / `34-` / `56` in a narrow box; the min-content below
        // already did)
        for (i in 1 until str.length - 1) if (str[i] == '-' && Character.isLetterOrDigit(str[i - 1]) && Character.isDigit(str[i + 1])) out.add(p.start + i + 1)
        tailorBreaks(p, str, out)
        if (breakSpaces || mixedSpaces) for (i in str.indices) if (str[i] == ' ' && breakSpacesAt(p.start + i)) out.add(p.start + i + 1) // after each preserved space
        // and before a break-spaces run's first space after a collapsible one (Chrome: `Hi <span break-spaces> world</span>`
        // in 40 px is `Hi␣` / `␣` / `world`; NNTextLayout.swift joins; limits-known-bugs)
        if (mixedSpaces) for (i in 1 until str.length) if (beforePreserved(p.start + i)) out.add(p.start + i)
        if (breakAll || anywhere || mixedModes) {
            val chars = android.icu.text.BreakIterator.getCharacterInstance()
            chars.setText(str)
            b = chars.next()
            // letters, digits and alphabetic symbols as ideographs (NNBreakAll; the Swift twin's
            // NNInlineContent.breaksAllBetween); by the run of the character before ([modeAt])
            while (b != android.icu.text.BreakIterator.DONE) {
                if (b in 1 until str.length) {
                    val m = modeAt(p.start + b - 1)
                    if (m == MODE_ANYWHERE || m == MODE_BREAK_ALL && NNBreakAll.between(str.codePointBefore(b), str.codePointAt(b))) out.add(p.start + b)
                }
                b = chars.next()
            }
        }
        // no-wrap text in a wrapping block: none inside it, break-all's and preserved spaces' included (CSS Text 3 §5.1: the
        // nearest common ancestor's white-space decides; WPT break-boundary-2-chars-001), a literal U+200B's too (a <wbr>'s
        // and a ::marker's zero-width spaces are in wrapping runs: NNInlineContent.wrapping)
        if (hasNoWrap) out.removeIf { it < p.end && noWrapAt(it) }
        // keep-all: no break between two letters (CSS Text 3 §5.2), punctuation's opportunities kept
        if (keepAll || mixedModes) out.removeIf { it > p.start && it < p.end && modeAt(it - 1) == MODE_KEEP_ALL &&
            NNBreakAll.keepsAll(Character.codePointBefore(text, it), Character.codePointAt(text, it)) }
        out.add(p.end)
        val a = out.toIntArray()
        p.breaks = a
        return a
    }

    /** `line-break: strict | normal | loose` (CSS Text 3 §5.3): a break before a character of such a range is ICU's
     *  under the `lb` keyword in the range's content language (`ja@lb=loose`: ICU's Chinese/Japanese tailorings, the
     *  breaks before small kana, iteration marks, centered punctuation, prefixes and postfixes; no language: the root
     *  rules), as Blink sets up its break iterator per style. The Swift twin: NNTextLayout.tailoredBreaks. */
    private fun tailorBreaks(p: Para, str: String, out: java.util.TreeSet<Int>) {
        val ranges = lineBreaks.filter { it.start < p.end && it.end > p.start }
        if (ranges.isEmpty()) return
        for (group in ranges.groupBy { (it.lang ?: "") + "|" + it.value }.values) {
            val base = group[0].lang?.let { android.icu.util.ULocale.forLanguageTag(it).baseName } ?: ""
            val it = android.icu.text.BreakIterator.getLineInstance(android.icu.util.ULocale(base + "@lb=" + group[0].value))
            it.setText(str)
            val ok = java.util.TreeSet<Int>()
            var b = it.next()
            while (b != android.icu.text.BreakIterator.DONE) { ok.add(p.start + b); b = it.next() }
            for (r in group) {
                // a break before a character of the range (at its first character: also the preceding text's)
                for (i in maxOf(r.start, p.start) + 1 until minOf(r.end, p.end)) {
                    if (ok.contains(i) && (if (text[i - 1] == '\u00AD') softBreak(i - 1) else !(text[i - 1] == '/' && Character.isLetterOrDigit(text[i])))) out.add(i)
                    // loose: before ‐ U+2010 / – U+2013 after a letter word-break: break-all treats as an ideograph (CSS Text 3
                    // §5.3, any language; WPT line-break-loose-hyphens-002; the Swift twin's tailoredBreaks)
                    else if (r.value == "loose" && (text[i] == '\u2010' || text[i] == '\u2013') && modeAt(i - 1) == MODE_BREAK_ALL &&
                        NNBreakAll.idLetter(Character.codePointBefore(text, i))) out.add(i)
                    else out.remove(i)
                }
            }
        }
    }

    /** A text's line breaking by `word-break` / `line-break: anywhere` (CSS Text 3 §5.2–5.3; the Swift twin's
     *  NNTextLayout.BreakMode): the block's, and per run where a run's own differs ([mixedModes]: they apply to the text of
     *  inline boxes too; the opportunity after a character is by its run's, as Blink sets its break iterator per item). */
    private val blockMode = if (anywhere) MODE_ANYWHERE else if (breakAll) MODE_BREAK_ALL else if (keepAll) MODE_KEEP_ALL else MODE_NORMAL
    private fun modeOf(st: dev.nextnative.style.NNComputedStyle): Int {
        if (st[dev.nextnative.style.NNProp.lineBreak].keyword == "anywhere") return MODE_ANYWHERE
        return when (st[dev.nextnative.style.NNProp.wordBreak].keyword) { "break-all" -> MODE_BREAK_ALL; "keep-all" -> MODE_KEEP_ALL; else -> MODE_NORMAL }
    }
    /** Some run's own line breaking differs from the block's (not in a block whose lines break anywhere: overflow-wrap:
     *  anywhere, word-break: break-word, as the Swift twin). */
    private val mixedModes: Boolean by lazy { wraps && !anywhere && (wrapAnywhere < 2 || breakAll) && runs.any { r -> r.style?.let { modeOf(it) != blockMode } == true } }
    private fun modeAt(i: Int): Int = if (!mixedModes) blockMode else runs[runAt(i)].style?.let { modeOf(it) } ?: blockMode

    /** A run's own `overflow-wrap` in a block whose own is normal (CSS Text 3 §5.5: inherited, it applies to the text of
     *  inline boxes): 2 anywhere (word-break: break-word too; min-content breaks there), 1 break-word, else 0. A word too
     *  long for its line breaks after a character of such a run (a grapheme boundary), where nothing else fits
     *  ([nextBreakFrom]). The Swift twin: `.nnOverflowWrap`. */
    private fun overflowWrapOf(st: dev.nextnative.style.NNComputedStyle): Int {
        if (st[dev.nextnative.style.NNProp.overflowWrap].keyword == "anywhere" || st[dev.nextnative.style.NNProp.wordBreak].keyword == "break-word") return 2
        return if (st[dev.nextnative.style.NNProp.overflowWrap].keyword == "break-word") 1 else 0
    }
    private val wrapRuns: Boolean by lazy { wraps && wrapAnywhere == 0 && runs.any { r -> r.style?.let { overflowWrapOf(it) > 0 } == true } }
    private fun overflowWrapAt(i: Int): Int = if (!wrapRuns) 0 else runs[runAt(i)].style?.let { overflowWrapOf(it) } ?: 0

    /** Whether text runs whose own `white-space` does not wrap (nowrap, pre) sit in this wrapping block. */
    private val hasNoWrap: Boolean by lazy { wraps && runs.any { noWrapRun(it) } }
    private fun noWrapRun(r: Run): Boolean {
        val st = r.style ?: return false
        val ws = st[dev.nextnative.style.NNProp.whiteSpace].keyword
        return ws == "nowrap" || ws == "pre" || st[dev.nextnative.style.NNProp.textWrapMode].keyword == "nowrap"
    }
    /** Whether the soft wrap opportunity before character `i` is not one (CSS Text 3 §5, white-space per inline): after a
     *  space the space's own `white-space` decides, between two other characters their nearest common ancestor: none
     *  inside one no-wrap inline, one between two (the Swift twin's noWrapAt). */
    private fun noWrapAt(i: Int): Boolean {
        if (i <= 0 || i > text.size) return false
        val before = noWrapRun(runs[runAt(i - 1)])
        if (text[i - 1] == ' ' || text[i - 1] == '\t' || i == text.size) return before
        return before && noWrapRun(runs[runAt(i)]) && noWrapRoots[runs[runAt(i - 1)].element] == noWrapRoots[runs[runAt(i)].element]
    }
    /** The outermost no-wrap inline element around an inline element, by their ids (none: the block; NNInlineContent). */
    var noWrapRoots: Map<Int, Int> = emptyMap()

    /** Whether a line may end after the soft hyphen at `i` (CSS Text 3 §6.1): its text's `hyphens` is not `none`. */
    private fun softBreak(i: Int): Boolean = runs[runAt(i)].style?.get(dev.nextnative.style.NNProp.hyphens)?.keyword != "none"

    /** The hyphen a line that ends at the soft hyphen at `i` shows (`hyphenate-character: auto`, as Blink: U+2010 when
     *  the font has it, else U+002D) and its advance in px. */
    private fun hyphen(i: Int): Pair<String, Float> {
        val paint = runs[runAt(i)].paint
        val h = if (paint.hasGlyph("\u2010")) "\u2010" else "-"
        return h to paint.measureText(h)
    }

    /** The end of the line that starts at `s` in a line `w` px wide (greedy, as CSS): the last break opportunity whose
     *  text fits (trailing spaces hang); none fits: the first, a word too long for the line overflowing it, unless
     *  overflow-wrap lets it break where it must (at the last grapheme that fits, one at least). */
    private fun nextBreak(p: Para, s: Int, w: Float): Int {
        var e = nextBreakFrom(p, s, w)
        // a line of nothing but zero-width controls (an isolated marker's FSI under line-break: anywhere): the next
        // line's content comes up onto it (NNTextLayout.swift hangZeroWidthBreaks)
        while (e < p.end && e > s && (s until e).all { zeroWidth(it, p) }) e = nextBreakFrom(p, e, w)
        return e
    }

    private fun nextBreakFrom(p: Para, s: Int, w: Float): Int {
        val ops = breaks(p)
        val adv = advances(p)
        val limit = w + 0.01f * density
        var lo = java.util.Arrays.binarySearch(ops, s + 1).let { if (it < 0) -it - 1 else it }
        var best = -1
        while (lo < ops.size) {
            val o = ops[lo]
            var e = o
            while (e > s && hangs(e - 1)) e--
            // a line ending at a soft hyphen shows a hyphen: it must fit too
            val extra = if (o < p.end && text[o - 1] == '\u00AD') hyphen(o - 1).second else 0f
            if (adv[e - p.start] - adv[s - p.start] + extra > limit) break
            best = o
            lo++
        }
        if (best >= 0) return overZeroWidth(best, p)
        // an overflowing line ends at the first opportunity after its trailing spaces: one break-spaces space stays on it
        // (`Hello <span break-spaces> world</span>` in 60 px: `Hello␣␣` / `world`, Chrome's; NNTextLayout.swift
        // fixOverlongWords)
        val first = if (lo < ops.size) (if (beforePreserved(ops[lo]) && lo + 1 < ops.size) ops[lo + 1] else ops[lo]) else p.end
        if (wrapAnywhere == 0 && !wrapRuns) return overZeroWidth(first, p)
        val chars = android.icu.text.BreakIterator.getCharacterInstance()
        chars.setText(String(text, p.start, p.end - p.start))
        // the last grapheme boundary that fits (one at least), after a character of a run whose overflow-wrap lets it
        // break ([wrapRuns]: only those; none: the word overflows up to its opportunity)
        var g = -1
        var b = chars.following(s - p.start)
        while (b != android.icu.text.BreakIterator.DONE && b + p.start < first) {
            if (wrapAnywhere > 0 || overflowWrapAt(b + p.start - 1) > 0) {
                if (g >= 0 && adv[b] - adv[s - p.start] > limit) break
                g = b + p.start
            }
            b = chars.next()
        }
        return overZeroWidth(if (g < 0) first else g, p)
    }

    /** Content with no advance (a zero-width space: `<wbr>`, a ::marker's own breaks; the bidi controls isolating a
     *  marker; a word joiner that is not an atomic's placeholder) fits where the content before it fits: a line that ends
     *  before it takes it, so it never makes a line of its own (`ab<wbr>cd` at width 0 with overflow-wrap or line-break:
     *  anywhere is a/b/c/d; NNTextLayout.swift hangZeroWidthBreaks). */
    private fun overZeroWidth(i: Int, p: Para): Int {
        var j = i
        while (j < p.end && zeroWidth(j, p)) j++
        return j
    }

    private fun zeroWidth(i: Int, p: Para): Boolean {
        val c = text[i]
        if (c != '\u200B' && c != '\u2060' && c != '\u200E' && c != '\u200F' && c !in '\u2066'..'\u2069' && c !in '\u202A'..'\u202E') return false
        val adv = advances(p)
        return adv[i + 1 - p.start] - adv[i - p.start] <= 0.001f
    }

    /** A line-clamp's last line ends with an ellipsis though the text ends there: content of the clamp container
     *  follows (NNDocument.resolveLineClamps). */
    private var ellipsisAfter = false

    /** A clamp set after the text was built (NNDocument.resolveLineClamps: the line-clamp of a container reaching into
     *  this block, or none): `n` lines (0: none), an ellipsis on the last also when the text ends there. True if changed. */
    fun clamp(n: Int, after: Boolean): Boolean {
        if (n == maxLines && after == ellipsisAfter) return false
        maxLines = n; ellipsisAfter = after
        cached = null; cachedWidth = Float.NaN; measuredFor = Float.NaN
        return true
    }

    /** The text's lines at a content width in CSS px, unclamped (NNDocument.resolveLineClamps). */
    fun linesAt(width: Float): Int = lineCount(width * density)

    /** How many lines the text takes at `w` px. */
    private fun lineCount(w: Float): Int {
        var n = 0
        for (p in paras) {
            if (measured(p) == null || indent == 0f && rest == 0f && width(p) <= w) { n++; continue }
            var s = p.start
            while (s < p.end) { s = nextBreak(p, s, lineWidth(n, w, null)); n++ }
        }
        return n
    }

    /** text-wrap: balance (the Swift twin's balancedWidth; 2 to 6 lines, as Chromium balances): the width of the evenest
     *  breaking into as many lines as at `w` ([evenWidth]), else the narrowest width at which the text still takes that
     *  many lines, by bisection to a device pixel. */
    private fun balancedWidth(w: Float): Float {
        if (w == balanceFor) return balanceWidth
        balanceFor = w
        balanceWidth = w
        val count = lineCount(w)
        balanceStarts = null
        if (count < 2 || count > 6) return w
        evenWidth(w, count)?.let { balanceWidth = min(w, ceil(it)); return balanceWidth }
        var lo = w / count
        var hi = w
        repeat(12) {
            val mid = (lo + hi) / 2
            if (lineCount(mid) == count) hi = mid else lo = mid
        }
        balanceWidth = min(w, ceil(hi))
        return balanceWidth
    }

    /** Chromium's balancing (ScoreLineBreaker; NNTextLayout.swift evenWidth): of the breakings into `count` lines that fit
     *  `w`, the one whose lines are the most even (the least sum of their squared widths), at the break opportunities;
     *  the width of its widest line, when the greedy breaker breaks there at that width (null: a forced break, atomic
     *  inlines, or it breaks elsewhere). */
    private fun evenWidth(w: Float, count: Int): Float? {
        if (paras.size != 1 || atomics.isNotEmpty()) return null
        val p = paras[0]
        if (measured(p) == null) return null
        val ops = breaks(p)
        val adv = advances(p)
        val starts = IntArray(ops.size + 1)
        starts[0] = p.start
        for (i in ops.indices) starts[i + 1] = ops[i]
        val n = starts.size
        fun lineW(a: Int, b: Int): Float {
            var e = starts[b]
            while (e > starts[a] && hangs(e - 1)) e--
            return adv[e - p.start] - adv[starts[a] - p.start] + indentAt(a)
        }
        val limit = w + 0.01f * density
        val cost = Array(count + 1) { DoubleArray(n) { Double.POSITIVE_INFINITY } }
        val from = Array(count + 1) { IntArray(n) { -1 } }
        cost[0][0] = 0.0
        for (k in 1..count) for (b in 1 until n) {
            var a = b - 1
            while (a >= 0) {
                if (cost[k - 1][a] < Double.POSITIVE_INFINITY) {
                    val lw = lineW(a, b)
                    if (lw > limit) break
                    val c = cost[k - 1][a] + lw.toDouble() * lw
                    if (c < cost[k][b]) { cost[k][b] = c; from[k][b] = a }
                }
                a--
            }
        }
        if (cost[count][n - 1] == Double.POSITIVE_INFINITY) return null
        var widest = 0f
        var b = n - 1
        val chosen = IntArray(count)
        for (k in count downTo 1) {
            val a = from[k][b]
            widest = max(widest, lineW(a, b))
            chosen[k - 1] = starts[a]
            b = a
        }
        balanceStarts = chosen // layoutLines breaks there at the balanced width
        return widest
    }
    /** text-wrap: pretty (CSS Text 4 §6.2.3), as Blink's ScoreLineBreaker (the Swift twin's NNTextLayout.applyPretty): when
     *  the greedy lines of paragraph `p` (`lineStart`/`lineEnd` from `from` on, `avail` px wide) end with a single word
     *  (no break opportunity in the last line) narrower than a third of the line, its last four lines (at most) break
     *  where the sum of the squared slack of all but the last line is the least, a last line starting before the
     *  paragraph's last opportunity paying Blink's orphan penalty (10000, five times: the break and the last line's 4×
     *  its start's); every line adds 4 × width × font size; the line count stays (else the greedy lines). Not for a
     *  paragraph with right-to-left text, a soft hyphen, atomic inlines, break-all / anywhere / break-spaces, or an
     *  overflowing line (as Blink disables it on overflow). Widths in CSS px. */
    private fun prettyLines(p: Para, pi: Int, lineStart: ArrayList<Int>, lineEnd: ArrayList<Int>, from: Int, avail: Float) {
        val count = lineStart.size - from
        if (count < 2 || breakAll || anywhere || breakSpaces || mixedSpaces || atomics.isNotEmpty() || bidi(p) != null) return
        for (i in p.start until p.end) if (text[i] == '\u00AD') return
        val ops = breaks(p)
        val adv = advances(p)
        fun w(a: Int, b: Int): Double { // trailing spaces hang; the block's first line takes its indent, the others theirs
            var e = b
            while (e > a && hangs(e - 1)) e--
            return ((adv[e - p.start] - adv[a - p.start] + (if (a == p.start && pi == 0) indent else rest)) / density).toDouble()
        }
        val width = (avail / density).toDouble()
        for (k in from until lineStart.size) if (w(lineStart[k], lineEnd[k]) > width + 0.05) return
        val last = lineStart[lineStart.size - 1]
        if (ops.any { it > last && it < p.end } || w(last, p.end) >= width / 3) return
        val top = maxOf(from, lineStart.size - 4)
        val cand = ArrayList<Int>()
        cand.add(lineStart[top])
        for (o in ops) if (o > lineStart[top] && o < p.end) cand.add(o)
        cand.add(p.end)
        val m = cand.size
        if (m < 5) return // fewer than three opportunities
        val pen = DoubleArray(m)
        pen[m - 2] = 10000.0 // the orphan: a break before the last word
        val linePenalty = 4.0 * width * pretty
        val score = DoubleArray(m) { Double.POSITIVE_INFINITY }
        val prev = IntArray(m) { -1 }
        score[0] = 0.0
        for (e in 1 until m) {
            var best = Double.POSITIVE_INFINITY
            for (s in 0 until e) {
                if (score[s] == Double.POSITIVE_INFINITY) continue
                val delta = width - w(cand[s], cand[e])
                val sc = score[s] + if (delta < 0) 1e12 else if (e == m - 1) 4 * pen[s] else delta * delta
                if (sc <= best) { best = sc; prev[e] = s } // a tie: the later start
            }
            score[e] = best + pen[e] + linePenalty
        }
        val chosen = ArrayList<Int>()
        var e = m - 1
        while (e > 0) { e = prev[e]; if (e < 0) return; chosen.add(0, cand[e]) }
        if (chosen.size != lineStart.size - top) return
        for (k in chosen.indices) { lineStart[top + k] = chosen[k]; lineEnd[top + k] = if (k + 1 < chosen.size) chosen[k + 1] else p.end }
    }

    /** The line starts [evenWidth] chose for the balanced width (null: the greedy breaker's lines). */
    private var balanceStarts: IntArray? = null
    private var balanceFor = Float.NaN
    private var balanceWidth = 0f

    /** The first line's text-indent (px) at the current layout width ([indentPx], [indentPercent]), and the other
     *  lines' ([restPx], [restPercent]). */
    private var indent = indentPx
    private var rest = restPx

    private fun indentAt(line: Int): Float = if (line == 0) indent else rest

    private fun layout(widthPx: Float): Laid {
        if (indentPercent != 0f) indent = indentPx + indentPercent * (if (widthPx.isInfinite()) 0f else widthPx) / 100f
        if (restPercent != 0f) rest = restPx + restPercent * (if (widthPx.isInfinite()) 0f else widthPx) / 100f
        if (exclusions.isEmpty() || widthPx.isInfinite()) return layoutLines(widthPx, null)
        var laid = besideFloats(widthPx, null)
        // text-wrap: balance beside floats (as Blink; WPT text-wrap-balance-float-001): the narrowest width that keeps the
        // line count, each line less what the floats take of it (the Swift twin's bisection: evenWidth skips floats)
        val count = laid.lineGeom.size / 5
        if (balance && maxLines == 0 && wraps && count in 2..6) {
            var lo = widthPx / count
            var hi = widthPx
            repeat(12) {
                val mid = (lo + hi) / 2
                if (besideFloats(widthPx, mid).lineGeom.size / 5 == count) hi = mid else lo = mid
            }
            if (ceil(hi) < widthPx) laid = besideFloats(widthPx, ceil(hi))
        }
        return laid
    }

    /** Beside floats: broken with each line's indent (at `breakWidth` px when given: text-wrap: balance), until the lines'
     *  positions ask for the indents they were broken with. */
    private fun besideFloats(widthPx: Float, breakWidth: Float?): Laid {
        var indents = IntArray(0)
        var laid = layoutLines(widthPx, indents, breakWidth)
        for (round in 0 until 4) {
            val want = laid.wantIndents ?: break
            if (want.contentEquals(indents)) break
            indents = want
            laid = layoutLines(widthPx, indents, breakWidth)
        }
        return laid
    }

    private fun layoutLines(widthPx: Float, indents: IntArray?, breakWidth: Float? = null): Laid {
        // pixelCeil may round a max-content width down by up to 0.01 px: without slack the last word would wrap onto a
        // line the measured height does not have (measuring and drawing both lay out through here, so they agree).
        val avail = if (widthPx.isInfinite()) Float.POSITIVE_INFINITY else widthPx + 0.05f * density
        val breaks = !wraps || avail.isInfinite()
        // text-wrap: balance breaks at the narrowest width that keeps the line count (the lines align in the box's)
        val breakAt = if (breakWidth != null && !breaks) breakWidth + 0.05f * density
            else if (balance && maxLines == 0 && !breaks && indents == null) balancedWidth(avail) else avail // not under a line-clamp
        firstLine?.let { fl -> // the first line breaks with its style throughout, then its characters take it
            useRuns(fl.runs)
            val p0 = paras[0]
            val end = if (breaks || measured(p0) == null) p0.end else nextBreak(p0, p0.start, lineWidth(0, breakAt, indents))
            useRuns(if (end >= text.size) fl.runs else compose(fl.runs, end))
        }
        // lines: start, end (abs, exclusive, with trailing spaces), paragraph index
        val lineStart = ArrayList<Int>()
        val lineEnd = ArrayList<Int>()
        val linePara = ArrayList<Int>()
        for ((pi, p) in paras.withIndex()) {
            val mt = measured(p)
            if (breaks || mt == null || indents == null && indent == 0f && rest == 0f && width(p) <= breakAt) {
                lineStart.add(p.start); lineEnd.add(p.end); linePara.add(pi)
            } else {
                var s = p.start
                val even = if (balance && indents == null && paras.size == 1) balanceStarts?.takeIf { breakAt == balanceWidth } else null
                val from = lineStart.size
                while (s < p.end) {
                    val k = lineStart.size
                    val e = if (even != null) (if (k + 1 < even.size) even[k + 1] else p.end) else nextBreak(p, s, lineWidth(k, breakAt, indents))
                    lineStart.add(s); lineEnd.add(e); linePara.add(pi)
                    s = e
                    if (maxLines > 0 && lineStart.size > maxLines) break
                }
                if (pretty > 0f && even == null && indents == null && maxLines == 0) prettyLines(p, pi, lineStart, lineEnd, from, breakAt)
            }
            if (maxLines > 0 && lineStart.size >= maxLines) break
        }
        var clamped = false
        if (maxLines > 0 && lineStart.size > maxLines) {
            while (lineStart.size > maxLines) { lineStart.removeAt(lineStart.size - 1); lineEnd.removeAt(lineEnd.size - 1); linePara.removeAt(linePara.size - 1) }
            clamped = true
        } else if (maxLines > 0 && lineStart.size == maxLines) {
            val last = lineEnd[lineEnd.size - 1]
            clamped = ellipsisAfter || last < paras[paras.size - 1].end && (linePara[linePara.size - 1] < paras.size - 1 || last < paras[linePara[linePara.size - 1]].end)
        }

        val segRun = IntArrayList()
        val segStart = IntArrayList()
        val segEnd = IntArrayList()
        val segX = FloatArrayList()
        val segY = FloatArrayList()
        val segRtl = IntArrayList() // 1: a right-to-left piece (only filled once a line is reordered)
        var reordered = false
        val decoGeom = FloatArrayList()
        val decoColor = IntArrayList()
        val decoStyle = ArrayList<String>()
        val decoOut = FloatArrayList()
        val decoWave = FloatArrayList()
        val decoUnit = FloatArrayList()
        val decoControl = FloatArrayList()
        val decoAnchor = FloatArrayList()
        val decoShadow = ArrayList<ShadowPaint?>()
        val decoGaps = ArrayList<FloatArray?>()
        val chipGeom = FloatArrayList()
        val chipFill = IntArrayList()
        val outlineRects = LinkedHashMap<Int, FloatArrayList>()
        val boxRects = if (inlineBoxes.isEmpty()) null else HashMap<Int, FloatArrayList>()
        val chipOpen = IntArrayList()
        val chipSides = ArrayList<Sides?>()
        val shadowRects = LinkedHashMap<Int, FloatArrayList>()
        val clipFrags = LinkedHashMap<Int, FloatArrayList>()
        val chipStroke = IntArrayList()
        val chipPoly = ArrayList<FloatArray?>()
        val lineGeom = FloatArrayList()
        val lineJustify = FloatArrayList()
        val markGeom = FloatArrayList()
        val markText = ArrayList<String>()
        val markPaint = ArrayList<TextPaint>()
        val atomicGeom = FloatArray(atomics.size * 2) { Float.NaN } // NaN: on no line (after a line-clamp's last)
        val paints = ArrayList<TextPaint>(runs.size)
        for (r in runs) paints.add(r.paint)

        var y = 0f
        var widest = 0f
        val n = lineStart.size
        val want = if (indents != null) IntArray(n) else null
        val lineSeg = IntArray(n + 1)
        val lineChip = IntArray(n + 1)
        val chipKey = IntArrayList()
        val chipShadow = IntArrayList()
        val chipShadowFrag = IntArrayList()
        val chipClip = IntArrayList()
        val chipClipFrag = IntArrayList()
        val shadowOrdinal = HashMap<Int, Int>()
        // inline boxes with an effect (NNInlineEffects.kt): their fragments' union; the chips their layers draw
        val effectUnion = arrayOfNulls<FloatArray>(effects.size)
        val effectFirst = arrayOfNulls<FloatArray>(effects.size)
        val chipEffect = IntArray(chips.size) { ci -> effects.indexOfFirst { it.chip.start <= chips[ci].start && chips[ci].end <= it.chip.end } }
        val chipOwner = IntArrayList()
        val decoOwner = IntArrayList()
        val markOwner = IntArrayList()
        fun effectOf(a: Int, b: Int) = if (effects.isEmpty()) -1 else effects.indexOfFirst { it.chip.start <= a && b <= it.chip.end }
        // the previous line's content end and baseline (an inline box whose content starts a wrapped line: boxRects)
        var glueX = 0f
        var glueBase = 0f
        for (li in 0 until n) {
            lineSeg[li] = segRun.size
            lineChip[li] = chipFill.size
            val p = paras[linePara[li]]
            val mt = measured(p)
            val start = lineStart[li]
            var end = lineEnd[li]
            val fullEnd = end // before an ellipsis cuts the line
            var visible = end
            while (visible > start && hangs(visible - 1)) visible--
            var painted = visible // hanging other space separators keep their background (CSS Text 3 §4.1.3)
            while (painted < end && otherSpace(text[painted])) painted++
            // ellipsis: the clamped last line, or a nowrap line wider than its box
            var ellipsisRun = -1
            var ellipsisWidth = 0f
            val lineWidthFull = if (mt == null || visible <= start) 0f else mt.getWidth(start - p.start, visible - p.start)
            // (the room after the first line's text-indent: the line starts there, as Chrome cuts it)
            // (an ellipsis is at the line box's end edge, which the floats beside the line shorten: CSS Overflow 3 §3.1, WPT
            // text-overflow-006; the px they take from `indents`, as the line is broken with)
            val lineAvail = avail - indentAt(li) - (if (ellipsizes && !wraps && indents != null && indents.isNotEmpty()) indents[min(li, indents.size - 1)].toFloat() else 0f)
            // (a wrapped line past the end edge by more than the breaker's rounding slack, as the Swift twin's cuts: 0.5 px)
            val needsEllipsis = (clamped && li == n - 1) || (ellipsizes && !avail.isInfinite() && lineWidthFull > lineAvail + (if (wraps) 0.5f * density else 0f))
            if (needsEllipsis && mt != null && visible > start) {
                val runIndex = runAt(visible - 1)
                ellipsisRun = runIndex
                ellipsisWidth = (ellipsisPaintOf(li) ?: runs[runIndex].paint).measureText(ELLIPSIS)
                val limit = if (avail.isInfinite()) lineWidthFull else lineAvail
                // text-overflow keeps the line's first character or atomic inline (clipped, not ellipsed: CSS Overflow 3
                // §3.2, WPT text-overflow-016; the Swift twin's textOverflowEllipses); a line-clamp's last line may lose all
                var floor = start
                if (!(clamped && li == n - 1)) {
                    while (floor < visible && (text[floor] == '\u200B' || text[floor] == '\u2060')) floor++
                    if (floor < visible) floor += if (Character.isHighSurrogate(text[floor]) && floor + 1 < visible) 2 else 1
                }
                var cut = visible
                while (cut > floor && mt.getWidth(start - p.start, cut - p.start) + ellipsisWidth > limit) cut--
                while (cut > floor && text[cut - 1] == ' ') cut--
                visible = cut
                end = cut
            }
            // a line that ends at a soft hyphen (a break, not the paragraph's end) shows a hyphen after its text
            val hyphenAt = if (ellipsisRun < 0 && visible > start && visible == fullEnd && fullEnd < p.end && text[fullEnd - 1] == '\u00AD') fullEnd - 1 else -1
            val hyphenShown = if (hyphenAt >= 0) hyphen(hyphenAt) else null
            val lineWidth = (if (mt == null || visible <= start) 0f else mt.getWidth(start - p.start, visible - p.start)) +
                (if (ellipsisRun >= 0) ellipsisWidth else 0f) + (hyphenShown?.second ?: 0f)
            // the line box: the strut and every run with characters on the line
            var above = if (li == 0 && firstLine != null) firstLine.strutAbove else strutAbove
            if (li == 0) above = max(above, markerAbove)
            var below = if (li == 0 && firstLine != null) firstLine.strutBelow else strutBelow
            val runsEnd = if (visible > start) visible else end
            var edges: ArrayList<Atomic>? = null
            for (r in runs) {
                // an atomic inline past an ellipsis still counts, as Chrome's line box holds it (hidden)
                if (r.end <= start || r.start >= (if (r.atomic != null) fullEnd else runsEnd)) continue
                val box = lineBoxOf(r, max(r.start, start), min(r.end, runsEnd))
                above = max(above, box.first + r.shift)
                below = max(below, box.second - r.shift)
                val a = r.atomic ?: continue
                val up = a.above(density)
                if (up.isNaN()) (edges ?: ArrayList<Atomic>().also { edges = it }).add(a)
                else { above = max(above, up); below = max(below, a.height - up) }
            }
            // top / bottom: a taller box grows the line box away from the edge it is aligned with (Blink)
            edges?.forEach { a ->
                if (a.height > above + below) {
                    if (a.align == dev.nextnative.dom.NNIntrinsic.ALIGN_TOP) below = a.height - above else above = a.height - below
                }
            }
            for (m in marks) { // room for ruby annotations and emphasis marks
                if (m.end <= start || m.start >= runsEnd) continue
                above = max(above, m.above)
                below = max(below, m.below)
            }
            // beside floats: the room the floats leave over the line's height; below them while its first word does not fit
            var left = 0f
            var right = 0f
            if (want != null) {
                // its first word: up to a space, tab, line break or zero-width space, or just after a hyphen (Swift's wordWidth);
                // an atomic inline is a word of its own (iOS: zero-width spaces around its placeholder)
                val wordEnd = run {
                    var e = start
                    val atomic = { i: Int -> text[i] == '\uFFFC' && atomics.any { it.index == i } }
                    while (e < visible && text[e] !in WORD_ENDS && !(e > start && atomic(e))) { e++; if (text[e - 1] == '-' || atomic(e - 1)) break }
                    e
                }
                val word = if (mt == null || wordEnd <= start) 0f else mt.getWidth(start - p.start, wordEnd - p.start)
                cleared(start).let { if (!it.isNaN()) y = max(y, it * density) } // after a clearing `<br>`
                for (k in 0..exclusions.size) {
                    var lowest = Float.NaN
                    left = 0f; right = 0f
                    for (e in exclusions) {
                        if (!e.isZero && e.top * density < y + above + below && e.bottom * density > y) {
                            left = max(left, e.left * density); right = max(right, e.right * density)
                            lowest = if (lowest.isNaN()) e.bottom * density else min(lowest, e.bottom * density)
                        }
                    }
                    // a line that cannot wrap (nowrap, pre) stays beside them wherever they leave room, overflowing (Chrome
                    // 157, WPT pre-float-001; NNTextContainer.noWrap)
                    // (its first word after its text-indent: an indent takes room beside the floats, a negative one gives
                    // some; iOS: wordWidth + headIndent)
                    if (lowest.isNaN() || widthPx - left - right > 0 && (!wraps || widthPx - left - right - indentAt(li) >= word - 0.01f * density)) break
                    y = lowest
                    left = 0f; right = 0f
                }
                want[li] = Math.ceil((left + right).toDouble()).toInt()
            }
            val baseline = y + above
            val shift = indentAt(li) // text-indent
            val boxWidth = (if (avail.isInfinite()) maxContentPx() else widthPx - left - right) - shift
            // the last line of a paragraph (before a forced break or the end) takes text-align-last
            val last = fullEnd >= p.end
            // (a justified paragraph's last line starts on its direction's side; plaintext: each paragraph's own)
            val paraRtl = if (plaintext) mt != null && bidi(p)?.baseIsLeftToRight() == false else rtl
            val a = (if (!last) align else if (alignLast >= 0) alignLast else if (align == 3) (if (paraRtl) 2 else 0) else align)
                .let { if (alignByParagraph && it == 0 && paraRtl) 2 else it }
            // justify: the room left spread over the line's word separators (CSS Text 3 §7.3; not a line that overflows)
            var spaces = 0
            if (a == 3 && lineWidth < boxWidth && !avail.isInfinite()) for (i in start until visible - 1) if (opportunity(i)) spaces++
            val add = if (spaces > 0) (boxWidth - lineWidth) / spaces else 0f
            // a line too long for its box is start-aligned whatever text-align says (CSS Text 3 §7.1): it overflows the end
            // edge (the left one of a right-to-left paragraph); so is one a text-overflow ellipsis cut (it overflowed:
            // Chrome 157), not a line-clamp's last line, which text-align places as it was laid out, before its cut, the
            // ellipsis after what it shows (Chrome 157: `text-center` "XX" + "…" at 80..140 in 200 px, a right-aligned
            // one's ellipsis past the box, clipped; the Swift twin's blockEllipsis)
            val overflowCut = ellipsisRun >= 0 && !(clamped && li == n - 1)
            val clampLast = ellipsisRun >= 0 && !overflowCut
            // (an uncut line wider than the box was start-aligned: so is what is left of it, Chrome 157's `k8-long-c`)
            val alignWidth = if (clampLast) min(lineWidthFull, boxWidth) else lineWidth
            // (text-indent on the line's start side: the right one of a right-to-left paragraph, as iOS's headIndent)
            val x0 = left + (if (paraRtl) 0f else shift) + (if (clampLast && paraRtl) alignWidth - lineWidth else 0f) +
                if (lineWidth > boxWidth || overflowCut) (if (paraRtl) boxWidth - lineWidth else 0f) else when (a) {
                1 -> (boxWidth - alignWidth) / 2
                2 -> boxWidth - alignWidth
                // a line `justify` cannot fill (no opportunity) is start-aligned (CSS Text 3 §7.3): its right end in rtl (iOS:
                // alignLastLines)
                3 -> if (paraRtl && spaces == 0) boxWidth - alignWidth else 0f
                else -> 0f
            }
            // x of character i on the line (its advance from the start, plus the justification before it)
            fun xAt(i: Int): Float {
                if (mt == null || i <= start) return x0
                var w = x0 + mt.getWidth(start - p.start, i - p.start)
                if (add != 0f) for (k in start until min(i, visible - 1)) if (opportunity(k)) w += add
                return w
            }
            // right-to-left text (or an rtl box): the line's pieces in visual order (NNBidiLines), an rtl line's ellipsis
            // at its left end
            val pb = if (mt != null && visible > start) bidi(p) else null
            val ellipsisLeft = pb != null && !pb.baseIsLeftToRight() && ellipsisRun >= 0
            val bl = pb?.let { b ->
                if (!reordered) { reordered = true; repeat(segRun.size) { segRtl.add(0) } }
                NNBidiLines.line(b, p.start, start, visible, x0 + if (ellipsisLeft) ellipsisWidth else 0f) { a0, b0 ->
                    var w = mt!!.getWidth(a0 - p.start, b0 - p.start)
                    if (add != 0f) for (k in a0 until min(b0, visible - 1)) if (opportunity(k)) w += add
                    w
                }
            }
            fun seg(ri: Int, a0: Int, b0: Int, x: Float, rtl: Boolean, sy: Float) {
                segRun.add(ri); segStart.add(a0); segEnd.add(b0); segX.add(x + runs[ri].liftX); segY.add(sy)
                if (reordered) segRtl.add(if (rtl) 1 else 0)
            }
            lineGeom.add(y); lineGeom.add(baseline); lineGeom.add(baseline + below); lineGeom.add(x0); lineGeom.add(lineWidth + add * spaces)
            lineJustify.add(add)
            widest = max(widest, lineWidth + shift)
            // text segments and decorations
            if (mt != null && end > start) {
                for ((ri, r) in runs.withIndex()) {
                    val s = max(r.start, start)
                    val e = min(r.end, end)
                    if (e <= s) continue
                    val x = xAt(s)
                    if (!r.pad) {
                        if (bl != null) { // reordered: a segment per piece (per justification opportunity of it, justified)
                            var k = s
                            val to = min(e, visible)
                            while (k < to) {
                                var j = k
                                if (add != 0f) { while (j < to && !(j < visible - 1 && opportunity(j))) j++; if (j < to) j++ } else j = to
                                // a right-to-left piece's gap is on its left (after its word separator in text order):
                                // its glyphs end at the piece's right edge (they started at its left, a gap short of it)
                                bl.frags(k, j) { a0, b0, l, rr, rtl ->
                                    val left = if (rtl && add != 0f) rr - mt.getWidth(a0 - p.start, b0 - p.start) else l
                                    seg(ri, a0, b0, left, rtl, baseline - r.shift - r.lift)
                                }
                                k = j
                            }
                        } else if (add == 0f) seg(ri, s, e, x, false, baseline - r.shift - r.lift)
                        else { // justified: a segment per justification opportunity, each at its own x
                            var k = s
                            while (k < e) {
                                var j = k
                                while (j < e && !(j < visible - 1 && opportunity(j))) j++
                                if (j < e) j++
                                seg(ri, k, j, xAt(k), false, baseline - r.shift - r.lift)
                                k = j
                            }
                        }
                    }
                    val de = min(e, visible)
                    if (de > s) {
                        // where Blink draws them, in whole CSS px (NNTextLayout.swift NNLayoutManager): the line's top edge
                        val w = xAt(de) - x
                        // reordered: one line per piece
                        val dx = r.liftX // (a relatively positioned inline box's run: painted that far over)
                        val spans = if (bl == null) floatArrayOf(x + dx, x + w + dx) else FloatArrayList().also { l -> bl.frags(s, de) { _, _, x0f, x1f, _ -> l.add(x0f + dx); l.add(x1f + dx) } }.toArray()
                        val charX: (Int) -> Float = if (dx != 0f) { i -> (if (bl == null) xAt(i) else bl.left(i)) + dx } else if (bl == null) ::xAt else bl::left
                        val ascent = Math.round(-r.paint.fontMetrics.ascent / density).toFloat()
                        // auto: a tenth of the decorating box's font size, floored; a length rounded (Chrome 157 at DPR 1-3:
                        // 1.5px is 2, 16px auto 1; the Swift twin's lineThickness)
                        fun thickness(d: NNTextDecoration) = if (d.fromFont && r.paint.underlineThickness > 0) max(1f, floor(r.paint.underlineThickness / density)) else
                            max(1f, if (d.thickness.isNaN()) floor((if (d.fontSize.isNaN()) r.paint.textSize else d.fontSize) / density / 10) else Math.round(d.thickness / density).toFloat())
                        fun add(d: NNTextDecoration, top: Float, t: Float, outward: Float, strike: Boolean = false) {
                          for (sp in spans.indices step 2) {
                            decoGeom.add(spans[sp]); decoGeom.add(spans[sp + 1]); decoGeom.add(baseline - d.shift + top * density); decoGeom.add(t * density)
                            decoColor.add(d.color); decoStyle.add(d.style); decoOut.add(outward * floor(t + 1) * density)
                            // (a line-through's axis at ⌈−ascent/3⌉ − t/2 from the baseline: NNTextLayout.swift's wavy case)
                            decoWave.add(if (strike) (ceil(-ascent / 3) - t / 2 - top) * density else outward * floor(t + 1) * density)
                            val wv = NNTextDecoration.wave(t)
                            decoUnit.add(wv[0] * density); decoControl.add(wv[1] * density)
                            decoAnchor.add(if (d.from < 0) 0f else charX(max(d.from, start)))
                            decoShadow.add(r.paint as? ShadowPaint); decoOwner.add(effectOf(s, de))
                            // text-decoration-skip-ink: auto for underlines and overlines (NNTextLayout.swift inkGaps)
                            val y = baseline - d.shift + top * density
                            val tt = t * density
                            // the band the line's ink covers (a wave's: c/(2√3) off its axis for control points c away), inset
                            // by half a CSS px at the top and the bottom as Blink (crossings of less than that are ignored)
                            val wave = (wv[1] / (2 * sqrt(3f)) + t / 2) * density
                            val ink = when {
                                strike || !d.skipInk -> null
                                d.style == "double" -> floatArrayOf(min(y, y + outward * floor(t + 1) * density), max(y, y + outward * floor(t + 1) * density) + tt)
                                d.style == "dotted" || d.style == "dashed" -> floatArrayOf(y - tt / 2, y + tt / 2)
                                d.style == "wavy" -> (y + outward * floor(t + 1) * density).let { floatArrayOf(it - wave, it + wave) }
                                else -> floatArrayOf(y, y + tt)
                            }
                            val half = 0.5f * density
                            val band = ink?.let { if (it[1] - it[0] > 2 * half) floatArrayOf(it[0] + half, it[1] - half) else ((it[0] + it[1]) / 2).let { m -> floatArrayOf(m - 0.001f, m + 0.001f) } }
                            decoGaps.add(band?.let { inkGaps(r.paint, s, de, charX, baseline - r.shift - r.lift, it[0], it[1], min(t, 13f) * density) })
                          }
                        }
                        r.underline?.let { d ->
                            val t = thickness(d)
                            // from the alphabetic baseline: text-underline-position and -offset (NNTextDecoration.underlineTop)
                            add(d, d.underlineTop(r.paint, t, density), t, 1f)
                        }
                        // an overline grows up from the text top (Blink's TextDecorationOffset: offset − ⌊thickness⌋)
                        r.overline?.let { d -> val t = thickness(d); add(d, -ascent - t, t, -1f) }
                        r.strike?.let { d -> val t = thickness(d); add(d, NNSwift.rounded((-ascent / 3 - t / 2).toDouble()).toFloat(), t, 1f, strike = true) }
                    }
                }
                // ruby annotations (on their base's first line) and emphasis marks (per character that takes one)
                for (m in marks) {
                    val s = max(m.start, start)
                    val e = min(m.end, visible)
                    if (e <= s) continue
                    fun at(i: Int) = xAt(i)
                    // the middle of [a, b) (reordered: of its pieces' extent)
                    fun mid(a: Int, b: Int) = if (bl == null) (at(a) + at(b)) / 2 else bl.extent(a, b).let { (it[0] + it[1]) / 2 }
                    if (!m.emphasis) {
                        if (m.start < start) continue
                        markGeom.add(mid(s, e) - m.width / 2); markGeom.add(baseline - m.baseAscent - m.descent)
                        markText.add(m.text); markPaint.add(m.paint); markOwner.add(effectOf(s, e))
                        continue
                    }
                    var i = s
                    while (i < e) {
                        val cp = Character.codePointAt(text, i)
                        val next = min(e, i + Character.charCount(cp))
                        if (takesMark(cp)) {
                            // over the glyph, not its advance: Minikin's half letter-spacing on either side taken off (Chrome
                            // 157: `letter-spacing: 20px` marks at 5..15 over an Ahem X at 0..20; [glyphX], the Swift twin)
                            val ls = runs[runAt(i)].paint.let { it.letterSpacing * it.textSize }
                            markGeom.add(mid(i, next) - ls / 2 - m.width / 2)
                            markGeom.add(if (m.under) baseline + m.baseDescent + m.ascent else baseline - m.baseAscent - m.descent)
                            markText.add(m.text); markPaint.add(m.paint); markOwner.add(effectOf(i, next))
                        }
                        i = next
                    }
                }
                // atomic inlines: their margin boxes where the placeholders are
                if (atomics.isNotEmpty()) for (r in runs) {
                    val a = r.atomic ?: continue
                    // past an ellipsis: on no line (below the text, where the box's overflow clips it), as Chrome hides it whole
                    // (WPT css-overflow text-overflow-010)
                    if (a.index < start || a.index >= fullEnd || ellipsisRun >= 0 && a.index >= visible) continue
                    val up = a.above(density)
                    atomicGeom[a.ordinal * 2] = (if (bl == null || a.index >= visible) xAt(a.index) else bl.left(a.index)) + a.dx
                    atomicGeom[a.ordinal * 2 + 1] = a.dy + when {
                        !up.isNaN() -> baseline - up
                        a.align == dev.nextnative.dom.NNIntrinsic.ALIGN_TOP -> y
                        else -> baseline + below - a.height
                    }
                }
                // ::first-line's background (the Swift twin draws it as a chip too)
                if (li == 0 && firstLine != null && firstLine.background != 0 && visible > start) {
                    chipPoly.add(null)
                    chipGeom.add(xAt(start)); chipGeom.add(baseline - firstLine.ascent)
                    chipGeom.add(xAt(visible)); chipGeom.add(baseline + firstLine.descent)
                    chipGeom.add(0f); chipGeom.add(0f)
                    chipFill.add(firstLine.background); chipStroke.add(0); chipOpen.add(0); chipSides.add(null)
                    chipKey.add(start); chipShadow.add(-1); chipShadowFrag.add(0); chipOwner.add(-1); chipClip.add(-1); chipClipFrag.add(0)
                }
                // inline boxes that are containing blocks: their fragments, as chips' (an empty one where it is)
                if (boxRects != null) for (b in inlineBoxes) {
                    val c = b.chip
                    val r = boxRects.getOrPut(b.element) { FloatArrayList() }
                    if (c.end <= c.start) {
                        if (c.start >= start && (c.start < fullEnd || li == n - 1) && r.size == 0) {
                            val x = xAt(c.start)
                            r.add(x); r.add(baseline - c.ascent - c.padTop); r.add(x); r.add(baseline + c.descent + c.padBottom)
                        }
                        continue
                    }
                    val s0 = max(c.start, start)
                    val e = min(c.end, if (c.end >= end) visible else end)
                    if (e <= s0) continue
                    // an inline whose content starts with collapsible white space and starts a wrapped line starts on the line
                    // before, after its text (Blink: WPT position-absolute-in-inline-004; NNTextLayout.swift containingFragments)
                    if (b.glue && r.size == 0 && li > 0 && c.start == start && !rtl && c.start > 0 && text[c.start - 1] == ' ' && text[c.start] != '\u00A0') {
                        r.add(glueX); r.add(glueBase - c.ascent - c.padTop); r.add(glueX); r.add(glueBase + c.descent + c.padBottom)
                    }
                    val pieces = if (bl == null) floatArrayOf(xAt(s0), xAt(e))
                        else FloatArrayList().also { l -> bl.frags(s0, min(e, visible)) { _, _, x0f, x1f, _ -> l.add(x0f); l.add(x1f) } }.toArray()
                    for (pk in pieces.indices step 2) {
                        r.add(pieces[pk]); r.add(baseline - c.ascent - c.padTop); r.add(pieces[pk + 1]); r.add(baseline + c.descent + c.padBottom)
                    }
                }
                if (boxRects != null) { glueX = xAt(visible); glueBase = baseline }
                for ((ei, ef) in effects.withIndex()) {
                    val c = ef.chip
                    val s0 = max(c.start, start)
                    val e = min(c.end, if (c.end >= end) visible else end)
                    if (e <= s0) continue
                    val u = effectUnion[ei] ?: floatArrayOf(Float.MAX_VALUE, Float.MAX_VALUE, -Float.MAX_VALUE, -Float.MAX_VALUE).also { effectUnion[ei] = it }
                    val firstLine = u[0] == Float.MAX_VALUE
                    if (bl == null) { u[0] = min(u[0], xAt(s0)); u[2] = max(u[2], xAt(e)) }
                    else bl.frags(s0, min(e, visible)) { _, _, x0f, x1f, _ -> u[0] = min(u[0], x0f); u[2] = max(u[2], x1f) }
                    u[1] = min(u[1], baseline - c.ascent - c.padTop); u[3] = max(u[3], baseline + c.descent + c.padBottom)
                    if (firstLine) effectFirst[ei] = u.copyOf() // the first fragment (the clip path's reference box)
                }
                // chips: from the chip's first character on the line to its last
                for ((ci, c) in chips.withIndex()) {
                    val s = max(c.start, start)
                    // at the line's end: not its collapsible spaces; preserved (pre-wrap) and other hanging spaces are painted
                    val e = min(c.end, if (c.end >= end && !(hangingPainted && ellipsisRun < 0)) painted else end)
                    if (e <= s) continue
                    // reordered: a fragment per piece (the end's margin off the piece holding the chip's last character)
                    val pieces = if (bl == null) (c.shiftX + if (c.beforeSpace) spaceAfter(c.end, visible, ::xAt) else 0f).let { dx ->
                            floatArrayOf(xAt(s) + dx, xAt(e) - c.marginRight + dx) }
                        else FloatArrayList().also { l -> bl.frags(s, min(e, visible)) { _, b0, x0f, x1f, rtl ->
                            val m = if (b0 == min(e, visible)) c.marginRight else 0f
                            l.add((if (rtl) x0f + m else x0f) + c.shiftX); l.add((if (rtl) x1f else x1f - m) + c.shiftX) } }.toArray()
                    // box-decoration-break: slice: the sides where the box is broken across lines are open (an rtl
                    // paragraph's start is its right)
                    val starts = c.start >= start && !c.openStart
                    val ends = c.end <= fullEnd && !c.openEnd
                    val open = if (c.clone || (starts && ends)) 0 else {
                        val sOpen = !starts; val eOpen = !ends
                        if (paraRtl) (if (eOpen) 1 else 0) or (if (sOpen) 2 else 0) else (if (sOpen) 1 else 0) or (if (eOpen) 2 else 0)
                    }
                    for (pk in pieces.indices step 2) {
                    val left = pieces[pk]
                    val right = pieces[pk + 1]
                    var shadowAt = -1; var shadowFrag = 0
                    if (c.shadows.isNotEmpty() && right > left) shadowRects.getOrPut(ci) { FloatArrayList() }.apply {
                        shadowAt = shadowOrdinal.getOrPut(ci) { shadowOrdinal.size }; shadowFrag = size / 4
                        add(left); add(baseline - c.liftY - c.ascent - c.padTop); add(right); add(baseline - c.liftY + c.descent + c.padBottom)
                    }
                    if (c.outlineWidth > 0) outlineRects.getOrPut(ci) { FloatArrayList() }.apply {
                        add(left); add(baseline - c.liftY - c.ascent - c.padTop); add(right); add(baseline - c.liftY + c.descent + c.padBottom)
                    }
                    var clipAt = -1; var clipFrag = 0
                    if (c.clipsText) { // background-clip: text: drawn per fragment by its (unpainted) rect (Laid.chipClip)
                        clipFrags.getOrPut(ci) { FloatArrayList() }.apply { clipFrag = size / 4; add(left); add(baseline - c.liftY - c.ascent - c.padTop); add(right); add(baseline - c.liftY + c.descent + c.padBottom) }
                        clipAt = clipFrags.keys.indexOf(ci)
                    }
                    chipPoly.add(c.polygon)
                    chipGeom.add(left); chipGeom.add(baseline - c.liftY - c.ascent - c.padTop)
                    chipGeom.add(right); chipGeom.add(baseline - c.liftY + c.descent + c.padBottom)
                    chipGeom.add(c.radius); chipGeom.add(c.borderWidth)
                    chipFill.add(if (c.clipsText) 0 else c.color); chipStroke.add(if (c.clipsText) 0 else c.borderColor); chipOpen.add(open)
                    chipSides.add(if (c.clipsText) null else c.sides)
                    chipKey.add(s); chipShadow.add(shadowAt); chipShadowFrag.add(shadowFrag); chipOwner.add(chipEffect[ci]); chipClip.add(clipAt); chipClipFrag.add(clipFrag)
                    }
                }
            }
            if (ellipsisRun >= 0) {
                val ri = paints.size
                paints.add(ellipsisPaintOf(li) ?: runs[ellipsisRun].paint)
                // the ellipsis is drawn from its own one-character array: the segment arrays index [text]
                ellipsisSegments.add(floatArrayOf(if (ellipsisLeft) x0 else x0 + lineWidth - ellipsisWidth, baseline, ri.toFloat(), '…'.code.toFloat()))
            }
            if (hyphenShown != null) { // at the line's end, after the justification its word separators took
                val ri = paints.size
                val r = runs[runAt(hyphenAt)]
                paints.add(r.paint)
                ellipsisSegments.add(floatArrayOf(x0 + lineWidth + add * spaces - hyphenShown.second, baseline - r.shift - r.lift, ri.toFloat(), hyphenShown.first[0].code.toFloat()))
            }
            y = baseline + below
        }
        lineSeg[n] = segRun.size
        lineChip[n] = chipFill.size
        // a final clearing `<br>`: the text reaches below the floats it clears, as Chrome's block does (iOS: measure's endLineTop)
        if (want != null && text.isNotEmpty() && text[text.size - 1] == '\u2028') cleared(text.size).let { if (!it.isNaN()) y = max(y, it * density) }
        val chars: CharArray
        if (ellipsisSegments.isEmpty()) {
            chars = text
        } else {
            // append one "…" per ellipsis (or a soft hyphen's hyphen) to a copy of the text and draw it as a segment
            chars = text.copyOf(text.size + ellipsisSegments.size)
            for ((k, e) in ellipsisSegments.withIndex()) {
                val at = text.size + k
                chars[at] = e[3].toInt().toChar()
                segRun.add(e[2].toInt()); segStart.add(at); segEnd.add(at + 1); segX.add(e[0]); segY.add(e[1])
                if (reordered) segRtl.add(0)
            }
            ellipsisSegments.clear()
        }
        return Laid(widest, y, chars, segRun.toArray(), segStart.toArray(), segEnd.toArray(), segX.toArray(), segY.toArray(),
            paints.toTypedArray(), decoGeom.toArray(), decoColor.toArray(), decoStyle.toTypedArray(), chipGeom.toArray(),
            chipFill.toArray(), chipStroke.toArray(), lineGeom.toArray(), atomicGeom, markGeom.toArray(), markText.toTypedArray(), markPaint.toTypedArray(),
            decoOut.toArray(), decoWave.toArray(), decoUnit.toArray(), decoControl.toArray(), decoAnchor.toArray(), decoShadow.toTypedArray(), decoGaps.toTypedArray(), IntArray(n) { lineStart[it] }, want,
            chipPoly = if (chipPoly.any { it != null }) chipPoly.toTypedArray() else emptyArray(),
            clipTexts = clipFrags.map { (ci, rects) ->
                val c = chips[ci]
                // box-decoration-break: slice (Backgrounds 3 §5.4): the gradients over the fragments laid end to end
                val f = rects.toArray()
                var sw = 0f; var sh = 0f
                for (k in f.indices step 4) { sw += f[k + 2] - f[k]; sh = max(sh, f[k + 3] - f[k + 1]) }
                ClipText(c.start, c.end, f, (c.clip?.list ?: emptyList()).map { dev.nextnative.render.NNGradient.draw(it, sw, sh, c.matrix ?: dev.nextnative.style.NNColorMatrix.identity, density) }, c.clipColor)
            }.toTypedArray(),
            outlines = outlineRects.map { (ci, r) -> InlineOutline(r.toArray(), chips[ci].outlineWidth, chips[ci].outlineColor, chips[ci].outlineOffset, chipEffect[ci], chips[ci].outlineAuto,
                max(chips[ci].radius + chips[ci].outlineOffset, 3 * density)) }.toTypedArray(),
            segRtl = if (reordered) segRtl.toArray().let { r -> BooleanArray(r.size) { r[it] == 1 } } else null,
            boxRects = boxRects?.mapValues { it.value.toArray() } ?: emptyMap(),
            lineJustify = lineJustify.toArray(),
            chipOpen = chipOpen.toArray(), chipSides = chipSides.toTypedArray(),
            shadows = shadowRects.map { (ci, r) -> InlineShadows(r.toArray(), chips[ci], rtl) }.toTypedArray(),
            lineSeg = lineSeg, lineChip = lineChip, chipKey = chipKey.toArray(), chipShadow = chipShadow.toArray(), chipShadowFrag = chipShadowFrag.toArray(), chipClip = chipClip.toArray(), chipClipFrag = chipClipFrag.toArray(),
            chipOwner = chipOwner.toArray(),
            // (at the layout's indices, as chipOwner and InlineOutline.owner keep them)
            effects = Array(effects.size) { k -> effectUnion[k]?.let { NNInlineEffects.draw(effects[k], it, effectFirst[k] ?: it, density, document) } },
            decoOwner = decoOwner.toArray(), markOwner = markOwner.toArray(), density = density)
    }

    private var gapPath0: Path? = null // (made on first use: one text layout per text box; ios-heap-per-box)
    private val gapPath: Path get() = gapPath0 ?: Path().also { gapPath0 = it }
    private val gapBounds = RectF()

    /** The advance of the collapsible space after an empty box's characters from `end` (past its margin's pads) when it
     *  is not at the line's end (before `visible`), else 0 (Chip.beforeSpace). */
    private fun spaceAfter(end: Int, visible: Int, x: (Int) -> Float): Float {
        var j = end
        while (j < visible && text[j] == '\u00A0') j++
        return if (j < visible && text[j] == ' ') x(j + 1) - x(j) else 0f
    }

    /** Run `r`'s part of a line box holding its characters [s, e) (px above / below the baseline): with fallback
     *  candidates (Run.baseAbove), its own font's box grown by the metrics of the fonts those characters are drawn in. */
    private fun lineBoxOf(r: Run, s: Int, e: Int): Pair<Float, Float> {
        if (r.baseAbove.isNaN()) return Pair(r.above, r.below)
        if (e <= s || (s until e).none { text[it] >= '\u0590' }) return Pair(r.baseAbove, r.baseBelow)
        val fm = Paint.FontMetricsInt()
        r.paint.getFontMetricsInt(text, s, e - s, s, e - s, false, fm)
        // (NNInlineContent.lineBox under `line-height: normal`: half the line gap above the ascent, floored)
        val above = floor(fm.leading / 2f) - fm.ascent
        return Pair(max(r.baseAbove, above), max(r.baseBelow, -fm.ascent + fm.descent + fm.leading - above))
    }

    /** Where the glyphs of [s, e) (each grapheme drawn at `x(i)` on `baseline`) cross the band [top, bottom] (px), each
     *  crossing widened by `dilation` and overlapping ones merged, as x0, x1 pairs: Skia's glyph intercepts, which Blink
     *  clips underlines and overlines by (NNTextLayout.swift inkGaps). nn-core thread. */
    private fun inkGaps(paint: TextPaint, s: Int, e: Int, x: (Int) -> Float, baseline: Float, top: Float, bottom: Float, dilation: Float): FloatArray? {
        val hits = ArrayList<FloatArray>()
        // (the outline where the glyph is drawn: Minikin's half letter-spacing before it taken back, as [glyphX])
        val half = paint.letterSpacing * paint.textSize / 2
        var i = s
        while (i < e) {
            val n = Character.charCount(Character.codePointAt(text, i))
            gapPath.reset()
            paint.getTextPath(text, i, n, x(i) - half, baseline, gapPath)
            gapPath.computeBounds(gapBounds, true)
            if (gapBounds.bottom > top && gapBounds.top < bottom && gapBounds.width() > 0) {
                inkBand(gapPath.approximate(0.05f), top, bottom, dilation)?.let(hits::add)
            }
            i += n
        }
        if (hits.isEmpty()) return null
        hits.sortBy { it[0] }
        val out = FloatArrayList()
        for (h in hits) {
            if (out.size > 0 && h[0] <= out[out.size - 1]) out[out.size - 1] = max(out[out.size - 1], h[1])
            else { out.add(h[0]); out.add(h[1]) }
        }
        return out.toArray()
    }

    /** Whether a character takes an emphasis mark: not a separator, control, format character or punctuation (CSS Text
     *  Decoration 3 §3.1; NNTextMarks.takesMark). */
    private fun takesMark(cp: Int): Boolean = when (Character.getType(cp).toByte()) {
        Character.SPACE_SEPARATOR, Character.LINE_SEPARATOR, Character.PARAGRAPH_SEPARATOR, Character.CONTROL, Character.FORMAT,
        Character.CONNECTOR_PUNCTUATION, Character.DASH_PUNCTUATION, Character.START_PUNCTUATION, Character.END_PUNCTUATION,
        Character.INITIAL_QUOTE_PUNCTUATION, Character.FINAL_QUOTE_PUNCTUATION, Character.OTHER_PUNCTUATION -> false
        else -> true
    }

    private val ellipsisSegments = ArrayList<FloatArray>()

    private fun runAt(index: Int): Int {
        for ((i, r) in runs.withIndex()) if (index >= r.start && index < r.end) return i
        return runs.size - 1
    }

    /** The context's runs as (start, end, innermost inline element id (0: the block's own text), kind: 0 text,
     *  1 an atomic inline's placeholder, 2 inline padding): the pieces the accessibility tree makes of it (dom/NNAccessibility). */
    fun elementRuns(): List<IntArray> = baseRuns.map { intArrayOf(it.start, it.end, it.element, if (it.atomic != null) 1 else if (it.pad) 2 else 0) }

    /** The line pieces of the characters [start, end) of a layout: left, top, right, bottom in px (content box). */
    fun rects(laid: Laid, start: Int, end: Int): List<FloatArray> {
        val out = ArrayList<FloatArray>()
        val g = laid.lineGeom
        for (s in laid.segRun.indices) {
            val a = maxOf(start, laid.segStart[s])
            val b = minOf(end, laid.segEnd[s])
            if (a >= b) continue
            val paint = laid.paints[laid.segRun[s]]
            val rtl = laid.segRtl != null && laid.segRtl[s] // right to left: the characters before `a` are on its right
            val x0 = laid.segX[s] + if (rtl) paint.measureText(laid.text, b, laid.segEnd[s] - b) else paint.measureText(laid.text, laid.segStart[s], a - laid.segStart[s])
            val x1 = x0 + paint.measureText(laid.text, a, b - a)
            var top = laid.segY[s] - paint.textSize
            var bottom = laid.segY[s] + paint.textSize * 0.25f
            var li = 0
            while (li * 5 + 2 < g.size) {
                if (laid.segY[s] >= g[li * 5] && laid.segY[s] <= g[li * 5 + 2]) { top = g[li * 5]; bottom = g[li * 5 + 2]; break }
                li++
            }
            // one rect per line: segments of the same line merge
            val last = out.lastOrNull()
            if (last != null && last[1] == top && last[3] == bottom) { last[0] = minOf(last[0], x0); last[2] = maxOf(last[2], x1) }
            else out.add(floatArrayOf(x0, top, x1, bottom))
        }
        return out
    }

    /** Innermost inline element under a point (px in content-box coordinates) of a layout, 0 for none. */
    fun elementId(laid: Laid, x: Float, y: Float): Int {
        val g = laid.lineGeom
        var li = 0
        while (li * 5 < g.size) {
            if (y >= g[li * 5] - 4 && y < g[li * 5 + 2] + 4) break
            li++
        }
        if (li * 5 >= g.size) return 0
        var best = 0
        for (s in laid.segRun.indices) {
            if (laid.segY[s] < g[li * 5] || laid.segY[s] > g[li * 5 + 2]) continue
            // the layout's paint; the element of the runs now in use (a ::first-line swaps them: the same ranges and elements)
            if (laid.segStart[s] >= text.size) continue // an ellipsis
            val paint = laid.paints[laid.segRun[s]]
            val sx = laid.segX[s]
            val w = paint.measureText(laid.text, laid.segStart[s], laid.segEnd[s] - laid.segStart[s])
            if (x >= sx - 4 && x <= sx + w + 4) best = runs[runAt(laid.segStart[s])].element
        }
        return best
    }

    companion object {
        /** [blockMode] / [modeAt] values. */
        private const val MODE_NORMAL = 0
        private const val MODE_BREAK_ALL = 1
        private const val MODE_ANYWHERE = 2
        private const val MODE_KEEP_ALL = 3
        /** CJK ideographs, kana and CJK symbols (Blink's IsCJKIdeographOrSymbol, the BMP part; NNTextLayout.swift isCJK). */
        fun isCJK(c: Char): Boolean = c in '\u2E80'..'\u2FDF' || c in '\u3000'..'\u30FF' || c in '\u3190'..'\u9FFF' ||
            c in '\uF900'..'\uFAFF' || c in '\uFF00'..'\uFF60' || c in '\uD840'..'\uD87F'

        private const val ELLIPSIS = "…"
        private const val WORD_ENDS = " \n\u2028\t\u200B" // space, line feed, line separator, tab, zero-width space

        fun pack(w: Float, h: Float): Long =
            (java.lang.Float.floatToRawIntBits(w).toLong() shl 32) or (java.lang.Float.floatToRawIntBits(h).toLong() and 0xffffffffL)

        fun unpack(v: Long): Pair<Float, Float> =
            Pair(java.lang.Float.intBitsToFloat((v ushr 32).toInt()), java.lang.Float.intBitsToFloat(v.toInt()))
    }
}

/** Growable primitive lists (no boxing on the layout path). */
internal class IntArrayList {
    private var a = IntArray(16)
    var size = 0
        private set
    fun add(v: Int) { if (size == a.size) a = a.copyOf(size * 2); a[size++] = v }
    fun toArray(): IntArray = a.copyOf(size)
}

internal class FloatArrayList {
    private var a = FloatArray(16)
    var size = 0
        private set
    fun add(v: Float) { if (size == a.size) a = a.copyOf(size * 2); a[size++] = v }
    operator fun get(i: Int): Float = a[i]
    operator fun set(i: Int, v: Float) { a[i] = v }
    fun toArray(): FloatArray = a.copyOf(size)
}

/** `background-clip: text`'s glyph paint (Laid.drawGlyphMask), shared: main thread only. */
private val glyphMaskPaint by lazy { TextPaint() }

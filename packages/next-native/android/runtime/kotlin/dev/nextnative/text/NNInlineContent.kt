// Builds the text of an inline formatting context, the port of ios/Runtime/DOM/NNInlineContent.swift: a run of text
// nodes and inline elements (span, a, code, strong, em…) flattened into one character array with style runs
// (ios.md §2.3, styles.md §6 "Text runs"). White space collapses as CSS `white-space: normal` does.
//
// Inline-box padding (and margins) is laid out as a U+00A0 run whose word spacing makes it exactly that wide (iOS kerns
// the boundary character rules out replacement runs, which cost 5× per paragraph). A
// no-break space never adds a break opportunity, so the box keeps its padding at a line's start or end.

package dev.nextnative.text

import android.text.TextPaint
import dev.nextnative.dom.NNElement
import dev.nextnative.render.NNColors
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNEnvLength
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max

/** An inline element split around the blocks it wraps (NNDocument.splitPieces), decided in a flush (`generation`):
 *  `pieces` its place among its parent's children (null: not split), `parts` the children of each inline part and
 *  `nested` the split inlines in each part with their part there. iOS's twin (NNInlineContent.swift). */
class NNSplitInline(@JvmField val generation: Int, @JvmField val pieces: List<NNElement>?, @JvmField val parts: List<List<NNElement>>,
                    @JvmField val nested: List<List<Pair<NNElement, Int>>>)

class NNInlineContent(private val block: NNComputedStyle, private val fonts: NNFonts,
                       /** Which elements are atomic inlines (NNDocument.isAtomicInline): placeholders, laid out as boxes. */
                       private val isAtomic: (NNElement) -> Boolean = { false },
                       /** Whether the context starts the block's first formatted line (text-indent applies). */
                       private val startsBlock: Boolean = true,
                       /** The block's element: its ancestors' text decorations reach its text ([propagated]). */
                       element: NNElement? = null) {
    /** What inline elements pass on to their content: text decorations (in the decorating element's color and
     *  style), and the opacity of inline boxes inside another's layer. */
    /** [declaresFirstLine]: the ::first-line properties the inline elements around the text declare
     *  (NNComputedStyle.declaresFirstLine; NNInlineContent.swift Decorations). */
    class Decorations(val underline: NNTextDecoration? = null, val strike: NNTextDecoration? = null, val alpha: Float = 1f,
                      val overline: NNTextDecoration? = null, val declaresFirstLine: Long = 0L, val fontScale: Double? = 1.0,
                      /** How far the text's baseline is raised (px): the inline elements' vertical-align, which the line box
                       *  makes room for, and their `position: relative` offsets, painted only ([raise]). */
                      val shift: Float = 0f, val lift: Float = 0f,
                      /** Their horizontal `position: relative` offsets (px, right: positive): an inline box's containing
                       *  block moves with them (addInlineBox). */
                      val liftX: Float = 0f,
                      /** The opacity of the inline boxes around that paint as a layer of their own (NNInlineEffects: the
                       *  group's opacity is the layer's, not in the text's colours); atomic inlines still take it. */
                      val layered: Float = 1f,
                      /** Inside an inline box that paints as a layer (an effect inside it is drawn in that layer). */
                      val inEffect: Boolean = false) {
        fun with(underline: NNTextDecoration? = this.underline, strike: NNTextDecoration? = this.strike, alpha: Float = this.alpha,
                 overline: NNTextDecoration? = this.overline, declaresFirstLine: Long = this.declaresFirstLine,
                 fontScale: Double? = this.fontScale, shift: Float = this.shift, lift: Float = this.lift, liftX: Float = this.liftX,
                 layered: Float = this.layered, inEffect: Boolean = this.inEffect) =
            Decorations(underline, strike, alpha, overline, declaresFirstLine, fontScale, shift, lift, liftX, layered, inEffect)
    }

    /** The outermost no-wrap inline element around (or at) an inline element, by their ids (NNTextLayout.noWrapAt). */
    private val noWrapRoots = HashMap<Int, Int>()
    private fun noWrap(s: NNComputedStyle): Boolean =
        s[NNProp.whiteSpace].keyword.let { it == "nowrap" || it == "pre" } || s[NNProp.textWrapMode].keyword == "nowrap"
    private val density = fonts.density
    // Record the actual flattened range only for the leaf being edited. Searching for
    // its old value is ambiguous when a label and a counter have the same digits.
    internal var editedLeaf: NNElement? = null
    internal var editOffset = -1
    private val out = StringBuilder()
    private val runs = ArrayList<NNTextLayout.Run>()
    private val chips = ArrayList<NNTextLayout.Chip>()
    private val marks = ArrayList<NNTextLayout.Mark>()
    private val preserveWhitespace: Boolean
    /** The block's last space is removed (normal, nowrap, pre-line: collapsible spaces; [finish]). */
    private val collapsesEnd: Boolean
    /** white-space: break-spaces (the block's; a text's own by its run's style, NNTextLayout.breakSpacesAt). */
    private val breakSpaces: Boolean
    /** Every text's own white-space is pre-wrap: its spaces at a soft wrap hang (NNTextLayout.hangingPainted); pre-line's and
     *  normal's are removed there (CSS Text 3 §4.1.3), break-spaces' wrap. */
    private var hangs: Boolean
    /** The lines wrap: the block's white-space, or some text's own in a block that does not (a `white-space: normal` span
     *  in a `pre` block, CSS Text 3 §5.1: wrapping is per inline; [appendText]): the block's own text then keeps its
     *  line whole where it does not wrap (NNTextLayout.noWrapAt). The Swift twin: NNInlineContent.wrapInside. */
    private var wraps: Boolean
    private val ellipsizes: Boolean
    private var maxLines: Int
    private val align: Int
    private val strutAbove: Float
    private val strutBelow: Float
    private val blockDecorations: Decorations
    /** Whether the last emitted character is a collapsible space (or nothing was emitted yet: line start). */
    private var atSpace = true
    /** The atomic inlines met, in order (the text box's items), and their placeholders; the opacity of the inline elements
     *  around each (CSS: an inline box's opacity applies to all its content, NNBox.inlineAlpha). */
    val atomicElements = ArrayList<NNElement>()
    /** Floats met in the text (NNDocument.isRunFloat) and where (the length of the text before each): they are not part
     *  of the text; the container places them on their lines (dom/NNFloats). iOS's twin. */
    val floatElements = ArrayList<Pair<NNElement, Int>>()
    /** The opacity of the inline elements around each float (CSS Color 4 §15.1: an inline box's opacity reaches its
     *  floats too: WPT css-color/inline-opacity-float-child). */
    val floatAlphas = ArrayList<Float>()
    var isFloat: (NNElement) -> Boolean = { false }
    /** Absolute boxes met in the text (NNDocument.isRunAbsolute) and where: out of the text and its lines, the
     *  container's items, at their static positions on those lines (NNBox.staticPoint). iOS's twin. */
    val absoluteElements = ArrayList<Pair<NNElement, Int>>()
    var isAbsolute: (NNElement) -> Boolean = { false }
    /** The positioned inline elements that hold absolute boxes met in the text: their containing blocks
     *  (NNTextLayout.containingBlock). */
    private val inlineBoxes = ArrayList<NNTextLayout.InlineBox>()
    /** The inline boxes painted as layers of their own (NNInlineEffects.kt), outermost only. */
    private val effects = ArrayList<NNTextLayout.Effect>()
    val atomicAlphas = ArrayList<Float>()
    private val atomics = ArrayList<NNTextLayout.Atomic>()
    /** Inline elements that kept a box from when they were not inline-level (their content is this text's now): the
     *  document drops them. */
    val staleBoxes = ArrayList<NNElement>()
    private val paintCache = HashMap<String, TextPaint>()
    /** The content language (HTML `lang`, the nearest element's): the run paints' text locale, so Minikin takes fallback
     *  fonts for it (a Japanese face for CJK text in `lang=ja`, as Chrome; CSS Fonts 4 §5.4). The Swift twin sets
     *  CoreText's language attribute. */
    private var lang: String? = language(element)

    init {
        val justify = block[NNProp.textJustify].keyword ?: "auto"
        align = when (block.textAlignSide) {
            "center" -> 1
            "right" -> 2
            // text-justify: none: no opportunities, a justified line is start-aligned (CSS Text 3 §6.4)
            "justify" -> if (justify == "none") (if (block.isRTL) 2 else 0) else 3
            else -> 0
        }
        val whiteSpace = block[NNProp.whiteSpace].keyword ?: "normal"
        preserveWhitespace = whiteSpace.startsWith("pre") || whiteSpace == "break-spaces"
        breakSpaces = whiteSpace == "break-spaces"
        collapsesEnd = !preserveWhitespace || whiteSpace == "pre-line"
        hangs = whiteSpace == "pre-wrap"
        wraps = whiteSpace != "nowrap" && whiteSpace != "pre" && block[NNProp.textWrapMode].keyword != "nowrap"
        // text-overflow: ellipsis (CSS Overflow 3 §3.1) in a block whose overflow is not visible (the Swift twin's): on
        // lines that do not wrap, and on wrapped lines that still overflow (one unbreakable word: WPT line-clamp-auto-010;
        // the Swift twin's Lines.wrapEllipsis)
        ellipsizes = block[NNProp.textOverflow].keyword == "ellipsis" &&
            (block[NNProp.overflowX].keyword != "visible" || block[NNProp.overflowY].keyword != "visible")
        maxLines = block.lineClamp
        val strut = lineBox(fonts.metrics(fonts.paint(block)), block.lineHeightPx)
        strutAbove = strut.first
        strutBelow = strut.second
        blockDecorations = decorations(block, propagated(element))
    }


    /** px above and below the baseline of an inline box with this font and CSS line height (null = normal): rounded
     *  ascent/descent plus half the leading, floored above (Blink). */
    private fun lineBox(m: NNFonts.Metrics, lineHeight: Double?): Pair<Float, Float> {
        val height = if (lineHeight != null) (lineHeight * density).toFloat() else m.ascent + m.descent + m.leading
        val above = floor((height - m.ascent - m.descent) / 2) + m.ascent
        return Pair(above, height - above)
    }

    /** vertical-align of an inline element's text (CSS 2.1 §10.8.1): its baseline raised by sub, super, a length or a
     *  percentage (px, on top of its ancestors'), its line box's middle at half the parent's x-height above the baseline,
     *  its top at the parent's ascent (text-top), its bottom at the parent's descent (text-bottom), its line box at the
     *  strut's top or bottom (the Swift twin's baselineShift), and its `position: relative` offset (Tailwind's preflight
     *  raises `sup` by `top: -0.25em`), painted only (NNInlineContent.swift relativeOffset). */
    private fun raise(node: NNElement, s: NNComputedStyle, d: Decorations): Decorations {
        val parent = node.parent?.style ?: return d
        var out = d
        if (s[NNProp.position].keyword == "relative") {
            val top = s[NNProp.top].number
            val lift = if (top != null) -top else s[NNProp.bottom].number ?: 0.0
            if (lift != 0.0) out = out.with(lift = out.lift + (lift * density).toFloat())
            val liftX = s[NNProp.left].number ?: s[NNProp.right].number?.let { -it } ?: 0.0
            if (liftX != 0.0) out = out.with(liftX = out.liftX + (liftX * density).toFloat())
        }
        if (s[NNProp.verticalAlign].keyword == "baseline") return out
        val (kind, value) = verticalAlign(s, parent, fonts)
        if (kind == dev.nextnative.dom.NNIntrinsic.ALIGN_RAISE) return if (value != 0f) out.with(shift = out.shift + value * density) else out
        // the others from the element's own line box (px above and below its baseline), as the Swift twin
        val (above, below) = lineBox(fonts.metrics(fonts.paint(s)), s.lineHeightPx)
        val shift = when (kind) {
            dev.nextnative.dom.NNIntrinsic.ALIGN_MIDDLE -> value * density / 2 - (above - below) / 2
            dev.nextnative.dom.NNIntrinsic.ALIGN_TEXT_TOP -> value * density - above
            dev.nextnative.dom.NNIntrinsic.ALIGN_TEXT_BOTTOM -> below - value * density
            dev.nextnative.dom.NNIntrinsic.ALIGN_TOP -> strutAbove - above
            dev.nextnative.dom.NNIntrinsic.ALIGN_BOTTOM -> below - strutBelow
            else -> 0f
        }
        return if (shift != 0f) out.with(shift = out.shift + shift) else out
    }

    /** text-align-last (CSS Text 3 §6.3) as NNTextLayout's alignLast: -1 auto (text-align, start for justify), else a
     *  side (start/end by the direction; match-parent as auto). The Swift twin: NNInlineContent.lastLine. */
    private fun lastLine(): Int {
        val rtl = block.isRTL
        return when (block[NNProp.textAlignLast].keyword ?: "auto") {
            "left" -> 0
            "center" -> 1
            "right" -> 2
            "justify" -> if ((block[NNProp.textJustify].keyword ?: "auto") == "none") -1 else 3
            "start" -> if (rtl) 2 else 0
            "end" -> if (rtl) 0 else 2
            else -> -1
        }
    }

    /** The text decorations the block's ancestors propagate to it (CSS Text Decoration 3 §2.1: a decorating box's lines
     *  reach all its in-flow children, not out-of-flow or floating boxes, nor the content of atomic inline boxes),
     *  outermost first. The Swift twin: NNInlineContent.propagated. */
    private fun propagated(element: NNElement?): Decorations {
        val chain = ArrayList<NNComputedStyle>()
        var e = element
        while (e != null) {
            val s = e.style ?: break
            if ((s[NNProp.float].keyword ?: "none") != "none" || s.display.startsWith("inline-")) break
            val pos = s[NNProp.position].keyword
            if (pos == "absolute" || pos == "fixed") break
            val p = e.styleParentElement ?: break
            val ps = p.style ?: break
            // a display: contents ancestor generates no box: its own lines reach nothing (its ancestors' still do)
            if (ps.display != "contents" && (ps[NNProp.textDecorationLine].keyword ?: "none") != "none") chain.add(ps)
            e = p
        }
        var d = Decorations()
        for (i in chain.indices.reversed()) d = decorations(chain[i], d)
        return d
    }

    /** Decorations an element passes on: its own text-decoration lines added to the inherited ones. */
    /** `from`: an inline box's first character (its wavy lines' phase, NNTextDecoration.from). */
    private fun decorations(s: NNComputedStyle, inherited: Decorations, from: Int = -1): Decorations {
        val line = s[NNProp.textDecorationLine].keyword ?: "none"
        if (line == "none") return inherited
        // a currentcolor decoration is drawn in the text's fill color (-webkit-text-fill-color), as Blink's
        // DecorationColorIncludingFallback
        // (the resolver computed currentcolor to `color`: currentColorValue tells)
        val fill = s[NNProp.textFillColor].color ?: s.color
        val color = s.colorMatrix.apply(if (s.currentColorValue(NNProp.textDecorationColor) != null) fill else s[NNProp.textDecorationColor].color ?: fill)
        val d = NNTextDecoration(NNColors.argb(color), s[NNProp.textDecorationStyle].keyword ?: "solid",
            s[NNProp.textDecorationThickness].number?.let { (it * density).toFloat() } ?: Float.NaN,
            s[NNProp.textUnderlineOffset].number?.let { (it * density).toFloat() } ?: Float.NaN, shift = inherited.shift + inherited.lift,
            fontSize = (s.fontSize * density).toFloat(), from = from, position = s[NNProp.textUnderlinePosition].keyword ?: "auto",
            fromFont = s[NNProp.textDecorationThickness].keyword == "from-font")
        return inherited.with(
            underline = if (line.contains("underline")) d else inherited.underline,
            strike = if (line.contains("line-through")) d else inherited.strike,
            overline = if (line.contains("overline")) d else inherited.overline,
        )
    }

    /** One inline part of a split inline (NNSplitInline) in this text: its children here, and whether it is the
     *  element's first part (its start padding, border and margin) and its last (its end's). */
    class Part(@JvmField val kids: List<NNElement>, @JvmField val first: Boolean, @JvmField val last: Boolean)
    /** The split inlines' parts in this text (NNDocument.noteParts). */
    var parts: Map<NNElement, Part> = emptyMap()

    fun append(node: NNElement, inherited: Decorations? = null, owner: Int = 0) {
        val decorations = inherited ?: blockDecorations
        if (node.isText) {
            val s = node.parent?.style ?: return
            // the display: contents elements around it have no box (the walk skips them) but are its parents in the
            // cascade: what they declare is not left to ::first-line (CSS Display 3 §2.5, Pseudo 4 §2.2.1)
            var mask = decorations.declaresFirstLine
            var scale = decorations.fontScale
            var p = node.parent
            while (p != null) {
                val es = p.style ?: break
                if (es.display != "contents") break
                mask = mask or es.declaresFirstLine
                scale = scale?.let { f -> es.fontScale?.let { f * it } }
                p = p.parent
            }
            // a floated ::first-letter took the text's start (NNDocument.placeFloatedLetter)
            val raw = node.text ?: ""
            if (node === editedLeaf && node.letterSkip == 0 && firstLetter == null && firstLine == null &&
                raw.all { it in '0'..'9' || it in ".,+-%" } &&
                fonts.segments("0123456789.,+-%", s, lang) == null) editOffset = out.length
            appendText(if (node.letterSkip > 0) raw.substring(minOf(node.letterSkip, raw.length)) else raw, s, if (mask == decorations.declaresFirstLine && scale == decorations.fontScale) decorations
                else decorations.with(declaresFirstLine = mask, fontScale = scale), owner)
            return
        }
        val s = node.style ?: return
        if (s.display == "none" || node.isHidden) return
        if (isFloat(node)) { floatElements.add(node to out.length); floatAlphas.add(decorations.alpha * decorations.layered); return }
        if (isAbsolute(node)) { absoluteElements.add(node to out.length); return }
        if (isAtomic(node)) { appendAtomic(node, decorations, owner); return }
        if (node.box != null) staleBoxes.add(node)
        (noWrapRoots[owner] ?: if (noWrap(s)) node.id else null)?.let { noWrapRoots[node.id] = it }
        if (node.tag == "br") {
            addRun(" ", s, decorations, owner)
            atSpace = true
            // `clear` on a `<br>` (HTML's br[clear], `br { clear: both }`): the next line clears the floats
            // (NNTextLayout.cleared; the logical values by the block's direction; iOS's twin)
            val rtl = block.isRTL
            val sides = when (s[NNProp.clear].keyword) {
                "left" -> 1; "right" -> 2; "both" -> 3
                "inline-start" -> if (rtl) 2 else 1; "inline-end" -> if (rtl) 1 else 2
                else -> 0
            }
            if (sides != 0) clears[out.length - 1] = sides
            return
        }
        // a line break opportunity (zero-width space), not collapsible white space; one inside a no-wrap inline too (Chrome
        // breaks at a <wbr> there): its run wraps, so NNTextLayout.noWrapAt keeps the break after it, while a literal
        // U+200B of the inline's own text is no opportunity
        if (node.tag == "wbr") { addRun("\u200B", wrapping(s), decorations, owner); return }
        // display: contents (CSS Display 3 §2.5): no box of its own, so no padding, border, margin, background, opacity,
        // decoration lines or shift; its children are the line's content (WPT display-contents-inline-001; the Swift twin's)
        if (s.display == "contents") {
            val outerLang = lang
            node.styleAttribute("lang")?.let { lang = it.ifEmpty { null } }
            for (child in parts[node]?.kids ?: node.flowChildren) append(child, decorations, node.id)
            lang = outerLang
            return
        }
        var deco = decorations(s, raise(node, s, decorations), out.length)
        // an inline box's opacity applies to its content as a group (CSS Color 4 §15.1): the box's own layer when it is
        // not inside another one's (NNInlineEffects), else its content's colours
        val opacity = (s[NNProp.opacity].number ?: 1.0).toFloat()
        val layer = opacity < 1f && !deco.inEffect
        deco = deco.with(alpha = if (layer) deco.alpha else deco.alpha * opacity, layered = if (layer) deco.layered * opacity else deco.layered,
            inEffect = deco.inEffect || NNInlineEffects.applies(s),
            declaresFirstLine = deco.declaresFirstLine or s.declaresFirstLine, fontScale = deco.fontScale?.let { f -> s.fontScale?.let { f * it } })

        fun px(p: NNProp) = ((s[p].number ?: 0.0) * density).toFloat()
        // a split inline's part (NNDocument.splitPieces): its start edge on its first part only, its end on its last
        val part = if (parts.isEmpty()) null else parts[node]
        val first = part?.first ?: true
        val last = part?.last ?: true
        val chipLeft = if (first) px(NNProp.paddingLeft) + px(NNProp.borderLeftWidth) else 0f
        val chipRight = if (last) px(NNProp.paddingRight) + px(NNProp.borderRightWidth) else 0f
        val marginLeft = if (first) px(NNProp.marginLeft) else 0f
        val marginRight = if (last) px(NNProp.marginRight) else 0f
        // a negative margin pulls what follows back (the starter blog's heading anchor, `-ml-6`: hung into the margin)
        val atSpaceBefore = atSpace
        // an empty box after collapsible white space stays on the line of the content before it, the space trimmed there
        // when the line breaks after the box (Chrome 157: `XXXX <span class="px-2"></span> XXXX` wraps as `XXXX▯` /
        // `XXXX`): its room goes before the space, its paint after it while the space is not at the line's end
        // (Chip.beforeSpace; the Swift twin's append)
        val spaceRun = runs.lastOrNull()?.takeIf { r ->
            part == null && node.flowChildren.isEmpty() && node.tag != "q" && !s.listItem && node.pseudoBefore == null && node.pseudoAfter == null &&
                NNBidi.controls(s) == null && (chipLeft != 0f || chipRight != 0f || marginLeft != 0f || marginRight != 0f) &&
                atSpace && out.isNotEmpty() && out[out.length - 1] == ' ' && r.end == out.length && !r.pad
        }
        if (spaceRun != null) truncate(out.length - 1)
        if (marginLeft != 0f) addPad(marginLeft, s, node.id)
        val chipStart = out.length
        if (chipLeft > 0) addPad(chipLeft, s, node.id)
        // `unicode-bidi` (dir, <bdi>, <bdo>): the content between the bidi controls it stands for (NNBidi.controls)
        val controls = NNBidi.controls(s)
        if (controls != null) addRun(controls.first, s, deco, node.id)
        val contentStart = out.length
        val quotes = if (node.tag == "q") NNQuotes.marks(s, node.quoteDepth ?: quoteDepth) else null
        // the marks are the UA's q::before / q::after: generated content of the page's own replaces them
        if (quotes != null) { if (node.pseudoBefore == null && first) { addRun(quotes.first, s, deco, node.id); textEnds.add(out.length); atSpace = false }; quoteDepth++ }
        // an inline list item: its marker starts its content (inside, as outside is for an inline box: CSS Lists 3 §3.3)
        if (s.listItem && first) inlineMarker?.invoke(node)?.let { (marker, ms) -> if (!marker.image) appendMarker(marker, ms, startsText = !hasText()) }
        val outerLang = lang
        node.styleAttribute("lang")?.let { lang = it.ifEmpty { null } }
        val absolutesBefore = absoluteElements.size
        // its chip goes before its descendants' (tree order: CSS 2.1 Appendix E paints a box's background before its content)
        val chipSlot = chips.size
        val kids = part?.kids ?: node.flowChildren
        // (its content starts with collapsible white space: NNTextLayout.InlineBox.glue)
        val glue = kids.firstOrNull()?.let { k -> k.isText && k.text?.firstOrNull().let { it == ' ' || it == '\n' || it == '\t' } } == true &&
            (s[NNProp.whiteSpace].keyword ?: "normal") in setOf("normal", "nowrap")
        if (node.tag == "ruby") appendRuby(node, deco) else for (child in kids) append(child, deco, node.id)
        lang = outerLang
        if (quotes != null) { quoteDepth--; if (node.pseudoAfter == null && last) { addRun(quotes.second, s, deco, node.id); textEnds.add(out.length); atSpace = false } }
        // (a split inline's every part: its containing block spans them, NNBox.layoutInInline)
        val holdsAbsolutes = (absoluteElements.size > absolutesBefore || part != null) && s.display == "inline" && isPositioned(s)
        // an inline box (or a split one's part) with nothing in it but its padding, border or margin on its side(s): they
        // take their room, its background and border are painted around its empty content area, and it holds a line box
        // (CSS 2.1 §9.4.2; Chrome 157); top / bottom ones make none (Blink: its fragments there are empty)
        val emptyBox = part == null && out.length == contentStart
        if (out.length == contentStart && (chipLeft != 0f || chipRight != 0f || marginLeft != 0f || marginRight != 0f)) {
            addRun("\u2060", s, deco, node.id)
            if (part != null) atSpace = false
        }
        if (out.length == contentStart) { // nothing inside: no box (an empty span takes no room here)
            truncate(chipStart.coerceAtMost(out.length))
            if (holdsAbsolutes) addInlineBox(node, s, out.length, out.length, deco, glue)
            return
        }
        if (controls != null) addRun(controls.second, s, deco, node.id)
        if (chipRight > 0) addPad(chipRight, s, node.id, closes = true)
        val chipEnd = out.length
        if (holdsAbsolutes) addInlineBox(node, s, chipStart, chipEnd, deco, glue)
        if (marginRight != 0f) addPad(marginRight, s, node.id, closes = true)
        // (white space around an empty box still collapses across it, as in Blink: `X <span class="px-2"></span> X` has one)
        if (emptyBox) atSpace = atSpaceBefore
        if (spaceRun != null) { out.append(' '); runs.add(spaceRun.slice(out.length - 1, out.length)); atSpace = true }

        val matrix = s.colorMatrix
        var background = s[NNProp.backgroundColor].color?.let { matrix.apply(it) }?.takeIf { it.a > 0 }
        // each side's width, style and color: one ring when alike and solid (`borderWidth`), else per side (Chip.sides;
        // NNInlineContent.swift)
        val styles = NNProp.borderStyles.map { s[it].keyword ?: "none" }.toTypedArray()
        val widths = floatArrayOf(px(NNProp.borderTopWidth), px(NNProp.borderRightWidth), px(NNProp.borderBottomWidth), px(NNProp.borderLeftWidth))
        for (k in 0 until 4) if (styles[k] == "none" || styles[k] == "hidden") widths[k] = 0f
        val sideColors = listOf(NNProp.borderTopColor, NNProp.borderRightColor, NNProp.borderBottomColor, NNProp.borderLeftColor).map { s[it].color }
        val ring = widths.toSet().size == 1 && styles.toSet().size == 1 && styles[0] == "solid" && sideColors.toSet().size == 1
        val border = widths[0]
        // background-clip: text on an inline box (Backgrounds 4 §2.1): its color and top gradient layer show through its
        // own glyphs only (NNTextLayout.Laid.drawClipText)
        val clipsText = s[NNProp.backgroundClip].list?.contains(NNStyleValue.Keyword("text")) == true
        // (all its gradient layers, bottom first: a shimmer over a base)
        val layers = if (!clipsText) emptyList() else (s[NNProp.backgroundImage].list ?: emptyList()).filter { it is NNStyleValue.Obj && it.members["type"]?.keyword != "url" }
        val gradient = if (layers.isEmpty()) null else NNStyleValue.Lst(layers)
        val clipColor = if (clipsText) background?.let { NNColors.argb(it) } ?: 0 else 0
        if (clipsText) background = null
        // an outline (CSS UI 4 §5): around the union of the inline box's line fragments
        val outlineAuto = s[NNProp.outlineStyle].keyword == "auto" // Chrome's focus ring: 2 px (NNPaint's)
        val outline = if (s[NNProp.outlineStyle].keyword.let { it != null && it != "none" }) (if (outlineAuto) 2 * density else px(NNProp.outlineWidth)) else 0f
        val outlineColor = if (outline > 0) s[NNProp.outlineColor].color?.let { matrix.apply(it) }?.takeIf { it.a > 0 }?.let { NNColors.argb(it) } ?: 0 else 0
        // outer box-shadows (inset ones are not drawn on inline boxes)
        val shadows = (s[NNProp.boxShadow].list ?: emptyList()).mapNotNull { v ->
            val o = (v as? NNStyleValue.Obj)?.members ?: return@mapNotNull null
            if (o["inset"] != null) return@mapNotNull null
            val c = o["color"]?.color?.let { matrix.apply(it) }?.takeIf { it.a > 0 } ?: return@mapNotNull null
            fun n(k: String) = ((o[k]?.number ?: 0.0) * density).toFloat()
            NNTextLayout.BoxShadow(n("x"), n("y"), n("blur"), n("spread"), NNColors.argb(c))
        }
        // a hidden inline box paints nothing of its own (CSS 2.1 §11.2; its glyphs are clear: runPaint), also inside a shown
        // paragraph; a visible one inside a hidden paragraph paints (NNPaint.showsRuns). NNInlineContent.swift
        val hidden = s[NNProp.visibility].keyword == "hidden" || s[NNProp.visibility].keyword == "collapse"
        if (!hidden && (background != null || widths.any { it > 0f } || gradient != null || clipColor != 0 || outlineColor != 0 || shadows.isNotEmpty())) {
            val m = fonts.metrics(fonts.paint(s))
            chips.add(chipSlot, NNTextLayout.Chip(chipStart, chipEnd, background?.let { NNColors.argb(it) } ?: 0,
                s[NNProp.borderTopColor].color?.let { NNColors.argb(matrix.apply(it)) } ?: 0, if (ring) border else 0f, px(NNProp.borderTopLeftRadius),
                px(NNProp.paddingTop) + widths[0], px(NNProp.paddingBottom) + widths[2], m.rawAscent, m.rawDescent, clip = gradient, clipColor = clipColor,
                matrix = matrix, outlineWidth = if (outlineColor != 0) outline else 0f, outlineColor = outlineColor, outlineOffset = px(NNProp.outlineOffset),
                clone = s[NNProp.boxDecorationBreak].keyword == "clone", shadows = shadows.toTypedArray(), outlineAuto = outlineAuto, shiftX = deco.liftX,
                openStart = !first, openEnd = !last, liftY = deco.lift, beforeSpace = spaceRun != null,
                sides = if (!ring && widths.any { it > 0f }) NNTextLayout.Sides(widths, styles, IntArray(4) { k -> sideColors[k]?.let { NNColors.argb(matrix.apply(it)) } ?: 0 }) else null))
        }
        // clip-path, mask, a filter beyond colour functions, mix-blend-mode: a layer of its own over its fragments (an
        // effect inside it paints in its layer; NNInlineEffects.kt)
        if (NNInlineEffects.applies(s)) {
            val m = fonts.metrics(fonts.paint(s))
            effects.removeAll { it.chip.start >= chipStart && it.chip.end <= chipEnd }
            effects.add(NNTextLayout.Effect(NNTextLayout.Chip(chipStart, chipEnd, 0, 0, 0f, 0f, px(NNProp.paddingTop) + widths[0],
                px(NNProp.paddingBottom) + widths[2], m.rawAscent, m.rawDescent), s))
        }
    }

    /** A positioned inline box holding absolute boxes (CSS 2.1 §10.1): its characters [start, end) (with its padding;
     *  empty: where it is), its vertical padding and border, its font's ascent and descent (its content area) and its
     *  and its inline ancestors' `position: relative` offsets (dx: Decorations.liftX) and vertical-align raise (its
     *  fragments are on the line's baseline; dy: Decorations.shift + lift). iOS's twin. */
    private fun addInlineBox(node: NNElement, s: NNComputedStyle, start: Int, end: Int, d: Decorations, glue: Boolean = false) {
        fun px(p: NNProp) = ((s[p].number ?: 0.0) * density).toFloat()
        val m = fonts.metrics(fonts.paint(s))
        val chip = NNTextLayout.Chip(start, end, 0, 0, 0f, 0f, px(NNProp.paddingTop) + px(NNProp.borderTopWidth),
            px(NNProp.paddingBottom) + px(NNProp.borderBottomWidth), m.rawAscent, m.rawDescent)
        inlineBoxes.add(NNTextLayout.InlineBox(node.id, chip,
            floatArrayOf(px(NNProp.borderLeftWidth), px(NNProp.borderTopWidth), px(NNProp.borderRightWidth), px(NNProp.borderBottomWidth)), d.liftX, -(d.shift + d.lift), glue))
    }

    /** An outside list marker's ascent on this first line (NNTextLayout.markerAbove), px. */
    private var markerAbove = 0f

    /** An `outside` list marker with style `style` on this first line: the line is at least as tall above its baseline
     *  as the marker's font and line-height. */
    fun reserveOutsideMarker(style: NNComputedStyle) {
        markerAbove = lineBox(fonts.metrics(fonts.paint(style)), style.lineHeightPx).first
        outsideMarker = style
    }
    /** An outside image marker `height` px tall (device px), its bottom on the baseline. */
    fun reserveOutsideMarker(height: Float) { markerAbove = maxOf(markerAbove, height) }
    /** The outside marker's style (`reserveOutsideMarker`) and whether the context is the item's whole content: an item
     *  with no line of its own still gets one for its marker (Blink's list item without line boxes is as tall as its
     *  marker's line box). */
    private var outsideMarker: NNComputedStyle? = null
    var keepsMarkerLine = false

    /** `s` with its white space wrapping (`nowrap` -> `normal`, `pre` -> `pre-wrap`): its run's breaks are kept in a
     *  wrapping block (NNTextLayout.noWrapAt reads the run's style). */
    private fun wrapping(s: NNComputedStyle): NNComputedStyle {
        val ws = s[NNProp.whiteSpace].keyword
        if (ws != "pre" && ws != "nowrap" && s[NNProp.textWrapMode].keyword != "nowrap") return s
        return s.copy().also {
            it[NNProp.whiteSpace] = NNStyleValue.Keyword(if (ws == "nowrap") "normal" else "pre-wrap")
            it[NNProp.textWrapMode] = NNStyleValue.Keyword("wrap")
        }
    }

    /** An `inside` list marker at the start of the context (dom/NNListMarker): the marker's text in its own style (white
     *  space kept: `::marker` is `pre`), or its shape drawn as an inline box (a chip) followed by 1em, as Chrome paints
     *  symbols (NNInlineContent.swift appendMarker). */
    private fun sameWrap(a: NNComputedStyle?, b: NNComputedStyle): Boolean = a == null ||
        a[NNProp.whiteSpace].keyword == b[NNProp.whiteSpace].keyword && a[NNProp.textWrapMode].keyword == b[NNProp.textWrapMode].keyword

    /** `startsText`: nothing but white space before it (the first letter is after it). */
    internal fun appendMarker(content: dev.nextnative.dom.NNListMarker.Content, style: NNComputedStyle, startsText: Boolean = true) {
        val shape = content.shape
        if (shape == null) {
            var text = dev.nextnative.dom.NNListMarker.collapsed(content.text)
            if (atSpace && text.startsWith(" ")) text = text.substring(1)
            // the ::marker's own word-break / line-break: a zero-width space at each opportunity of its text (iOS's twin)
            val breaks = markerBreaks(text, style)
            val broken = if (breaks.isEmpty()) text else buildString {
                var from = 0
                for (b in breaks) { append(text, from, b); append('\u200B'); from = b }
                append(text, from, text.length)
            }
            // its text wraps at its opportunities (its own word-break / line-break / overflow-wrap ones above, after its
            // trailing space: `123.` then `a` in a narrow item), as Chrome and iOS's TextKit: the UA's `::marker {
            // white-space: pre }` keeps its spaces, not its line whole (NNTextLayout.noWrapAt reads the run's style)
            addRun(dev.nextnative.dom.NNListMarker.isolated(broken, style), wrapping(style), blockDecorations, 0)
            atSpace = text.endsWith(" ") || text.isEmpty() && atSpace
            if (startsText) textStart = out.length
            return
        }
        val paint = fonts.paint(style)
        val fm = fonts.metrics(paint)
        val d = fonts.density
        val m = dev.nextnative.dom.NNListMarker.symbolMetrics(shape, fm, paint.textSize, d)
        val em = paint.textSize
        // after the shape: the marker box is the shape + 2 px (Blink WidthOfSymbol), then 1em, from -1 px; a disclosure
        // triangle's box is the triangle, then 0.4em (a LayoutUnit); CSS px, as Blink's
        val gap = if (shape.isDisclosure) floor(0.4f * em / d * 64) / 64 * d else (2 - 1) * d + em
        val start = out.length
        addPad(m[0] + gap, style, 0)
        val color = NNColors.argb(style.colorMatrix.apply(style[NNProp.textFillColor].color ?: style.color)) // -webkit-text-fill-color too
        val circle = shape == dev.nextnative.dom.NNListMarker.Shape.CIRCLE
        val above = Math.round(fm.rawAscent / d) * d - m[1] // Blink rounds the ascent in CSS px; a circle's stroke is 1 CSS px
        chips.add(NNTextLayout.Chip(start, start + 1, if (circle) 0 else color, if (circle) color else 0, if (circle) d else 0f,
            if (shape == dev.nextnative.dom.NNListMarker.Shape.SQUARE || shape.isDisclosure) 0f else m[0] / 2, 0f, 0f, above, m[0] - above,
            gap, shape.polygon))
        // a break opportunity after it, as after Blink's inside marker text ("• "): the pad is a no-break space, so a
        // too-narrow item kept `• x` on one line (iOS's word-joiner chip breaks there already)
        addRun("\u200B", style, blockDecorations, 0)
        markerBreak = out.length - 1
        atSpace = true
        if (startsText) textStart = out.length
    }

    /** The break opportunities a `::marker`'s own `word-break: break-all`, `line-break: anywhere` or `overflow-wrap: anywhere` adds inside its
     *  text (CSS Text 3 §5.2–5.3; the item's paragraph breaks per block): char offsets to break before; none for other
     *  values. Twin of iOS's NNInlineContent.markerBreaks (grapheme clusters, never inside one). */
    internal fun markerBreaks(text: String, style: NNComputedStyle): List<Int> {
        val anywhere = style[NNProp.lineBreak].keyword == "anywhere" || style[NNProp.overflowWrap].keyword == "anywhere" // overflow-wrap: as iOS's
        val all = style[NNProp.wordBreak].keyword == "break-all"
        if (!anywhere && !all) return emptyList()
        fun space(c: Int) = c == 0x20 || c == 0x09 || c == 0x0A
        val it = java.text.BreakIterator.getCharacterInstance()
        it.setText(text)
        val out = ArrayList<Int>()
        var i = it.first(); i = it.next()
        while (i != java.text.BreakIterator.DONE && i < text.length) {
            val a = text.codePointBefore(i); val b = text.codePointAt(i)
            if (!space(a) && !space(b) && (anywhere || NNBreakAll.between(a, b))) out.add(i)
            i = it.next()
        }
        return out
    }

    /** Where an inside shape marker's break opportunity (a zero-width space) is (appendMarker, finish); -1: none. */
    private var markerBreak = -1

    /** The marker of an inline list item (NNDocument.markerContent), set by documents that have one. */
    internal var inlineMarker: ((NNElement) -> Pair<dev.nextnative.dom.NNListMarker.Content, NNComputedStyle>?)? = null
    /** Where the first letter is looked for: after the markers that start the line. */
    private var textStart = 0
    /** Whether something but white space was appended after the last marker. */
    private fun hasText(): Boolean { for (i in textStart until out.length) if (!out[i].isWhitespace()) return true; return false }

    /** Nesting depth of `<q>` elements (which pair of `quotes` the next one uses). */
    private var quoteDepth = 0
    /** The ::first-letter style of the block's first line (NNDocument.firstLetterStyle), applied by `finish`. */
    var firstLetter: NNComputedStyle? = null
    /** The ::first-letter style resolved against the style of the letter's run when that is not the block's (Blink makes
     *  the element whose text holds the letter its parent: `<li><span>C</span>` takes the span's font size). */
    var firstLetterRestyle: ((NNComputedStyle) -> NNComputedStyle)? = null
    /** The ::first-line style of the block's first line (NNDocument.firstLineStyle): `finish` gives the layout the runs as
     *  the first line styles them (NNTextLayout.FirstLine). */
    var firstLine: NNComputedStyle? = null

    /** An atomic inline's placeholder (NNTextLayout.Atomic): one U+FFFC measured as a replacement run of its margin box's
     *  width, in the parent inline box's font (whose line height counts on the line, as an inline box with content does),
     *  without text decorations; aligned by its `vertical-align` against the parent's font (iOS's appendAtomic). */
    private fun appendAtomic(node: NNElement, decorations: Decorations, owner: Int) {
        val s = node.style ?: return
        val parent = node.parent?.style ?: return
        val base = fonts.paint(parent)
        val paint = paintCache.getOrPut("atomic|${System.identityHashCode(base)}") { TextPaint(base).also { it.color = 0 } }
        val (align, value) = verticalAlign(s, parent, fonts)
        val start = out.length
        out.append('\uFFFC')
        val atomic = NNTextLayout.Atomic(start, align, value)
        atomic.dx = decorations.liftX; atomic.dy = -decorations.lift
        val box = lineBox(fonts.metrics(base), parent.lineHeightPx)
        runs.add(NNTextLayout.Run(start, start + 1, paint, box.first, box.second, owner, null, null, true, atomic = atomic))
        atomics.add(atomic)
        atomicElements.add(node)
        atomicAlphas.add(decorations.alpha * decorations.layered)
        atSpace = false
    }


    /** Ends the context (a trailing collapsible space is removed, as at the end of a CSS line box). */
    fun finish(): NNTextLayout? {
        // a shape marker's break opportunity with nothing after it (an empty item): gone (iOS's twin)
        if (markerBreak >= 0 && markerBreak == out.length - 1) truncate(out.length - 1)
        if (collapsesEnd && out.isNotEmpty() && out[out.length - 1] == ' ' && runs.lastOrNull()?.style?.get(NNProp.whiteSpace)?.keyword != "break-spaces") truncate(out.length - 1)
        // the line's last space inside an isolate (an inside marker's `1. ` in an empty item): zero width, not underlined,
        // no break before the isolate's end (a word joiner: a width: 0 item's `⁦1.⁩` is one line)
        else if (collapsesEnd) spaceBeforeClosers(out)?.let { out.setCharAt(it, '\u2060') }
        val m = outsideMarker
        if (out.isEmpty() && keepsMarkerLine && m != null) addRun("\u200B", m, blockDecorations, 0)
        if (out.isEmpty() || runs.isEmpty()) return null
        val fl = firstLetter
        if (fl != null) firstLetterRange(out, textStart, textEnds.toIntArray())?.let { applyFirstLetter(fl, it.first, it.second) }
        val length = out.length
        val chars = CharArray(length)
        out.getChars(0, length, chars, 0)
        // an ellipsis line that keeps its spaces (`pre` + text-overflow: ellipsis): they take room and can overflow it
        // (CSS Text 3 §4.1.3: only pre-wrap's hang), and the ones before the ellipsis stay: no-break spaces, which the
        // lines neither hang nor trim (the Swift twin's, for TextKit; WPT text-overflow-010)
        if (preserveWhitespace && ellipsizes && !wraps) for (i in chars.indices) if (chars[i] == ' ') chars[i] = '\u00A0'
        // tree order (an element's chip is before its descendants'; a first letter's comes last): by where each starts,
        // an outer box before the inner ones that start with it (NNTextLayout.swift's init)
        val clipped = chips.mapNotNull { c ->
            val e = minOf(c.end, length)
            if (e > c.start) c.moved(c.start, e) else null
        }.sortedBy { it.start }
        val shown = marks.filter { it.start < length }.toTypedArray()
        // line breaking (NNInlineContent.swift's paragraph style and NNTextLayout.Lines)
        val wordBreak = block[NNProp.wordBreak].keyword ?: "normal"
        val overflowWrap = block[NNProp.overflowWrap].keyword ?: "normal"
        val anywhere = if (overflowWrap == "anywhere" || wordBreak == "break-word") 2 else if (overflowWrap == "break-word") 1 else 0
        // a negative indent starts the first line before the box's start edge (CSS Text 3 §7.2)
        // a percentage (`10%`, `calc(50% - 3px)`): of the containing block's width, resolved at the layout width
        // `hanging` (CSS Text 3 §8.1) indents every line but the block's first formatted line instead
        val ti = block[NNProp.textIndent]
        val sum = (ti as? NNStyleValue.Lst)?.items?.takeIf { it.size == 2 && it[0] is NNStyleValue.Percent && it[1] is NNStyleValue.Num }
        val givenPct = ((ti as? NNStyleValue.Percent)?.value ?: (sum?.get(0) as? NNStyleValue.Percent)?.value ?: 0.0).toFloat()
        val givenPx = ((ti.number ?: (sum?.get(1) as? NNStyleValue.Num)?.value ?: 0.0) * density).toFloat()
        val hanging = block[NNProp.textIndentLines].keyword == "hanging"
        val first = startsBlock != hanging
        val indentPct = if (first) givenPct else 0f
        val indent = if (first) givenPx else 0f
        val boxes = inlineBoxes.map { b ->
            val c = b.chip
            val st = minOf(c.start, length)
            if (st == c.start && c.end <= length) b else NNTextLayout.InlineBox(b.element, c.moved(st, maxOf(st, minOf(c.end, length))), b.border, b.dx, b.dy, b.glue)
        }
        return NNTextLayout(chars, runs.toTypedArray(), clipped.toTypedArray(), strutAbove, strutBelow, wraps, maxLines, ellipsizes, align, density,
            atomics.toTypedArray(), shown, firstLine?.let { firstLineRuns(it) }, markerAbove,
            breakAll = wordBreak == "break-all", keepAll = wordBreak == "keep-all", wrapAnywhere = anywhere, anywhere = block[NNProp.lineBreak].keyword == "anywhere",
            // text-wrap: balance does not rebalance a line-clamped block (the Swift twin's)
            balance = wraps && maxLines == 0 && block[NNProp.textWrapStyle].keyword == "balance", indentPx = indent, indentPercent = indentPct,
            restPx = if (hanging) givenPx else 0f, restPercent = if (hanging) givenPct else 0f,
            alignLast = lastLine(), justify = block[NNProp.textJustify].keyword ?: "auto", breakSpaces = breakSpaces,
            keepsSpaces = block[NNProp.whiteSpace].keyword == "pre",
            rtl = block.isRTL, plaintext = block[NNProp.unicodeBidi].keyword == "plaintext",
            // `unicode-bidi: plaintext` with `text-align: start`: each paragraph by its own direction (CSS Text 3 §7.1)
            alignByParagraph = block[NNProp.unicodeBidi].keyword == "plaintext" && (block[NNProp.textAlign].keyword ?: "start") == "start",
            // text-wrap: pretty (NNTextLayout.prettyLines): not with auto hyphenation or justified lines (Blink's other penalties)
            pretty = if (wraps && block[NNProp.textWrapStyle].keyword == "pretty" && block[NNProp.hyphens].keyword != "auto"
                && block[NNProp.textAlign].keyword != "justify") block.fontSize.toFloat() else 0f,
            hangingPainted = wraps && hangs,
            // the ellipses (text-overflow's, line-clamp's) are drawn in the block container's style, not the cut run's
            // (CSS Overflow 3 §3.1, 4 §4.1; Chrome 157)
            ellipsisPaint = runPaint(block, blockDecorations))
            .also { if (boxes.isNotEmpty()) it.inlineBoxes = boxes.toTypedArray(); if (wraps && lineBreaks.isNotEmpty()) it.lineBreaks = lineBreaks.filter { b -> b.start < length }.toTypedArray()
                if (clears.isNotEmpty()) it.clears = clears.filterKeys { k -> k < length }
                it.noWrapRoots = noWrapRoots
                if (effects.isNotEmpty()) it.effects = effects.filter { e -> e.chip.end <= length }.sortedBy { e -> e.chip.start }.toTypedArray() }
    }

    /** The runs as on the first line (NNInlineContent.swift firstLineText): each text run's style with what it inherited
     *  from the block taken from ::first-line, a decoration the ::first-line sets; the first letter's and atomic
     *  placeholders' runs as they are. And the first line's strut (the block as ::first-line styles it). */
    private fun firstLineRuns(fl: NNComputedStyle): NNTextLayout.FirstLine {
        val own = decorations(fl, Decorations())
        val list = runs.map { r ->
            val s = r.style ?: return@map r
            val d0 = r.decorations as? Decorations ?: Decorations()
            val d = d0.with(underline = d0.underline ?: own.underline, strike = d0.strike ?: own.strike, overline = d0.overline ?: own.overline)
            val m = onFirstLine(s, fl, d0.declaresFirstLine, d0.fontScale)
            val hidden = m[NNProp.visibility].keyword == "hidden" || m[NNProp.visibility].keyword == "collapse"
            val through = m[NNProp.textDecorationSkipInk].keyword == "none"
            val box = lineBox(fonts.metrics(fonts.paint(m)), m.lineHeightPx)
            // the run's family kept while ::first-line keeps the font-family list (otherwise its first available font)
            val family = if (m[NNProp.fontFamily] == s[NNProp.fontFamily]) r.family else null
            NNTextLayout.Run(r.start, r.end, runPaint(m, d, family), box.first, box.second, r.element,
                if (hidden) null else if (through) d.underline?.inkThrough else d.underline, if (hidden) null else d.strike, r.pad,
                if (hidden) null else if (through) d.overline?.inkThrough else d.overline, r.atomic, m, d, family, shift = r.shift, lift = r.lift, liftX = r.liftX, closes = r.closes,
                // (a text-autospace is of the first line's font: WPT text-autospace-first-line-001)
                width = if (r.width.isNaN()) Float.NaN else autospace(m))
        }
        val flBlock = onFirstLine(block, fl, 0L)
        val strut = lineBox(fonts.metrics(fonts.paint(flBlock)), flBlock.lineHeightPx)
        val background = fl[NNProp.backgroundColor].color?.let { fl.colorMatrix.apply(it) }?.takeIf { it.a > 0 }
        val m = fonts.metrics(fonts.paint(flBlock))
        return NNTextLayout.FirstLine(list.toTypedArray(), strut.first, strut.second, background?.let { NNColors.argb(it) } ?: 0, m.rawAscent, m.rawDescent,
            runPaint(flBlock, blockDecorations))
    }

    /** A `<ruby>`'s content: each `<rt>` annotates the base text before it (back to the previous `<rt>`), `<rp>` is not
     *  shown (the UA's display: none). The twin of NNInlineContent.swift `appendRuby`. */
    /** Nothing comes between two bases (a character there would cut the line break opportunity between them, and
     *  on iOS the font's pair kerning across them): a base narrower than its annotation gets its pad inserted before
     *  it (`insertPad`), the Swift twin's kerning on the character before it. */
    private fun appendRuby(ruby: NNElement, decorations: Decorations) {
        var base = out.length
        for (child in ruby.flowChildren) {
            if (child.tag == "rt") {
                annotate(base, out.length, child)
                base = out.length
            } else append(child, decorations, ruby.id)
        }
    }

    /** A ruby annotation over [start, end) (NNTextLayout.Mark, drawn centered above it): the `<rt>`'s text in its style
     *  (the UA's 50% font size), whitespace collapsed. A base narrower than its annotation is spaced out on both sides
     *  (ruby-align: space-around). */
    private fun annotate(start: Int, end: Int, rt: NNElement) {
        val s = rt.style ?: return
        if (end <= start || s.display == "none" || s[NNProp.visibility].keyword == "hidden") return
        val words = rt.textContent.split(' ', '\n', '\t', '\r').filter { it.isNotEmpty() }
        if (words.isEmpty()) return
        val text = transform(words.joinToString(" "), s[NNProp.textTransform].keyword, -1)
        val paint = TextPaint(fonts.paint(s))
        paint.color = NNColors.argb(s.colorMatrix.apply(s.color))
        val width = paint.measureText(text)
        var base = 0f
        for (r in runs) { val a = max(r.start, start); val b = minOf(r.end, end); if (b > a) base += r.paint.measureText(out, a, b) }
        val owner = runs.lastOrNull { it.start < end }
        val baseStyle = rt.parent?.style ?: s
        var from = start
        if (width > base) {
            val pad = (width - base) / 2
            insertPad(from, pad, baseStyle, owner?.element ?: 0)
            from += 1
            val keep = atSpace
            addPad(pad, baseStyle, owner?.element ?: 0)
            atSpace = keep
        }
        val m = fonts.metrics(paint)
        val baseMetrics = fonts.metrics(fonts.paint(baseStyle))
        marks.add(NNTextLayout.Mark(from, from + (end - start), text, paint, width, m.ascent, m.descent, baseMetrics.ascent, baseMetrics.descent,
            emphasis = false, under = false))
    }

    /** Drops everything from `length` on (runs shortened or removed). */
    private fun truncate(length: Int) {
        if (length >= out.length) return
        out.setLength(length)
        while (runs.isNotEmpty() && runs[runs.size - 1].start >= length) runs.removeAt(runs.size - 1)
        while (atomics.isNotEmpty() && atomics[atomics.size - 1].index >= length) {
            atomics.removeAt(atomics.size - 1); atomicElements.removeAt(atomicElements.size - 1); atomicAlphas.removeAt(atomicAlphas.size - 1)
        }
        if (runs.isNotEmpty() && runs[runs.size - 1].end > length) {
            val r = runs[runs.size - 1]
            runs[runs.size - 1] = r.slice(r.start, length)
        }
        atSpace = out.isEmpty() || out[out.length - 1] == ' '
    }

    /** The ::first-letter style on [start, end): the runs there take its paint (font, color and opacity, shadow),
     *  line box and decorations; a background is a chip. */
    private fun applyFirstLetter(fl0: NNComputedStyle, start: Int, end: Int) {
        var fl = fl0
        var inherited = blockDecorations
        val restyle = firstLetterRestyle
        val run = if (restyle != null) runs.firstOrNull { !it.pad && start >= it.start && start < it.end } else null
        val rs = run?.style
        if (restyle != null && rs != null && rs != block) {
            fl = restyle(rs)
            (run.decorations as? Decorations)?.let { inherited = it }
        }
        var d = decorations(fl, inherited)
        d = d.with(alpha = d.alpha * (fl[NNProp.opacity].number ?: 1.0).toFloat())
        val paint = runPaint(fl, d)
        val box = lineBox(fonts.metrics(fonts.paint(fl)), fl.lineHeightPx)
        val split = ArrayList<NNTextLayout.Run>(runs.size + 2)
        val through = fl[NNProp.textDecorationSkipInk].keyword == "none"
        for (r in runs) {
            if (r.end <= start || r.start >= end || r.pad) { split.add(r); continue }
            if (r.start < start) split.add(r.slice(r.start, start))
            // the run's overline, raise (vertical-align of the boxes it is in) and relative offsets stay (the Swift
            // twin restyles the run's attributes); ::first-letter's own decorations as the run's skip-ink says
            split.add(NNTextLayout.Run(maxOf(r.start, start), minOf(r.end, end), paint, box.first, box.second, r.element,
                d.underline?.let { if (through) it.inkThrough else it } ?: r.underline, d.strike ?: r.strike, false,
                d.overline?.let { if (through) it.inkThrough else it } ?: r.overline, shift = r.shift, lift = r.lift, liftX = r.liftX))
            if (r.end > end) split.add(r.slice(end, r.end))
        }
        runs.clear()
        runs.addAll(split)
        val background = fl[NNProp.backgroundColor].color?.let { fl.colorMatrix.apply(it) }?.takeIf { it.a > 0 }
        if (background != null) {
            val m = fonts.metrics(fonts.paint(fl))
            chips.add(NNTextLayout.Chip(start, end, NNColors.argb(background), 0, 0f, 0f, 0f, 0f, m.rawAscent, m.rawDescent))
        }
    }

    /** Text of the block itself (a broken `<img>`'s alt text: NNDocument.imageFallback). */
    fun appendText(text: String, s: NNComputedStyle) = appendText(text, s, blockDecorations, -1)

    private fun appendText(raw: String, s: NNComputedStyle, decorations: Decorations, element: Int) {
        var text = Companion.transform(raw, s[NNProp.textTransform].keyword, if (out.isEmpty()) -1 else Character.codePointBefore(out, out.length),
            s[NNProp.contentLanguage].keyword)
        // control characters other than tab, line feed, carriage return and form feed are drawn visibly (CSS Text 3 §4.1):
        // as U+FFFD (the Swift twin's visibleControl)
        if (text.any { visibleControl(it) }) text = buildString { for (c in text) append(if (visibleControl(c)) '\uFFFD' else c) }
        s[NNProp.fontVariantEmoji].keyword.let { if (it != null && it != "normal") text = presentation(text, it) }
        // U+034F COMBINING GRAPHEME JOINER: default-ignorable, never drawn (CSS Text 3 §4.1; the Swift twin's)
        if (text.indexOf('\u034F') >= 0) text = text.replace("\u034F", "")
        // white space collapses by the text's own `white-space` (CSS Text 3 §4: inherited, per inline; a `pre` span or
        // `display: contents` element in a normal block keeps its line feeds), the block's when they are the same
        val ws = s[NNProp.whiteSpace].keyword ?: "normal"
        val preserve = ws.startsWith("pre") || ws == "break-spaces"
        if (ws != "pre-wrap") hangs = false
        if (!wraps && !ellipsizes && ws != "nowrap" && ws != "pre" && s[NNProp.textWrapMode].keyword != "nowrap") wraps = true
        if (preserve) {
            // pre-line (CSS Text 3 §4.1.1): line feeds kept; spaces and tabs collapse to one, none next to a line feed
            if (ws == "pre-line") {
                val collapsed = StringBuilder(text.length)
                for (ch in text) when (ch) {
                    ' ', '\t' -> if (!atSpace) { collapsed.append(' '); atSpace = true }
                    '\n' -> { if (collapsed.endsWith(" ")) collapsed.setLength(collapsed.length - 1); collapsed.append('\n'); atSpace = true }
                    else -> { collapsed.append(ch); atSpace = false }
                }
                text = collapsed.toString()
            }
            if (!preserveWhitespace) { // its line feeds break lines as a <br> (one paragraph); its spaces do not collapse with the next
                if (ws != "pre-line") atSpace = text.endsWith("\n")
                text = text.replace('\n', '\u2028')
            }
        } else {
            val collapsed = StringBuilder(text.length)
            for (ch in text) {
                if (ch == ' ' || ch == '\n' || ch == '\t' || ch == '\r' || ch == '\u000C') {
                    if (!atSpace) { collapsed.append(' '); atSpace = true }
                } else {
                    collapsed.append(ch); atSpace = false
                }
            }
            text = collapsed.toString()
        }
        if (text.isEmpty()) return
        // preserved tabs (pre, pre-wrap, break-spaces): spaces up to the next tab stop (appendTab)
        if (preserve && text.indexOf('\t') >= 0 && ws != "pre-line") {
            val pieces = text.split('\t')
            for ((i, piece) in pieces.withIndex()) {
                if (piece.isNotEmpty()) appendRun(piece, s, decorations, element)
                if (i < pieces.size - 1) appendTab(s, element)
            }
            return
        }
        appendRun(text, s, decorations, element)
    }

    /** A control character CSS Text 3 §4.1 makes visible: C0 but tab, line feed, carriage return and form feed; DEL; C1. */
    private fun visibleControl(c: Char) = c < ' ' && c != '\t' && c != '\n' && c != '\r' && c != '\u000C' || c in '\u007F'..'\u009F'

    private fun appendRun(text: String, s: NNComputedStyle, decorations: Decorations, element: Int) {
        if (s[NNProp.textAutospace].keyword == "normal") appendAutospaced(text, s, decorations, element)
        else appendPlainRun(text, s, decorations, element)
    }

    /** `text-autospace: normal` (CSS Text 4 §6.4.1; NNInlineContent.swift appendAutospaced): 1/8 of the `ic` of the
     *  text's font between an ideograph and a letter or digit of another script ([autospaceClass]), in either order and
     *  across inline boxes, combining marks belonging to the character before them. The space is a U+2009
     *  run of its own (measured as a replacement of that width, with the earlier character's paint and decorations): a
     *  white-space character for bidi, so that reordering puts it between the two, and a break opportunity after it, as
     *  between the two characters (the Swift twin kerns the earlier character where no right-to-left text is involved). */
    private fun appendAutospaced(text: String, s: NNComputedStyle, decorations: Decorations, element: Int) {
        var last = 0
        var i = out.length
        while (i > 0) {
            val c = Character.codePointBefore(out, i)
            val k = autospaceClass(c)
            if (k >= 0) { last = k; break }
            i -= Character.charCount(c)
        }
        val cuts = ArrayList<Int>()
        var at = 0
        while (at < text.length) {
            val c = text.codePointAt(at)
            val k = autospaceClass(c)
            if (k >= 0) {
                if ((last == 2 && k == 1) || (last == 1 && k == 2)) cuts.add(at)
                last = k
            }
            at += Character.charCount(c)
        }
        if (cuts.isEmpty()) return appendPlainRun(text, s, decorations, element)
        val width = autospace(s)
        var from = 0
        for (cut in cuts) {
            if (cut > from) appendPlainRun(text.substring(from, cut), s, decorations, element)
            from = cut
            val prev = runs.lastOrNull() ?: continue
            val start = out.length
            out.append('\u2009')
            runs.add(NNTextLayout.Run(start, start + 1, prev.paint, prev.above, prev.below, prev.element, prev.underline, prev.strike, true,
                prev.overline, style = prev.style, decorations = prev.decorations, family = prev.family, width = width, shift = prev.shift,
                lift = prev.lift, liftX = prev.liftX))
        }
        appendPlainRun(text.substring(from), s, decorations, element)
    }

    /** The width (px) of a text-autospace: 1/8 of the `ic` of the text's font. */
    private fun autospace(s: NNComputedStyle): Float {
        val italic = s[NNProp.fontStyle].keyword.let { it == "italic" || it == "oblique" }
        return (fonts.units(s[NNProp.fontFamily].keyword ?: "system", s.fontSize, s.fontWeight, italic).ic / 8 * density).toFloat()
    }

    private fun appendPlainRun(text: String, s: NNComputedStyle, decorations: Decorations, element: Int) {
        // a font-family list or a unicode-range: each part in the family that draws it (NNFonts.segments)
        val parts = fonts.segments(text, s, lang)
        if (parts == null) addRun(text, s, decorations, element)
        else for (p in parts) addRun(text.substring(p.start, p.end), s, decorations, element, p.family)
        textEnds.add(out.length)
    }

    /** `line-break: strict | normal | loose` (CSS Text 3 §5.3) of each text that sets one, with its content language:
     *  NNTextLayout takes those ranges' break opportunities from ICU's tailored line rules ([NNTextLayout.LineBreaks]). */
    private val lineBreaks = ArrayList<NNTextLayout.LineBreaks>()
    /** The clearing `<br>`s: their U+2028's index → the sides `clear` clears (NNTextLayout.clears). */
    private val clears = HashMap<Int, Int>()

    private fun noteLineBreak(start: Int, end: Int, s: NNComputedStyle) {
        val v = s[NNProp.lineBreak].keyword
        if (v != "strict" && v != "normal" && v != "loose" || end <= start) return
        val last = lineBreaks.lastOrNull()
        if (last != null && last.end == start && last.value == v && last.lang == lang) lineBreaks[lineBreaks.size - 1] = NNTextLayout.LineBreaks(last.start, end, v, lang)
        else lineBreaks.add(NNTextLayout.LineBreaks(start, end, v, lang))
    }

    /** Where each text (a text node, generated content, a `<q>`'s mark) ends in `out`: the first letter stays in one. */
    private val textEnds = ArrayList<Int>()

    private fun addRun(raw: String, s: NNComputedStyle, d: Decorations, element: Int, family: String? = null) {
        val text = raw
        val paint = runPaint(s, d, family)
        val start = out.length
        out.append(text)
        noteLineBreak(start, out.length, s)
        val hidden = s[NNProp.visibility].keyword == "hidden" || s[NNProp.visibility].keyword == "collapse"
        val through = s[NNProp.textDecorationSkipInk].keyword == "none" // text-decoration-skip-ink (the run's own)
        val underline = if (hidden) null else if (through) d.underline?.inkThrough else d.underline
        val strike = if (hidden) null else d.strike
        val overline = if (hidden) null else if (through) d.overline?.inkThrough else d.overline
        val last = runs.lastOrNull()
        // characters the family may lack (an emoji, CJK, Thai or Arabic in a Latin face): their fallback fonts' metrics
        // grow the lines they are on under `line-height: normal` (NNTextLayout.lineBoxOf)
        val fallback = s.lineHeightPx == null && text.any { it >= '\u0590' }
        // (not across white-space wrapping: a run's style decides its breaks, NNTextLayout.noWrapAt; a <wbr> in a nowrap
        // inline is wrap-styled, `wrapping`)
        if (last != null && last.paint === paint && sameWrap(last.style, s) && last.element == element && last.underline === underline && last.strike === strike &&
            last.overline === overline && !last.pad && last.end == start && last.shift == d.shift && last.lift == d.lift && last.liftX == d.liftX &&
            (!fallback || !last.baseAbove.isNaN())) {
            runs[runs.size - 1] = last.slice(last.start, out.length)
            addEmphasis(start, out.length, s, hidden)
            return
        }
        var box = lineBox(fonts.metrics(fonts.paint(s)), s.lineHeightPx)
        // under `line-height: normal` a part in another family of the list grows the line by that font's metrics too, as
        // Blink unites the used fonts (CSS Inline 3 §5.1; the Swift twin's NNTextLayout.runMetrics)
        if (family != null && s.lineHeightPx == null) {
            val used = lineBox(fonts.metrics(fonts.paint(s, family)), null)
            box = Pair(maxOf(box.first, used.first), maxOf(box.second, used.second))
        }
        // so does a font the platform falls back to for a character the family lacks (an emoji, CJK, Thai or Arabic in a
        // Latin face), as TextKit's substituted fonts do in the Swift twin (Chrome 157 on Android: `X🚀` in Ahem 20px, a
        // 23.7 px line, not 20); only runs with such characters are asked (Latin runs keep the primary font's box), the
        // whole run's here (a one-line text: singleLine), its characters on each line in the layout (lineBoxOf)
        val base = box
        if (fallback) {
            val fm = android.graphics.Paint.FontMetricsInt()
            paint.getFontMetricsInt(text, 0, text.length, 0, text.length, false, fm)
            val m = NNFonts.Metrics((-fm.ascent).toFloat(), fm.descent.toFloat(), fm.leading.toFloat(), (-fm.ascent).toFloat(), fm.descent.toFloat())
            val used = lineBox(m, null)
            box = Pair(maxOf(box.first, used.first), maxOf(box.second, used.second))
        }
        runs.add(NNTextLayout.Run(start, out.length, paint, box.first, box.second, element, underline, strike, false, overline,
            style = s, decorations = d, family = family, shift = d.shift, lift = d.lift, liftX = d.liftX,
            baseAbove = if (fallback) base.first else Float.NaN, baseBelow = if (fallback) base.second else Float.NaN))
        addEmphasis(start, out.length, s, hidden)
    }

    /** Emphasis marks over (under) the characters of [start, end) when the style has a `text-emphasis-style`: the mark
     *  at half the text's font size, in `text-emphasis-color` (NNTextLayout.Mark). */
    private fun addEmphasis(start: Int, end: Int, s: NNComputedStyle, hidden: Boolean) {
        val mark = s[NNProp.textEmphasisStyle].keyword
        if (hidden || mark == null || mark == "none" || end <= start) return
        val last = marks.lastOrNull()
        if (last != null && last.emphasis && last.end == start && last.text == mark && last.paint.color == emphasisColor(s) &&
            last.paint.textSize == fonts.paint(s).textSize / 2) { // the same marks go on
            marks[marks.size - 1] = NNTextLayout.Mark(last.start, end, last.text, last.paint, last.width, last.ascent, last.descent,
                last.baseAscent, last.baseDescent, true, last.under)
            return
        }
        val base = fonts.paint(s)
        val paint = TextPaint(base)
        paint.textSize = base.textSize / 2
        paint.color = emphasisColor(s)
        val m = fonts.metrics(paint)
        val bm = fonts.metrics(base)
        marks.add(NNTextLayout.Mark(start, end, mark, paint, paint.measureText(mark), m.ascent, m.descent, bm.ascent, bm.descent,
            emphasis = true, under = s[NNProp.textEmphasisPosition].keyword == "under"))
    }

    private fun emphasisColor(s: NNComputedStyle): Int = NNColors.argb(s.colorMatrix.apply(s[NNProp.textEmphasisColor].color ?: s.color))

    /** A U+00A0 exactly `width` px wide (inline-box padding or margin): word spacing on the no-break space, which
     *  Minikin treats as a word space; letter spacing if a platform does not. */
    private fun addPad(width: Float, s: NNComputedStyle, element: Int, closes: Boolean = false) {
        val base = fonts.paint(s)
        val paint = padPaint(width, s)
        val start = out.length
        out.append(NBSP)
        val box = lineBox(fonts.metrics(base), s.lineHeightPx)
        runs.add(NNTextLayout.Run(start, start + 1, paint, box.first, box.second, element, null, null, true, closes = closes))
        atSpace = false
    }

    /** A pad (`addPad`) inserted at `at`: what comes after it moves by one character. */
    private fun insertPad(at: Int, width: Float, s: NNComputedStyle, element: Int) {
        val keep = atSpace
        addPad(width, s, element)
        atSpace = keep
        val pad = runs.removeAt(runs.size - 1)
        out.deleteCharAt(out.length - 1)
        out.insert(at, NBSP)
        for (i in runs.indices) {
            val r = runs[i]
            if (r.end > at) runs[i] = NNTextLayout.Run(if (r.start >= at) r.start + 1 else r.start, r.end + 1, r.paint, r.above, r.below, r.element,
                r.underline, r.strike, r.pad, r.overline, r.atomic, closes = r.closes)
        }
        val index = runs.indexOfFirst { it.start > at }.let { if (it < 0) runs.size else it }
        runs.add(index, NNTextLayout.Run(at, at + 1, pad.paint, pad.above, pad.below, pad.element, null, null, true))
        for (i in chips.indices) {
            val c = chips[i]
            if (c.end > at) chips[i] = c.moved(if (c.start >= at) c.start + 1 else c.start, c.end + 1)
        }
        for (i in effects.indices) {
            val e = effects[i]
            if (e.chip.end > at) effects[i] = NNTextLayout.Effect(e.chip.moved(if (e.chip.start >= at) e.chip.start + 1 else e.chip.start, e.chip.end + 1), e.style)
        }
        for (i in marks.indices) {
            val m = marks[i]
            if (m.end > at) marks[i] = NNTextLayout.Mark(if (m.start >= at) m.start + 1 else m.start, m.end + 1, m.text, m.paint, m.width, m.ascent,
                m.descent, m.baseAscent, m.baseDescent, m.emphasis, m.under)
        }
        for (a in atomics) if (a.index >= at) a.index += 1
        if (clears.keys.any { it >= at }) clears.entries.associate { (k, v) -> (if (k >= at) k + 1 else k) to v }.let { clears.clear(); clears.putAll(it) }
    }

    /** A tab (CSS Text 3 §4.2; NNInlineContent.swift appendTab): a space as wide as the room to the next tab stop,
     *  every tab-size spaces of the block's font (its U+0020 with letter- and word-spacing) or tab-size px from the start
     *  of the line (the last forced break), the one after when that is less than half a space away. */
    private fun appendTab(s: NNComputedStyle, element: Int) {
        editOffset = -1 // the tab stop depends on the width of all preceding text
        var lineStart = out.length
        while (lineStart > 0 && out[lineStart - 1] != '\n' && out[lineStart - 1] != '\u2028') lineStart--
        var x = 0f
        for (r in runs) {
            val a = maxOf(r.start, lineStart)
            val b = minOf(r.end, out.length)
            if (b > a) x += if (!r.width.isNaN()) r.width else r.paint.measureText(out, a, b)
        }
        // the space as the block draws it (CSS Text 3 §4.2: tab-size counts the block's U+0020 advances): in the first family
        // of its list that has one (NNFonts.segments' fallback), not the platform's fallback for a face without a space
        val spaceFamily = fonts.segments(" ", block, lang)?.firstOrNull()?.family
        val space = (if (spaceFamily != null) fonts.paint(block, spaceFamily) else fonts.paint(block)).measureText(" ")
        val interval = when (val t = s[NNProp.tabSize]) {
            is NNStyleValue.Multiplier -> (t.value * space).toFloat()
            is NNStyleValue.Num -> (t.value * density).toFloat()
            else -> 8 * space
        }
        var next = if (interval > 0) (floor(x / interval) + 1) * interval else x
        if (interval > 0 && next - x < space / 2) next += interval
        val start = out.length
        out.append(' ')
        val box = lineBox(fonts.metrics(fonts.paint(s)), s.lineHeightPx)
        runs.add(NNTextLayout.Run(start, start + 1, padPaint(next - x, s, " "), box.first, box.second, element, null, null, true, width = next - x))
    }

    /** The paint of a U+00A0 exactly `width` px wide (`addPad`). */
    private fun padPaint(width: Float, s: NNComputedStyle, char: String = NBSP): TextPaint {
        val base = fonts.paint(s)
        val key = "pad|${System.identityHashCode(base)}|$width|$char"
        return paintCache.getOrPut(key) {
            val p = TextPaint(base)
            p.letterSpacing = 0f
            p.color = 0
            val nbsp = p.measureText(char)
            p.wordSpacing = width - nbsp
            if (abs(p.measureText(char) - width) > 0.5f) {
                p.wordSpacing = 0f
                p.letterSpacing = if (p.textSize > 0) (width - nbsp) / p.textSize else 0f
            }
            p
        }
    }

    private fun runPaint(s: NNComputedStyle, d: Decorations, family: String? = null): TextPaint {
        val base = if (family != null) fonts.paint(s, family) else fonts.paint(s)
        val hidden = s[NNProp.visibility].keyword == "hidden" || s[NNProp.visibility].keyword == "collapse"
        // the glyphs' fill: -webkit-text-fill-color (Compatibility §5.1), `currentColor` (the initial) is `color`
        val c = s.colorMatrix.apply(s[NNProp.textFillColor].color ?: s.color)
        val color = if (hidden) 0 else NNColors.argb(c, d.alpha)
        // text-shadow: drawn by NNTextLayout.Laid, each shadow a pass of its own (the first on top), as on iOS: the
        // shadows of every run of a line under all its text, and with the decoration lines (CSS Text Decoration 3 §4:
        // the shadow is of the text and its decorations; a paint's shadow layer shadowed the glyphs only, run by run)
        val list = if (hidden) emptyList() else s[NNProp.textShadow].list.orEmpty().mapNotNull { (it as? NNStyleValue.Obj)?.members }
        val shadows = list.map { o ->
            NNTextLayout.Shadow(((o["x"]?.number ?: 0.0) * density).toFloat(), ((o["y"]?.number ?: 0.0) * density).toFloat(),
                NNColors.skiaRadius(((o["blur"]?.number ?: 0.0) * density).toFloat()), NNColors.argb(s.colorMatrix.apply(o["color"]?.color ?: s.color)))
        }
        // plain paints are shared by every text (NNFonts.runPaints); shadow paints make their passes when drawn: each
        // text keeps its own
        if (shadows.isEmpty()) {
            val shared = fonts.runPaints.getOrPut(base) { HashMap() }
            val k = "$color|$lang"
            shared[k]?.let { return it }
            if (++fonts.runPaintCount > 1024) { fonts.runPaints.clear(); fonts.runPaintCount = 1 }
            val p = TextPaint(base)
            p.color = color
            lang?.let { p.textLocales = android.os.LocaleList.forLanguageTags(it) }
            fonts.runPaints.getOrPut(base) { HashMap() }[k] = p
            return p
        }
        val key = "${System.identityHashCode(base)}|$color|${list.hashCode()}|$lang"
        return paintCache.getOrPut(key) {
            val p = NNTextLayout.ShadowPaint(base, shadows)
            p.color = color
            lang?.let { p.textLocales = android.os.LocaleList.forLanguageTags(it) }
            p
        }
    }

    private fun transform(s: String, mode: String?, previous: Int): String = Companion.transform(s, mode, previous)

    companion object {
        /** A character's class for `text-autospace` as Chrome 157 draws it (NNInlineContent.swift autospaceClass): 2
         *  ideographs, 1 other letters and decimal digits, 0 the rest (format characters too), -1 transparent (combining marks). */
        fun autospaceClass(c: Int): Int {
            val type = Character.getType(c)
            when (type.toByte()) {
                Character.NON_SPACING_MARK, Character.COMBINING_SPACING_MARK, Character.ENCLOSING_MARK -> return -1
                Character.UPPERCASE_LETTER, Character.LOWERCASE_LETTER, Character.TITLECASE_LETTER, Character.MODIFIER_LETTER,
                Character.OTHER_LETTER, Character.LETTER_NUMBER, Character.DECIMAL_DIGIT_NUMBER -> {}
                else -> return 0
            }
            if (c in 0xFF00..0xFFEF) return 0
            if (ideographic(c)) return if (type.toByte() == Character.DECIMAL_DIGIT_NUMBER) 1 else 2
            return if (type.toByte() == Character.LETTER_NUMBER) 0 else 1
        }

        /** `font-variant-emoji: emoji | text | unicode` (CSS Fonts 4 §6.13; NNInlineContent.swift presentation): each emoji
         *  character without a variation selector of its own gets the one of that presentation (VS16, VS15): `emoji` for
         *  the emoji whose default presentation is text, `text` for every emoji character, `unicode` each one's default
         *  (Emoji_Presentation: none, else VS15); keycap bases only before U+20E3; not inside a modifier,
         *  zero-width-joiner or flag sequence (Minikin picks the face by the selector). */
        fun presentation(text: String, mode: String): String {
            val emoji = mode == "emoji"
            val cps = text.codePoints().toArray()
            if (cps.none { android.icu.lang.UCharacter.hasBinaryProperty(it, android.icu.lang.UProperty.EMOJI) }) return text
            val out = StringBuilder(text.length + 4)
            for (i in cps.indices) {
                val c = cps[i]
                out.appendCodePoint(c)
                if (!android.icu.lang.UCharacter.hasBinaryProperty(c, android.icu.lang.UProperty.EMOJI)) continue
                val next = if (i + 1 < cps.size) cps[i + 1] else 0
                val prev = if (i > 0) cps[i - 1] else 0
                if (next == 0xFE0E || next == 0xFE0F || next == 0x200D || next in 0x1F3FB..0x1F3FF || prev == 0x200D ||
                    c in 0x1F1E6..0x1F1FF || c in 0x1F3FB..0x1F3FF) continue
                val keycapBase = c < 0x80 // 0-9 # *: emoji only as a keycap's base
                if (keycapBase && next != 0x20E3) continue
                val presented = android.icu.lang.UCharacter.hasBinaryProperty(c, android.icu.lang.UProperty.EMOJI_PRESENTATION)
                if (mode == "unicode") { if (!presented) out.append('\uFE0E') }
                else if (emoji) { if (!presented) out.append('\uFE0F') }
                else out.append('\uFE0E')
            }
            return out.toString()
        }

        /** The blocks of the ideographic scripts (NNInlineContent.swift ideographic). */
        fun ideographic(c: Int): Boolean = c in 0x1100..0x11FF || c in 0x2E80..0x2FDF || c in 0x3005..0x3007 || c in 0x3021..0x3029 ||
            c in 0x3031..0x3035 || c in 0x3038..0x303C || c in 0x3040..0x31FF || c in 0x3400..0x4DBF || c in 0x4E00..0x9FFF ||
            c in 0xA960..0xA97F || c in 0xAC00..0xD7FF || c in 0xF900..0xFAFF || c in 0x16FE0..0x18D7F || c in 0x1AFF0..0x1B16F ||
            c in 0x20000..0x3FFFF

        /** An inline box that is the containing block of its absolute descendants (NNDocument.inlineContainingBlock). */
        fun isPositioned(s: NNComputedStyle): Boolean = (s[NNProp.position].keyword ?: "static") != "static"
        /** The language of an element: its own `lang` or its nearest ancestor's (an empty value: unknown). */
        fun language(element: NNElement?): String? {
            var e = element
            while (e != null) { e.styleAttribute("lang")?.let { return it.ifEmpty { null } }; e = e.parent }
            return null
        }
        /** `text-transform` of `s` (`previous`: the code point before it, for capitalize; -1: none). Case mapping is
         *  language-sensitive (CSS Text 3 §2.1): the content language's SpecialCasing rules where it has some (Turkish and
         *  Azeri dotted / dotless i, Lithuanian dots above, Greek uppercase without accents but with a dialytika where it
         *  keeps two vowels apart), the default mapping elsewhere: ICU's, as Foundation (iOS's transform) and Blink map
         *  them (libcore's own `el` mapping dropped the dialytika too: ΘΕΙΚΟ for θεϊκό). */
        internal fun transform(s: String, mode: String?, previous: Int, lang: String? = null): String {
            val locale = lang?.substringBefore('-')?.substringBefore('_')?.takeIf { it in setOf("tr", "az", "lt", "el") }?.let { android.icu.util.ULocale(it) }
            return when (mode) {
                "uppercase" -> if (locale != null) android.icu.lang.UCharacter.toUpperCase(locale, s) else s.uppercase()
                "lowercase" -> if (locale != null) android.icu.lang.UCharacter.toLowerCase(locale, s) else s.lowercase()
                "capitalize" -> capitalize(s, previous)
                else -> s
            }
        }

        /** A run's style on the first line: what it inherited from the block is the ::first-line's (CSS Pseudo 4 §2.2.1):
         *  the properties no inline element between the block and the run declares ([declared]; NNInlineContent.swift
         *  onFirstLine). */
        internal fun onFirstLine(s: NNComputedStyle, fl: NNComputedStyle, declared: Long, fontScale: Double? = null): NNComputedStyle {
            val m = s.copy()
            for ((i, p) in NNComputedStyle.firstLineProps.withIndex()) {
                if (declared and (1L shl i) == 0L && p != NNProp.textDecorationLine) m[p] = fl[p]
            }
            // an em or percentage size declared between the block and the run: of the ::first-line's size (its parent there)
            val i = NNComputedStyle.firstLineProps.indexOf(NNProp.fontSize)
            val size = fl[NNProp.fontSize].number
            if (fontScale != null && fontScale != 1.0 && i >= 0 && declared and (1L shl i) != 0L && size != null) m[NNProp.fontSize] = NNStyleValue.Num(size * fontScale)
            return m
        }

        /** `text-transform: capitalize` (CSS Text 3 §2.1): the first letter of each word in titlecase, the rest unchanged.
         *  A word starts at a letter (a letter number and a circled letter too: `ⅰ`, `ⓐ`) where UAX #29 has a word boundary,
         *  as ICU's (Blink's): [continuesWord]; `previous` is the code point before the text (-1: none), as a word continues
         *  across inline elements. Combining marks and format characters belong to the character before them (WB4). The twin
         *  of NNInlineContent.swift `capitalize`. */
        internal fun capitalize(s: String, previous: Int): String {
            val out = StringBuilder(s.length)
            var prev = previous
            var beforePrev = -1
            var i = 0
            while (i < s.length) {
                val cp = s.codePointAt(i)
                i += Character.charCount(cp)
                if (isMark(cp) || Character.getType(cp) == Character.FORMAT.toInt() && cp != 0x200B) { out.appendCodePoint(cp); continue }
                if (Character.isAlphabetic(cp) && !continuesWord(prev, beforePrev)) {
                    if (cp <= 0xFFFF) out.append(cp.toChar().titlecase()) else out.appendCodePoint(Character.toTitleCase(cp))
                } else out.appendCodePoint(cp)
                beforePrev = prev
                prev = cp
            }
            return out.toString()
        }

        private fun isMark(cp: Int): Boolean {
            val t = Character.getType(cp)
            return t == Character.NON_SPACING_MARK.toInt() || t == Character.COMBINING_SPACING_MARK.toInt() || t == Character.ENCLOSING_MARK.toInt()
        }

        /** No word boundary after `prev` before a letter (UAX #29): after a letter (WB5; not an ideograph, kana or Hangul,
         *  which Blink's boundaries separate from other letters), a digit (WB10), `_` and the other connectors (WB13b); after
         *  an apostrophe or a MidLetter (`·`…) between letters (WB6–7: `don't`, Catalan `l·l`; not `1·e`). */
        private fun continuesWord(prev: Int, beforePrev: Int): Boolean {
            fun letter(c: Int) = (Character.isAlphabetic(c) || isMark(c)) && !ideographic(c)
            if (prev < 0) return false
            val t = Character.getType(prev)
            if (letter(prev) || t == Character.DECIMAL_DIGIT_NUMBER.toInt() || t == Character.CONNECTOR_PUNCTUATION.toInt()) return true
            return prev in midLetters && beforePrev >= 0 && letter(beforePrev)
        }

        /** UAX #29 MidLetter, MidNumLet and Single_Quote, as Chrome 158 has them: not `.` `:` U+FE55 U+FF0E U+FF1A (`node.js` is
         *  `Node.Js`). */
        private val midLetters = setOf(0x27, 0xB7, 0x387, 0x55F, 0x5F4, 0x2018, 0x2019, 0x2024, 0x2027, 0xFE13, 0xFE52, 0xFF07)

        /** The open and close marks of a `<q>` at this depth (port of NNInlineContent.swift `quotes`). */
        /** The index of a space that ends the text but for bidi closing controls (PDI, PDF) after it, else null. */
        internal fun spaceBeforeClosers(s: CharSequence): Int? {
            var i = s.length - 1
            while (i >= 0 && (s[i] == '\u2069' || s[i] == '\u202C')) i--
            return if (i >= 0 && i < s.length - 1 && s[i] == ' ') i else null
        }

        /** The first letter (CSS Pseudo 4 §2.3, as Chrome; ios/Runtime/DOM/NNInlineContent.swift `firstLetterRange`): the
         *  punctuation (P*) before it, with typographic spaces (Zs but U+0020) after a punctuation mark, the first letter, number or
         *  symbol with its combining marks (a grapheme cluster), and the punctuation after it but opening and dash
         *  punctuation (Ps, Pd), each possibly after typographic spaces other than U+0020 and U+00A0; spacing characters
         *  before it are skipped. [start, end), or null when the line starts with something else. `ends`: where the text's
         *  runs end (its text nodes and generated content): the first letter stays in the run it starts in, as Blink scans
         *  one text at a time (`“<b>abc</b>`, a `<q>`'s or a ::before's quote: the punctuation alone). */
        internal fun firstLetterRange(s: CharSequence, from: Int, ends: IntArray = IntArray(0)): Pair<Int, Int>? {
            val graphemes = java.text.BreakIterator.getCharacterInstance()
            graphemes.setText(s.toString())
            fun next(i: Int): Int = graphemes.following(i).let { if (it == java.text.BreakIterator.DONE) s.length else it }
            fun type(i: Int): Int = Character.getType(Character.codePointAt(s, i))
            fun punctuation(t: Int) = t == Character.START_PUNCTUATION.toInt() || t == Character.END_PUNCTUATION.toInt() ||
                t == Character.INITIAL_QUOTE_PUNCTUATION.toInt() || t == Character.FINAL_QUOTE_PUNCTUATION.toInt() || t == Character.OTHER_PUNCTUATION.toInt() ||
                t == Character.CONNECTOR_PUNCTUATION.toInt() || t == Character.DASH_PUNCTUATION.toInt()
            var i = from
            while (i < s.length && (s[i] == ' ' || s[i] == '\u2060' || s[i] == '\u200B' || s[i] == '\u00A0')) i++
            val begin = i
            val limit = minOf(s.length, ends.filter { it > begin }.minOrNull() ?: s.length)
            var marks = false
            while (i < limit && (punctuation(type(i)) || marks && type(i) == Character.SPACE_SEPARATOR.toInt() && s[i] != ' ')) { marks = true; i = next(i) }
            if (i >= limit && marks) return begin to i // punctuation alone in its text
            if (i >= s.length || s[i] == '\uFFFC') return null // an atomic inline first: no first letter (CSS Pseudo 4 §2.3.1)
            when (type(i)) {
                Character.UPPERCASE_LETTER.toInt(), Character.LOWERCASE_LETTER.toInt(), Character.TITLECASE_LETTER.toInt(),
                Character.MODIFIER_LETTER.toInt(), Character.OTHER_LETTER.toInt(), Character.DECIMAL_DIGIT_NUMBER.toInt(),
                Character.LETTER_NUMBER.toInt(), Character.OTHER_NUMBER.toInt(), Character.MATH_SYMBOL.toInt(),
                Character.CURRENCY_SYMBOL.toInt(), Character.MODIFIER_SYMBOL.toInt(), Character.OTHER_SYMBOL.toInt() -> i = next(i)
                else -> return null
            }
            while (i < limit) {
                var j = i
                while (j < limit && type(j) == Character.SPACE_SEPARATOR.toInt() && s[j] != ' ' && s[j] != '\u00A0') j = next(j)
                if (j >= limit) break
                val t = type(j)
                if (!punctuation(t) || t == Character.START_PUNCTUATION.toInt() || t == Character.DASH_PUNCTUATION.toInt()) break
                i = next(j)
            }
            return begin to i
        }

        private const val NBSP = " "

        /** `vertical-align` of an inline-level box of style `st` on a line of a box of style `parent` (Blink's values, as
         *  iOS's NNLineBox.align): its kind (NNIntrinsic.ALIGN_*) and value in CSS px: a raise (baseline, sub, super,
         *  lengths, percentages), the parent's x-height (middle), ascent (text-top) or descent (text-bottom). */
        fun verticalAlign(st: NNComputedStyle, parent: NNComputedStyle, fonts: NNFonts): Pair<Int, Float> {
            var kind = dev.nextnative.dom.NNIntrinsic.ALIGN_RAISE
            var value = 0f
            // a percentage is of the box's line height, its font's normal one under `line-height: normal` (Blink's
            // ComputedLineHeight; the Swift twin's NNLineBox.align and baselineShift)
            fun basis(): Double = st.lineHeightPx ?: fonts.metrics(fonts.paint(st)).let { (it.ascent + it.descent + it.leading) / fonts.density }.toDouble()
            when (val v = st[NNProp.verticalAlign]) {
                is NNStyleValue.Num -> value = v.value.toFloat()
                is NNStyleValue.Percent -> value = (v.value / 100 * basis()).toFloat()
                // `calc(50% + 25px)`, `calc(150% / 2 - 30px)` (CSS Values 4 §10.1): its percentages of the line height (the Swift twin: NNLineBox.align)
                is NNStyleValue.Lst -> value = (NNEnvLength.resolve(v, basis()) ?: 0.0).toFloat()
                is NNStyleValue.Keyword -> if (v.value != "baseline") {
                    val pf = parent.fontSize.toFloat()
                    val paint = fonts.paint(parent)
                    val m = fonts.metrics(paint)
                    when (v.value) {
                        "sub" -> value = -(pf / 5 + 1)
                        "super" -> value = pf / 3 + 1
                        "middle" -> {
                            kind = dev.nextnative.dom.NNIntrinsic.ALIGN_MIDDLE
                            val r = android.graphics.Rect()
                            paint.getTextBounds("x", 0, 1, r)
                            value = -r.top / fonts.density
                        }
                        "text-top" -> { kind = dev.nextnative.dom.NNIntrinsic.ALIGN_TEXT_TOP; value = m.ascent / fonts.density }
                        "text-bottom" -> { kind = dev.nextnative.dom.NNIntrinsic.ALIGN_TEXT_BOTTOM; value = m.descent / fonts.density }
                        "top" -> kind = dev.nextnative.dom.NNIntrinsic.ALIGN_TOP
                        "bottom" -> kind = dev.nextnative.dom.NNIntrinsic.ALIGN_BOTTOM
                    }
                }
                else -> {}
            }
            return Pair(kind, value)
        }

        /** The line box of a block container's strut (its font and line height): CSS px above and below the baseline. */
        fun strut(block: NNComputedStyle, fonts: NNFonts): Pair<Float, Float> {
            val m = fonts.metrics(fonts.paint(block))
            val lh = block.lineHeightPx
            val height = if (lh != null) (lh * fonts.density).toFloat() else m.ascent + m.descent + m.leading
            val above = floor((height - m.ascent - m.descent) / 2) + m.ascent
            return Pair(above / fonts.density, (height - above) / fonts.density)
        }
    }
}

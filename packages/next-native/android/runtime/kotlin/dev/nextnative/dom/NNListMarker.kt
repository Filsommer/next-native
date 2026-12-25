// List item markers (`display: list-item`), the port of ios/Runtime/DOM/NNListMarker.swift (lockstep): the text of the
// marker (counter styles, string markers, `::marker` `content`), its ordinal (`<ol start reversed>`, `<li value>`), and
// the drawing of an `outside` marker, placed left of the item on its first line's baseline as Chrome places it: Blink
// adds the marker to the list item's fragment at a negative inline offset from its border box, so the item's own padding
// and border do not move it. Chrome (LayoutNG ListMarker, ListMarkerPainter) paints disc, circle and square as shapes,
// not glyphs: a square of `(ascent·2/3 + 1) / 2` px (integer math on the font's ascent), `3·(ascent − ascent·2/3) / 2` px
// below the top of the marker's ascent, whose box starts `ascent·2/3 + 8` px before the item's border box (outside) or
// 1 px before the content, 2 px wider than the shape and followed by 1em (inside); counters and strings end at the border
// box's start (outside) or are text with the content (inside, NNInlineContent.appendMarker). The disclosure triangles of
// `<summary>` (disclosure-closed/open) fill Chrome's canonical paths in a 0.66em square standing on the baseline,
// `0.66em + 8` px before the border box (outside) or at the content's start, followed by 0.4em (inside). The shapes'
// integer math is on the CSS-px ascent and their fixed pixels (8, 1, 2) are CSS px (corpus-gaps-5); an inside image
// marker's padding (Blink's kCMarkerPaddingPx, 7) and the line an outside image marker reserves are device px, as Chrome
// 157 at DSF 3 lays them out (layout-small-crashes: 2.33 CSS px; iOS keeps 7 CSS px, WebKit's).

package dev.nextnative.dom

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.text.TextPaint
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNColors
import dev.nextnative.style.NNCSSText
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNCounter
import dev.nextnative.style.NNCounters
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import dev.nextnative.text.NNFonts
import kotlin.math.floor

internal object NNListMarker {
    /** What a list item shows: text, or a shape (disc, circle, square, a disclosure triangle). */
    enum class Shape {
        DISC, CIRCLE, SQUARE, DISCLOSURE_CLOSED, DISCLOSURE_OPEN;
        val isDisclosure: Boolean get() = this == DISCLOSURE_CLOSED || this == DISCLOSURE_OPEN
        /** Chrome's canonical disclosure triangles in a unit square (closed points right, open points down): x, y pairs. */
        val polygon: FloatArray? get() = when (this) {
            DISCLOSURE_CLOSED -> floatArrayOf(0f, 0f, 0.86f, 0.5f, 0f, 1f)
            DISCLOSURE_OPEN -> floatArrayOf(0f, 0.07f, 0.5f, 0.93f, 1f, 0.07f)
            else -> null
        }
    }

    /** `image`: `list-style-image` or a `content` image, the marker is the image (an outside marker draws it,
     *  NNMarkerDraw; an inside one is an inline image, NNDocument.markerImage). `url`: the content's image (null: the
     *  list-style-image). */
    data class Content(val text: String, val shape: Shape? = null, val image: Boolean = false, val url: String? = null)

    /** Chrome's symbol geometry for a font (device px): the shape's side, its top below the ascent line, and how far
     *  before the item's border box an outside marker's shape starts (its box starts 1 px earlier for disc/circle/square).
     *  Blink's integer arithmetic is in CSS px (the twin's points): done there, then scaled (in device px the `+ 7` and
     *  the rounding were 1/density of Chrome's: portfolio's discs 4.7 CSS px right, corpus-gaps-5). */
    fun symbolMetrics(shape: Shape, m: NNFonts.Metrics, sizePx: Float, density: Float): FloatArray {
        val ascent = Math.round(m.rawAscent / density)
        if (shape.isDisclosure) {
            val side = floor(sizePx / density * 0.66f * 64) / 64 // a LayoutUnit
            return floatArrayOf(side * density, (ascent - side) * density, (side + 8) * density)
        }
        val offset = ascent * 2 / 3
        return floatArrayOf((offset + 1) / 2 * density, 3 * (ascent - offset) / 2 * density, (offset + 7) * density)
    }

    /** A marker's text as laid out: an isolate in the `::marker`'s direction (the UA's `::marker { unicode-bidi:
     *  isolate }`), so a right-to-left counter (hebrew) keeps its suffix after it in a left-to-right item. */
    fun isolated(text: String, rtl: Boolean): String = (if (rtl) "\u2067" else "\u2066") + text + "\u2069"

    /** A marker's text between the bidi controls its `::marker`'s `unicode-bidi` stands for (the UA's `isolate`;
     *  `normal`: none, the marker's text takes part in the item's bidi paragraph). */
    fun isolated(text: String, style: NNComputedStyle): String {
        val c = dev.nextnative.text.NNBidi.controls(style) ?: return text
        return c.first + text + c.second
    }

    /** An inside marker's text as Chrome lays it out (NNListMarker.swift `collapsed`): its white space collapses as the
     *  line's does (a run of spaces, tabs and line feeds is one space, none at the line's start). */
    fun collapsed(text: String): String {
        if (text.none { it == ' ' || it == '\t' || it == '\n' || it == '\r' }) return text
        val out = StringBuilder()
        var space = true // at the line's start
        for (c in text) {
            if (c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\u000C') { if (!space) out.append(' '); space = true }
            else { out.append(c); space = false }
        }
        return out.toString()
    }

    /** An outside marker's text with each tab as the spaces that reach the next multiple of `tab-size` from the
     *  marker's start (CSS Text 3 §4.2; whole spaces: the marker is drawn as one run). */
    fun outsideText(text: String, style: NNComputedStyle, paint: android.graphics.Paint): String {
        if (!text.contains('\t')) return text
        val space = paint.measureText(" ")
        val interval = when (val t = style[NNProp.tabSize]) {
            is NNStyleValue.Multiplier -> (t.value * space).toFloat()
            is NNStyleValue.Num -> (t.value * paint.textSize / style.fontSize).toFloat() // px → device px
            else -> 8 * space
        }
        val out = StringBuilder()
        for ((i, piece) in text.split('\t').withIndex()) {
            if (i > 0 && space > 0) {
                val x = paint.measureText(out.toString())
                var next = if (interval > 0) (kotlin.math.floor(x / interval) + 1) * interval else x
                if (interval > 0 && next - x < space / 2) next += interval
                repeat(maxOf(1, Math.round((next - x) / space))) { out.append(' ') }
            }
            out.append(piece)
        }
        return out.toString()
    }

    /** The marker of a list item `el` with computed style `item`, ordinal `ordinal` and `::marker` style `marker`: its
     *  `content` (CSS Lists 3 §3.2: strings, counters from the item's counters `counters`, else the list-item counter at
     *  `ordinal`; `none`: no marker), or with `normal` the list-style-type's. */
    fun content(item: NNComputedStyle, marker: NNComputedStyle, ordinal: Int, el: NNElement, counters: List<NNCounter>? = null): Content? {
        val c = marker[NNProp.content]
        val k = (c as? NNStyleValue.Keyword)?.value
        if (k == "none") return null
        if (k != "normal" && c != null) {
            val list = counters ?: listOf(NNCounter("list-item", el, null, ordinal.toLong()))
            // an image alone is the marker's image (with text around it, the text: one box per marker)
            if (NNGeneratedContent.hasImages(c)) {
                val seg = NNGeneratedContent.segments(c, el, marker, list)
                val only = seg.singleOrNull()
                if (only is NNGeneratedContent.Segment.Image) return Content("", image = true, url = only.url)
            }
            val text = NNGeneratedContent.text(c, el, marker, list)
            return if (text.isEmpty()) null else Content(text)
        }
        // list-style-image (§3.3) instead of the counter style
        if ((marker[NNProp.listStyleImage] as? NNStyleValue.Lst)?.items?.any { it is NNStyleValue.Obj } == true) return Content("", image = true)
        val type = (item[NNProp.listStyleType] as? NNStyleValue.Keyword)?.value ?: return null
        if (type == "none") return null
        unquote(type)?.let { return Content(it) }
        return when (type) {
            "disc" -> Content("• ", Shape.DISC)
            "circle" -> Content("◦ ", Shape.CIRCLE)
            "square" -> Content("▪ ", Shape.SQUARE)
            "disclosure-closed" -> Content("▸ ", Shape.DISCLOSURE_CLOSED)
            "disclosure-open" -> Content("▾ ", Shape.DISCLOSURE_OPEN)
            else -> Content(dev.nextnative.style.NNCounterStyle.marker(type, ordinal)) // prefix, the counter, suffix
        }
    }

    /** A counter value in a counter style (style/NNCounterStyle: predefined or the page's @counter-style; an unknown
     *  style is decimal). */
    fun counter(type: String, n: Int): String = dev.nextnative.style.NNCounterStyle.text(type, n)

    /** A string the converter kept JSON-quoted (`"\"→ \""`), else null (a counter style name). */
    fun unquote(k: String): String? {
        if (!k.startsWith("\"")) return null
        return (NNCSSText.tokenize(k).firstOrNull()?.firstOrNull() as? NNCSSText.Token.Str)?.text
    }

    /** Ordinals of the list items among `items` (a list container's layout children): `<ol start>` (default 1, or the
     *  item count when `reversed`), counting down when `reversed`, `<li value>` restarting the count. null for children
     *  that are not list items. */
    fun ordinals(list: NNElement, items: List<NNElement>): List<Int?> {
        fun isItem(e: NNElement) = !e.isText && e.style?.listItem == true
        val numbers = ordinalsOfValues(list, items.filter(::isItem).map { it.props["value"] }).iterator()
        return items.map { if (isItem(it)) numbers.next() else null }
    }

    fun isList(el: NNElement) = el.tag == "ol" || el.tag == "ul" || el.tag == "menu"

    /** A list item's list owner (HTML §4.4.8, as Blink numbers items): its nearest ancestor `ol`/`ul`/`menu`, none past
     *  an element with style containment (CSS Contain 2 §3.3). */
    fun owner(item: NNElement): NNElement? {
        var p = item.styleParentElement
        while (p != null) {
            if (isList(p)) return p
            if (p.style?.styleContained == true) return null
            p = p.styleParentElement
        }
        return null
    }

    /** The number of list items a list owns (a reversed list counts down from it). */
    fun ownedItems(list: NNElement): Int = list.styleChildElements.sumOf { c ->
        val cs = c.style
        if (cs == null || cs.display == "none") 0
        else (if (cs.listItem) 1 else 0) + (if (isList(c) || cs.styleContained) 0 else ownedItems(c))
    }

    /** The first ordinal of a list with `items` list items (`<ol start>`, else 1, or the item count when `reversed`) and
     *  whether it counts down. */
    fun start(list: NNElement, items: Int): Pair<Long, Boolean> {
        val ol = list.tag == "ol"
        val r = list.props["reversed"]
        val reversed = ol && r != null && r != NNValue.Null && r != NNValue.Undefined && r.bool != false
        return Pair((if (ol) int(list.props["start"]) else null) ?: (if (reversed) items.toLong() else 1L), reversed)
    }

    /** Ordinals of list items whose `value` attributes are `values` (null: none), in order (32-bit, as counters). */
    fun ordinalsOfValues(list: NNElement, values: List<NNValue?>): List<Int> {
        var (next, reversed) = start(list, values.size)
        return values.map { value ->
            int(value)?.let { next = it }
            val n = NNCounters.clamp(next).toInt()
            next += if (reversed) -1 else 1
            n
        }
    }

    fun int(v: NNValue?): Long? = NNCounters.htmlInteger(v)
}

/** An `outside` marker of a list item's box (NNBox.marker): what main draws left of the item's border box, in the box's
 *  coordinates (device px), placed on its first line's baseline after each layout (NNBox.applyLayout). Immutable once
 *  placed: a new placement is a new object (main reads it without locks). */
internal class NNMarkerDraw(
    @JvmField val content: NNListMarker.Content,
    @JvmField val paint: TextPaint,
    @JvmField val color: Int,
    /** Ascent and descent of the marker's font, the text's (or shape's) width, the shape's side and its top below the
     *  ascent line, and where the marker starts relative to the item's border box (negative: to its left), device px. */
    @JvmField val ascent: Float,
    @JvmField val descent: Float,
    @JvmField val width: Float,
    @JvmField val side: Float,
    @JvmField val shapeTop: Float,
    @JvmField val inlineStart: Float,
    /** The baseline in the box (device px; NaN: not placed yet). */
    @JvmField val baseline: Float = Float.NaN,
    /** `list-style-image`: the image laid out at the marker's size (`width` × `side`), drawn by the view's image layers
     *  (NNBoxView); `imageValue` the computed value it is from. */
    @JvmField val image: dev.nextnative.render.NNBackgroundDraw? = null,
    @JvmField val imageValue: NNStyleValue? = null,
    /** The text as drawn (NNListMarker.isolated: in the `::marker`'s direction). */
    @JvmField val text: String = content.text,
    /** An rtl item's: the marker is right of its border box (`start` mirrored about the box, `inlineStart` as placed). */
    @JvmField val rtl: Boolean = false,
    /** Where the marker starts relative to the item's border box's inline-start edge, as for ltr. */
    @JvmField val start: Float = inlineStart,
    /** Device px per CSS px (a circle's 1 px stroke). */
    @JvmField val density: Float = 1f,
) {
    /** On the baseline `baseline` of an item `boxWidth` device px wide. */
    fun placed(baseline: Float, boxWidth: Float): NNMarkerDraw {
        val x = if (rtl) boxWidth - start - (if (content.shape != null) side else width) else start
        return if (baseline == this.baseline && x == inlineStart) this else
            NNMarkerDraw(content, paint, color, ascent, descent, width, side, shapeTop, x, baseline, image, imageValue, text, rtl, start, density)
    }

    /** Draws the same as `o`. */
    fun same(o: NNMarkerDraw?) = o != null && o.content == content && o.text == text && o.color == color && o.paint === paint &&
        o.baseline == baseline && o.inlineStart == inlineStart && o.image === image

    /** Draws in the item's view coordinates (Chrome's ListMarkerPainter: filled ellipse, 1 px stroked ellipse, filled
     *  square, the triangles' paths; text on the baseline). Main thread. */
    fun draw(canvas: Canvas) {
        if (baseline.isNaN() || color == 0 || content.image) return
        val shape = content.shape
        val p = drawPaint
        if (shape == null) {
            p.set(paint)
            p.color = color
            if ('\n' !in text) { canvas.drawText(text, inlineStart, baseline, p); return }
            // a preserved line feed (the UA's `::marker { white-space: pre }`) starts another line below (`1\a 2`)
            val fm = paint.fontMetrics
            val lh = Math.round(-fm.ascent) + Math.round(fm.descent) + Math.round(fm.leading).toFloat()
            text.split('\n').forEachIndexed { i, line -> canvas.drawText(line, inlineStart, baseline + i * lh, p) }
            return
        }
        val l = inlineStart
        val t = baseline - Math.round(ascent / density) * density + shapeTop // Blink rounds the ascent in CSS px
        p.reset()
        p.isAntiAlias = true
        p.color = color
        when (shape) {
            NNListMarker.Shape.DISC -> { p.style = Paint.Style.FILL; canvas.drawOval(l, t, l + side, t + side, p) }
            NNListMarker.Shape.CIRCLE -> {
                p.style = Paint.Style.STROKE
                p.strokeWidth = density // 1 CSS px
                val h = density / 2
                canvas.drawOval(l + h, t + h, l + side - h, t + side - h, p)
            }
            NNListMarker.Shape.SQUARE -> { p.style = Paint.Style.FILL; canvas.drawRect(l, t, l + side, t + side, p) }
            else -> {
                p.style = Paint.Style.FILL
                val poly = shape.polygon ?: return
                val path = Path()
                for (i in poly.indices step 2) {
                    val x = l + poly[i] * side
                    val y = t + poly[i + 1] * side
                    if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
                }
                path.close()
                canvas.drawPath(path, p)
            }
        }
    }

    companion object {
        private val drawPaint = TextPaint(Paint.ANTI_ALIAS_FLAG)

        /** The marker's look for its content and `::marker` style (device px), not placed yet. */
        fun make(content: NNListMarker.Content, style: NNComputedStyle, fonts: NNFonts, rtl: Boolean = style.isRTL): NNMarkerDraw {
            val paint = fonts.paint(style)
            val m = fonts.metrics(paint)
            val hidden = style[NNProp.visibility].keyword == "hidden"
            val color = if (hidden) 0 else NNColors.argb(style.colorMatrix.apply(style[NNProp.textFillColor].color ?: style.color)) // -webkit-text-fill-color too
            val shape = content.shape
            if (shape != null) {
                val s = NNListMarker.symbolMetrics(shape, m, paint.textSize, fonts.density)
                return NNMarkerDraw(content, paint, color, m.rawAscent, m.rawDescent, s[0], s[0], s[1], -s[2], rtl = rtl, density = fonts.density)
            }
            // the marker is a box of its own in the ::marker's direction (Blink's outside marker is a block): a mark of
            // that direction starts its paragraph, so an rtl marker's trailing space ends up left of `2.` (UAX #9 L1)
            val mark = if (style.isRTL) "\u200F" else "\u200E"
            val lines = content.text.split('\n').map { mark + NNListMarker.isolated(NNListMarker.outsideText(it, style, paint), style) }
            val text = lines.joinToString("\n")
            val w = lines.maxOf { paint.measureText(it) }
            return NNMarkerDraw(content, paint, color, m.rawAscent, m.rawDescent, w, 0f, 0f, -w, text = text, rtl = rtl) // ends where the content starts
        }
    }
}

// MARK: the document's side (NNDocument's extension in NNListMarker.swift)

/** Resolves a list item's `::marker` style (the item's rules with the marker state) while it shows a marker; true when
 *  it changed. */
internal fun NNDocument.resolveMarkerStyle(el: NNElement, rules: dev.nextnative.style.NNRuleSet, s: NNComputedStyle,
                                           containers: dev.nextnative.style.NNContainers): Boolean {
    var marker: NNComputedStyle? = null
    if (s.listItem && (s[NNProp.listStyleType] != NNStyleValue.Keyword("none") || s[NNProp.listStyleImage] != NNStyleValue.Keyword("none") ||
            rules.generates.contains(dev.nextnative.style.NNElementState.marker))) {
        marker = dev.nextnative.style.NNStyleResolver.compute(rules, table = styles, env = env,
            state = el.styleState, node = el, parent = s, containers = containers,
            pseudo = dev.nextnative.style.NNElementState.marker) // its entries only (as ::before's)
    }
    if (marker == el.markerStyle) return false
    el.markerStyle = marker
    return true
}

/** The ordinals of the list items among a container's layout children (`<ol start reversed>`, `<li value>`); an item
 *  whose ordinal changed has its marker text rebuilt. Only lists that show markers (Tailwind's preflight makes most
 *  lists `list-style: none`); every item still counts. A document that uses counters numbers them with the list-item
 *  counter (NNDocument.updateCounters). */
internal fun NNDocument.numberListItems(list: NNElement, children: List<NNElement>) {
    if (usesCounters || children.none { it.markerStyle != null }) return
    for ((child, ordinal) in children.zip(NNListMarker.ordinals(list, children))) {
        if (ordinal == null || child.listOrdinal == ordinal) continue
        child.listOrdinal = ordinal
        child.box?.textDirty = true
    }
}

/** The marker of an inline list item for its line (NNInlineContent.inlineMarker), set on the contexts of documents that
 *  have one. */
internal fun NNDocument.setInlineMarkers(content: dev.nextnative.text.NNInlineContent) {
    if (!usesInlineListItems) return
    content.inlineMarker = { el -> el.style?.let { markerContent(el, it) } }
}

/** The item shows an `inside` marker (text or image): its first line is inline content even when that is one
 *  inline-block (not the lone-atomic block path: the marker sits beside it; iOS's hasInsideMarker). */
internal fun NNDocument.hasInsideMarker(el: NNElement): Boolean {
    val s = el.style ?: return false
    if (!s.listItem || s[NNProp.listStylePosition] != NNStyleValue.Keyword("inside")) return false
    return markerContent(el, s) != null
}

/** The block's first line is inline content even when that is one inline-block: an `inside` marker sits beside it,
 *  or a text-indent moves it (CSS Text 3 §8.1: the lone-atomic block path has no indent; iOS's keepsFirstLine). */
internal fun NNDocument.keepsFirstLine(el: NNElement): Boolean {
    val v = el.style?.get(NNProp.textIndent)
    if (v != null && v != NNStyleValue.Num(0.0) && v != NNStyleValue.Percent(0.0)) return true
    return hasInsideMarker(el)
}

private fun markerContent(el: NNElement, s: NNComputedStyle): Pair<NNListMarker.Content, NNComputedStyle>? {
    if (!s.listItem) return null
    val marker = el.markerStyle ?: return null
    var content = NNListMarker.content(s, marker, el.listOrdinal ?: 1, el, el.markerCounters) ?: return null
    val mode = marker[NNProp.textTransform].keyword
    if (content.shape == null && mode != null && mode != "none") { // the UA's ::marker has none
        content = content.copy(text = dev.nextnative.text.NNInlineContent.transform(content.text, mode, -1))
    }
    return content to marker
}

/** The item's first line (its own text or its first run of inline content): an inside marker starts it, an outside
 *  marker's font makes it at least as tall above the baseline (Blink pushes the content down for a taller marker). An
 *  item starting with a block child does neither. */
internal fun NNDocument.addMarker(el: NNElement, s: NNComputedStyle, content: dev.nextnative.text.NNInlineContent) {
    val mc = markerContent(el, s)
    if (mc == null) { el.markerImage = null; return }
    val (marker, style) = mc
    if (s[NNProp.listStylePosition] == NNStyleValue.Keyword("inside")) {
        if (!marker.image) content.appendMarker(marker, style)
        else markerUrl(marker, style)?.let { u -> content.append(markerImage(el, style, u, marker.url != null)) }
    } else {
        content.reserveOutsideMarker(style)
        // an image stands on the baseline: the line is at least as tall above it (once it is read: backgroundLoaded)
        val u = if (marker.image) markerUrl(marker, style) else null
        val src = if (u != null && el.box != null) backgroundImage(el.box!!, u) else null
        if (src != null) {
            val d = density
            val default = (Math.round(fonts.metrics(fonts.paint(style)).rawAscent) / 2).toFloat() // device px: Chrome at DSF 3 (layout-small-crashes LAYOUT-16)
            src.natural.concrete(null, null, default / d, default / d)?.let { content.reserveOutsideMarker(it[1] * d) }
        }
    }
}

/** The address of a marker's image: the content's url, else the list-style-image's first layer's. */
private fun markerUrl(content: NNListMarker.Content, style: NNComputedStyle): String? = content.url
    ?: ((style[NNProp.listStyleImage] as? NNStyleValue.Lst)?.items?.firstOrNull() as? NNStyleValue.Obj)?.members?.let { o ->
        if (o["type"]?.keyword == "url") o["url"]?.keyword else null
    }

/** An inside image marker: an anonymous inline `<img>` of the item (Blink's LayoutListMarkerImage at its natural size),
 *  kept while the image stays the same; a list-style-image is followed by kCMarkerPaddingPx (InlineMarginsForInside). */
private fun NNDocument.markerImage(el: NNElement, marker: NNComputedStyle, url: String, isContent: Boolean): NNElement {
    val kept = el.markerImage
    val img = if (kept != null && (kept.props["src"] as? dev.nextnative.model.NNValue.Str)?.value == url) kept
        else NNElement(allocateNativeId(), "img", mapOf("src" to dev.nextnative.model.NNValue.Str(url)), null).also { it.parent = el; el.markerImage = it }
    val s = dev.nextnative.style.NNStyleResolver.compute(dev.nextnative.style.NNRuleSet(emptyList(), dev.nextnative.style.NNStyleDependency.none, emptyList()),
        table = styles, env = env, node = img, parent = marker)
    s[NNProp.display] = NNStyleValue.Keyword("inline-block") // an atomic inline, as the UA's img
    sizeContentImage(s, img)
    if (!isContent) s[NNProp.marginRight] = NNStyleValue.Num(7.0 / density) // 7 device px: Chrome 157 at DSF 3 leaves 2.33 CSS px (layout-small-crashes probe)
    if (img.style != s) { img.style = s; markRestyled(img) }
    return img
}

/** A `list-style-image` marker: the image laid out as a background layer (NNBackgroundDraw) at its natural size, else
 *  Blink's default (half the font's ascent, square), its bottom on the baseline and its end 7 CSS px before the item's
 *  border box (kCMarkerPaddingPx; the oracle at DSF 3 keeps Blink's constants in CSS px: corpus-gaps-5). A `url()` is read like a background image (the
 *  marker is drawn once it arrives: the flush after syncs it again). */
private fun NNDocument.imageMarker(content: NNListMarker.Content, marker: NNComputedStyle, box: NNBox, rtl: Boolean = marker.isRTL): NNMarkerDraw {
    // a content image is laid out as the list-style-image is
    val value = content.url?.let { u -> NNStyleValue.Lst(listOf(NNStyleValue.Obj(mapOf("type" to NNStyleValue.Keyword("url"), "url" to NNStyleValue.Keyword(u))))) }
        ?: marker[NNProp.listStyleImage]
    val style = if (content.url == null) marker else marker.copy().also { it[NNProp.listStyleImage] = value }
    val paint = fonts.paint(style)
    val d = density
    val url = markerUrl(content, style)
    val src = url?.let { backgroundImage(box, it) }
    val default = (Math.round(fonts.metrics(paint).rawAscent / d) / 2) * d
    // a 1em-ish square default object size (CSS Lists 3 §3.1; Blink's half ascent)
    val size = src?.natural?.concrete(null, null, default / d, default / d)
    val w = size?.let { it[0] * d } ?: default
    val h = size?.let { it[1] * d } ?: default
    val image = if (url != null && src == null) null else dev.nextnative.render.NNBackgroundDraw.of(style, w, h, d, { backgroundImage(box, it) },
        dev.nextnative.render.NNLayerProps.LIST_STYLE_IMAGE) { s, pw, ph -> backgroundSvg(s, pw, ph, d) }
    return NNMarkerDraw(content, paint, 0, h, 0f, w, h, 0f, -(w + if (content.url == null) 7 * d else 0f), image = image, imageValue = value, rtl = rtl, density = d) // a content image ends at the border box
}

/** An `outside` marker: drawn by the item's view, placed on its first line by NNBox.applyLayout. */
internal fun NNDocument.syncMarker(el: NNElement, box: NNBox, s: NNComputedStyle) {
    val k = box.kind
    val mc = if (s[NNProp.listStylePosition] == NNStyleValue.Keyword("inside") || k == NNBox.Kind.HOSTED || k == NNBox.Kind.IMAGE ||
        k == NNBox.Kind.CONTROL || k == NNBox.Kind.WEB) null else markerContent(el, s)
    if (mc == null) { box.marker = null; return }
    // the item's direction places it (right of an rtl item's box); the ::marker's own orders its text (`isolated`)
    val m = if (mc.first.image) imageMarker(mc.first, mc.second, box, s.isRTL) else NNMarkerDraw.make(mc.first, mc.second, fonts, s.isRTL)
    val old = box.marker
    if (old != null && old.content == m.content && old.color == m.color && old.paint === m.paint && old.width == m.width && old.side == m.side && old.rtl == m.rtl &&
        (old.image == null) == (m.image == null) && old.imageValue == m.imageValue) return
    box.marker = m
}

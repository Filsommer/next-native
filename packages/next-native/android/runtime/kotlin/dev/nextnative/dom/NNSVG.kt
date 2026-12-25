// The SVG engine, the Kotlin twin of ios/Runtime/DOM/NNSVG.swift: an svg element tree — the document's inline `<svg>`
// elements, live for React and CSS, or the elements an `<img src="x.svg">` file is parsed into (NNSVGFile) — becomes a
// drawing (render/NNVector.kt: NNSVGNode groups with transform, opacity, clip paths and masks; shapes with resolved
// paints: ARGB colors with the element's filter color matrix applied, gradients, patterns), in user units. Styles are the
// CSS cascade's (presentation attributes < author CSS < `style`, NNStyleResolver; inheritance as in SVG), read from each
// element's computed style. nn-core only (styles, fonts); NNSVGXML.parse runs anywhere.
//
// Drawn: svg (nested viewports), g, a, switch (its first child), use (+ symbol, svg), path, rect, circle, ellipse, line,
// polyline, polygon, text/tspan (x/y/dx/dy lists, text-anchor chunks, dominant-baseline, fonts from CSS; textPath: glyph
// clusters along its path or the shape it references, startOffset, side, pathLength), markers. Paint servers: linearGradient/radialGradient (units, gradientTransform, spreadMethod,
// focal point, stops, href inheritance) and pattern (units, content units, viewBox, patternTransform, href). clipPath
// (clipPathUnits, clip-rule, its own clip-path) and mask (maskUnits/maskContentUnits, luminance) by `clip-path`/`mask`,
// attributes or CSS. Filters (`filter`: <filter> graphs and CSS filter functions, render/NNSVGFilter.kt). Strokes: width,
// caps, joins, miter limit, dashes, non-scaling-stroke, paint-order, pathLength, textLength on <text>.
// Not drawn: foreignObject, text rotate, CSS animations of svg content elements.

package dev.nextnative.dom

import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.text.TextPaint
import dev.nextnative.flight.FlightJSON
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNColors
import dev.nextnative.render.NNSVGContextFrame
import dev.nextnative.render.NNSVGContextRef
import dev.nextnative.render.NNSVGFilter
import dev.nextnative.render.NNSVGFilterPrimitive
import dev.nextnative.render.NNSVGGeometry
import dev.nextnative.render.NNSVGGradient
import dev.nextnative.render.NNSVGMask
import dev.nextnative.render.NNSVGNode
import dev.nextnative.render.NNSVGPaint
import dev.nextnative.render.NNSVGPath
import dev.nextnative.render.NNSVGPathMeasure
import dev.nextnative.render.NNSVGPattern
import dev.nextnative.render.NNSVGShadow
import dev.nextnative.render.NNSVGShape
import dev.nextnative.render.NNVector
import dev.nextnative.style.NNCSSText
import dev.nextnative.style.NNColor
import dev.nextnative.style.NNColorMatrix
import dev.nextnative.style.colorFromOklab
import dev.nextnative.style.oklab
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNDecl
import dev.nextnative.style.NNFontFace
import dev.nextnative.style.NNInlineStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNRuleSet
import dev.nextnative.style.NNStyleDependency
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleResolver
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import dev.nextnative.text.NNFonts
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt
import kotlin.math.tan
import kotlin.math.floor
import kotlin.math.truncate

// MARK: - Attributes and lengths

object NNSVG {
    enum class Axis { X, Y, OTHER }

    fun string(e: NNElement, key: String): String? = when (val v = e.props[key]) {
        is NNValue.Str -> v.value
        is NNValue.Number -> FlightJSON.numberString(v.value)
        else -> null
    }

    /** `href`, else `xlink:href` (React's `xlinkHref`). */
    fun href(e: NNElement): String? = string(e, "href") ?: string(e, "xlinkHref") ?: string(e, "xlink:href")

    /** The id a `#id` reference or a `url(#id)` paint names. */
    /** A reference's URL (null: the same document) and fragment: `url(file.svg#a)`, `#a`, `sprites.svg#a`. */
    fun reference(text: String): Pair<String?, String>? {
        val id = referencedID(text) ?: return null
        var t = text.trim()
        if (t.startsWith("url(")) t = t.substring(4).trimStart(' ', '"', '\'')
        val url = t.substringBefore('#')
        return Pair(url.ifEmpty { null }, id)
    }

    /** The fragment of an image's URL (`stack.svg#icon`): the element the file's `:target` rules match (SVG 2 §16.1.3,
     *  "SVG stacks"); none for a `data:` URL (its `#` is the picture's own text). */
    fun urlFragment(url: String): String? = if (url.startsWith("data:", ignoreCase = true)) null else referencedID(url)

    fun referencedID(text: String): String? {
        var t = text.trim()
        if (t.startsWith("url(")) {
            val close = t.indexOf(')')
            if (close < 0) return null
            t = t.substring(4, close).trim(' ', '"', '\'')
        }
        val hash = t.indexOf('#')
        if (hash < 0) return null
        val raw = t.substring(hash + 1)
        // a percent-encoded fragment (URL §4.4)
        val id = if (raw.contains('%')) try { java.net.URLDecoder.decode(raw.replace("+", "%2B"), "UTF-8") } catch (e: Exception) { raw } else raw
        return id.ifEmpty { null }
    }

    /** A coordinate in objectBoundingBox space: `0.5`, `50%`, or an absolute length as its px number (`1in` is 96). */
    fun boxFraction(text: String): Float? {
        val t = text.trim()
        if (t.endsWith("%")) return fraction(t)
        return length(t, Axis.OTHER, 0f, 0f, 16f) ?: fraction(t)
    }

    /** Numbers of a list attribute (`points`, `viewBox`, `x="1 2 3"`): whitespace and commas separate. */
    fun numbers(text: String): FloatArray {
        val sc = NNSVGPath.Scanner(text)
        var out = FloatArray(8)
        var n = 0
        while (true) {
            val v = sc.number() ?: break
            if (n == out.size) out = out.copyOf(n * 2)
            out[n++] = v
        }
        return out.copyOf(n)
    }

    fun viewBox(e: NNElement): RectF? {
        val text = string(e, "viewBox") ?: return null
        val v = numbers(text)
        if (v.size != 4 || v[2] <= 0 || v[3] <= 0) return null
        return RectF(v[0], v[1], v[0] + v[2], v[1] + v[3])
    }

    /** A length (`10`, `10px`, `50%`, `1.5em`, `2mm`…) in user units: percentages of the viewport's width (`vw`), height
     *  (`vh`) or normalized diagonal, ems of `fontSize`, rems of `rem` (the root font size of the svg's document: its
     *  style table's, never a process-wide value, SPEC §15; an svg file is its own document, 16). null when it is not a
     *  length. */
    fun length(text: String, axis: Axis, vw: Float, vh: Float, fontSize: Float, rem: Float = 16f): Float? {
        val t = text.trim()
        // calc() (SVG 2: geometry attributes take CSS lengths; WPT filter-region-calc-001): px and % parts (NNCSSText.length)
        if (t.endsWith(")")) {
            val v = NNCSSText.tokenize(t).firstOrNull()?.firstOrNull()?.let { NNCSSText.length(it) }
            if (v != null) {
                val basis = when (axis) { Axis.X -> vw; Axis.Y -> vh; Axis.OTHER -> sqrt((vw * vw + vh * vh) / 2) }
                val l = (v as? NNStyleValue.Lst)?.items
                return when {
                    v is NNStyleValue.Num -> v.value.toFloat()
                    v is NNStyleValue.Percent -> v.value.toFloat() / 100 * basis
                    l != null && l.size == 2 && l[0] is NNStyleValue.Percent && l[1] is NNStyleValue.Num ->
                        (l[0] as NNStyleValue.Percent).value.toFloat() / 100 * basis + (l[1] as NNStyleValue.Num).value.toFloat()
                    else -> null
                }
            }
        }
        val sc = NNSVGPath.Scanner(t)
        val n = sc.number() ?: return null
        return when (t.substring(sc.i).lowercase()) {
            "", "px" -> n
            "%" -> when (axis) {
                Axis.X -> n / 100 * vw
                Axis.Y -> n / 100 * vh
                Axis.OTHER -> n / 100 * sqrt((vw * vw + vh * vh) / 2)
            }
            "em" -> n * fontSize
            "ex" -> n * fontSize / 2
            "rem" -> n * rem
            "pt" -> n * 4 / 3
            "pc" -> n * 16
            "in" -> n * 96
            "cm" -> n * 96 / 2.54f
            "mm" -> n * 96 / 25.4f
            "q" -> n * 96 / 101.6f
            else -> null
        }
    }

    /** A computed length (`stroke-width`, `stroke-dashoffset`, geometry properties): px, or a percentage of the
     *  viewport's width, height or diagonal (`axis`). */
    fun length(v: NNStyleValue, vw: Float, vh: Float, fontSize: Float, rem: Float = 16f, axis: Axis = Axis.OTHER): Float? = when (v) {
        is NNStyleValue.Num -> v.value.toFloat()
        is NNStyleValue.Percent -> when (axis) {
            Axis.X -> (v.value / 100).toFloat() * vw
            Axis.Y -> (v.value / 100).toFloat() * vh
            Axis.OTHER -> (v.value / 100).toFloat() * sqrt((vw * vw + vh * vh) / 2)
        }
        is NNStyleValue.Em -> (v.value * fontSize).toFloat()
        is NNStyleValue.Keyword -> length(v.value, axis, vw, vh, fontSize, rem)
        else -> null
    }

    /** A fraction of the bounding box (`objectBoundingBox` units): `0.5` or `50%`. */
    /** An opacity property's value: a number, or a percentage (`50%`, as a file's style attribute and sheets leave it). */
    fun opacity(v: NNStyleValue): Double = if (v is NNStyleValue.Percent) v.value / 100 else v.number ?: 1.0

    /** An SVG document's URL (a `data:image/svg+xml` URI, a .svg file): `<image>` and feImage draw its content. */
    fun isSVGSource(url: String): Boolean {
        val lower = url.lowercase()
        return lower.startsWith("data:image/svg") || (!lower.startsWith("data:") && lower.substringBefore('#').substringBefore('?').endsWith(".svg"))
    }

    fun fraction(text: String): Float? {
        val t = text.trim()
        if (t.endsWith("%")) return t.dropLast(1).trim().toFloatOrNull()?.let { it / 100 }
        return NNSVGPath.Scanner(t).number()
    }

    /** An `<angle>` in radians: a number (degrees) or deg, rad, grad, turn; null when it is none (an orient attribute). */
    fun angle(text: String): Float? {
        val t = text.trim().lowercase()
        for ((unit, k) in listOf("deg" to Math.PI / 180, "grad" to Math.PI / 200, "rad" to 1.0, "turn" to 2 * Math.PI)) {
            if (t.endsWith(unit)) return t.dropLast(unit.length).toDoubleOrNull()?.let { (it * k).toFloat() }
        }
        return t.toDoubleOrNull()?.let { (it * Math.PI / 180).toFloat() }
    }

    /** The conditional processing attributes (SVG 2 §5.8.4): an empty `requiredExtensions` or `systemLanguage` is false,
     *  and so is an extension other than the XHTML and MathML namespaces (Chrome's); a language list is not matched. */
    fun conditionsHold(e: NNElement): Boolean {
        string(e, "requiredExtensions")?.let { x ->
            val list = x.split(' ', '\t', '\n').filter { it.isNotEmpty() }
            if (list.isEmpty() || !list.all { it == "http://www.w3.org/1999/xhtml" || it == "http://www.w3.org/1998/Math/MathML" }) return false
        }
        string(e, "systemLanguage")?.let { if (it.isBlank()) return false }
        return true
    }

    /** An SVG `transform` list (`translate(10 10) scale(1.5) rotate(45 12 12) matrix(…) skewX(…)`, commas or spaces) as
     *  one transform: the functions apply right to left to a point, as nested coordinate systems. The attribute's own
     *  grammar (CSS Transforms 1 §7.1, SVG 1.1's transform list): numbers only, each function's argument count; a value
     *  that does not parse (`rotate(90 30%)`, `matrix(… 100mm)`, `translate(10px)`) is no transform at all, as Chrome. */
    fun transform(text: String): Matrix {
        val out = Matrix()
        val f = Matrix()
        var i = 0
        val len = text.length
        fun space() { while (i < len && (text[i] == ' ' || text[i] == '\t' || text[i] == '\n' || text[i] == '\r' || text[i] == '\u000c')) i++ }
        fun digits(): Boolean { val s = i; while (i < len && text[i] in '0'..'9') i++; return i > s }
        fun number(): Float? { // sign? (digits ('.' digits?)? | '.' digits) exponent?
            val s = i
            if (i < len && (text[i] == '+' || text[i] == '-')) i++
            var any = digits()
            if (i < len && text[i] == '.') { i++; any = digits() || any }
            if (!any) return null
            if (i < len && (text[i] == 'e' || text[i] == 'E')) {
                val e = i
                i++
                if (i < len && (text[i] == '+' || text[i] == '-')) i++
                if (!digits()) i = e
            }
            return text.substring(s, i).toDoubleOrNull()?.toFloat()
        }
        space()
        while (i < len) {
            val s = i
            while (i < len && (text[i] in 'a'..'z' || text[i] in 'A'..'Z')) i++
            val name = text.substring(s, i).lowercase()
            space()
            if (i >= len || text[i] != '(') return Matrix()
            i++
            val n = ArrayList<Float>(6)
            space()
            while (i < len && text[i] != ')') {
                if (n.isNotEmpty() && text[i] == ',') { i++; space() } // comma-wsp between arguments
                n.add(number() ?: return Matrix())
                space()
            }
            if (i >= len) return Matrix() // no `)`
            i++
            f.reset()
            when {
                name == "translate" && (n.size == 1 || n.size == 2) -> f.setTranslate(n[0], if (n.size > 1) n[1] else 0f)
                name == "scale" && (n.size == 1 || n.size == 2) -> f.setScale(n[0], if (n.size > 1) n[1] else n[0])
                name == "rotate" && n.size == 1 -> f.setRotate(n[0])
                name == "rotate" && n.size == 3 -> f.setRotate(n[0], n[1], n[2])
                name == "skewx" && n.size == 1 -> f.setSkew(tan(Math.toRadians(n[0].toDouble())).toFloat(), 0f)
                name == "skewy" && n.size == 1 -> f.setSkew(0f, tan(Math.toRadians(n[0].toDouble())).toFloat())
                name == "matrix" && n.size == 6 -> f.setValues(floatArrayOf(n[0], n[2], n[4], n[1], n[3], n[5], 0f, 0f, 1f))
                else -> return Matrix()
            }
            out.preConcat(f) // `A B`: B applies first
            space()
            if (i < len && text[i] == ',') { i++; space(); if (i >= len) return Matrix() } // comma-wsp between functions
        }
        return out
    }

    /** Size of an outer svg as Chrome sizes one whose CSS width or height is auto (a replaced element): its width/height
     *  attributes (absolute lengths), the viewBox's ratio for a missing one, else 300 × 150; a viewBox alone fills the
     *  available width. `exactWidth`: the CSS width is definite (`available`): the height follows from the ratio.
     *  `height` ≥ 0: the CSS height is definite: the width follows from the ratio (`h-8 w-auto` logos). `rem`: `length`'s. */
    /** A standalone SVG's natural dimensions (SVG 2 §8.2, CSS Images 3 §4.1): absolute `width` / `height` attributes (not
     *  percentages), the ratio of both, else the viewBox's (one side may be 0: a degenerate ratio, drawn as nothing). */
    fun natural(el: NNElement, rem: Float = 16f): dev.nextnative.render.NNNaturalSize {
        val font = el.style?.fontSize?.toFloat() ?: 16f
        fun attr(k: String): Float? {
            val t = string(el, k) ?: return null
            if (t.endsWith("%")) return null
            return length(t, Axis.OTHER, 0f, 0f, font, rem)?.let { maxOf(it, 0f) }
        }
        val w = attr("width")
        val h = attr("height")
        var rw: Float? = null
        var rh: Float? = null
        if (w != null && h != null && (w > 0f || h > 0f)) { rw = w; rh = h }
        else string(el, "viewBox")?.let { text ->
            val v = numbers(text)
            if (v.size == 4 && v[2] >= 0f && v[3] >= 0f && (v[2] > 0f || v[3] > 0f)) { rw = v[2]; rh = v[3] }
        }
        return dev.nextnative.render.NNNaturalSize(w, h, rw, rh)
    }

    fun intrinsicSize(el: NNElement, available: Float, exactWidth: Boolean = false, height: Float = -1f, rem: Float = 16f): FloatArray {
        val font = el.style?.fontSize?.toFloat() ?: 16f
        fun attr(k: String): Float? {
            val t = string(el, k) ?: return null
            if (t.endsWith("%")) return null
            return length(t, Axis.OTHER, 0f, 0f, font, rem)
        }
        val vb = viewBox(el)
        var w = attr("width")
        var h = attr("height")
        // one side 0 with a viewBox: a degenerate ratio, the viewBox's is taken (WPT svg-intrinsic-size-007, Chrome: 100 × 100
        // for width="100" height="0"); both 0 stay 0 × 0 (a sprite sheet's hidden svg)
        if (vb != null && (w == 0f) != (h == 0f)) { if (w == 0f) w = null else h = null }
        // the ratio: CSS `aspect-ratio` (it replaces the natural one, CSS Sizing 4 §5.1: WPT replaced-element-008's
        // 1/1 over a 5:1 viewBox), else the viewBox's, else the attributes'
        val css = el.style?.get(NNProp.aspectRatio)?.number?.takeIf { it > 0 }?.toFloat()
        // (a 0 side without a viewBox is no ratio: CSS Images 3 §5.1's degenerate ratio; WPT svg-no-ar-min-height-min-content)
        val ratio = css ?: vb?.let { it.width() / it.height() } ?: if (w != null && h != null && h > 0 && w > 0) w / h else null
        if (height >= 0) return floatArrayOf(ratio?.let { height * it } ?: w ?: 300f, height)
        if (exactWidth) return floatArrayOf(available, ratio?.let { available / it } ?: h ?: 150f)
        return when {
            w != null && h != null -> floatArrayOf(w, h)
            w != null -> floatArrayOf(w, ratio?.let { w / it } ?: 150f)
            h != null -> floatArrayOf(ratio?.let { h * it } ?: 300f, h)
            ratio == null -> floatArrayOf(300f, 150f)
            else -> {
                val aw = if (available.isFinite() && available < 1e7f) available else 300f
                floatArrayOf(aw, aw / ratio)
            }
        }
    }

    /** `a`, then `b` (null: identity). */
    internal fun then(a: Matrix?, b: Matrix?): Matrix? = when {
        a == null -> b
        b == null -> a
        else -> Matrix(a).apply { postConcat(b) }
    }

    /** A bounding-box transform: the unit square → `box`. */
    internal fun boxMatrix(box: RectF): Matrix = Matrix().apply { setValues(floatArrayOf(box.width(), 0f, box.left, 0f, box.height(), box.top, 0f, 0f, 1f)) }
}

// MARK: - Files

/** An SVG file (`<img src="x.svg">`, CSS backgrounds later) as elements and their computed styles: a small XML reader
 *  (NNSVGXML), attribute names as React names them, and the cascade from the file's own `<style>` sheets, presentation
 *  attributes and `style` attributes. nn-core (the style resolver). */
/** `target`: the fragment of the URL it was referenced by (`sprites.svg#rect`), the element `:target` matches
 *  (Selectors 4 §11.2; a file whose sheet has no `:target` rule is styled once for every fragment: `targeting`). */
class NNSVGFile(val root: NNElement, private val table: NNStyleTable?, private val env: NNStyleEnv,
                given: NNSVGSheet? = null, val target: String? = null) {
    val sheet: NNSVGSheet
    private val targeted = HashMap<String, NNSVGFile>()
    /** Where it was read from (resolved), for the references it makes to other files. */
    var source: String? = null
    private var ids: HashMap<String, NNElement>? = null

    /** The element with `id` (the first in document order), for references from other documents. */
    fun element(id: String): NNElement? {
        val map = ids ?: HashMap<String, NNElement>().also { map ->
            fun walk(e: NNElement) {
                NNSVG.string(e, "id")?.let { if (!map.containsKey(it)) map[it] = e }
                for (c in e.children) walk(c)
            }
            walk(root)
            ids = map
        }
        return map[id]
    }
    private val styles = java.util.IdentityHashMap<NNElement, NNComputedStyle>()

    init {
        sheet = given ?: run {
            val css = StringBuilder()
            fun collect(e: NNElement) {
                if (e.tag == "style") { for (c in e.children) c.text?.let { css.append(it) }; css.append('\n') }
                for (c in e.children) collect(c)
            }
            collect(root)
            NNSVGSheet(css.toString())
        }
        fun walk(e: NNElement, parent: NNComputedStyle?) {
            if (e.isText) return
            val s = style(e, parent, sheet, table, env, target)
            styles[e] = s
            for (c in e.children) walk(c, s)
        }
        walk(root, null)
    }

    /** An element's style under another parent (the instance of a `<use>`). */
    fun restyle(e: NNElement, parent: NNComputedStyle?): NNComputedStyle = style(e, parent, sheet, table, env, target)

    /** The file as referenced with the fragment `id`: itself, unless its sheet has `:target` rules and `id` is not its
     *  target; then a copy styled with `id` as the target (the same elements, cached per fragment). */
    fun targeting(id: String): NNSVGFile {
        if (!sheet.usesTarget || id == target) return this
        return targeted.getOrPut(id) { NNSVGFile(root, table, env, sheet, id).also { it.source = source } }
    }

    fun style(e: NNElement): NNComputedStyle? = styles[e]

    /** The fonts the file's text is drawn with: `base` (the document's) with the file's own `@font-face` faces
     *  (NNSVGSheet.fontFaces); `base` itself for a file without any. */
    fun fonts(base: NNFonts?): NNFonts? {
        if (sheet.fontFaces.isEmpty() || base == null) return base
        own?.let { if (it.first === base) return it.second }
        return base.adding(sheet.fontFaces).also { own = Pair(base, it) }
    }
    private var own: Pair<NNFonts, NNFonts>? = null

    companion object {
        private val EMPTY = NNRuleSet(emptyList(), NNStyleDependency.none, emptyList())

        /** An element's style under `parent`: its presentation attributes, the sheet's matching rules, its style attribute. */
        fun style(e: NNElement, parent: NNComputedStyle?, sheet: NNSVGSheet, table: NNStyleTable?, env: NNStyleEnv, target: String? = null): NNComputedStyle {
            val raw = HashMap<String, Any?>()
            for ((k, v) in e.props) if (v is NNValue.Str) raw[k] = v.value
            var fonts = table?.fonts ?: emptyMap()
            if (sheet.fontFaces.isNotEmpty()) fonts = fonts + sheet.fontFaces // the file's own faces: their names resolve
            var presentation = NNInlineStyle.presentation(raw, e.tag, fonts)
            // a nested svg: and the UA's `svg:not(:root) { overflow: hidden }` (SVG 2 §5.1; a document's from its UA sheet)
            if (e.tag == "svg" && e.parent.let { it != null && it.tag != "foreignObject" }) presentation = listOf(NNInlineStyle.svgOrigin) + NNInlineStyle.markerOverflow + presentation
            val rules = sheet.decls(e, fonts, target)
            var inline = rules.first
            NNSVG.string(e, "style")?.let { inline = inline + NNSVGSheet.decls(it, fonts) }
            inline = inline + rules.second
            val t = table ?: NNSVGSheet.table ?: return parent ?: NNComputedStyle.initial
            return NNStyleResolver.compute(EMPTY, inline = inline, table = t, env = env, node = e, parent = parent, presentation = presentation,
                rootVars = false)
        }
    }
}

/** The few CSS rules an SVG file's `<style>` holds (Illustrator's `.cls-1{fill:#231f20}`): compound selectors of a
 *  type, `#id`, `.class`es or `*` and `:target`, with descendant and child combinators; `!important`; at-rules skipped. */
class NNSVGSheet(css: String) {
    private class Compound(val tag: String?, val id: String?, val classes: List<String>, val target: Boolean = false)
    private class Part(val c: Compound, val child: Boolean) // `child`: joined to the previous part by `>`
    private class Decl(val name: String, val value: String, val important: Boolean)
    private class Rule(val parts: List<Part>, val specificity: Int, val order: Int, val decls: List<Decl>)
    private val rules = ArrayList<Rule>()
    /** The file's own `@font-face` faces by family (CSS Fonts 4 §4: an SVG document's style sheets are its own; an
     *  exported drawing embeds its font as a base64 `data:` URL): the first such `src` of each rule; weight and style
     *  descriptors; other sources and descriptors are not read. The Swift twin is NNSVGSheet.fontFaces. */
    val fontFaces = HashMap<String, MutableList<NNFontFace>>()
    /** Whether a rule has `:target`: the file's styles then depend on the fragment it is referenced by. */
    var usesTarget = false
        private set

    private fun fontFace(body: String) {
        var family: String? = null
        var src: String? = null
        var weight = 400.0..400.0
        var italic = false
        // `src` before `;` splitting: a data URL holds no `;` after its `base64,` but its header does
        var rest = body
        val at = rest.indexOf("url(", ignoreCase = true)
        val close = if (at >= 0) rest.indexOf(')', at + 4) else -1
        if (close >= 0) {
            val url = rest.substring(at + 4, close).trim('"', '\'', ' ', '\n', '\t')
            if (url.startsWith("data:", ignoreCase = true)) src = url
            rest = rest.substring(0, at) + rest.substring(close)
        }
        for (d in declarations(rest)) when (d.name) {
            "font-family" -> family = d.value.trim('"', '\'', ' ')
            "font-style" -> d.value.lowercase().let { italic = it.startsWith("italic") || it.startsWith("oblique") }
            "font-weight" -> {
                val w = d.value.lowercase().split(' ', '\t', '\n').filter { it.isNotEmpty() }
                    .map { if (it == "bold") 700.0 else if (it == "normal") 400.0 else it.toDoubleOrNull() ?: 400.0 }
                if (w.isNotEmpty()) weight = w.first()..maxOf(w.first(), w.last())
            }
        }
        if (family.isNullOrEmpty() || src == null) return
        fontFaces.getOrPut(family) { ArrayList() }.add(NNFontFace(weight, italic, listOf(src)))
    }

    init {
        if (css.isNotEmpty()) {
            val text = StringBuilder(css)
            while (true) { // comments
                val open = text.indexOf("/*")
                if (open < 0) break
                val close = text.indexOf("*/", open + 2).let { if (it < 0) text.length else it + 2 }
                text.delete(open, close)
            }
            var at = 0
            var order = 0
            while (true) {
                val open = text.indexOf("{", at)
                if (open < 0) break
                val selector = text.substring(at, open).trim()
                // the block, nested braces included (at-rules)
                var depth = 0
                var end = -1
                for (i in open until text.length) {
                    if (text[i] == '{') depth++ else if (text[i] == '}') { depth--; if (depth == 0) { end = i; break } }
                }
                if (end < 0) break
                val body = text.substring(open + 1, end)
                at = end + 1
                if (selector.equals("@font-face", ignoreCase = true)) { fontFace(body); continue }
                if (selector.startsWith("@")) continue
                val decls = declarations(body)
                for (sel in selector.split(',')) {
                    val parts = parse(sel.trim()) ?: continue
                    val spec = parts.sumOf { (if (it.c.id != null) 10000 else 0) + (it.c.classes.size + (if (it.c.target) 1 else 0)) * 100 + (if (it.c.tag != null) 1 else 0) }
                    if (parts.any { it.c.target }) usesTarget = true
                    rules.add(Rule(parts, spec, order, decls))
                    order++
                }
            }
        }
    }

    /** The declarations of the rules matching `e`, in cascade order; `!important` ones apart (they beat `style`). */
    fun decls(e: NNElement, fonts: Map<String, List<NNFontFace>>, target: String? = null): Pair<List<NNDecl>, List<NNDecl>> {
        if (rules.isEmpty()) return Pair(emptyList(), emptyList())
        val hits = rules.filter { matches(it.parts, it.parts.size, e, target) }.sortedWith(compareBy({ it.specificity }, { it.order }))
        val out = ArrayList<NNDecl>()
        val important = ArrayList<NNDecl>()
        for (r in hits) for (d in r.decls) {
            val list = NNInlineStyle.decls(camel(d.name), d.value, fonts)
            if (d.important) important.addAll(list) else out.addAll(list)
        }
        return Pair(out, important)
    }

    companion object {
        /** A table for files outside any document (no app styles): which properties inherit. */
        val table: NNStyleTable? by lazy {
            val inherited = listOf("color", "fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "textAlign",
                "visibility", "fill", "stroke", "fillOpacity", "fillRule", "strokeOpacity", "strokeWidth", "strokeLinecap",
                "strokeLinejoin", "strokeMiterlimit", "strokeDasharray", "strokeDashoffset", "clipRule", "markerStart",
                "markerMid", "markerEnd", "textAnchor", "dominantBaseline", "paintOrder", "colorInterpolationFilters", "direction", "textShadow")
            // a file is its own document: its rem is its root's initial font size
            val json = "{\"v\":1,\"rem\":16,\"inherited\":[${inherited.joinToString(",") { "\"$it\"" }}]}"
            try { NNStyleTable(json.toByteArray()) } catch (e: Exception) { null }
        }

        /** A `style` attribute's declarations. */
        fun decls(style: String, fonts: Map<String, List<NNFontFace>>): List<NNDecl> =
            declarations(style).flatMap { NNInlineStyle.decls(camel(it.name), it.value, fonts) }

        fun camel(s: String): String {
            if (s.indexOf('-') < 0) return s
            val out = StringBuilder(s.length)
            var upper = false
            for (c in s) {
                if (c == '-') { upper = out.isNotEmpty(); continue }
                out.append(if (upper) c.uppercaseChar() else c)
                upper = false
            }
            return out.toString()
        }

        private fun declarations(body: String): List<Decl> = body.split(';').mapNotNull { d ->
            val colon = d.indexOf(':')
            if (colon < 0) return@mapNotNull null
            val name = d.substring(0, colon).trim().lowercase()
            var value = d.substring(colon + 1).trim()
            val important = value.lowercase().endsWith("!important")
            if (important) value = value.dropLast(10).trim()
            if (name.isEmpty() || value.isEmpty()) null else Decl(name, value, important)
        }

        private fun parse(selector: String): List<Part>? {
            val out = ArrayList<Part>()
            var child = false
            for (whole in selector.replace(">", " > ").split(' ', '\t', '\n', '\r').filter { it.isNotEmpty() }) {
                if (whole == ">") { child = true; continue }
                var token = whole
                var target = false
                while (token.lowercase().endsWith(":target")) { target = true; token = token.dropLast(7) } // the only pseudo-class read
                if (token.isEmpty()) { out.add(Part(Compound(null, null, emptyList(), true), child)); child = false; continue }
                var tag: String? = null
                var id: String? = null
                val classes = ArrayList<String>()
                var i = 0
                fun word(): String {
                    val start = i
                    while (i < token.length && token[i] != '.' && token[i] != '#') i++
                    return token.substring(start, i)
                }
                if (token[0] != '.' && token[0] != '#') { val t = word(); if (t != "*") tag = t }
                while (i < token.length) {
                    val mark = token[i]
                    i++
                    val w = word()
                    if (w.isEmpty()) return null
                    if (mark == '.') classes.add(w) else id = w
                }
                val special = { s: String -> s.any { it == '[' || it == ']' || it == ':' || it == '(' || it == ')' } }
                if (tag?.let(special) == true || classes.any(special) || id?.let(special) == true) return null // attribute selectors, pseudo-classes
                out.add(Part(Compound(tag, id, classes, target), child))
                child = false
            }
            return out.ifEmpty { null }
        }

        private fun matches(c: Compound, e: NNElement, target: String?): Boolean {
            if (c.target && (target == null || NNSVG.string(e, "id") != target)) return false
            if (c.tag != null && c.tag != e.tag) return false
            if (c.id != null && NNSVG.string(e, "id") != c.id) return false
            if (c.classes.isNotEmpty()) {
                val mine = (NNSVG.string(e, "className") ?: "").split(' ', '\t', '\n').filter { it.isNotEmpty() }
                if (!c.classes.all { mine.contains(it) }) return false
            }
            return true
        }

        /** Whether `parts[0 until count]` matches `e` (its last part `e` itself). */
        private fun matches(parts: List<Part>, count: Int, e: NNElement, target: String?): Boolean {
            val last = parts[count - 1]
            if (!matches(last.c, e, target)) return false
            if (count == 1) return true
            var p = e.parent
            while (p != null) {
                if (matches(parts, count - 1, p, target)) return true
                if (last.child) return false
                p = p.parent
            }
            return false
        }
    }
}

/** A lenient XML reader for SVG files: returns the root `<svg>` element (elements, attributes, text, CDATA, character
 *  references; comments, processing instructions and the doctype skipped). Attribute names as React props: `class` →
 *  `className`, `xlink:href` → `xlinkHref`, `stroke-width` → `strokeWidth`. Any thread. */
object NNSVGXML {
    /** `anyRoot`: the document element whatever its name (a resource a `<use>` names: SVG 2 §5.6.3 takes the element
     *  by its id in any XML document); else only an `<svg>` root (pictures). */
    fun parse(text: String, anyRoot: Boolean = false): NNElement? {
        val s = text
        var i = 0
        val root = NNElement(0, "#document", emptyMap(), null)
        val stack = arrayListOf(root)
        fun isSpace(c: Char) = c == ' ' || c == '\t' || c == '\n' || c == '\r'
        fun skip(past: String) {
            val k = s.indexOf(past, i)
            i = if (k < 0) s.length else k + past.length
        }
        fun name(): String {
            val st = i
            while (i < s.length && !isSpace(s[i]) && s[i] != '>' && s[i] != '/' && s[i] != '=') i++
            return s.substring(st, i)
        }
        fun append(e: NNElement) {
            val parent = stack[stack.size - 1]
            parent.children.add(e)
            e.parent = parent
        }
        while (i < s.length) {
            if (s[i] != '<') { // text
                val st = i
                while (i < s.length && s[i] != '<') i++
                if (stack.size > 1) append(NNElement(0, NNElement.TEXT_TAG, emptyMap(), decode(s.substring(st, i))))
                continue
            }
            if (s.startsWith("<!--", i)) { skip("-->"); continue }
            if (s.startsWith("<![CDATA[", i)) {
                i += 9
                val st = i
                skip("]]>")
                if (stack.size > 1) append(NNElement(0, NNElement.TEXT_TAG, emptyMap(), s.substring(st, max(st, i - 3))))
                continue
            }
            if (s.startsWith("<?", i)) { skip("?>"); continue }
            if (s.startsWith("<!", i)) { // doctype, with an internal subset
                var depth = 0
                while (i < s.length) {
                    val c = s[i]
                    if (c == '[') depth++ else if (c == ']') depth-- else if (c == '>' && depth <= 0) { i++; break }
                    i++
                }
                continue
            }
            if (i + 1 < s.length && s[i + 1] == '/') { // end tag
                i += 2
                val n = local(name())
                skip(">")
                val k = stack.indexOfLast { it.tag == n }
                if (k > 0) while (stack.size > k) stack.removeAt(stack.size - 1)
                continue
            }
            i++
            val tag = local(name())
            val props = HashMap<String, NNValue>()
            var selfClosing = false
            while (i < s.length) {
                while (i < s.length && isSpace(s[i])) i++
                if (i >= s.length) break
                if (s[i] == '>') { i++; break }
                if (s[i] == '/') { selfClosing = true; i++; continue }
                val key = name()
                while (i < s.length && isSpace(s[i])) i++
                if (i >= s.length || s[i] != '=') { if (key.isEmpty()) i++; continue }
                i++
                while (i < s.length && isSpace(s[i])) i++
                if (i >= s.length) break
                val quote = s[i]
                val value: String
                if (quote == '"' || quote == '\'') {
                    i++
                    val st = i
                    while (i < s.length && s[i] != quote) i++
                    value = decode(s.substring(st, min(i, s.length)))
                    i++
                } else {
                    value = name()
                }
                attribute(key)?.let { props[it] = NNValue.Str(value) }
            }
            val el = NNElement(0, tag, props, null)
            append(el)
            if (!selfClosing) stack.add(el)
        }
        val svg = root.children.firstOrNull { !it.isText && (anyRoot || it.tag == "svg") } ?: return null
        svg.parent = null
        return svg
    }

    /** `svg:path` → `path`. */
    private fun local(n: String): String {
        val colon = n.lastIndexOf(':')
        return if (colon < 0) n else n.substring(colon + 1)
    }

    /** Attribute names as React props: `class` → `className`, `xlink:href` → `xlinkHref`, `stroke-width` → `strokeWidth`. */
    private fun attribute(n: String): String? = when (n) {
        "" -> null
        "class" -> "className"
        "xlink:href" -> "xlinkHref"
        "xml:space" -> "xmlSpace"
        else -> when {
            n.startsWith("xmlns") -> null
            n.contains(':') -> n
            n.contains('-') && !n.startsWith("data-") && !n.startsWith("aria-") -> NNSVGSheet.camel(n)
            else -> n
        }
    }

    /** Character references: the five XML entities and numeric ones. */
    fun decode(t: String): String {
        if (t.indexOf('&') < 0) return t
        val out = StringBuilder(t.length)
        var at = 0
        while (true) {
            val amp = t.indexOf('&', at)
            if (amp < 0) break
            out.append(t, at, amp)
            val semi = t.indexOf(';', amp)
            if (semi < 0 || semi - amp > 10) { out.append('&'); at = amp + 1; continue }
            val ent = t.substring(amp + 1, semi)
            when {
                ent == "lt" -> out.append('<')
                ent == "gt" -> out.append('>')
                ent == "amp" -> out.append('&')
                ent == "quot" -> out.append('"')
                ent == "apos" -> out.append('\'')
                ent.startsWith("#x") || ent.startsWith("#X") -> ent.substring(2).toIntOrNull(16)?.let { out.appendCodePoint(it) } ?: out.append("&$ent;")
                ent.startsWith("#") -> ent.substring(1).toIntOrNull()?.let { out.appendCodePoint(it) } ?: out.append("&$ent;")
                else -> out.append("&$ent;")
            }
            at = semi + 1
        }
        out.append(t, at, t.length)
        return out.toString()
    }
}

// MARK: - Building

/** Builds the drawing of an svg element tree. `style` gives an element's computed style (the document's, or a file's);
 *  `restyle` computes one under another parent (the instance of a `<use>`, which inherits from the `use` element).
 *  `colors`: the filter color matrix every color passes through. */
class NNSVGBuilder(
    private val root: NNElement,
    private val fonts: NNFonts?,
    private val colors: NNColorMatrix,
    style: (NNElement) -> NNComputedStyle?,
    /** Given the root of the `<use>` instance the element is in (selectors match in the instance's tree: SVG 2 §5.6). */
    restyle: (NNElement, NNComputedStyle?, NNElement?) -> NNComputedStyle?,
    /** Elements by id outside the svg (another svg's `<defs>`, a sprite sheet). */
    private val lookupOutside: ((String) -> NNElement?)? = null,
    /** The root font size of the svg's document (`NNSVG.length`). */
    private val rem: Float = 16f,
    /** Other files (`sprites.svg#a`, SVG 2 §5.6.3): the file at a URL as written, relative to the file whose element
     *  references it (null: the page); null while it loads (the document syncs the drawing again when it is there). */
    private val lookupFile: ((String, NNSVGFile?) -> NNSVGFile?)? = null,
    /** Pictures (feImage of a PNG or JPEG URL or `data:` URI), loaded like `lookupFile`'s files. */
    private val lookupImage: ((String, NNSVGFile?) -> android.graphics.Bitmap?)? = null,
    /** A CSS image (`mask-image: url(…)` on SVG content), resolved and read like `lookupFile`'s files (null while it
     *  loads), and its picture at w × h px (`sourceTile`). */
    private val lookupSource: ((String, NNSVGFile?) -> dev.nextnative.render.NNBackgroundSource?)? = null,
    private val sourceTile: ((dev.nextnative.render.NNBackgroundSource, Int, Int) -> android.graphics.Bitmap?)? = null,
    /** px per CSS px of the screen: CSS mask layers are drawn at it. */
    private val density: Float = 1f,
) {
    private val documentStyle = style
    private val documentRestyle = restyle
    /** The files whose elements this drawing uses, by their roots. */
    private val files = java.util.IdentityHashMap<NNElement, NNSVGFile>()
    private var ids: HashMap<String, NNElement>? = null
    /** The current viewport (percentages resolve against it). */
    private var vw = 300f
    private var vh = 150f
    private var depth = 0
    /** Elements being instantiated (use, pattern, marker, mask, clipPath references): no cycles. */
    private val active = java.util.Collections.newSetFromMap(java.util.IdentityHashMap<NNElement, Boolean>())
    /** Nodes keep the elements they were built from (hit testing: NNVector.elementAt). */
    var recordsElements = false
    /** The context element's fill and stroke (SVG 2 §13.2.2: the shape a marker is on, the `<use>` an instance is in),
     *  for `context-fill` / `context-stroke`. A context paint that is `currentcolor` (`fillCurrent`/`strokeCurrent`: its
     *  fill-/stroke-opacity) is the computed keyword: the color of the element that paints with it (as Chrome). */
    /** A paint server (`fillRef`/`strokeRef`: the context's own, or an outer context's it forwards) is set on each shape
     *  that takes it once the context's content is built (`resolve`). */
    private var contextPaint: ContextPaint? = null
    private class ContextPaint(val fill: NNSVGPaint?, val stroke: NNSVGPaint?, val fillCurrent: Double?, val strokeCurrent: Double?,
                               val fillRef: NNSVGContextRef?, val strokeRef: NNSVGContextRef?)

    private fun context(fill: NNSVGPaint?, stroke: NNSVGPaint?, s: NNComputedStyle, fillRef: NNSVGContextRef?, strokeRef: NNSVGContextRef?): ContextPaint {
        fun current(v: NNStyleValue, o: NNProp): Double? =
            if ((v as? NNStyleValue.Keyword)?.value?.equals("currentcolor", ignoreCase = true) == true) NNSVG.opacity(s[o]) else null
        return ContextPaint(fill, stroke, current(s[NNProp.fill], NNProp.fillOpacity), current(s[NNProp.stroke], NNProp.strokeOpacity), fillRef, strokeRef)
    }

    /** The context paint server `v` (context-fill / context-stroke) takes, if it is one. */
    private fun contextRef(v: NNStyleValue): NNSVGContextRef? = when ((v as? NNStyleValue.Keyword)?.value?.lowercase()) {
        "context-fill" -> contextPaint?.fillRef
        "context-stroke" -> contextPaint?.strokeRef
        else -> null
    }

    /** Sets the fill and stroke of the shapes under `nodes` that paint with `frame`'s servers, each mapped from the
     *  context element's user space into the shape's (`m`: the nodes' parent space → the context's; markers included). */
    private fun resolve(frame: NNSVGContextFrame, nodes: List<NNSVGNode>, m: Matrix) {
        for (n in nodes) {
            val t = Matrix(n.transform ?: Matrix()).apply { postConcat(m) }
            n.shape?.let { shape ->
                val inv = Matrix().also { t.invert(it) }
                shape.fillContext?.takeIf { it.frame === frame }?.let { r -> shape.fill = (if (r.fill) frame.fill else frame.stroke)?.mapped(inv) }
                shape.strokeContext?.takeIf { it.frame === frame && shape.lineWidth > 0 }?.let { r -> shape.stroke = (if (r.fill) frame.fill else frame.stroke)?.mapped(inv) }
                resolve(frame, shape.markers, t)
            }
            resolve(frame, n.children, t)
        }
    }

    /** The drawing for a viewport of `width` × `height` (the outer svg's box; percentages without a viewBox resolve
     *  against it). `key`: the raster cache's key for it. */
    /** `image`: an SVG image (`<img>`, a CSS background), whose outer svg's background color covers the viewport. */
    /** An SVG image whose root has no viewBox but a natural width and height draws them scaled to the viewport as a
     *  raster of that size would be (as Chrome; NNSVGBuilder.build on iOS). */
    fun build(width: Float, height: Float, key: Any? = null, image: Boolean = false): NNVector {
        var vb = NNSVG.viewBox(root)
        var par = NNSVG.string(root, "preserveAspectRatio")
        if (image && vb == null) {
            val n = NNSVG.natural(root)
            val nw = n.width; val nh = n.height
            if (nw != null && nh != null && nw > 0f && nh > 0f && (nw != width || nh != height)) { vb = RectF(0f, 0f, nw, nh); par = "none" }
        }
        // a zoomed inline svg without a viewBox: its user space (its contents are not zoomed: NNStyleResolver) × the
        // zoom, as Blink's LayoutSVGRoot (iOS NNSVGBuilder.build, lockstep; edge-logged-in-fix)
        val z = style(root)?.zoomFactor ?: 1.0
        if (!image && vb == null && z > 0 && z != 1.0) { vb = RectF(0f, 0f, (width / z).toFloat(), (height / z).toFloat()); par = "none" }
        if (vb != null) { vw = vb.width(); vh = vb.height() } else { vw = width; vh = height }
        var node = NNSVGNode()
        // a picture of an XML document whose root is not an svg draws nothing (its elements are for `<use>`)
        if (root.tag != "svg") return NNVector(node, null, null, key, floatArrayOf(width, height), 0)
        style(root)?.let { s ->
            node.children.addAll(children(root, s, false))
            // the outer svg's own url() clip-path (an HTML box's are NNSVGBoxEffects'; WPT clip-path-on-svg-004): in the
            // CSS box's user space, outside the viewBox (its inverse undoes the drawing's transform)
            referenced(s[NNProp.clipPath])?.takeIf { it.tag == "clipPath" }?.let { c ->
                val box = RectF(0f, 0f, width, height)
                val inverse = Matrix().also { vb?.let { v -> NNSVGGeometry.viewBoxTransform(v, par, box).invert(it) } }
                node.clips = node.clips + (clipPaths(c, box) ?: listOf(Path())).map { p -> Path(p).also { it.transform(inverse) } }
            }
            // the outer svg's url() filters (its filter functions are its box's color matrix)
            if (s[NNProp.filter].list?.any { (it.list?.firstOrNull() as? NNStyleValue.Keyword)?.value == "url" } == true) {
                filters(node, s, urlsOnly = true)?.let { f -> node = NNSVGNode().also { it.children.add(node); it.filters = f } }
            }
        }
        val background = if (!image) 0 else style(root)?.get(NNProp.backgroundColor)?.color?.takeIf { it.a > 0 }?.let { argb(it) } ?: 0
        return NNVector(node, vb, par, key, if (vb == null) floatArrayOf(width, height) else null, background)
    }

    private fun argb(c: NNColor): Int = NNColors.argb(if (colors.isIdentity) c else colors.apply(c))

    /** An HTML box's `url()` references (Filter Effects 1 §5, CSS Masking 1 §3.1, §7.1): a node the size of its border
     *  box carrying the filters, clip and mask they name, its user space in CSS px from the border box's corner
     *  (objectBoundingBox units and percentages: the border box). Its shape is the box filled white (the coverage of a
     *  clip or mask drawn alone); the caller puts the box's painting in `picture`. A url() of a missing or wrong element:
     *  the filter list is ignored, the clip-path too (§3.1), a mask hides the box (a transparent mask layer, §6.1). */
    fun box(s: NNComputedStyle, width: Float, height: Float): NNSVGNode? {
        vw = width; vh = height
        val rect = RectF(0f, 0f, width, height)
        val n = NNSVGNode(NNSVGShape(Path().apply { addRect(rect, Path.Direction.CW) }).apply { fill = NNSVGPaint.Solid(-1) })
        if (s[NNProp.filter].list?.any { (it.list?.firstOrNull() as? NNStyleValue.Keyword)?.value == "url" } == true) filters(n, s, urlsOnly = true)?.let { n.filters = it }
        referenced(s[NNProp.clipPath])?.takeIf { it.tag == "clipPath" }?.let { n.clips = clipPaths(it, rect) ?: listOf(Path()) }
        val mask = s[NNProp.mask]
        if (mask is NNStyleValue.Keyword && mask.value.startsWith("url(")) {
            val m = referenced(mask)?.takeIf { it.tag == "mask" }?.let { mask(it, rect) }
            if (m != null) n.mask = m else n.clips = n.clips + Path()
        }
        return if (n.filters.isEmpty() && n.clips.isEmpty() && n.mask == null) null else n
    }

    /** The SVG <mask> `id` over an HTML box of `width` × `height` (a mask layer's `url(#id)`, CSS Masking 1 §7.1): a
     *  white box under the mask, its region and units against the border box; null when `id` is no <mask>. */
    fun maskLayer(id: String, width: Float, height: Float): NNSVGNode? {
        vw = width; vh = height
        val rect = RectF(0f, 0f, width, height)
        val m = element(id)?.takeIf { it.tag == "mask" }?.let { mask(it, rect) } ?: return null
        return NNSVGNode(NNSVGShape(Path().apply { addRect(rect, Path.Direction.CW) }).apply { fill = NNSVGPaint.Solid(-1) }).also { it.mask = m }
    }

    // MARK: References

    fun element(id: String): NNElement? {
        val map = ids ?: HashMap<String, NNElement>().also { map ->
            fun walk(e: NNElement) {
                NNSVG.string(e, "id")?.let { if (!map.containsKey(it)) map[it] = e }
                for (c in e.children) walk(c)
            }
            walk(root)
            ids = map
        }
        return map[id] ?: lookupOutside?.invoke(id)
    }

    /** The element a reference names: `#id` in this document, `file.svg#id` in another file (relative to the file
     *  `from` is in, else the page). */
    fun element(reference: String, from: NNElement? = null): NNElement? {
        val (url, id) = NNSVG.reference(reference) ?: return null
        val owner = from?.let(::fileOf)
        if (url == null) return owner?.element(id) ?: element(id) // a file's own ids first
        val file = (loadFile(url, owner) ?: return null).targeting(id) // `:target` in the file matches the referenced element
        files[file.root] = file
        return file.element(id)
    }

    /** The root element of another file a `<use>` names without a fragment (`href="sprite.svg"`, SVG 2 §5.6.3). */
    private fun wholeFile(href: String, from: NNElement): NNElement? {
        val t = href.trim()
        if (t.isEmpty() || t.contains('#')) return null
        val file = loadFile(t, fileOf(from)) ?: return null
        files[file.root] = file
        return file.root
    }

    /** A file or picture by URL: `data:` URIs here (decoded once per process; exported SVGs embed their pictures so),
     *  others through the caller's loader. */
    private fun loadFile(url: String, owner: NNSVGFile?): NNSVGFile? =
        if (url.startsWith("data:") && lookupFile == null) NNSVGData.file(url) else lookupFile?.invoke(url, owner)

    private fun loadImage(url: String, owner: NNSVGFile?): android.graphics.Bitmap? =
        if (url.startsWith("data:") && lookupImage == null) NNSVGData.image(url) else lookupImage?.invoke(url, owner)

    /** The file an element belongs to (null: the document). */
    private fun fileOf(e: NNElement): NNSVGFile? {
        if (files.isEmpty()) return null
        var cur: NNElement? = e
        while (cur != null) { if (cur.parent == null) return files[cur]; cur = cur.parent }
        return null
    }

    /** Computed styles: the document's, or a file's own cascade for its elements. */
    private fun style(e: NNElement): NNComputedStyle? { val f = fileOf(e); return if (f != null) f.style(e) else documentStyle(e) }

    private fun restyle(e: NNElement, parent: NNComputedStyle?, instance: NNElement?): NNComputedStyle? {
        val f = fileOf(e)
        return if (f != null) f.restyle(e, parent) else documentRestyle(e, parent, instance)
    }

    private fun referenced(v: NNStyleValue): NNElement? {
        val k = (v as? NNStyleValue.Keyword)?.value ?: return null
        if (!k.startsWith("url(")) return null
        return element(reference = k)
    }

    /** Work nested inside references (`<use>`, markers, patterns, clips, masks, filters, an `<image>`'s SVG file):
     *  elements built there and references entered there. Nesting multiplies a file's elements past any proportion to it
     *  (10 uses of 10 uses, 9 deep: 10^9 rects from ~100 elements; an SVG showing itself), so a drawing does at most
     *  [MAX_NESTED_WORK] plus [NESTED_WORK_PER_ELEMENT] per element of its files (the document's and the ones it
     *  references): honest references grow with the file (matplotlib's scatter plot: a `<use>` per point, 25 000 of
     *  them; a drawing in `<defs>` shown by one `<use>`; an icon sheet: 416 uses of a 60-path symbol, 25 000 pieces from
     *  478 elements). Elements are counted when the base budget is first used up (and again for files loaded since).
     *  Swift twin: the same. */
    private var nestedWork = 0
    private var nestedAllowance = MAX_NESTED_WORK
    private val countedRoots = java.util.Collections.newSetFromMap(java.util.IdentityHashMap<NNElement, Boolean>())

    /** Whether one more piece of nested work fits (counted); top-level work always does. */
    private fun nestedWorkFits(): Boolean {
        if (depth == 0) return true
        if (nestedWork >= nestedAllowance) growNestedAllowance()
        if (nestedWork >= nestedAllowance) return false
        nestedWork++
        return true
    }

    /** Adds the elements of the files not counted yet (the document first) to the nested-work allowance. */
    private fun growNestedAllowance() {
        for (r in listOf(root) + files.keys) {
            if (!countedRoots.add(r)) continue
            val stack = ArrayDeque<NNElement>().apply { add(r) }
            var elements = 0
            while (stack.isNotEmpty()) { val e = stack.removeLast(); elements++; stack.addAll(e.children) }
            nestedAllowance += elements * NESTED_WORK_PER_ELEMENT
        }
    }

    private fun <T> guarded(e: NNElement, body: () -> T?): T? {
        if (depth >= 24 || active.contains(e) || !nestedWorkFits()) return null
        active.add(e)
        depth++
        try {
            return body()
        } finally {
            active.remove(e)
            depth--
        }
    }

    // MARK: Elements

    private fun styleOf(e: NNElement, parent: NNComputedStyle?, reparented: Boolean): NNComputedStyle? =
        if (reparented) restyle(e, parent, instances.lastOrNull()) else style(e)

    private fun children(e: NNElement, s: NNComputedStyle, reparented: Boolean): List<NNSVGNode> {
        if (e.tag == "switch") { // the first child it would render (conditional attributes are not evaluated)
            for (c in e.children) if (!c.isText) node(c, s, reparented)?.let { return listOf(it) }
            return emptyList()
        }
        return e.children.mapNotNull { if (it.isText) null else node(it, s, reparented) }
    }

    private fun node(e: NNElement, parent: NNComputedStyle?, reparented: Boolean): NNSVGNode? {
        if (!nestedWorkFits() || !NNSVG.conditionsHold(e)) return null
        val s = styleOf(e, parent, reparented) ?: return null
        if (s.display == "none") return null
        val n: NNSVGNode = when (e.tag) {
            "g", "a", "switch" -> NNSVGNode().also { it.children.addAll(children(e, s, reparented)) }
            in NNElement.WRAPPER_TAGS -> NNSVGNode().also { it.children.addAll(children(e, s, reparented)) } // a client component's island / slot inside the svg: transparent
            "svg" -> nestedViewport(e, s, reparented, null) ?: return null
            "use" -> use(e, s) ?: return null
            "path", "rect", "circle", "ellipse", "line", "polyline", "polygon" -> NNSVGNode(shape(e, s) ?: return null)
            "text" -> text(e, s, reparented)
            "image" -> image(e, s) ?: return null
            else -> return null // defs, symbol, paint servers, clipPath, mask, marker, style, title, desc, metadata, foreignObject…
        }
        ownTransform(e, s, { bounds(n) }, { paintBounds(n) })?.let { n.transform = NNSVG.then(n.transform, it) }
        decorate(n, e, s)
        if (recordsElements && !reparented) n.element = e
        return n
    }

    /** Opacity, clip-path and mask of an element's node. */
    /** An element's own transform, into its parent's user space (after a use element's x/y translation, SVG 2 §5.6.2):
     *  the transform attribute (the presentation attribute of `transform`, which CSS replaces) with the translate/rotate/
     *  scale properties, around transform-origin in the transform-box (CSS Transforms 1 §6, 2 §5); null: none. `fill` and
     *  `stroke`: the element's fill and stroke bounding boxes (fill-box, stroke-box). A nested `<svg>` has no 0 0 origin
     *  declaration: its attribute alone is applied as it is. */
    private fun ownTransform(e: NNElement, s: NNComputedStyle, fill: () -> RectF?, stroke: () -> RectF?): Matrix? {
        val attribute = NNSVG.string(e, "transform")?.let { NNSVG.transform(it) }
        if (dev.nextnative.render.NNTransform.isIdentity(s) && (attribute == null || e.tag == "svg")) return attribute
        val list = if ((s[NNProp.transform].list ?: emptyList()).isNotEmpty()) null else attribute?.let { m ->
            val v = FloatArray(9).also { m.getValues(it) }
            listOf(NNStyleValue.Lst(listOf(NNStyleValue.Keyword("matrix")) + listOf(v[Matrix.MSCALE_X], v[Matrix.MSKEW_Y], v[Matrix.MSKEW_X],
                v[Matrix.MSCALE_Y], v[Matrix.MTRANS_X], v[Matrix.MTRANS_Y]).map { NNStyleValue.Num(it.toDouble()) }))
        } ?: emptyList()
        val box = when (s[NNProp.transformBox].keyword) {
            "fill-box", "content-box" -> fill()
            "stroke-box", "border-box" -> stroke()
            else -> RectF(0f, 0f, vw, vh)
        } ?: RectF()
        return dev.nextnative.render.NNTransform.matrix(s, box.width(), box.height(), 1f, list)?.let { v ->
            Matrix().apply { setValues(v); preTranslate(-box.left, -box.top); postTranslate(box.left, box.top) }
        } ?: Matrix()
    }

    private fun decorate(n: NNSVGNode, e: NNElement, s: NNComputedStyle) {
        n.opacity = (s[NNProp.opacity].number ?: 1.0).toFloat().coerceIn(0f, 1f)
        filters(n, s)?.let { n.filters = it }
        val clip = s[NNProp.clipPath]
        val mask = s[NNProp.mask]
        val layers = s[NNProp.maskImage].list?.any { it is NNStyleValue.Obj } == true
        if (clip == NONE && mask == NONE && !layers) return
        val bbox = bounds(n) ?: RectF()
        // appended: a nested svg's viewport clip stays
        val clipRef = referenced(clip)?.takeIf { it.tag == "clipPath" }
        if (clipRef != null) n.clips = n.clips + (clipPaths(clipRef, bbox) ?: listOf(Path()))
        else if (clip is NNStyleValue.Keyword && clip.value != "none" && !clip.value.startsWith("url(")) {
            // a basic shape in the element's reference box (CSS Masking 1 §3.1: fill-box for content-box, padding-box and
            // fill-box, the stroke box for border-box (the default), margin-box and stroke-box, the viewport for view-box)
            val ref = when (dev.nextnative.render.NNClipShape.referenceBox(clip.value)) {
                "content-box", "padding-box", "fill-box" -> bbox
                "view-box" -> RectF(0f, 0f, vw, vh)
                else -> paintBounds(n) ?: RectF()
            }
            val zero = FloatArray(4)
            dev.nextnative.render.NNClipShape.path(clip.value, dev.nextnative.render.NNClipShape.Box(ref.width(), ref.height(), zero, zero, zero, FloatArray(8)))?.let { p ->
                p.offset(ref.left, ref.top)
                n.clips = n.clips + p
            }
        }
        val m = referenced(mask)?.takeIf { it.tag == "mask" }
        if (m != null) n.mask = mask(m, bbox) else if (layers) n.mask = layerMask(n, e, s, bbox)
    }

    /** CSS mask layers on SVG content (`mask-image` with its size, position, repeat, mode and composite: CSS Masking 1
     *  §6): laid out as an HTML box's (NNBackgroundDraw) against the `mask-origin` box and painted over the `mask-clip`
     *  box, both of the first layer (§6.5–6.6: fill-box for content-box and padding-box, stroke-box for border-box,
     *  view-box the viewport; `no-clip` the viewport too), into one picture whose alpha masks (luminance layers: their
     *  luminance as alpha; composited as NNBoxView.drawMask). null while a `url()` layer loads (drawn again then) or with
     *  no area. The twin of iOS's NNSVGBuilder.layerMask. */
    private fun layerMask(n: NNSVGNode, e: NNElement, s: NNComputedStyle, bbox: RectF): NNSVGMask? {
        fun box(p: NNProp): RectF? = when ((s[p].list?.firstOrNull() ?: s[p]).keyword) {
            "content-box", "padding-box", "fill-box" -> bbox
            "view-box", "no-clip" -> RectF(0f, 0f, vw, vh)
            else -> paintBounds(n)
        }
        val origin = box(NNProp.maskOrigin) ?: return null
        val clip = box(NNProp.maskClip) ?: return null
        if (origin.width() <= 0 || origin.height() <= 0 || clip.width() <= 0 || clip.height() <= 0) return null
        val area = clip.width() * clip.height() * density * density
        val k = if (area > 4096f * 4096f) density * sqrt(4096f * 4096f / area) else density
        var waiting = false
        // a `url(#m)` layer (Masking 1 §7.1): the <mask>'s coverage over the origin box (its region and units against the
        // element's bounding box, as `mask: url(#m)`), white where it lets the element show; w × h px
        fun coverage(id: String, w: Int, h: Int): android.graphics.Bitmap? {
            val m = element(id)?.takeIf { it.tag == "mask" }?.let { mask(it, bbox) } ?: return null
            val white = NNSVGNode(NNSVGShape(Path().apply { addRect(origin, Path.Direction.CW) }).apply { fill = NNSVGPaint.Solid(-1) }).also { it.mask = m }
            val b = android.graphics.Bitmap.createBitmap(w.coerceAtLeast(1), h.coerceAtLeast(1), android.graphics.Bitmap.Config.ARGB_8888)
            val c = android.graphics.Canvas(b)
            c.scale(w / origin.width(), h / origin.height())
            c.translate(-origin.left, -origin.top)
            dev.nextnative.render.NNSVGRenderer(c).node(white)
            return b
        }
        val draw = dev.nextnative.render.NNBackgroundDraw.of(s, origin.width() * k, origin.height() * k, k, { url ->
            if (url.startsWith("#")) dev.nextnative.render.NNBackgroundSource(url, dev.nextnative.render.NNNaturalSize(origin.width(), origin.height()), null)
            else lookupSource?.invoke(url, fileOf(e)) ?: run { waiting = true; null }
        }, dev.nextnative.render.NNLayerProps.MASK, floatArrayOf(clip.left - origin.left, clip.top - origin.top, clip.right - origin.left, clip.bottom - origin.top)) { src, w, h ->
            if (src.source.startsWith("#")) coverage(src.source.substring(1), w, h) else sourceTile?.invoke(src, w, h)
        }
        if (waiting || draw == null) return null
        val pw = Math.round(clip.width() * k).coerceAtLeast(1)
        val ph = Math.round(clip.height() * k).coerceAtLeast(1)
        val bitmap = android.graphics.Bitmap.createBitmap(pw, ph, android.graphics.Bitmap.Config.ARGB_8888)
        val c = android.graphics.Canvas(bitmap)
        c.translate((origin.left - clip.left) * k, (origin.top - clip.top) * k) // the layers' coordinates: the origin box's
        val modes = s[NNProp.maskMode].list.orEmpty().map { it.keyword }
        val composites = s[NNProp.maskComposite].list.orEmpty().map { it.keyword }
        fun item(l: List<String?>, i: Int) = if (l.isEmpty()) null else l[i % l.size]
        val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG or android.graphics.Paint.FILTER_BITMAP_FLAG)
        val tile = RectF()
        for ((j, l) in draw.layers.withIndex()) {
            val picture = l.bitmap ?: l.image?.let { sourceTile?.invoke(it, Math.round(l.w).coerceAtLeast(1), Math.round(l.h).coerceAtLeast(1)) }
            val shader = if (picture == null) l.gradient?.shader() ?: continue else null
            val mode = when (if (j == 0) "add" else item(composites, l.index) ?: "add") {
                "subtract" -> android.graphics.PorterDuff.Mode.SRC_OUT
                "intersect" -> android.graphics.PorterDuff.Mode.SRC_IN
                "exclude" -> android.graphics.PorterDuff.Mode.XOR
                else -> android.graphics.PorterDuff.Mode.SRC_OVER
            }
            val save = c.saveLayer(null, android.graphics.Paint().apply { xfermode = android.graphics.PorterDuffXfermode(mode) })
            if (item(modes, l.index) == "luminance") {
                c.saveLayer(null, android.graphics.Paint().apply { colorFilter = dev.nextnative.render.NNSVGRenderer.LUMINANCE_TO_ALPHA })
                c.drawColor(android.graphics.Color.BLACK)
            }
            c.clipRect(l.clip[0], l.clip[1], l.clip[2], l.clip[3])
            for (y in 0 until l.countY) for (x in 0 until l.countX) {
                val tx = l.x + x * l.stepX
                val ty = l.y + y * l.stepY
                tile.set(tx, ty, tx + l.w, ty + l.h)
                if (picture != null) { c.drawBitmap(picture, null, tile, paint); continue }
                c.save(); c.translate(tx, ty)
                paint.shader = shader
                c.drawRect(0f, 0f, l.w, l.h, paint)
                paint.shader = null
                c.restore()
            }
            c.restoreToCount(save)
        }
        val out = NNSVGMask()
        out.alpha = true // the layers' alpha (a luminance layer's luminance became its alpha)
        out.rect = RectF(clip)
        out.content.picture = bitmap
        out.content.pictureRect = RectF(clip)
        return out
    }

    /** A nested `<svg>`: a viewport at x/y of width/height (100% by default), its viewBox mapped into it, clipped to it. */
    private fun nestedViewport(e: NNElement, s: NNComputedStyle, reparented: Boolean, size: FloatArray?): NNSVGNode? {
        val font = s.fontSize.toFloat()
        fun len(k: String, axis: NNSVG.Axis, d: String) = NNSVG.length(NNSVG.string(e, k) ?: d, axis, vw, vh, font, rem = rem) ?: 0f
        val x = len("x", NNSVG.Axis.X, "0")
        val y = len("y", NNSVG.Axis.Y, "0")
        val w = size?.get(0) ?: len("width", NNSVG.Axis.X, "100%")
        val h = size?.get(1) ?: len("height", NNSVG.Axis.Y, "100%")
        if (w <= 0 || h <= 0) return null
        val rect = RectF(x, y, x + w, y + h)
        val ow = vw
        val oh = vh
        val vb = NNSVG.viewBox(e)
        if (vb != null) { vw = vb.width(); vh = vb.height() } else { vw = w; vh = h }
        val n = NNSVGNode()
        val content = NNSVGNode()
        content.transform = vb?.let { NNSVGGeometry.viewBoxTransform(it, NNSVG.string(e, "preserveAspectRatio"), rect) }
            ?: Matrix().apply { setTranslate(x, y) }
        content.children.addAll(children(e, s, reparented))
        vw = ow
        vh = oh
        n.children.add(content)
        // (hidden by default: the UA rule; `overflow="visible"` or a class `overflow-visible` shows past it: the chart library's
        // axis labels in a nested svg)
        if (s[NNProp.overflowX].keyword == "visible" && s[NNProp.overflowY].keyword == "visible") return n
        n.clips = listOf(Path().apply { addRect(rect, Path.Direction.CW) })
        return n
    }

    /** `<use href="#id" x y width height>`: the referenced element, instantiated with the use element as its parent for
     *  inheritance; a `symbol` (or svg) gets a viewport of the use's width/height. */
    private fun use(e: NNElement, s: NNComputedStyle): NNSVGNode? {
        // not a `data:` URL (SVG 2 §5.6.3's same-origin rule as browsers apply it: no data: documents)
        val href = NNSVG.href(e)?.takeUnless { it.lowercase().startsWith("data:") } ?: return null
        val ref = element(href, e) ?: wholeFile(href, e) ?: return null
        val font = s.fontSize.toFloat()
        fun len(el: NNElement, k: String, axis: NNSVG.Axis) = NNSVG.string(el, k)?.let { NNSVG.length(it, axis, vw, vh, font, rem = rem) }
        val x = len(e, "x", NNSVG.Axis.X) ?: 0f
        val y = len(e, "y", NNSVG.Axis.Y) ?: 0f
        return guarded(ref) {
            instances.add(ref)
            val saved = contextPaint
            // a gradient or pattern of the use's is for its bounding box (its content's, in its user space): resolved
            // once the content is built; a context paint server it takes from an outer context is forwarded
            val frame = NNSVGContextFrame()
            fun server(v: NNStyleValue) = (v as? NNStyleValue.Keyword)?.value?.startsWith("url(", ignoreCase = true) == true &&
                referenced(v)?.tag.let { it == "linearGradient" || it == "radialGradient" || it == "pattern" }
            val fillServer = server(s[NNProp.fill]); val strokeServer = server(s[NNProp.stroke])
            contextPaint = context(if (fillServer) null else paint(s[NNProp.fill], NNSVG.opacity(s[NNProp.fillOpacity]), s) { RectF() },
                if (strokeServer) null else paint(s[NNProp.stroke], NNSVG.opacity(s[NNProp.strokeOpacity]), s) { RectF() }, s,
                if (fillServer) NNSVGContextRef(frame, true) else contextRef(s[NNProp.fill]),
                if (strokeServer) NNSVGContextRef(frame, false) else contextRef(s[NNProp.stroke]))
            val n = NNSVGNode()
            try {
                if (x != 0f || y != 0f) n.transform = Matrix().apply { setTranslate(x, y) }
                if (ref.tag == "symbol" || ref.tag == "svg") {
                    val rs = restyle(ref, s, ref)
                    if (rs == null || rs.display == "none") return@guarded null
                    val w = len(e, "width", NNSVG.Axis.X) ?: len(ref, "width", NNSVG.Axis.X) ?: vw
                    val h = len(e, "height", NNSVG.Axis.Y) ?: len(ref, "height", NNSVG.Axis.Y) ?: vh
                    val inner = nestedViewport(ref, rs, true, floatArrayOf(w, h)) ?: return@guarded null
                    if (ref.tag == "symbol") NNSVG.string(ref, "transform")?.let { inner.transform = NNSVG.transform(it) }
                    decorate(inner, ref, rs)
                    n.children.add(inner)
                } else {
                    n.children.add(node(ref, s, true) ?: return@guarded null)
                }
                if (fillServer || strokeServer) bounds(n)?.let { box ->
                    n.transform?.mapRect(box)
                    if (fillServer) frame.fill = paint(s[NNProp.fill], NNSVG.opacity(s[NNProp.fillOpacity]), s) { box }
                    if (strokeServer) frame.stroke = paint(s[NNProp.stroke], NNSVG.opacity(s[NNProp.strokeOpacity]), s) { box }
                    resolve(frame, listOf(n), Matrix())
                }
                n
            } finally {
                contextPaint = saved
                instances.removeAt(instances.size - 1)
            }
        }
    }

    /** The roots of the `<use>` instances being built, innermost last. */
    private val instances = ArrayList<NNElement>()

    // MARK: Shapes

    /** An element's outline in its user space. */
    /** `<image>` (SVG 2 §5.7): a picture (PNG, JPEG, a `data:` URI) or an SVG file (its root's content under its viewBox)
     *  in the rect x/y/width/height (auto: the picture's own size, one image pixel per user unit), fitted by the image's
     *  preserveAspectRatio (an SVG file's own is ignored, as its overflow), clipped to the rect. Nothing until it is read. */
    private fun image(e: NNElement, s: NNComputedStyle): NNSVGNode? {
        val href = NNSVG.href(e)
        if (href.isNullOrEmpty() || (s[NNProp.visibility].keyword ?: "visible") != "visible") return null
        val font = s.fontSize.toFloat()
        fun len(k: String, axis: NNSVG.Axis): Float? = NNSVG.string(e, k)?.let { NNSVG.length(it, axis, vw, vh, font, rem = rem) }
        fun size(p: NNProp, k: String, axis: NNSVG.Axis): Float? = when (s[p]) {
            is NNStyleValue.Num, is NNStyleValue.Percent, is NNStyleValue.Em -> NNSVG.length(s[p], vw, vh, font, rem, axis)
            else -> if (NNSVG.string(e, k) == "auto") null else len(k, axis)
        }
        val owner = fileOf(e)
        val path = href.substringBefore('#')
        val n = NNSVGNode() // the picture, clipped to the rect (the element's own clip-path and mask go on the outer node)
        var w = size(NNProp.width, "width", NNSVG.Axis.X)
        var h = size(NNProp.height, "height", NNSVG.Axis.Y)
        // x, y: geometry properties (SVG 2 §9: CSS or the presentation attributes)
        val x = NNSVG.length(s[NNProp.x], vw, vh, font, rem, NNSVG.Axis.X) ?: 0f
        val y = NNSVG.length(s[NNProp.y], vw, vh, font, rem, NNSVG.Axis.Y) ?: 0f
        val natural: RectF
        if (NNSVG.isSVGSource(path)) {
            if (depth >= 16 || !nestedWorkFits()) return null // (an SVG showing itself: depth, then the budget)
            val file = loadFile(path, owner) ?: return null
            val rs = file.style(file.root) ?: return null
            files[file.root] = file
            val sz = NNSVG.intrinsicSize(file.root, Float.POSITIVE_INFINITY)
            if (w == null) w = sz[0]
            if (h == null) h = sz[1]
            // no viewBox and no width and height of its own: no intrinsic ratio, its viewport is the image's rectangle
            // (drawn 1:1, its percentages against it; SVG 2 §5.7), else it is scaled into it as a picture of its size
            val ratioless = NNSVG.viewBox(file.root) == null && NNSVG.natural(file.root).ratioW == null
            natural = NNSVG.viewBox(file.root) ?: if (ratioless) RectF(0f, 0f, w ?: 0f, h ?: 0f) else RectF(0f, 0f, sz[0], sz[1])
            val content = NNSVGNode()
            val ow = vw
            val oh = vh
            vw = natural.width(); vh = natural.height()
            depth++
            try {
                content.children.addAll(children(file.root, rs, false))
            } finally {
                vw = ow; vh = oh
                depth--
            }
            n.children.add(content)
            val rect = RectF(x, y, x + w, y + h)
            if (rect.width() <= 0 || rect.height() <= 0 || natural.width() <= 0 || natural.height() <= 0) return null
            content.transform = NNSVGGeometry.viewBoxTransform(natural, NNSVG.string(e, "preserveAspectRatio"), rect)
        } else {
            val image = loadImage(path, owner) ?: return null
            if (image.width <= 0 || image.height <= 0) return null
            natural = RectF(0f, 0f, image.width.toFloat(), image.height.toFloat())
            val rect = RectF(x, y, x + (w ?: natural.width()), y + (h ?: natural.height()))
            if (rect.width() <= 0 || rect.height() <= 0) return null
            n.picture = image
            n.nearest = s[NNProp.imageRendering].keyword.let { it == "pixelated" || it == "crisp-edges" }
            n.pictureRect = RectF(natural).also { NNSVGGeometry.viewBoxTransform(natural, NNSVG.string(e, "preserveAspectRatio"), rect).mapRect(it) }
        }
        val rect = RectF(x, y, x + (w ?: natural.width()), y + (h ?: natural.height()))
        n.clips = listOf(Path().apply { addRect(rect, Path.Direction.CW) })
        return NNSVGNode().also { it.children.add(n) }
    }

    fun geometry(e: NNElement, s: NNComputedStyle): Path? {
        val font = s.fontSize.toFloat()
        fun len(k: String, axis: NNSVG.Axis): Float? = NNSVG.string(e, k)?.let { NNSVG.length(it, axis, vw, vh, font, rem = rem) }
        // geometry properties (SVG 2 §9: CSS or the presentation attributes); `auto` (rx/ry): null
        fun prop(p: NNProp, axis: NNSVG.Axis): Float? =
            if (s[p] == NNStyleValue.Keyword("auto")) null else NNSVG.length(s[p], vw, vh, font, rem, axis)
        // a rect's width/height: CSS's when set (a length or percentage), else the attributes
        fun size(p: NNProp, k: String, axis: NNSVG.Axis): Float? = when (s[p]) {
            is NNStyleValue.Num, is NNStyleValue.Percent, is NNStyleValue.Em -> NNSVG.length(s[p], vw, vh, font, rem, axis)
            else -> len(k, axis)
        }
        return when (e.tag) {
            "path" -> NNSVG.string(e, "d")?.let { NNSVGPath.parse(it) }
            "rect" -> {
                val x = prop(NNProp.x, NNSVG.Axis.X) ?: 0f
                val y = prop(NNProp.y, NNSVG.Axis.Y) ?: 0f
                val w = size(NNProp.width, "width", NNSVG.Axis.X) ?: 0f
                val h = size(NNProp.height, "height", NNSVG.Axis.Y) ?: 0f
                if (w <= 0 || h <= 0) return null
                var rx = prop(NNProp.rx, NNSVG.Axis.X)
                var ry = prop(NNProp.ry, NNSVG.Axis.Y)
                if (rx == null) rx = ry else if (ry == null) ry = rx
                val cw = (rx ?: 0f).coerceAtLeast(0f).coerceAtMost(w / 2)
                val ch = (ry ?: 0f).coerceAtLeast(0f).coerceAtMost(h / 2)
                val r = RectF(x, y, x + w, y + h)
                Path().apply { if (cw > 0 && ch > 0) addRoundRect(r, cw, ch, Path.Direction.CW) else addRect(r, Path.Direction.CW) }
            }
            "circle" -> {
                val r = prop(NNProp.r, NNSVG.Axis.OTHER) ?: 0f
                if (r <= 0) return null
                Path().apply { addCircle(prop(NNProp.cx, NNSVG.Axis.X) ?: 0f, prop(NNProp.cy, NNSVG.Axis.Y) ?: 0f, r, Path.Direction.CW) }
            }
            "ellipse" -> {
                var rx = prop(NNProp.rx, NNSVG.Axis.X)
                var ry = prop(NNProp.ry, NNSVG.Axis.Y)
                if (rx == null) rx = ry else if (ry == null) ry = rx // `auto`
                if (rx == null || ry == null || rx <= 0 || ry <= 0) return null
                val cx = prop(NNProp.cx, NNSVG.Axis.X) ?: 0f
                val cy = prop(NNProp.cy, NNSVG.Axis.Y) ?: 0f
                Path().apply { addOval(RectF(cx - rx, cy - ry, cx + rx, cy + ry), Path.Direction.CW) }
            }
            "line" -> Path().apply {
                moveTo(len("x1", NNSVG.Axis.X) ?: 0f, len("y1", NNSVG.Axis.Y) ?: 0f)
                lineTo(len("x2", NNSVG.Axis.X) ?: 0f, len("y2", NNSVG.Axis.Y) ?: 0f)
            }
            "polyline", "polygon" -> {
                val v = NNSVG.numbers(NNSVG.string(e, "points") ?: "")
                if (v.size < 4) return null
                Path().apply {
                    moveTo(v[0], v[1])
                    var i = 2
                    while (i + 1 < v.size) { lineTo(v[i], v[i + 1]); i += 2 }
                    if (e.tag == "polygon") close()
                }
            }
            else -> null
        }
    }

    private fun shape(e: NNElement, s: NNComputedStyle): NNSVGShape? {
        val path = geometry(e, s) ?: return null
        val shape = NNSVGShape(path)
        style(shape, s, s[NNProp.visibility].keyword.let { it == null || it == "visible" })
        // `pathLength` (SVG 2 §9.2): the dashes and their offset are distances along a path of that length
        val pl = shape.dashes?.let { NNSVG.string(e, "pathLength")?.trim()?.toDoubleOrNull() }
        var scale = 1f
        if (pl != null && pl > 0) {
            val k = NNSVGPathMeasure(path).length / pl.toFloat()
            shape.dashes = shape.dashes?.let { d -> FloatArray(d.size) { d[it] * k } }
            shape.dashPhase *= k
            scale = k
        }
        val track = e.svgDashTrack
        if (shape.dashes != null && track != null) { // (resolved as the phase is: the viewport's diagonal, em, pathLength)
            val font = s.fontSize.toFloat()
            shape.dashPhases = FloatArray(track.values.size) { (NNSVG.length(track.values[it], vw, vh, font, rem = rem) ?: 0f) * scale }
            shape.dashTrack = track
        }
        // markers are painted whatever the fill and stroke (SVG 2 §13.7: on a `stroke: none` path too)
        if ((e.tag == "path" || e.tag == "line" || e.tag == "polyline" || e.tag == "polygon") &&
            (s[NNProp.markerStart] != NONE || s[NNProp.markerMid] != NONE || s[NNProp.markerEnd] != NONE)) {
            val saved = contextPaint
            // its own gradient or pattern, in its user space for its bounding box (resolved per marker shape after)
            val frame = NNSVGContextFrame().also { it.fill = shape.fill; it.stroke = shape.stroke }
            fun own(p: NNSVGPaint?, fill: Boolean) = if (p == null || p is NNSVGPaint.Solid) null else NNSVGContextRef(frame, fill)
            contextPaint = context(shape.fill, shape.stroke, s, shape.fillContext ?: own(shape.fill, true), shape.strokeContext ?: own(shape.stroke, false))
            shape.markers = markers(e, s, shape.lineWidth, shape.nonScalingStroke)
            contextPaint = saved
            resolve(frame, shape.markers, Matrix())
        }
        return shape
    }

    /** Fill, stroke and stroke geometry of a shape (or a text run) from its computed style. */
    private fun style(shape: NNSVGShape, s: NNComputedStyle, visible: Boolean) {
        var box: RectF? = null
        val bbox = { box ?: tightBounds(shape.path).also { box = it } } // for objectBoundingBox paint servers only
        val font = s.fontSize.toFloat()
        if (visible) {
            shape.fill = paint(s[NNProp.fill], NNSVG.opacity(s[NNProp.fillOpacity]), s, bbox)
            shape.stroke = paint(s[NNProp.stroke], NNSVG.opacity(s[NNProp.strokeOpacity]), s, bbox)
            shape.fillContext = contextRef(s[NNProp.fill])
            shape.strokeContext = contextRef(s[NNProp.stroke])
        }
        // pointer-events: visiblePainted (auto) hits a visible fill or stroke that is not `none`; visibleFill, visibleStroke
        // and visible their areas, painted or not (d3's `fill="none" pointer-events="all"` overlays); painted, fill, stroke
        // and all the same when hidden too
        val events = s[NNProp.pointerEvents].keyword ?: "auto"
        if (events != "none" && (visible || (events != "auto" && !events.startsWith("visible")))) {
            when (if (events.startsWith("visible")) events.substring(7).lowercase() else events) {
                "", "all" -> { shape.hitFill = true; shape.hitStroke = true }
                "fill" -> shape.hitFill = true
                "stroke" -> shape.hitStroke = true
                else -> { // auto, painted, bounding-box
                    shape.hitFill = s[NNProp.fill] != NONE
                    shape.hitStroke = s[NNProp.stroke] != NONE
                }
            }
        }
        if (s[NNProp.fillRule].keyword == "evenodd") shape.path.fillType = Path.FillType.EVEN_ODD
        val width = NNSVG.length(s[NNProp.strokeWidth], vw, vh, font, rem = rem) ?: 1f
        if (width <= 0) shape.stroke = null
        shape.lineWidth = max(width, 0f)
        shape.cap = when (s[NNProp.strokeLinecap].keyword) { "round" -> Paint.Cap.ROUND; "square" -> Paint.Cap.SQUARE; else -> Paint.Cap.BUTT }
        shape.join = when (s[NNProp.strokeLinejoin].keyword) { "round" -> Paint.Join.ROUND; "bevel" -> Paint.Join.BEVEL; else -> Paint.Join.MITER } // miter, miter-clip, arcs
        shape.miterLimit = max((s[NNProp.strokeMiterlimit].number ?: 4.0).toFloat(), 1f)
        shape.dashes = dashes(s[NNProp.strokeDasharray], font)
        if (shape.dashes != null) shape.dashPhase = NNSVG.length(s[NNProp.strokeDashoffset], vw, vh, font, rem = rem) ?: 0f
        shape.nonScalingStroke = s[NNProp.vectorEffect].keyword == "non-scaling-stroke"
        val paintOrder = s[NNProp.paintOrder].keyword ?: "normal"
        if (paintOrder != "normal") {
            // the listed ones first, then the others in their default order
            val order = ArrayList<Int>()
            for (w in paintOrder.split(' ')) {
                val k = when (w) { "fill" -> 0; "stroke" -> 1; "markers" -> 2; else -> -1 }
                if (k >= 0 && k !in order) order.add(k)
            }
            for (k in 0..2) if (k !in order) order.add(k)
            shape.order = order.toIntArray()
        }
    }

    /** `stroke-dasharray`: lengths (percentages of the viewport's diagonal), repeated to an even count; none when all are 0. */
    private fun dashes(v: NNStyleValue, font: Float): FloatArray? {
        val text = when (v) {
            is NNStyleValue.Keyword -> v.value
            is NNStyleValue.Num -> v.value.toString()
            is NNStyleValue.Percent -> "${v.value}%"
            is NNStyleValue.Lst -> v.items.mapNotNull { it.number?.toString() }.joinToString(" ")
            else -> return null
        }
        if (text == "none") return null
        val out = ArrayList<Float>()
        for (part in text.split(' ', ',')) {
            if (part.isEmpty()) continue
            val l = NNSVG.length(part, NNSVG.Axis.OTHER, vw, vh, font, rem = rem) ?: return null
            if (l < 0) return null
            out.add(l)
        }
        if (out.size % 2 == 1) out.addAll(out.toList())
        return if (out.any { it > 0 }) out.toFloatArray() else null
    }

    // MARK: Paint servers

    /** A computed `fill`/`stroke` as a paint; `opacity` is fill-/stroke-opacity. */
    private fun paint(v: NNStyleValue, opacity: Double, s: NNComputedStyle, bbox: () -> RectF): NNSVGPaint? {
        val alpha = opacity.coerceIn(0.0, 1.0)
        fun solid(c: NNColor): NNSVGPaint? {
            val a = c.a * alpha
            return if (a > 0) NNSVGPaint.Solid(argb(c.copy(a = a))) else null
        }
        return when (v) {
            is NNStyleValue.Color -> solid(v.value)
            is NNStyleValue.Keyword -> {
                val k = v.value
                when {
                    k == "context-fill" || k == "context-stroke" -> { // the context element's paint (none without one)
                        val o = if (k == "context-fill") contextPaint?.fillCurrent else contextPaint?.strokeCurrent
                        if (o != null) return solid(s.color.copy(a = s.color.a * o.coerceIn(0.0, 1.0)))
                        if (contextRef(v) != null) return null // a paint server: set by resolve()
                        val p = (if (k == "context-fill") contextPaint?.fill else contextPaint?.stroke) ?: return null
                        if (p is NNSVGPaint.Solid) {
                            val a = (((p.argb ushr 24) and 0xFF) * alpha).toInt()
                            if (a > 0) NNSVGPaint.Solid((p.argb and 0xFFFFFF) or (a shl 24)) else null
                        } else p
                    }
                    k == "none" || k.startsWith("context-", ignoreCase = true) -> null
                    k.equals("currentcolor", ignoreCase = true) -> solid(s.color)
                    k.startsWith("url(", ignoreCase = true) -> {
                        element(reference = k)?.let { server -> paintServer(server, bbox, alpha)?.let { return it } }
                        // the fallback after the reference: a color, none or currentColor
                        val close = k.indexOf(')')
                        if (close < 0) return null
                        val fallback = k.substring(close + 1).trim()
                        when {
                            fallback.isEmpty() || fallback.lowercase() == "none" -> null
                            fallback.lowercase() == "currentcolor" -> solid(s.color)
                            else -> NNColor.fromCss(fallback)?.let(::solid)
                        }
                    }
                    else -> NNColor.fromCss(k)?.let(::solid)
                }
            }
            else -> null
        }
    }

    private fun paintServer(e: NNElement, bbox: () -> RectF, opacity: Double): NNSVGPaint? = when (e.tag) {
        "linearGradient", "radialGradient" -> gradient(e, bbox, opacity)
        "pattern" -> guarded(e) { pattern(e, bbox(), opacity) }
        else -> null
    }

    /** The element and the ones it inherits from by `href` (gradients, patterns). */
    private fun hrefChain(e: NNElement): List<NNElement> {
        val chain = arrayListOf(e)
        var cur = e
        while (chain.size < 8) {
            val next = NNSVG.href(cur)?.let { element(it, cur) } ?: break
            if (chain.any { it === next }) break
            chain.add(next)
            cur = next
        }
        return chain
    }

    private fun gradient(e: NNElement, bboxOf: () -> RectF, opacity: Double): NNSVGPaint? {
        val chain = hrefChain(e)
        // an empty value is not specified: it does not block the inheritance (pservers §13.2.2, §13.3.1)
        fun attr(k: String): String? { for (c in chain) NNSVG.string(c, k)?.let { if (it.isNotBlank()) return it }; return null }
        // stops: the first element of the chain that has any
        val stopElements = chain.asSequence().map { c -> c.children.filter { it.tag == "stop" } }.firstOrNull { it.isNotEmpty() } ?: return null
        val offsets = FloatArray(stopElements.size)
        val stopColors = ArrayList<NNColor>(stopElements.size)
        for ((i, stop) in stopElements.withIndex()) {
            val st = style(stop) ?: restyle(stop, null, null) ?: NNComputedStyle.initial
            var offset = NNSVG.string(stop, "offset")?.let(NNSVG::fraction) ?: 0f
            offset = offset.coerceAtLeast(if (i > 0) offsets[i - 1] else 0f).coerceAtMost(1f)
            offsets[i] = offset
            var color = when (val c = st[NNProp.stopColor]) {
                is NNStyleValue.Color -> c.value
                is NNStyleValue.Keyword -> if (c.value.lowercase() == "currentcolor") st.color else NNColor.fromCss(c.value) ?: NNColor.black
                else -> NNColor.black
            }
            color = color.copy(a = color.a * NNSVG.opacity(st[NNProp.stopOpacity]).coerceIn(0.0, 1.0) * opacity)
            stopColors.add(color)
        }
        if (stopColors.size == 1) return NNSVGPaint.Solid(argb(stopColors[0]))
        // Display P3 stops (oklch() theme vars outside sRGB): Oklab, as Chrome interpolates non-legacy stops (CSS Color 4
        // §12.1); and unpremultiplied, as Chrome interpolates SVG stops (green → white at 10 % is (128 255 128) at 55 %
        // halfway; HWUI's premultiplied (24 255 24) kept the color of the opaque end: the chart library's area gradients):
        // 8 pieces a segment whose alpha changes or that is P3, as NNGradient's (the Swift twin's gradient(_:bbox:opacity:))
        var offsetList = offsets.toList()
        var colorList: List<NNColor> = stopColors
        val p3 = stopColors.any { it.displayP3 }
        if (p3 || stopColors.zipWithNext().any { (x, y) -> x.a != y.a }) {
            val o = ArrayList<Float>(); val c = ArrayList<NNColor>()
            for (i in stopColors.indices) {
                val c0 = if (i > 0) stopColors[i - 1] else stopColors[i]; val c1 = stopColors[i]
                if (i > 0 && offsets[i] - offsets[i - 1] > 0.001f && (p3 || c0.a != c1.a)) for (step in 1 until 8) {
                    val t = step / 8.0; val a = c0.a + (c1.a - c0.a) * t
                    o.add(offsets[i - 1] + (offsets[i] - offsets[i - 1]) * t.toFloat())
                    c.add(if (p3) { val x = c0.oklab; val y = c1.oklab; colorFromOklab(DoubleArray(3) { x[it] + (y[it] - x[it]) * t }, a) }
                          else NNColor(c0.r + (c1.r - c0.r) * t, c0.g + (c1.g - c0.g) * t, c0.b + (c1.b - c0.b) * t, a))
                }
                o.add(offsets[i]); c.add(stopColors[i])
            }
            offsetList = o; colorList = c
        }
        val userSpace = attr("gradientUnits") == "userSpaceOnUse"
        val bbox = if (userSpace) RectF() else bboxOf()
        if (!userSpace && (bbox.width() <= 0 || bbox.height() <= 0)) return null
        val g = NNSVGGradient()
        g.radial = e.tag == "radialGradient"
        g.offsets = offsetList.toFloatArray()
        g.colors = IntArray(colorList.size) { argb(colorList[it]) }
        g.spread = attr("spreadMethod") ?: "pad"
        fun coordinate(k: String, d: String, axis: NNSVG.Axis): Float {
            val t = attr(k) ?: d
            if (userSpace) return NNSVG.length(t, axis, vw, vh, 16f, rem = rem) ?: 0f
            return NNSVG.boxFraction(t) ?: 0f
        }
        val last = NNSVGPaint.Solid(g.colors[g.colors.size - 1])
        if (g.radial) {
            g.cx = coordinate("cx", "50%", NNSVG.Axis.X); g.cy = coordinate("cy", "50%", NNSVG.Axis.Y); g.r = coordinate("r", "50%", NNSVG.Axis.OTHER)
            g.fx = if (attr("fx") == null) g.cx else coordinate("fx", "50%", NNSVG.Axis.X)
            g.fy = if (attr("fy") == null) g.cy else coordinate("fy", "50%", NNSVG.Axis.Y)
            g.fr = coordinate("fr", "0%", NNSVG.Axis.OTHER)
            if (g.r <= 0) return last
            // a focal circle as large as the end circle (SVG 2 §13.3.2: fr > r is r): the first stop inside, the last outside
            if (g.fr >= g.r) g.fr = g.r * 0.9999f
        } else {
            g.x1 = coordinate("x1", "0%", NNSVG.Axis.X); g.y1 = coordinate("y1", "0%", NNSVG.Axis.Y)
            g.x2 = coordinate("x2", "100%", NNSVG.Axis.X); g.y2 = coordinate("y2", "0%", NNSVG.Axis.Y)
            if (g.x1 == g.x2 && g.y1 == g.y2) return last
        }
        val own = attr("gradientTransform")?.let(NNSVG::transform)
        if (own != null && !invertible(own)) return null // not invertible: the fallback (CSS Transforms 1 §6)
        g.transform = NNSVG.then(own, if (userSpace) null else NNSVG.boxMatrix(bbox)) ?: Matrix()
        return NNSVGPaint.Gradient(g)
    }

    private fun pattern(e: NNElement, bbox: RectF, opacity: Double): NNSVGPaint? {
        val chain = hrefChain(e)
        // an empty value is not specified: it does not block the inheritance (pservers §13.2.2, §13.3.1)
        fun attr(k: String): String? { for (c in chain) NNSVG.string(c, k)?.let { if (it.isNotBlank()) return it }; return null }
        val userSpace = attr("patternUnits") == "userSpaceOnUse"
        fun coordinate(k: String, axis: NNSVG.Axis): Float {
            val t = attr(k) ?: "0"
            if (userSpace) return NNSVG.length(t, axis, vw, vh, 16f, rem = rem) ?: 0f
            val f = NNSVG.fraction(t) ?: 0f
            return when {
                k == "x" -> bbox.left + f * bbox.width()
                k == "y" -> bbox.top + f * bbox.height()
                axis == NNSVG.Axis.X -> f * bbox.width()
                else -> f * bbox.height()
            }
        }
        val tx = coordinate("x", NNSVG.Axis.X)
        val ty = coordinate("y", NNSVG.Axis.Y)
        val tw = coordinate("width", NNSVG.Axis.X)
        val th = coordinate("height", NNSVG.Axis.Y)
        if (tw <= 0 || th <= 0) return null
        val owner = chain.firstOrNull { c -> c.children.any { !it.isText } } ?: return null
        val ps = style(owner) ?: restyle(owner, null, null) ?: return null
        val p = NNSVGPattern()
        p.width = tw
        p.height = th
        val own = attr("patternTransform")?.let(NNSVG::transform)
        if (own != null && !invertible(own)) return null // not invertible: the fallback
        p.transform = NNSVG.then(Matrix().apply { setTranslate(tx, ty) }, own) ?: Matrix()
        p.opacity = opacity.toFloat()
        val content = NNSVGNode()
        val ow = vw
        val oh = vh
        val vb = chain.firstNotNullOfOrNull { NNSVG.viewBox(it) }
        if (vb != null) {
            content.transform = NNSVGGeometry.viewBoxTransform(vb, attr("preserveAspectRatio"), RectF(0f, 0f, tw, th))
            vw = vb.width(); vh = vb.height()
        } else if (attr("patternContentUnits") == "objectBoundingBox") {
            content.transform = Matrix().apply { setScale(bbox.width(), bbox.height()) }
        }
        content.children.addAll(children(owner, ps, false))
        vw = ow
        vh = oh
        p.content = content
        return NNSVGPaint.Pattern(p)
    }

    private fun invertible(m: Matrix): Boolean {
        val v = FloatArray(9).also { m.getValues(it) }
        return kotlin.math.abs(v[Matrix.MSCALE_X] * v[Matrix.MSCALE_Y] - v[Matrix.MSKEW_X] * v[Matrix.MSKEW_Y]) > 1e-12f
    }

    // MARK: Filters

    /** A node's `filter` list as filter graphs in its user space: url(#id) of a <filter> element, and CSS filter functions
     *  as their primitives (Filter Effects 1 §12); null: none (also when a url() names no filter element: §5, the whole
     *  list is ignored). A filter whose region is empty hides the node. */
    private fun filters(n: NNSVGNode, s: NNComputedStyle, urlsOnly: Boolean = false): List<NNSVGFilter>? {
        val list = s[NNProp.filter].list ?: return null
        if (list.isEmpty()) return null
        val bbox = bounds(n)
        val out = ArrayList<NNSVGFilter>()
        for (f in list) {
            val parts = f.list ?: continue
            val name = (parts.firstOrNull() as? NNStyleValue.Keyword)?.value ?: continue
            if (name == "url") {
                val ref = (parts.getOrNull(1) as? NNStyleValue.Keyword)?.value?.let { element(reference = it) }
                if (ref == null || ref.tag != "filter") return null
                out.add(guarded(ref) { filter(ref, bbox) } ?: NNSVGFilter())
            } else if (!urlsOnly) {
                function(name, parts.drop(1), paintBounds(n), s)?.let { out.add(it) }
            }
        }
        return if (out.isEmpty()) null else out
    }

    /** The bounding box with strokes (a CSS filter function's region before its own outsets). */
    private fun paintBounds(n: NNSVGNode): RectF? {
        n.shape?.let { sh ->
            val b = tightBounds(sh.path)
            if (sh.stroke != null) b.inset(-sh.lineWidth / 2, -sh.lineWidth / 2)
            return b
        }
        var out: RectF? = null
        for (c in n.children) {
            val b = paintBounds(c) ?: continue
            c.transform?.mapRect(b)
            if (out == null) out = RectF(b) else out.union(b)
        }
        return out
    }

    /** A CSS filter function on SVG content as a one-primitive graph (sRGB) over the painted box and its blur/offset. */
    private fun function(name: String, args: List<NNStyleValue>, bbox: RectF?, s: NNComputedStyle): NNSVGFilter? {
        if (bbox == null) return null
        val p: NNSVGFilterPrimitive
        var outset = 0f
        when (name) {
            "blur" -> {
                val r = NNSVG.length(args.firstOrNull() ?: NNStyleValue.Num(0.0), vw, vh, s.fontSize.toFloat(), rem) ?: 0f
                p = NNSVGFilterPrimitive("feGaussianBlur").also { it.values = floatArrayOf(r, r) }
                outset = 3 * r
            }
            "drop-shadow" -> {
                if (args.size != 4) return null
                val x = (args[0].number ?: 0.0).toFloat()
                val y = (args[1].number ?: 0.0).toFloat()
                val b = (args[2].number ?: 0.0).toFloat() / 2
                p = NNSVGFilterPrimitive("feDropShadow").also { it.values = floatArrayOf(x, y, b, b) }
                (args[3] as? NNStyleValue.Color)?.let { p.color = it.value }
                outset = 3 * b + max(kotlin.math.abs(x), kotlin.math.abs(y))
            }
            else -> {
                val v = args.firstOrNull()?.number ?: return null
                val m = NNColorMatrix.function(name, v) ?: return null
                p = NNSVGFilterPrimitive("feColorMatrix").also { it.mode = "matrix" }
                p.values = doubleArrayOf(m.m[0], m.m[1], m.m[2], 0.0, m.m[3], m.m[4], m.m[5], m.m[6], 0.0, m.m[7], m.m[8], m.m[9], m.m[10], 0.0,
                    m.m[11], 0.0, 0.0, 0.0, m.alpha, 0.0).map { it.toFloat() }.toFloatArray()
            }
        }
        p.linear = false
        val f = NNSVGFilter()
        f.region = RectF(bbox).apply { inset(-outset, -outset) }
        p.subregion = RectF(f.region)
        f.primitives.add(p)
        return f
    }

    /** A <filter> element's graph for a node of bounding box `bbox`. */
    private fun filter(fe: NNElement, bbox: RectF?): NNSVGFilter {
        val fs = style(fe) ?: restyle(fe, null, null) ?: NNComputedStyle.initial
        val font = fs.fontSize.toFloat()
        val out = NNSVGFilter()
        val userSpace = NNSVG.string(fe, "filterUnits") == "userSpaceOnUse"
        val primitiveBox = NNSVG.string(fe, "primitiveUnits") == "objectBoundingBox"
        val box = bbox ?: RectF()
        if ((!userSpace || primitiveBox) && (box.width() <= 0 || box.height() <= 0)) return out // empty region
        fun len(t: String, axis: NNSVG.Axis, inBox: Boolean, origin: Boolean = false): Float? {
            if (!inBox) return NNSVG.length(t, axis, vw, vh, font, rem = rem)
            // objectBoundingBox: a % or a number is a fraction of the box; a length with units (`1em`) counts in user
            // units as that number (SVG 2 §8.11, Chrome)
            // (a calc()'s % is of the unit box: `calc(25% + 0.25px)` is 0.5, as Chrome)
            val calc = t.trim().endsWith(")")
            val f = (if (t.trim().endsWith("%")) NNSVG.fraction(t) else NNSVG.length(t, axis, if (calc) 1f else vw, if (calc) 1f else vh, font, rem = rem)) ?: return null
            return when (axis) {
                NNSVG.Axis.X -> (if (origin) box.left else 0f) + f * box.width()
                NNSVG.Axis.Y -> (if (origin) box.top else 0f) + f * box.height()
                NNSVG.Axis.OTHER -> f * sqrt((box.width() * box.width() + box.height() * box.height()) / 2)
            }
        }
        fun attr(e: NNElement, k: String): String? = NNSVG.string(e, k) ?: NNSVG.string(e, NNSVGSheet.camel(k))
        val rx = len(attr(fe, "x") ?: "-10%", NNSVG.Axis.X, !userSpace, true) ?: 0f
        val ry = len(attr(fe, "y") ?: "-10%", NNSVG.Axis.Y, !userSpace, true) ?: 0f
        val rw = len(attr(fe, "width") ?: "120%", NNSVG.Axis.X, !userSpace) ?: 0f
        val rh = len(attr(fe, "height") ?: "120%", NNSVG.Axis.Y, !userSpace) ?: 0f
        if (rw <= 0 || rh <= 0) return out
        out.region = RectF(rx, ry, rx + rw, ry + rh)
        fun numbers(e: NNElement, k: String): FloatArray? = attr(e, k)?.let { NNSVG.numbers(it) }
        fun scaled(v: Float, axis: NNSVG.Axis) = if (primitiveBox) v * (if (axis == NNSVG.Axis.X) box.width() else box.height()) else v
        // flood-color and flood-opacity, color-interpolation-filters: properties (attributes, style, sheets; the last inherited)
        fun flood(s: NNComputedStyle): NNColor {
            val c = when (val v = s[NNProp.floodColor]) {
                is NNStyleValue.Color -> v.value
                is NNStyleValue.Keyword -> if (v.value.lowercase() == "currentcolor") s.color else NNColor.fromCss(v.value) ?: NNColor.black
                else -> NNColor.black
            }
            return c.copy(a = c.a * NNSVG.opacity(s[NNProp.floodOpacity]).coerceIn(0.0, 1.0))
        }
        // a color from currentcolor taints the primitive (Filter Effects 1 §6: it may come from :visited)
        // (the computed value, else the element's own text: a color-mix() with currentcolor is resolved by the cascade)
        fun tainting(v: NNStyleValue, e: NNElement, name: String): Boolean {
            if (v is NNStyleValue.Keyword && v.value.lowercase().contains("currentcolor")) return true
            val camel = NNSVGSheet.camel(name)
            val texts = listOfNotNull(NNSVG.string(e, name), NNSVG.string(e, camel)).toMutableList()
            when (val st = e.props["style"]) {
                is NNValue.Obj -> st.members[camel]?.string?.let { texts.add(it) }
                is NNValue.Str -> if (st.value.lowercase().contains(name)) texts.add(st.value)
                else -> {}
            }
            return texts.any { it.lowercase().contains("currentcolor") }
        }
        for (c in fe.children) {
            if (c.isText || !c.tag.startsWith("fe")) continue
            val p = NNSVGFilterPrimitive(c.tag)
            val cs = style(c) ?: restyle(c, fs, null) ?: fs
            p.tainted = (c.tag == "feFlood" || c.tag == "feDropShadow") && tainting(cs[NNProp.floodColor], c, "flood-color")
                || (c.tag == "feDiffuseLighting" || c.tag == "feSpecularLighting") && tainting(cs[NNProp.lightingColor], c, "lighting-color")
            p.input = attr(c, "in"); p.input2 = attr(c, "in2"); p.result = attr(c, "result")
            p.linear = cs[NNProp.colorInterpolationFilters].keyword?.lowercase() == "linearrgb"
            // the subregion: x/y/width/height, else the filter region's
            val r = out.region
            val px = attr(c, "x")?.let { len(it, NNSVG.Axis.X, primitiveBox, true) } ?: r.left
            val py = attr(c, "y")?.let { len(it, NNSVG.Axis.Y, primitiveBox, true) } ?: r.top
            val pw = attr(c, "width")?.let { len(it, NNSVG.Axis.X, primitiveBox) } ?: r.width()
            val ph = attr(c, "height")?.let { len(it, NNSVG.Axis.Y, primitiveBox) } ?: r.height()
            p.subregion = RectF(px, py, px + pw, py + ph)
            when (c.tag) {
                "feFlood" -> p.color = flood(cs)
                "feOffset" -> p.values = floatArrayOf(scaled(numbers(c, "dx")?.firstOrNull() ?: 0f, NNSVG.Axis.X), scaled(numbers(c, "dy")?.firstOrNull() ?: 0f, NNSVG.Axis.Y))
                "feGaussianBlur", "feDropShadow" -> {
                    val d = numbers(c, "stdDeviation") ?: floatArrayOf(if (c.tag == "feDropShadow") 2f else 0f)
                    val sx = d.firstOrNull() ?: 0f
                    val sy = if (d.size > 1) d[1] else sx
                    p.values = floatArrayOf(scaled(sx, NNSVG.Axis.X), scaled(sy, NNSVG.Axis.Y))
                    if (c.tag == "feDropShadow") {
                        p.values = floatArrayOf(scaled(numbers(c, "dx")?.firstOrNull() ?: 2f, NNSVG.Axis.X), scaled(numbers(c, "dy")?.firstOrNull() ?: 2f, NNSVG.Axis.Y)) + p.values
                        p.color = flood(cs)
                    }
                }
                "feColorMatrix" -> { p.mode = attr(c, "type") ?: "matrix"; p.values = numbers(c, "values") ?: FloatArray(0) }
                "feComposite" -> {
                    p.mode = attr(c, "operator") ?: "over"
                    p.values = floatArrayOf(numbers(c, "k1")?.firstOrNull() ?: 0f, numbers(c, "k2")?.firstOrNull() ?: 0f,
                        numbers(c, "k3")?.firstOrNull() ?: 0f, numbers(c, "k4")?.firstOrNull() ?: 0f)
                }
                "feBlend" -> p.mode = attr(c, "mode") ?: "normal"
                "feMerge" -> p.inputs = c.children.filter { it.tag == "feMergeNode" }.map { attr(it, "in") }
                "feComponentTransfer" -> p.functions = listOf("feFuncR", "feFuncG", "feFuncB", "feFuncA").map { tag ->
                    val fn = c.children.lastOrNull { it.tag == tag } ?: return@map Pair("identity", FloatArray(0))
                    val type = attr(fn, "type") ?: "identity"
                    if (type == "table" || type == "discrete") Pair(type, numbers(fn, "tableValues") ?: FloatArray(0))
                    else {
                        fun n(k: String, d: Float) = numbers(fn, k)?.firstOrNull() ?: d
                        Pair(type, floatArrayOf(n("slope", 1f), n("intercept", 0f), n("amplitude", 1f), n("exponent", 1f), n("offset", 0f)))
                    }
                }
                "feTurbulence" -> {
                    // negative frequencies are an error: the initial 0 (as Chrome); octaves and seed as integers
                    var f = numbers(c, "baseFrequency") ?: floatArrayOf(0f)
                    if (f.isEmpty() || f.any { it < 0f } || f.size > 2) f = floatArrayOf(0f)
                    val octaves = numbers(c, "numOctaves")?.firstOrNull() ?: 1f
                    val seed = numbers(c, "seed")?.firstOrNull() ?: 0f
                    p.mode = if (attr(c, "type") == "fractalNoise") "fractalNoise" else "turbulence"
                    p.values = floatArrayOf(f[0], if (f.size > 1) f[1] else f[0], max(truncate(octaves), 0f), truncate(seed),
                        if (attr(c, "stitchTiles") == "stitch") 1f else 0f)
                }
                "feMorphology" -> {
                    p.mode = if (attr(c, "operator") == "dilate") "dilate" else "erode"
                    val r = numbers(c, "radius") ?: floatArrayOf(0f)
                    val rx = r.firstOrNull() ?: 0f
                    val ry = if (r.size > 1) r[1] else rx
                    p.values = floatArrayOf(scaled(rx, NNSVG.Axis.X), scaled(ry, NNSVG.Axis.Y))
                }
                "feConvolveMatrix" -> {
                    val order = numbers(c, "order") ?: floatArrayOf(3f)
                    val ox = truncate(order.firstOrNull() ?: 3f)
                    val oy = if (order.size > 1) truncate(order[1]) else ox
                    val kernel = numbers(c, "kernelMatrix") ?: FloatArray(0)
                    val sum = kernel.sum()
                    val divisor = numbers(c, "divisor")?.firstOrNull()?.takeIf { it != 0f } ?: (if (sum == 0f) 1f else sum)
                    p.values = kernel
                    p.mode = attr(c, "edgeMode") ?: "duplicate"
                    p.params = floatArrayOf(ox, oy, numbers(c, "targetX")?.firstOrNull() ?: floor(ox / 2), numbers(c, "targetY")?.firstOrNull() ?: floor(oy / 2),
                        divisor, numbers(c, "bias")?.firstOrNull() ?: 0f, if (attr(c, "preserveAlpha") == "true") 1f else 0f)
                }
                "feDisplacementMap" -> {
                    p.values = floatArrayOf(scaled(numbers(c, "scale")?.firstOrNull() ?: 0f, NNSVG.Axis.X))
                    p.mode = (attr(c, "xChannelSelector") ?: "A").take(1) + (attr(c, "yChannelSelector") ?: "A").take(1)
                }
                "feDiffuseLighting", "feSpecularLighting" -> {
                    val specular = c.tag == "feSpecularLighting"
                    p.values = floatArrayOf(numbers(c, "surfaceScale")?.firstOrNull() ?: 1f,
                        numbers(c, if (specular) "specularConstant" else "diffuseConstant")?.firstOrNull() ?: 1f,
                        if (specular) numbers(c, "specularExponent")?.firstOrNull() ?: 1f else 1f)
                    p.color = when (val v = cs[NNProp.lightingColor]) {
                        is NNStyleValue.Color -> v.value
                        is NNStyleValue.Keyword -> if (v.value.lowercase() == "currentcolor") cs.color else NNColor.fromCss(v.value) ?: NNColor.white
                        else -> NNColor.white
                    }
                    c.children.firstOrNull { it.tag == "feDistantLight" || it.tag == "fePointLight" || it.tag == "feSpotLight" }?.let { l ->
                        fun n(k: String, d: Float) = numbers(l, k)?.firstOrNull() ?: d
                        // positions in user space (primitiveUnits objectBoundingBox: fractions of the box)
                        fun lx(k: String) = if (primitiveBox) box.left + n(k, 0f) * box.width() else n(k, 0f)
                        fun ly(k: String) = if (primitiveBox) box.top + n(k, 0f) * box.height() else n(k, 0f)
                        fun lz(k: String) = if (primitiveBox) n(k, 0f) * sqrt((box.width() * box.width() + box.height() * box.height()) / 2) else n(k, 0f)
                        p.light = when (l.tag) {
                            "feDistantLight" -> Pair("distant", floatArrayOf(n("azimuth", 0f), n("elevation", 0f)))
                            "fePointLight" -> Pair("point", floatArrayOf(lx("x"), ly("y"), lz("z")))
                            else -> Pair("spot", floatArrayOf(lx("x"), ly("y"), lz("z"), lx("pointsAtX"), ly("pointsAtY"), lz("pointsAtZ"),
                                n("specularExponent", 1f), numbers(l, "limitingConeAngle")?.firstOrNull() ?: Float.NaN))
                        }
                    }
                }
                "feImage" -> {
                    val ref = NNSVG.href(c)?.let { element(it, c) }
                    val node = ref?.let { node(it, fs, true) }
                    if (node != null) {
                        // an element is drawn in the filtered node's user space, moved by the subregion's x/y when given
                        p.image = NNSVGNode().also {
                            it.children.add(node)
                            it.transform = Matrix().apply { setTranslate(if (attr(c, "x") == null) 0f else px, if (attr(c, "y") == null) 0f else py) }
                        }
                    } else if (NNSVG.href(c)?.let { !it.startsWith("#") && NNSVG.reference(it) == null && NNSVG.isSVGSource(it) } == true) {
                        // an SVG document (`data:image/svg+xml,…`, a .svg URL): its content fitted into the subregion by
                        // preserveAspectRatio, as `<image>` draws it (Filter Effects 1 §15.17)
                        val f = loadFile(NNSVG.href(c)!!, fileOf(c))
                        val rs = f?.let { it.style(it.root) }
                        if (f != null && rs != null) {
                            files[f.root] = f
                            val sz = NNSVG.intrinsicSize(f.root, Float.POSITIVE_INFINITY)
                            val natural = NNSVG.viewBox(f.root) ?: RectF(0f, 0f, sz[0], sz[1])
                            if (natural.width() > 0 && natural.height() > 0) {
                                val content = NNSVGNode()
                                val ow = vw; val oh = vh
                                vw = natural.width(); vh = natural.height()
                                content.children.addAll(children(f.root, rs, false))
                                vw = ow; vh = oh
                                content.transform = NNSVGGeometry.viewBoxTransform(natural, attr(c, "preserveAspectRatio"), p.subregion)
                                p.image = NNSVGNode().also {
                                    it.children.add(content)
                                    it.clips = listOf(Path().apply { addRect(p.subregion, Path.Direction.CW) })
                                }
                            }
                        }
                    } else {
                        val href = NNSVG.href(c)
                        val image = if (href != null && !href.startsWith("#") && NNSVG.reference(href) == null) loadImage(href, fileOf(c)) else null
                        if (image != null && image.width > 0 && image.height > 0) {
                            // a picture (SVG 2 §16.2's image rules): fitted into the subregion by preserveAspectRatio
                            val natural = RectF(0f, 0f, image.width.toFloat(), image.height.toFloat())
                            val rect = RectF(natural).also { NNSVGGeometry.viewBoxTransform(natural, attr(c, "preserveAspectRatio"), p.subregion).mapRect(it) }
                            p.image = NNSVGNode().also { it.picture = image; it.pictureRect = rect }
                        }
                    }
                }
            }
            out.primitives.add(p)
        }
        return out
    }

    // MARK: Clipping and masking

    /** The bounding box of a node's content in its user space (fill geometry; for objectBoundingBox units). */
    private fun bounds(n: NNSVGNode): RectF? {
        n.shape?.let { return tightBounds(it.path) }
        n.pictureRect?.let { r ->
            val c = n.clips.firstOrNull()?.let { RectF().also { b -> it.computeBounds(b, true) } }
            return if (c == null) RectF(r) else RectF(r).also { if (!it.intersect(c)) it.setEmpty() }
        }
        var out: RectF? = null
        for (c in n.children) {
            val b = bounds(c) ?: continue
            c.transform?.mapRect(b)
            if (out == null) out = RectF(b) else out.union(b)
        }
        return out
    }

    /** The exact bounds of a path's outline (not of its control points, as Path.computeBounds gives). */
    private fun tightBounds(p: Path): RectF {
        val pts = p.approximate(0.25f) // fraction, x, y per point
        if (pts.size < 3) return RectF()
        var l = Float.POSITIVE_INFINITY
        var t = Float.POSITIVE_INFINITY
        var r = Float.NEGATIVE_INFINITY
        var b = Float.NEGATIVE_INFINITY
        var i = 0
        while (i + 2 < pts.size) {
            val x = pts[i + 1]
            val y = pts[i + 2]
            if (x < l) l = x
            if (x > r) r = x
            if (y < t) t = y
            if (y > b) b = y
            i += 3
        }
        return RectF(l, t, r, b)
    }

    /** A `<clipPath>`'s clip region for an element whose bounding box is `bbox` (CSS Masking 1 §6.1): the union of its
     *  children's geometry — shapes, text and `<use>` of a shape or text (containers are not clip content) — each with
     *  its own clip-rule, transform (attribute or CSS, transform-origin and -box as drawn) and clip-path, then the
     *  clipPath's own transform/units and its clip-path (intersected when drawn). A single child is kept as it is;
     *  several, or a child's clip-path, are combined with path operations (each part filled by its rule). */
    private fun clipPaths(clip: NNElement, bbox: RectF): List<Path>? {
        val cs = style(clip) ?: restyle(clip, null, null) ?: return null
        return guarded(clip) {
            val parts = ArrayList<Path>()
            for (c in clip.children) if (!c.isText) parts.addAll(clipContent(c, cs, false))
            // its transform: the attribute or CSS `transform` (Masking 1 §6.1, Transforms 1 §5), around its content's box
            val content = { var box: RectF? = null; for (p in parts) { val b = tightBounds(p); if (box == null) box = b else box.union(b) }; box }
            var transform = ownTransform(clip, cs, content, content)
            if (NNSVG.string(clip, "clipPathUnits") == "objectBoundingBox") {
                if (bbox.width() <= 0 || bbox.height() <= 0) return@guarded null
                transform = NNSVG.then(transform, NNSVG.boxMatrix(bbox))
            }
            val out = ArrayList<Path>()
            val one = if (parts.size == 1) parts[0] else union(parts)
            transform?.let { one.transform(it) }
            out.add(one)
            referenced(cs[NNProp.clipPath])?.takeIf { it.tag == "clipPath" }?.let { nested -> clipPaths(nested, bbox)?.let { out.addAll(it) } }
            out
        }
    }

    /** One child of a clipPath as clip geometry in its parent's user space (`clipPaths`), each path with its fill type. */
    private fun clipContent(e: NNElement, parent: NNComputedStyle, reparented: Boolean): List<Path> {
        val s = styleOf(e, parent, reparented) ?: return emptyList()
        if (s.display == "none") return emptyList()
        val visible = (s[NNProp.visibility].keyword ?: "visible") == "visible"
        val rule = if (s[NNProp.clipRule].keyword == "evenodd") Path.FillType.EVEN_ODD else Path.FillType.WINDING
        var local = ArrayList<Path>()
        var dx = 0f; var dy = 0f // a use element's x/y: part of its transform (SVG 2 §5.6.2), after its clip-path
        when (e.tag) {
            "use" -> {
                val ref = NNSVG.href(e)?.let { element(it, e) } ?: return emptyList()
                if (ref.tag != "text" && ref.tag !in SHAPES) return emptyList()
                val font = s.fontSize.toFloat()
                val x = NNSVG.string(e, "x")?.let { NNSVG.length(it, NNSVG.Axis.X, vw, vh, font, rem = rem) } ?: 0f
                val y = NNSVG.string(e, "y")?.let { NNSVG.length(it, NNSVG.Axis.Y, vw, vh, font, rem = rem) } ?: 0f
                dx = x; dy = y
                local.addAll(clipContent(ref, s, true))
            }
            "text" -> {
                if (!visible) return emptyList()
                for (c in text(e, s, reparented).children) {
                    val sh = c.shape ?: continue
                    val p = Path(sh.path)
                    c.transform?.let { p.transform(it) }
                    p.fillType = rule
                    local.add(p)
                }
            }
            else -> {
                if (e.tag !in SHAPES || !visible) return emptyList()
                val p = geometry(e, s) ?: return emptyList()
                p.fillType = rule
                local.add(p)
            }
        }
        if (local.isEmpty()) return local
        var box: RectF? = null
        for (p in local) { val b = tightBounds(p); if (box == null) box = b else box.union(b) }
        referenced(s[NNProp.clipPath])?.takeIf { it.tag == "clipPath" }?.let { c -> // the child's own clip-path, in its user space
            val clips = clipPaths(c, box ?: RectF()) ?: emptyList()
            val region = union(local)
            for (k in clips) region.op(k, Path.Op.INTERSECT)
            local = if (clips.isEmpty()) ArrayList() else arrayListOf(region)
        }
        val own = ownTransform(e, s, { box }, { box })
        if (own == null && dx == 0f && dy == 0f) return local
        val m = own?.let { Matrix(it) } ?: Matrix()
        m.preTranslate(dx, dy)
        for (p in local) p.transform(m)
        return local
    }


    /** The union of clip parts as one path (each filled by its own type). */
    private fun union(parts: List<Path>): Path {
        if (parts.isEmpty()) return Path()
        if (parts.size == 1 && parts[0].fillType == Path.FillType.WINDING) return parts[0]
        val out = Path(parts[0])
        if (parts.size == 1) { out.op(Path(), Path.Op.UNION); return out } // its rule's region, nonzero
        for (i in 1 until parts.size) out.op(parts[i], Path.Op.UNION)
        return out
    }

    private fun mask(m: NNElement, bbox: RectF): NNSVGMask? {
        val ms = style(m) ?: restyle(m, null, null) ?: return null
        return guarded(m) {
            val font = ms.fontSize.toFloat()
            val userSpace = NNSVG.string(m, "maskUnits") == "userSpaceOnUse"
            fun coordinate(k: String, d: String, axis: NNSVG.Axis): Float {
                val t = NNSVG.string(m, k) ?: d
                if (userSpace) return NNSVG.length(t, axis, vw, vh, font, rem = rem) ?: 0f
                val f = NNSVG.fraction(t) ?: 0f
                return when {
                    k == "x" -> bbox.left + f * bbox.width()
                    k == "y" -> bbox.top + f * bbox.height()
                    axis == NNSVG.Axis.X -> f * bbox.width()
                    else -> f * bbox.height()
                }
            }
            if (!userSpace && (bbox.width() <= 0 || bbox.height() <= 0)) return@guarded null
            val out = NNSVGMask()
            out.alpha = (ms[NNProp.maskType] as? NNStyleValue.Keyword)?.value == "alpha"
            val x = coordinate("x", "-10%", NNSVG.Axis.X)
            val y = coordinate("y", "-10%", NNSVG.Axis.Y)
            out.rect = RectF(x, y, x + coordinate("width", "120%", NNSVG.Axis.X), y + coordinate("height", "120%", NNSVG.Axis.Y))
            val content = NNSVGNode()
            if (NNSVG.string(m, "maskContentUnits") == "objectBoundingBox") content.transform = NNSVG.boxMatrix(bbox)
            content.children.addAll(children(m, ms, false))
            out.content = content
            out
        }
    }

    // MARK: Markers

    /** Marker instances at the vertices of a path, line, polyline or polygon (`marker-start`, `-mid`, `-end`). */
    private fun markers(e: NNElement, s: NNComputedStyle, strokeWidth: Float, nonScaling: Boolean): List<NNSVGNode> {
        if (s[NNProp.markerStart] == NONE && s[NNProp.markerMid] == NONE && s[NNProp.markerEnd] == NONE) return emptyList()
        val refs = listOf(s[NNProp.markerStart], s[NNProp.markerMid], s[NNProp.markerEnd]).map { v -> referenced(v)?.takeIf { it.tag == "marker" } }
        if (refs.all { it == null }) return emptyList()
        val vertices: List<NNSVGPath.Vertex> = when (e.tag) {
            "path" -> NNSVGPath.parseWithVertices(NNSVG.string(e, "d") ?: "").second
            "line" -> {
                val font = s.fontSize.toFloat()
                fun len(k: String, axis: NNSVG.Axis) = NNSVG.string(e, k)?.let { NNSVG.length(it, axis, vw, vh, font, rem = rem) } ?: 0f
                NNSVGPath.vertices(floatArrayOf(len("x1", NNSVG.Axis.X), len("y1", NNSVG.Axis.Y), len("x2", NNSVG.Axis.X), len("y2", NNSVG.Axis.Y)), false)
            }
            else -> {
                val v = NNSVG.numbers(NNSVG.string(e, "points") ?: "")
                NNSVGPath.vertices(if (v.size % 2 == 0) v else v.copyOf(v.size - 1), e.tag == "polygon")
            }
        }
        if (vertices.isEmpty()) return emptyList()
        val out = ArrayList<NNSVGNode>()
        for ((i, v) in vertices.withIndex()) {
            val which = if (i == 0) 0 else if (i == vertices.size - 1) 2 else 1
            val m = refs[which] ?: continue
            marker(m, v, i == 0, strokeWidth, nonScaling)?.let { out.add(it) }
        }
        return out
    }

    private fun marker(m: NNElement, v: NNSVGPath.Vertex, start: Boolean, strokeWidth: Float, nonScaling: Boolean): NNSVGNode? {
        val ms = style(m) ?: restyle(m, null, null) ?: return null
        return guarded(m) {
            val font = ms.fontSize.toFloat()
            fun len(k: String, d: Float, axis: NNSVG.Axis) = NNSVG.string(m, k)?.let { NNSVG.length(it, axis, vw, vh, font, rem = rem) } ?: d
            val w = len("markerWidth", 3f, NNSVG.Axis.X)
            val h = len("markerHeight", 3f, NNSVG.Axis.Y)
            if (w <= 0 || h <= 0) return@guarded null
            val angle = when (val o = NNSVG.string(m, "orient") ?: "0") {
                "auto" -> v.angle
                "auto-start-reverse" -> if (start) v.angle + Math.PI.toFloat() else v.angle
                else -> NNSVG.angle(o) ?: 0f
            }
            val userSpace = NNSVG.string(m, "markerUnits") == "userSpaceOnUse"
            val scale = if (userSpace) 1f else strokeWidth
            val vb = NNSVG.viewBox(m)
            val toViewport = vb?.let { NNSVGGeometry.viewBoxTransform(it, NNSVG.string(m, "preserveAspectRatio"), RectF(0f, 0f, w, h)) }
            val ref = floatArrayOf(len("refX", 0f, NNSVG.Axis.X), len("refY", 0f, NNSVG.Axis.Y))
            toViewport?.mapPoints(ref)
            val n = NNSVGNode()
            n.transform = Matrix().apply {
                setTranslate(-ref[0], -ref[1])
                postScale(scale, scale)
                postRotate(Math.toDegrees(angle.toDouble()).toFloat())
                postTranslate(v.x, v.y)
            }
            val content = NNSVGNode()
            content.transform = toViewport
            val ow = vw
            val oh = vh
            if (vb != null) { vw = vb.width(); vh = vb.height() } else { vw = w; vh = h }
            content.children.addAll(children(m, ms, false))
            vw = ow
            vh = oh
            n.children.add(content)
            if (nonScaling && !userSpace) n.markerAnchor = android.graphics.PointF(v.x, v.y)
            // the marker's viewport clips it unless its overflow is visible or auto (hidden by default: NNInlineStyle.markerOverflow;
            // the attribute, its style attribute or a rule)
            if (ms[NNProp.overflowX].keyword != "visible" && ms[NNProp.overflowX].keyword != "auto") {
                n.clips = listOf(Path().apply { addRect(0f, 0f, w, h, Path.Direction.CW) })
            }
            n
        }
    }

    // MARK: Text

    /** One laid-out run of a text element: characters of one element, positioned together. */
    /** `element`: the innermost element of its characters (text, tspan), for hit testing. */
    private class Run(val style: NNComputedStyle, val element: NNElement?, var x: Float, var y: Float, val chunk: Int) {
        val text = StringBuilder()
        var width = 0f
        var path: Path? = null
        /** On a textPath: the path, and the run's grapheme clusters (outline at the run's origin, x, advance). */
        var onPath: OnPath? = null
        val clusters = ArrayList<Cluster>()
        /** The opacity of its tspan/textPath/a ancestors (the text element's own is its group's), multiplied */
        var opacity = 1f
        /** textLength: its clusters laid out apart (`spacing`, added per character), or its glyphs stretched (`stretch`) */
        var clustered = false
        var spacing = 0f
        var stretch = 1f
        /** The `rotate` attribute (SVG 2 §11.4): each character's supplemental rotation in degrees (one per code point),
         *  and whether any is not 0 (then its clusters are placed one by one, each turned about its origin on the baseline) */
        val rotations = ArrayList<Float>()
        var rotated = false
        /** The styles of its elements that declare text-decoration lines (outermost first), and its glyphs' shift from
         *  the alphabetic baseline (dominant-baseline) */
        var decorations: List<NNComputedStyle> = emptyList()
        var shift = 0f
    }

    /** A run's text decorations of the element styled `ds` (SVG 2 §11.12: filled and stroked as that element's text), where
     *  Blink places them, in user units: the thickness a tenth of the font size (or text-decoration-thickness), an
     *  underline's top half of it below the baseline (or text-underline-offset), an overline's top at the ascent, a
     *  line-through centred a third of the ascent above the baseline. `under`: underlines and overlines (painted before
     *  the glyphs), else line-throughs (after). Solid lines only. */
    private fun decorationPath(r: Run, ds: NNComputedStyle, under: Boolean): Path? {
        val line = ds[NNProp.textDecorationLine].keyword ?: "none"
        val size = ds.fontSize.toFloat()
        val p = TextPaint(fonts?.paint(ds) ?: defaultPaint(ds)).also { it.textSize = size }
        val ascent = -p.fontMetrics.ascent
        val t = ds[NNProp.textDecorationThickness].number?.toFloat() ?: (size / 10)
        if (t <= 0f || r.width <= 0f) return null
        val out = Path()
        fun band(top: Float) = out.addRect(r.x, r.y + r.shift + top, r.x + r.width, r.y + r.shift + top + t, Path.Direction.CW)
        if (under) {
            // (dominant-baseline: central: at the em box's bottom, y + half the font size, as Blink draws it, measured)
            val auto = if (r.style[NNProp.dominantBaseline].keyword == "central") size / 2 - r.shift else t / 2
            if (line.contains("underline")) band(ds[NNProp.textUnderlineOffset].number?.toFloat() ?: auto)
            if (line.contains("overline")) band(-ascent)
        } else if (line.contains("line-through")) {
            band(-ascent / 3 - t / 2)
        }
        return if (out.isEmpty) null else out
    }

    /** `start`: its first UTF-16 index in the run's text. */
    private class Cluster(val path: Path, val x: Float, val advance: Float, val start: Int)

    /** A textPath's path in the text's user space (SVG 2 §11.8.1: its `path` attribute, else the shape `href` names,
     *  with that shape's transform), measured, and where its text starts along it (`startOffset`: a percentage of the
     *  length, else a length scaled by the shape's `pathLength`); `side="right"` reverses the direction. */
    private class OnPath(val measure: NNSVGPathMeasure, val start: Float, val reversed: Boolean)

    private fun onPath(tp: NNElement, s: NNComputedStyle): OnPath? {
        var path: Path? = null
        var scale = 1f
        NNSVG.string(tp, "path")?.let { d -> val p = NNSVGPath.parse(d); if (!p.isEmpty) path = p }
        if (path == null) {
            val ref = NNSVG.href(tp)?.let { element(it, tp) }
            val g = ref?.let { geometry(it, style(it) ?: s) }
            if (ref != null && g != null) {
                val pl = NNSVG.string(ref, "pathLength")?.toDoubleOrNull()
                if (pl != null && pl >= 0) scale = if (pl == 0.0) Float.POSITIVE_INFINITY else NNSVGPathMeasure(g).length / pl.toFloat()
                // the shape's own transform: its attribute or CSS transform, around its transform-origin (as it is drawn)
                val box = tightBounds(g)
                ownTransform(ref, style(ref) ?: s, { box }, { box })?.let { g.transform(it) }
                path = g
            }
        }
        val measure = NNSVGPathMeasure(path ?: return null)
        var start = 0f
        NNSVG.string(tp, "startOffset")?.trim()?.let { o ->
            if (o.endsWith("%")) start = (NNSVG.fraction(o) ?: 0f) * measure.length
            else NNSVG.length(o, NNSVG.Axis.OTHER, vw, vh, s.fontSize.toFloat(), rem = rem)?.let { if (it != 0f) start = it * scale }
        }
        return OnPath(measure, start, NNSVG.string(tp, "side") == "right")
    }

    private class Owner(val e: NNElement, val s: NNComputedStyle, val index: Int)
    private class Ch(val cp: Int, val owners: List<Owner>, val textPath: NNElement?)

    /** `<text>`: its characters (whitespace collapsed as CSS `white-space: normal`), positioned by the x/y/dx/dy lists of
     *  the text and its tspans (the innermost element with a value at a character's index wins), laid out in runs with
     *  the platform's text shaping, shifted per chunk for `text-anchor`; one shape per run. */
    private fun text(e: NNElement, s: NNComputedStyle, reparented: Boolean): NNSVGNode {
        val chars = ArrayList<Ch>()
        val counts = java.util.IdentityHashMap<NNElement, Int>()
        var lastSpace = true
        fun collect(el: NNElement, st: NNComputedStyle, owners: List<Pair<NNElement, NNComputedStyle>>) {
            for (c in el.children) {
                if (c.isText) {
                    // text-transform (CSS Text 3 §2.1): uppercase, lowercase, a word's first letter for capitalize
                    val tt = st[NNProp.textTransform].keyword
                    val raw = c.text ?: ""
                    val t = when (tt) { "uppercase" -> raw.uppercase(); "lowercase" -> raw.lowercase(); else -> raw }
                    var i = 0
                    while (i < t.length) {
                        val u0 = t.codePointAt(i)
                        i += Character.charCount(u0)
                        val space = u0 == ' '.code || u0 == '\n'.code || u0 == '\t'.code || u0 == '\r'.code
                        if (space && lastSpace) continue
                        val u = if (tt == "capitalize" && lastSpace && !space) String(Character.toChars(u0)).uppercase().codePointAt(0) else u0
                        lastSpace = space
                        val list = owners.map { (o, os) ->
                            val k = counts[o] ?: 0
                            counts[o] = k + 1
                            Owner(o, os, k)
                        }
                        chars.add(Ch(if (space) ' '.code else u, list, owners.lastOrNull { it.first.tag == "textPath" }?.first))
                    }
                } else if (c.tag == "tspan" || c.tag == "textPath" || c.tag == "a") {
                    val cs = styleOf(c, st, reparented) ?: continue
                    if (cs.display == "none") continue
                    collect(c, cs, owners + Pair(c, cs))
                }
            }
        }
        collect(e, s, listOf(Pair(e, s)))
        while (chars.isNotEmpty() && chars[chars.size - 1].cp == ' '.code) chars.removeAt(chars.size - 1) // trailing space
        val group = NNSVGNode()
        if (chars.isEmpty()) return group
        fun value(owners: List<Owner>, key: String, axis: NNSVG.Axis): Float? {
            for (k in owners.indices.reversed()) {
                val o = owners[k]
                val t = NNSVG.string(o.e, key) ?: continue
                val parts = t.split(' ', ',').filter { it.isNotEmpty() }
                if (o.index < parts.size) return NNSVG.length(parts[o.index], axis, vw, vh, o.s.fontSize.toFloat(), rem = rem)
            }
            return null
        }
        // `rotate` (SVG 2 §11.10.2.4): the innermost element with a list gives the character its value at its index, or its
        // last value past the list's end
        fun rotation(owners: List<Owner>): Float {
            for (k in owners.indices.reversed()) {
                val o = owners[k]
                val v = NNSVG.numbers(NNSVG.string(o.e, "rotate") ?: continue)
                if (v.isNotEmpty()) return v[min(o.index, v.size - 1)]
            }
            return 0f
        }
        // textLength on the text element (SVG 2 §11.7.2; not on a textPath): lengthAdjust spacing or spacingAndGlyphs
        val textLength = NNSVG.string(e, "textLength")?.let { NNSVG.length(it, NNSVG.Axis.X, vw, vh, s.fontSize.toFloat(), rem = rem) }
            ?.takeIf { it >= 0f }
        val stretches = NNSVG.string(e, "lengthAdjust") == "spacingAndGlyphs"
        // runs: a new one at each character with a position of its own or another element than the previous one's
        val runs = ArrayList<Run>()
        var penX = 0f
        var penY = 0f
        var chunk = 0
        var current: Run? = null
        fun finish() {
            val r = current ?: return
            if (r.rotated) r.clustered = true
            layout(r)
            penX = r.x + r.width
            penY = r.y
            runs.add(r)
            current = null
        }
        // a textPath starts a chunk at its start offset; inside it x and dx are along the path, dy across it (y is ignored)
        var textPath: NNElement? = null
        var path: OnPath? = null
        for (c in chars) {
            if (c.textPath !== textPath) {
                finish()
                textPath = c.textPath
                path = textPath?.let { tp -> onPath(tp, c.owners.lastOrNull { it.e === tp }?.s ?: s) }
                penX = path?.start ?: penX; penY = 0f; chunk++
            }
            if (textPath != null && path == null) continue // no path: its text is not rendered
            val tp = textPath
            val positioned = if (tp == null) c.owners else c.owners.dropWhile { it.e !== tp }
            val x = value(positioned, "x", NNSVG.Axis.X)?.let { it + (path?.start ?: 0f) }
            val y = if (path == null) value(c.owners, "y", NNSVG.Axis.Y) else null
            val dx = value(positioned, "dx", NNSVG.Axis.X)
            val dy = value(positioned, "dy", NNSVG.Axis.Y)
            val owner = c.owners[c.owners.size - 1]
            val cur = current
            if (cur == null || x != null || y != null || dx != null || dy != null || (cur.style !== owner.s && cur.style != owner.s)) {
                finish()
                if (x != null || y != null) chunk++
                current = Run(owner.s, if (recordsElements && !reparented) owner.e else null, (x ?: penX) + (dx ?: 0f), (y ?: penY) + (dy ?: 0f), chunk)
                current!!.onPath = path
                current!!.clustered = textLength != null && !stretches
                // a display: contents element generates no box: its own decoration reaches nothing (css-text-decor-3 §2)
                current!!.decorations = c.owners.map { it.s }.filter { it.display != "contents" && (it[NNProp.textDecorationLine].keyword ?: "none") != "none" }
                current!!.opacity = c.owners.drop(1).fold(1f) { a, o -> a * (o.s[NNProp.opacity].number ?: 1.0).toFloat().coerceIn(0f, 1f) }
            }
            current!!.text.appendCodePoint(c.cp)
            val angle = rotation(c.owners)
            current!!.rotations.add(angle)
            if (angle != 0f) current!!.rotated = true
        }
        finish()
        // "resolve text length" (before anchoring): the characters' advance from the first to the last made textLength
        if (textLength != null && runs.isNotEmpty() && runs.all { it.onPath == null }) {
            var a = Float.POSITIVE_INFINITY
            var b = Float.NEGATIVE_INFINITY
            for (r in runs) { a = min(a, r.x); b = max(b, r.x + r.width) }
            if (b > a) {
                if (stretches) {
                    val k = textLength / (b - a)
                    for (r in runs) { r.x = a + (r.x - a) * k; r.width *= k; r.stretch = k }
                } else {
                    val n = runs.sumOf { it.clusters.size }
                    if (n > 1) {
                        val delta = (textLength - (b - a)) / (n - 1)
                        var index = 0
                        for (r in runs) {
                            r.x += index * delta
                            r.spacing = delta
                            r.width += max(r.clusters.size - 1, 0) * delta
                            index += r.clusters.size
                        }
                    }
                }
            }
        }
        // text-anchor per chunk, from the chunk's first run (its element's computed value)
        var start = 0
        while (start < runs.size) {
            var end = start
            while (end + 1 < runs.size && runs[end + 1].chunk == runs[start].chunk) end++
            val left = runs[start].x
            var right = left
            for (i in start..end) right = max(right, runs[i].x + runs[i].width)
            // start and end are the chunk's start and end in its direction (SVG 2 §11.10.1: right-to-left, start is the right)
            val rtl = runs[start].style[NNProp.direction].keyword == "rtl"
            val shift = when (runs[start].style[NNProp.textAnchor].keyword) {
                "middle" -> -(right - left) / 2
                "end" -> if (rtl) 0f else -(right - left)
                else -> if (rtl) -(right - left) else 0f
            }
            for (i in start..end) runs[i].x += shift
            start = end + 1
        }
        for (r in runs) {
            val op = r.onPath
            val placed: Path
            // each cluster's rotate value (its first character's), about its origin on the baseline
            fun turn(g: Cluster): Float = if (!r.rotated) 0f else r.rotations.getOrElse(r.text.codePointCount(0, g.start)) { 0f }
            if (op != null) { // each cluster's midpoint on the path, its baseline along the path's direction there
                placed = Path()
                val pos = FloatArray(3)
                for (g in r.clusters) {
                    val mid = r.x + g.x + g.advance / 2
                    if (!op.measure.position(if (op.reversed) op.measure.length - mid else mid, pos)) continue
                    val m = Matrix()
                    m.setRotate(turn(g))
                    m.postTranslate(-g.advance / 2, r.y)
                    m.postRotate(Math.toDegrees((if (op.reversed) pos[2] + Math.PI.toFloat() else pos[2]).toDouble()).toFloat())
                    m.postTranslate(pos[0], pos[1])
                    placed.addPath(g.path, m)
                }
                if (placed.isEmpty) continue
            } else if (r.clustered) { // textLength's spacing: each cluster at its advance plus the added space
                placed = Path()
                for ((j, g) in r.clusters.withIndex()) {
                    val m = Matrix()
                    m.setScale(r.stretch, 1f)
                    m.postRotate(turn(g))
                    m.postTranslate(r.x + g.x * r.stretch + j * r.spacing, r.y)
                    placed.addPath(g.path, m)
                }
                if (placed.isEmpty) continue
            } else {
                placed = r.path ?: continue
                if (r.stretch != 1f) placed.transform(Matrix().apply { setScale(r.stretch, 1f) })
                placed.offset(r.x, r.y)
            }
            // text decorations (not along a path or on turned glyphs): the run's own element's in its glyphs' geometry
            // (one fill and one stroke, in paint-order), an ancestor's as shapes of its paint around them
            val after = ArrayList<NNSVGNode>()
            fun decoration(path: Path, ds: NNComputedStyle): NNSVGNode {
                val shape = NNSVGShape(path)
                style(shape, ds, (ds[NNProp.visibility].keyword ?: "visible") == "visible")
                return NNSVGNode(shape).also { it.element = r.element; it.opacity = r.opacity }
            }
            for (ds in if (op == null && !r.rotated) r.decorations else emptyList()) {
                val under = decorationPath(r, ds, true)
                val through = decorationPath(r, ds, false)
                if (ds == r.style) {
                    under?.let { placed.addPath(it) }
                    through?.let { placed.addPath(it) }
                } else {
                    under?.let { group.children.add(decoration(it, ds)) }
                    through?.let { after.add(decoration(it, ds)) }
                }
            }
            val shape = NNSVGShape(placed)
            style(shape, r.style, (r.style[NNProp.visibility].keyword ?: "visible") == "visible")
            shape.hitBox = true
            group.children.add(NNSVGNode(shape).also { it.element = r.element; it.opacity = r.opacity; it.shadows = shadows(r.style) })
            group.children.addAll(after)
        }
        return group
    }

    /** The text-shadows of a run's style (none when it is not visible), the color `currentColor` when not given
     *  (NNSVG.swift NNSVGShadow.of). */
    private fun shadows(s: NNComputedStyle): List<NNSVGShadow> {
        if ((s[NNProp.visibility].keyword ?: "visible") != "visible") return emptyList()
        return s[NNProp.textShadow].list.orEmpty().mapNotNull { (it as? NNStyleValue.Obj)?.members }.map { o ->
            NNSVGShadow((o["x"]?.number ?: 0.0).toFloat(), (o["y"]?.number ?: 0.0).toFloat(), (o["blur"]?.number ?: 0.0).toFloat(),
                argb(s.colorMatrix.apply(o["color"]?.color ?: s.color)))
        }
    }

    /** Shapes a run: its glyph outlines at the origin (baseline at y = 0, shifted for dominant-baseline) and its advance. */
    private fun layout(r: Run) {
        val s = r.style
        val p = TextPaint(fonts?.paint(s) ?: defaultPaint(s))
        p.textSize = s.fontSize.toFloat() // user units (the fonts' paints are in device px)
        val text = r.text.toString()
        r.width = p.measureText(text)
        val fm = p.fontMetrics
        val baseline = when (s[NNProp.dominantBaseline].keyword) {
            "middle" -> Rect().also { p.getTextBounds("x", 0, 1, it) }.let { -it.top / 2f }
            "central" -> (-fm.ascent - fm.descent) / 2
            "hanging" -> -fm.ascent * 0.8f
            "text-before-edge", "text-top" -> -fm.ascent
            "text-after-edge", "text-bottom", "ideographic" -> -fm.descent
            "mathematical" -> -fm.ascent / 2
            else -> 0f
        }
        val path = Path()
        // the run's bidi paragraph is in the `direction` property's direction (SVG 2 §11.10.2), never guessed from its text
        // (a leading Hebrew word does not make an ltr run right-to-left): an isolate of that direction (RLI/LRI … PDI: no
        // glyphs); not on a path or spaced/turned glyphs
        if (r.onPath == null && !r.clustered) {
            val iso = (if (s[NNProp.direction].keyword == "rtl") "\u2067" else "\u2066") + text + "\u2069"
            p.getTextPath(iso, 0, iso.length, 0f, baseline, path)
        } else {
            p.getTextPath(text, 0, text.length, 0f, baseline, path)
        }
        r.path = path
        r.shift = baseline
        if (r.onPath != null || r.clustered) { // grapheme clusters, each at its advance in the shaped run
            val it = java.text.BreakIterator.getCharacterInstance()
            it.setText(text)
            var start = it.first()
            var end = it.next()
            while (end != java.text.BreakIterator.DONE) {
                val x0 = p.getRunAdvance(text, 0, text.length, 0, text.length, false, start)
                val x1 = p.getRunAdvance(text, 0, text.length, 0, text.length, false, end)
                val g = Path()
                p.getTextPath(text, start, end, 0f, baseline, g)
                r.clusters.add(Cluster(g, min(x0, x1), kotlin.math.abs(x1 - x0), start))
                start = end
                end = it.next()
            }
        }
    }

    private fun defaultPaint(s: NNComputedStyle): TextPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        val italic = s[NNProp.fontStyle].keyword == "italic" || s[NNProp.fontStyle].keyword == "oblique"
        typeface = Typeface.create(null as Typeface?, s.fontWeight.toInt().coerceIn(1, 1000), italic) // null: the default family
        if (s.letterSpacing != 0.0 && s.fontSize > 0) letterSpacing = (s.letterSpacing / s.fontSize).toFloat()
    }

    companion object {
        private val NONE = NNStyleValue.Keyword("none")
        val SHAPES = setOf("path", "rect", "circle", "ellipse", "line", "polyline", "polygon")
        private const val MAX_NESTED_WORK = 20_000
        private const val NESTED_WORK_PER_ELEMENT = 16
    }
}

/** `data:` pictures and SVG documents referenced by drawings without a loader (an `<img src=x.svg>` file, the test
 *  harness), decoded synchronously and kept per URI (a few: they are inline in their documents). */
object NNSVGData {
    private val images = HashMap<String, android.graphics.Bitmap?>()
    private val files = HashMap<String, NNSVGFile?>()

    @Synchronized fun image(uri: String): android.graphics.Bitmap? {
        if (images.containsKey(uri)) return images[uri]
        val b = dev.nextnative.render.NNImages.dataUri(uri)?.let { android.graphics.BitmapFactory.decodeByteArray(it, 0, it.size) }
        if (images.size > 32) images.clear()
        images[uri] = b
        return b
    }

    @Synchronized fun file(uri: String): NNSVGFile? {
        if (files.containsKey(uri)) return files[uri]
        val f = dev.nextnative.render.NNImages.dataUri(uri)?.toString(Charsets.UTF_8)?.let { NNSVGXML.parse(it) }
            ?.let { NNSVGFile(it, null, NNStyleEnv(false, 0.0, 0.0)) }
        if (files.size > 32) files.clear()
        files[uri] = f
        return f
    }
}

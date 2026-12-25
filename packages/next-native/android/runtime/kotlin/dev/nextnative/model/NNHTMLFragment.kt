// `dangerouslySetInnerHTML={{ __html }}` (a CMS page's body, a product description): the HTML string as element nodes,
// which the tree renderer builds like the payload's own (styles from the style table: the string's classes and tags
// match the app's CSS as in Chrome). A tolerant fragment parser, not the HTML5 tree builder: start/end/void tags,
// attributes (quoted, unquoted, bare), character references, comments, a `<p>` closed by a block start tag, `<li>` by the
// next `<li>`, end tags closing what they match; inside an `<svg>` SVG's mixed-case tag and attribute names (`viewBox`,
// `linearGradient`) as an HTML parser restores them, and its hyphenated attributes as React props (`strokeWidth`); `script` (never run from innerHTML) and `style` content are dropped.
// Nothing is sanitized beyond that, as React does not sanitize, except that the runtime's own `nn-*` tags (web islands,
// overlays, toasts, segments, slots) are inert here as in Chrome: renamed `x-nn-*`, an unknown element like any other.
// The twin of ios/Runtime/Model/NNHTMLFragment.swift.
package dev.nextnative.model

object NNHTMLFragment {
    private val voidTags = setOf("area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr")
    private val closesP = setOf("address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset", "figcaption", "figure",
        "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "main", "menu", "nav", "ol", "p", "pre", "section", "table", "ul")
    private val entities = mapOf("amp" to "&", "lt" to "<", "gt" to ">", "quot" to "\"", "apos" to "'", "nbsp" to " ", "copy" to "©",
        "reg" to "®", "trade" to "™", "hellip" to "…", "mdash" to "—", "ndash" to "–", "lsquo" to "‘", "rsquo" to "’", "ldquo" to "“", "rdquo" to "”",
        "bull" to "•", "middot" to "·", "deg" to "°", "times" to "×", "euro" to "€", "laquo" to "«", "raquo" to "»")

    private class Open(val tag: String, val props: Map<String, NNValue>) { val children = ArrayList<NNNode>() }

    /** SVG's mixed-case names from their lowercase form, which an HTML parser restores inside an svg (HTML §13.2.6.5,
     *  "adjust SVG tag names" and "adjust SVG attributes"): the drawing reads `viewBox`, not `viewbox`. */
    val svgNames: Map<String, String> = ("altGlyph altGlyphDef altGlyphItem animateColor animateMotion animateTransform " +
        "clipPath feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap " +
        "feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode " +
        "feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence foreignObject glyphRef " +
        "linearGradient radialGradient textPath attributeName attributeType baseFrequency baseProfile calcMode clipPathUnits " +
        "diffuseConstant edgeMode filterUnits gradientTransform gradientUnits kernelMatrix kernelUnitLength keyPoints " +
        "keySplines keyTimes lengthAdjust limitingConeAngle markerHeight markerUnits markerWidth maskContentUnits maskUnits " +
        "numOctaves pathLength patternContentUnits patternTransform patternUnits pointsAtX pointsAtY pointsAtZ preserveAlpha " +
        "preserveAspectRatio primitiveUnits refX refY repeatCount repeatDur requiredExtensions requiredFeatures " +
        "specularConstant specularExponent spreadMethod startOffset stdDeviation stitchTiles surfaceScale systemLanguage " +
        "tableValues targetX targetY textLength viewBox viewTarget xChannelSelector yChannelSelector zoomAndPan")
        .split(' ').associateBy { it.lowercase() }

    fun parse(html: String): List<NNNode> {
        val stack = arrayListOf(Open("", emptyMap()))
        val s = html
        var i = 0
        fun close(count: Int) = repeat(count) {
            val open = stack.removeAt(stack.size - 1)
            stack.last().children.add(NNNode.Element(open.tag, null, open.props, open.children))
        }
        fun text(t: String) {
            val inPre = stack.any { it.tag == "pre" || it.tag == "textarea" }
            if (!inPre && t.contains('\n') && t.all { it.isWhitespace() }) return // the HTML's formatting between tags
            val children = stack.last().children
            val prev = children.lastOrNull()
            if (prev is NNNode.Text) children[children.size - 1] = NNNode.Text(prev.value + t) else children.add(NNNode.Text(t))
        }
        fun ws(c: Char) = c.isWhitespace()
        while (i < s.length) {
            if (s[i] != '<') {
                val start = i
                while (i < s.length && s[i] != '<') i++
                text(decode(s.substring(start, i)))
                continue
            }
            if (s.startsWith("<!--", i)) { i = s.indexOf("-->", i + 4).let { if (it < 0) s.length else it + 3 }; continue }
            if (i + 1 < s.length && (s[i + 1] == '!' || s[i + 1] == '?')) { i = s.indexOf('>', i).let { if (it < 0) s.length else it + 1 }; continue }
            val closing = i + 1 < s.length && s[i + 1] == '/'
            var j = i + if (closing) 2 else 1
            val nameStart = j
            while (j < s.length && (s[j].isLetter() || s[j] in '0'..'9' || s[j] == '-' || s[j] == ':')) j++
            var name = s.substring(nameStart, j).lowercase().let { if (it.startsWith("nn-")) "x-$it" else it } // not the runtime's nn-web / nn-overlay / …: inert
            if (name.isEmpty()) { text("<"); i++; continue } // a bare `<`: text
            // in SVG content (an svg, not under its foreignObject): SVG's names, its attributes as React props
            val svg = stack.indexOfLast { it.tag == "svg" }; val foreign = stack.indexOfLast { it.tag == "foreignObject" }
            val inSVG = name == "svg" || (svg > 0 && (closing || foreign < svg)) // `</foreignObject>` too
            if (inSVG) name = svgNames[name] ?: name
            // attributes up to the tag's `>`
            val props = LinkedHashMap<String, NNValue>()
            var selfClosing = false
            while (j < s.length && s[j] != '>') {
                if (s[j] == '/') { selfClosing = true; j++; continue }
                if (ws(s[j])) { j++; continue }
                val a = j
                while (j < s.length && !ws(s[j]) && s[j] != '=' && s[j] != '>' && s[j] != '/') j++
                val attr = s.substring(a, j).lowercase()
                while (j < s.length && ws(s[j])) j++
                var value: String? = null
                if (j < s.length && s[j] == '=') {
                    j++
                    while (j < s.length && ws(s[j])) j++
                    if (j < s.length && (s[j] == '"' || s[j] == '\'')) {
                        val q = s[j]
                        val v = j + 1
                        j = v
                        while (j < s.length && s[j] != q) j++
                        value = decode(s.substring(v, j))
                        j = minOf(j + 1, s.length)
                    } else {
                        val v = j
                        while (j < s.length && !ws(s[j]) && s[j] != '>') j++
                        value = decode(s.substring(v, j))
                    }
                }
                if (attr.isNotEmpty() && !closing) props[if (inSVG) svgProp(attr) else propName(attr)] = if (attr == "style") NNValue.Obj(style(value ?: "")) else value?.let { NNValue.Str(it) } ?: NNValue.Bool(true)
                selfClosing = false
            }
            i = minOf(j + 1, s.length)
            if (closing) {
                val at = stack.indexOfLast { it.tag == name }
                if (at > 0) close(stack.size - at)
                continue
            }
            if (name == "script" || name == "style") {
                val end = s.indexOf("</$name", i)
                i = if (end < 0) s.length else s.indexOf('>', end).let { if (it < 0) s.length else it + 1 }
                continue
            }
            if (name in closesP) { val at = stack.indexOfLast { it.tag == "p" }; if (at > 0) close(stack.size - at) }
            if (name == "li") { val at = stack.indexOfLast { it.tag == "li" || it.tag == "ul" || it.tag == "ol" }; if (at > 0 && stack[at].tag == "li") close(stack.size - at) }
            stack.add(Open(name, props))
            if (name in voidTags || selfClosing) close(1)
        }
        close(stack.size - 1)
        return stack[0].children
    }

    /** An svg element's attribute as its React prop: SVG's case (`viewBox`), `stroke-width` → `strokeWidth` (as
     *  NNSVG's file parser names them; `data-*`, `aria-*` and `xlink:href` as they are). */
    fun svgProp(attr: String): String {
        svgNames[attr]?.let { return it }
        if (!attr.contains('-') || attr.startsWith("data-") || attr.startsWith("aria-")) return propName(attr)
        val out = StringBuilder(); var upper = false
        for (c in attr) {
            if (c == '-') { upper = out.isNotEmpty(); continue }
            out.append(if (upper) c.uppercaseChar() else c)
            upper = false
        }
        return out.toString()
    }

    /** An attribute's React prop name. */
    fun propName(attr: String): String = when (attr) {
        "class" -> "className"
        "for" -> "htmlFor"
        "colspan" -> "colSpan"
        "rowspan" -> "rowSpan"
        "tabindex" -> "tabIndex"
        "srcset" -> "srcSet"
        else -> attr
    }

    /** A `style` attribute as React's style object (camelCase names; custom properties as they are). */
    fun style(css: String): Map<String, NNValue> {
        val out = LinkedHashMap<String, NNValue>()
        for (decl in css.split(';')) {
            val colon = decl.indexOf(':')
            if (colon < 0) continue
            val name = decl.substring(0, colon).trim().lowercase()
            val value = decl.substring(colon + 1).trim()
            if (name.isEmpty() || value.isEmpty()) continue
            if (name.startsWith("--")) { out[name] = NNValue.Str(value); continue }
            val key = StringBuilder()
            var upper = false
            for (c in if (name.startsWith("-ms-")) name.substring(1) else name) { // -webkit-x → WebkitX, -ms-x → msX
                if (c == '-') { upper = true; continue }
                key.append(if (upper) c.uppercaseChar() else c)
                upper = false
            }
            out[key.toString()] = NNValue.Str(value)
        }
        return out
    }

    /** Character references: named (a common set), decimal and hex. */
    fun decode(t: String): String {
        if (!t.contains('&')) return t
        val out = StringBuilder()
        var i = 0
        while (i < t.length) {
            val amp = t.indexOf('&', i)
            if (amp < 0) { out.append(t, i, t.length); break }
            out.append(t, i, amp)
            val semi = t.indexOf(';', amp + 1)
            if (semi > amp && semi - amp - 1 <= 11) {
                val ref = t.substring(amp + 1, semi)
                val decoded = when {
                    ref.startsWith("#x") || ref.startsWith("#X") -> ref.substring(2).toIntOrNull(16)?.takeIf { Character.isValidCodePoint(it) }?.let { String(Character.toChars(it)) }
                    ref.startsWith("#") -> ref.substring(1).toIntOrNull()?.takeIf { Character.isValidCodePoint(it) }?.let { String(Character.toChars(it)) }
                    else -> entities[ref]
                }
                if (decoded != null) { out.append(decoded); i = semi + 1; continue }
            }
            out.append('&')
            i = amp + 1
        }
        return out.toString()
    }
}

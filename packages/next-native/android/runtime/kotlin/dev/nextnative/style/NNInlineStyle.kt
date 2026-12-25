// Port of ios/Runtime/Style/NNInlineStyle.swift (lockstep:).
// React `style={{…}}` objects from Flight payloads → declarations applied after the class entries (SPEC §4.3).
// Numbers are px except for unitless properties; CSS strings are parsed with the table's value rules.

package dev.nextnative.style

import dev.nextnative.model.NNSwift
import dev.nextnative.model.NNValue

object NNInlineStyle {
    /** Values are what JSONSerialization gives Swift: String, a number (Double/Int/Long; Boolean counts as one, as an
     *  NSNumber), null; anything else is ignored.
     *  `rem`: the style table's root font size; NNCSSText reads every rem as 16, so the text gets the table's in px first
     *  (as its templates do: NNStyleTable.finish). */
    fun decls(style: Map<String, Any?>, fonts: Map<String, List<NNFontFace>> = emptyMap(), rem: Double = 16.0): List<NNDecl> {
        // In source order (CSSOM §6.7: React DOM sets a style object's keys in order, as the server's HTML writes them):
        // a shorthand sets its longhands at its position and the last declaration of a longhand wins
        // (`{marginTop: 8, margin: 0}`: 0; `{margin: 0, marginTop: 8}`: 8), as the resolver applies the list.
        val important = ArrayList<NNDecl>()
        val normal = ArrayList<NNDecl>(style.size)
        for ((key, value) in style) {
            var raw = value ?: continue
            // `!important` (React writes the text as is into the server's HTML, where it counts): the value without it,
            // the declarations after the others (they win among them) and above the author's (NNDecl.important)
            val stripped = (raw as? String)?.let { withoutImportant(it) }
            if (stripped != null) raw = stripped
            var out = decls(key, if (rem != 16.0 && raw is String) NNCSSText.remUnits(raw, rem) else raw, fonts)
            if (key in NNProp.flipKeys) out = out.map { it.copy(flips = true) } // `marginInlineStart`: by direction
            if (stripped != null) important.addAll(out.map { it.copy(important = true) }) else normal.addAll(out)
        }
        return if (important.isEmpty()) normal else normal + important
    }

    /** `color-scheme` (CSS Color Adjust 1 §2.1: `normal | [light | dark | <custom-ident>]+ && only?`) as the converter
     *  types it (props.ts): `light dark` when both are listed (in any order), else `dark`, `light` or `normal`; `only`
     *  and other idents drop out. null: invalid (the declaration is dropped). iOS: NNInlineStyle.colorScheme (lockstep). */
    internal fun colorScheme(text: String): String? {
        val words = text.lowercase().split(' ', '\t', '\n').filter { it.isNotEmpty() }
        if (words.isEmpty() || !words.all { it[0].isLetter() || it[0] == '-' || it[0] == '_' } || words == listOf("only") ||
            words.contains("normal") && words.size > 1) return null
        val light = words.contains("light"); val dark = words.contains("dark")
        return if (light && dark) "light dark" else if (dark) "dark" else if (light) "light" else "normal"
    }

    /** A value ending in `!important` without it (null: it does not end so). */
    fun withoutImportant(text: String): String? {
        if (!text.endsWith("important")) return null
        val bang = text.lastIndexOf('!')
        if (bang < 0 || !NNSwift.trimWhitespaces(text.substring(bang + 1)).equals("important", ignoreCase = true)) return null
        return NNSwift.trimWhitespaces(text.substring(0, bang))
    }

    /** The other custom properties of a style object (`style={{"--drawer-swipe-strength": 1}}`, Base UI's vars):
     *  numbers as written, as React DOM sets them. */
    fun vars(style: Map<String, Any?>): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        for ((k, v) in style) {
            if (!k.startsWith("--") || NNNativeStyle.isNative(k)) continue
            if (v is String) { out[k] = NNSwift.trimWhitespaces(v); continue }
            val n = numberValue(v) ?: continue
            out[k] = if (n == Math.rint(n) && Math.abs(n) < 1e15) n.toLong().toString() else NNSwift.description(n)
        }
        return out
    }

    /** `--native-*` custom properties of a style object (SPEC §10; `style={{"--native-material": "glass"}}`). */
    fun native(style: Map<String, Any?>): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        for ((k, v) in style) if (NNNativeStyle.isNative(k) && v is String) out[k] = NNSwift.trimWhitespaces(v)
        return out
    }

    /** Shorthands without a table key (NNProp.byName): the longhands a CSS-wide keyword on them sets, as the converter's
     *  KEYWORD_TARGETS (props.ts). */
    internal val keywordTargets: Map<String, List<NNProp>> by lazy {
        mapOf(
            "listStyle" to listOf(NNProp.listStyleType, NNProp.listStylePosition, NNProp.listStyleImage),
            "flexFlow" to listOf(NNProp.flexDirection, NNProp.flexWrap),
            "placeItems" to listOf(NNProp.alignItems, NNProp.justifyItems), "placeContent" to listOf(NNProp.alignContent, NNProp.justifyContent),
            "placeSelf" to listOf(NNProp.alignSelf, NNProp.justifySelf),
            "borderSpacing" to listOf(NNProp.borderSpacingX, NNProp.borderSpacingY), "container" to listOf(NNProp.containerName, NNProp.containerType),
            "containIntrinsicSize" to listOf(NNProp.containIntrinsicHeight, NNProp.containIntrinsicWidth), "wordWrap" to listOf(NNProp.overflowWrap),
            "textWrap" to listOf(NNProp.textWrapMode, NNProp.textWrapStyle),
            "textIndent" to listOf(NNProp.textIndent, NNProp.textIndentLines),
            "animationRange" to listOf(NNProp.animationRangeStart, NNProp.animationRangeEnd), "scrollTimeline" to listOf(NNProp.scrollTimelineName, NNProp.scrollTimelineAxis),
            "viewTimeline" to listOf(NNProp.viewTimelineName, NNProp.viewTimelineAxis, NNProp.viewTimelineInset),
            "gridArea" to listOf(NNProp.gridRowStart, NNProp.gridColumnStart, NNProp.gridRowEnd, NNProp.gridColumnEnd),
            "gridTemplate" to listOf(NNProp.gridTemplateRows, NNProp.gridTemplateColumns, NNProp.gridTemplateAreas),
            "grid" to listOf(NNProp.gridTemplateRows, NNProp.gridTemplateColumns, NNProp.gridTemplateAreas, NNProp.gridAutoRows,
                NNProp.gridAutoColumns, NNProp.gridAutoFlow),
            "gridGap" to listOf(NNProp.rowGap, NNProp.columnGap),
            "borderImage" to listOf(NNProp.borderImageSource, NNProp.borderImageSlice, NNProp.borderImageWidth, NNProp.borderImageOutset,
                NNProp.borderImageRepeat),
        )
    }

    /** The shorthand keys a style object may hold (the inline-parity checks walk them with CSS-wide keywords). */
    internal val shorthands = setOf("margin", "padding", "borderWidth", "borderStyle", "borderColor", "borderRadius", "gap", "flex",
        "background", "marginInline", "marginBlock", "paddingInline", "paddingBlock",
        "borderTop", "borderRight", "borderBottom", "borderLeft", "borderInline", "borderBlock",
        "borderInlineStart", "borderInlineEnd", "borderBlockStart", "borderBlockEnd", "outline",
        "transition", "gridColumn", "gridRow", "gridArea", "font", "textDecoration", "inset", "overflow", "overscrollBehavior",
        "flexFlow", "placeItems", "placeContent", "placeSelf", "listStyle", "textWrap", "gridGap", "gridTemplate", "grid",
        "insetInline", "insetBlock", "container", "animation")

    /** Background longhands, one value per layer: like composed values, their vars are left to the resolver. */
    val layerKeys = setOf("backgroundSize", "backgroundPosition", "backgroundRepeat", "backgroundClip", "backgroundOrigin", "backgroundAttachment",
        "maskSize", "maskPosition", "maskRepeat", "maskOrigin", "maskClip")

    /** React DOM's unitless properties (react-dom 19 `unitlessNumbers`): a number is written without `px` (`gridRow: 3`,
     *  `order: 2`, `scale: 1.5`, `animationIterationCount: 2`); every other number is px (0 too, which is 0 either way). */
    private val unitless = setOf(
        "animationIterationCount", "aspectRatio", "borderImageOutset", "borderImageSlice", "borderImageWidth", "boxFlex", "boxFlexGroup",
        "boxOrdinalGroup", "columnCount", "columns", "flex", "flexGrow", "flexPositive", "flexShrink", "flexNegative", "flexOrder",
        "gridArea", "gridRow", "gridRowEnd", "gridRowSpan", "gridRowStart", "gridColumn", "gridColumnEnd", "gridColumnSpan",
        "gridColumnStart", "fontWeight", "lineClamp", "lineHeight", "opacity", "order", "orphans", "scale", "tabSize", "widows",
        "zIndex", "zoom", "fillOpacity", "floodOpacity", "stopOpacity", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit",
        "strokeOpacity", "strokeWidth", "WebkitAnimationIterationCount", "WebkitBoxFlex", "WebkitBoxOrdinalGroup", "WebkitColumnCount",
        "WebkitColumns", "WebkitFlex", "WebkitFlexGrow", "WebkitFlexPositive", "WebkitFlexShrink", "WebkitLineClamp")

    private val legacyLength = Regex("^(auto|0|-?(\\d+\\.?\\d*|\\.\\d+)(px|em|rem|ex|ch|vw|vh|vmin|vmax|cm|mm|q|in|pt|pc))$")

    /** The legacy `clip` (CSS Masking 1 §8): `auto`, or `rect(<top>, <right>, <bottom>, <left>)` with lengths or `auto`
     *  (commas, or spaces throughout) as `rect(t r b l)`, the rect() basic shape (each from the border box's top or left
     *  edge, `auto` its own edge); null when invalid. The converter's twin: props.ts legacyClip. */
    fun legacyClip(text: String): String? {
        val t = NNSwift.trimWhitespaces(text).lowercase()
        if (t == "auto") return t
        if (!t.startsWith("rect(") || !t.endsWith(")")) return null
        val inner = NNSwift.trimWhitespaces(t.substring(5, t.length - 1))
        val parts = if (inner.contains(',')) inner.split(',').map { NNSwift.trimWhitespaces(it) } else inner.split(Regex("\\s+"))
        if (parts.size != 4 || parts.any { !legacyLength.matches(it) }) return null
        return "rect(" + parts.joinToString(" ") + ")"
    }

    /** `will-change` as the converter types it (props.ts willChangeKeywords): `auto`, or the features lower-cased and
     *  space-separated; null when invalid (an item that is not one identifier, a reserved word in a list). */
    fun willChangeKeywords(text: String): String? {
        val items = text.lowercase().split(',').map { NNSwift.trimWhitespaces(it) }
        val ident = { w: String -> w.isNotEmpty() && w.all { it.isLetter() || it.isDigit() || it == '-' || it == '_' } && !w[0].isDigit() }
        if (!items.all(ident)) return null
        if (items == listOf("auto")) return "auto"
        val reserved = setOf("auto", "none", "all", "will-change", "initial", "inherit", "unset", "revert", "revert-layer", "default")
        return if (items.any { it in reserved }) null else items.joinToString(" ")
    }

    /** `will-change` values that make a stacking context (Will Change §2.1: the properties whose non-initial values do). */
    val stackingWillChange = setOf("opacity", "transform", "translate", "rotate", "scale", "filter", "backdrop-filter",
        "perspective", "clip-path", "mask", "mask-image", "mask-border", "mix-blend-mode", "isolation", "contain")

    /** `grid-template` / `grid` as `<rows> / <columns>` or the areas form (`"a b" 40px "c d" / 1fr 1fr`; Grid §7.4, §7.8),
     *  line names kept, as the converter does; `grid` also resets the implicit grid. `auto-flow` is not typed (dropped). */
    internal fun gridTemplate(key: String, text: String): List<NNDecl> {
        val parts = text.split('/').map { NNSwift.trimWhitespaces(it) }
        if (text.contains("auto-flow")) return emptyList()
        val out: MutableList<NNDecl>
        if (text.contains('"') || text.contains('\'')) {
            if (parts.size > 2) return emptyList()
            val rows = NNCSSText.gridTemplateAreasForm(parts[0]) ?: return emptyList()
            out = mutableListOf(NNDecl(NNProp.gridTemplateRows, rows.first),
                NNDecl(NNProp.gridTemplateColumns, if (parts.size == 2) value(parts[1], NNProp.gridTemplateColumns) else NNStyleValue.Lst(emptyList())),
                NNDecl(NNProp.gridTemplateAreas, rows.second))
        } else {
            if (parts.size != 2 || parts.any { it.isEmpty() }) return emptyList()
            out = mutableListOf(NNDecl(NNProp.gridTemplateRows, value(parts[0], NNProp.gridTemplateRows)),
                NNDecl(NNProp.gridTemplateColumns, value(parts[1], NNProp.gridTemplateColumns)),
                NNDecl(NNProp.gridTemplateAreas, NNStyleValue.Lst(emptyList())))
        }
        if (key == "grid") out += listOf(NNDecl(NNProp.gridAutoRows, NNStyleValue.Lst(emptyList())),
            NNDecl(NNProp.gridAutoColumns, NNStyleValue.Lst(emptyList())), NNDecl(NNProp.gridAutoFlow, NNStyleValue.Keyword("row")))
        return out
    }

    /** `<font size>` (HTML §15.3.4's legacy font size): `N`, `+N` or `-N` (from 3), clamped to 1–7, as the absolute
     *  font-size keywords x-small … xxx-large in px (Chrome's: 10, 13, 16, 18, 24, 32, 48); null when not a size. Digits
     *  past the 32-bit range read 0, as Chrome's (`size="100000000000000000000"`, React's text of `{1e20}`: 10 px; `+1e20`,
     *  `-1e20`: 16 px; MAIN took the first 4 digits: 48 px). A number prop is the text React writes (`1e21` → "1e+21": 1).
     *  `color` and `face` are not mapped. iOS: NNInlineStyle.legacyFontSize. */
    fun legacyFontSize(v: NNValue?): Double? {
        val t = v?.string?.trim() ?: v?.number?.takeIf { it.isFinite() }?.let { n ->
            val m = kotlin.math.truncate(if (kotlin.math.abs(n) >= 1e21) n / Math.pow(10.0, kotlin.math.floor(kotlin.math.log10(kotlin.math.abs(n)))) else n)
            if (m == 0.0) "0" else java.math.BigDecimal(m).toPlainString()
        } ?: return null
        val sign = if (t.startsWith("+")) 1 else if (t.startsWith("-")) -1 else 0
        val all = t.drop(if (sign == 0) 0 else 1).takeWhile { it in '0'..'9' }
        if (all.isEmpty()) return null
        val digits = all.trimStart('0')
        val n = if (digits.length > 10) 0 else digits.toLongOrNull()?.let { if (it > Int.MAX_VALUE) 0 else it.toInt() } ?: 0
        val size = (if (sign == 0) n else 3 + sign * n).coerceIn(1, 7)
        return doubleArrayOf(10.0, 13.0, 16.0, 18.0, 24.0, 32.0, 48.0)[size - 1]
    }

    /** `overflow-clip-margin` as the converter writes it (`clipMarginKeywords`): `<box> <px>px`, or `<box> <n><unit>` with a
     *  font-relative or viewport unit the resolver computes (`content-box 1em`: NNStyleResolver); null when invalid. */
    internal fun clipMargin(text: String): String? {
        val boxes = listOf("content-box", "padding-box", "border-box")
        var box: String? = null
        var px: Double? = null
        var relative: String? = null
        for (w in text.lowercase().split(' ').filter { it.isNotEmpty() }) {
            if (w in boxes && box == null) { box = w; continue }
            if (px != null || relative != null) return null
            val unit = clipMarginUnits.firstOrNull { w.endsWith(it) }
            when {
                w.endsWith("rem") -> px = w.dropLast(3).toDoubleOrNull()?.times(16) ?: return null
                w.endsWith("px") -> px = w.dropLast(2).toDoubleOrNull() ?: return null
                w.toDoubleOrNull() == 0.0 -> px = 0.0
                unit != null && w.dropLast(unit.length).toDoubleOrNull() != null -> relative = w
                else -> return null
            }
        }
        if (box == null && px == null && relative == null) return null // negative: a smaller clip (as Chrome 157)
        if (relative != null) return "${box ?: "padding-box"} $relative"
        val n = px ?: 0.0
        return "${box ?: "padding-box"} ${if (n == Math.rint(n)) n.toLong().toString() else n.toString()}px"
    }
    private val clipMarginUnits = listOf("vmin", "vmax", "cap", "em", "ex", "ch", "ic", "lh", "vw", "vh")

    /** `will-change` of a property that makes a stacking context, `mix-blend-mode` other than normal, a `mask-image`
     *  (the converter's `stackingMarker`). */
    private fun makesStackingContext(key: String, text: String): Boolean {
        val t = NNSwift.trimWhitespaces(text).lowercase()
        return when (key) {
            "willChange" -> NNSwift.split(t, ',').any { stackingWillChange.contains(NNSwift.trimWhitespaces(it)) }
            "mixBlendMode" -> t != "normal" && t.isNotEmpty()
            else -> t != "none" && t.isNotEmpty()
        }
    }

    /** SVG elements (their attributes can be presentation attributes; `a` is left to HTML). */
    val svgTags = setOf("svg", "g", "defs", "symbol", "use", "switch", "path", "rect", "circle", "ellipse", "line",
        "polyline", "polygon", "text", "tspan", "textPath", "linearGradient", "radialGradient",
        "stop", "pattern", "clipPath", "mask", "marker", "image", "filter")

    /** An SVG element: one of `svgTags`, or a filter primitive (feFlood…), feFunc* or feMergeNode. */
    fun isSVG(tag: String): Boolean = svgTags.contains(tag) || tag.startsWith("fe")

    /** SVG presentation attributes (SVG 2 §6.6 and the property index), as React names them (camelCase). */
    internal val presentationNames = setOf("fill", "fillOpacity", "fillRule", "stroke", "strokeWidth", "strokeOpacity", "strokeLinecap",
        "strokeLinejoin", "strokeMiterlimit", "strokeDasharray", "strokeDashoffset", "stopColor",
        "stopOpacity", "clipPath", "clipRule", "mask", "markerStart", "markerMid", "markerEnd",
        "textAnchor", "dominantBaseline", "vectorEffect", "paintOrder", "color", "opacity", "display",
        "visibility", "fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing",
        "overflow", "pointerEvents", "filter", "maskType", "floodColor", "floodOpacity", "colorInterpolationFilters", "lightingColor", "transformOrigin", "textDecoration", "direction")

    /** `transform-origin: 0 0`, SVG content's default (CSS Transforms 1 §5's UA rule for elements without a CSS layout
     *  box), as the first, lowest declaration of every SVG element but `<svg>`. */
    internal val svgOrigin = NNDecl(NNProp.transformOrigin, NNStyleValue.Lst(listOf(NNStyleValue.Num(0.0), NNStyleValue.Num(0.0))))
    /** `overflow: hidden`, a marker's default (SVG 2's UA rule `marker { overflow: hidden }`), below its attributes and CSS. */
    internal val markerOverflow = listOf(NNDecl(NNProp.overflowX, NNStyleValue.Keyword("hidden")), NNDecl(NNProp.overflowY, NNStyleValue.Keyword("hidden")))

    /** The geometry properties an element's attributes set (SVG 2 §9: cx, cy, r of a circle; cx, cy, rx, ry of an
     *  ellipse; rx, ry of a rect); on other elements (a radialGradient's cx, r) they stay attributes. */
    internal fun isGeometry(name: String, tag: String): Boolean = when (name) {
        "cx", "cy" -> tag == "circle" || tag == "ellipse"
        "r" -> tag == "circle"
        "rx", "ry" -> tag == "ellipse" || tag == "rect"
        "width", "height" -> tag == "rect" // (an svg's: its box's, presentation above)
        "x", "y" -> tag == "rect" || tag == "image" // (a text's are lists, a use's and an svg's stay attributes)
        else -> false
    }

    /** Keys of a style object whose value is one property's CSS text: a `var()` the `:root` does not define stays for the
     *  resolver (an ancestor's custom property: `style={{ fill: "var(--c)" }}`), as composed values' vars do. */
    internal fun keepsVars(key: String): Boolean {
        val props = NNProp.byName[key] ?: return false
        if (props.size != 1 || NNCSSText.shorthandTargets[key] != null) return false
        return key !in keepsRootVarsOnly
    }
    private val keepsRootVarsOnly = setOf("transitionDuration", "transitionDelay", "animationDuration", "animationDelay",
        "containIntrinsicHeight", "containIntrinsicBlockSize", "containIntrinsicWidth", "containIntrinsicInlineSize")

    /** Keys of a style object whose `var()`s all stay for the resolver, `:root`'s too (NNStyleResolver falls back to them
     *  after the element's and its ancestors'): colors and SVG properties, finished like presentation attributes. Other
     *  properties take `:root`'s values before parsing: the resolver's parser for them knows fewer forms (`16 / 9`). */
    internal fun keepsRootVars(key: String): Boolean {
        if (!keepsVars(key)) return false
        val p = NNProp.byName[key]?.firstOrNull() ?: return false
        return p.isColor || p.ordinal >= NNProp.SVG_START
    }

    /** An SVG element's presentation attributes (`fill="red"`, React's `strokeWidth={2}`, `stroke-width="2"`) as
     *  declarations: the lowest author-level declarations, below every style rule and the style attribute (SVG 2 §6.6).
     *  An `<svg>`'s width and height are its box's CSS width and height too (an outer svg's are presentation attributes).
     *  `props`: the attributes. A value with `var()` stays CSS text for the resolver, which reads the element's own and its
     *  ancestors' custom properties (shadcn/recharts' `fill="var(--color-desktop)"`, set on the chart's container). */
    fun presentation(props: Map<String, Any?>, tag: String, fonts: Map<String, List<NNFontFace>> = emptyMap()): List<NNDecl> {
        val out = ArrayList<NNDecl>()
        if (tag != "svg") out.add(svgOrigin)
        if (tag == "marker") out.addAll(markerOverflow)
        for (key in props.keys.sorted()) {
            val name = if (key.contains('-')) camel(key) else key
            if (!presentationNames.contains(name) && !(tag == "svg" && (name == "width" || name == "height")) && !isGeometry(name, tag)) continue
            val raw = props[key] ?: continue
            if (raw is String && NNSwift.trimWhitespaces(raw).isEmpty()) continue
            // (an invalid transform-origin, `left left`, is dropped: the SVG default 0 0 stays)
            if (name == "transformOrigin") {
                val t = numberValue(raw)?.let { NNSwift.description(it) } ?: raw as? String ?: continue
                if (t.contains("var(")) out.add(NNDecl(NNProp.transformOrigin, NNStyleValue.Template(t)))
                else NNCSSText.plain(NNProp.transformOrigin, t)?.let { out.add(NNDecl(NNProp.transformOrigin, it)) }
                continue
            }
            out.addAll(decls(name, raw, fonts))
        }
        return out
    }
    private val sides = listOf("Top", "Right", "Bottom", "Left")

    private fun numberValue(raw: Any?): Double? = when (raw) {
        is Double -> raw
        is Boolean -> if (raw) 1.0 else 0.0
        is Number -> raw.toDouble()
        else -> null
    }

    internal fun decls(key: String, raw: Any?, fonts: Map<String, List<NNFontFace>>): List<NNDecl> {
        val n = numberValue(raw)
        val text: String
        if (n != null) {
            if (key == "flex") return if (n < 0) emptyList() else flex(n)
            if (key == "lineHeight") return listOf(NNDecl(NNProp.lineHeight, NNStyleValue.Multiplier(n)))
            if (key == "tabSize") return listOf(NNDecl(NNProp.tabSize, NNStyleValue.Multiplier(n))) // React writes it unitless
            if (key == "order" || key == "zIndex") { // an <integer>: React writes 1.5 as "1.5", which is none
                return if (n == Math.rint(n)) listOf(NNDecl(if (key == "order") NNProp.order else NNProp.zIndex, NNStyleValue.Num(n))) else emptyList()
            }
            text = if (unitless.contains(key)) NNSwift.description(n) else NNSwift.description(n) + "px"
        } else if (raw is String) {
            text = raw
        } else {
            return emptyList()
        }
        // `revert-layer` / `revert` in the style attribute (CSS Cascade 5 §7.3, §7.4; `!important` or not): the style
        // attribute is a layer above the author's, so revert-layer leaves the cascade without the declaration; revert rolls
        // back to the user agent's value (NNStyleResolver.specified)
        when (cssWideKeyword(text)) {
            "revert-layer" -> return emptyList()
            "revert" -> return (NNCSSText.shorthandTargets[key] ?: NNProp.byName[key] ?: emptyList()).map { NNDecl(it, NNStyleValue.Keyword("revert")) }
        }
        // a shorthand that still reads vars (the element's or an ancestor's: Cal.diy's inline `background:
        // repeating-linear-gradient(… var(--disabled-gradient-background) …)`) is expanded by the resolver
        // as is a multi-side key (`padding: "8px var(--g)"`, `borderColor: "var(--c)"`: css-small-leftovers (c)): sides split
        // after the substitution, a var's fallback (`var(--p, 3px)`) and a var of several values included
        val targets = NNCSSText.shorthandTargets[key] ?: NNProp.byName[key]?.takeIf { it.size > 1 }
        // (and one with cq* lengths, `background: linear-gradient(green 5cqw, …)`: its container's size per element)
        if (targets != null && (text.contains("var(") || NNCSSText.hasContainerUnits(text))) {
            return targets.map { NNDecl(it, NNStyleValue.Template(NNCSSText.shorthandTemplate(key, text))) }
        }
        // font features and emphasis marks: a CSS-wide keyword as the converter's (unset and revert inherit: all inherited)
        if (key in FONT_TEXT_KEYS) globalKeyword(text)?.let { g ->
            val props = if (key == "fontVariant") FONT_VARIANT_PROPS else if (key == "textEmphasis")
                listOf(NNProp.textEmphasisStyle, NNProp.textEmphasisColor) else if (key == "fontSynthesis") SYNTHESIS_PROPS
                else NNProp.byName[key] ?: emptyList()
            return props.map { NNDecl(it, NNStyleValue.Keyword(g)) }
        }
        // `inherit` / `initial` / `unset` (CSS Cascade 4 §7.3): every longhand the key sets takes the keyword, as the
        // converter types it; the resolver gives `unset` the inherited or the initial value. `all` (§3.2): every property
        val wide = if (key != "font") cssWideKeyword(text) else null
        if (wide == "inherit" || wide == "initial" || wide == "unset") {
            val props = if (key == "all") NNProp.entries.filter { it != NNProp.colorFilter && it != NNProp.direction && it != NNProp.unicodeBidi }
                else keywordTargets[key] ?: NNCSSText.shorthandTargets[key] ?: NNProp.byName[key]
            if (props != null) return props.map { NNDecl(it, NNStyleValue.Keyword(wide)) }
        }
        return when (key) {
            "flex" -> flex(text)
            "fontFamily" -> // (a var() an element sets, next/font's variable class or an ancestor's style: the resolver's)
                listOf(NNDecl(NNProp.fontFamily, if (text.contains("var(")) NNStyleValue.Template(text) else NNStyleValue.Keyword(fontFamily(text, fonts))))
            // not drawn, but a stacking context all the same (NNPaint.isStackingContext), as the converter keeps them
            "willChange" -> willChangeKeywords(text)?.let { k -> // invalid: the declaration is dropped
                (if (makesStackingContext(key, text)) listOf(NNDecl(NNProp.isolation, NNStyleValue.Keyword("isolate"))) else emptyList()) +
                    NNDecl(NNProp.willChange, NNStyleValue.Keyword(k))
            } ?: emptyList()
            "mixBlendMode" -> { // drawn (NNBoxView), and a stacking context as the converter keeps it
                val mode = NNSwift.trimWhitespaces(text).lowercase()
                if (mode !in NNCSSText.blendModes) emptyList()
                else (if (makesStackingContext(key, text)) listOf(NNDecl(NNProp.isolation, NNStyleValue.Keyword("isolate"))) else emptyList()) +
                    NNDecl(NNProp.mixBlendMode, NNStyleValue.Keyword(mode))
            }
            "backgroundBlendMode" -> { // one per background layer
                val modes = text.split(",").map { NNSwift.trimWhitespaces(it).lowercase() }
                if (!modes.all { it in NNCSSText.blendModes }) emptyList()
                else listOf(NNDecl(NNProp.backgroundBlendMode, NNStyleValue.Lst(modes.map { NNStyleValue.Keyword(it) })))
            }
            "WebkitTextFillColor" -> decls("textFillColor", text, fonts)
            "WebkitClipPath" -> decls("clipPath", text, fonts) // the prefixed alias, as the converter's
            "WebkitBackgroundClip" -> decls("backgroundClip", text, fonts)
            "wordWrap" -> decls("overflowWrap", text, fonts) // the legacy alias (CSS Text 3 §5.5)
            "colorScheme" -> colorScheme(text)?.let { listOf(NNDecl(NNProp.colorScheme, NNStyleValue.Keyword(it))) } ?: emptyList()
            "lineClamp", "WebkitLineClamp" -> { // a count, or none/auto (no clamp: the converter's 0); else invalid (dropped)
                val t = NNSwift.trimWhitespaces(text).lowercase()
                val n = t.toDoubleOrNull()
                if (n != null) listOf(NNDecl(NNProp.numberOfLines, NNStyleValue.Num(Math.floor(n + 0.5)))) // Math.round
                else if (t == "none" || t == "auto") listOf(NNDecl(NNProp.numberOfLines, NNStyleValue.Num(0.0))) else emptyList()
            }
            "clip" -> legacyClip(text)?.let { listOf(NNDecl(NNProp.clip, NNStyleValue.Keyword(it))) } ?: emptyList() // the legacy clip (CSS Masking 1 §8); invalid: dropped
            "clipPath" -> { // a basic shape or a geometry box is a stacking context (Masking 1 §5), as the converter keeps it
                val t = NNSwift.trimWhitespaces(text)
                val stacking = t.lowercase() != "none" && !t.lowercase().startsWith("url(")
                val shape = if (t.contains("var(")) NNStyleValue.Template(t) else value(t, NNProp.clipPath)
                (if (stacking) listOf(NNDecl(NNProp.isolation, NNStyleValue.Keyword("isolate"))) else emptyList()) + NNDecl(NNProp.clipPath, shape)
            }
            "container" -> { // `<name>+ [/ <type>]` (CSS Conditional 5 §6.3)
                val parts = text.split("/", limit = 2).map { NNSwift.trimWhitespaces(it) }
                val name = parts.first()
                if (name.isEmpty()) emptyList()
                else listOf(NNDecl(NNProp.containerName, NNStyleValue.Keyword(name)),
                    NNDecl(NNProp.containerType, NNStyleValue.Keyword(if (parts.size > 1) parts[1].lowercase() else "normal")))
            }
            "maskMode", "maskComposite", "WebkitMaskComposite" -> { // per mask layer (Masking 1 §6.2, §6.7), as the converter's
                val words = text.split(",").map { NNSwift.trimWhitespaces(it).lowercase() }
                val mode = key == "maskMode"
                val valid = if (mode) listOf("alpha", "luminance", "match-source") else listOf("add", "subtract", "intersect", "exclude")
                if (key == "WebkitMaskComposite" || !words.all { it in valid }) emptyList()
                else listOf(NNDecl(if (mode) NNProp.maskMode else NNProp.maskComposite,
                    NNStyleValue.Lst(words.map { NNStyleValue.Keyword(if (mode && it != "luminance") "alpha" else it) })))
            }
            "cornerShape", "cornerTopLeftShape", "cornerTopRightShape", "cornerBottomRightShape", "cornerBottomLeftShape",
            "cornerStartStartShape", "cornerStartEndShape", "cornerEndStartShape", "cornerEndEndShape" -> { // CSS Borders 4 §5.3
                val props = NNProp.byName[key] ?: emptyList()
                val values = if (key == "cornerShape") fourValues(text) else listOf(text)
                val k = values.mapNotNull { cornerShape(it) }
                // an invalid value drops the declaration
                if (k.size != values.size || k.size != props.size) emptyList()
                else props.zip(k).map { (p, v) -> NNDecl(p, NNStyleValue.Num(v.coerceIn(-1e9, 1e9))) }
            }
            "borderImage", "borderImageSource", "borderImageSlice", "borderImageWidth", "borderImageOutset", "borderImageRepeat" -> borderImage(key, text)
            "overflowClipMargin" -> clipMargin(text)?.let { listOf(NNDecl(NNProp.overflowClipMargin, NNStyleValue.Keyword(it))) } ?: emptyList()
            "contain" -> NNContainment.keywords(text)?.let { listOf(NNDecl(NNProp.contain, NNStyleValue.Keyword(it))) } ?: emptyList()
            "maskImage", "WebkitMaskImage" -> // mask layers (an SVG <mask>'s url(#id) is SVG content's), a stacking context
                if (!makesStackingContext(key, text)) listOf(NNDecl(NNProp.maskImage, NNStyleValue.Keyword("none")))
                else listOf(NNDecl(NNProp.isolation, NNStyleValue.Keyword("isolate"))) +
                    (if (text.contains("url(#") || text.contains("url(\"#") || text.contains("url('#")) emptyList() else listOf(NNDecl(NNProp.maskImage, NNStyleValue.Template(text))))
            "background" -> (NNCSSText.background(text) ?: emptyMap()).entries.sortedBy { it.key.ordinal }.map { NNDecl(it.key, it.value) }
            "transition" -> transition(text)
            "gridColumn", "gridRow" -> gridPlacement(key, text)
            // the legacy gutter aliases (CSS Box Alignment 3 §8.3)
            "gridGap", "gridRowGap", "gridColumnGap" ->
                decls(if (key == "gridGap") "gap" else if (key == "gridRowGap") "rowGap" else "columnGap", text, fonts)
            "gridTemplate", "grid" -> gridTemplate(key, text)
            "gridArea" -> { // row-start / column-start / row-end / column-end; an omitted line is auto, or a name the line
                // it pairs with is (Grid §8.4: `grid-area: main` is main on all four)
                // (invalid lines: no declarations, so a template is unset, an inline value dropped, as in Chrome)
                val lines = NNCSSText.gridLines(text, 4)
                if (lines == null) emptyList() else {
                    val values = ArrayList<NNStyleValue>()
                    for (i in 0 until 4) values.add(if (i < lines.size) lines[i] else omittedLine(values[if (i == 1) 0 else i - 2]))
                    listOf(NNProp.gridRowStart, NNProp.gridColumnStart, NNProp.gridRowEnd, NNProp.gridColumnEnd).zip(values).map { NNDecl(it.first, it.second) }
                }
            }
            "outline" -> (NNCSSText.shorthand("outline", text) ?: emptyMap()).entries.sortedBy { it.key.ordinal }.map { NNDecl(it.key, it.value) }
            "margin", "padding", "borderWidth", "borderStyle", "borderColor", "inset" -> boxSides(key, text)
            "borderRadius" -> { // `10px 20px / 5px`: the horizontal radii, then the vertical ones (as the converter's)
                val halves = text.split('/', limit = 2)
                val x = fourValues(halves[0])
                val y = if (halves.size > 1) fourValues(halves[1]) else x
                if (x.size != 4 || y.size != 4) emptyList()
                else NNProp.radii.mapIndexed { i, p -> NNDecl(p, radius(x[i], y[i], p)) }
            }
            "borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius",
            "borderStartStartRadius", "borderStartEndRadius", "borderEndStartRadius", "borderEndEndRadius" -> { // `10px 20px`
                val p = NNProp.byName[key]?.firstOrNull()
                val v = words(text)
                if (p == null || v.isEmpty()) emptyList() else listOf(NNDecl(p, radius(v[0], if (v.size > 1) v[1] else v[0], p)))
            }
            "marginInline", "paddingInline", "marginBlock", "paddingBlock", "insetInline", "insetBlock" -> {
                val base = if (key.startsWith("margin")) "margin" else if (key.startsWith("padding")) "padding" else ""
                val pair = if (key.endsWith("Inline")) listOf("Left", "Right") else listOf("Top", "Bottom")
                val values = words(text)
                pair.withIndex().mapNotNull { (i, side) ->
                    val prop = NNProp.byName[if (base.isEmpty()) side.lowercase() else base + side]?.firstOrNull() ?: return@mapNotNull null
                    val v = (if (i < values.size) values[i] else values.firstOrNull()) ?: return@mapNotNull null
                    NNDecl(prop, value(v, prop))
                }
            }
            "gap", "overflow", "overscrollBehavior" -> { // row/column, x/y: one value sets both
                val props = if (key == "gap") listOf(NNProp.rowGap, NNProp.columnGap) else if (key == "overflow") listOf(NNProp.overflowX, NNProp.overflowY)
                    else listOf(NNProp.overscrollBehaviorX, NNProp.overscrollBehaviorY)
                val v = words(text)
                val first = v.firstOrNull() ?: return emptyList()
                listOf(NNDecl(props[0], value(first, props[0])), NNDecl(props[1], value(if (v.size > 1) v[1] else first, props[1])))
            }
            "placeItems", "placeContent", "placeSelf" -> { // align then justify
                val props = when (key) {
                    "placeItems" -> listOf(NNProp.alignItems, NNProp.justifyItems)
                    "placeContent" -> listOf(NNProp.alignContent, NNProp.justifyContent)
                    else -> listOf(NNProp.alignSelf, NNProp.justifySelf)
                }
                // a value's `safe` / `unsafe` / `first` / `last` goes with its keyword (`safe center unsafe end`)
                val v = words(text).fold(mutableListOf<String>()) { out, w ->
                    if (out.lastOrNull() in setOf("safe", "unsafe", "first", "last")) out[out.size - 1] += " $w" else out.add(w); out
                }
                val first = v.firstOrNull() ?: return emptyList()
                listOf(NNDecl(props[0], value(first, props[0])), NNDecl(props[1], value(if (v.size > 1) v[1] else first, props[1])))
            }
            "flexFlow" -> words(text).mapNotNull { w ->
                when {
                    w.startsWith("row") || w.startsWith("column") -> NNDecl(NNProp.flexDirection, NNStyleValue.Keyword(w))
                    w == "wrap" || w == "nowrap" || w == "wrap-reverse" -> NNDecl(NNProp.flexWrap, NNStyleValue.Keyword(w))
                    else -> null
                }
            }
            "font" -> font(text, fonts)
            // font features (text/NNFonts.features): typed as the converter types them, an invalid value dropped
            "fontVariant" -> fontVariant(text)
            "fontVariantLigatures", "fontVariantCaps", "fontVariantNumeric", "fontVariantEastAsian", "fontVariantPosition" -> {
                val prop = NNProp.byName[key]?.firstOrNull()
                val v = prop?.let { fontVariantValue(it, text) }
                if (prop == null || v == null) emptyList() else listOf(NNDecl(prop, NNStyleValue.Keyword(v)))
            }
            // emphasis marks: the style as the converter's mark character, the shorthand's color, the over/under side
            "textEmphasisStyle" -> emphasisMark(text)?.let { listOf(NNDecl(NNProp.textEmphasisStyle, NNStyleValue.Keyword(it))) } ?: emptyList()
            "textEmphasis" -> {
                val mark = ArrayList<String>()
                var color: NNStyleValue = NNStyleValue.Keyword("currentColor")
                for (w in words(text)) {
                    val c = if (w.lowercase() != "currentcolor") NNColor.fromCss(w) else null
                    if (c != null) color = NNStyleValue.Color(c) else if (w.lowercase() != "currentcolor") mark.add(w)
                }
                val m = if (mark.isEmpty()) "none" else emphasisMark(mark.joinToString(" "))
                if (m == null) emptyList() else listOf(NNDecl(NNProp.textEmphasisStyle, NNStyleValue.Keyword(m)), NNDecl(NNProp.textEmphasisColor, color))
            }
            "textEmphasisPosition" -> words(text).map { it.lowercase() }.firstOrNull { it == "over" || it == "under" }
                ?.let { listOf(NNDecl(NNProp.textEmphasisPosition, NNStyleValue.Keyword(it))) } ?: emptyList()
            "fontFeatureSettings" -> featureSettings(text)?.let { listOf(NNDecl(NNProp.fontFeatureSettings, NNStyleValue.Keyword(it))) } ?: emptyList()
            // font-synthesis (the converter's fontSynthesis): the shorthand lists what may be synthesized, a longhand auto | none
            "fontSynthesis" -> {
                val w = words(text).map { it.lowercase() }
                val kinds = listOf("weight", "style", "small-caps", "position")
                if (w.isEmpty() || !(w == listOf("none") || (w.all { it in kinds } && w.toSet().size == w.size))) emptyList()
                else SYNTHESIS_PROPS.mapIndexed { i, p -> NNDecl(p, NNStyleValue.Keyword(if (kinds[i] in w) "auto" else "none")) }
            }
            "fontSynthesisWeight", "fontSynthesisStyle", "fontSynthesisSmallCaps" -> {
                val k = NNSwift.trimWhitespaces(text).lowercase()
                val prop = NNProp.byName[key]?.firstOrNull()
                if ((k == "auto" || k == "none") && prop != null) listOf(NNDecl(prop, NNStyleValue.Keyword(k))) else emptyList()
            }
            "fontVariationSettings" -> variationSettings(text)?.let { listOf(NNDecl(NNProp.fontVariationSettings, NNStyleValue.Keyword(it))) } ?: emptyList()
            "textDecorationSkipInk" -> {
                val k = NNSwift.trimWhitespaces(text).lowercase()
                if (k == "auto" || k == "none" || k == "all") listOf(NNDecl(NNProp.textDecorationSkipInk, NNStyleValue.Keyword(if (k == "none") "none" else "auto")))
                else emptyList()
            }
            "fontKerning" -> {
                val k = NNSwift.trimWhitespaces(text).lowercase()
                if (k == "auto" || k == "normal" || k == "none") listOf(NNDecl(NNProp.fontKerning, NNStyleValue.Keyword(k))) else emptyList()
            }
            // font-size-adjust, font-stretch / font-width, line-break as the converter types them (props.ts)
            "fontSizeAdjust" -> fontSizeAdjust(text)?.let { listOf(NNDecl(NNProp.fontSizeAdjust, NNStyleValue.Keyword(it))) } ?: emptyList()
            "fontStretch", "fontWidth" -> fontStretch(text)?.let { listOf(NNDecl(NNProp.fontStretch, NNStyleValue.Num(it))) } ?: emptyList()
            "lineBreak" -> {
                val k = NNSwift.trimWhitespaces(text).lowercase()
                if (k in listOf("auto", "loose", "normal", "strict", "anywhere")) listOf(NNDecl(NNProp.lineBreak, NNStyleValue.Keyword(k))) else emptyList()
            }
            // newer text properties as the converter types them (props.ts textKeyword); an invalid value is dropped
            "textUnderlinePosition", "textAutospace", "fontVariantEmoji", "mathDepth", "zoom" -> {
                val prop = NNProp.byName[key]?.firstOrNull()
                val v = textKeyword(key, text)
                if (prop != null && v != null) listOf(NNDecl(prop, v)) else emptyList()
            }
            "textDecoration" -> { // line(s), style, color, thickness: the ones left out at their initial values (as the converter)
                val lines = ArrayList<String>()
                var style: NNStyleValue = NNStyleValue.Keyword("solid")
                var color: NNStyleValue = NNStyleValue.Keyword("currentColor")
                var thickness: NNStyleValue = NNStyleValue.Keyword("auto")
                for (w in words(text)) {
                    val lower = w.lowercase()
                    if (lower in setOf("underline", "overline", "line-through", "none")) lines.add(lower)
                    else if (lower in setOf("solid", "double", "dotted", "dashed", "wavy")) style = NNStyleValue.Keyword(lower)
                    else if (lower == "auto" || lower == "from-font") thickness = NNStyleValue.Keyword(lower)
                    else if (lower.firstOrNull()?.let { it in "0123456789.+-" } == true || lower.startsWith("calc("))
                        decls("textDecorationThickness", w, fonts).firstOrNull()?.let { thickness = it.value }
                    else if (lower != "currentcolor") NNColor.fromCss(w)?.let { color = NNStyleValue.Color(it) }
                }
                listOf(NNDecl(NNProp.textDecorationLine, NNStyleValue.Keyword(if (lines.isEmpty()) "none" else lines.joinToString(" "))),
                    NNDecl(NNProp.textDecorationStyle, style), NNDecl(NNProp.textDecorationColor, color), NNDecl(NNProp.textDecorationThickness, thickness))
            }
            "listStyle" -> { // type and position (an image is not drawn); `none` is the type, a string marker JSON-quoted
                var type: String? = null
                var position = "outside"
                for (t in NNCSSText.tokenize(text).firstOrNull() ?: emptyList()) {
                    if (t is NNCSSText.Token.Ident && (t.name == "inside" || t.name == "outside")) position = t.name
                    else if (t is NNCSSText.Token.Ident && type == null) type = words(text).firstOrNull { it.lowercase() == t.name } ?: t.name // names keep their case
                    else if (t is NNCSSText.Token.Str && type == null) type = NNCSSText.jsonQuoted(t.text)
                }
                listOf(NNDecl(NNProp.listStyleType, NNStyleValue.Keyword(type ?: "disc")), NNDecl(NNProp.listStylePosition, NNStyleValue.Keyword(position)))
            }
            "listStyleType" -> { // a counter style name as written, or a string marker JSON-quoted as the converter writes it
                val t = NNSwift.trimWhitespaces(text)
                if (!t.startsWith("\"") && !t.startsWith("'")) return if (t.isEmpty()) emptyList() else listOf(NNDecl(NNProp.listStyleType, NNStyleValue.Keyword(t)))
                val s = NNCSSText.tokenize(t).firstOrNull()?.firstOrNull() as? NNCSSText.Token.Str ?: return emptyList()
                listOf(NNDecl(NNProp.listStyleType, NNStyleValue.Keyword(NNCSSText.jsonQuoted(s.text))))
            }
            "textIndent" -> { // the length, and `hanging` (CSS Text 3 §8.1) as the converter's textIndentLines (`each-line` not built)
                val ws = words(text)
                val kept = ws.filter { it.lowercase() != "hanging" && it.lowercase() != "each-line" }
                if (kept.isEmpty() || ws.size - kept.size > 2) return emptyList()
                val rest = kept.joinToString(" ")
                val hanging = ws.any { it.lowercase() == "hanging" }
                listOf(NNDecl(NNProp.textIndent, if (rest.contains("var(")) NNStyleValue.Template(rest) else value(rest, NNProp.textIndent)),
                    NNDecl(NNProp.textIndentLines, NNStyleValue.Keyword(if (hanging) "hanging" else "normal")))
            }
            "textWrap" -> { // text-wrap-mode and text-wrap-style
                val out = ArrayList<NNDecl>()
                for (w in words(text)) {
                    if (w == "wrap" || w == "nowrap") out.add(NNDecl(NNProp.textWrapMode, NNStyleValue.Keyword(w)))
                    else if (w in setOf("auto", "balance", "pretty", "stable")) {
                        out.add(NNDecl(NNProp.textWrapStyle, NNStyleValue.Keyword(w)))
                        if (out.none { it.prop == NNProp.textWrapMode }) out.add(NNDecl(NNProp.textWrapMode, NNStyleValue.Keyword("wrap")))
                    }
                }
                out
            }
            "containIntrinsicSize", "containIntrinsicHeight", "containIntrinsicBlockSize", "containIntrinsicWidth", "containIntrinsicInlineSize" -> {
                // `[auto]? <length> | none`, for the size shorthand once or twice (width, then height)
                val sizes = NNSwift.split(text, ' ').filter { it != "auto" }
                val width = key == "containIntrinsicSize" || key == "containIntrinsicWidth" || key == "containIntrinsicInlineSize"
                val h = if (key == "containIntrinsicSize") (if (sizes.size > 1) sizes[1] else sizes.firstOrNull()) else if (width) null else sizes.firstOrNull()
                (if (width) listOfNotNull(sizes.firstOrNull()?.let { NNDecl(NNProp.containIntrinsicWidth, NNStyleValue.parse(it, NNProp.containIntrinsicWidth)) }) else emptyList()) +
                    listOfNotNull(h?.let { NNDecl(NNProp.containIntrinsicHeight, NNStyleValue.parse(it, NNProp.containIntrinsicHeight)) })
            }
            "borderSpacing" -> { // `<x> <y>?`, a calc() as one word (Tailwind's `calc(4px * 4) 4px`, from a template)
                val v = words(text)
                val x = v.firstOrNull() ?: return emptyList()
                if (v.size > 2) return emptyList()
                listOf(NNDecl(NNProp.borderSpacingX, value(x, NNProp.borderSpacingX)),
                    NNDecl(NNProp.borderSpacingY, value(if (v.size > 1) v[1] else x, NNProp.borderSpacingY)))
            }
            "animationRange" -> { // `0 120px, entry 10% exit`: start and end per animation (one value: the end is `normal`, or
                // the start's range at 100%)
                val ranges = listOf("cover", "contain", "entry", "exit", "entry-crossing", "exit-crossing", "scroll")
                val starts = ArrayList<String>()
                val ends = ArrayList<String>()
                for (part in NNSwift.split(text, ',')) {
                    val w = ArrayDeque(NNSwift.split(part, ' '))
                    fun edge(): String? {
                        val a = w.removeFirstOrNull() ?: return null
                        val b = w.firstOrNull()
                        if (a !in ranges || b == null || b in ranges) return a
                        w.removeFirst()
                        return "$a $b"
                    }
                    val start = edge() ?: return emptyList()
                    val end = edge() ?: start.split(" ").first().let { if (it in ranges) "$it 100%" else "normal" }
                    if (w.isNotEmpty()) return emptyList()
                    starts.add(start); ends.add(end)
                }
                listOf(NNDecl(NNProp.animationRangeStart, value(starts.joinToString(","), NNProp.animationRangeStart)),
                    NNDecl(NNProp.animationRangeEnd, value(ends.joinToString(","), NNProp.animationRangeEnd)))
            }
            "viewTimeline" -> { // `--name [axis] [inset{1,2}]`
                val ws = words(text)
                val name = ws.firstOrNull() ?: return emptyList()
                val axis = ws.drop(1).filter { it in listOf("block", "inline", "x", "y") }
                val insets = ws.drop(1).filter { it !in axis }
                if (axis.size > 1 || insets.size > 2) return emptyList()
                listOf(NNDecl(NNProp.viewTimelineName, value(name, NNProp.viewTimelineName)),
                    NNDecl(NNProp.viewTimelineAxis, value(axis.firstOrNull() ?: "block", NNProp.viewTimelineAxis)),
                    NNDecl(NNProp.viewTimelineInset, value(if (insets.isEmpty()) "auto" else insets.joinToString(" "), NNProp.viewTimelineInset)))
            }
            "scrollTimeline" -> { // `--name [axis]`
                val ws = words(text)
                val name = ws.firstOrNull() ?: return emptyList()
                if (ws.size > 2) return emptyList()
                listOf(NNDecl(NNProp.scrollTimelineName, value(name, NNProp.scrollTimelineName)),
                    NNDecl(NNProp.scrollTimelineAxis, value(if (ws.size > 1) ws[1] else "block", NNProp.scrollTimelineAxis)))
            }
            "animation" -> // `style={{animation: "spin 1s linear infinite"}}`: the shorthand's longhand lists
                (NNCSSText.animation(text) ?: emptyMap()).map { (p, v) -> NNDecl(p, v) }
            in layerKeys -> {
                // per-layer lists, as the table's (`backgroundSize: "12px 12px"`); with a var(), finished by the resolver
                val prop = NNProp.byName[key]?.firstOrNull() ?: return emptyList()
                if (text.contains("var(")) return listOf(NNDecl(prop, NNStyleValue.Template(text)))
                NNCSSText.backgroundLayers(prop, NNCSSText.tokenize(text))?.let { listOf(NNDecl(prop, it)) } ?: emptyList()
            }
            else -> {
                NNCSSText.borderShorthands[key]?.let { return border(text, it) }
                if (key == "transitionDuration" || key == "transitionDelay") {
                    // CSS times ("400ms", "0.2s") → seconds, as the table stores them
                    val prop = NNProp.byName[key]?.firstOrNull() ?: return emptyList()
                    val t = NNSwift.trimWhitespaces(text)
                    val seconds = if (t.endsWith("ms")) NNSwift.double(t.dropLast(2))?.let { it / 1000 }
                        else if (t.endsWith("s")) NNSwift.double(t.dropLast(1)) else NNSwift.double(t)
                    return seconds?.let { listOf(NNDecl(prop, NNStyleValue.Num(it))) } ?: emptyList()
                }
                val props = NNProp.byName[key] ?: return emptyList()
                if ((key == "flexGrow" || key == "flexShrink") && (NNSwift.double(text) ?: 0.0) < 0) return emptyList() // invalid (Flexbox §7.3)
                // shadows, transforms, filters, gradients, and values reading an ancestor's custom property: CSS text the
                // resolver finishes like the table's templates
                val late = text.contains("var(")
                if (!late && props.size == 1) { // invalid ones drop
                    val p = props[0]
                    if (p == NNProp.flexBasis) { // (a constant `min(…)` typed here, its clamp at 0 too)
                        var v = value(text, p)
                        if (v is NNStyleValue.Keyword && text.contains("(") && !text.contains("%") && !NNEnvLength.hasRelativeLength(text)) v = NNCSSText.plain(p, text) ?: v
                        return NNCSSText.flexBasis(v, text)?.let { listOf(NNDecl(p, it)) } ?: emptyList()
                    }
                    if ((p == NNProp.order || p == NNProp.zIndex) && NNCSSText.plain(p, text) == null && !text.contains("(")) return emptyList()
                }
                props.map { NNDecl(it, if (it.isComposed || late) NNStyleValue.Template(text) else value(text, it)) }
            }
        }
    }

    /** One value as the table types it: the table's simple forms (`NNStyleValue.parse`), else the converter's other
     *  shapes as runtime CSS text has them (`NNCSSText.plain`: `16 / 9`, grid tracks, `span 2`, `start`, `calc(2 * 8px)`,
     *  `larger`). A keyword it cannot type (`auto`, `max(10px, 5vw)`) stays as it was. */
    /** A corner's radii: one value when equal, else `{x, y}` (the converter's form, NNBoxView.fittedRadii). */
    private fun radius(x: String, y: String, prop: NNProp): NNStyleValue {
        val h = value(x, prop)
        if (x == y) return h
        return NNStyleValue.Obj(linkedMapOf("x" to h, "y" to value(y, prop)))
    }

    private val sizeProps = setOf(NNProp.width, NNProp.height, NNProp.minWidth, NNProp.minHeight, NNProp.maxWidth, NNProp.maxHeight)

    private fun value(text: String, prop: NNProp): NNStyleValue {
        if (listProps.contains(prop) || typedFirst.contains(prop)) return NNCSSText.plain(prop, text) ?: NNStyleValue.parse(text, prop) // one entry per item
        val v = NNStyleValue.parse(text, prop)
        val k = (v as? NNStyleValue.Keyword)?.value ?: return v
        // a color typed only for the element (`light-dark()`, a relative color from currentcolor): finished by the
        // resolver as the table's templates are
        if (prop.isColor && k.contains("(")) return NNStyleValue.Template(k)
        // stretch's prefixed aliases on size properties, as the converter writes them (Sizing 4 §3.1; wpt-flexgrid-4)
        if (prop in sizeProps && k.lowercase().let { it == "-webkit-fill-available" || it == "-moz-available" }) return NNStyleValue.Keyword("stretch")
        if (NNEnvLength.isRuntime(k)) return v
        val typed = NNCSSText.plain(prop, k) ?: return v
        if (typed is NNStyleValue.Keyword && typed.value.lowercase() == k.lowercase()) return v // as written (`currentColor`)
        return typed
    }

    /** Properties whose one-value forms the table types otherwise than NNStyleValue.parse: origins as `[x, y]`, an
     *  <integer> calc() rounded, border widths' keywords, `oblique <angle>`, mask boxes, quotes as a list. */
    private val typedFirst = setOf(NNProp.transformOrigin, NNProp.perspectiveOrigin, NNProp.zIndex, NNProp.order, NNProp.flexGrow, NNProp.flexShrink, NNProp.outlineWidth, NNProp.borderTopWidth,
        NNProp.borderRightWidth, NNProp.borderBottomWidth, NNProp.borderLeftWidth, NNProp.fontStyle, NNProp.maskClip, NNProp.maskOrigin,
        NNProp.backgroundClip, NNProp.backgroundOrigin, NNProp.quotes, NNProp.textIndent, NNProp.objectPosition)

    /** Properties the table holds as lists even for one value (grid tracks, animations, transitioned properties). */
    private val listProps = setOf(NNProp.gridTemplateColumns, NNProp.gridTemplateRows, NNProp.gridAutoColumns, NNProp.gridAutoRows, NNProp.gridTemplateAreas,
        NNProp.transitionProperty, NNProp.animationName, NNProp.animationDuration, NNProp.animationDelay, NNProp.animationTimingFunction,
        NNProp.animationIterationCount, NNProp.animationDirection, NNProp.animationFillMode, NNProp.animationPlayState,
        NNProp.animationTimeline, NNProp.animationRangeStart, NNProp.animationRangeEnd, NNProp.viewTimelineInset)

    /** The `font` shorthand (CSS Fonts 4 §2.8): [style] [variant] [weight] [stretch] size[/line-height] family; what it
     *  leaves out is reset (normal style and weight, `line-height: normal`), as the converter types it. A system font
     *  keyword (`caption`, `menu`…) or a missing size is invalid. */
    private fun font(text: String, fonts: Map<String, List<NNFontFace>>): List<NNDecl> {
        // a CSS-wide keyword (`font: inherit` on a form control: next-learn) sets the longhands the converter sets
        val keyword = NNSwift.trimWhitespaces(text).lowercase()
        if (keyword == "inherit" || keyword == "initial" || keyword == "unset") {
            val k = NNStyleValue.Keyword(if (keyword == "initial") "initial" else "inherit") // the font longhands inherit
            return listOf(NNProp.fontFamily, NNProp.fontSize, NNProp.fontWeight, NNProp.fontStyle, NNProp.lineHeight, NNProp.fontStretch,
                NNProp.fontSizeAdjust).map { NNDecl(it, k) }
        }
        val parts = words(text)
        var stretch = 100.0
        var style = "normal"
        var weight: NNStyleValue = NNStyleValue.Num(400.0)
        var caps = "normal"
        var i = 0
        while (i < parts.size) {
            val w = parts[i].lowercase()
            val n = NNSwift.double(w)
            if (w == "italic" || w == "oblique") {
                style = w
                // `oblique <angle>` (CSS Fonts 4 §2.4): the angle is not drawn (the converter's font-style)
                if (w == "oblique" && i + 1 < parts.size && listOf("deg", "rad", "grad", "turn").any { parts[i + 1].lowercase().endsWith(it) }) i += 1
            }
            else if (w == "small-caps") caps = w
            else if (w == "bold") weight = NNStyleValue.Num(700.0)
            else if (w == "bolder" || w == "lighter") weight = NNStyleValue.Keyword(w)
            else if (n != null && n >= 1 && n <= 1000) weight = NNStyleValue.Num(n)
            else if (w != "normal" && STRETCH_KEYWORDS[w] != null) stretch = STRETCH_KEYWORDS[w]!!
            else if (w != "normal" && w != "small-caps") break
            i += 1
        }
        if (!(i < parts.size - 1 || (i == parts.size - 1 && parts[i].contains("/")))) return emptyList()
        // A division inside calc() belongs to the size, not the line height.
        var depth = 0
        val slash = parts[i].indexOfFirst { ch ->
            if (ch == '(') depth++ else if (ch == ')') depth--
            ch == '/' && depth == 0
        }
        var rest = parts.subList(i + 1, parts.size).joinToString(" ")
        var line: String? = if (slash >= 0) parts[i].substring(slash + 1) else null
        if (line == null && rest.startsWith("/")) { // `12px / 1.5 Arial`
            val after = NNSwift.trimWhitespaces(rest.substring(1))
            val lineWord = after.takeWhile { it != ' ' }
            line = lineWord
            rest = NNSwift.trimWhitespaces(after.substring(lineWord.length))
        }
        val size = value(if (slash < 0) parts[i] else parts[i].substring(0, slash), NNProp.fontSize)
        if (rest.isEmpty() || (size is NNStyleValue.Keyword && !NNEnvLength.isRuntime(size.value))) return emptyList()
        val lineHeight = line?.let { NNStyleValue.parse(it, NNProp.lineHeight) } ?: NNStyleValue.Keyword("normal")
        // the shorthand resets the font-variant longhands and font-kerning (CSS Fonts 4 §2.8), as the converter
        return listOf(NNDecl(NNProp.fontStyle, NNStyleValue.Keyword(style)), NNDecl(NNProp.fontWeight, weight), NNDecl(NNProp.fontSize, size),
            NNDecl(NNProp.lineHeight, lineHeight), NNDecl(NNProp.fontFamily, NNStyleValue.Keyword(fontFamily(rest, fonts)))) +
            FONT_VARIANT_PROPS.map { NNDecl(it, NNStyleValue.Keyword(if (it == NNProp.fontVariantCaps) caps else "normal")) } +
            NNDecl(NNProp.fontKerning, NNStyleValue.Keyword("auto")) + NNDecl(NNProp.fontStretch, NNStyleValue.Num(stretch)) +
            NNDecl(NNProp.fontSizeAdjust, NNStyleValue.Keyword("none")) + NNDecl(NNProp.fontVariantAlternates, NNStyleValue.Keyword("normal")) +
            NNDecl(NNProp.fontVariantEmoji, NNStyleValue.Keyword("normal"))
    }

    /** `font-stretch` keywords as percentages (CSS Fonts 4 §2.3); props.ts fontStretch. */
    private val STRETCH_KEYWORDS = mapOf("ultra-condensed" to 50.0, "extra-condensed" to 62.5, "condensed" to 75.0, "semi-condensed" to 87.5,
        "normal" to 100.0, "semi-expanded" to 112.5, "expanded" to 125.0, "extra-expanded" to 150.0, "ultra-expanded" to 200.0)
    fun fontStretch(text: String): Double? {
        val t = NNSwift.trimWhitespaces(text).lowercase()
        if (t.endsWith("%")) return t.dropLast(1).toDoubleOrNull()?.takeIf { it >= 0 }
        return STRETCH_KEYWORDS[t]
    }
    /** `font-size-adjust` as props.ts fontSizeAdjust types it (`ex-height 0.5`, `cap-height from-font`, `none`). */
    /** A newer text property's value as props.ts textKeyword types it (Chrome 157's grammar), null when invalid
     *  (NNInlineStyle.swift textKeyword). */
    fun textKeyword(key: String, text: String): NNStyleValue? {
        val k = text.lowercase().split(' ', '\t', '\n').filter { it.isNotEmpty() }.joinToString(" ")
        when (key) {
            "textUnderlinePosition" -> {
                if (k == "auto" || k == "from-font" || k == "under") return NNStyleValue.Keyword(k)
                val w = k.split(' ')
                val side = w.filter { it == "left" || it == "right" }
                val rest = w.filter { it != "left" && it != "right" }
                if (side.size != 1 || rest.size > 1 || !(rest.firstOrNull()?.let { it == "under" || (it == "from-font" && w[0] == "from-font") } ?: true)) return null
                return NNStyleValue.Keyword(rest.firstOrNull() ?: "auto")
            }
            "textAutospace" -> return if (k == "normal" || k == "no-autospace") NNStyleValue.Keyword(k) else null
            "fontVariantEmoji" -> return if (k in listOf("normal", "text", "emoji", "unicode")) NNStyleValue.Keyword(k) else null
            "mathDepth" -> {
                k.toIntOrNull()?.let { return NNStyleValue.Num(it.toDouble()) }
                if (k == "auto-add") return NNStyleValue.Keyword(k)
                if (!k.startsWith("add(") || !k.endsWith(")")) return null
                val n = k.substring(4, k.length - 1).trim().toIntOrNull() ?: return null
                return NNStyleValue.Keyword("add($n)")
            }
            "zoom" -> { // a number or percentage ≥ 0, `normal` (props.ts textKeyword): 0 is 1
                if (k == "normal") return NNStyleValue.Num(1.0)
                val pct = k.endsWith("%")
                val n = (if (pct) k.dropLast(1) else k).toDoubleOrNull()
                if (n == null || n < 0 || !n.isFinite() || k.startsWith("+") || k.startsWith("-")) return null
                val z = if (pct) n / 100 else n
                return NNStyleValue.Num(if (z == 0.0) 1.0 else z)
            }
        }
        return null
    }

    fun fontSizeAdjust(text: String): String? {
        val w = text.lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (w == listOf("none")) return "none"
        if (w.size != 1 && w.size != 2) return null
        val metric = if (w.size == 2) w[0] else "ex-height"
        val value = w[w.size - 1]
        if (metric !in listOf("ex-height", "cap-height", "ch-width", "ic-width", "ic-height")) return null
        if (value == "from-font") return "$metric from-font"
        val n = value.toDoubleOrNull()?.takeIf { it >= 0 && !it.isInfinite() } ?: return null
        return "$metric " + (if (n == Math.rint(n) && Math.abs(n) < 1e9) n.toLong().toString() else n.toString())
    }

    private val FONT_TEXT_KEYS = setOf("fontVariant", "fontVariantLigatures", "fontVariantCaps", "fontVariantNumeric", "fontVariantEastAsian",
        "fontVariantPosition", "fontFeatureSettings", "fontKerning", "textEmphasis", "textEmphasisStyle", "textEmphasisColor", "textEmphasisPosition",
        "fontSynthesis", "fontSynthesisWeight", "fontSynthesisStyle", "fontSynthesisSmallCaps", "fontVariationSettings",
        "fontSizeAdjust", "fontStretch", "lineBreak")
    private val SYNTHESIS_PROPS = listOf(NNProp.fontSynthesisWeight, NNProp.fontSynthesisStyle, NNProp.fontSynthesisSmallCaps)

    /** A value that is a CSS-wide keyword, lowercased, without a trailing `!important`; null for any other value. */
    internal fun cssWideKeyword(text: String): String? {
        var t = NNSwift.trimWhitespaces(text).lowercase()
        val bang = t.lastIndexOf('!')
        if (t.endsWith("important") && bang >= 0 && NNSwift.trimWhitespaces(t.substring(bang + 1)) == "important") {
            t = NNSwift.trimWhitespaces(t.substring(0, bang))
        }
        return if (t in listOf("inherit", "initial", "unset", "revert", "revert-layer")) t else null
    }

    /** `inherit`, or `initial`, for a CSS-wide keyword of an inherited property (unset and revert inherit). */
    private fun globalKeyword(text: String): String? = when (NNSwift.trimWhitespaces(text).lowercase()) {
        "initial" -> "initial"
        "inherit", "unset", "revert", "revert-layer" -> "inherit"
        else -> null
    }

    /** The font-variant longhands and their keyword groups (CSS Fonts 4 §6; the converter's FONT_VARIANTS). */
    private val FONT_VARIANT_PROPS = listOf(NNProp.fontVariantLigatures, NNProp.fontVariantCaps, NNProp.fontVariantNumeric,
        NNProp.fontVariantEastAsian, NNProp.fontVariantPosition)
    private val FONT_VARIANT_GROUPS: Map<NNProp, List<List<String>>> = mapOf(
        NNProp.fontVariantLigatures to listOf(listOf("common-ligatures", "no-common-ligatures"), listOf("discretionary-ligatures", "no-discretionary-ligatures"),
            listOf("historical-ligatures", "no-historical-ligatures"), listOf("contextual", "no-contextual")),
        NNProp.fontVariantCaps to listOf(listOf("small-caps", "all-small-caps", "petite-caps", "all-petite-caps", "unicase", "titling-caps")),
        NNProp.fontVariantNumeric to listOf(listOf("lining-nums", "oldstyle-nums"), listOf("proportional-nums", "tabular-nums"),
            listOf("diagonal-fractions", "stacked-fractions"), listOf("ordinal"), listOf("slashed-zero")),
        NNProp.fontVariantEastAsian to listOf(listOf("jis78", "jis83", "jis90", "jis04", "simplified", "traditional"),
            listOf("full-width", "proportional-width"), listOf("ruby")),
        NNProp.fontVariantPosition to listOf(listOf("sub", "super")),
    )

    private fun variantWords(text: String): List<String> = text.lowercase().split(' ', '\t').filter { it.isNotEmpty() }

    /** A font-variant longhand's keywords (lowercase, in written order); null when invalid (the declaration is dropped). */
    fun fontVariantValue(prop: NNProp, text: String): String? {
        val words = variantWords(text)
        if (words.size == 1 && (words[0] == "normal" || (words[0] == "none" && prop == NNProp.fontVariantLigatures))) return words[0]
        val groups = FONT_VARIANT_GROUPS[prop] ?: return null
        if (words.isEmpty()) return null
        val seen = HashSet<Int>()
        for (w in words) {
            val g = groups.indexOfFirst { it.contains(w) }
            if (g < 0 || !seen.add(g)) return null
        }
        return words.joinToString(" ")
    }

    /** `font-variant`: every longhand, those it does not name `normal` (alternates and emoji keywords are not drawn). */
    private fun fontVariant(text: String): List<NNDecl> {
        val words = variantWords(text)
        val parts = HashMap<NNProp, MutableList<String>>()
        if (words.size == 1 && (words[0] == "normal" || words[0] == "none")) parts[NNProp.fontVariantLigatures] = mutableListOf(words[0])
        else for (w in words) {
            val p = FONT_VARIANT_PROPS.firstOrNull { prop -> FONT_VARIANT_GROUPS[prop]!!.any { it.contains(w) } }
            if (p != null) parts.getOrPut(p) { ArrayList() }.add(w)
            else if (w !in listOf("historical-forms", "emoji", "text", "unicode")) return emptyList()
        }
        val out = ArrayList<NNDecl>()
        for (p in FONT_VARIANT_PROPS) {
            val ws = parts[p]
            if (ws == null) { out.add(NNDecl(p, NNStyleValue.Keyword("normal"))); continue }
            val v = fontVariantValue(p, ws.joinToString(" ")) ?: return emptyList()
            out.add(NNDecl(p, NNStyleValue.Keyword(v)))
        }
        // font-variant-alternates: historical-forms only (the converter's fontVariant; its functions are not taken here)
        out.add(NNDecl(NNProp.fontVariantAlternates, NNStyleValue.Keyword(if ("historical-forms" in words) "\"hist\" 1" else "normal")))
        return out
    }

    /** `text-emphasis-style` as the mark the runtime draws (the converter's EMPHASIS_MARKS): `none`, a string's first
     *  code point, or a shape (`circle` by default) filled (by default) or open; null when invalid. */
    fun emphasisMark(text: String): String? {
        val t = NNSwift.trimWhitespaces(text)
        if (t.isNotEmpty() && (t[0] == '"' || t[0] == '\'')) {
            if (t.length < 2 || t.last() != t[0]) return null
            val inner = t.substring(1, t.length - 1)
            if (inner.isEmpty()) return "none"
            return String(Character.toChars(inner.codePointAt(0))) // the first character, as the converter
        }
        val ws = t.lowercase().split(' ').filter { it.isNotEmpty() }
        if (ws == listOf("none")) return "none"
        var fill: String? = null
        var shape: String? = null
        for (w in ws) {
            if ((w == "filled" || w == "open") && fill == null) fill = w
            else if (EMPHASIS_SHAPES.containsKey(w) && shape == null) shape = w
            else return null
        }
        if (fill == null && shape == null) return null
        val marks = EMPHASIS_SHAPES[shape ?: "circle"] ?: return null
        return if (fill == "open") marks.second else marks.first
    }
    private val EMPHASIS_SHAPES = mapOf("dot" to ("\u2022" to "\u25E6"), "circle" to ("\u25CF" to "\u25CB"),
        "double-circle" to ("\u25C9" to "\u25CE"), "triangle" to ("\u25B2" to "\u25B3"), "sesame" to ("\uFE45" to "\uFE46"))

    /** `font-feature-settings` as the converter writes it (`"liga" 0, "ss01" 1`); null when invalid. */
    /** `font-variation-settings` as the converter writes it (`variationSettings`): `"wght" 650, "slnt" -10.5` (numbers to
     *  4 decimals), `normal`, or null when invalid (NNInlineStyle.swift's twin). */
    fun variationSettings(text: String): String? {
        val t = NNSwift.trimWhitespaces(text)
        if (t.lowercase() == "normal") return "normal"
        val items = ArrayList<String>()
        for (raw in t.split(',')) {
            val item = NNSwift.trimWhitespaces(raw)
            if (item.length < 7) return null
            val q = item[0]
            if ((q != '"' && q != '\'') || item[5] != q) return null
            val tag = item.substring(1, 5)
            if (!tag.all { it.code in 0x20..0x7E }) return null
            val rest = NNSwift.trimWhitespaces(item.substring(6))
            if (rest.isEmpty() || !rest.all { it in '0'..'9' || it in ".-eE" }) return null
            val n = NNSwift.double(rest) ?: return null
            if (!n.isFinite()) return null
            val r = NNSwift.rounded(n * 10_000) / 10_000
            items.add("\"$tag\" " + if (r == NNSwift.rounded(r) && kotlin.math.abs(r) < 1e15) r.toLong().toString() else NNSwift.description(r))
        }
        return if (items.isEmpty()) null else items.joinToString(", ")
    }

    fun featureSettings(text: String): String? {
        val t = NNSwift.trimWhitespaces(text)
        if (t.lowercase() == "normal") return "normal"
        val items = ArrayList<String>()
        for (raw in t.split(',')) {
            val item = NNSwift.trimWhitespaces(raw)
            if (item.length < 6) return null
            val q = item[0]
            if ((q != '"' && q != '\'') || item[5] != q) return null
            val tag = item.substring(1, 5)
            if (!tag.all { it.code in 0x20..0x7E }) return null
            val rest = NNSwift.trimWhitespaces(item.substring(6)).lowercase()
            val value = when {
                rest.isEmpty() || rest == "on" -> 1
                rest == "off" -> 0
                rest.all { it in '0'..'9' } -> rest.toIntOrNull()
                else -> null
            } ?: return null
            items.add("\"$tag\" $value")
        }
        return if (items.isEmpty()) null else items.joinToString(", ")
    }

    private fun flex(n: Double): List<NNDecl> = listOf(NNDecl(NNProp.flexGrow, NNStyleValue.Num(n)),
        NNDecl(NNProp.flexShrink, NNStyleValue.Num(1.0)), NNDecl(NNProp.flexBasis, NNStyleValue.Percent(0.0)))

    /** `flex`: `none`, `auto`, `initial`, or grow [shrink] [basis] / a basis alone (CSS Flexbox §7.2). */
    private fun flex(text: String): List<NNDecl> {
        val parts = words(text) // a calc() basis is one word
        fun decls(g: Double, sh: Double, b: NNStyleValue) = listOf(NNDecl(NNProp.flexGrow, NNStyleValue.Num(g)),
            NNDecl(NNProp.flexShrink, NNStyleValue.Num(sh)), NNDecl(NNProp.flexBasis, b))
        when (parts.firstOrNull()) {
            "none" -> return decls(0.0, 0.0, NNStyleValue.Keyword("auto"))
            "auto" -> return decls(1.0, 1.0, NNStyleValue.Keyword("auto"))
            "initial" -> return decls(0.0, 1.0, NNStyleValue.Keyword("auto"))
        }
        val numbers = parts.takeWhile { NNSwift.double(it) != null }.mapNotNull { NNSwift.double(it) }
        val written = parts.drop(numbers.size).firstOrNull()
        val basis = written?.let { NNCSSText.flexBasis(NNStyleValue.parse(it, NNProp.flexBasis), it) }
        if (written != null && basis == null) return emptyList() // a negative basis: invalid (Flexbox §7.2)
        if (numbers.isEmpty()) return basis?.let { decls(1.0, 1.0, it) } ?: emptyList()
        if (numbers.take(2).any { it < 0 }) return emptyList() // a negative factor: invalid (Flexbox §7.1)
        return decls(numbers[0], if (numbers.size > 1) numbers[1] else 1.0, basis ?: NNStyleValue.Percent(0.0))
    }

    private val easings = setOf("ease", "linear", "ease-in", "ease-out", "ease-in-out", "step-start", "step-end")

    /** `transition`: one entry per comma-separated transition (property, duration, easing, delay; no property: `all`).
     *  The timings are lists matched to the properties by index when they differ, one value when every entry has the
     *  same (the converter's `transition`). */
    private fun transition(text: String): List<NNDecl> {
        val props = ArrayList<NNStyleValue>()
        val durations = ArrayList<NNStyleValue>()
        val delays = ArrayList<NNStyleValue>()
        val timings = ArrayList<NNStyleValue>()
        // `allow-discrete` / `normal` (transition-behavior, CSS Transitions 2 §2.5): written only when an item has one
        val behaviors = ArrayList<NNStyleValue>()
        var behaves = false
        for (g in NNCSSText.tokenize(text)) {
            var times = 0
            var duration = 0.0
            var delay = 0.0
            var timing: NNStyleValue = NNStyleValue.Keyword("ease")
            var prop: NNStyleValue? = null
            var behavior = "normal"
            for (t in g) {
                when {
                    t is NNCSSText.Token.Ident && (t.name.lowercase() == "allow-discrete" || t.name.lowercase() == "normal") -> { behavior = t.name.lowercase(); behaves = true }
                    NNCSSText.seconds(t) != null -> { // a calc() of times too (a template's `calc(0.8 * var(--duration))`)
                        val sec = NNCSSText.seconds(t)!!
                        if (times == 0) duration = sec else delay = sec
                        times += 1
                    }
                    t is NNCSSText.Token.Ident && easings.contains(t.name) -> timing = NNCSSText.timingFunction(t) ?: NNStyleValue.Keyword(t.name)
                    t is NNCSSText.Token.Function && (t.name == "cubic-bezier" || t.name == "steps" || t.name == "linear") -> {
                        NNCSSText.timingFunction(t)?.let { timing = it }
                    }
                    t is NNCSSText.Token.Ident -> prop = NNStyleValue.Keyword(if (t.name == "all") "all" else camel(t.name))
                    else -> {}
                }
            }
            props.add(prop ?: NNStyleValue.Keyword("all"))
            durations.add(NNStyleValue.Num(duration)); delays.add(NNStyleValue.Num(delay)); timings.add(timing)
            behaviors.add(NNStyleValue.Keyword(behavior))
        }
        if (props.isEmpty()) {
            props.add(NNStyleValue.Keyword("all")); durations.add(NNStyleValue.Num(0.0)); delays.add(NNStyleValue.Num(0.0)); timings.add(NNStyleValue.Keyword("ease"))
        }
        val same = durations.indices.map { listOf(durations[it], delays[it], timings[it]) }.toSet().size == 1
        return listOf(NNDecl(NNProp.transitionProperty, NNStyleValue.Lst(props)),
            NNDecl(NNProp.transitionDuration, if (same) durations[0] else NNStyleValue.Lst(durations)),
            NNDecl(NNProp.transitionDelay, if (same) delays[0] else NNStyleValue.Lst(delays)),
            NNDecl(NNProp.transitionTimingFunction, if (same) timings[0] else NNStyleValue.Lst(timings))) +
            (if (behaves) listOf(NNDecl(NNProp.transitionBehavior, if (behaviors.all { it == behaviors[0] }) behaviors[0] else NNStyleValue.Lst(behaviors))) else emptyList())
    }

    private fun camel(s: String): String {
        val out = StringBuilder()
        var upper = false
        for (c in s) {
            if (c == '-') { upper = out.isNotEmpty(); continue }
            if (upper) out.append(c.uppercase()) else out.append(c)
            upper = false
        }
        return out.toString()
    }

    /** `grid-column` / `grid-row`: `<line> [/ <line>]`, a line being `auto`, an integer or `span <n>` (as the table
     *  types them: a number, `{span: n}`, "auto"); one value sets the start, the end is `auto`. */
    private fun gridPlacement(key: String, text: String): List<NNDecl> {
        val sides = NNCSSText.gridLines(text, 2) ?: return emptyList()
        val start = sides[0]
        val end = if (sides.size > 1) sides[1] else omittedLine(start)
        val props = if (key == "gridColumn") listOf(NNProp.gridColumnStart, NNProp.gridColumnEnd) else listOf(NNProp.gridRowStart, NNProp.gridRowEnd)
        return listOf(NNDecl(props[0], start), NNDecl(props[1], end))
    }

    /** An omitted line of `grid-area` / `grid-row` / `grid-column`: the name of the line it pairs with when that is a
     *  name alone, else `auto` (Grid §8.4). */
    private fun omittedLine(pair: NNStyleValue): NNStyleValue {
        val o = (pair as? NNStyleValue.Obj)?.members
        return if (o != null && o["name"] != null && o.size == 1) pair else NNStyleValue.Keyword("auto")
    }

    /** Space-separated values, `rgb(…)`/`hsl(…)` groups kept whole. */
    private fun words(text: String): List<String> {
        val parts = ArrayList<String>()
        var depth = 0
        val cur = StringBuilder()
        for (ch in text) {
            if (ch == '(') depth += 1 else if (ch == ')') depth -= 1
            if (ch == ' ' && depth == 0) {
                if (cur.isNotEmpty()) parts.add(cur.toString())
                cur.setLength(0)
            } else {
                cur.append(ch)
            }
        }
        if (cur.isNotEmpty()) parts.add(cur.toString())
        return parts
    }

    /** The superellipse parameter of a `corner-shape` value (a keyword or `superellipse(<number> | ±infinity)`; CSS
     *  Borders 4 §5.3), drawn by render/NNCornerShape. */
    fun cornerShape(text: String): Double? {
        val t = text.trim().lowercase()
        return when (t) {
            "round" -> 1.0
            "squircle" -> 2.0
            "bevel" -> 0.0
            "scoop" -> -1.0
            "square" -> Double.POSITIVE_INFINITY
            "notch" -> Double.NEGATIVE_INFINITY
            else -> {
                if (!t.startsWith("superellipse(") || !t.endsWith(")")) return null
                when (val arg = t.substring(13, t.length - 1).trim()) {
                    "infinity" -> Double.POSITIVE_INFINITY
                    "-infinity" -> Double.NEGATIVE_INFINITY
                    else -> arg.toDoubleOrNull()
                }
            }
        }
    }

    /** `border-image` and its longhands (CSS Backgrounds 3 §6) as the converter types them (render/NNBorderImage): the
     *  source as image text, the slice as numbers / percentages / `fill`, widths and outsets with `"<n>x"` factors. */
    fun borderImage(key: String, text: String): List<NNDecl> {
        // `/` apart from its neighbours outside parentheses
        val spaced = StringBuilder()
        var depth = 0
        for (ch in text) {
            if (ch == '(') depth += 1 else if (ch == ')') depth -= 1
            if (ch == '/' && depth == 0) spaced.append(" / ") else spaced.append(ch)
        }
        val w = words(spaced.toString())
        fun length(s: String, factor: Boolean): NNStyleValue? {
            val t = s.lowercase()
            if (t == "auto") return NNStyleValue.Keyword("auto")
            if (t.endsWith("%")) return t.dropLast(1).toDoubleOrNull()?.let { NNStyleValue.Percent(it) }
            if (t.endsWith("rem")) return t.dropLast(3).toDoubleOrNull()?.let { NNStyleValue.Num(it * 16) }
            if (t.endsWith("px")) return t.dropLast(2).toDoubleOrNull()?.let { NNStyleValue.Num(it) }
            val n = t.toDoubleOrNull() ?: return null
            return if (factor) NNStyleValue.Keyword("${if (n == Math.rint(n)) n.toLong().toString() else n.toString()}x") else NNStyleValue.Num(n)
        }
        // 1–4 values → top, right, bottom, left (as the converter writes them)
        fun four(v: List<NNStyleValue>): List<NNStyleValue> = when (v.size) {
            1 -> listOf(v[0], v[0], v[0], v[0])
            2 -> listOf(v[0], v[1], v[0], v[1])
            3 -> listOf(v[0], v[1], v[2], v[1])
            else -> v
        }
        fun slice(parts: List<String>): NNStyleValue? {
            val fill = parts.any { it.lowercase() == "fill" }
            val v = parts.filter { it.lowercase() != "fill" }.map { p ->
                if (p.endsWith("%")) p.dropLast(1).toDoubleOrNull()?.let { NNStyleValue.Percent(it) } else p.toDoubleOrNull()?.let { NNStyleValue.Num(it) }
            }
            if (v.size !in 1..4 || v.any { it == null }) return null
            return NNStyleValue.Lst(four(v.filterNotNull()) + if (fill) listOf(NNStyleValue.Keyword("fill")) else emptyList())
        }
        fun lengths(parts: List<String>): NNStyleValue? {
            val v = parts.map { length(it, true) }
            return if (v.size !in 1..4 || v.any { it == null }) null else NNStyleValue.Lst(four(v.filterNotNull()))
        }
        val repeats = setOf("stretch", "repeat", "round", "space")
        when (key) {
            "borderImageSource" -> return listOf(NNDecl(NNProp.borderImageSource, if (text.trim() == "none") NNStyleValue.Keyword("none") else NNStyleValue.Template(text)))
            "borderImageSlice" -> return slice(w)?.let { listOf(NNDecl(NNProp.borderImageSlice, it)) } ?: emptyList()
            "borderImageWidth" -> return lengths(w)?.let { listOf(NNDecl(NNProp.borderImageWidth, it)) } ?: emptyList()
            "borderImageOutset" -> return lengths(w)?.let { listOf(NNDecl(NNProp.borderImageOutset, it)) } ?: emptyList()
            "borderImageRepeat" -> {
                if (w.size !in 1..2 || !w.all { it in repeats }) return emptyList()
                return listOf(NNDecl(NNProp.borderImageRepeat, NNStyleValue.Lst(listOf(NNStyleValue.Keyword(w[0]), NNStyleValue.Keyword(if (w.size > 1) w[1] else w[0])))))
            }
        }
        // the shorthand: a source, a repeat, and slice [/ width [/ outset]] between; omitted parts take their initial values
        var source = "none"
        val rep = ArrayList<String>()
        val groups = arrayListOf(ArrayList<String>())
        for (part in w) {
            val l = part.lowercase()
            if (l.startsWith("url(") || l.contains("gradient(") || l == "none") source = part
            else if (l in repeats) rep.add(l)
            else if (part == "/") groups.add(ArrayList())
            else groups.last().add(part)
        }
        if (groups.size > 3 || rep.size > 2) return emptyList()
        // the parts left out take their initial values, as the converter writes them
        val sl = (if (groups[0].isEmpty()) NNStyleValue.Lst(four(listOf(NNStyleValue.Percent(100.0)))) else slice(groups[0])) ?: return emptyList()
        val wd = (if (groups.size > 1 && groups[1].isNotEmpty()) lengths(groups[1]) else NNStyleValue.Lst(four(listOf(NNStyleValue.Keyword("1x"))))) ?: return emptyList()
        val os = (if (groups.size > 2 && groups[2].isNotEmpty()) lengths(groups[2]) else NNStyleValue.Lst(four(listOf(NNStyleValue.Keyword("0x"))))) ?: return emptyList()
        return listOf(NNDecl(NNProp.borderImageSource, if (source == "none") NNStyleValue.Keyword("none") else NNStyleValue.Template(source)),
            NNDecl(NNProp.borderImageSlice, sl), NNDecl(NNProp.borderImageWidth, wd), NNDecl(NNProp.borderImageOutset, os),
            NNDecl(NNProp.borderImageRepeat, NNStyleValue.Lst(listOf(NNStyleValue.Keyword(rep.firstOrNull() ?: "stretch"),
                NNStyleValue.Keyword(if (rep.size > 1) rep[1] else rep.firstOrNull() ?: "stretch")))))
    }

    /** CSS 1–4 value box shorthand → top, right, bottom, left. */
    private fun fourValues(text: String): List<String> {
        val v = words(text)
        return when (v.size) {
            0 -> emptyList()
            1 -> listOf(v[0], v[0], v[0], v[0])
            2 -> listOf(v[0], v[1], v[0], v[1])
            3 -> listOf(v[0], v[1], v[2], v[1])
            else -> v.subList(0, 4)
        }
    }

    private fun boxSides(key: String, text: String): List<NNDecl> {
        val props = NNProp.byName[key] ?: emptyList()
        return props.zip(fourValues(text)).map { (p, v) -> NNDecl(p, value(v, p)) }
    }

    private val borderStyles = setOf("solid", "dashed", "dotted", "double", "groove", "ridge", "inset", "outset", "none", "hidden")
    private val borderWidthKeywords = mapOf("thin" to 1.0, "medium" to 3.0, "thick" to 5.0)

    /** `border: 1px solid rgba(0,0,0,.3)` (also `borderRight: …`). */
    internal fun border(text: String, sides: List<String>): List<NNDecl> {
        val out = ArrayList<NNDecl>()
        for (part in words(text)) {
            val lower = part.lowercase()
            val color = NNColor.fromCss(part) ?: NNCSSText.tokenize(part).firstOrNull()?.firstOrNull()?.let { NNCSSText.color(it, NNColor.black) }
            if (color != null && lower != "currentcolor") {
                out += sides.mapNotNull { NNProp.byName["border${it}Color"]?.firstOrNull() }.map { NNDecl(it, NNStyleValue.Color(color)) }
            } else if (lower == "currentcolor") {
                out += sides.mapNotNull { NNProp.byName["border${it}Color"]?.firstOrNull() }.map { NNDecl(it, NNStyleValue.Keyword("currentColor")) }
            } else if (borderStyles.contains(lower)) {
                out += sides.mapNotNull { NNProp.byName["border${it}Style"]?.firstOrNull() }.map { NNDecl(it, NNStyleValue.Keyword(lower)) }
            } else {
                val v = borderWidthKeywords[lower]?.let { NNStyleValue.Num(it) } ?: NNStyleValue.parse(part, NNProp.borderTopWidth)
                out += sides.mapNotNull { NNProp.byName["border${it}Width"]?.firstOrNull() }.map { NNDecl(it, v) }
            }
        }
        // a border shorthand resets what it leaves out: no style is none (`border: 1px red` draws nothing)
        if (out.none { it.prop in NNProp.borderStyles }) {
            out += sides.mapNotNull { NNProp.byName["border${it}Style"]?.firstOrNull() }.map { NNDecl(it, NNStyleValue.Keyword("none")) }
        }
        // `border` (all four sides) also resets border-image (Backgrounds 3 §4.4): the UA's themed control frame
        if (sides.size == 4) out += NNDecl(NNProp.borderImageSource, NNStyleValue.Keyword("none"))
        return out
    }

    private val installed = setOf("Arial", "Helvetica", "Helvetica Neue", "Times New Roman", "Georgia", "Courier New",
        "Menlo", "Avenir", "Avenir Next", "Verdana", "Trebuchet MS", "Palatino",
        "Hiragino Kaku Gothic ProN", "Hiragino Mincho ProN", "Hiragino Sans", "PingFang SC", "PingFang TC", "PingFang HK")

    /** A CSS font stack → one native family (same policy as the converter, styles.md §3.7). */
    fun fontFamily(stack: String, fonts: Map<String, List<NNFontFace>>): String {
        // the CSS-wide keywords (`font-family: inherit` on a form control): the keyword, as the converter
        when (NNSwift.trimWhitespaces(stack).lowercase()) {
            "inherit", "unset" -> return "inherit"
            "initial" -> return "standard" // the initial family (NNProp.initial), as the converter's `initial`
        }
        // the families in order up to the first generic, a trailing `system` implied (the converter's resolveFontFamily)
        val out = ArrayList<String>()
        val entries = NNSwift.split(stack, ',')
        for (raw in entries) {
            val given = NNSwift.trimWhitespaces(raw).trim('"', '\'')
            // family names match ASCII case-insensitively (CSS Fonts 4 §5.1): the declared name
            val name = if (fonts[given] != null || installed.contains(given)) given
                else fonts.keys.firstOrNull { it.equals(given, ignoreCase = true) } ?: installed.firstOrNull { it.equals(given, ignoreCase = true) } ?: given
            val generic = when (name) {
                "system-ui", "-apple-system", "BlinkMacSystemFont", "ui-sans-serif" -> "system"
                "sans-serif" -> "sans-serif" // a keyword of its own: Helvetica in Mobile Safari, Roboto here (the converter's GENERIC_FAMILIES)
                "ui-monospace", "SFMono-Regular", "SF Mono" -> "system-mono"
                "monospace" -> "monospace" // the default fixed font (the converter's GENERIC_FAMILIES)
                "ui-serif" -> "system-serif"
                "ui-rounded" -> "system-rounded"
                "serif" -> "serif" // a keyword of its own (the converter's GENERIC_FAMILIES)
                "-webkit-standard" -> "standard" // the default font (the initial family)
                "cursive" -> "Snell Roundhand"
                "fantasy" -> "Papyrus"
                else -> null
            }
            // after an Apple-only generic, a name iOS lacks too: Android's font map may have it (the converter's APPLE_ONLY)
            val native = if (fonts[name] != null || installed.contains(name)) name else generic ?: name.takeIf { it.isNotEmpty() && out.any { n -> n.startsWith("system-") } }
            if (native != null && !out.contains(native)) out.add(native)
            // Apple's own generics do not end the list (Chrome on Android skips them; the converter's APPLE_ONLY)
            if (generic != null && fonts[name] == null && generic != "system-mono" && generic != "system-serif" && generic != "system-rounded") break
        }
        if (out.size > 1 && (out.last() == "system" || out.last() == "sans-serif")) out.removeAt(out.size - 1)
        // the default fixed font's 13 px is the bare generic's only: a longer list stays a list (the converter's rule)
        if (out == listOf("monospace") && entries.size > 1) return "monospace,monospace"
        // nothing available: the names as given, drawn in the fallback font (the converter's resolveFontFamily)
        if (out.isEmpty()) return entries.map { NNSwift.trimWhitespaces(it).trim('"', '\'') }.filter { it.isNotEmpty() }.joinToString(",").ifEmpty { "standard" }
        return out.joinToString(",")
    }
}

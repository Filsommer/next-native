// `innerHTML` / `outerHTML` read: the native element tree serialized as HTML (HTML §13.3, "Serializing HTML fragments"),
// what Chrome's DOM gives after React DOM rendered the same props (React 19's client renderer, as on any client
// navigation: setProp / setInitialProperties). Islands' elements, server-rendered page elements and document-lite's
// <html> / <body> alike (formOp "html": forms.js, web/document.js). The fixture both twins check against is Chrome's
// output for the same markup (src/compiler/test-fixtures/inner-html-chrome.json).
// Attribute, style and escaping rules: see the twin, ios/Runtime/DOM/NNHTMLSerializer.swift (lockstep).

package dev.nextnative.dom

import dev.nextnative.flight.FlightJSON
import dev.nextnative.model.NNImageConfig
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNValue
import dev.nextnative.nav.NNBasePath

object NNHTMLSerializer {
    enum class Space { HTML, SVG, MATH }

    /** The element and its content. */
    fun outer(el: NNElement, images: NNImageConfig?): String {
        val w = Writer(images)
        w.element(el, el.parent?.tag ?: "", spaceOf(el), inFragment(el))
        return w.out.toString()
    }

    /** Its content (a text node's: its escaped text). */
    fun inner(el: NNElement, images: NNImageConfig?): String {
        val w = Writer(images)
        if (el.isText) { w.text(el.text ?: "", el.parent?.tag ?: ""); return w.out.toString() }
        val sp = spaceOf(el)
        val fragment = inFragment(el)
        if (el.tag == "textarea" && sp == Space.HTML && !fragment) { w.text(textareaValue(el.props) { el.textContent }, el.tag); return w.out.toString() }
        w.select = selectDefaults(el.tag, el.props, sp, fragment) // (its options' `selected`, as outer's)
        w.contents(el, el.tag, childSpace(el.tag, sp), fragment || el.props["dangerouslySetInnerHTML"] != null)
        return w.out.toString()
    }

    /** The start tag of <html> (document-lite's documentElement.outerHTML: web/document.js adds <head> and <body>). */
    fun startTag(el: NNElement): String {
        val w = Writer(null)
        w.start(el.tag, attributes(el, el.props, Space.HTML, fragment = false, clientLink = false, selected = false, tag = el.tag))
        return w.out.toString()
    }

    // MARK: names

    val voids = setOf("area", "base", "basefont", "bgsound", "br", "col", "embed", "frame", "hr", "img", "input", "keygen", "link", "meta",
        "param", "source", "track", "wbr")
    val rawText = setOf("style", "script", "xmp", "iframe", "noembed", "noframes", "plaintext", "noscript")
    /** Runtime elements that are not the app's markup (dev tools, view-transition snapshots of other elements). */
    fun isRuntimeOnly(tag: String) = tag.startsWith("nn-dev") || tag.startsWith("nn-vt") || tag.startsWith("nn-inspector") ||
        tag.startsWith("nn-highlight") || tag == "nn-glass-fade"
    /** next/link's and next/form's own props (Link renders an <a> without them). */
    val linkOnly = setOf("prefetch", "replace", "scroll", "shallow", "passHref", "locale", "legacyBehavior", "as", "unstable_dynamicOnHover", "transitionTypes")
    val aliases: Map<String, String> = ("acceptCharset accept-charset htmlFor for httpEquiv http-equiv crossOrigin crossorigin " +
        "accentHeight accent-height alignmentBaseline alignment-baseline arabicForm arabic-form baselineShift baseline-shift capHeight cap-height " +
        "clipPath clip-path clipRule clip-rule colorInterpolation color-interpolation colorInterpolationFilters color-interpolation-filters " +
        "colorProfile color-profile colorRendering color-rendering dominantBaseline dominant-baseline enableBackground enable-background " +
        "fillOpacity fill-opacity fillRule fill-rule floodColor flood-color floodOpacity flood-opacity fontFamily font-family fontSize font-size " +
        "fontSizeAdjust font-size-adjust fontStretch font-stretch fontStyle font-style fontVariant font-variant fontWeight font-weight " +
        "glyphName glyph-name glyphOrientationHorizontal glyph-orientation-horizontal glyphOrientationVertical glyph-orientation-vertical " +
        "horizAdvX horiz-adv-x horizOriginX horiz-origin-x imageRendering image-rendering letterSpacing letter-spacing lightingColor lighting-color " +
        "markerEnd marker-end markerMid marker-mid markerStart marker-start maskType mask-type overlinePosition overline-position " +
        "overlineThickness overline-thickness paintOrder paint-order panose-1 panose-1 pointerEvents pointer-events renderingIntent rendering-intent " +
        "shapeRendering shape-rendering stopColor stop-color stopOpacity stop-opacity strikethroughPosition strikethrough-position " +
        "strikethroughThickness strikethrough-thickness strokeDasharray stroke-dasharray strokeDashoffset stroke-dashoffset " +
        "strokeLinecap stroke-linecap strokeLinejoin stroke-linejoin strokeMiterlimit stroke-miterlimit strokeOpacity stroke-opacity " +
        "strokeWidth stroke-width textAnchor text-anchor textDecoration text-decoration textRendering text-rendering transformOrigin transform-origin " +
        "underlinePosition underline-position underlineThickness underline-thickness unicodeBidi unicode-bidi unicodeRange unicode-range " +
        "unitsPerEm units-per-em vAlphabetic v-alphabetic vHanging v-hanging vIdeographic v-ideographic vMathematical v-mathematical " +
        "vectorEffect vector-effect vertAdvY vert-adv-y vertOriginX vert-origin-x vertOriginY vert-origin-y wordSpacing word-spacing " +
        "writingMode writing-mode xmlnsXlink xmlns:xlink xHeight x-height xlinkActuate xlink:actuate xlinkArcrole xlink:arcrole xlinkHref xlink:href " +
        "xlinkRole xlink:role xlinkShow xlink:show xlinkTitle xlink:title xlinkType xlink:type xmlBase xml:base xmlLang xml:lang xmlSpace xml:space")
        .split(" ").chunked(2).associate { it[0] to it[1] }
    /** React DOM's boolean props: present ("") when truthy. */
    val booleans = setOf("inert", "allowFullScreen", "async", "autoPlay", "controls", "credentialless", "default", "defer", "disabled",
        "disablePictureInPicture", "disableRemotePlayback", "formNoValidate", "hidden", "loop", "noModule", "noValidate", "open", "playsInline",
        "readOnly", "required", "reversed", "scoped", "seamless", "itemScope")
    /** Written as String(value), booleans as "true" / "false". */
    val booleanish = setOf("contentEditable", "spellCheck", "draggable", "value", "autoReverse", "externalResourcesRequired", "focusable", "preserveAlpha")
    val skipped = setOf("children", "key", "ref", "dangerouslySetInnerHTML", "suppressContentEditableWarning", "suppressHydrationWarning",
        "defaultValue", "defaultChecked", "innerHTML", "autoFocus", "innerText", "textContent", "muted")
    /** React DOM's unitless style properties (a number stays a number). */
    val unitless: Set<String> = ("animationIterationCount aspectRatio borderImageOutset borderImageSlice borderImageWidth boxFlex boxFlexGroup " +
        "boxOrdinalGroup columnCount columns flex flexGrow flexPositive flexShrink flexNegative flexOrder gridArea gridRow gridRowEnd gridRowSpan " +
        "gridRowStart gridColumn gridColumnEnd gridColumnSpan gridColumnStart fontWeight lineClamp lineHeight opacity order orphans scale tabSize " +
        "widows zIndex zoom fillOpacity floodOpacity stopOpacity strokeDasharray strokeDashoffset strokeMiterlimit strokeOpacity strokeWidth " +
        "MozAnimationIterationCount MozBoxFlex MozBoxFlexGroup MozLineClamp msAnimationIterationCount msFlex msZoom msFlexGrow msFlexNegative " +
        "msFlexOrder msFlexPositive msFlexShrink msGridColumn msGridColumnSpan msGridRow msGridRowSpan WebkitAnimationIterationCount WebkitBoxFlex " +
        "WebKitBoxFlexGroup WebkitBoxOrdinalGroup WebkitColumnCount WebkitColumns WebkitFlex WebkitFlexGrow WebkitFlexPositive WebkitFlexShrink " +
        "WebkitLineClamp").split(" ").toSet()
    const val FORM_THROW = "javascript:throw new Error('A React form was unexpectedly submitted. If you called form.submit() manually, consider using form.requestSubmit() instead. If you\\'re trying to use event.stopPropagation() in a submit event handler, consider also calling event.preventDefault().')"

    fun spaceOf(el: NNElement): Space {
        val chain = ArrayList<String>()
        var e = el.parent
        while (e != null) { chain.add(e.tag); e = e.parent }
        var sp = Space.HTML
        for (tag in chain.asReversed()) sp = childSpace(tag, elementSpace(tag, sp))
        return elementSpace(el.tag, sp)
    }
    fun elementSpace(tag: String, inherited: Space) = if (tag == "svg") Space.SVG else if (tag == "math") Space.MATH else inherited
    fun childSpace(tag: String, space: Space) = if (space == Space.SVG && tag == "foreignObject") Space.HTML else space
    /** Whether an ancestor's dangerouslySetInnerHTML string made this element. */
    fun inFragment(el: NNElement): Boolean {
        var e = el.parent
        while (e != null) { if (e.props["dangerouslySetInnerHTML"] != null) return true; e = e.parent }
        return false
    }

    // MARK: values

    /** JavaScript's String(value) of a prop, null for what React leaves out (null, undefined, a function: a server action). */
    fun string(v: NNValue): String? = when (v) {
        NNValue.Null, NNValue.Undefined, is NNValue.Nodes -> null
        is NNValue.Str -> v.value
        is NNValue.Number -> FlightJSON.numberString(v.value)
        is NNValue.Bool -> if (v.value) "true" else "false"
        is NNValue.Arr -> v.items.joinToString(",") { string(it) ?: "" }
        is NNValue.Obj -> "[object Object]"
        is NNValue.Tagged -> if (v.type == "ServerAction" || v.type == "ClientReference" || v.type == "Symbol") null else v.value
    }
    /** A textarea's default value, its text (React's initTextarea: value, else defaultValue, else its children). */
    fun textareaValue(props: Map<String, NNValue>, children: () -> String): String =
        props["value"]?.let { string(it) } ?: props["defaultValue"]?.let { string(it) } ?: children()
    fun isFunction(v: NNValue) = v is NNValue.Tagged && v.type == "ServerAction"
    fun truthy(v: NNValue): Boolean = when (v) {
        NNValue.Null, NNValue.Undefined -> false
        is NNValue.Bool -> v.value
        is NNValue.Number -> v.value != 0.0 && !v.value.isNaN()
        is NNValue.Str -> v.value.isNotEmpty()
        is NNValue.Tagged -> if (v.type == "Symbol" || v.type == "ServerAction") false else if (v.type == "Number") v.value != "NaN" && v.value != "-0" else true
        else -> true
    }
    fun number(v: NNValue): Double? = when (v) {
        is NNValue.Number -> v.value
        is NNValue.Str -> v.value.trim().let { if (it.isEmpty()) 0.0 else it.toDoubleOrNull() }
        is NNValue.Bool -> if (v.value) 1.0 else 0.0
        NNValue.Null -> 0.0
        else -> null
    }

    /** The style object as Chrome's CSSOM prints the declarations React set. */
    fun styleText(style: Map<String, NNValue>): String {
        val parts = ArrayList<String>()
        for ((key, v) in style) {
            val custom = key.startsWith("--")
            val value: String = when {
                v == NNValue.Null || v == NNValue.Undefined || v is NNValue.Bool || v is NNValue.Nodes -> continue
                v is NNValue.Number && !custom ->
                    if (v.value == 0.0) (if (key in unitless) "0" else "0px") else FlightJSON.numberString(v.value) + (if (key in unitless) "" else "px")
                else -> { val s = string(v) ?: continue; if (custom) s else s.trim() }
            }
            if (value.isEmpty()) continue
            parts.add("${if (custom) key else cssName(key)}: $value;")
        }
        return parts.joinToString(" ")
    }
    /** The style object as React's server renderer writes it (`name:value` joined by ";"): what Chrome's root layout
     *  <html> / <body> keep, as the server's HTML wrote them (the root layout never renders again on the client). */
    fun serverStyleText(style: Map<String, NNValue>): String {
        val parts = ArrayList<String>()
        for ((key, v) in style) {
            val custom = key.startsWith("--")
            val value: String = when {
                v == NNValue.Null || v == NNValue.Undefined || v is NNValue.Bool || v is NNValue.Nodes -> continue
                v is NNValue.Number && !custom ->
                    if (v.value == 0.0 || key in unitless) FlightJSON.numberString(v.value) else FlightJSON.numberString(v.value) + "px"
                else -> (string(v) ?: continue).trim()
            }
            if (value.isEmpty()) continue
            parts.add("${if (custom) key else cssName(key)}:$value")
        }
        return parts.joinToString(";")
    }
    /** fontSize → font-size, WebkitLineClamp → -webkit-line-clamp, msFlex → -ms-flex, cssFloat → float. */
    fun cssName(key: String): String {
        if (key == "cssFloat") return "float"
        val out = StringBuilder()
        for (c in key) if (c.isUpperCase()) out.append('-').append(c.lowercaseChar()) else out.append(c)
        return if (out.startsWith("ms-")) "-$out" else out.toString()
    }

    // MARK: attributes

    /** The element's attributes in Chrome's order. `selected`: an option a `<select defaultValue>` selects. */
    fun attributes(el: NNElement?, given: Map<String, NNValue>, space: Space, fragment: Boolean, clientLink: Boolean, selected: Boolean, tag: String): List<Pair<String, String>> {
        val out = ArrayList<Pair<String, String>>()
        fun set(n: String, value: String?) {
            val name = if (space == Space.HTML) n.lowercase() else n
            val i = out.indexOfFirst { it.first == name }
            if (i >= 0) { if (value != null) out[i] = name to value else out.removeAt(i) } else if (value != null) out.add(name to value)
        }
        var props = given
        if ((tag == "html" || tag == "body") && el != null && el.className.isNotEmpty()) props = LinkedHashMap(props).also { it["className"] = NNValue.Str(el.className) }
        val serverRoot = (tag == "html" || tag == "body") && (el?.id ?: 0) < 0 // the root layout's, as the server's HTML wrote them
        if (fragment) { // as the string wrote them (NNHTMLFragment's props), in its order
            for ((key, v) in props) {
                if (key.startsWith("$") || key == "dangerouslySetInnerHTML") continue
                val name = if (key == "className") "class" else if (key == "htmlFor") "for" else aliases[key] ?: key
                if (v is NNValue.Obj) { val t = styleText(v.members); if (t.isNotEmpty()) set(name, t); continue }
                if (v == NNValue.Bool(true)) { set(name, ""); continue }
                set(name, string(v))
            }
            return out
        }
        val deferred = HashMap<String, NNValue>()
        val defers = when (tag) {
            "input" -> setOf("name", "type", "checked", "defaultChecked", "value", "defaultValue")
            "img" -> setOf("src", "srcSet")
            "textarea", "select" -> setOf("value")
            "option" -> setOf("selected")
            else -> emptySet()
        }
        fun known(v: NNValue) = if (v is NNValue.Bool) null else string(v)
        fun prop(key: String, v: NNValue) {
            if (key.startsWith("$") || key in skipped) return
            if (key == "multiple") { if (truthy(v)) set("multiple", ""); return } // (the property reflects; muted's does not)
            if (key.length > 2 && (key[0] == 'o' || key[0] == 'O') && (key[1] == 'n' || key[1] == 'N')) return // an event handler
            if (clientLink && key in linkOnly) return
            when {
                key == "className" -> set("class", known(v))
                key == "tabIndex" -> set("tabindex", known(v))
                key == "dir" || key == "role" || key == "viewBox" || key == "width" || key == "height" -> set(key, known(v))
                key == "style" -> { if (v is NNValue.Obj) (if (serverRoot) serverStyleText(v.members) else styleText(v.members)).let { set("style", it.ifEmpty { null }) } }
                key == "data" && tag != "object" -> set("data", known(v))
                key == "src" || key == "href" || key == "data" -> when {
                    v == NNValue.Str("") && !(tag == "a" && key == "href") -> set(key, null)
                    v is NNValue.Bool -> set(key, null)
                    else -> set(key, string(v))
                }
                key == "action" || key == "formAction" -> when {
                    isFunction(v) -> set(key, FORM_THROW)
                    v is NNValue.Bool -> set(key, null)
                    else -> set(key, string(v))
                }
                key in booleanish -> set(key, string(v))
                key in booleans -> set(key, if (truthy(v)) "" else null)
                key == "capture" || key == "download" -> if (v is NNValue.Bool) set(key, if (v.value) "" else null) else set(key, string(v))
                key == "cols" || key == "rows" || key == "size" || key == "span" -> {
                    val n = number(v)
                    set(key, if (n != null && !n.isNaN() && n >= 1 && string(v) != null) string(v) else null)
                }
                key == "rowSpan" || key == "start" -> {
                    val n = number(v)
                    set(key, if (n != null && !n.isNaN() && string(v) != null) string(v) else null)
                }
                else -> {
                    val name = aliases[key] ?: key
                    if (name.startsWith("xlink:") || name.startsWith("xml:")) { set(name, known(v)); return }
                    if (v is NNValue.Bool) {
                        val prefix = name.lowercase().take(5)
                        set(name, if (prefix == "data-" || prefix == "aria-") (if (v.value) "true" else "false") else null)
                        return
                    }
                    set(name, string(v))
                }
            }
        }
        if (tag == "select") { // React's createInstance sets `multiple` (else `size`) before the other props
            if (truthy(props["multiple"] ?: NNValue.Null)) set("multiple", "") else props["size"]?.let { sz -> string(sz)?.let { set("size", it) } }
        }
        for ((key, v) in props) {
            if (key in defers) { if (v != NNValue.Null && v != NNValue.Undefined) deferred[key] = v; continue }
            prop(key, v)
        }
        when (tag) {
            "img" -> { // srcset, then src (React sets them last)
                deferred["srcSet"]?.let { set("srcSet", string(it)) }
                deferred["src"]?.let { prop("src", it) }
            }
            "input" -> run { // initInput: type, value, checked, name
                val type = deferred["type"]
                if (type != null && type !is NNValue.Bool) string(type)?.let { set("type", it) }
                val value = deferred["value"]?.takeIf { string(it) != null }
                val def = deferred["defaultValue"]?.takeIf { string(it) != null }
                if (value != null || def != null) {
                    val t = type?.let { string(it) }
                    if ((t == "submit" || t == "reset") && value == null) return@run
                    set("value", string(value ?: def!!) ?: "")
                }
                if (truthy(deferred["checked"] ?: deferred["defaultChecked"] ?: NNValue.Null)) set("checked", "")
                val name = deferred["name"]
                if (name != null && name !is NNValue.Bool) string(name)?.let { set("name", it) }
            }
        }
        if (selected) set("selected", "")
        return out
    }

    fun escape(s: String, attribute: Boolean): String {
        if (s.none { it == '&' || it == '<' || it == '>' || it == ' ' || (attribute && it == '"') }) return s
        val out = StringBuilder(s.length + 16)
        for (c in s) when {
            c == '&' -> out.append("&amp;")
            c == '<' -> out.append("&lt;")
            c == '>' -> out.append("&gt;")
            c == ' ' -> out.append("&nbsp;")
            c == '"' && attribute -> out.append("&quot;")
            else -> out.append(c)
        }
        return out.toString()
    }

    fun text(nodes: List<NNNode>): String = nodes.joinToString("") { n ->
        when (n) {
            is NNNode.Text -> n.value
            is NNNode.Element -> text(n.children)
            is NNNode.Client -> text(n.children)
            is NNNode.Suspense -> text(n.children)
            else -> ""
        }
    }

    // MARK: writer

    /** A <select defaultValue>'s values whose options get `selected` (React's updateOptions with setDefaultSelected). */
    class SelectDefaults(val values: List<String>, val multiple: Boolean) { var done = false }

    /** A `<select>`'s defaults when React sets its options' `selected` from `defaultValue` (no `value`), else null. */
    fun selectDefaults(tag: String, props: Map<String, NNValue>, space: Space, fragment: Boolean): SelectDefaults? {
        val def = props["defaultValue"]
        if (tag != "select" || space != Space.HTML || fragment || props["value"]?.let { string(it) } != null || def == null) return null
        return SelectDefaults((def as? NNValue.Arr)?.items?.mapNotNull { string(it) } ?: listOfNotNull(string(def)), truthy(props["multiple"] ?: NNValue.Null))
    }

    class Writer(private val images: NNImageConfig?) {
        val out = StringBuilder()
        var select: SelectDefaults? = null

        fun text(t: String, parent: String) { out.append(if (parent in rawText) t else escape(t, false)) }

        fun start(tag: String, attrs: List<Pair<String, String>>) {
            out.append('<').append(tag)
            for ((name, value) in attrs) out.append(' ').append(name).append("=\"").append(escape(value, true)).append('"')
            out.append('>')
        }

        fun element(el: NNElement, parent: String, space: Space, fragment: Boolean) {
            if (el.isText) { text(el.text ?: "", parent); return }
            if (el.isHidden || el.isPseudo) return
            if (el.tag.startsWith("nn-")) { if (!isRuntimeOnly(el.tag)) contents(el, parent, space, fragment); return } // the runtime's wrappers
            val tag = if (el.tag.startsWith("x-nn-")) el.tag.substring(2) else el.tag
            write(tag, el.props, el, space, fragment, el.isClientLink, { el.textContent }) { childSpace, inner -> contents(el, tag, childSpace, inner) }
        }

        /** The element's children (a virtual list's: every row as the server gave it, built or not). */
        fun contents(el: NNElement, tag: String, space: Space, fragment: Boolean) {
            val rows = el.virtual?.sourceNodes
            if (rows != null) { for (n in rows) node(n, tag, space, fragment); return }
            for (c in el.children) element(c, tag, space, fragment)
        }

        fun node(n: NNNode, parent: String, space: Space, fragment: Boolean) {
            when (n) {
                is NNNode.Text -> text(n.value, parent)
                is NNNode.Element -> {
                    if (n.tag.startsWith("nn-")) { if (!isRuntimeOnly(n.tag)) for (c in n.children) node(c, parent, space, fragment); return }
                    write(n.tag, n.props, null, space, fragment, false, { NNHTMLSerializer.text(n.children) }) { cs, inner -> for (c in n.children) node(c, n.tag, cs, inner) }
                }
                is NNNode.Client -> when (n.ref.builtin) {
                    "next/link" -> {
                        val p = LinkedHashMap(n.props)
                        NNTreeRenderer.linkTarget(n.props)?.let { p["href"] = NNValue.Str(NNBasePath.server(it)) }
                        write("a", p, null, space, fragment, true, { NNHTMLSerializer.text(n.children) }) { cs, inner -> for (c in n.children) node(c, "a", cs, inner) }
                    }
                    "next/image" -> write("img", NNTreeRenderer.imageProps(n.props, images), null, space, fragment, false, { "" }) { _, _ -> }
                    else -> for (c in n.children) node(c, parent, space, fragment)
                }
                is NNNode.Suspense -> for (c in n.children) node(c, parent, space, fragment)
                is NNNode.LazyRows -> for (c in n.rows.nodes) node(c, parent, space, fragment)
                else -> {}
            }
        }

        private fun write(tag: String, props: Map<String, NNValue>, el: NNElement?, inherited: Space, fragment: Boolean, clientLink: Boolean,
                          content: () -> String, children: (Space, Boolean) -> Unit) {
            val space = elementSpace(tag, inherited)
            var selected = false
            val s = select
            if (tag == "option" && s != null && (!s.done || s.multiple)) {
                val value = props["value"]?.let { string(it) } ?: content().split(' ', '\t', '\n', '\r', '\u000C').filter { it.isNotEmpty() }.joinToString(" ")
                if (value in s.values) { selected = true; s.done = true }
            }
            val attrs = attributes(el, props, space, fragment, clientLink, selected, tag).toMutableList()
            if (el != null && (tag == "html" || tag == "body")) { // what document-lite's <html> / <body> got from scripts (NNDocument.setRootTheme)
                for ((name, value) in (if (tag == "html") NNElement.rootAttributes else NNElement.bodyAttributes).toSortedMap()) {
                    val i = attrs.indexOfFirst { it.first == name }
                    if (i >= 0) attrs[i] = name to value else attrs.add(name to value)
                }
                val vars = (if (tag == "html") NNElement.rootVars else NNElement.bodyVars).toSortedMap().map { "${it.key}: ${it.value};" }
                if (vars.isNotEmpty()) {
                    val i = attrs.indexOfFirst { it.first == "style" }
                    if (i >= 0) attrs[i] = "style" to (attrs[i].second + " " + vars.joinToString(" ")) else attrs.add("style" to vars.joinToString(" "))
                }
            }
            start(tag, attrs)
            if (space == Space.HTML && tag in voids) return
            val inner = fragment || props["dangerouslySetInnerHTML"] != null
            val defaults = selectDefaults(tag, props, space, fragment)
            if (tag == "textarea" && space == Space.HTML && !fragment) { // its default value is its text (initTextarea)
                text(textareaValue(props, content), tag)
            } else if (defaults != null) {
                val outer = select
                select = defaults
                children(childSpace(tag, space), inner)
                select = outer
            } else {
                children(childSpace(tag, space), inner)
            }
            out.append("</").append(tag).append('>')
        }
    }
}

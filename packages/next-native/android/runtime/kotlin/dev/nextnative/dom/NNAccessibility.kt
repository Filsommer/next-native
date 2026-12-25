// Accessibility semantics of the native DOM (SPEC §17): roles, names and states from the page's HTML and ARIA, as
// Chrome's and Safari's accessibility trees expose the same markup (HTML-AAM, accname 1.2, simplified), in document
// order. The twin of ios/Runtime/DOM/NNAccessibility.swift (same roles, names, pieces and dump). nn-core: the tree is
// built only while an accessibility service reads the screen (app/NNAccessibilityProvider), as a snapshot main shows.

package dev.nextnative.dom

import dev.nextnative.forms.NNControl
import dev.nextnative.forms.NNForms
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNProp

/** One node of the accessibility tree: an element with a role worth exposing, or a piece of a text box's text (plain
 *  text, or an inline element such as a link inside a paragraph). */
class NNAXNode(
    /** ARIA role names as Chrome reports them (`link`, `button`, `heading`, `image`, `StaticText`, `list`…). */
    val role: String,
    /** The element (null for a piece of plain text). */
    val element: NNElement?,
) {
    var name = ""
    /** Boxes of labels folded into this toggle's name. Touch exploration still needs their hit targets. */
    var toggleLabels: List<NNBox> = emptyList()
    /** A persistent sheet's node (app/NNAccessibilityProvider reads it after the page, the tab bar after it): its key
     *  (NNSheetSpec.key; on the roots of `tree`, and on the sheet's own nodes: its pane, grabber and scroll view). */
    var sheet: String? = null
    /** Its pane, grabber or scroll view (no element). */
    val isSheetPart: Boolean get() = sheet != null && element == null && role != "StaticText"
    /** Where it is drawn: its box (`start` < 0), or the characters [start, end) of that text box. */
    var box: NNBox? = null
    var start = -1
    var end = -1
    var level = 0
    /** `true`, `false` or `mixed` for checkboxes, radios and switches. */
    var checked: String? = null
    /** `true`, `false` or `mixed` for a toggle button (`aria-pressed`): Chrome's pressed state, a toggle on both platforms. */
    var pressed: String? = null
    var selected = false
    var expanded: Boolean? = null
    var disabled = false
    var required = false
    /** `aria-invalid` other than false (Chrome's invalid state: TalkBack's "invalid"; no public UIKit equivalent). */
    var invalid = false
    var value: String? = null
    /** A slider's or spin button's range and position (aria-valuemin / -max / -now, an `<input type=range>`'s
     *  min / max / value): TalkBack's RangeInfo; VoiceOver reads `value`. */
    var valueRange: DoubleArray? = null
    var description: String? = null
    var identifier: String? = null
    var children = ArrayList<NNAXNode>()
    /** An item's place in its set (1-based) and the set's size: its place among the items of its list, listbox, menu,
     *  tablist or tree, a virtual list's row (Chrome on Android's; TalkBack's CollectionItemInfo); a set container's
     *  [setSize] is its items' count. 0: none. Set while the tree is built deep (NNAccessibility.setPositions). */
    var posInSet = 0
    var setSize = 0
    /** A table's (grid's) rows and columns; a cell's row, row span, column and column span in it (HTML's table model,
     *  Chrome's DOM indices: TalkBack's CollectionInfo / CollectionItemInfo, UIAccessibilityContainerDataTable). */
    var grid: IntArray? = null
    var cell: IntArray? = null
    /** A leaf the reader lands on (its content is its name), not a container of other nodes. */
    var leaf = false

    /** `role "name" [states] #identifier`, children indented: the dump both runtimes print (automation `a11y`). */
    fun dump(depth: Int, out: MutableList<String>) {
        val line = StringBuilder("  ".repeat(depth)).append(role)
        if (name.isNotEmpty()) line.append(" \"").append(name).append('"')
        val states = ArrayList<String>()
        if (level > 0) states.add("level=$level")
        checked?.let { states.add("checked=$it") }
        pressed?.let { states.add("pressed=$it") }
        if (selected) states.add("selected")
        expanded?.let { states.add("expanded=$it") }
        if (disabled) states.add("disabled")
        if (required) states.add("required")
        if (invalid) states.add("invalid")
        value?.let { if (it.isNotEmpty()) states.add("value=\"$it\"") }
        description?.let { if (it.isNotEmpty()) states.add("description=\"$it\"") }
        if (posInSet > 0) states.add("pos=$posInSet/$setSize")
        grid?.let { states.add("grid=${it[0]}x${it[1]}") }
        cell?.let { states.add("cell=${it[0]},${it[2]}" + if (it[1] > 1 || it[3] > 1) " span=${it[1]}x${it[3]}" else "") }
        if (states.isNotEmpty()) line.append(" [").append(states.joinToString(" ")).append(']')
        identifier?.let { if (it.isNotEmpty()) line.append(" #").append(it) }
        out.add(line.toString())
        for (c in children) c.dump(depth + 1, out)
    }
}

object NNAccessibility {
    /** Roles whose children are presentational (HTML-AAM / ARIA "children presentational"): one element, named from content. */
    val leafRoles = setOf("button", "image", "textbox", "searchbox", "checkbox", "radio", "switch", "combobox",
        "slider", "progressbar", "meter", "separator", "spinbutton", "img", "StaticText", "ColorWell")
    /** Roles named from their content when nothing else names them (accname 1.2 §4.3.2 step 2F). */
    /** Roles that are one element, named from their content, unless they hold interactive elements (Chrome's tree as
     *  a reader walks it); cells and other content-named roles stay containers of their content. */
    val oneElement = setOf("link", "heading", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "treeitem")
    val nameFromContent = setOf("button", "link", "heading", "checkbox", "radio", "switch", "tab", "menuitem",
        "menuitemcheckbox", "menuitemradio", "option", "cell", "gridcell", "columnheader", "rowheader", "tooltip", "treeitem", "StaticText",
        "term", "sectionhead")
    /** Interactive roles: a link or heading containing one of these is a container, not one element. */
    val interactiveRoles = setOf("link", "button", "textbox", "searchbox", "checkbox", "radio", "switch", "combobox",
        "slider", "spinbutton", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "ColorWell")
    /** Roles that group other nodes (lists, landmarks, dialogs…): containers with a role. */
    val containerRoles = setOf("list", "listitem", "navigation", "main", "banner", "contentinfo", "complementary",
        "region", "form", "search", "dialog", "alertdialog", "article", "tablist", "tabpanel", "menu", "menubar", "listbox",
        "group", "table", "row", "rowgroup", "radiogroup", "toolbar", "tree", "grid", "treegrid", "figure", "paragraph", "blockquote",
        "status", "alert", "definition", "LabelText", "generic", "document", "application", "feed", "note", "log", "timer",
        "marquee", "math", "directory", "term", "cell", "gridcell", "columnheader", "rowheader", "sectionhead", "sectionheader", "sectionfooter")
    /** Explicit `role` values the tree knows (others are ignored, as browsers ignore unknown tokens). */
    private val knownRoles = (leafRoles + nameFromContent + interactiveRoles + containerRoles + setOf("none", "presentation", "heading", "link")) -
        setOf("StaticText", "LabelText", "sectionhead", "generic")
    /** Elements that never render (and their content). */
    private val unrendered = setOf("head", "script", "style", "template", "title", "meta", "link", "noscript", "base",
        "datalist", "param", "source", "track", "nn-head")
    /** Inline elements that are pieces of their own in a text (a link in a paragraph); other inline elements (strong,
     *  code, label) are part of the text around them. */
    val inlineRoles = leafRoles + interactiveRoles + setOf("heading") - setOf("StaticText")
    /** Live regions: their content announces itself and names nothing around it. */
    val liveRoles = setOf("status", "alert", "log", "marquee", "timer")
    /** Text pieces: a list marker's characters carry this element id (iOS; Android draws markers apart from the text). */
    const val MARKER_ID = Int.MIN_VALUE

    // MARK: roles

    /** The element's role: its first known `role` token, else its HTML element's implicit role (HTML-AAM); `generic`
     *  for elements without one; `none` for presentational ones (`alt=""`, `role="none"`). */
    fun role(el: NNElement): String {
        el.props["role"]?.string?.let { explicit ->
            for (token in explicit.split(' ').filter { it.isNotEmpty() }.map { it.lowercase() }) {
                if (token !in knownRoles) continue
                if (token == "presentation" || token == "none") return if (isFocusable(el)) implicitRole(el) else "none"
                return if (token == "img") "image" else token
            }
        }
        return implicitRole(el)
    }

    /** A `<th>`'s role (Blink's DetermineTableCellRole): its scope, else a row header when a non-empty `<td>` is beside
     *  it or at either end of its row (or next to an end: the corner cell), a column header otherwise. */
    private fun headerRole(th: NNElement): String {
        val scope = th.props["scope"]?.string?.lowercase()
        if (scope == "row" || scope == "rowgroup") return "rowheader"
        if (scope == "col" || scope == "colgroup") return "columnheader"
        val row = th.parent ?: return "columnheader"
        val cells = row.children.filter { !it.isText }
        val i = cells.indexOfFirst { it === th }
        if (i < 0 || cells.size < 2) return "columnheader"
        fun td(k: Int) = k >= 0 && k < cells.size && cells[k].tag == "td" && cells[k].children.isNotEmpty()
        fun isTh(k: Int) = k >= 0 && k < cells.size && cells[k].tag == "th"
        if (isTh(i - 1) && isTh(i + 1)) return "columnheader"
        if (td(i - 1) || td(i + 1)) return "rowheader"
        val n = cells.size
        return if (row.tag == "tr" && (td(0) || td(n - 1) || td(1) || td(n - 2))) "rowheader" else "columnheader"
    }

    private fun implicitRole(el: NNElement): String {
        val p = el.props
        return when (el.tag) {
            "a", "area" -> if (p["href"] != null) "link" else "generic"
            "button", "summary" -> "button"
            "h1", "h2", "h3", "h4", "h5", "h6" -> "heading"
            "img" -> if (p["alt"]?.string == "" && p["aria-label"] == null && p["aria-labelledby"] == null && p["title"] == null) "none" else "image"
            // an inline svg is an image when it is named (aria-label, <title>), as Chrome; otherwise a drawing nobody reads
            "svg" -> if (p["aria-label"] != null || p["aria-labelledby"] != null || svgTitle(el) != null) "image" else "none"
            "input" -> when (NNControl.inputType(el)) {
                "button", "submit", "reset", "image" -> "button"
                "checkbox" -> "checkbox"
                "radio" -> "radio"
                "range" -> "slider"
                "number" -> "spinbutton"
                "search" -> "searchbox"
                "file" -> "button" // Chrome's and Safari's "Choose File" button
                "color" -> "ColorWell" // Blink's role (no ARIA one: authors cannot name it), its text the value as #RRGGBB
                "hidden" -> "none"
                else -> "textbox"
            }
            "textarea" -> "textbox"
            "select" -> if (p["multiple"] != null || (p["size"]?.number ?: 0.0) > 1) "listbox" else "combobox"
            "option" -> "option"
            "ul", "ol", "menu" -> "list"
            "li" -> "listitem"
            "nav" -> "navigation"
            "main" -> "main"
            "aside" -> "complementary"
            "header", "footer" -> {
                // banner / contentinfo unless inside sectioning content (HTML-AAM)
                val sectioned = el.parent?.closest { it.tag in setOf("article", "aside", "main", "nav", "section") } != null
                if (sectioned) (if (el.tag == "header") "sectionheader" else "sectionfooter") else if (el.tag == "header") "banner" else "contentinfo"
            }
            "section" -> if (hasOwnName(el)) "region" else "generic"
            "form" -> "form" // Chrome exposes every form (a landmark only when named)
            "search" -> "search"
            "article" -> "article"
            "dialog" -> "dialog"
            "p" -> "paragraph"
            "label" -> "LabelText"
            "hr" -> "separator"
            "table" -> "table"
            "tr" -> "row"
            "td" -> "cell"
            "th" -> headerRole(el)
            "thead", "tbody", "tfoot" -> "rowgroup"
            "figure" -> "figure"
            "blockquote" -> "blockquote"
            "details", "fieldset", "optgroup" -> "group"
            "progress" -> "progressbar"
            "meter" -> "meter"
            "output" -> "status"
            "dl" -> "list"
            "dt" -> "term"
            "dd" -> "definition"
            else -> "generic"
        }
    }

    private fun hasOwnName(el: NNElement): Boolean =
        nonEmpty(el.props["aria-label"]?.string) != null || el.props["aria-labelledby"] != null || nonEmpty(el.props["title"]?.string) != null

    private fun svgTitle(el: NNElement): String? = el.children.firstOrNull { it.tag == "title" }?.let { nonEmpty(collapse(it.textContent)) }

    fun isFocusable(el: NNElement): Boolean {
        val t = el.props["tabIndex"]?.number ?: el.props["tabIndex"]?.string?.toDoubleOrNull()
        if (t != null) return t >= 0
        return when (el.tag) {
            "a" -> el.href != null
            "button", "select", "textarea", "summary" -> true
            "input" -> NNControl.inputType(el) != "hidden"
            else -> false
        }
    }

    // MARK: hidden

    /** Not in the accessibility tree: not rendered (`display: none`, `hidden`, unrendered elements), `aria-hidden`,
     *  `visibility: hidden`, or `inert`. */
    fun isExcluded(el: NNElement): Boolean {
        if (el.isText) return false
        if (el.tag in unrendered || el.isHidden) return true
        if (isTrue(el.props["aria-hidden"])) return true
        el.props["inert"]?.let { if (it.bool != false) return true }
        val s = el.style ?: return false
        if (s.display == "none") return true
        val v = s[NNProp.visibility].keyword
        return v == "hidden" || v == "collapse"
    }

    fun isTrue(v: NNValue?): Boolean = v?.bool ?: (v?.string?.let { it != "false" } ?: false)

    // MARK: nodes

    /** The node of an element (role, name and states; no children). */
    fun node(el: NNElement, document: NNDocument, r: String? = null): NNAXNode {
        val role = r ?: role(el)
        val n = NNAXNode(role, el)
        val p = el.props
        n.name = name(el, role, document, n)
        if (role == "heading") {
            val l = p["aria-level"]?.number ?: p["aria-level"]?.string?.toDoubleOrNull()
            n.level = if (l != null && l >= 1) l.toInt()
                else if (el.tag.length == 2 && el.tag[0] == 'h') el.tag.substring(1).toIntOrNull() ?: 2 else 2
        }
        if (role in setOf("checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio")) {
            val a = p["aria-checked"]
            n.checked = when {
                a != null -> if (a.string == "mixed") "mixed" else if (isTrue(a)) "true" else "false"
                el.tag == "input" -> { // an indeterminate checkbox is mixed (HTML-AAM; Chrome, Safari)
                    val c = NNForms.control(el, document)
                    if (role == "checkbox" && c?.indeterminate == true) "mixed" else if (c?.checked ?: isTrue(p["checked"] ?: p["defaultChecked"])) "true" else "false"
                }
                else -> "false"
            }
        }
        if (role == "button") p["aria-pressed"]?.let { a ->
            if (a.string != "undefined" && a.string != "") n.pressed = if (a.string == "mixed") "mixed" else if (isTrue(a)) "true" else "false"
        }
        if (isTrue(p["aria-selected"]) || isTrue(p["aria-current"]) || (el.tag == "option" && isTrue(p["selected"]))) n.selected = true
        val e = p["aria-expanded"]
        if (e != null) n.expanded = isTrue(e)
        else if (el.tag == "summary") el.parent?.let { d -> if (d.tag == "details") n.expanded = isTrue(d.props["open"]) }
        n.disabled = isTrue(p["aria-disabled"]) ||
            (el.tag in setOf("button", "input", "select", "textarea", "fieldset", "option", "optgroup") && NNForms.isDisabled(el))
        n.required = isTrue(p["aria-required"]) || (el.tag in setOf("input", "select", "textarea") && p["required"].let { it != null && it.bool != false })
        p["aria-invalid"]?.let { a -> n.invalid = a.bool ?: (a.string?.let { it != "false" && it != "" } ?: false) }
        n.value = value(el, role, document)
        if (role == "slider" || role == "spinbutton") n.valueRange = valueRange(el, role, document)
        n.description = description(el, n.name, document)
        n.identifier = p["data-testid"]?.string ?: p["id"]?.string
        return n
    }

    private fun value(el: NNElement, role: String, document: NNDocument): String? {
        (el.props["aria-valuetext"]?.string ?: el.props["aria-valuenow"]?.let { it.string ?: it.number?.let(::format) })?.let { return it }
        if (el.tag == "input" && NNControl.inputType(el) == "file") { // Chrome: the first file's name, else "No file chosen"
            val v = NNForms.control(el, document)?.value ?: ""
            return if (v.isEmpty()) "No file chosen" else v.substringAfterLast('\\')
        }
        return when (role) {
            "ColorWell" -> NNForms.control(el, document)?.value?.uppercase() // Chrome: skia::SkColorToHexString of the value
            "combobox" -> if (el.tag !in setOf("input", "select", "textarea")) nonEmpty(collapse(content(el, document))) else controlValue(el, document) // its shown text (Chrome, Safari)
            "textbox", "searchbox", "spinbutton", "slider" -> controlValue(el, document)
            "progressbar", "meter" -> el.props["value"]?.let { it.string ?: it.number?.let(::format) }
            else -> null
        }
    }

    /** aria-valuemin / -max / -now, else an `<input>`'s min / max / value; a slider's defaults are ARIA's and HTML's
     *  (0, 100, the middle); null without a range or a current value (a spin button without min and max). */
    private fun valueRange(el: NNElement, role: String, document: NNDocument): DoubleArray? {
        fun num(k: String): Double? = el.props[k]?.let { it.number ?: it.string?.trim()?.toDoubleOrNull() }
        val input = el.tag == "input"; val slider = role == "slider"
        val lo = num("aria-valuemin") ?: (if (input) num("min") else null) ?: (if (slider) 0.0 else null) ?: return null
        val hi = num("aria-valuemax") ?: (if (input) num("max") else null) ?: (if (slider) 100.0 else null) ?: return null
        val now = num("aria-valuenow") ?: (if (input) NNForms.control(el, document)?.value?.toDoubleOrNull() else if (slider) lo + (hi - lo) / 2 else null) ?: return null
        return doubleArrayOf(lo, maxOf(lo, hi), now)
    }

    private fun description(el: NNElement, name: String, document: NNDocument): String? {
        el.props["aria-describedby"]?.string?.let { ids ->
            val text = collapse(ids.split(' ').filter { it.isNotEmpty() }.mapNotNull { id -> document.element(id)?.let { textAlternative(it, document, true) } }.joinToString(" "))
            if (text.isNotEmpty()) return text
        }
        nonEmpty(el.props["aria-description"]?.string)?.let { return it }
        nonEmpty(el.props["title"]?.string)?.let { if (it != name) return it }
        return null
    }

    // MARK: names (accname 1.2, simplified)

    /** The name an author gave: aria-labelledby's text, else a non-empty aria-label (accname steps 2B, 2C). */
    private fun authorName(el: NNElement, document: NNDocument): String? {
        el.props["aria-labelledby"]?.string?.let { ids ->
            val text = collapse(ids.split(' ').filter { it.isNotEmpty() }.mapNotNull { id -> document.element(id)?.let { textAlternative(it, document, true) } }.joinToString(" "))
            if (text.isNotEmpty()) return text
        }
        return nonEmpty(el.props["aria-label"]?.string?.let(::collapse))
    }

    /** The accessible name: aria-labelledby, aria-label, the host language's label (label, alt, value, legend, caption,
     *  an svg's <title>), the content for roles named from it, then `title` (and a field's placeholder). */
    fun name(el: NNElement, role: String, document: NNDocument, node: NNAXNode? = null): String {
        val p = el.props
        authorName(el, document)?.let { return it }
        nativeName(el, document, node)?.let { return it }
        if (role in nameFromContent || (role == "generic" && el.tag == "a")) {
            val text = collapse(content(el, document))
            if (text.isNotEmpty()) return text
        }
        nonEmpty(p["title"]?.string?.let(::collapse))?.let { return it }
        if (role in setOf("textbox", "searchbox", "combobox", "spinbutton")) nonEmpty(p["placeholder"]?.string?.let(::collapse))?.let { return it }
        return ""
    }

    private fun nativeName(el: NNElement, document: NNDocument, node: NNAXNode? = null): String? {
        fun labelText(): String? {
            val labels = labels(el, document)
            // Reuse the name lookup on nn-core. An author name bypasses this path and leaves label text readable.
            if (node != null && isToggle(el)) node.toggleLabels = labels.mapNotNull { if (isExcluded(it)) null else it.box }
            return nonEmpty(labels.map { collapse(textAlternative(it, document, false, el)) }.filter { it.isNotEmpty() }.joinToString(" "))
        }
        val p = el.props
        // a Base UI Checkbox / Switch / Radio shim root (`$nnLabelable`, a <span>) stands in for Base UI's hidden <input>,
        // whose <label> Base UI ties to the root with aria-labelledby (Chrome names it so): its labels name it (halo-a11y)
        if (p["\$nnLabelable"] != null) return labelText()
        return when (el.tag) {
            "input", "select", "textarea", "button", "meter", "output", "progress" -> {
                // (HTML's labelable elements: a `<label for>` names a Radix / shadcn checkbox, a <button role=checkbox>)
                val type = NNControl.inputType(el)
                if (el.tag == "input" && type in setOf("button", "submit", "reset")) {
                    return nonEmpty(p["value"]?.string) ?: if (type == "submit") "Submit" else if (type == "reset") "Reset" else null
                }
                if (el.tag == "input" && type == "image") return nonEmpty(p["alt"]?.string) ?: "Submit"
                labelText() ?: if (el.tag == "input" && type == "file") (if (p["multiple"]?.bool == true) "Choose files" else "Choose File") else null
            }
            "img", "area" -> nonEmpty(p["alt"]?.string?.let(::collapse))
            "svg" -> svgTitle(el)
            "fieldset" -> el.children.firstOrNull { it.tag == "legend" }?.let { nonEmpty(collapse(textAlternative(it, document, false))) }
            "figure" -> el.children.firstOrNull { it.tag == "figcaption" }?.let { nonEmpty(collapse(textAlternative(it, document, false))) }
            "table" -> el.children.firstOrNull { it.tag == "caption" }?.let { nonEmpty(collapse(textAlternative(it, document, false))) }
            else -> null
        }
    }

    /** The `<label>`s of a form field: those whose `htmlFor` is its id, and the label it is inside when it is that
     *  label's first labelable descendant (HTML: a `<label>` without `for` labels only that one). */
    fun labels(el: NNElement, document: NNDocument): List<NNElement> {
        val out = ArrayList<NNElement>()
        val id = el.props["id"]?.string
        if (id != null) {
            fun walk(e: NNElement) {
                if (e.tag == "label" && e.props["htmlFor"]?.string == id) out.add(e)
                for (c in e.children) if (!c.isText) walk(c)
            }
            walk(rootElement(el))
        }
        val wrapping = el.parent?.closest { it.tag == "label" }
        if (wrapping != null && out.none { it === wrapping }) {
            if (if (wrapping.props["htmlFor"] == null) firstLabelable(wrapping) === el else wrapping.props["htmlFor"]?.string == id) out.add(wrapping)
        }
        return out
    }

    /** A label's first labelable descendant in tree order (HTML: button, input but hidden, meter, output, progress,
     *  select, textarea; and a Base UI control shim root, `$nnLabelable`, as NNForms' label activation counts it). */
    private fun firstLabelable(el: NNElement): NNElement? {
        for (c in el.children) {
            if (c.isText) continue
            if (c.tag in LABELABLE || (c.tag == "input" && NNControl.inputType(c) != "hidden") || c.props["\$nnLabelable"] != null) return c
            firstLabelable(c)?.let { return it }
        }
        return null
    }
    private val LABELABLE = setOf("button", "meter", "output", "progress", "select", "textarea")

    /** The text alternative of a node referenced or walked as content (accname steps 2B–2I). */
    fun textAlternative(el: NNElement, document: NNDocument, referenced: Boolean, skipping: NNElement? = null): String {
        if (el.isText) return el.text ?: ""
        if (el === skipping) return "" // the labelled element in its label's text: left out (Chrome: <label>Wrap <button>Go</button></label> = "Wrap")
        if (!referenced && isExcluded(el)) return ""
        nonEmpty(el.props["aria-label"]?.string)?.let { return it }
        when (el.tag) {
            "img", "area" -> return el.props["alt"]?.string ?: el.props["title"]?.string ?: ""
            "svg" -> return svgTitle(el) ?: ""
            "input", "select", "textarea" -> {
                val type = NNControl.inputType(el)
                if (el.tag == "input" && type in setOf("button", "submit", "reset")) return nativeName(el, document) ?: ""
                if (el.tag == "input" && (type == "checkbox" || type == "radio")) return ""
                return controlValue(el, document) ?: ""
            }
        }
        return content(el, document, skipping)
    }

    /** Name from content: the children's text alternatives; block-level children are set apart by spaces, as Blink does. */
    fun content(el: NNElement, document: NNDocument, skipping: NNElement? = null): String {
        val out = StringBuilder()
        for (c in el.flowChildren) {
            if (c.isText) { out.append(c.text ?: ""); continue }
            if (c.isPseudo) { for (t in c.children) if (t.isText) out.append(t.text ?: ""); continue }
            if (c.tag == "br") { out.append(' '); continue } // a line break (Chrome: "Budget<br>Add" is "Budget Add")
            // live regions (an sr-only <output>) are not part of a name, as in Chrome
            if (isExcluded(c) || role(c) in liveRoles) continue
            val text = textAlternative(c, document, false, skipping)
            val display = c.style?.display ?: "inline"
            val inline = display == "inline" || display == "contents" || display.startsWith("inline") || display == "ruby"
            val position = c.style?.get(NNProp.position)?.keyword
            val positioned = position == "absolute" || position == "fixed"
            if (inline && !positioned) out.append(text) else out.append(' ').append(text).append(' ')
        }
        return out.toString()
    }

    /** What a field shows: its text, a select's chosen option's label. */
    private fun controlValue(el: NNElement, document: NNDocument): String? {
        val c = NNForms.control(el, document) ?: return el.props["value"]?.string ?: el.props["defaultValue"]?.string
        if (el.tag != "select") return c.value
        fun options(e: NNElement): List<NNElement> = e.children.flatMap { if (it.tag == "option") listOf(it) else if (it.tag == "optgroup") options(it) else emptyList() }
        val chosen = options(el).firstOrNull { (it.props["value"]?.string ?: collapse(it.textContent)) == c.value }
        return chosen?.let { collapse(it.textContent) } ?: c.value
    }

    private fun format(v: Double): String = if (v == Math.rint(v) && Math.abs(v) < 1e15) v.toLong().toString() else v.toString()

    private fun rootElement(el: NNElement): NNElement {
        var e = el
        while (true) e = e.parent ?: return e
    }

    /** Swift's Character.isWhitespace (Unicode White_Space: NBSP and U+2028 too), and the zero-width characters the
     *  text layout inserts. A page's own U+FFFC stays, as in Chrome's names (Swift drops it: iOS's attachments). */
    private fun isSpace(c: Char): Boolean = Character.isWhitespace(c) || Character.isSpaceChar(c) || c == '​' || c == '⁠'

    fun collapse(s: String): String {
        val out = StringBuilder(s.length)
        var pending = false
        for (c in s) {
            if (isSpace(c)) { pending = out.isNotEmpty(); continue }
            if (pending) { out.append(' '); pending = false }
            out.append(c)
        }
        return out.toString()
    }

    fun nonEmpty(s: String?): String? = if (s == null || s.all { Character.isWhitespace(it) || Character.isSpaceChar(it) }) null else s

    // MARK: the tree

    /** The accessibility children of an element, in document order: its children's nodes (generic elements without an
     *  identifier pass theirs through), and for text the pieces of its text boxes (plain text, inline elements). */
    fun children(el: NNElement, document: NNDocument, deep: Boolean = true): ArrayList<NNAXNode> {
        val out = ArrayList<NNAXNode>()
        val box = el.box
        if (box != null && box.kind == NNBox.Kind.TEXT && !box.isAnonymous) {
            pieces(box, el, document, deep, out)
            outOfFlow(el, document, deep, out)
            return labelled(el, out, document)
        }
        // the anonymous text boxes of the nearest box: which holds each inline child
        val context = boxOwner(el) ?: el // (a details' body: its ::details-content box)
        val runs = java.util.IdentityHashMap<NNElement, NNBox>()
        for (b in context.box?.items ?: emptyList()) if (b.isAnonymous && b.kind == NNBox.Kind.TEXT) for (n in b.runNodes) runs[n] = b
        walk(el, runs, context.box?.items ?: emptyList(), java.util.Collections.newSetFromMap(java.util.IdentityHashMap()), document, deep, out)
        return labelled(el, out, document)
    }

    /** A label wrapping a checkbox or radio is that control: its text is the control's name, not read again (Chrome);
     *  a label wrapping a text field keeps its text. */
    /** The out-of-flow children of a text box's element (absolutely positioned or fixed, floated: a search field's clear
     *  button over its input), which its text runs do not hold, after its pieces; inline elements without a box of their
     *  own are looked into. */
    private fun outOfFlow(el: NNElement, document: NNDocument, deep: Boolean, out: MutableList<NNAXNode>) {
        for (c in el.flowChildren) {
            if (c.isText || c.isPseudo || isExcluded(c)) continue
            if (c.box == null) { outOfFlow(c, document, deep, out); continue }
            if (isOutOfFlow(c)) add(c, document, deep, out)
        }
    }

    /** Absolutely positioned, fixed or floated, with a box of its own. */
    private fun isOutOfFlow(el: NNElement): Boolean {
        val b = el.box ?: return false
        if (b.isAnonymous) return false
        val position = el.style?.get(NNProp.position)?.keyword
        return b.floatSide != null || position == "absolute" || position == "fixed"
    }

    /** A label of a checkbox or radio button (wrapping it, or `for` it) that named it is that control: its text is not
     *  read again (Chrome ignores such labels; a label of a text field stays). iOS's twin. */
    private fun labelled(el: NNElement, nodes: ArrayList<NNAXNode>, document: NNDocument): ArrayList<NNAXNode> =
        if (!wrapsToggle(el, document)) nodes else ArrayList(nodes.filter { it.role != "StaticText" })

    /** Chromium's IsRedundantLabel: the label's control (its `for` target, else its first labelable descendant) is a
     *  checkbox or radio (or a Base UI shim root standing in for one) that is rendered (a box, not hidden or
     *  `visibility: hidden`) and takes its name from its labels (no aria-labelledby or aria-label name of its own).
     *  Otherwise the label's text is the only place it is read (Chrome 158: halo-a11y-fix's cases.html). */
    fun wrapsToggle(el: NNElement, document: NNDocument): Boolean {
        if (el.tag != "label") return false
        val control = control(el) ?: return false
        if (!isToggle(control)) return false
        return control.box != null && !isExcluded(control) && authorName(control, document) == null
    }

    /** A label's labeled control (HTML): its `for` element, else its first labelable descendant. */
    private fun control(label: NNElement): NNElement? {
        val id = label.props["htmlFor"]?.string ?: return firstLabelable(label)
        fun byId(e: NNElement): NNElement? {
            if (e.props["id"]?.string == id) return e
            for (c in e.children) if (!c.isText) byId(c)?.let { return it }
            return null
        }
        return byId(rootElement(label))
    }

    /** A checkbox or radio input, or a Base UI Checkbox / Switch / Radio shim root (`$nnLabelable`) standing in for one. */
    private fun isToggle(c: NNElement): Boolean =
        (c.tag == "input" && NNControl.inputType(c).let { it == "checkbox" || it == "radio" }) || c.props["\$nnLabelable"] != null

    private fun walk(el: NNElement, runs: Map<NNElement, NNBox>, items: List<NNBox>, done: MutableSet<NNBox>, document: NNDocument, deep: Boolean, out: MutableList<NNAXNode>) {
        for (c in el.flowChildren) {
            // an inline split around its blocks (NNDocument.splitPieces): its parts' texts and its blocks, in their order
            // among the container's items, under its own node when it has a role (a link wrapping a card). iOS's twin
            // (with a role: its parts' text in a text box it shares with other content is left to that box, where it is
            // not read again: `pieces`)
            val blocks = if (!c.isText && document.isSplit(c)) c.split?.pieces else null
            if (blocks != null) {
                val r = role(c)
                val generic = r == "generic" || r == "none"
                val kids = ArrayList<NNAXNode>()
                for (b in items) {
                    val o = b.owner
                    if (b.isAnonymous && b.runNodes.any { it === c }) { if (generic && done.add(b) && o != null) pieces(b, o, document, deep, kids) }
                    else if (!b.isAnonymous && o != null && blocks.any { it === o }) add(o, document, deep, kids)
                }
                if (generic) { out.addAll(kids); continue }
                val n = node(c, document, r)
                if (isLeaf(r, c)) n.leaf = true else n.children.addAll(kids)
                out.add(n)
                continue
            }
            // an out-of-flow box among inline content (an absolutely positioned clear button beside a field): its own node,
            // the run that lists it holds none of its text
            if (!c.isText && isOutOfFlow(c) && !isExcluded(c)) { add(c, document, deep, out); continue }
            val run = runs[c]
            if (run != null) {
                val owner = run.owner
                if (done.add(run) && owner != null) pieces(run, owner, document, deep, out)
                continue
            }
            if (c.isText) continue // white space between blocks (no box)
            if (c.tag == "nn-toaster" && !c.isHidden) { toaster(c, document, deep, out); continue }
            if (isExcluded(c)) continue
            if (c.box == null && (c.style?.display == "contents" || c.style == null)) {
                // display: contents (islands, slots): its children are its parent's, its role still counts
                val r = role(c)
                if (r == "generic" || r == "none") { walk(c, runs, items, done, document, deep, out); continue }
                val n = node(c, document, r)
                if (isLeaf(r, c)) n.leaf = true
                else { walk(c, runs, items, done, document, deep, n.children); setPositions(n) }
                out.add(n)
                continue
            }
            add(c, document, deep, out)
        }
    }

    /** An `nn-toaster` (the sonner / Base UI toast shims: `display: none` in the page, main shows its cards in the toast
     *  layer): its cards at its place, as Chrome has the toasts in the page, under the toaster's region and its viewport's
     *  list or region when they have a role (sonner: region "Notifications alt+T" > list > items; Base UI: region
     *  "Notifications" > cards). Bounds: the cards' views (their union for the containers). Android's tree only: iOS's
     *  toast window reads its card views itself. */
    private fun toaster(t: NNElement, document: NNDocument, deep: Boolean, out: MutableList<NNAXNode>) {
        var kids = ArrayList<NNAXNode>()
        var viewport: NNElement? = null
        fun cards(e: NNElement) {
            for (c in e.children) if (!c.isText) when {
                c.props["\$nnToast"] != null -> if (!isExcluded(c)) add(c, document, deep, kids)
                c.props["\$nnToastViewport"] != null -> if (viewport == null) viewport = c
                else -> cards(c)
            }
        }
        cards(t)
        for (e in listOfNotNull(viewport?.takeIf { kids.isNotEmpty() || role(it) == "region" }, t)) {
            val r = role(e)
            if (r == "generic" || r == "none") continue
            val n = node(e, document, r)
            n.children = kids
            setPositions(n)
            kids = arrayListOf(n)
        }
        out.addAll(kids)
    }

    /** Hosts a native view (a form control, a web island, an override). */
    /** overflow-x / -y auto or scroll (not hidden: only scripts scroll it). */
    private fun userScrolls(el: NNElement): Boolean {
        val s = el.style ?: return false
        if (el.box == null) return false
        return listOf(s[NNProp.overflowX].keyword, s[NNProp.overflowY].keyword).any { it == "auto" || it == "scroll" }
    }

    private fun hostsView(box: NNBox?): Boolean = box != null && (box.kind == NNBox.Kind.HOSTED || box.kind == NNBox.Kind.CONTROL || box.kind == NNBox.Kind.WEB || box.kind == NNBox.Kind.NATIVE)

    /** The node of an element (or its children's nodes, for a generic element). `deep`: with the children of nodes that
     *  have a box of their own (the dump, the snapshot). */
    fun add(el: NNElement, document: NNDocument, deep: Boolean, out: MutableList<NNAXNode>) {
        val r = role(el)
        val n = node(el, document, r)
        n.box = el.box
        // kept: a generic element with an identifier (UI tests find it), one hosting a native view (a web island), a
        // user-scrollable box (Chrome keeps scroll containers: TalkBack's scroll actions, VoiceOver's scroll view)
        if (r == "none" || (r == "generic" && n.identifier == null && !hostsView(el.box) && !userScrolls(el)) || (r == "LabelText" && wrapsToggle(el, document))) {
            out.addAll(children(el, document, deep))
            return
        }
        // a link, heading, tab or option named from its content is one element unless it holds interactive ones
        if (isLeaf(r, el)) n.leaf = true
        else if (deep || el.box == null) { n.children = children(el, document, deep); setPositions(n) }
        out.add(n)
    }

    // MARK: sets and tables

    /** The item role of each set container (Chrome's Android collections: list, listbox, menu, menubar, tablist, tree). */
    val setItems: Map<String, Set<String>> = mapOf("list" to setOf("listitem"), "listbox" to setOf("option"), "tablist" to setOf("tab"),
        "tree" to setOf("treeitem"), "menu" to setOf("menuitem", "menuitemcheckbox", "menuitemradio"),
        "menubar" to setOf("menuitem", "menuitemcheckbox", "menuitemradio"))
    val tableRoles = setOf("table", "grid", "treegrid")
    val cellRoles = setOf("cell", "gridcell", "columnheader", "rowheader")

    /** A container's items: their places and the set's size as Chrome on Android hands them to TalkBack (the items'
     *  DOM places: aria-posinset / -setsize are not read; a virtual list's own row count, Chrome's DOM having every
     *  row); a table's grid. On the node's children as built (`deep`). */
    fun setPositions(n: NNAXNode) {
        if (n.role in tableRoles) { layOutGrid(n); return }
        val roles = setItems[n.role] ?: return
        // items in groups and wrappers count with the set (Chrome's places: Radix Select, cmdk, menus); a tree's
        // groups hold the next level's items
        val items = ArrayList<NNAXNode>()
        fun collect(p: NNAXNode) {
            for (c in p.children) {
                if (c.role in roles) items.add(c) else if (c.role == "generic" || c.role == "none" || c.role == "group" && n.role != "tree") collect(c)
            }
        }
        collect(n)
        val places = virtualPlaces(n, items)
        n.setSize = places?.second ?: items.size
        items.forEachIndexed { i, item -> item.posInSet = (places?.first?.get(i) ?: i) + 1; item.setSize = n.setSize }
    }

    private fun virtualPlaces(n: NNAXNode, items: List<NNAXNode>): Pair<IntArray, Int>? {
        // A server list has only its built window. A transparent wrapper with one
        // child still represents a single item. Never assign one place to two siblings.
        val virtual = n.element?.virtual ?: return null
        val indices = IntArray(items.size)
        items.forEachIndexed { i, item ->
            var row = item.element ?: return null
            while (row.parent !== n.element) {
                val parent = row.parent ?: return null
                if (parent.children.size != 1) return null
                row = parent
            }
            indices[i] = virtual.position(row)?.index ?: return null
        }
        return indices to virtual.rowCount
    }

    /** HTML's table model over a table's nodes: its rows (in row groups, not in nested tables; the first `<thead>`'s
     *  first, the first `<tfoot>`'s last, as the table layout draws them) and their cells, each placed at the first
     *  column its row's earlier cells and the rows above's row spans leave free. No grid without columns. */
    fun layOutGrid(table: NNAXNode) {
        fun span(el: NNElement?, keys: List<String>): Int {
            for (k in keys) el?.props?.get(k)?.let { it.number ?: it.string?.toDoubleOrNull() }?.let { if (it >= 1) return minOf(it.toInt(), 1000) }
            return 1
        }
        val taken = HashMap<Int, Int>() // column → the last row its cell above spans
        var cols = 0
        fun place(row: NNAXNode, r: Int) {
            var c = 0
            fun cells(n: NNAXNode) {
                for (k in n.children) {
                    if (k.role !in cellRoles) { if (k.role !in tableRoles && k.role != "row") cells(k); continue }
                    while ((taken[c] ?: -1) >= r) c++
                    val rs = span(k.element, listOf("rowSpan", "rowspan", "aria-rowspan"))
                    val cs = span(k.element, listOf("colSpan", "colspan", "aria-colspan"))
                    k.cell = intArrayOf(r, rs, c, cs)
                    for (x in c until c + cs) taken[x] = r + rs - 1
                    c += cs
                    cols = maxOf(cols, c)
                }
            }
            cells(row)
        }
        val head = table.children.firstOrNull { it.element?.tag == "thead" }
        val foot = table.children.firstOrNull { it.element?.tag == "tfoot" }
        var rows = 0
        fun collect(n: NNAXNode) {
            if (n !== table && (n.role in tableRoles || n.role in cellRoles)) return
            if (n.role == "row") { place(n, rows++); return }
            // Reserve the entire row group (even if it is offscreen), but read
            // only the rows already built. The next group starts after the last row.
            if (n.element?.virtual?.buildsChildren == true && (n === table || n.role == "rowgroup") &&
                n.children.all { it.role == "row" }) {
                virtualPlaces(n, n.children)?.let { (indices, count) ->
                    n.children.forEachIndexed { i, child -> place(child, rows + indices[i]) }
                    rows += count
                    return
                }
            }
            for (child in n.children) if (n !== table || child !== head && child !== foot) collect(child)
        }
        head?.let(::collect)
        collect(table)
        foot?.let(::collect)
        table.grid = if (cols > 0) intArrayOf(rows, cols) else null
    }

    /** One element named from its content: a leaf role, or a link, heading, tab or option without interactive content. A
     *  button holding interactive elements (a clickable card with its own buttons) is a container, as Chrome's tree keeps
     *  the inner buttons (a node with focusable children is no leaf); a lone button stays one element. iOS: isLeaf. */
    fun isLeaf(r: String, el: NNElement): Boolean {
        if (r == "button") return !hasInteractiveDescendant(el)
        return r in leafRoles || (r in oneElement && !hasInteractiveDescendant(el))
    }

    /** A button or link holding interactive elements (no leaf) that its content does not name: the author named it
     *  (aria-label, aria-labelledby) or it has no content beside its controls (a photo tile with a ♥ button). Its node
     *  says its name (the content description), its other content folded into it; iOS: an element before its controls
     *  (namedContainer). */
    fun namedContainer(el: NNElement, r: String): Boolean {
        if (r !in interactiveRoles || isLeaf(r, el)) return false
        return !el.props["aria-label"]?.string.isNullOrBlank() || !el.props["aria-labelledby"]?.string.isNullOrBlank() || !hasOwnContent(el)
    }

    /** Text or an image outside the element's interactive descendants. */
    private fun hasOwnContent(el: NNElement): Boolean {
        for (c in el.children) {
            if (c.isText) { if (!(c.text ?: "").isBlank()) return true; continue }
            if (isExcluded(c)) continue
            val r = role(c)
            if (isFocusable(c) || r in interactiveRoles) continue
            if (r == "image" || hasOwnContent(c)) return true
        }
        return false
    }

    private fun hasInteractiveDescendant(el: NNElement): Boolean {
        for (c in el.children) {
            if (c.isText || isExcluded(c)) continue
            if (isFocusable(c) || role(c) in interactiveRoles || hasInteractiveDescendant(c)) return true
        }
        return false
    }

    private class Key(@JvmField val hidden: Boolean, @JvmField val element: NNElement?)
    private val PLAIN = Key(false, null)

    /** The pieces of a text box: runs of plain text (`StaticText`) and the inline elements with a role of their own (a
     *  link, an inline button, an image), each with its characters; atomic inlines (inline-blocks) are their own boxes'
     *  nodes. */
    fun pieces(box: NNBox, owner: NNElement, document: NNDocument, deep: Boolean, out: MutableList<NNAXNode>) {
        val text = box.text ?: return
        val atomics = box.items.filter { it.floatSide == null }
        var atomicIndex = 0
        var currentKey: NNElement? = null
        var current: NNAXNode? = null
        // run element id → hidden, or its outermost inline element with a role of its own below the box's element
        val keys = HashMap<Int, Key>()
        fun key(id: Int): Key {
            if (id == 0 || id == owner.id) return PLAIN
            if (id == MARKER_ID) return Key(true, null)
            keys[id]?.let { return it }
            var e = document.element(id)
            var k = PLAIN
            while (e != null && e !== owner) {
                if (isExcluded(e)) { k = Key(true, null); break }
                if (!e.isPseudo && role(e) in inlineRoles) k = Key(false, e)
                e = e.parent
            }
            // a split inline with a role (a link around a card) is one node of its own (`walk`): its parts are not read here
            val split = k.element
            if (split != null && document.isSplit(split)) k = Key(true, null)
            keys[id] = k
            return k
        }
        fun flush() {
            val c = current ?: return
            current = null
            if (currentKey == null) {
                c.name = collapse(c.name)
                if (c.name.isEmpty()) return
            }
            out.add(c)
        }
        val chars = text.text
        for (run in text.elementRuns()) {
            val (start, end, element, kind) = run
            if (kind == 1) { // an atomic inline
                flush()
                val el = atomics.getOrNull(atomicIndex)?.owner
                if (el != null && !isExcluded(el)) add(el, document, deep, out)
                atomicIndex++
                continue
            }
            if (kind == 2) continue // inline padding / margins (U+00A0 of a set width): iOS kerns instead
            val k = key(element)
            if (k.hidden) { flush(); continue }
            val c = current
            if (c != null && currentKey === k.element) {
                if (k.element == null) c.name += String(chars, start, end - start)
                c.end = maxOf(c.end, end)
                continue
            }
            flush()
            val n = if (k.element != null) node(k.element, document) else NNAXNode("StaticText", null).also { it.name = String(chars, start, end - start) }
            n.leaf = true
            n.box = box
            n.start = start
            n.end = end
            current = n
            currentKey = k.element
        }
        flush()
    }

    /** The whole tree of a document (the automation `a11y` dump, the snapshot TalkBack reads). */
    fun tree(document: NNDocument): List<NNAXNode> {
        val root = document.root ?: return emptyList()
        val out = ArrayList<NNAXNode>()
        // outside a modal dialog the page is inert (dom/NNTopLayer): only the topmost modal dialog and the top-layer
        // elements shown after it are read
        val layer = document.topLayer.entries
        val modal = layer.indexOfLast { it.kind == NNTopLayer.MODAL && !it.closed }
        if (modal >= 0) { for (e in layer.subList(modal, layer.size)) add(e.element, document, true, out); return out }
        // an inline modal Dialog/Sheet/Drawer (Base UI makes the rest inert), any open aria-modal dialog: only it is read
        NNFocus.modal(document)?.let { add(it, document, true, out); return withToasts(it, document, withSheets(it, document, out)) }
        // a modal route presented as a route sheet (NNSheets): its content only, as the sheet covers the page
        document.sheets.routeSlot()?.let { out.addAll(children(it, document, true)); return withToasts(it, document, withSheets(it, document, out)) }
        add(root, document, true, out)
        return withSheets(root, document, out)
    }

    /** The open persistent sheets in `scope` (a Drawer or Dialog with `modal={false}` drawn by the sheet layer, its
     *  nn-overlay `display: none` in the page) after the page: a non-modal dialog leaves the page in the tree, as in Chrome
     *  (a dialog after the page's content). Android's tree only: iOS's sheet is UIKit's, VoiceOver reads its views itself. */
    private fun withSheets(scope: NNElement, document: NNDocument, out: MutableList<NNAXNode>): MutableList<NNAXNode> {
        for (s in document.sheets.persistent()) {
            val el = s.element ?: continue
            val around = generateSequence(el.parent) { if (it === scope) null else it.parent }.toList()
            if (around.lastOrNull() !== scope || around.any { it !== scope && it.tag != "nn-overlay" && isExcluded(it) }) continue
            for (n in children(el, document, true)) { n.sheet = s.key; out.add(n) }
        }
        return out
    }

    /** Where the app's tab bar starts in `tree` (TabBar.Root's node, or its first item's); -1: no root is the bar's. */
    fun barIndex(tree: List<NNAXNode>, document: NNDocument): Int {
        val bar = document.sheets.tabBar() ?: return -1
        return tree.indexOfFirst { n -> (n.element ?: n.box?.owner)?.closest { it === bar } != null }
    }

    /** A scope's nodes and the toasts outside it at their place in tree order: Chrome 157 keeps sonner's region beside
     *  an open shadcn Dialog (the dialog libraries leave live regions out of their aria-hidden), and the toast layer
     *  shows them over a sheet (not beside a modal <dialog>: the top layer makes the rest inert). */
    private fun withToasts(scope: NNElement, document: NNDocument, out: MutableList<NNAXNode>): List<NNAXNode> {
        val t = document.toasts.toaster?.takeIf { !it.isHidden } ?: return out
        var p: NNElement? = t
        while (p != null) { if (p === scope || p !== t && isExcluded(p)) return out; p = p.parent }
        val toasts = ArrayList<NNAXNode>()
        toaster(t, document, true, toasts)
        if (NNStacking.precedes(t, scope)) out.addAll(0, toasts) else out.addAll(toasts)
        return out
    }

    fun dump(document: NNDocument): String {
        val lines = ArrayList<String>()
        for (n in tree(document)) n.dump(0, lines)
        return lines.joinToString("\n")
    }
}

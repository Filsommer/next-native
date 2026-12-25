// The dev inspector's records on Android (SPEC §13), the twin of ios/Runtime/Inspector/NNInspector.swift and
// NNInspectorStyles.swift (same JSON: android/tests/inspector-schema.json is checked against both): one record per element
// (tag, attributes, box model, matched rules in cascade order with overridden declarations, computed values, native
// decisions, source: server and client owners) for agents (`inspect`, `dom`, `box` over the automation channel, MCP) and Chrome DevTools
// (the companion translates them to the DevTools protocol). Read from nn-core's existing data (the element tree, the
// style table's entries, the computed styles, Yoga's layout) only when something asks: no per-frame work. Debug builds
// only (automation/ is left out of release builds). nn-core.
// Not ported: the in-app panel (NNInspectorView).

package dev.nextnative.automation

import dev.nextnative.app.NNCore
import dev.nextnative.app.NNScreen
import dev.nextnative.dev.NNDevClient
import dev.nextnative.dev.NNInspectorSource
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNSheets
import dev.nextnative.dom.NNTable
import dev.nextnative.dom.NNVirtualList
import dev.nextnative.forms.NNControl
import dev.nextnative.forms.NNFormsBridge
import dev.nextnative.js.NNIslands
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNSwift
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNColor
import dev.nextnative.style.NNCondAtom
import dev.nextnative.style.NNContainers
import dev.nextnative.style.NNMaterial
import dev.nextnative.style.NNPresentation
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEntry
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import java.math.BigDecimal
import java.math.MathContext
import java.net.URLEncoder
import java.util.IdentityHashMap

internal object NNInspect {
    // MARK: addressing

    /** Chrome DevTools node id: the document id (JS ids positive, native ids negative) as a positive integer; 1 is the document. */
    fun nodeId(el: NNElement): Int = if (el.id > 0) el.id * 2 else -el.id * 2 + 1

    fun element(nodeId: Int, document: NNDocument): NNElement? =
        if (nodeId <= 1) null else document.element(if (nodeId % 2 == 0) nodeId / 2 else -(nodeId - 1) / 2)

    // MARK: the record

    /** Everything about one element. `ox`, `oy`: the viewport's origin in the window (CSS px). */
    fun inspect(el: NNElement, screen: NNScreen, debug: Debug?, automationId: String?, ox: Double, oy: Double): Map<String, Any?> {
        val document = screen.document
        val o = LinkedHashMap<String, Any?>()
        o["nodeId"] = nodeId(el)
        o["route"] = screen.route
        o["element"] = element(el)
        o["styles"] = rules(el, document, debug).map { it.json }
        o["inherited"] = inherited(el, document, debug).map { (a, rules) ->
            mapOf("from" to describe(a), "nodeId" to nodeId(a), "styles" to rules.map { it.json })
        }
        // [name, value] or [name, value, "initial"] (the CSS initial value: agents skip those)
        o["computed"] = computed(el).map { (n, v) -> if (initialValues[n] == v) listOf(n, v, "initial") else listOf(n, v) }
        o["source"] = source(el)
        automationId?.let { o["id"] = it }
        boxModel(el, document, ox, oy)?.let { o["box"] = it.json }
        val native = native(el, screen)
        if (native.isNotEmpty()) o["native"] = native
        if (debug == null) o["notes"] = listOf("no style side table from the companion: selectors and at-rules are rebuilt from the classes")
        return o
    }

    /** Tag, id, classes, attributes, text, unknown classes. */
    fun element(el: NNElement): Map<String, Any?> {
        val o = LinkedHashMap<String, Any?>()
        o["tag"] = el.tag
        o["attributes"] = attributes(el)
        val classes = words(el.className)
        if (classes.isNotEmpty()) o["classes"] = classes
        el.props["id"]?.string?.let { o["id"] = it }
        val text = words(el.textContent).joinToString(" ")
        if (text.isNotEmpty()) o["text"] = if (text.length > 160) text.take(157) + "…" else text
        el.rules?.unknownClasses?.takeIf { it.isNotEmpty() }?.let { o["unknownClasses"] = it }
        // a "use web" module's <nn-web> host is created by React in JS (a positive id) but draws in a WebView (Highlight's "web island")
        o["renderedBy"] = if (el.tag == "nn-web" || el.web != null) "web island (WebView)"
            else if (el.id > 0) "client component (React in Hermes, native views)" else "server component (Flight payload)"
        return o
    }

    /** SPEC §10/§12 decisions and what natively draws or drives the element. */
    fun native(el: NNElement, screen: NNScreen): Map<String, Any?> {
        val o = LinkedHashMap<String, Any?>()
        for ((key, value) in el.props) if (key.startsWith("data-native-")) o[key] = value.string
        el.props["data-nn-tab-look"]?.string?.let { o["look"] = it }
        el.props["data-nn-tab-minimize"]?.string?.let { o["minimize"] = it }
        el.style?.let { s ->
            if (s.material.kind != NNMaterial.Kind.NONE) o["material"] = s.material.summary
            (el.props["data-native-overlay"]?.string ?: s.native[NNPresentation.property])?.let { declared ->
                val regular = maxOf(screen.document.env.width, screen.document.windowWidth) >= NNSheets.REGULAR_WIDTH // the window's size class
                o["presentation"] = NNPresentation.Overlay.entries.associate { overlay ->
                    val d = NNPresentation.decide(declared, overlay, regular)
                    overlay.rawValue to "${d.presentation.rawValue} (${d.reason})"
                }
                o[if ("data-native-overlay" in el.props) "data-native-overlay" else "--native-presentation"] = declared
            }
            for ((k, v) in s.native) if (k != "--native-presentation" && el.parent?.style?.native?.get(k) != v) o[k] = v
        }
        el.island?.let { island ->
            o["clientComponent"] = mapOf("module" to (island.client.modulePath ?: island.client.id), "export" to island.client.exportName,
                "kind" to if (el.tag == "nn-override") "native override (Kotlin view)" else "React (native views)")
        }
        if (el.id > 0) el.closest { it.tag == "nn-island" }?.island?.let { o["insideClientComponent"] = it.client.modulePath ?: it.client.id }
        val list = el.virtual
        if (list != null) o["virtualList"] = mapOf("rows" to list.rowCount, "built" to list.builtCount, "reason" to list.reason)
        else if (el.style != null && el.listRows.size >= 2) { // `--native-virtual-list: off`: every row built
            val d = screen.document
            val choice = NNVirtualList.policy(el, d.styles, el.style?.native?.get(NNVirtualList.PROPERTY)?.lowercase()) { NNVirtualList.declared(el.listRows[0].rowElement, d.styles, d.env) }
            if (choice is NNVirtualList.Choice.Off) o["virtualList"] = mapOf("rows" to el.listRows.size, "kept" to choice.why)
        }
        el.listParent?.virtual?.position(el)?.let { o["virtualRow"] = mapOf("index" to it.index, "of" to it.count) }
        el.box?.table?.let { o["table"] = table(el, it) }
        el.web?.let { web ->
            val reasons = NNJSON.asObject(NNJSON.asObject(screen.bundle.manifest["web"])?.get("modules"))
            o["webIsland"] = web.automationInfo(reasons?.get(web.module) as? String ?: "")
        }
        el.control?.let { c ->
            o["control"] = mapOf(controlKind(c.kind) to if (c.kind == NNControl.CHECK || c.kind == NNControl.RADIO) (if (c.checked) "checked" else "unchecked") else c.value)
        }
        val box = el.box
        o["box"] = when {
            box != null -> boxKind(box.kind) + if ((el.style?.get(NNProp.borderTopLeftRadius)?.number ?: 0.0) > 0) ", rounded" else ""
            el.style?.get(NNProp.display)?.keyword == "contents" -> "none (display: contents)"
            el.style?.get(NNProp.display)?.keyword == "none" -> "none (display: none)"
            else -> "inline (part of its block's text)"
        }
        return o
    }

    /** A native table's layout, border model and column widths, and where those came from (iOS NNTable.inspection). */
    fun table(el: NNElement, t: NNTable): Map<String, Any?> {
        val fixed = el.style?.get(NNProp.tableLayout)?.keyword == "fixed" && el.style?.get(NNProp.width)?.keyword != "auto" // NNTable.begin's
        return linkedMapOf("layout" to if (fixed) "fixed" else "auto",
        "borders" to if (t.collapse) "collapse" else "separate", "columns" to t.widths.map { Math.round(it * 10.0) / 10.0 },
        "columnsFrom" to when {
            fixed -> "first row"
            t.sections.any { it.list != null } -> "rows laid out + first ${NNTable.SAMPLE} virtual rows (kept)"
            else -> "all rows"
        })
    }

    private fun boxKind(k: dev.nextnative.dom.NNBox.Kind): String = when (k) {
        dev.nextnative.dom.NNBox.Kind.TABLE_PART -> "tablePart"
        dev.nextnative.dom.NNBox.Kind.CONTROL, dev.nextnative.dom.NNBox.Kind.WEB -> "hosted"
        else -> k.name.lowercase()
    }

    private fun controlKind(k: Int): String = when (k) {
        NNControl.TEXT -> "text"; NNControl.AREA -> "textarea"; NNControl.CHECK -> "checkbox"; NNControl.RADIO -> "radio"
        NNControl.BUTTON -> "button"; NNControl.SELECT -> "select"; NNControl.RANGE -> "range"; NNControl.PROGRESS -> "progress"
        NNControl.METER -> "meter"; NNControl.DATE -> "date"; NNControl.FILE -> "file"; NNControl.COLOR -> "color"; else -> "control"
    }

    /** Attributes as DevTools shows them: `class`, `style` as CSS text, event handlers (`onClick`), the islands' module. */
    fun attributes(el: NNElement): List<String> {
        val out = ArrayList<String>()
        for ((k, v) in el.props.entries.sortedBy { it.key }) {
            if (k == "children" || k.startsWith("$")) continue
            val name = when (k) { "className" -> "class"; "htmlFor" -> "for"; else -> k }
            when {
                v is NNValue.Str -> { out.add(name); out.add(v.value) }
                v is NNValue.Number -> { out.add(name); out.add(number(v.value, plain = true)) }
                v is NNValue.Bool && v.value -> { out.add(name); out.add("") }
                v is NNValue.Obj && k == "style" -> { out.add("style"); out.add(v.members.entries.sortedBy { it.key }.joinToString("; ") { "${cssProperty(it.key)}: ${text(it.value)}" }) }
                v is NNValue.Bool || v === NNValue.Null || v === NNValue.Undefined -> {}
                else -> { out.add(name); out.add(text(v)) }
            }
        }
        for (event in el.props["\$events"]?.array?.mapNotNull { it.string } ?: emptyList()) { out.add(event); out.add("") }
        el.island?.let { out.addAll(listOf("module", (it.client.modulePath ?: it.client.id).replace("[project]/", ""), "export", it.client.exportName)) }
        return out
    }

    private fun cssProperty(key: String): String = if (key.startsWith("--")) key else kebab(key)

    private fun text(v: NNValue): String = when (v) {
        is NNValue.Str -> v.value
        is NNValue.Number -> number(v.value, plain = true)
        is NNValue.Bool -> if (v.value) "true" else "false"
        is NNValue.Arr -> v.items.joinToString(" ") { text(it) }
        is NNValue.Obj -> "{" + v.members.keys.sorted().joinToString(", ") + "}"
        is NNValue.Nodes -> "<elements>"
        is NNValue.Tagged -> "${v.type}(${v.value})"
        else -> ""
    }

    fun describe(el: NNElement): String = "<" + el.tag + words(el.className).take(3).joinToString("") { ".$it" } + ">"

    /** Whitespace-separated words (Swift's Character.isWhitespace: no-break spaces too). */
    private fun words(s: String): List<String> {
        val out = ArrayList<String>()
        var start = -1
        for (i in s.indices) {
            if (s[i].isWhitespace()) { if (start >= 0) { out.add(s.substring(start, i)); start = -1 } }
            else if (start < 0) start = i
        }
        if (start >= 0) out.add(s.substring(start))
        return out
    }

    // MARK: source (SPEC §13.3: dev/NNInspectorSource)

    /** What the server rendered of `el`: itself, or for an island's element (a JS id) the island element. */
    private fun serverElement(el: NNElement): NNElement =
        if (el.id > 0) el.closest { it.tag == "nn-island" || it.tag == "nn-override" } ?: el else el

    /** The `$nnDebug` (`{r, o, s}`: React's debug slots, flight/FlightDebugSlots) of `server` or its nearest ancestor. */
    private fun debugInfo(server: NNElement): Pair<NNElement, Map<String, String>>? {
        var e: NNElement? = server
        while (e != null) {
            // (an island element's are in its island's props: iOS moves them onto the element, Android's renderer keeps
            // them there so release code stays as it is)
            (e.props["\$nnDebug"] ?: e.island?.props?.get("\$nnDebug"))?.obj?.let { o ->
                return e!! to o.mapNotNull { (k, v) -> v.string?.let { k to it } }.toMap()
            }
            e = e.parent
        }
        return null
    }

    /** nn-core: maps the server frames `source(el)` shows with next dev (`POST /__nextjs_original-stack-frames`, off
     *  nn-core, cached), then `then` on nn-core. */
    fun withSource(el: NNElement, then: () -> Unit) {
        val server = NNDevClient.shared?.config?.server ?: return then()
        val todo = debugInfo(serverElement(el))?.let { NNInspectorSource.unmapped(it.second) } ?: emptyList()
        if (todo.isEmpty()) return then()
        Thread({
            try {
                val c = java.net.URL(server.trimEnd('/') + dev.nextnative.nav.NNBasePath.path + "/__nextjs_original-stack-frames").openConnection() as java.net.HttpURLConnection
                c.requestMethod = "POST"
                c.connectTimeout = 10_000
                c.readTimeout = 10_000
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.outputStream.use { it.write(NNInspectorSource.requestBody(todo).toByteArray()) }
                if (c.responseCode == 200) NNInspectorSource.record(todo, c.inputStream.use { it.readBytes() })
                c.disconnect()
            } catch (e: Exception) {}
            NNCore.post(then)
        }, "nn-inspector-source").apply { isDaemon = true }.start()
    }

    /** The element's JSX and its owners: client components from the islands runtime (runtime/dev/inspect.js), server
     *  components from React's debug channel (frames mapped by `withSource`). */
    fun source(el: NNElement): Map<String, Any?> {
        val result = NNInspectorSource.Result()
        if (el.id > 0) {
            val record = (NNIslands.callJS("__nnInspectNode", el.id.toDouble()) as? String)?.let { NNJSON.asObject(NNJSON.parse(it)) }
            result.element = NNInspectorSource.Location.from(record?.get("source"))
            for (owner in NNJSON.asObjectList(record?.get("owners")) ?: emptyList()) {
                result.owners.add(NNInspectorSource.Owner(owner["name"] as? String ?: "Anonymous", "Client", owner["file"] as? String,
                    rendered = NNInspectorSource.Location.from(owner["rendered"])))
            }
            if (result.element == null && result.owners.isEmpty()) result.notes.add("no React debug info for this element")
        }
        val server = serverElement(el)
        val info = debugInfo(server)
        if (info == null) {
            if (el.id < 0) result.notes.add("no server debug info: the payload came from the cache or a release bundle")
            return result.json
        }
        val (holder, debug) = info
        if (holder !== server) result.from = describe(holder)
        NNInspectorSource.server(result, debug, island = server !== el, devServer = NNDevClient.shared != null)
        return result.json
    }

    // MARK: DOM for DevTools

    /** `{nodeId, tag, attributes, text?, childCount, children?}` with children `depth` levels deep (-1: all). */
    fun domNode(el: NNElement, depth: Int): Map<String, Any?> {
        if (el.isText) return mapOf("nodeId" to nodeId(el), "tag" to "#text", "text" to (el.text ?: ""))
        val o = LinkedHashMap<String, Any?>()
        o["nodeId"] = nodeId(el)
        o["tag"] = el.tag
        val attrs = ArrayList(attributes(el))
        el.virtual?.let { attrs.addAll(listOf("nn-virtual", "${it.builtCount} of ${it.rowCount} rows built")) }
        el.style?.let { s -> if (s.material.kind != NNMaterial.Kind.NONE) attrs.addAll(listOf("nn-material", s.material.summary)) }
        if (attrs.isNotEmpty()) o["attributes"] = attrs
        val children = domChildren(el)
        o["childCount"] = children.size
        if (depth != 0) o["children"] = children.map { domNode(it, depth - 1) }
        return o
    }

    /** Children DevTools shows: whitespace-only text dropped, as Chrome does. */
    fun domChildren(el: NNElement): List<NNElement> = el.children.filter { !it.isText || !(it.text ?: "").all { c -> c.isWhitespace() } }

    fun document(screen: NNScreen, depth: Int): Map<String, Any?> {
        val o = linkedMapOf<String, Any?>("nodeId" to 1, "tag" to "#document", "route" to screen.route)
        val root = screen.document.root
        o["childCount"] = if (root != null) 1 else 0
        if (root != null && depth != 0) o["children"] = listOf(domNode(root, depth - 1))
        return o
    }

    /** Ancestors of `el` from `html` down to its parent, each with its children. */
    fun path(el: NNElement): List<Map<String, Any?>> {
        val chain = ArrayList<NNElement>()
        var p = el.parent
        while (p != null) { chain.add(0, p); p = p.parent }
        return chain.map { domNode(it, 1) }
    }

    // MARK: box model

    /** Window CSS px rects (x, y, w, h) from the outside in; edges top, right, bottom, left. */
    class BoxModel(val margin: DoubleArray, val border: DoubleArray, val padding: DoubleArray, val content: DoubleArray,
                   val margins: DoubleArray, val borders: DoubleArray, val paddings: DoubleArray) {
        val json: Map<String, Any?>
            get() {
                fun r(a: DoubleArray) = a.map { Math.round(it * 10) / 10.0 }
                return linkedMapOf("margin" to r(margin), "border" to r(border), "padding" to r(padding), "content" to r(content),
                    "margins" to r(margins), "borders" to r(borders), "paddings" to r(paddings))
            }
    }

    /** The border box as getBoundingClientRect has it (NNFormsBridge.geometry: transforms, scroll offsets, sticky
     *  shifts; an inline element's line pieces), moved into the window: `ox`, `oy` is the viewport's origin there (the
     *  page's and the fixed layer's alike); Yoga's margins, borders and paddings around and inside it. */
    fun boxModel(el: NNElement, document: NNDocument, ox: Double, oy: Double): BoxModel? {
        if (el.isText) return null
        val g = NNFormsBridge.geometry(el, document)
        if (g["connected"] != true || document.hasNoBox(el)) return null
        val border = doubleArrayOf((g["x"] as Double) + ox, (g["y"] as Double) + oy, g["width"] as Double, g["height"] as Double)
        val box = el.box
        var m = DoubleArray(4); var b = DoubleArray(4); var p = DoubleArray(4)
        if (box != null && !box.isReleased) {
            val l = box.readLayout() // left, top, width, height, margin ×4, padding ×4, border ×4 (left, top, right, bottom)
            fun edges(i: Int) = doubleArrayOf(l[i + 1].toDouble(), l[i + 2].toDouble(), l[i + 3].toDouble(), l[i].toDouble())
            m = edges(4); p = edges(8); b = edges(12)
        }
        fun inset(r: DoubleArray, e: DoubleArray) = doubleArrayOf(r[0] + e[3], r[1] + e[0], maxOf(0.0, r[2] - e[1] - e[3]), maxOf(0.0, r[3] - e[0] - e[2]))
        val padding = inset(border, b)
        return BoxModel(inset(border, m.map { -it }.toDoubleArray()), border, padding, inset(padding, p), m, b, p)
    }

    // MARK: styles

    class Decl(val name: String, val value: String, var overridden: Boolean = false) {
        val json: Map<String, Any?> get() = if (overridden) linkedMapOf("name" to name, "value" to value, "overridden" to true) else linkedMapOf("name" to name, "value" to value)
    }

    class Rule(var selector: String, var origin: String = "regular", var condition: String = "", var order: Long = Long.MAX_VALUE) {
        var at: List<String> = emptyList()
        var location: String? = null
        var matched = true
        var why: String? = null
        var decls: List<Decl> = emptyList()

        val json: Map<String, Any?>
            get() {
                val o = linkedMapOf<String, Any?>("selector" to selector, "origin" to origin, "matched" to matched, "declarations" to decls.map { it.json })
                if (at.isNotEmpty()) o["at"] = at
                location?.let { o["location"] = it }
                if (condition.isNotEmpty()) o["condition"] = condition
                why?.let { o["why"] = it }
                if (order != Long.MAX_VALUE) o["order"] = order
                return o
            }
    }

    /** The companion's `styles-debug.json`: cascade order → selector, at-rules, `<sheet>:<line>:<column>`. */
    class Debug(val rules: Map<Long, Triple<String, List<String>, String>>)

    private var debugCache: Pair<NNStyleTable, Debug?>? = null

    /** The side table for the document's style table (fetched once per table, off nn-core), then `then` on nn-core. */
    fun withDebug(document: NNDocument, route: String, reply: (Boolean, Any?) -> Unit, then: (Debug?) -> Unit) {
        val table = document.styles
        debugCache?.let { if (it.first === table) return then(it.second) }
        val dev = NNDevClient.shared ?: return then(null)
        Thread({
            val debug = try {
                val o = NNJSON.asObject(NNJSON.parse(dev.companionData("styles-debug.json?route=" + URLEncoder.encode(route, "UTF-8"))))
                val rules = HashMap<Long, Triple<String, List<String>, String>>()
                for ((k, v) in NNJSON.asObject(o?.get("rules")) ?: emptyMap()) {
                    val a = NNJSON.asList(v) ?: continue
                    val order = k.toLongOrNull() ?: continue
                    if (a.size < 3) continue
                    rules[order] = Triple(a[0] as? String ?: "", NNJSON.asStringList(a[1]) ?: emptyList(), a[2] as? String ?: "")
                }
                if (o?.get("rules") == null) null else Debug(rules)
            } catch (e: Exception) { null }
            NNCore.post {
                debugCache = table to debug
                try { then(debug) } catch (e: NNAutomation.Failure) { reply(false, e.message) } catch (e: Throwable) { reply(false, e.toString()) }
            }
        }, "nn-inspector-debug").apply { isDaemon = true }.start()
    }

    /** The element's rules, highest precedence first; rules that do not apply now are included (`matched: false`). */
    fun rules(el: NNElement, document: NNDocument, debug: Debug?): List<Rule> {
        if (el.isText) return emptyList()
        val table = document.styles
        val env = document.env
        val state = el.styleState
        val sources = ArrayList<Pair<NNStyleTable.Key, String>>()
        sources.add(NNStyleTable.Key.Tag("*") to "*")
        sources.add(NNStyleTable.Key.Tag(el.tag) to el.tag)
        if (el.tag == "html") sources.add(NNStyleTable.Key.Tag(":root") to ":root")
        for (c in NNStyleTable.classNames(el.className)) sources.add(NNStyleTable.Key.Class(c) to "." + cssEscape(c))
        for (c in NNStyleTable.classNames(el.styleParentElement?.className ?: "")) sources.add(NNStyleTable.Key.Children(c) to "." + cssEscape(c) + " > *")
        for (c in el.ancestorClasses) sources.add(NNStyleTable.Key.Descendants(c) to "." + cssEscape(c) + " *")
        // `::placeholder` rules style a text field's placeholder (Chrome lists them apart, for fields only)
        val field = el.tag == "input" || el.tag == "textarea"
        val selectors = IdentityHashMap<NNStyleEntry, String>()
        val found = ArrayList<NNStyleEntry>()
        for ((key, selector) in sources) for (e in table.entries(key)) {
            if (!field && NNSwift.split(e.condition.key, '+').contains("placeholder")) continue
            if (selectors.put(e, selector) == null) found.add(e)
        }
        // the resolver's order (route-scoped sheets: the loaded ones only, in their insertion order), else cascade order
        val ordered = el.rules?.entries?.filter { selectors.containsKey(it) } ?: found.sortedBy { it.order }

        val containers: NNContainers? = el.parent?.childContainers
        val rules = ArrayList<Rule>()
        for (e in ordered) {
            val rule = Rule(selectors[e]!!, condition = e.condition.key, order = e.order)
            val d = debug?.rules?.get(e.order)
            if (d != null) {
                if (d.first.isNotEmpty()) rule.selector = d.first
                rule.at = d.second
                rule.location = d.third
                if (d.third.startsWith("ua.css")) rule.origin = "user-agent"
            } else {
                rule.selector += pseudoClasses(e.condition.key)
                rule.at = mediaQueries(e.condition.key)
                if (e.selector != null) rule.selector += " (+ structural selector)"
            }
            val keys = NNSwift.split(e.condition.key, '+')
            val failing = keys.zip(e.condition.atoms).filter { !it.second.matches(env, state, containers) }
            val sel = e.selector
            if (sel != null && !sel.matches(el)) { rule.matched = false; rule.why = "selector does not match" }
            if (failing.isNotEmpty()) {
                rule.matched = false
                var why = failing.joinToString(", ") { "${it.first}: ${reason(it.second, env, containers)}" }
                // a rule whose var()s resolve differently per color scheme is two entries (styles.md: the converter splits it)
                if (debug != null && rule.at.none { it.contains("prefers-color-scheme") } && failing.all { it.second is NNCondAtom.Scheme }) {
                    why += " (the ${failing[0].first}-mode values of the rule's var()s)"
                }
                rule.why = why
            }
            rule.decls = e.decls.map { Decl(cssName(it.prop), cssValue(it.value, it.prop)) } +
                e.vars.map { Decl(it.name, it.value) } + e.native.map { Decl(it.name, it.value) }
            rules.add(rule)
        }
        if (el.inlineDecls.isNotEmpty() || el.inlineNative.isNotEmpty()) {
            val inline = Rule("element.style", origin = "inline")
            inline.decls = el.inlineDecls.map { Decl(cssName(it.prop), cssValue(it.value, it.prop)) } +
                el.inlineNative.entries.sortedBy { it.key }.map { Decl(it.key, it.value) }
            rules.add(inline)
        }
        // struck through: a later applying rule (or a later declaration of the same rule) sets the property
        val seen = HashSet<String>()
        for (r in rules.indices.reversed()) {
            if (!rules[r].matched) continue
            for (d in rules[r].decls.indices.reversed()) rules[r].decls[d].overridden = !seen.add(rules[r].decls[d].name)
        }
        for (r in rules) r.decls = collapse(r.decls)
        return rules.reversed()
    }

    /** Chrome's "Inherited from …": the applying rules of each ancestor that set inherited properties (only those). */
    fun inherited(el: NNElement, document: NNDocument, debug: Debug?): List<Pair<NNElement, List<Rule>>> {
        val inheritedFlags = document.styles.inherited
        val names = NNProp.allCases.filter { inheritedFlags[it.ordinal] }.map { cssName(it) }.toHashSet()
        val out = ArrayList<Pair<NNElement, List<Rule>>>()
        var a = el.parent
        while (a != null) {
            val cur = a
            a = cur.parent
            if (NNElement.WRAPPER_TAGS.contains(cur.tag)) continue
            val rules = rules(cur, document, debug).mapNotNull { r ->
                if (!r.matched) return@mapNotNull null
                r.decls = r.decls.filter { names.contains(it.name) || it.name.startsWith("--") }
                if (r.decls.isEmpty()) null else r
            }
            if (rules.isNotEmpty()) out.add(cur to rules)
        }
        return out
    }

    /** Every computed value as CSS text (`color: #0a0a0a`), in property order, then the `--native-*` values. */
    fun computed(el: NNElement): List<Pair<String, String>> {
        val style = el.cascadeStyle ?: return emptyList() // (the cascade's: dom/NNAutoRatio)
        val out = NNProp.allCases.filter { it != NNProp.colorFilter }.map { cssName(it) to cssValue(style[it], it) }.toMutableList()
        for ((k, v) in style.native.entries.sortedBy { it.key }) out.add(k to v)
        return out
    }

    val initialValues: Map<String, String> by lazy {
        NNProp.allCases.filter { it != NNProp.colorFilter }.associate { cssName(it) to cssValue(NNProp.initial[it.ordinal], it) }
    }

    // MARK: CSS text

    fun cssName(p: NNProp): String = when (p.name) {
        "numberOfLines" -> "-webkit-line-clamp"
        "borderSpacingX" -> "border-spacing (x)"
        "borderSpacingY" -> "border-spacing (y)"
        else -> kebab(p.name)
    }

    /** `backgroundColor` → `background-color` */
    fun kebab(s: String): String {
        val b = StringBuilder()
        for (c in s) if (c.isUpperCase()) b.append('-').append(c.lowercaseChar()) else b.append(c)
        return b.toString()
    }

    private val unitless = setOf("opacity", "flexGrow", "flexShrink", "zIndex", "order", "fontWeight", "aspectRatio", "numberOfLines",
        "animationIterationCount", "gridColumnStart", "gridColumnEnd", "gridRowStart", "gridRowEnd")
    private val seconds = setOf("transitionDuration", "transitionDelay", "animationDuration", "animationDelay")

    fun cssValue(v: NNStyleValue, p: NNProp?): String {
        // the table keeps transitioned properties camelCased and easings as their four control points
        if (p == NNProp.transitionProperty) return cssValue(v, null).split(",").joinToString(", ") { kebab(it.trim()) }
        if ((p == NNProp.transitionTimingFunction || p == NNProp.animationTimingFunction) && v is NNStyleValue.Lst) {
            val points = v.items.mapNotNull { it.number }
            if (points.size == 4 && points.size == v.items.size) return "cubic-bezier(${points.joinToString(", ") { number(it) }})"
            return v.items.joinToString(", ") { cssValue(it, p) }
        }
        return when (v) {
            is NNStyleValue.Num -> when {
                p != null && p.name in seconds -> number(v.value) + "s"
                p != null && p.name in unitless -> number(v.value)
                v.value == 0.0 && p != NNProp.lineHeight -> "0"
                else -> number(v.value) + "px"
            }
            is NNStyleValue.Percent -> number(v.value) + "%"
            is NNStyleValue.Em -> number(v.value) + "em"
            is NNStyleValue.Rem -> number(v.value) + "rem"
            is NNStyleValue.Viewport -> number(v.value) + if (v.height) "vh" else "vw"
            is NNStyleValue.Multiplier -> number(v.value)
            is NNStyleValue.Color -> color(v.value)
            is NNStyleValue.Keyword -> v.value
            is NNStyleValue.Lst -> if (v.items.isEmpty()) "none" else v.items.joinToString(if (p == NNProp.transformOrigin || p == NNProp.fontFamily || p == NNProp.aspectRatio) " " else ", ") { cssValue(it, p) } // (`auto 1.778`: NNAutoRatio)
            is NNStyleValue.Obj -> "{" + v.members.entries.sortedBy { it.key }.joinToString("; ") { "${it.key}: ${cssValue(it.value, null)}" } + "}"
            is NNStyleValue.Template -> v.text
        }
    }

    fun color(c: NNColor): String {
        if (c.displayP3) return "color(display-p3 ${number(c.r)} ${number(c.g)} ${number(c.b)}" + (if (c.a < 1) " / ${number(c.a)})" else ")")
        fun byte(v: Double) = round(v * 255).toInt()
        if (c.a >= 1) return "#%02x%02x%02x".format(byte(c.r), byte(c.g), byte(c.b))
        return "rgb(${byte(c.r)} ${byte(c.g)} ${byte(c.b)} / ${number(c.a)})"
    }

    /** Swift's `rounded()`: half away from zero. */
    private fun round(v: Double): Double = if (v < 0) -Math.floor(-v + 0.5) else Math.floor(v + 0.5)

    /** As iOS writes numbers: integers plain, else `%g` of the value rounded to 3 decimals (`plain`: Swift's `String(n)`). */
    private fun number(n: Double, plain: Boolean = false): String {
        if (n == round(n) && Math.abs(n) < 1e15) return round(n).toLong().toString()
        if (plain) return NNSwift.description(n)
        val r = round(n * 1000) / 1000
        if (r == 0.0) return "0"
        return BigDecimal(r).round(MathContext(6)).stripTrailingZeros().toPlainString()
    }

    /** Four equal sides of a shorthand (as Tailwind writes `p-4`) become the shorthand again. */
    private val shorthands = listOf(
        "margin" to listOf("margin-top", "margin-right", "margin-bottom", "margin-left"),
        "padding" to listOf("padding-top", "padding-right", "padding-bottom", "padding-left"),
        "border-width" to listOf("border-top-width", "border-right-width", "border-bottom-width", "border-left-width"),
        "border-color" to listOf("border-top-color", "border-right-color", "border-bottom-color", "border-left-color"),
        "border-radius" to listOf("border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius"),
        "gap" to listOf("row-gap", "column-gap"),
        "overflow" to listOf("overflow-x", "overflow-y"),
    )

    private fun collapse(decls: List<Decl>): List<Decl> {
        val out = ArrayList<Decl>()
        var i = 0
        outer@ while (i < decls.size) {
            for ((name, longhands) in shorthands) {
                if (decls[i].name != longhands[0] || i + longhands.size > decls.size) continue
                val run = decls.subList(i, i + longhands.size)
                if (run.map { it.name } == longhands && run.map { it.value }.toSet().size == 1 && run.map { it.overridden }.toSet().size == 1) {
                    out.add(Decl(name, decls[i].value, decls[i].overridden))
                    i += longhands.size
                    continue@outer
                }
            }
            out.add(decls[i])
            i++
        }
        return out
    }

    // MARK: conditions

    /** A class name as a CSS selector (`sm:flex` → `sm\:flex`). */
    fun cssEscape(s: String): String {
        val b = StringBuilder()
        for (c in s) { if (c.isLetterOrDigit() || c == '-' || c == '_') b.append(c) else b.append('\\').append(c) }
        return b.toString()
    }

    private fun pseudoClasses(key: String): String = NNSwift.split(key, '+').mapNotNull { atom ->
        when (atom) {
            "placeholder" -> "::placeholder"
            "marker" -> "::marker"
            "hover", "active", "focus", "focus-visible", "focus-within", "disabled", "checked" -> ":$atom"
            else -> null
        }
    }.joinToString("")

    private fun mediaQueries(key: String): List<String> = NNSwift.split(key, '+').mapNotNull { atom ->
        when (atom) {
            "dark", "light" -> "@media (prefers-color-scheme: $atom)"
            "os-dark", "os-light" -> "@media (prefers-color-scheme: ${atom.drop(3)})"
            "can-hover" -> "@media (hover: hover)"
            "no-hover" -> "@media (hover: none)"
            "reduce-motion" -> "@media (prefers-reduced-motion: reduce)"
            "motion-ok" -> "@media (prefers-reduced-motion: no-preference)"
            "contrast-more" -> "@media (prefers-contrast: more)"
            "contrast-normal" -> "@media (prefers-contrast: no-preference)"
            "reduce-transparency" -> "@media (prefers-reduced-transparency: reduce)"
            "portrait", "landscape" -> "@media (orientation: $atom)"
            else -> query(atom)
        }
    }

    private fun query(atom: String): String? {
        val ops = "<>="
        if (atom.startsWith("@")) { // container queries: `@w>=384`, `@card:h<480`
            val body = atom.substring(1)
            val colon = body.indexOf(':')
            val name = if (colon >= 0) body.substring(0, colon) + " " else ""
            val rest = if (colon >= 0) body.substring(colon + 1) else body
            val first = rest.firstOrNull() ?: return null
            val op = rest.drop(1).takeWhile { it in ops }
            return "@container $name(${if (first == 'w') "width" else "height"} $op ${rest.drop(op.length + 1)}px)"
        }
        val first = atom.firstOrNull()
        if ((first != 'w' && first != 'h') || atom.length <= 2) return null
        val rest = atom.substring(1)
        val op = rest.takeWhile { it in ops }
        return "@media (${if (first == 'w') "width" else "height"} $op ${rest.drop(op.length)}px)"
    }

    private fun reason(atom: NNCondAtom, env: NNStyleEnv, containers: NNContainers?): String = when (atom) {
        is NNCondAtom.Container -> {
            val c = containers?.container(atom.name, atom.height)
            if (c == null) atom.name?.let { "no container named $it" } ?: if (atom.height) "no size container" else "no query container"
            else (if (atom.height) c.height else c.width)?.let { "container ${number(it)} ${if (atom.height) "tall" else "wide"}" } ?: "container not laid out yet"
        }
        is NNCondAtom.Anchored -> containers?.anchoredContainer(atom.name)?.let { "position option ${it.anchored ?: "none"}" }
            ?: atom.name?.let { "no anchored container named $it" } ?: "no anchored container"
        is NNCondAtom.Scheme -> if (env.dark) "dark mode" else "light mode"
        is NNCondAtom.OsScheme -> if (env.osDark) "the system in dark mode" else "the system in light mode"
        is NNCondAtom.Width -> "viewport ${number(env.width)} wide"
        is NNCondAtom.Height -> "viewport ${number(env.height)} tall"
        is NNCondAtom.Landscape -> if (env.width > env.height) "landscape" else "portrait"
        is NNCondAtom.CanHover -> if (env.canHover) "can hover" else "touch screen"
        is NNCondAtom.ReduceMotion -> if (env.reduceMotion) "Reduce Motion on" else "Reduce Motion off"
        is NNCondAtom.ContrastMore -> if (env.contrastMore) "Increase Contrast on" else "Increase Contrast off"
        is NNCondAtom.ReduceTransparency -> if (env.reduceTransparency) "Reduce Transparency on" else "Reduce Transparency off"
        is NNCondAtom.State, is NNCondAtom.NotState -> "element state"
        is NNCondAtom.Pseudo -> if (atom.state == dev.nextnative.style.NNElementState.before) "::before" else "::after"
        is NNCondAtom.Device -> "device ${env.deviceKind}"
        is NNCondAtom.Platform -> if (env.platform.isEmpty()) "not in the app" else "platform ${env.platform}"
        is NNCondAtom.Glass -> if (env.glassDrawn) "Liquid Glass drawn" else if (env.liquidGlass) "no Liquid Glass (Reduce Transparency)" else "no Liquid Glass"
        NNCondAtom.Starting -> "only its starting style (@starting-style)" // the Swift twin's (NNInspectorStyles.swift)
        NNCondAtom.Never -> "not supported natively"
    }
}

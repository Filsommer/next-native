// The native half of forms.js and actions.js (the port of ios/Runtime/Forms/NNFormsBridge.swift), reached through
// `__nn` of the islands engine (NNIslands.nn):
//   __nn.formOp(op, viewId, argJSON) -> resultJSON     DOM-like access to form controls rendered by islands (and
//                                                      "slot": the server children a web island is given)
//   __nn.callServer(callId, requestJSON)              Server Actions; settled with __nnServerDone(callId, ok, json)
// and `__nnSubmitForm`, through which a submitted island form gives its function action to React. nn-core only (JS runs
// there, and so does the control state these read).

package dev.nextnative.forms

import dev.nextnative.style.NNStyleTable
import dev.nextnative.dom.NNBox
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.boxOwner
import dev.nextnative.dom.layoutParent
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNHTMLSerializer
import dev.nextnative.js.NNIslands
import dev.nextnative.js.NNJSONWriter
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNTransform
import dev.nextnative.style.NNProp
import kotlin.math.max
import kotlin.math.min
import dev.nextnative.dom.NNPageBands
import dev.nextnative.dom.NNScrollMath

object NNFormsBridge {
    // Keep lookups by HTML ID for a server row that scrolling can destroy and recreate with a new number.
    internal fun hasStableNode(el: NNElement): Boolean =
        el.parent?.closest { it.virtual?.buildsChildren == true } == null

    /** Lets React run the form's (or its submitter's) function action; false when it has none. */
    fun submitToJS(form: NNElement, submitter: NNElement?, entries: List<NNFormEntry>): Boolean {
        val json = NNJSONWriter.write(entries.map { it.json })
        val r = NNIslands.callJS("__nnSubmitForm", form.id.toDouble(), (submitter?.id ?: 0).toDouble(), json)
        return (r as? Double) == 1.0
    }

    /** The elements under [root] in document order, through the native wrappers (NNElement.WRAPPER_TAGS), as [id, tag,
     *  parent's index (-1: none), scalar props]: what JS matches a selector against (formOp "query", web/document.js
     *  pageQuery). [need]: what the selector's subject asks of an element (web/document.js queryNeed: per selector of the
     *  list a tag, attribute names, classes): only the elements that have all of one are listed, with their ancestors
     *  (the combinators JS matches go up only), instead of the whole page at every query (edge-signed-in-load).
     *  iOS: NNFormsBridge.swift queryRows (lockstep). */
    fun queryRows(root: NNElement, need: List<Map<*, *>>? = null, target: NNElement? = null): List<List<Any>> {
        val rows = ArrayList<List<Any>>()
        // Decode the selector once. A subject with no constraints requires the whole page.
        class Subject(val tag: String?, val attrs: List<String>, val classes: List<String>)
        fun names(value: Any?) = (value as? List<*>).orEmpty().map { it as? String ?: "" }
        val subjects = need.orEmpty().map { Subject(it["t"] as? String, names(it["a"]), names(it["c"])) }
        val all = subjects.isEmpty() || subjects.any { it.tag == null && it.attrs.isEmpty() && it.classes.isEmpty() }
        fun admits(el: NNElement): Boolean = all || subjects.any { n ->
            if (n.tag != null && n.tag != el.tag) return@any false
            if (n.attrs.any { el.props[it] == null }) return@any false
            if (n.classes.isEmpty()) return@any true
            val names = ((el.props["className"] ?: el.props["class"]) as? NNValue.Str)?.value ?: return@any false
            n.classes.all { names.contains(it) } // (a substring: never fewer than the class tokens JS matches)
        }
        fun emit(el: NNElement, up: Int): Int {
            val props = LinkedHashMap<String, Any>()
            for ((k, v) in el.props) when (v) { is NNValue.Str -> props[k] = v.value; is NNValue.Number -> props[k] = v.value; is NNValue.Bool -> props[k] = v.value; else -> {} }
            rows.add(listOf(el.id, el.tag, up, props))
            return rows.size - 1
        }
        // Read a held node and its ancestors only while attached to this document.
        if (target != null) {
            val chain = ArrayList<NNElement>()
            var el: NNElement? = target
            while (el != null) {
                if (el.tag !in NNElement.WRAPPER_TAGS) chain.add(el)
                if (el === root) {
                    var up = -1
                    for (i in chain.indices.reversed()) up = emit(chain[i], up)
                    return rows
                }
                el = el.parent
            }
            return emptyList()
        }
        // Reuse a slot per depth instead of allocating a pair and array per visited node.
        class Ancestor(var el: NNElement, var row: Int)
        val path = ArrayList<Ancestor>()
        var depth = 0
        fun walk(el: NNElement) {
            val listed = !NNElement.WRAPPER_TAGS.contains(el.tag)
            if (listed) {
                var row = -1
                if (admits(el)) {
                    // its ancestors not listed yet first, in order (above a listed one, all are)
                    var k = depth
                    while (k > 0 && path[k - 1].row < 0) k--
                    var up = if (k > 0) path[k - 1].row else -1
                    for (i in k until depth) { up = emit(path[i].el, up); path[i].row = up }
                    row = emit(el, up)
                }
                if (depth == path.size) path.add(Ancestor(el, row))
                else { path[depth].el = el; path[depth].row = row }
                depth++
            }
            for (c in el.children) if (!c.isText) walk(c)
            if (listed) depth--
        }
        walk(root)
        return rows
    }

    /** innerHTML / outerHTML of an island's element (`id`), a page element getElementById found (`domId`: the top page's
     *  first, as "elementById" finds it) or document-lite's <html> / <body> (`root`): `{"html": …}`; for <html>,
     *  `{"start": its start tag, "body": <body>'s outerHTML}` (web/document.js puts the head between them). iOS: NNFormsBridge.html. */
    private fun html(id: Int, arg: String): String {
        val args = (try { NNJSON.asObject(NNJSON.parse(arg)) } catch (e: Exception) { null }) ?: emptyMap()
        val outer = args["outer"] == true
        val domId = args["domId"] as? String
        val root = args["root"] as? String
        val found: Pair<NNElement, NNDocument> = when {
            id != 0 -> NNIslands.lookup(id)?.let { (e, d) -> (dev.nextnative.js.NNIslandScreen.lentChild(e) ?: e) to d } ?: return ""
            domId != null -> NNIslands.documentsTopFirst().firstNotNullOfOrNull { d -> d.scriptElement(domId)?.let { it to d } } ?: return ""
            root != null -> {
                val d = NNIslands.topDocument() ?: return ""
                val html = d.root ?: return ""
                val body = html.children.firstOrNull { it.tag == "body" }
                if (root == "html" && html.tag == "html") return NNJSONWriter.write(mapOf("start" to NNHTMLSerializer.startTag(html),
                    "body" to (body?.let { NNHTMLSerializer.outer(it, d.images) } ?: "<body></body>")))
                (body ?: html) to d
            }
            else -> return ""
        }
        val (el, document) = found
        return NNJSONWriter.write(mapOf("html" to if (outer) NNHTMLSerializer.outer(el, document.images) else NNHTMLSerializer.inner(el, document.images)))
    }

    /** An SVG element's getBBox: what it draws in its own user space; an outer `<svg>` (its own box): the union of its
     *  shapes, as Chrome's. iOS: NNFormsBridge.bbox (lockstep). */
    fun bbox(el: NNElement, document: NNDocument): android.graphics.RectF {
        val box = if (el.tag == "svg" && el.box != null) el.box?.takeIf { it.kind == NNBox.Kind.HOSTED } else svgBox(el)
        return box?.let { dev.nextnative.dom.NNInlineSVG.drawnBounds(document, it, el, own = true) } ?: android.graphics.RectF()
    }

    fun formOp(op: String, id: Int, arg: String): String {
        if (op == "slot") return NNIslands.serverTree(id) // a web island's server children (web-proxy.js)
        if (op == "motionDraws") return "rotate units" // motion's `$mv` beyond number maps (shims/motion.js nativeDraws; dom/NNDrag, NNMotionScroll)
        // a Server Action's request goes out / its call settled (actions.js): prefetch requests wait (nav/NNActionHold)
        if (op == "actionStarted") { dev.nextnative.app.NNPrefetch.actionStarted(); return "" }
        if (op == "actionSettled") { dev.nextnative.app.NNPrefetch.actionSettled(id == 1); return "" }
        if (op == "documentEvents") { // the document / window listeners' native events (dom-element.js syncDocumentEvents)
            NNIslands.documentEvents = ((try { NNJSON.parse(arg) } catch (e: Exception) { null }) as? List<*>)?.mapNotNull { it as? String }?.toSet() ?: emptySet()
            return ""
        }
        if (op == "activeElement") { // dom/NNFocus; a slot's lent child (a server trigger focus went back to): the slot
            val f = NNIslands.topDocument()?.focusedElement ?: return "0"
            return ((dev.nextnative.js.NNIslandScreen.slotShowing(f) ?: f).id).toString()
        }
        if (op == "elementById") { // document.getElementById of an element no island rendered (web/document.js): the top page's first
            if (id != 0) { // A held node reads its current HTML id without a selector walk.
                val document = NNIslands.topDocument() ?: return ""
                val el = document.element(id)?.takeIf { document.isConnected(it) } ?: return ""
                return NNJSONWriter.write(mapOf("htmlId" to ((el.props["id"] as? NNValue.Str)?.value ?: "")))
            }
            val htmlId = (try { NNJSON.parse(arg) } catch (e: Exception) { null }) as? String ?: return ""
            for (d in NNIslands.documentsTopFirst()) d.scriptElement(htmlId)?.let {
                return NNJSONWriter.write(mapOf("tag" to it.tag, "node" to it.id, "stable" to hasStableNode(it)))
            }
            return ""
        }
        if (op == "query") { // document.querySelector(All) by a selector other than #id (web/document.js pageQuery): the top page's elements
            val document = NNIslands.topDocument() ?: return "[]"
            val root = document.root ?: return "[]"
            if (id != 0) {
                val target = document.element(id) ?: return "[]"
                return NNJSONWriter.write(queryRows(root, target = target))
            }
            val need = if (arg.isEmpty()) null else ((try { NNJSON.parse(arg) } catch (e: Exception) { null }) as? Map<*, *>)?.get("any") as? List<*>
            return NNJSONWriter.write(queryRows(root, need?.filterIsInstance<Map<*, *>>()))
        }
        if (op == "topmost") { // document.getElementById of an id several islands rendered (web/document.js): the top page's first
            val ids = ((try { NNJSON.parse(arg) } catch (e: Exception) { null }) as? List<*>)?.mapNotNull { (it as? Number)?.toInt() } ?: emptyList()
            // in its tree (not parked: a segment navigation keeps the page it left in the same document, detached)
            for (d in NNIslands.documentsTopFirst()) ids.firstOrNull { id ->
                var e = d.element(id) ?: return@firstOrNull false
                while (true) e = e.parent ?: break
                e === d.root
            }?.let { return it.toString() }
            return "0"
        }
        if (id == 0 && (op == "scrollIntoView" || op == "rect")) { // a page element getElementById found (web/document.js), by its id
            val args = (try { NNJSON.asObject(NNJSON.parse(arg)) } catch (e: Exception) { null }) ?: emptyMap()
            val domId = args["domId"] as? String ?: return ""
            val (el, document) = NNIslands.documentsTopFirst().firstNotNullOfOrNull { d -> d.scriptElement(domId)?.let { it to d } } ?: return ""
            if (op == "rect") { document.flushForRead(); return NNJSONWriter.write(geometry(el, document)) }
            document.flushForRead(send = true) // (and the views it scrolls)
            scrollIntoView(el, document, args["block"] as? String ?: "start",
                when (args["behavior"]) { "smooth" -> true; "instant" -> false; else -> null }, args["inline"] as? String ?: "nearest")
            return ""
        }
        if (id == 0 && (op == "style" || op == "customProperty")) { // document-lite's <html> / <body> (web/computed-style.js): the top page's
            val args = (try { NNJSON.asObject(NNJSON.parse(arg)) } catch (e: Exception) { null }) ?: emptyMap()
            val domId = args["domId"] as? String
            val document: NNDocument
            val el: NNElement
            if (domId != null) { // a page element getElementById found (no island rendered it), as "elementById" finds it
                val (e, d) = NNIslands.documentsTopFirst().firstNotNullOfOrNull { d -> d.scriptElement(domId)?.let { it to d } } ?: return ""
                el = e; document = d
            } else {
                document = NNIslands.topDocument() ?: return ""
                val html = document.root ?: return ""
                el = if (args["root"] == "body") html.children.firstOrNull { it.tag == "body" } ?: html else html
            }
            document.flushForRead()
            if (op == "style") return NNJSONWriter.write(computedStyle(el))
            return NNJSONWriter.write(document.customProperty(el, args["name"] as? String ?: ""))
        }
        if (op == "head" || op == "setTitle") { // document.head / document.title (web/document.js): the top page's head
            val screen = NNIslands.topScreen() ?: return ""
            if (op == "setTitle") {
                val text = (try { NNJSON.parse(arg) } catch (e: Exception) { null }) as? String
                if (text != null) screen.head = dev.nextnative.model.NNHeadItem.settingTitle(text, screen.head)
            }
            return NNJSONWriter.write(dev.nextnative.model.NNHeadItem.json(screen.head))
        }
        if (op == "slotSegments") { // next/navigation's useSelectedLayoutSegments(slot) (shims/next-navigation.js): `id` is the island's screen
            val args = (try { NNJSON.asObject(NNJSON.parse(arg)) } catch (e: Exception) { null }) ?: emptyMap()
            return NNJSONWriter.write(NNIslands.slotSegments(id, (args["depth"] as? Double)?.toInt() ?: 0, args["slot"] as? String ?: ""))
        }
        if (op == "styleCascade" || op == "runtimeSheets") { // run-time stylesheets (web/document.js, web/sheets.js): the app's style table
            val styles = NNIslands.topDocument()?.styles ?: return ""
            if (op == "styleCascade") return styles.cascade?.let { NNJSONWriter.write(it) } ?: ""
            NNStyleTable.lastRuntimeSheets = arg
            if (styles.setRuntimeSheets(arg)) NNDocument.runtimeSheetsChanged(styles)
            return ""
        }
        if (op == "page" || op == "pageScrollTo") return NNIslands.topDocument()?.let { page(op, it, arg) } ?: "" // web/window.js
        if (op == "rects") return rects(arg) // IntersectionObserver's targets in one call (web/observers.js)
        if (op == "sizes") return sizes(arg) // ResizeObserver's targets in one call (web/observers.js)
        if (op == "measureText") return measureText(arg) // document-lite's measuring <span> (web/document.js measureElement)
        if (op == "elementAt") return elementAt(arg) // document.elementFromPoint (web/document.js)
        if (op == "html") return html(id, arg) // innerHTML / outerHTML read (forms.js, web/document.js; dom/NNHTMLSerializer)
        val (found, document) = NNIslands.lookup(id) ?: return ""
        if (op == "refreshed") { document.pullOwner = null; (document.delegate as? dev.nextnative.app.NNScreen)?.endPull(id); return "" } // next-native/refresh
        if (op == "motionDrag") { // useDragControls (shims/motion.js): start / stop / cancel the element's drag (dom/NNDrag)
            val o = (try { NNJSON.asObject(NNJSON.parse(arg)) } catch (e: Exception) { null })?.get("op") as? String ?: ""
            val box = found.box
            val yields = if (o == "yield") ++dev.nextnative.dom.NNDragTouches.yields else 0
            val drawn = if (o == "yield") dev.nextnative.dom.NNDragTouches.drawn(box?.view) else emptyMap() // (where it stops)
            android.os.Handler(android.os.Looper.getMainLooper()).post { dev.nextnative.dom.NNDragTouches.control(box?.view, o, yields) }
            return if (drawn.isEmpty()) "" else drawn.entries.joinToString(",", "{", "}") { "\"${it.key}\":${it.value}" }
        }
        // a ref to a JS `nn-slot` (asChild over server children) stands for the element it shows, as the clone is in a DOM
        val el = dev.nextnative.js.NNIslandScreen.lentChild(found) ?: found
        // These reads run on nn-core. A read may force layout, but never needs
        // a mounted View, control state, or an argument map.
        if (op == "style") {
            document.flushForRead()
            val prop = spacingArgs[arg]
            if (prop != null) return NNJSONWriter.write(el.style?.get(prop)?.number?.let { NNStyleTable.shortNumber(it) + "px" } ?: "")
            return NNJSONWriter.write(computedStyle(el))
        }
        // isConnected needs the committed tree even when layout is pending.
        if (op == "rect" && arg == "3") return """{"connected":${document.isConnected(el)}}"""
        if (op == "rect" && (arg == "1" || arg == "2")) {
            document.flushForRead()
            if (arg == "2") return NNJSONWriter.write(boxDimensions(el, document))
            return viewportJSON(el, document)
        }
        // As on iOS, a mounted select reads new options at sync. Plain text
        // value/caret access uses the control directly. Post the held mount before
        // commands that can focus, present UI or operate on a player on main.
        when (op) {
            "state", "set", "validationMessage" -> if (el.tag == "select") document.flushForRead()
            "rect", "bbox", "customProperty", "entries", "reset" -> document.flushForRead()
            "scrollIntoView", "scrollTo", "focus", "select", "showPicker", "click", "reportField",
            "validateForm", "requestSubmit", "submit", "media", "lottie" -> document.flushForRead(send = true)
        }
        val args = if (arg.isEmpty()) emptyMap() else (try { NNJSON.asObject(NNJSON.parse(arg)) } catch (e: Exception) { null } ?: emptyMap())
        val control = NNForms.control(el, document)
        val submitter = (args["submitter"] as? Double)?.toInt()?.takeIf { it != 0 }?.let { NNIslands.lookup(it)?.first }
        when (op) {
            "state" -> {
                // a checkbox's / radio's value is its `value`, else "on"
                val c = control ?: return ""
                val value = if (c.kind == NNControl.CHECK || c.kind == NNControl.RADIO) c.submitValue else c.value
                val state = mutableMapOf<String, Any?>("value" to value, "checked" to c.checked, "indeterminate" to c.indeterminate,
                    "selectionStart" to c.selectionStart.toDouble(), "selectionEnd" to c.selectionEnd.toDouble())
                if (c.kind == NNControl.SELECT) state["selected"] = c.selectedIndices.map { it.toDouble() } // forms.js options
                return NNJSONWriter.write(state)
            }
            "set" -> {
                (args["value"] as? String)?.let { control?.setValue(it) }
                (args["checked"] as? Boolean)?.let { control?.setChecked(it) }
                (args["indeterminate"] as? Boolean)?.let { control?.indeterminate = it }
                (args["selected"] as? List<*>)?.let { l -> control?.setSelected(l.mapNotNull { (it as? Number)?.toInt() }) }
            }
            "focus" -> dev.nextnative.dom.NNFocus.focus(el, document, args["focusVisible"] as? Boolean, args["preventScroll"] != true)
            "blur" -> dev.nextnative.dom.NNFocus.blur(document, el)
            "select" -> control?.select()
            "setSelection" -> control?.setSelection((args["start"] as? Number)?.toInt() ?: 0, (args["end"] as? Number)?.toInt() ?: 0)
            "form" -> return (NNForms.form(el, document)?.id ?: 0).toString()
            "currentSrc" -> return NNJSONWriter.write(mapOf("url" to (if (el.tag == "img") document.imageURL(el) ?: "" else ""))) // forms.js resolves it
            "image" -> return NNJSONWriter.write(el.imageRequest?.json() ?: mapOf("complete" to (document.imageURL(el) == null), "width" to 0.0, "height" to 0.0)) // dom/NNImageEvents (not synced yet: loading)
            "entries" -> return NNJSONWriter.write(NNForms.entries(el, submitter, document).map { it.json })
            "files" -> return NNJSONWriter.write((control?.files ?: emptyList()).map { it.json }) // input.files
            "showPicker" -> return (control?.openPicker() == true).toString()
            "click" -> { document.click(el, scripted = true); return "true" } // el.click() (forms.js; nn-core, as a tap's click)
            // forms.js validity / validationMessage: the built-in message (forms.js adds the custom one)
            // and the ValidityState flag of the constraint it fails (exact-rules: forms.js never reads the text)
            "validationMessage" -> { val error = NNForms.builtInError(el, NNForms.form(el, document), document)
                return NNJSONWriter.write(mapOf("message" to (error?.message ?: ""), "flag" to (error?.flag ?: ""))) }
            "setCustomValidity" -> { // setCustomValidity(message): `:invalid`, a submit's validation and toast follow it
                el.customValidity = (args["message"] as? String)?.ifEmpty { null }
                NNForms.statesMayChange(el, document)
            }
            // reportValidity() of an invalid field whose invalid event no listener cancelled (forms.js): the toast
            "reportField" -> NNForms.validationMessage(el, NNForms.form(el, document), document)?.let { NNForms.report(it, el, document) }
            "validateForm" -> return NNForms.validate(el, args["report"] == true, document).toString() // form.checkValidity() / reportValidity()
            "requestSubmit" -> NNForms.submit(el, submitter, document)
            "submit" -> NNForms.submit(el, null, document, requested = false)
            "reset" -> NNForms.reset(el, document)
            // getComputedStyle(el).getPropertyValue("--x") (web/computed-style.js)
            "customProperty" -> return NNJSONWriter.write(document.customProperty(el, args["name"] as? String ?: ""))
            "topLayer" -> return NNJSONWriter.write(document.topLayer.op(el, args)) // dialog, popover, details (forms.js)
            // <video>/<audio> (forms.js; render/NNMedia); canPlayType answers for any element
            "media" -> return NNJSONWriter.write(el.media?.op(args) ?: mapOf("result" to dev.nextnative.render.NNMedia.canPlayType(args["type"] as? String ?: "")))
            "lottie" -> return NNJSONWriter.write(dev.nextnative.render.NNLottieHost.op(el, document, args)) // shims/lottie-player.js (render/NNLottieHost)
            "rect" -> return NNJSONWriter.write(geometry(el, document))
            "attributes" -> { // a page element's setAttribute / removeAttribute / toggleAttribute (web/document.js pageQuery): its props
                document.setProps(el, args.mapValues { (_, v) -> (v as? String)?.let { NNValue.Str(it) } })
                document.setNeedsFlush()
            }
            "bbox" -> { // an SVG element's getBBox (forms.js)
                val r = bbox(el, document)
                return NNJSONWriter.write(mapOf("x" to r.left.toDouble(), "y" to r.top.toDouble(), "width" to r.width().toDouble(), "height" to r.height().toDouble()))
            }
            "scrollIntoView" -> scrollIntoView(el, document, args["block"] as? String ?: "start",
                when (args["behavior"]) { "smooth" -> true; "instant" -> false; else -> null }, args["inline"] as? String ?: "nearest")
            "scrollTo" -> scrollTo(el, document, (args["x"] as? Double)?.toFloat(), (args["y"] as? Double)?.toFloat(), (args["duration"] as? Number)?.toFloat() ?: 0f,
                args["behavior"] as? String, args["by"] == true)
        }
        return ""
    }

    // MARK: geometry (forms.js, web/observers.js; the twin of NNFormsBridge.swift's). nn-core has the layout; main reports
    // the page's and the overflow boxes' scroll offsets (NNDocument.setVisibleRect / setScrollOffset).

    /** IntersectionObserver's targets (web/observers.js) in one call, one forced layout per document: per id of `arg` (a
     *  JSON list) null (no box) or its viewport rect [x, y, width, height] and, where it has a box (or a virtual row), what
     *  the boxes around it that clip leave of it ([x, y, w, h], null when nothing): `rect`'s `visible`, without the rest. */
    private fun rects(arg: String): String {
        // [ids], or {ids, band: [top, bottom]}: an observer whose root (the viewport) reaches past the screen by its rootMargin
        val json = try { NNJSON.parse(arg) } catch (e: Exception) { null }
        val ids = json as? List<*> ?: (json as? Map<*, *>)?.get("ids") as? List<*> ?: return "[]"
        val band = ((json as? Map<*, *>)?.get("band") as? List<*>)?.mapNotNull { (it as? Number)?.toDouble() }?.takeIf { it.size == 2 }
        val flushed = HashSet<NNDocument>()
        val out = ids.map { v ->
            val (found, document) = (v as? Number)?.let { NNIslands.lookup(it.toInt()) } ?: return@map null
            if (flushed.add(document)) {
                document.flushForRead()
                // the lists' rows in the band are built, as the ones on screen (virtual-lists-on-demand)
                if (band != null) document.revealRows(band[0], band[1])
            }
            val t = target(dev.nextnative.js.NNIslandScreen.lentChild(found) ?: found, document) ?: return@map null
            t.frame.map { it.toDouble() } + (if (t.clips) listOf(t.visible) else emptyList())
        }
        return NNJSONWriter.write(out)
    }

    /** ResizeObserver's targets (web/observers.js) in one call, one forced layout per document: per id of `arg` (a JSON
     *  list) null (no such element), false (not connected) or "rect"'s [contentWidth, contentHeight, offsetWidth,
     *  offsetHeight], instead of a "rect" call per target after every layout pass (edge-signed-in-load). iOS:
     *  NNFormsBridge.swift sizes (lockstep). */
    private fun sizes(arg: String): String {
        val ids = (try { NNJSON.parse(arg) } catch (e: Exception) { null }) as? List<*> ?: return "[]"
        val flushed = HashSet<NNDocument>()
        val out = ids.map { v ->
            val (found, document) = (v as? Number)?.let { NNIslands.lookup(it.toInt()) } ?: return@map null
            if (flushed.add(document)) document.flushForRead()
            observedSize(dev.nextnative.js.NNIslandScreen.lentChild(found) ?: found, document) ?: false
        }
        return NNJSONWriter.write(out)
    }

    private fun clientSize(w: Float, h: Float, layout: FloatArray) =
        floatArrayOf(max(0f, w - layout[12] - layout[14]), max(0f, h - layout[13] - layout[15]))

    private fun contentSize(client: FloatArray, layout: FloatArray) =
        floatArrayOf(max(0f, client[0] - layout[8] - layout[10]), max(0f, client[1] - layout[9] - layout[11]))

    /** forms.js dimensionIndex. Skip viewport conversion and clipping for box
     *  sizes. Inline fragments and unbuilt rows use geometry's fallback. */
    internal fun boxDimensions(el: NNElement, document: NNDocument): List<Double> {
        if (document.hasNoBox(el)) return List(7) { 0.0 }
        document.buildRowAround(el)
        val box = el.box
        if (box != null) {
            if (box.isReleased || box.layoutFrame[2] < 0 || document.hasNoBox(el)) return List(7) { 0.0 }
            val w = box.layoutFrame[2]; val h = box.layoutFrame[3]
            val l = box.readLayout()
            val client = clientSize(w, h, l)
            return listOf(w.toDouble(), h.toDouble(), client[0].toDouble(), client[1].toDouble(), l[12].toDouble(), l[13].toDouble(),
                max(client[1], box.contentExtent[1] - l[13] - l[15]).toDouble())
        }
        val t = target(el, document, clip = false) ?: return List(7) { 0.0 }
        val frame = t.row ?: t.frame
        val w = frame[2].toDouble(); val h = frame[3].toDouble()
        return listOf(w, h, w, h, 0.0, 0.0, h)
    }

    /** ResizeObserver uses the untransformed sizes. Keep geometry's row preparation without
     *  computing clipping, offsets and scroll extents for every layout box. */
    internal fun observedSize(el: NNElement, document: NNDocument): List<Double>? {
        if (document.hasNoBox(el)) return listOf(0.0, 0.0, 0.0, 0.0)
        document.buildRowAround(el)
        val box = el.box
        if (box != null) {
            if (box.isReleased || box.layoutFrame[2] < 0 || document.hasNoBox(el)) return null
            val w = box.layoutFrame[2]; val h = box.layoutFrame[3]
            val layout = box.readLayout()
            val content = contentSize(clientSize(w, h, layout), layout)
            return listOf(content[0].toDouble(), content[1].toDouble(), w.toDouble(), h.toDouble())
        }
        val t = target(el, document) ?: return null
        val frame = t.row ?: t.frame
        val w = frame[2].toDouble(); val h = frame[3].toDouble()
        return listOf(w, h, w, h)
    }

    /** An element's frame in the viewport and what the boxes around it that clip leave of it (`clips` false: no box to
     *  clip; `visible` null: nothing left), a virtual list's row out of the window (no box) where the list would put it. */
    private class Target(val frame: FloatArray, val clips: Boolean, val visible: List<Double>?, val row: FloatArray?, val list: NNBox?)
    private fun target(el: NNElement, document: NNDocument, clip: Boolean = true): Target? {
        if (document.hasNoBox(el)) return null
        val container = if (el.box == null) el.listParent else null
        val list = container?.box?.takeIf { !it.isReleased }
        val row = list?.let { document.virtualList(container)?.rowFrame(el) }
        val frame = (if (row != null) bounds(list, row, document) else frame(el, document)) ?: return null
        if (!clip) return Target(frame, false, null, row, list)
        val box = el.box
        return when {
            box != null && box.layoutFrame[2] >= 0 ->
                Target(frame, true, bounds(box, floatArrayOf(0f, 0f, box.layoutFrame[2], box.layoutFrame[3]), document, clip = true)?.map { it.toDouble() }, row, list)
            row != null && list != null -> Target(frame, true, bounds(list, row, document, clip = true)?.map { it.toDouble() }, row, list)
            else -> Target(frame, false, null, row, list)
        }
    }

    /** `display: none`: in the document, every size and position 0 (as Chrome's). */
    private val noBox: Map<String, Any?> = listOf("x", "y", "width", "height", "offsetLeft", "offsetTop", "offsetWidth", "offsetHeight", "clientWidth", "clientHeight", "clientLeft", "clientTop",
        "contentWidth", "contentHeight", "scrollWidth", "scrollHeight", "scrollLeft", "scrollTop").associateWith { 0.0 } + ("connected" to true)

    /** Mode 1 only needs the four viewport coordinates. Keep the same wire
     *  format for older JS, including the hidden and disconnected cases. */
    internal fun viewportJSON(el: NNElement, document: NNDocument): String {
        if (document.virtualLists.isNotEmpty()) return NNJSONWriter.write(geometry(el, document, boundsOnly = true))
        if (document.hasNoBox(el)) return NNJSONWriter.write(noBox)
        val f = frame(el, document) ?: return "{\"connected\":false}"
        return buildString(80) {
            append("{\"connected\":true,\"x\":"); NNJSONWriter.write(this, f[0])
            append(",\"y\":"); NNJSONWriter.write(this, f[1])
            append(",\"width\":"); NNJSONWriter.write(this, f[2])
            append(",\"height\":"); NNJSONWriter.write(this, f[3])
            append('}')
        }
    }

    /** getBoundingClientRect and the element's sizes, in CSS px: the border box in viewport coordinates (the origin of
     *  innerWidth/innerHeight: the page's top-left below the bars; transformed: the bounding box of its transformed
     *  corners, as Chrome's), offset* (the untransformed border box: its size, its position in its offsetParent's
     *  padding box), the padding box (client), the content box (ResizeObserver) and the scrolled content (scroll*: an
     *  `overflow` box's, else the box; the line of a text box that does not wrap, wider when `truncate` cuts it off, as a browser's
     *  scrollWidth is). */
    fun geometry(el: NNElement, document: NNDocument, boundsOnly: Boolean = false): Map<String, Any?> {
        if (document.hasNoBox(el)) return noBox
        document.buildRowAround(el) // a virtual list's row: built, every row above it measured (virtual-lists-on-demand)
        val t = target(el, document, clip = !boundsOnly) ?: return mapOf("connected" to false)
        val frame = t.frame; val row = t.row; val list = t.list
        val out = linkedMapOf<String, Any?>("connected" to true, "x" to frame[0].toDouble(), "y" to frame[1].toDouble(),
            "width" to frame[2].toDouble(), "height" to frame[3].toDouble())
        if (boundsOnly) return out // getBoundingClientRect never needs scroll extents or offsetParent
        var size = floatArrayOf(frame[2], frame[3])
        var client = size; var content = size; var scroll = size
        var offset = floatArrayOf(0f, 0f)
        var position = floatArrayOf(frame[0], frame[1])
        var border0 = floatArrayOf(0f, 0f) // clientLeft / clientTop: the left and top border widths
        val box = el.box
        if (box != null && box.layoutFrame[2] >= 0) {
            val w = box.layoutFrame[2]; val h = box.layoutFrame[3]
            val l = box.readLayout().copyOf()
            size = floatArrayOf(w, h)
            client = clientSize(w, h, l)
            border0 = floatArrayOf(l[12], l[13])
            content = contentSize(client, l)
            // the content's extent (in the border box's coordinates, NNBox.applyLayout) for any box, as a browser's scroll*:
            // `height: 0; overflow: hidden` measured to animate open, a line clamp checked for a "more" button
            scroll = floatArrayOf(max(client[0], box.contentExtent[0] - l[12] - l[14]) + box.contentLeft, max(client[1], box.contentExtent[1] - l[13] - l[15]))
            val k = box.scriptAxes // overflow: hidden
            val sx = scrollsX(box) || k and 1 != 0; val sy = box.scrollsVertically || k and 2 != 0
            if (sx || sy) { // the scroll view's offsets
                offset = floatArrayOf(if (sx) document.scrollOffsetX(box) else 0f, if (sy) document.scrollOffset(box) else 0f)
                if (el.props["\$nnCarousel"] != null) { // where a release or scrollTo heads, a finger down (main's, render/NNCarousel)
                    val c = box.view?.carousel
                    out["scrollTarget"] = c?.target?.toDouble()
                    out["scrollHeld"] = c?.held == true
                }
            } else if (box.kind == NNBox.Kind.TEXT && box.items.isEmpty() && box.owner?.style.let { s -> // a line that does not wrap (wrapped lines fit)
                    s != null && (s[NNProp.whiteSpace].keyword.let { it == "nowrap" || it == "pre" } || s[NNProp.textWrapMode].keyword == "nowrap") }) {
                box.text?.let { scroll = floatArrayOf(max(scroll[0], Math.ceil(it.maxContentWidth.toDouble()).toFloat() + l[8] + l[10]), scroll[1]) }
            }
            position = offsetPosition(box.parentBox, box.layoutFrame[0], box.layoutFrame[1])
            // what the boxes around it that clip leave of it (IntersectionObserver's target rect)
            out["visible"] = t.visible
        } else if (row != null && list != null) {
            size = floatArrayOf(row[2], row[3]); client = size; content = size; scroll = size
            position = offsetPosition(list, row[0], row[1])
            out["visible"] = t.visible
        }
        out["offsetLeft"] = position[0].toDouble(); out["offsetTop"] = position[1].toDouble()
        out["offsetWidth"] = size[0].toDouble(); out["offsetHeight"] = size[1].toDouble()
        out["clientWidth"] = client[0].toDouble(); out["clientHeight"] = client[1].toDouble()
        out["clientLeft"] = border0[0].toDouble(); out["clientTop"] = border0[1].toDouble()
        out["contentWidth"] = content[0].toDouble(); out["contentHeight"] = content[1].toDouble()
        out["scrollWidth"] = scroll[0].toDouble(); out["scrollHeight"] = scroll[1].toDouble()
        out["scrollLeft"] = offset[0].toDouble(); out["scrollTop"] = offset[1].toDouble()
        return out
    }

    private fun scrollsX(box: NNBox): Boolean = box.style?.get(NNProp.overflowX)?.keyword.let { it == "auto" || it == "scroll" }

    /** The element's box (or the union of its line pieces, of its children's boxes for `display: contents`) in
     *  viewport CSS px: x, y, width, height; null when it has none (not rendered, a virtual row out of the window). */
    /** An element's border box in the viewport (CSS px: x, y, width, height), as getBoundingClientRect (nn-core). */
    fun viewportFrame(el: NNElement, document: NNDocument): FloatArray? = frame(el, document)

    private fun frame(el: NNElement, document: NNDocument): FloatArray? {
        val box = el.box
        if (box != null) {
            if (box.isReleased || box.layoutFrame[2] < 0) return null
            return bounds(box, floatArrayOf(0f, 0f, box.layoutFrame[2], box.layoutFrame[3]), document)
        }
        val rects = ArrayList<FloatArray>()
        if (svgBox(el) != null) { // an element of an inline svg (no box of its own): what it draws
            val svg = svgBox(el)!!
            if (svg.isReleased || svg.layoutFrame[2] < 0) return null
            val r = dev.nextnative.dom.NNInlineSVG.drawnBounds(document, svg, el, own = false) ?: return null
            rects.add(bounds(svg, floatArrayOf(svg.insets[0] + r.left, svg.insets[1] + r.top, r.width(), r.height()), document)!!)
        } else {
            lineRects(el, document, rects)
            if (rects.isEmpty()) for (c in el.children) if (!c.isText) frame(c, document)?.let { rects.add(it) }
        }
        if (rects.isEmpty()) return null
        var x0 = rects[0][0]; var y0 = rects[0][1]; var x1 = x0 + rects[0][2]; var y1 = y0 + rects[0][3]
        for (r in rects) { x0 = min(x0, r[0]); y0 = min(y0, r[1]); x1 = max(x1, r[0] + r[2]); y1 = max(y1, r[1] + r[3]) }
        return floatArrayOf(x0, y0, x1 - x0, y1 - y0)
    }

    /** The box of the inline svg `el` is drawn in: an element inside an `<svg>` (not the svg, which has its own box). */
    private fun svgBox(el: NNElement): NNBox? {
        if (el.box != null || el.isText) return null
        var e = el.parent
        while (e != null) {
            if (e.tag == "svg") return e.box?.takeIf { it.kind == NNBox.Kind.HOSTED }
            if (e.tag == "foreignObject") return null
            e = e.parent
        }
        return null
    }

    /** document.elementFromPoint(x, y) (CSS px of the viewport, web/document.js; twin of NNFormsBridge.swift elementAt):
     *  the element a finger there would touch in the top page, and its ancestors: their ids, innermost first (JS takes the
     *  first an island rendered). nn-core has the layout, not main's views: the box whose frame (as getBoundingClientRect
     *  counts it) holds the point, the last in paint order (the page's boxes in tree order, then the fixed layer's and the
     *  top layer's), not `pointer-events: none` or invisible; in it the inline element or the svg shape there
     *  (NNDocument.elementAt, as a tap). */
    private fun elementAt(arg: String): String {
        val args = (try { NNJSON.asObject(NNJSON.parse(arg)) } catch (e: Exception) { null }) ?: emptyMap()
        val document = NNIslands.topDocument() ?: return "[]"
        document.flushForRead()
        val x = (args["x"] as? Number)?.toFloat() ?: 0f; val y = (args["y"] as? Number)?.toFloat() ?: 0f
        var hit: NNBox? = null; var at: FloatArray? = null
        fun walk(b: NNBox) {
            if (b.isReleased || b.layoutFrame[2] < 0) return
            val s = b.style
            if (b.owner != null && s?.get(NNProp.pointerEvents)?.keyword != "none" && (s?.get(NNProp.visibility)?.keyword ?: "visible") == "visible") {
                val f = bounds(b, floatArrayOf(0f, 0f, b.layoutFrame[2], b.layoutFrame[3]), document)
                if (f != null && x >= f[0] && y >= f[1] && x < f[0] + f[2] && y < f[1] + f[3]) { hit = b; at = f }
            }
            for (c in b.items) walk(c)
        }
        document.root?.box?.let(::walk)
        walk(document.positioning.fixedRoot)
        walk(document.positioning.topRoot)
        val box = hit ?: return "[]"
        val d = document.density
        val el = document.elementAt(box, (x - at!![0]) * d, (y - at!![1]) * d)
        val ids = ArrayList<Double>()
        var e = el
        while (e != null) { ids.add(e.id.toDouble()); e = e.parent }
        return NNJSONWriter.write(ids)
    }

    /** document-lite's measuring <span> / <div> (web/document.js measureElement; twin of NNFormsBridge.swift measureText):
     *  `text` in one line with the font, letter-spacing and text-transform of `style` (React-style declarations) over the
     *  top page's <body>, white space collapsed unless `white-space` keeps it: {width, height} in CSS px (the line's
     *  line-height; `normal`: the font's ascent + descent + leading, as Blink's line box). */
    private fun measureText(arg: String): String {
        val args = (try { NNJSON.asObject(NNJSON.parse(arg)) } catch (e: Exception) { null }) ?: emptyMap()
        val document = NNIslands.topDocument() ?: return ""
        val root = document.root
        val body = if (root?.tag == "body") root else root?.children?.firstOrNull { it.tag == "body" } ?: root
        @Suppress("UNCHECKED_CAST") val style = (args["style"] as? Map<String, Any?>) ?: emptyMap()
        val s = dev.nextnative.style.NNStyleResolver.compute(dev.nextnative.style.NNRuleSet(emptyList(), dev.nextnative.style.NNStyleDependency.none, emptyList()),
            inline = dev.nextnative.style.NNInlineStyle.decls(style, document.styles.fonts, document.rootRem), table = document.styles, env = document.env, parent = body?.style)
        var text = args["text"] as? String ?: ""
        if (s[NNProp.whiteSpace].keyword !in setOf("pre", "pre-wrap", "break-spaces", "pre-line")) text = text.replace(Regex("[\\t\\n\\u000C\\r ]+"), " ").trim(' ')
        text = dev.nextnative.text.NNInlineContent.transform(text, s[NNProp.textTransform].keyword, 0, s[NNProp.contentLanguage].keyword)
        if (text.isEmpty()) return NNJSONWriter.write(mapOf("width" to 0.0, "height" to 0.0))
        val fonts = document.fonts
        val p = fonts.paint(s)
        val d = document.density
        val m = fonts.metrics(p)
        val h = s.lineHeightPx ?: ((m.ascent + m.descent + m.leading) / d).toDouble()
        return NNJSONWriter.write(mapOf("width" to (p.measureText(text) / d).toDouble(), "height" to h))
    }

    /** An inline element's line pieces in the text boxes of its nearest box (its runs and its descendants'). */
    private fun lineRects(el: NNElement, document: NNDocument, out: MutableList<FloatArray>) {
        val owner = layoutParent(el)?.let(::boxOwner)?.box ?: return // (a details' body: its ::details-content box)
        val d = document.density
        for (t in if (owner.kind == NNBox.Kind.TEXT) listOf(owner) else owner.items.filter { it.isAnonymous }) {
            val text = t.text ?: continue
            val laid = t.laid ?: continue
            for (run in text.elementRuns()) {
                if (run[3] != 0 || !inside(document.element(run[2]), el)) continue
                for (r in text.rects(laid, run[0], run[1])) {
                    val x = t.insets[0] + r[0] / d; val y = t.textTop() + r[1] / d
                    out.add(bounds(t, floatArrayOf(x, y, (r[2] - r[0]) / d, (r[3] - r[1]) / d), document)!!)
                }
            }
        }
        // a split inline (NNDocument.splitPieces): and its blocks, each a fragment as wide as the container's content box
        // (Blink's block-in-inline), moved by the inline's relative offset
        for ((p, dx) in document.splitBlocks(el)) {
            val b = p.box ?: continue
            if (b.isReleased || b.layoutFrame[2] < 0 || b.parentBox !== owner) continue
            val w = owner.layoutFrame[2] - owner.insets[0] - owner.insets[2]
            bounds(owner, floatArrayOf(owner.insets[0] + dx, b.layoutFrame[1], max(w, 0f), b.layoutFrame[3]), document)?.let { out.add(it) }
        }
    }

    private fun inside(e: NNElement?, ancestor: NNElement): Boolean {
        var c = e
        while (c != null) { if (c === ancestor) return true; c = c.parent }
        return false
    }

    /** A rect in `box`'s coordinates in the viewport: through each box's transform (around its origin, CSS px) and
     *  position, the scroll offsets of overflow boxes around it and the page's (not for the fixed layer and sheets).
     *  `clip`: cut by the padding boxes of the boxes around it that clip (`overflow`), as IntersectionObserver sees a
     *  target; null when nothing of it is left. */
    private fun bounds(box: NNBox, r: FloatArray, document: NNDocument, clip: Boolean = false): FloatArray? {
        val pts = floatArrayOf(r[0], r[1], r[0] + r[2], r[1], r[0], r[1] + r[3], r[0] + r[2], r[1] + r[3])
        var b: NNBox? = box
        var fixed = false
        while (b != null) {
            if (clip && b !== box && b.style?.clipsContent == true) { // its padding box, in its coordinates
                val l = b.readLayout()
                val x0 = max(pts.lo(0), l[12]); val y0 = max(pts.lo(1), l[13])
                val x1 = min(pts.hi(0), b.layoutFrame[2] - l[14]); val y1 = min(pts.hi(1), b.layoutFrame[3] - l[15])
                if (x1 < x0 || y1 < y0) return null
                floatArrayOf(x0, y0, x1, y0, x0, y1, x1, y1).copyInto(pts)
            }
            if (b === document.positioning.fixedRoot || b === document.positioning.topRoot) { fixed = true; break }
            val s = b.style
            if (s != null && b.hasTransform) NNTransform.matrix(s, b.layoutFrame[2], b.layoutFrame[3], 1f)?.let { NNTransform.mapCorners(it, pts) }
            var dx = b.layoutFrame[0]; var dy = b.layoutFrame[1]
            // where main's scroll shifted a sticky box (one sticky no more keeps no shift)
            b.stickyShift?.let { if (b.style?.get(NNProp.position)?.keyword == "sticky") { dx += it[0]; dy += it[1] } }
            val p = b.parentBox
            if (p == null) document.sheets.origin(b)?.let { o -> dx += o[0]; dy += o[1]; fixed = true }
            else {
                if (p.scrollAxes and 2 != 0) dy -= document.scrollOffset(p)
                if (p.scrollAxes and 1 != 0) dx -= document.scrollOffsetX(p)
            }
            for (i in 0 until 4) { pts[i * 2] += dx; pts[i * 2 + 1] += dy }
            b = p
        }
        if (!fixed) { val top = document.pageScrollTop(); for (i in 0 until 4) pts[i * 2 + 1] -= top }
        return floatArrayOf(pts.lo(0), pts.lo(1), pts.hi(0) - pts.lo(0), pts.hi(1) - pts.lo(1))
    }

    /** The smallest / largest x (`axis` 0) or y (1) of four points. */
    private fun FloatArray.lo(axis: Int) = min(min(this[axis], this[axis + 2]), min(this[axis + 4], this[axis + 6]))
    private fun FloatArray.hi(axis: Int) = max(max(this[axis], this[axis + 2]), max(this[axis + 4], this[axis + 6]))

    /** offsetLeft/offsetTop: the border box's position (layout, untransformed, unscrolled) in the padding box of its
     *  offsetParent (the nearest positioned or transformed ancestor, a table cell or table, as Chrome's; else `<body>`,
     *  whose offset* are relative to the document's origin). */
    private fun offsetPosition(parent: NNBox?, x0: Float, y0: Float): FloatArray { // (x0, y0): in `parent`'s coordinates
        var x = x0; var y = y0
        var p = parent
        while (p != null) {
            val e = p.owner
            val s = e?.style
            val pos = s?.get(NNProp.position)?.keyword
            if (!p.isAnonymous && e != null && (pos != null && pos != "static" || s != null && !NNTransform.isIdentity(s) || e.tag == "td" || e.tag == "th" || e.tag == "table")) {
                val l = p.readLayout()
                return floatArrayOf(x - l[12], y - l[13])
            }
            x += p.layoutFrame[0]; y += p.layoutFrame[1]
            p = p.parentBox
        }
        return floatArrayOf(x, y)
    }

    /** A fragment navigation (iOS NNRouter.scrollToFragment): the element whose id is `fragment` (else the first named
     *  so) scrolls to the top of the page. False when the document has no such element (yet). nn-core. */
    fun scrollToFragment(document: NNDocument, fragment: String, target: Boolean = true): Boolean {
        // (a server list's row not built yet has no element: the list builds it, virtual-lists-on-demand)
        val el = fragmentElement(document, fragment) ?: if (fragment.isEmpty()) null else document.revealServerRow(fragment)
        if (target) document.setTarget(el)
        if (el != null) { scrollIntoView(el, document, "start"); return true }
        // HTML's indicated part of the document: "" and "top" are its top
        if (fragment.isNotEmpty() && !fragment.equals("top", ignoreCase = true)) return false
        scroll(document, null, null, 0f, scrollsSmoothly(document.root))
        return true
    }

    /** The element whose id is `fragment`, else the first named so (HTML's potential indicated element). nn-core. */
    fun fragmentElement(document: NNDocument, fragment: String): NNElement? {
        var named: NNElement? = null
        val stack = ArrayList<NNElement>()
        document.root?.let { stack.add(it) }
        while (stack.isNotEmpty()) {
            val el = stack.removeAt(stack.size - 1)
            if (el.props["id"]?.string == fragment) return el
            if (named == null && el.props["name"]?.string == fragment) named = el
            for (i in el.children.indices.reversed()) { val c = el.children[i]; if (!c.isText) stack.add(c) }
        }
        return named
    }

    /** The scroll container `el` (the root for the page) has `scroll-behavior: smooth`. As in Chrome the page decides:
     *  its `@media (prefers-reduced-motion: reduce)` rule (the system setting) turns it off. */
    fun scrollsSmoothly(el: NNElement?): Boolean = el?.style?.get(NNProp.scrollBehavior)?.keyword == "smooth"

    /** Element.scrollIntoView (CSSOM View §3.2; element.focus(), a fragment navigation): every scrolling box around `el`,
     *  inner to outer (overflow boxes, then the page unless it is in the fixed layer or a sheet), scrolls for the
     *  element's border box outset by its scroll-margin to take `block` / `inline` (start | center | end | nearest) in
     *  its scrollport (the padding box; the page's viewport) inset by its scroll-padding (the page's top:
     *  pagePaddingTop, below the status bar with viewport-fit=cover); the inline axis of a
     *  `direction: rtl` box starts at its right. Each scroll moves the element in the ones further out (cmdk's
     *  `block: "nearest"` scrolls its list, then the page, as Chrome's). `smooth` null: as each scroll container's
     *  `scroll-behavior` says (CSSOM View's "auto"). A carousel's viewport is left to its carousel. nn-core.
     *  `part`: a rect inside the element's border box instead of all of it (a web island's focused control, CSS px from
     *  its top left). iOS: NNFormsBridge.swift (lockstep). */
    fun scrollIntoView(el: NNElement, document: NNDocument, block: String, smooth: Boolean? = null, inline: String = "nearest", part: FloatArray? = null, rowPrepared: Boolean = false) {
        if (!rowPrepared) document.buildRowAround(el)
        val r = (frame(el, document) ?: return).copyOf()
        if (part != null) { r[0] += part[0]; r[1] += part[1]; r[2] = part[2]; r[3] = part[3] }
        fun px(s: dev.nextnative.style.NNComputedStyle?, p: NNProp) = (s?.get(p)?.number ?: 0.0).toFloat()
        val target = el.style
        r[0] -= px(target, NNProp.scrollMarginLeft); r[2] += px(target, NNProp.scrollMarginLeft) + px(target, NNProp.scrollMarginRight)
        r[1] -= px(target, NNProp.scrollMarginTop); r[3] += px(target, NNProp.scrollMarginTop) + px(target, NNProp.scrollMarginBottom)
        val start = boxOwner(el) // an inline element: from its nearest box
        val first = start?.box ?: return
        var b: NNBox? = if (start === el) first.parentBox else first
        var page = true
        while (b != null) {
            if (b === document.positioning.fixedRoot || b === document.positioning.topRoot) { page = false; break }
            // an overflow box's scroll axes (render/NNBoxView: both nest a horizontal scroll view in the vertical one); an
            // overflow: hidden box its hidden axes (render/NNClipView)
            val k = b.scriptAxes
            val vy = b.scrollsVertically || k and 2 != 0; val vx = k and 1 != 0 || scrollsX(b)
            if ((vx || vy) && b.owner?.props?.get("\$nnCarousel") == null) {
                val l = b.readLayout()
                val pr = bounds(b, floatArrayOf(l[12], l[13], b.layoutFrame[2] - l[12] - l[14], b.layoutFrame[3] - l[13] - l[15]), document)!!
                val s = b.style
                val dx = if (!vx) 0.0 else NNScrollMath.delta((r[0]).toDouble(), (r[0] + r[2]).toDouble(), (pr[0] + px(s, NNProp.scrollPaddingLeft)).toDouble(),
                    (pr[0] + pr[2] - px(s, NNProp.scrollPaddingRight)).toDouble(), inline, s?.isRTL == true)
                val dy = if (!vy) 0.0 else NNScrollMath.delta(r[1].toDouble(), (r[1] + r[3]).toDouble(), (pr[1] + px(s, NNProp.scrollPaddingTop)).toDouble(),
                    (pr[1] + pr[3] - px(s, NNProp.scrollPaddingBottom)).toDouble(), block)
                val ox = document.scrollOffsetX(b); val oy = document.scrollOffset(b)
                val tx = clampX(b, ox + dx.toFloat()); val ty = clampY(b, oy + dy.toFloat())
                if (tx != ox || ty != oy) {
                    scroll(document, b, if (vx) tx else null, if (vy) ty else null, smooth ?: scrollsSmoothly(b.owner))
                    r[0] -= tx - ox; r[1] -= ty - oy
                }
            }
            val sheet = if (b.parentBox == null) document.sheets.origin(b) else null
            if (sheet != null) { // a sheet's own scroll view (main's), not the page
                page = false
                document.sheets.keyOf(b)?.let { document.delegate?.revealInSheet(document, it, r[1] - sheet[1], r[1] + r[3] - sheet[1], block, smooth ?: scrollsSmoothly(b.owner)) }
            }
            b = b.parentBox
        }
        if (!page) return
        val root = document.root?.style
        val dy = NNScrollMath.delta(r[1].toDouble(), (r[1] + r[3]).toDouble(), pagePaddingTop(document),
            (document.env.height - px(root, NNProp.scrollPaddingBottom)).toDouble(), block).toFloat()
        if (dy != 0f) scroll(document, null, null, document.pageScrollTop() + dy, smooth ?: scrollsSmoothly(document.root))
    }

    /** The page's scroll-padding-top as scrollIntoView uses it (a fragment's target, a focused field): a length or a
     *  percentage (of the viewport) is the author's, from the page's top edge as a browser's scrollport; `auto`, the
     *  initial value ("UA-determined", CSS Scroll Snap 1 §4.1), is the top safe area of a `viewport-fit=cover` page
     *  (env(safe-area-inset-top): the status bar, the cutout; 0 otherwise, the viewport starts below them), so the
     *  target lands below the status bar instead of behind it, as under a browser's toolbar. iOS: NNFormsBridge.swift
     *  (lockstep). nn-core. */
    fun pagePaddingTop(document: NNDocument): Double = when (val v = document.root?.style?.get(NNProp.scrollPaddingTop)) {
        is dev.nextnative.style.NNStyleValue.Num -> v.value
        is dev.nextnative.style.NNStyleValue.Percent -> document.env.height * v.value / 100
        else -> document.env.safeArea.firstOrNull() ?: 0.0
    }

    /** Next 16.4's scroll after a navigation (layout-router `InnerScrollHandler`; iOS: NNFormsBridge.swift segmentScroll,
     *  lockstep): of the segments the navigation rendered (the `children` boundary at `depth`, the root for 0, and the
     *  ones nested in it) the deepest whose first-level boxes (its content's top elements, through `display: contents`
     *  wrappers) have one decides, as React runs the deepest handler's layout effect first. The page first takes
     *  `startY` (CSS px: where the page the navigation left was; null: where it is), then: their smallest top in the
     *  viewport (fixed and sticky ones counted, as `getClientRects`) stays when it is between the root's
     *  scroll-padding-top and the viewport's bottom; else the page goes to its top and, when that does not show it
     *  either, the first of them that is neither fixed nor sticky scrolls into view (block start, every scroll container
     *  around it). Instant (Next turns smooth scrolling off for it). False when none has a box yet (the next transaction
     *  tries again, as Next's handler runs on each commit). `keep`: `scroll: false`, only `startY`. nn-core. */
    fun segmentScroll(document: NNDocument, depth: Int, startY: Float?, keep: Boolean = false): Boolean {
        document.flushForRead(send = true)
        var segment = document.root ?: return false
        if (depth > 0) segment = segmentAt(segment, depth) ?: segment
        val levels = arrayListOf(segment)
        while (true) levels.add(nestedSegment(levels.last()) ?: break)
        for (level in levels.asReversed()) {
            val boxes = firstLevelElements(level).filter { frame(it, document) != null }
            if (boxes.isEmpty()) continue
            if (startY != null && startY != document.pageScrollTop()) scroll(document, null, null, startY)
            if (keep) return true
            val top = boxes.mapNotNull { frame(it, document)?.get(1) }.minOrNull() ?: return true
            val root = document.root?.style
            val decision = NNScrollMath.segmentScroll(top.toDouble(), document.pageScrollTop().toDouble(),
                root?.get(NNProp.scrollPaddingTop)?.number ?: 0.0, document.env.height.toDouble())
            if (decision == 0) return true
            scroll(document, null, null, 0f)
            if (decision == 2) boxes.firstOrNull { it.style?.get(NNProp.position)?.keyword.let { p -> p != "fixed" && p != "sticky" } }
                ?.let { scrollIntoView(it, document, "start", smooth = false) }
            return true
        }
        return false
    }

    class SegmentLayout(val rect: FloatArray, val sharedFlow: Boolean)

    /** Where `segment`'s content is on screen (CSS px in the viewport: x, y, width, height; the union of its first-level
     *  boxes, through `display: contents`), or null without a box (NNNavigator's segment slide). Beside a layout's
     *  sidebar two more: the content column's left and right edge (`column`). nn-core. */
    fun segmentRect(document: NNDocument, segment: NNElement): FloatArray? = segmentLayout(document, segment)?.rect

    fun segmentLayout(document: NNDocument, segment: NNElement): SegmentLayout? {
        document.flushForRead(send = true)
        val rects = firstLevelElements(segment).mapNotNull { frame(it, document) }
        if (rects.isEmpty()) return null
        var x0 = rects[0][0]; var y0 = rects[0][1]; var x1 = x0 + rects[0][2]; var y1 = y0 + rects[0][3]
        for (r in rects) { x0 = min(x0, r[0]); y0 = min(y0, r[1]); x1 = max(x1, r[0] + r[2]); y1 = max(y1, r[1] + r[3]) }
        val content = floatArrayOf(x0, y0, x1 - x0, y1 - y0)
        if (segment === document.root) return SegmentLayout(content, false)
        val w = document.env.width.toFloat(); val h = document.env.height.toFloat()
        val boxes = layoutBoxes(document, segment)
        val column = if (x0 <= 1 && x1 >= w - 1) null else dev.nextnative.dom.NNLayoutMath.columnEdges(content, w, h, boxes)
        // the rows the slide moves: between the layouts' boxes above and below the content (a section header, a footer),
        // else the viewport's (iOS NNSegmentTransition.band)
        val band = dev.nextnative.dom.NNLayoutMath.bandEdges(content, h, column?.get(0) ?: 0f, column?.get(1) ?: w, boxes.map { it.first }) ?: floatArrayOf(0f, h)
        val rect = floatArrayOf(x0, band[0], x1 - x0, band[1] - band[0])
        // A shared header or footer still occupies the layout when the page scrolls past it. The clipped
        // band alone would turn a swap into a slide (and enable a predictive Back preview) midway down a page.
        // Leave fixed/absolute overlays to the band and column checks. A parked drawer adds no shared flow.
        val sharedFlow = boxes.any { (r, floating) ->
            !floating && r[3] > 1f && min(w, r[0] + r[2]) - max(0f, r[0]) > 1f
        }
        return SegmentLayout(if (column == null) rect else rect + column, sharedFlow)
    }

    /** What the layouts draw around `segment` (CSS px in the viewport; `true`: fixed or absolute): their outermost boxes,
     *  not the ones that hold it, nothing of it (iOS NNSegmentTransition.layoutBoxes). */
    private fun layoutBoxes(document: NNDocument, segment: NNElement): List<Pair<FloatArray, Boolean>> {
        val holders = HashSet<NNElement>()
        var e = segment.parent
        while (e != null) { holders.add(e); e = e.parent }
        val boxes = ArrayList<Pair<FloatArray, Boolean>>()
        val w = document.env.width.toFloat(); val h = document.env.height.toFloat()
        val stack = arrayListOf(document.root ?: return boxes)
        while (stack.isNotEmpty()) {
            val el = stack.removeAt(stack.lastIndex)
            if (el === segment) continue
            if (el !in holders && el.box != null) {
                val style = el.style
                if (style?.get(NNProp.visibility)?.keyword == "hidden" || (style?.get(NNProp.opacity)?.number ?: 1.0) < 0.01) continue
                val position = style?.get(NNProp.position)?.keyword
                val f = frame(el, document)
                val b = el.box
                // a sticky box where it sticks now (right after a swap main's shift is still the last page's)
                if (f != null && b != null && position == "sticky") document.positioning.stickyShiftAt(b, w, h, document.pageScrollTop())?.let { s ->
                    f[0] += s[0] - (b.stickyShift?.get(0) ?: 0f); f[1] += s[1] - (b.stickyShift?.get(1) ?: 0f)
                }
                f?.let { boxes.add(it to (position == "fixed" || position == "absolute")) }
                // (a fixed box inside one that is in flow: a sidebar's spacer and its fixed panel)
                if (position != "fixed") fixedBelow(el, document, boxes)
                continue
            }
            for (c in el.children) if (!c.isText) stack.add(c)
        }
        return boxes
    }

    private fun fixedBelow(el: NNElement, document: NNDocument, out: MutableList<Pair<FloatArray, Boolean>>) {
        for (c in el.children) {
            if (c.isText) continue
            if (c.box != null && c.style?.get(NNProp.position)?.keyword == "fixed") frame(c, document)?.let { out.add(it to true) } else fixedBelow(c, document, out)
        }
    }

    /** The `children` segment boundary at `depth` below `el`, or a parallel slot's there (iOS NNScreenController.segment(at:slot:)). */
    fun segmentAt(el: NNElement, depth: Int, slot: String = "children"): NNElement? {
        for (c in el.children) {
            if (c.isText) continue
            if (c.tag == "nn-segment") {
                val d = (c.props["depth"]?.number ?: -1.0).toInt()
                val s = c.props["slot"]?.string ?: "children"
                if (d == depth && s == slot) return c
                if (s != "children" || d >= depth) continue
            }
            segmentAt(c, depth, slot)?.let { return it }
        }
        return null
    }

    /** The first `children` segment boundary below `el` (the next deeper segment). */
    private fun nestedSegment(el: NNElement): NNElement? {
        for (c in el.children) {
            if (c.isText) continue
            if (c.tag == "nn-segment") { if ((c.props["slot"]?.string ?: "children") == "children") return c; continue }
            nestedSegment(c)?.let { return it }
        }
        return null
    }

    /** What a Fragment around `el`'s content reaches first: its element children, those of `display: contents` ones (a
     *  segment boundary, an island) in their place. */
    private fun firstLevelElements(el: NNElement): List<NNElement> =
        el.children.flatMap { c -> if (c.isText) emptyList() else if (c.style?.display == "contents") firstLevelElements(c) else listOf(c) }

    /** The shown page's scroll position (web/window.js: window.scrollX/scrollY, the root's scrollTop…, scrollTo/scrollBy):
     *  "page" → {x, y, maxX, maxY, below} in CSS px (nn-core's copy of main's offset, the scroll range, and what shows in the
     *  navigation bar's band of a page that rests there: NNPageBands.below); "pageScrollTo"
     *  {y?, behavior} scrolls it there, clamped to the range (a snapping page: main takes the nearest snap position),
     *  smooth for "smooth" or for "auto" when the root has `scroll-behavior: smooth`, as Chrome. An instant scroll moves
     *  nn-core's copy now (read right after, it is there); a smooth one moves as main reports it, as in Chrome. The page
     *  has no horizontal scroll (x 0). A layout is forced first. iOS: NNFormsBridge.swift page (lockstep). */
    private fun page(op: String, document: NNDocument, arg: String): String {
        document.flushForRead(send = op == "pageScrollTo")
        val args = if (arg.isEmpty()) emptyMap() else (try { NNJSON.asObject(NNJSON.parse(arg)) } catch (e: Exception) { null } ?: emptyMap())
        // a list's rows up to there measured first, so the rows shown there are a browser's (virtual-lists-on-demand)
        if (op == "pageScrollTo") (args["y"] as? Double)?.let { document.revealRows(it + document.env.height, null) }
        val maxY = NNPageBands.scrollRange(document)
        val y = document.pageScrollTop()
        if (op == "page") return NNJSONWriter.write(mapOf("x" to 0.0, "y" to y.toDouble(), "maxX" to 0.0, "maxY" to maxY.toDouble(),
            "below" to NNPageBands.below(document).toDouble()))
        val to = min(max((args["y"] as? Double)?.toFloat() ?: return "", 0f), maxY)
        if (to == y) return ""
        val behavior = args["behavior"] as? String
        val smooth = behavior == "smooth" || (behavior != "instant" && scrollsSmoothly(document.root))
        // main's scroll first: the fill below can anchor (rows above the screen measured, CSS Scroll Anchoring), and the
        // transaction carrying that shift must land on main after the scroll, not under it (iOS: one thread, same order)
        document.delegate?.scroll(document, null, null, to, smooth, args["by"] == true)
        if (!smooth) document.scrollPageTo(to)
        return ""
    }

    /** An overflow box's scroll range, CSS px (CSSOM View: scrollLeft/scrollTop clamp to it). */
    private fun clampX(box: NNBox, x: Float) = min(x, box.contentExtent[0] - box.layoutFrame[2]).coerceAtLeast(-box.contentLeft) // rtl: negative
    private fun clampY(box: NNBox, y: Float) = min(y, box.contentExtent[1] - box.layoutFrame[3]).coerceAtLeast(0f)

    /** scrollTop/scrollLeft = / scrollTo(): an overflow box's offsets (CSS px, clamped). */
    /** `behavior` "smooth", or "auto" (scrollTop =) under `scroll-behavior: smooth`: animated, as Chrome (iOS twin). */
    private fun scrollTo(el: NNElement, document: NNDocument, x: Float?, y: Float?, duration: Float = 0f, behavior: String? = null, by: Boolean = false) {
        val box = el.box ?: return
        val carousel = el.props["\$nnCarousel"]?.obj
        if (carousel != null) { // logical offsets, a loop's past one period: main's carousel takes them (render/NNCarousel)
            val vertical = carousel["axis"]?.string == "y"
            val to = (if (vertical) y else x) ?: return
            if (duration <= 0f) document.setScrollOffset(box, if (vertical) null else to, if (vertical) to else null)
            document.delegate?.scrollCarousel(document, box, to, duration)
            return
        }
        val k = box.scriptAxes // overflow: hidden
        // a list's rows up to there measured first (virtual-lists-on-demand)
        if (y != null && box.scrollsVertically) document.revealRows((y + box.layoutFrame[3]).toDouble(), box)
        scroll(document, box, if (scrollsX(box) || k and 1 != 0) x else null, if (box.scrollsVertically || k and 2 != 0) y else null,
            behavior == "smooth" || (behavior != "instant" && scrollsSmoothly(el)), by)
    }

    /** A key the focused element left unused (keydown not prevented, no default action of its own): Chrome scrolls the
     *  nearest scroll container around it that can still move that way, the page last (also from the fixed layer; not
     *  from a sheet), smoothly: an arrow 40 px, a page key (Space, Shift-Space) the scrollport less 40 px (at least 87.5 % of it), Home / End to the
     *  top / bottom. A carousel's viewport and `overflow: hidden` boxes do not take keys. False when none moved. nn-core.
     *  In a snap container an arrow or a page key has a direction (`by`: `scroll-snap-stop: always` holds it, as Chrome
     *  158), Home / End go to a place (NNSnapScroller.snapped).
     *  iOS: NNFormsBridge.swift keyScroll (lockstep). */
    fun keyScroll(key: String, el: NNElement, document: NNDocument): Boolean {
        val dx = when (key) { "ArrowLeft" -> -40f; "ArrowRight" -> 40f; else -> 0f }
        if (dx == 0f && key !in listOf("ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End")) return false
        val by = key != "Home" && key != "End"
        fun dy(o: Float, port: Float, end: Float) = when (key) {
            "ArrowUp" -> o - 40f; "ArrowDown" -> o + 40f; "PageUp" -> o - maxOf(port * 0.875f, port - 40f, 1f); "PageDown" -> o + maxOf(port * 0.875f, port - 40f, 1f)
            "Home" -> 0f; "End" -> end; else -> o
        }
        var start: NNElement? = el // an inline element: from its nearest box
        while (start != null && start.box == null) start = start.parent
        var b: NNBox? = start?.box
        while (b != null) {
            if (b === document.positioning.fixedRoot || b === document.positioning.topRoot) break // the viewport's (Chrome)
            if ((b.scrollsVertically || scrollsX(b)) && b.owner?.props?.get("\$nnCarousel") == null) {
                val ox = document.scrollOffsetX(b); val oy = document.scrollOffset(b)
                val tx = if (scrollsX(b)) clampX(b, ox + dx) else ox
                val ty = if (b.scrollsVertically) clampY(b, dy(oy, b.layoutFrame[3], Float.MAX_VALUE)) else oy
                if (kotlin.math.abs(tx - ox) >= 0.5f || kotlin.math.abs(ty - oy) >= 0.5f) {
                    scroll(document, b, if (tx != ox) tx else null, if (ty != oy) ty else null, true, by)
                    return true
                }
            }
            if (b.parentBox == null && document.sheets.origin(b) != null) return false // a sheet's own scroll
            b = b.parentBox
        }
        val o = document.pageScrollTop()
        val ty = min(dy(o, document.env.height.toFloat(), Float.MAX_VALUE), NNPageBands.scrollRange(document))
        if (dx != 0f || kotlin.math.abs(ty - o) < 0.5f) return false
        scroll(document, null, null, ty, true, by)
        return true
    }

    /** Scrolls the page to `y` (CSS px, clamped): nn-core's copy now, main's view next (NNNavigator's segment entries). */
    fun scrollPage(document: NNDocument, y: Float) = scroll(document, null, null, y)

    /** Scrolls the page (`port` null) or an overflow box: nn-core's copy of the offset now (so geometry read right after
     *  sees it), main's view next (it reports the offset it took, NNScreen). */
    private fun scroll(document: NNDocument, port: NNBox?, x: Float?, y: Float?, smooth: Boolean = false, by: Boolean = false) {
        val ty = y?.let {
            if (port == null) min(it, NNPageBands.scrollRange(document)).coerceAtLeast(0f) else clampY(port, it)
        }
        val tx = if (port == null) null else x?.let { clampX(port, it) }
        if (ty == null && tx == null) return
        document.delegate?.scroll(document, port, tx, ty, smooth, by) // first: the anchoring a fill does lands after it (page)
        if (port == null) document.scrollPageTo(ty!!) else document.setScrollOffset(port, tx, ty)
    }

    /** getComputedStyle (forms.js): the resolved values of the properties libraries read to adapt to a box (a toast's
     *  line height, whether it is shown), as a browser serializes them; forms.js gives "" for the others.
     *  iOS: NNFormsBridge.swift computedStyle (lockstep). */
    private val spacing = mapOf("padding-top" to NNProp.paddingTop, "padding-right" to NNProp.paddingRight, "padding-bottom" to NNProp.paddingBottom,
                    "padding-left" to NNProp.paddingLeft, "margin-top" to NNProp.marginTop, "margin-right" to NNProp.marginRight,
                    "margin-bottom" to NNProp.marginBottom, "margin-left" to NNProp.marginLeft)
    private val spacingArgs = spacing.mapKeys { NNJSONWriter.write(it.key) }

    fun computedStyle(el: NNElement): Map<String, String> {
        val s = el.style ?: return emptyMap()
        fun css(v: Double) = if (v == Math.rint(v) && Math.abs(v) < 1e15) v.toLong().toString() else v.toString()
        val px = { v: Double -> css(v) + "px" }
        return linkedMapOf(
            "display" to if (el.isHidden) "none" else if (s.listItem) "list-item" else s.display,
            "position" to (s[NNProp.position].keyword ?: "static"),
            "visibility" to (s[NNProp.visibility].keyword ?: "visible"),
            "opacity" to css(s[NNProp.opacity].number ?: 1.0),
            "font-family" to (s[NNProp.fontFamily].keyword ?: "system"),
            "text-align" to (s[NNProp.textAlign].keyword ?: "start"),
            "font-size" to px(s.fontSize),
            "font-weight" to css(s.fontWeight),
            "line-height" to (s.lineHeightPx?.let(px) ?: "normal"),
            "letter-spacing" to (s[NNProp.letterSpacing].number?.let(px) ?: "normal"),
            // one per background-image layer, the list repeated (as Chrome: `fixed, fixed` for two images)
            "background-attachment" to (0 until maxOf(1, s[NNProp.backgroundImage].list?.size ?: 1))
                .joinToString(", ") { dev.nextnative.render.NNBackgroundDraw.attachment(s, it) },
            // (next-conformance-11, Next's app-css specs: computed colours as Chrome writes them)
            "color" to dev.nextnative.style.NNStyleTable.rgbText(s.color),
            "background-color" to dev.nextnative.style.NNStyleTable.rgbText(s[NNProp.backgroundColor].color ?: dev.nextnative.style.NNColor.clear),
        ).also { m ->
            // padding-* / margin-* in px (a percentage, resolved by Chrome against the containing block, and `auto` read "")
            for ((name, p) in spacing)
                s[p].number?.let { m[name] = dev.nextnative.style.NNStyleTable.shortNumber(it) + "px" }
            // border-*-width (0 without a border style, as Chrome computes it) and box-sizing: what a library sizing a box
            // from its content adds (react-textarea-autosize's rows, shims/react-textarea-autosize.js)
            for ((side, width, style) in listOf(Triple("top", NNProp.borderTopWidth, NNProp.borderTopStyle), Triple("right", NNProp.borderRightWidth, NNProp.borderRightStyle),
                    Triple("bottom", NNProp.borderBottomWidth, NNProp.borderBottomStyle), Triple("left", NNProp.borderLeftWidth, NNProp.borderLeftStyle))) {
                val none = (s[style].keyword ?: "none") in setOf("none", "hidden")
                m["border-$side-width"] = dev.nextnative.style.NNStyleTable.shortNumber(if (none) 0.0 else s[width].number ?: 0.0) + "px"
            }
            m["box-sizing"] = s[NNProp.boxSizing].keyword ?: "content-box"
        }
    }
}

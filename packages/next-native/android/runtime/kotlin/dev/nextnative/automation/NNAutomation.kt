// Agent automation, device side (SPEC §4.10), the twin of ios/Runtime/Automation/NNAutomation.swift: requests arrive
// over the companion socket and act on the screen's native DOM on nn-core through the same paths as a user (pressed
// state, click bubbling and the link default, the page's ScrollView). Node ids are `n<index>` in document order; they
// stay valid while the page's structure does. Frames are window coordinates in CSS px (dp): `[x, y, w, h]`.
// Debug builds only. Methods: tree, tap, type, dialog, scroll, screenshot, navigate, back, reload, logs, and the
// inspector's inspect, dom, box, highlight, inspector (NNInspect; the in-app panel: dev/NNInspectorPanel).
//
// The screen is the one on top of the navigator's stack (app/NNNavigator): a tapped link pushes a screen and the next
// request acts on it; `back` pops it. A tap clicks through the document (NNDocument.click: bubbling into JS, then the
// defaults: links, labels, submit buttons); `type` types into the form control (forms/NNControl) as the keyboard does.

package dev.nextnative.automation

import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.Choreographer
import android.view.PixelCopy
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNNavigator
import dev.nextnative.app.NNScreen
import dev.nextnative.dev.NNDevClient
import dev.nextnative.dev.NNDevErrorWeb
import dev.nextnative.dev.NNDevLog
import dev.nextnative.dev.NNHighlight
import dev.nextnative.dev.NNInspectorOverlay
import dev.nextnative.dev.NNInspectorPanel
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.forms.NNControl
import dev.nextnative.js.NNIslandScreen
import dev.nextnative.js.NNIslands
import dev.nextnative.js.NNJSONWriter
import dev.nextnative.js.NNWebDialog
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNControlView
import dev.nextnative.render.NNImages
import dev.nextnative.runtime.MainActivity
import dev.nextnative.style.NNMaterial
import dev.nextnative.style.NNProp
import java.io.ByteArrayOutputStream
import java.util.IdentityHashMap

object NNAutomation {
    class Failure(message: String) : Exception(message)

    private val main = Handler(Looper.getMainLooper())

    /** The page's scroll position and the window around it (main → nn-core), in px; `hit`: what a finger at the
     *  request's `{x, y}` touches (the screen's own hit test, app/NNInput: the top layer, sheets, the fixed layer, then
     *  the page, each view where it is drawn: stuck, scrolled, transformed, clipped); `covered`: nothing of a sheet's
     *  content, but the sheet covers the point (its scrim, its handle); `web`: a web island's page in its overlay layer
     *  takes the point (NNWebOverlayHost: a portal or fixed box drawn there, or the island's box). */
    internal class View(val scrollY: Int, val left: Int, val top: Int, val width: Int, val height: Int, val density: Float,
                        val hit: dev.nextnative.app.NNInput.Hit? = null, val covered: Boolean = false, val web: Boolean = false) {
        /** The viewport's origin in the window (CSS px): what the tree's frames and the inspector's boxes start from. */
        val x: Double get() = left / density.toDouble()
        val y: Double get() = top / density.toDouble()
    }

    /** Input that a page's alert()/confirm()/prompt() may answer early, and that waits while one is open (iOS's). */
    private val input = setOf("tap", "type", "longpress", "slide", "scroll", "navigate", "back", "forward", "dismiss", "reload")

    /** Runs `method`; `reply(ok, result or error message)` is called once, on any thread.
     *  alert()/confirm()/prompt() (js/NNWebDialog) park nn-core until answered, as browsers block the page's JS: input
     *  that opens one is answered `{ok, route, dialog: {kind, message, defaultValue}}` as soon as it is up, other input
     *  is refused until `dialog {accept, text?}` answers it, and `tree` names it (without nodes: nn-core, which owns
     *  the DOM, waits for the answer), as browser automation makes a test handle a page's dialog. */
    fun perform(method: String, params: Map<String, Any?>, reply0: (Boolean, Any?) -> Unit) {
        val open = NNWebDialog.current
        if (method == "dialog") { main.post { answerDialog(params, reply0) }; return }
        if (open != null) when (method) {
            in input -> return reply0(false, "${open.kind}(${NNJSONWriter.write(open.message)}) is open: answer it with `dialog` (accept or dismiss) first")
            "tree" -> return reply0(true, mapOf("route" to NNNavigator.top?.route, "nodes" to emptyList<Any>(), "dialog" to open.json))
            "logs", "screenshot" -> return run(method, params, reply0) // neither needs nn-core
        }
        // a dialog that opens while the request waits for nn-core (a timer's alert()) answers it at once
        val reply = earlyOnDialog(reply0) { info ->
            when (method) {
                in input -> true to mapOf("ok" to true, "route" to NNNavigator.top?.route, "dialog" to info.json)
                "tree" -> true to mapOf("route" to NNNavigator.top?.route, "nodes" to emptyList<Any>(), "dialog" to info.json)
                else -> false to "${info.kind}(${NNJSONWriter.write(info.message)}) is open: answer it with `dialog` (accept or dismiss) first"
            }
        }
        NNCore.post {
            try {
                run(method, params, reply)
            } catch (e: Failure) {
                reply(false, e.message)
            } catch (e: Throwable) {
                NNDevLog.add("error", "agent $method: $e")
                reply(false, e.toString())
            }
        }
    }

    /** `reply`, or what `early` makes of a dialog that opens first (once): the input that opened it, or a request that
     *  waited for nn-core, which waits for the answer. */
    private fun earlyOnDialog(reply: (Boolean, Any?) -> Unit,
                              early: (NNWebDialog.Info) -> Pair<Boolean, Any?> = { info -> true to mapOf("ok" to true, "route" to NNNavigator.top?.route, "dialog" to info.json) }): (Boolean, Any?) -> Unit {
        val once = java.util.concurrent.atomic.AtomicBoolean(false)
        var listener: ((NNWebDialog.Info) -> Unit)? = null
        val r = { ok: Boolean, v: Any? ->
            if (once.compareAndSet(false, true)) { listener?.let { NNWebDialog.onOpen.remove(it) }; reply(ok, v) }
        }
        listener = { info -> early(info).let { (ok, v) -> r(ok, v) } }
        NNWebDialog.onOpen.add(listener)
        return r
    }

    /** `dialog {accept?, text?}` (main): answers the open dialog (accept: OK; prompt: `text`, else the field's; false:
     *  Cancel), then replies once the page settled, or with the next dialog if the page opens another. */
    private fun answerDialog(params: Map<String, Any?>, reply: (Boolean, Any?) -> Unit) {
        val r = earlyOnDialog(reply)
        if (!NNWebDialog.answer(params["accept"] as? Boolean ?: true, params["text"] as? String)) return r(false, "no dialog is open")
        // after the JS that asked and the tasks held meanwhile (nn-core's queue keeps their order)
        NNCore.post { val s = NNNavigator.top; if (s == null) r(true, mapOf("ok" to true)) else settle(s) { r(true, ok(s)) } }
    }

    private fun screen(): NNScreen = NNDevClient.shared?.screen ?: NNNavigator.top ?: MainActivity.current?.currentScreen
        ?: throw Failure("the app has no page yet")

    private fun ok(screen: NNScreen) = mapOf("ok" to true, "route" to screen.route)

    private fun run(method: String, params: Map<String, Any?>, reply: (Boolean, Any?) -> Unit) {
        when (method) { // these work before the app has a page (a dev shell whose first bundle download failed)
            "reload" -> {
                val dev = NNDevClient.shared ?: throw Failure("reload needs the dev client")
                return dev.reloadForAgent { val s = NNDevClient.shared?.screen; if (s == null) reply(true, mapOf("ok" to true)) else settle(s) { reply(true, ok(s)) } }
            }
            "logs" -> return reply(true, mapOf("entries" to NNDevLog.entries(params["since"]?.let(::number))))
            "screenshot" -> { screenshot(params, reply); return }
            // the dev button's Highlight (dev/NNHighlight): `{on?, tap?: [x, y] dp}` → its counts, labels and card
            "outline" -> { main.post {
                val a = MainActivity.current ?: return@post reply(false, "outline: no activity")
                (params["on"] as? Boolean)?.let { NNHighlight.set(a, it) }
                val d = a.resources.displayMetrics.density
                main.postDelayed({ // nn-core classified, main drew
                    val tap = (params["tap"] as? List<*>)?.map { number(it ?: 0.0) }
                    if (tap != null && tap.size == 2) NNHighlight.explain(tap[0].toFloat() * d, tap[1].toFloat() * d)
                    main.postDelayed({ reply(true, NNHighlight.info) }, if (tap != null) 300L else 0L)
                }, 700)
            }; return }
        }
        val screen = screen()
        // the deferred step's failures answer the request too (thrown on nn-core outside perform's catch, they crashed the app)
        fun view(then: (View) -> Unit) = viewThen(reply, params["x"], params["y"], then)
        when (method) {
            "tree" -> view { v -> reply(true, tree(screen, v, params["visibleOnly"] == true)) }
            // the page's accessibility tree as dom/NNAccessibility.dump prints it (Swift prints the same)
            "a11y" -> reply(true, mapOf("route" to screen.route, "tree" to dev.nextnative.dom.NNAccessibility.dump(screen.document)))
            // keyboard focus and live regions (dom/NNFocus, dom/NNLiveRegions): `{announce?, key?: "Tab" | "Enter" | " ",
            // shift?}` → the focused element, its states, the Tab order, and what live regions announced since the last call
            "focus" -> {
                (params["announce"] as? Boolean)?.let { dev.nextnative.dom.NNLiveRegions.forced = it }
                val d = screen.document
                (params["key"] as? String)?.let { k ->
                    if (k == "Tab") dev.nextnative.dom.NNFocus.move(d, params["shift"] != true) else dev.nextnative.dom.NNFocus.key(k, params["shift"] == true, d)
                }
                settle(screen) {
                    d.flush()
                    val log = dev.nextnative.dom.NNLiveRegions.log.toList()
                    dev.nextnative.dom.NNLiveRegions.log.clear()
                    reply(true, dev.nextnative.dom.NNFocus.describe(d) + mapOf("announced" to log, "route" to screen.route))
                }
            }
            "tap" -> view { v ->
                val x = params["x"]
                val y = params["y"]
                // a sheet's scrim or handle (no page content there): a finger's tap, which the sheet takes (the scrim
                // dismisses it), as iOS's agent hands UIKit's dimming view a tap; a web island's page in its overlay layer
                // there (a portal, a fixed box: above the native page, NNInput's hit test does not see it) likewise
                if (x != null && y != null && (v.covered || v.web)) return@view finger(number(x), number(y)) { settle(screen) { reply(true, ok(screen)) } }
                if (x != null && y != null) {
                    // nothing there (the page below its content): a finger's tap, which NNInput gives the root while an
                    // overlay is open (its outside press) or the document listens (iOS: NNDocument.pressedBelowContent)
                    val el = at(screen, v) ?: return@view finger(number(x), number(y)) { settle(screen) { reply(true, ok(screen)) } }
                    // a web island's page there: a finger's tap, which its WebView takes as a real touch
                    if (el.web != null) return@view finger(number(x), number(y)) { settle(screen) { reply(true, ok(screen)) } }
                    tap(screen, v, el)
                    return@view settle(screen) { reply(true, ok(screen)) }
                }
                // text / testid in a web island's page when the native page has no exact match (or names the island itself)
                val native = try { target(screen, params) } catch (e: Failure) { null }
                val wanted = (params["text"] as? String)?.lowercase()
                val exact = native != null && native.web == null && (wanted == null || text(native)?.lowercase() == wanted)
                val islands = if (exact || (wanted == null && params["testid"] == null)) emptyList() else indexed(screen.document).mapNotNull { it.second.web }
                if (islands.isNotEmpty()) return@view webTap(screen, islands, params) { tapped ->
                    when {
                        tapped -> settle(screen) { reply(true, ok(screen)) }
                        native == null -> reply(false, try { target(screen, params); "" } catch (e: Failure) { e.message })
                        else -> { tap(screen, v, native); settle(screen) { reply(true, ok(screen)) } }
                    }
                }
                tap(screen, v, native ?: target(screen, params))
                settle(screen) { reply(true, ok(screen)) }
            }
            "type" -> {
                val el = target(screen, params)
                val text = params["text"] as? String ?: ""
                el.web?.let { web -> // a web island's field (island.js `type`), as on iOS
                    main.post {
                        val page = web.view ?: return@post reply(false, "type: the web island has no page yet")
                        page.type(text)
                        NNCore.post { settle(screen) { reply(true, ok(screen)) } }
                    }
                    return
                }
                val c = control(el) ?: throw Failure("type: no text field or select at the target")
                if (c.kind == NNControl.SELECT) {
                    if (!c.choose(text)) throw Failure("type: the select has no option \"$text\"")
                    screen.document.flush()
                    settle(screen) { reply(true, ok(screen)) }
                } else if (c.kind == NNControl.DATE || c.kind == NNControl.COLOR) { // as if the dialog had set this value (wire format; "": Clear)
                    if (c.kind == NNControl.DATE) c.picked(text) else c.colorPicked(text)
                    screen.document.flush()
                    settle(screen) { reply(true, ok(screen)) }
                } else if (c.kind == NNControl.FILE) { // files on the device (paths the app can read), copied as a picker's
                    dev.nextnative.forms.NNPickers.choose(c, text.split('|'))
                    settle(screen) { reply(true, ok(screen)) }
                } else main.post {
                    // keystrokes into the field's EditText on main: its watcher counts them and posts each edit here
                    val v = MainActivity.current?.screenView?.let { findControlView(it, c) }
                    if (v == null) reply(false, "type: the field has no view on screen")
                    else { v.type(text); NNCore.post { settle(screen) { reply(true, ok(screen)) } } }
                }
            }
            "scroll" -> main.post {
                val page = MainActivity.current?.screenView?.page ?: return@post reply(false, "no page view")
                val d = page.resources.displayMetrics.density
                val content = page.getChildAt(0)?.height ?: 0
                val max = maxOf(0, content + page.paddingTop + page.paddingBottom - page.height)
                page.scrollTo(page.scrollX, (page.scrollY + number(params["dy"] ?: 0.0) * d).toInt().coerceIn(0, max))
                reply(true, mapOf("ok" to true, "y" to page.scrollY / d.toDouble()))
            }
            "navigate" -> {
                val path = params["path"] as? String ?: throw Failure("navigate: missing path")
                if (params["hard"] == true) { // a deep link to the running app, as iOS's
                    main.post {
                        NNNavigator.route(path, "/")?.let { NNNavigator.openDeepLink(it) }
                        NNNavigator.endAnimations()
                        val s = NNNavigator.top ?: screen
                        NNCore.post { settle(s) { reply(true, ok(s)) } }
                    }
                    return
                }
                val dev = NNDevClient.shared ?: throw Failure("navigate needs the dev client")
                dev.navigate(path) {
                    main.post {
                        NNNavigator.endAnimations()
                        val s = NNNavigator.top ?: screen
                        NNCore.post { settle(s) { reply(true, ok(s)) } }
                    }
                }
            }
            "back" -> main.post {
                if (!NNNavigator.back()) return@post reply(false, "back: already at the first screen")
                NNNavigator.endAnimations()
                val s = NNNavigator.top ?: return@post reply(true, mapOf("ok" to true))
                NNCore.post { settle(s) { reply(true, ok(s)) } }
            }
            // a tooltip's or context menu's trigger (dom/NNOverlays.longPress): what a long-press does, the finger lifted at once
            "longpress" -> {
                val el = target(screen, params)
                val r = screen.document.overlays.rectInViewport(el)
                if (!screen.document.overlays.longPress(el, r?.let { it[0] + it[2] / 2 } ?: 0f, r?.let { it[1] + it[3] / 2 } ?: 0f)) {
                    throw Failure("longpress: ${el.tag} opens no tooltip or context menu")
                }
                screen.document.overlays.longPressEnded()
                screen.document.flush()
                settle(screen) { reply(true, ok(screen)) }
            }
            // a Base UI slider (dom/NNSliders) or an <input type=range>: a finger down and up at `to` (0–1) of its length
            "slide" -> {
                val el = target(screen, params)
                val to = number(params["to"] ?: 0.5).toFloat()
                val range = control(el)?.takeIf { it.kind == NNControl.RANGE }
                if (range != null) { range.slid(to, false); range.slid(to, true) }
                else {
                    val slider = screen.document.sliders.controlOf(el) ?: throw Failure("slide: ${el.tag} is not in a slider")
                    screen.document.sliders.simulate(slider, to)
                }
                screen.document.flush()
                settle(screen) { reply(true, ok(screen)) }
            }
            // the inspector (SPEC §13; NNInspect): records for agents, DOM and overlay for the companion's DevTools server
            "inspect" -> {
                if (params["pick"] == true) { // the next tap in inspect mode
                    main.post {
                        val a = MainActivity.current ?: return@post reply(false, "inspect: no activity")
                        startPicking(a) { el, v -> if (el == null) reply(false, "inspect mode was closed before an element was picked") else record(screen, el, v, reply) }
                    }
                    return
                }
                view { v -> record(screen, located(screen, v, params), v, reply) }
            }
            "dom" -> view { v -> reply(true, dom(screen, v, params)) }
            "box" -> view { v ->
                val box = NNInspect.boxModel(located(screen, v, params), screen.document, v.x, v.y)
                    ?: throw Failure("the node has no box")
                reply(true, box.json)
            }
            "highlight" -> view { v ->
                val el = if (params["hide"] == true) null else located(screen, v, params)
                highlight(screen, el, v) { reply(true, ok(screen)) } // drawn: a screenshot next shows it
            }
            "inspector" -> main.post {
                val a = MainActivity.current ?: return@post reply(false, "inspector: no activity")
                (params["observe"] as? Boolean)?.let { observe(it) }
                (params["pick"] as? Boolean)?.let { if (it) startPicking(a, null) else stopPicking(a) }
                (params["tap"] as? List<*>)?.map { number(it) }?.takeIf { it.size == 2 }?.let { pickTap?.invoke(it[0], it[1]) }
                params["scroll"]?.let { NNInspectorPanel.scrollBy(number(it)) } // the panel's text
                if (params["open"] == true) NNInspectorPanel.openSelected() // its </> button
                if (params["copy"] == true) NNInspectorPanel.onCopy?.invoke() // its copy button
                (params["copied"] as? Map<*, *>)?.let { NNInspectorPanel.copied(it["error"] as? String) } // the companion's answer
                if (params["parent"] == true) selectParent { reply(true, ok(screen)) } else NNCore.post { reply(true, ok(screen)) }
            }
            else -> throw Failure("unknown method $method")
        }
    }

    // MARK: tree

    /** `{route, source, renderedAt?, nodes: [{id, tag, text?, className?, href?, frame?, events?, island?, children}],
     *  js, overlay?}`. */
    private fun tree(screen: NNScreen, v: View, visibleOnly: Boolean): Map<String, Any?> {
        val elements = indexed(screen.document)
        val ids = IdentityHashMap<NNElement, String>()
        val frames = IdentityHashMap<NNElement, DoubleArray>()
        for ((id, el) in elements) { ids[el] = id; frame(screen, el, v)?.let { frames[el] = it } }
        val webReasons = NNJSON.asObject(NNJSON.asObject(screen.bundle.manifest["web"])?.get("modules"))
        val ww = v.width / v.density.toDouble()
        val wh = v.height / v.density.toDouble()
        fun included(el: NNElement): Boolean {
            if (!visibleOnly) return true
            val f = frames[el] ?: return false
            return f[0] < ww && f[1] < wh && f[0] + f[2] > 0 && f[1] + f[3] > 0
        }
        /** Element children that are part of the output (for visibleOnly, the nearest included descendants). */
        fun children(el: NNElement): List<String> = el.flowChildren.filter { !it.isText }.flatMap { c -> if (included(c)) listOf(ids[c]!!) else children(c) }
        val nodes = elements.filter { included(it.second) }.map { (id, el) ->
            val node = LinkedHashMap<String, Any?>()
            node["id"] = id
            node["tag"] = el.tag
            text(el)?.let { node["text"] = it }
            if (el.className.isNotEmpty()) node["className"] = el.className
            el.props["data-testid"]?.string?.let { node["testid"] = it } // as iOS's
            el.href?.let { node["href"] = it }
            frames[el]?.let { f -> node["frame"] = f.map { Math.round(it * 10) / 10.0 } }
            val events = (el.props["\$events"] as? NNValue.Arr)?.items?.mapNotNull { (it as? NNValue.Str)?.value }
            if (!events.isNullOrEmpty()) node["events"] = events
            el.island?.let { node["island"] = it.client.modulePath ?: it.client.id }
            el.box?.table?.let { node["table"] = NNInspect.table(el, it) }
            el.virtual?.let { node["virtual"] = mapOf("rows" to it.rowCount, "built" to it.builtCount) }
            val native = LinkedHashMap<String, Any?>()
            el.style?.let { s ->
                for ((k, v) in s.native) if (el.parent?.style?.native?.get(k) != v) native[k] = v
                if (s.material.kind != NNMaterial.Kind.NONE) native["material"] = s.material.summary
            }
            // SPEC §10.1: how an overlay is presented and why (`native.presentation`), and its state (`overlay`)
            if (el.tag == "nn-overlay") screen.document.sheets.inspection(el)?.let { node["overlay"] = it; native["presentation"] = it["presentation"] }
            if (native.isNotEmpty()) node["native"] = native
            el.web?.let { node["web"] = it.automationInfo(webReasons?.get(it.module) as? String ?: "") } // web/
            node["children"] = children(el)
            node
        }
        val dev = NNDevClient.shared
        val out = LinkedHashMap<String, Any?>()
        out["route"] = screen.route
        out["source"] = dev?.source ?: "embedded"
        dev?.renderedAt?.let { out["renderedAt"] = it }
        out["nodes"] = nodes
        out["js"] = NNIslands.agentInfo
        // the visible stack's pages and how each was opened (iOS's `history`: route + entry)
        out["history"] = NNNavigator.entriesForTests.map { e -> mapOf("route" to e.substringBeforeLast(' '), "entry" to e.substringAfterLast(' ')) }
        NNWebDialog.current?.let { out["dialog"] = it.json } // opened since the request came
        dev?.overlay?.text?.let { out["overlay"] = it }
        dev?.overlay?.let { out["dev"] = it.info + (if (NNHighlight.isOn) mapOf("highlight" to NNHighlight.info) else emptyMap()) } // the dev button (dev/NNDevOverlay)
        return out
    }

    /** Elements of the page in document order with their automation ids. */
    private fun indexed(document: NNDocument): List<Pair<String, NNElement>> {
        val out = ArrayList<Pair<String, NNElement>>()
        fun walk(el: NNElement) {
            if (el.isText) return
            out.add("n${out.size}" to el)
            el.flowChildren.forEach(::walk) // ::before / ::after boxes too (tag "::before", "::after")
        }
        document.root?.let(::walk)
        return out
    }

    /** The element's box in window CSS px, or the union of its children's (an element without a box of its own:
     *  `display: contents`, the island wrappers); null for content laid out inside text. Scroll offsets of inner
     *  overflow containers are not applied. */
    private fun frame(screen: NNScreen, el: NNElement, v: View): DoubleArray? {
        val box = el.box
        if (box != null && !box.isReleased && box.layoutFrame[2] >= 0) {
            var x = 0.0
            var y = 0.0
            var fixed = false
            var b: dev.nextnative.dom.NNBox? = box
            while (b != null) {
                x += b.layoutFrame[0]; y += b.layoutFrame[1]
                // where main's scroll shifted a sticky box (as getBoundingClientRect has it, forms/NNFormsBridge.bounds)
                b.stickyShift?.let { if (b.style?.get(NNProp.position)?.keyword == "sticky") { x += it[0]; y += it[1] } }
                if (b === screen.document.positioning.fixedRoot) fixed = true
                val p = b.stickyParent
                // an overflow ancestor's own scroll (the page's is v.scrollY below), as getBoundingClientRect (NNFormsBridge.bounds)
                if (p != null && (p.scrollsVertically || p.scriptAxes and 2 != 0)) y -= screen.document.scrollOffset(p)
                if (p != null && (p.style?.get(NNProp.overflowX)?.keyword.let { it == "auto" || it == "scroll" } || p.scriptAxes and 1 != 0)) x -= screen.document.scrollOffsetX(p)
                b = p
            }
            val d = v.density.toDouble()
            return doubleArrayOf(v.x + x, v.y + y - (if (fixed) 0.0 else v.scrollY / d), box.layoutFrame[2].toDouble(), box.layoutFrame[3].toDouble())
        }
        val rects = el.children.filter { !it.isText }.mapNotNull { frame(screen, it, v) }
        if (rects.isEmpty()) return null
        var x0 = rects[0][0]; var y0 = rects[0][1]; var x1 = x0 + rects[0][2]; var y1 = y0 + rects[0][3]
        for (r in rects) { x0 = minOf(x0, r[0]); y0 = minOf(y0, r[1]); x1 = maxOf(x1, r[0] + r[2]); y1 = maxOf(y1, r[1] + r[3]) }
        return doubleArrayOf(x0, y0, x1 - x0, y1 - y0)
    }

    /** Text for elements that own text (a direct text child) or act on taps; whitespace collapsed. */
    private fun text(el: NNElement): String? {
        if (el.tag == "input") buttonLabel(el)?.let { return it }
        val ownsText = el.children.any { it.isText && !(it.text ?: "").isBlank() }
        if (!ownsText && el.tag != "a" && el.tag != "button" && el.props["\$events"] == null) return null
        val t = el.textContent.split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ")
        return t.ifEmpty { null }
    }

    /** An `<input type=submit|button|reset>`'s label: its value, else the browser's default ("Submit", "Reset"). */
    private fun buttonLabel(el: NNElement): String? {
        val type = el.props["type"]?.string?.lowercase() ?: ""
        if (type !in setOf("submit", "button", "reset")) return null
        val value = (el.props["value"]?.string ?: mapOf("submit" to "Submit", "reset" to "Reset")[type] ?: "")
            .split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ")
        return value.ifEmpty { null }
    }

    // MARK: inspector

    /** `{nodeId}` (DevTools), `{x, y}` (window CSS px), else `{id}` / `{testid}` / `{text}`. */
    private fun located(screen: NNScreen, v: View, params: Map<String, Any?>): NNElement {
        params["nodeId"]?.let { id ->
            return NNInspect.element(number(id).toInt(), screen.document) ?: throw Failure("no node $id on ${screen.route}")
        }
        val x = params["x"]
        val y = params["y"]
        if (x != null && y != null) return at(screen, v, sheets = true) ?: throw Failure("nothing at $x, $y")
        return target(screen, params)
    }

    /** The record, once the companion's style side table is here (fetched off nn-core, once per style table). */
    private fun record(screen: NNScreen, el: NNElement, v: View, reply: (Boolean, Any?) -> Unit) {
        NNInspect.withDebug(screen.document, screen.route, reply) { debug ->
            NNInspect.withSource(el) { // (may run in a later nn-core turn: its own catch)
                try {
                    val id = indexed(screen.document).firstOrNull { it.second === el }?.first
                    reply(true, NNInspect.inspect(el, screen, debug, id, v.x, v.y))
                } catch (e: Throwable) { reply(false, e.message ?: e.toString()) }
            }
        }
    }

    /** DevTools' DOM: `{depth?}` the document; `{nodeId, depth?}` a subtree; `{path: nodeId}` the ancestors with their
     *  children; `{nodes: [nodeId]}` each node with its children; `{x, y}` the node there and its path. */
    private fun dom(screen: NNScreen, v: View, params: Map<String, Any?>): Map<String, Any?> {
        val document = screen.document
        val depth = params["depth"]?.let { number(it).toInt() } ?: 1
        fun find(id: Any?): NNElement = NNInspect.element(number(id).toInt(), document) ?: throw Failure("no node $id")
        (params["nodes"] as? List<*>)?.let { nodes ->
            return mapOf("route" to screen.route, "nodes" to nodes.mapNotNull { id ->
                if (number(id).toInt() == 1) NNInspect.document(screen, 1) else NNInspect.element(number(id).toInt(), document)?.let { NNInspect.domNode(it, 1) }
            })
        }
        params["path"]?.let { id -> val el = find(id); return mapOf("node" to NNInspect.domNode(el, 0), "path" to NNInspect.path(el)) }
        val x = params["x"]
        val y = params["y"]
        if (x != null && y != null) {
            val el = at(screen, v, sheets = true) ?: throw Failure("nothing at $x, $y")
            return mapOf("node" to NNInspect.domNode(el, 0), "path" to NNInspect.path(el))
        }
        params["nodeId"]?.let { id -> if (number(id).toInt() != 1) return NNInspect.domNode(find(id), depth) }
        return NNInspect.document(screen, depth)
    }

    /** The box-model overlay on `el` (null: hidden), nn-core → main. */
    private fun highlight(screen: NNScreen, el: NNElement?, v: View, drawn: (() -> Unit)? = null) {
        val box = el?.let { NNInspect.boxModel(it, screen.document, v.x, v.y) }
        val rects = box?.let { b -> b.margin + b.border + b.padding + b.content }
        val label = if (el != null && box != null) "${NNInspect.describe(el).drop(1).dropLast(1)}  ${Math.round(box.border[2])} × ${Math.round(box.border[3])}" else null
        main.post {
            MainActivity.current?.let { NNInspectorOverlay.show(it, rects, label) }
            // the frame after the next one has drawn it
            if (drawn != null) Choreographer.getInstance().postFrameCallback { Choreographer.getInstance().postFrameCallback { NNCore.post(drawn) } }
        }
    }

    /** Inspect mode's element (`inspector {parent}`), nn-core. */
    private var selected: NNElement? = null
    /** Inspect mode's tap handler (main): window CSS px. */
    private var pickTap: ((Double, Double) -> Unit)? = null
    /** An agent's `inspect {pick}` waiting for the next pick (main). */
    private var onPick: ((NNElement?, View) -> Unit)? = null

    /** The three-finger long press (NNInspectorPanel.Touches), main: inspect mode on or off. */
    fun toggleInspector() {
        val a = MainActivity.current ?: return
        if (pickTap != null) stopPicking(a) else startPicking(a, null)
    }

    /** Highlight turned on (dev/NNHighlight), main: inspect mode off, its panel closed. */
    fun stopInspector() {
        val a = MainActivity.current ?: return
        if (pickTap != null) stopPicking(a)
    }

    /** ↑ (the panel, `inspector {parent}`), main: the selected element's parent, past the nodes that are no DOM elements. */
    private fun selectParent(done: (() -> Unit)? = null) = NNCore.post {
        val sel = selected
        val screen = NNNavigator.top
        var p = sel?.parent // server children of an island, a route segment's boundary: not DOM elements
        while (p != null && (p.tag == "nn-slot" || p.tag == "nn-segment") && p.parent != null) p = p.parent
        if (p == null || screen == null) { done?.invoke(); return@post }
        viewThen({ _, _ -> done?.invoke() }) { v -> select(screen, p, v); done?.invoke() }
    }

    /** Inspect mode on (main): each tap selects what is under it; `pick` gets the next one (null: closed first). */
    private fun startPicking(a: MainActivity, pick: ((NNElement?, View) -> Unit)?) {
        NNHighlight.set(a, false) // exclusive modes, as on iOS
        if (pick != null) { onPick?.invoke(null, currentView()); onPick = pick }
        NNInspectorPanel.onParent = { selectParent() }
        NNInspectorPanel.onCopy = { NNCore.post { selected?.let { el -> main.post { NNInspectorPanel.copy(NNInspect.nodeId(el)) } } } }
        NNInspectorPanel.onClose = { MainActivity.current?.let { stopPicking(it) } }
        NNInspectorPanel.start(a)
        if (pickTap != null) return
        val tap: (Double, Double) -> Unit = { x, y ->
            val v = currentView(x, y)
            NNCore.post {
                val s = NNNavigator.top ?: return@post
                val el = at(s, v, sheets = true) ?: return@post
                select(s, el, v)
                main.post { onPick?.let { p -> onPick = null; NNCore.post { p(el, v) } } }
            }
        }
        pickTap = tap
        NNInspectorOverlay.pick(a, tap)
    }

    /** Inspect mode off (main); a waiting agent pick gets nothing. */
    private fun stopPicking(a: MainActivity) {
        pickTap = null
        NNInspectorOverlay.pick(a, null)
        NNInspectorPanel.close()
        onPick?.let { p -> onPick = null; val v = currentView(); NNCore.post { p(null, v) } }
        NNCore.post { selected = null; main.post { NNInspectorOverlay.show(a, null, null) } }
    }

    /** nn-core: the selected element is highlighted, and DevTools (observing) selects it too. */
    private fun select(screen: NNScreen, el: NNElement, v: View) {
        selected = el
        highlight(screen, el, v)
        // the panel (inspect mode is on): the element's tag at once, its record when built
        val border = NNInspect.boxModel(el, screen.document, v.x, v.y)?.border
        val title = NNInspect.describe(el)
        main.post {
            val a = MainActivity.current ?: return@post
            if (pickTap == null) return@post
            val generation = NNInspectorPanel.selecting(a, title, border)
            NNCore.post { record(screen, el, v) { ok, r -> main.post { NNInspectorPanel.show(generation, if (ok) r as? Map<String, Any?> else null, r?.toString()) } } }
        }
        if (observing) NNDevClient.shared?.sendToCompanion(mapOf("type" to "inspect-node", "nodeId" to NNInspect.nodeId(el)))
    }

    /** The page's scroll position and the window around it, read on main; with a window point (CSS px), its `hit`. */
    private fun currentView(x: Double? = null, y: Double? = null): View {
        val a = MainActivity.current
        val host = a?.screenView
        val d = a?.resources?.displayMetrics?.density ?: 1f
        var hit: dev.nextnative.app.NNInput.Hit? = null
        var covered = false
        var web = false
        if (host != null && x != null && y != null) {
            val o = IntArray(2).also(host::getLocationInWindow)
            val px = (x * d).toFloat() - o[0]
            val py = (y * d).toFloat() - o[1]
            hit = host.input?.hitTest(host, px, py)
            covered = hit == null && host.sheets.takes(px - host.sheets.left, py - host.sheets.top) && px >= 0 && py >= 0 && px < host.width && py < host.height
            web = hit?.view is dev.nextnative.web.NNWebOverlayHost || host.webOverlayTakes(px, py)
        }
        return View(host?.page?.scrollY ?: 0, host?.page?.paddingLeft ?: 0, host?.page?.paddingTop ?: 0,
            host?.width ?: 0, host?.height ?: 0, d, hit, covered, web)
    }

    /** A DevTools frontend is attached: report document changes (`dom-changed`), at most every 300 ms (main). */
    @Volatile private var observing = false
    private var lastSeen: Pair<NNScreen, Int>? = null

    private fun observe(on: Boolean) {
        if (on == observing) return
        observing = on
        if (on) main.postDelayed(object : Runnable {
            override fun run() {
                if (!observing) return
                NNCore.post {
                    val s = NNNavigator.top ?: return@post
                    val now = s to s.document.mutationCount
                    val last = lastSeen
                    lastSeen = now
                    if (last != null && (last.first !== now.first || last.second != now.second)) {
                        NNDevClient.shared?.sendToCompanion(mapOf("type" to "dom-changed", "document" to (last.first !== now.first), "route" to s.route))
                    }
                }
                main.postDelayed(this, 300)
            }
        }, 300) else NNCore.post { lastSeen = null }
    }

    // MARK: input

    /** `{id}` (`n12`, `@n12`, `12`), `{testid}` (`data-testid`) or `{text}`: exact text first (case-insensitive), then
     *  the innermost element containing it. */
    private fun target(screen: NNScreen, params: Map<String, Any?>): NNElement {
        val elements = indexed(screen.document)
        params["id"]?.let { raw ->
            val id = (if (raw is Double) raw.toLong().toString() else raw.toString()).removePrefix("@")
            return elements.firstOrNull { it.first == id || it.first == "n$id" }?.second ?: throw Failure("no element $raw on ${screen.route}")
        }
        (params["testid"] as? String)?.let { testid ->
            return elements.firstOrNull { it.second.props["data-testid"]?.string == testid }?.second
                ?: throw Failure("no element with data-testid \"$testid\" on ${screen.route}")
        }
        val wanted = params["text"] as? String ?: throw Failure("pass id, testid or text")
        val needle = wanted.lowercase()
        val texts = elements.map { it.second to (text(it.second)?.lowercase() ?: "") }
        return innermost(texts.filter { it.second == needle }.map { it.first })
            ?: innermost(texts.filter { it.second.contains(needle) }.map { it.first })
            ?: throw Failure("no element with text \"$wanted\" on ${screen.route}")
    }

    /** The first match (document order), or its deepest matching descendant. */
    private fun innermost(matches: List<NNElement>): NNElement? {
        var best = matches.firstOrNull() ?: return null
        for (el in matches.drop(1)) if (el.closest { it === best } != null) best = el
        return best
    }

    /** The element a finger at the request's window point would touch (`v.hit`; the innermost inline element for
     *  text), as iOS's NNInspector.element(at:): a stuck sticky header, not the content scrolled under it (tree frames
     *  in document order picked that); null over nothing of the page (outside the window, a sheet's scrim). `sheets`
     *  (the inspector): over a native sheet's scrim or handle, the sheet's element (its nn-overlay; a route sheet's
     *  boundary), as DevTools picks a dialog by its backdrop, not the page dimmed under it. */
    private fun at(screen: NNScreen, v: View, sheets: Boolean = false): NNElement? =
        v.hit?.let { screen.document.elementAt(it.box, it.x, it.y) }
            ?: if (sheets && v.covered) screen.document.sheets.topmost(route = true)?.element else null

    /** A finger's tap at a window point (CSS px): down and up through the window's views on main, then `then` on nn-core. */
    private fun finger(x: Double, y: Double, then: () -> Unit) { main.post {
        val root = MainActivity.current?.window?.decorView
        if (root != null) {
            val d = root.resources.displayMetrics.density
            val t = android.os.SystemClock.uptimeMillis()
            for (action in intArrayOf(android.view.MotionEvent.ACTION_DOWN, android.view.MotionEvent.ACTION_UP)) {
                val e = android.view.MotionEvent.obtain(t, t, action, (x * d).toFloat(), (y * d).toFloat(), 0)
                root.dispatchTouchEvent(e)
                e.recycle()
            }
        }
        NNCore.post(then)
    } }

    /** `{text}` / `{testid}` in the screen's web islands (document order; island.js `find`): scrolled into view, then a
     *  finger's tap at its centre, a real touch for the WebView (its pointer, touch, mouse and click events, as Chrome's).
     *  `done(false)` on nn-core: no island's page has it. */
    private fun webTap(screen: NNScreen, islands: List<dev.nextnative.web.NNWebIsland>, params: Map<String, Any?>, done: (Boolean) -> Unit) { main.post {
        val query = NNJSONWriter.write(if (params["testid"] != null) mapOf("testid" to params["testid"]) else mapOf("text" to params["text"]))
        val pages = islands.mapNotNull { it.view?.webView?.takeIf { w -> w.isAttachedToWindow } }
        fun centre(w: android.webkit.WebView, f: Map<String, Any?>): Pair<Double, Double> {
            val d = w.resources.displayMetrics.density.toDouble()
            val loc = IntArray(2).also(w::getLocationInWindow)
            return (loc[0] / d + number(f["x"]) + number(f["width"]) / 2) to (loc[1] / d + number(f["y"]) + number(f["height"]) / 2)
        }
        fun next(i: Int) {
            if (i >= pages.size) return NNCore.post { done(false) }
            val w = pages[i]
            w.evaluateJavascript("window.__nnWebIsland && __nnWebIsland.find(${NNJSONWriter.write(query)})") { json ->
                val f = NNJSON.asObject(runCatching { NNJSON.parse(json ?: "null") }.getOrNull()) ?: return@evaluateJavascript next(i + 1)
                // outside the page's visible part: scrolled to the middle first (a frame later, where it is now)
                val page = MainActivity.current?.screenView?.page
                val (_, cy) = centre(w, f)
                val d = w.resources.displayMetrics.density.toDouble()
                val top = page?.let { IntArray(2).also(it::getLocationInWindow)[1] / d } ?: 0.0
                val bottom = top + (page?.height ?: 0) / d
                val scroll = page != null && w.parent != null && generateSequence(w.parent) { it.parent }.any { it === page } && (cy < top || cy > bottom)
                if (scroll) page!!.scrollBy(0, ((cy - (top + bottom) / 2) * d).toInt())
                // after a scroll, found again until on screen: an island scrolling with the page (NNWebIslandView.follow)
                // scrolled its document, not its WebView, and Chromium has the new offset a few frames later
                var tries = 0
                fun tapWhenShown(f2: Map<String, Any?>) {
                    val (x, y) = centre(w, f2)
                    if (!scroll || (y in top..bottom) || ++tries > 60) return finger(x, y) { done(true) }
                    w.postOnAnimation {
                        w.evaluateJavascript("window.__nnWebIsland && __nnWebIsland.find(${NNJSONWriter.write(query)})") { again ->
                            tapWhenShown(NNJSON.asObject(runCatching { NNJSON.parse(again ?: "null") }.getOrNull()) ?: f2)
                        }
                    }
                }
                w.postOnAnimation { tapWhenShown(f) }
            }
        }
        next(0)
    } }

    /** Scrolls the element into view when it is outside the window, then presses and clicks it as a finger would. */
    private fun tap(screen: NNScreen, v: View, el: NNElement) {
        val f = frame(screen, el, v)
        val d = v.density.toDouble()
        if (f != null && (f[1] < v.top / d || f[1] + f[3] > v.height / d)) {
            val target = ((f[1] - v.top / d) * d + v.scrollY - v.height / 3.0).toInt().coerceAtLeast(0)
            main.post { MainActivity.current?.screenView?.page?.scrollTo(0, target) }
        }
        val doc = screen.document
        doc.setPressed(el, true)
        doc.setPressed(el, false)
        val payload = f?.let { mapOf("x" to it[0] + it[2] / 2, "y" to it[1] + it[3] / 2) } ?: emptyMap()
        doc.click(el, payload)
    }

    /** The form control `el` is or contains (a text field or a select first), as iOS's NNForms.type looks for it. */
    private fun control(el: NNElement): NNControl? {
        el.control?.let { if (it.kind != NNControl.CHECK && it.kind != NNControl.RADIO) return it }
        for (c in el.children) control(c)?.let { return it }
        return null
    }

    /** The view that hosts `c`'s widget (main). */
    private fun findControlView(v: android.view.View, c: NNControl): NNControlView? {
        if (v is NNControlView && v.control === c) return v
        if (v is android.view.ViewGroup) for (i in 0 until v.childCount) findControlView(v.getChildAt(i), c)?.let { return it }
        return null
    }

    // MARK: screenshot

    /** `{scale?}` (device px per CSS px, at most the screen's) → `{png}`; `{quality, fit?: [w, h], scale?}` → `{jpeg, size}`
     *  (size: the window in CSS px); `keyboard: true` when the system keyboard is up (another process's window: not in
     *  the image); `rect: [x, y, w, h]` (window CSS px): only that, without the dev tools and Next's error overlay (the inspector's
     *  copy: those over it are transparent for the two frames it takes). PixelCopy of the window, so RenderEffect blur is captured (android.md §3.2), then every other window of
     *  the app on screen over it, as the screen composites them: alert()'s and the pickers' dialogs (with their dimming),
     *  popups. */
    private fun screenshot(params: Map<String, Any?>, reply: (Boolean, Any?) -> Unit) = main.post {
        val a = MainActivity.current ?: return@post reply(false, "no activity")
        val decor = a.window.decorView
        val w = decor.width
        val h = decor.height
        if (w <= 0 || h <= 0) return@post reply(false, "the window has no size yet")
        val d = a.resources.displayMetrics.density
        val quality = params["quality"]?.let(::number)
        val fit = (params["fit"] as? List<*>)?.mapNotNull { (it as? Double) }
        var scale = (params["scale"]?.let(::number)?.toFloat()?.takeIf { it > 0 } ?: d).coerceAtMost(d)
        if (fit != null && fit.size == 2) scale = minOf(d, (fit[0] / (w / d)).toFloat(), (fit[1] / (h / d)).toFloat())
        val bw = maxOf(1, Math.round(w * scale / d))
        val bh = maxOf(1, Math.round(h * scale / d))
        val rect = (params["rect"] as? List<*>)?.map(::number)?.takeIf { it.size == 4 }
        val crop = rect?.let { android.graphics.RectF(it[0].toFloat(), it[1].toFloat(), (it[0] + it[2]).toFloat(), (it[1] + it[3]).toFloat()) }
        if (crop != null && !crop.intersect(0f, 0f, w / d, h / d)) return@post reply(false, "the rect is off screen")
        val tools = if (crop == null) emptyList() else (NNHighlight.exclude() + NNDevErrorWeb.panels(a) + listOfNotNull(NNInspectorPanel.shown, NNInspectorOverlay.shown)).filter { v ->
            val at = IntArray(2).also(v::getLocationInWindow)
            v.isShown && android.graphics.RectF.intersects(crop, android.graphics.RectF(at[0] / d, at[1] / d, (at[0] + v.width) / d, (at[1] + v.height) / d))
        }
        val bitmap = Bitmap.createBitmap(bw, bh, Bitmap.Config.ARGB_8888)
        val keyboard = android.os.Build.VERSION.SDK_INT >= 30 && decor.rootWindowInsets?.isVisible(android.view.WindowInsets.Type.ime()) == true
        // the app's other windows, bottom to top: application windows (dialogs) in the order they were added, then sub-windows
        val others = android.view.inspector.WindowInspector.getGlobalWindowViews().withIndex()
            .filter { (_, r) -> r !== decor && r.isAttachedToWindow && r.isShown && r.width > 0 && r.height > 0 }
            .sortedWith(compareBy({ (it.value.layoutParams as? android.view.WindowManager.LayoutParams)?.type ?: 0 }, { it.index })).map { it.value }
        val canvas = android.graphics.Canvas(bitmap)
        val origin = IntArray(2).also(decor::getLocationOnScreen)
        fun finish() = NNImages.io.execute {
            val out = ByteArrayOutputStream()
            val image = if (crop == null) bitmap else {
                val l = (crop.left * scale).toInt().coerceIn(0, bw - 1); val t = (crop.top * scale).toInt().coerceIn(0, bh - 1)
                Bitmap.createBitmap(bitmap, l, t, (crop.width() * scale).toInt().coerceIn(1, bw - l), (crop.height() * scale).toInt().coerceIn(1, bh - t))
            }
            if (quality != null) image.compress(Bitmap.CompressFormat.JPEG, (quality.coerceIn(0.1, 1.0) * 100).toInt(), out)
            else image.compress(Bitmap.CompressFormat.PNG, 100, out)
            val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
            val answer = if (quality != null) mapOf("jpeg" to b64, "size" to listOf(w / d.toDouble(), h / d.toDouble())) else mapOf("png" to b64)
            reply(true, if (keyboard) answer + ("keyboard" to true) else answer)
        }
        fun draw(i: Int) {
            if (i >= others.size) return finish()
            val root = others[i]
            val lp = root.layoutParams as? android.view.WindowManager.LayoutParams
            val at = IntArray(2).also(root::getLocationOnScreen)
            val place = { window: Bitmap ->
                if (lp != null && lp.flags and android.view.WindowManager.LayoutParams.FLAG_DIM_BEHIND != 0) {
                    canvas.drawColor(android.graphics.Color.argb((lp.dimAmount * 255).toInt(), 0, 0, 0))
                }
                canvas.save()
                canvas.scale(scale / d, scale / d)
                // the window's surface can be larger than its views (a dialog's shadow insets, on each side alike)
                val inset = ((window.width - root.width) / 2f).coerceAtLeast(0f) to ((window.height - root.height) / 2f).coerceAtLeast(0f)
                canvas.drawBitmap(window, at[0] - origin[0] - inset.first, at[1] - origin[1] - inset.second, null)
                canvas.restore()
                draw(i + 1)
            }
            if (android.os.Build.VERSION.SDK_INT >= 34) {
                PixelCopy.request(PixelCopy.Request.Builder.ofWindow(root).build(), { main.post(it) }) { r ->
                    if (r.status == PixelCopy.SUCCESS) place(r.bitmap) else draw(i + 1)
                }
            } else { // a software drawing of its views (no WebView, no RenderEffect: enough for the framework's dialogs)
                val window = Bitmap.createBitmap(root.width, root.height, Bitmap.Config.ARGB_8888)
                root.draw(android.graphics.Canvas(window))
                place(window)
            }
        }
        fun copy() = PixelCopy.request(a.window, bitmap, { result ->
            for (v in tools) v.alpha = 1f
            if (result != PixelCopy.SUCCESS) return@request reply(false, "PixelCopy failed ($result)")
            draw(0)
        }, main)
        if (tools.isEmpty()) return@post copy()
        for (v in tools) v.alpha = 0f
        // (two frames later the window's surface is without them)
        Choreographer.getInstance().postFrameCallback { Choreographer.getInstance().postFrameCallback { Choreographer.getInstance().postFrameCallback { copy() } } }
    }

    // MARK: helpers

    /** Reads the page's scroll position and window (and what is at `{x, y}`, when given) on main, then continues on nn-core. */
    private fun viewThen(reply: (Boolean, Any?) -> Unit, x: Any? = null, y: Any? = null, then: (View) -> Unit) = main.post {
        val v = if (x != null && y != null) currentView(number(x), number(y)) else currentView()
        NNCore.post { try { then(v) } catch (e: Failure) { reply(false, e.message) } }
    }

    /** After an action: the flush it queued on nn-core, its transaction applied on main, and the frame that shows it. */
    private fun settle(screen: NNScreen, then: () -> Unit) {
        NNCore.post { screen.afterApplied { Choreographer.getInstance().postFrameCallback { NNCore.post { then() } } } }
    }

    private fun number(v: Any?): Double = when (v) {
        is Double -> v
        is Number -> v.toDouble()
        is String -> v.toDoubleOrNull() ?: 0.0
        else -> 0.0
    }
}

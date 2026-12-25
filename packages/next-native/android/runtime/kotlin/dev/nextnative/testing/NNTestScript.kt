// Test hooks only (build-direct.mjs NN_TEST_HOOKS=1, never in an app's builds), the twin of iOS's DEBUG NNTestScript
// (ios/Runtime/JS/Testing/NNTestScript.swift): drives the visible screen from a launch extra so the OTA scenarios
// ( --platform android) put a user on the page without a human.
//   adb shell am start -n <id>/dev.nextnative.runtime.MainActivity --es NNTestScript '[{"wait":300},{"tap":"Save"}]'
// Steps: {"wait": ms} · {"waitFor": "text", "timeout": ms} · {"tap": "text"} (`"reveal": true`: scrolled into view first; press, release, click on the deepest
// element containing the text (`"exact": true`: whose whole text it is); else a native view with that text, such as the OTA Reload prompt's button) ·
// {"type": "text", "name": "field", "index"?: 0} (keystrokes into the form field with that name) · {"files": "a|b",
// "name": "field"} (files on the device picked into that file input, as a picker's) · {"swipe": 0.5 | "end"
// | "cancel"} (a back gesture through the navigator's predictive back callback, API 34+: started and held at that
// fraction, then completed or cancelled) · {"dismiss": true} (back: an open sheet or overlay; another activity over the
// app (a share chooser) is dismissed by the harness, which reads `external`) · {"snapshot": "name"} (route, page text,
// form fields by name, the status bar's icons (`statusBar`: light, dark), the navigator's pages and tabs, whether the Reload prompt shows, what is presented, `updates`: the update state and which built-in update UI shows) ·
// {"a11y": true} (the accessibility tree's dump) · {"axNodes": true} / {"axAction": {"name", "role"?, "action"}} (the platform's
// accessibility nodes as TalkBack reads them, after accessibility focus / a scroll action on the node with that name) ·
// {"axAt": [x, y]} (the node explore by touch focuses under a finger at that screen point, px) · {"hover": [[x, y], …],
// "tool"?: "stylus"} (a mouse or a pen moving over those screen points, px, 400 ms apart, then leaving) · {"focus": {"announce"?, "key"?: "Tab" | "Enter" | " ", "shift"?}} (the
// focused element, its states, the Tab order and what live regions announced: dom/NNFocus, iOS's agent `focus`) · {"tab": "/account"} (a tap on that tab's link) · {"open": "/path" or "nn-<id>://path"} (a deep link to the running app, as it opens on
// iOS) · {"agent": "back"} (the navigator's back, as the agent's) · {"agent": "navigate", "params": {"path", "hard"?}} (a
// link's navigation from the page, or with `hard` a deep link's, as the agent's) · {"agent": "scroll", "params": {"dy": dp}} (the page
// scrolled at once, as the agent's) · {"scrollFrames": {"y": dp, "id": "el", "ms"}} (Android only: a smooth page scroll to y
// and every frame's [page offset, the element's animation-matrix x] as drawn) · {"islands": true} (the web islands on screen, with a height, how many show
// their page's content, and `pending`: those in the window not shown yet) · {"islands": {"wait": ms}} (the same, once
// none is pending and their pages are drawn, at most ms: what a screenshot of web islands waits for) · {"dom": true} (the page's elements as {id, tag, attrs, children}, a form control's also
// `control` {value, checked, selectionStart / selectionEnd of a text field}, text as {tag "#text", text}: `tap` and `type` take an element's `node` (its id) instead of a text or a name) · {"eval": "js"} (a script in the islands' JS context: `value` (its JSON) or `error`, iOS's twin) · {"reloadIslands": true}
// (Android only: a new JS runtime, NNIslands.reload) · {"clock": s} (the client cache's staleness clock fixed s seconds after
// the first clock step: NNClientCache.testNow, iOS's twin) · {"prefetching": true} (Android only: how many link prefetches run's idle wait) ·
// {"inbox": true} (from here on, steps appended to the external files dir's nn-test-in.jsonl, one JSON
// object per line, run as they arrive, and each result is appended to nn-test-out.jsonl as one line). Each step's
// result is appended to the external files dir's nn-test.json. Taps, keystrokes and swipes are the
// user's input for the OTA launch window (NNDeployments.userInput), as touches are.

package dev.nextnative.testing

import android.app.Activity
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNDeployments
import dev.nextnative.app.NNDevHooks
import dev.nextnative.app.NNNavigator
import dev.nextnative.bench.NNBenchMarker
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.forms.NNForms
import dev.nextnative.js.NNIslands
import dev.nextnative.js.NNJSONWriter
import dev.nextnative.model.NNJSON
import dev.nextnative.render.NNControlView
import java.io.File

object NNTestScript {
    private val main = Handler(Looper.getMainLooper())
    private val results = ArrayList<Map<String, Any?>>()
    private var file: File? = null
    private var inboxRead = 0
    private var streaming = false
    private var clockBase: Double? = null

    // JS logs arrive on nn-core, inbox reads on main. A truncated log cannot prove the absence of a warning.
    private class Console : (Int, String) -> Unit {
        private val entries = ArrayList<Map<String, String>>()
        private var overflow = false

        @Synchronized override fun invoke(level: Int, message: String) {
            if (entries.size >= 500) { overflow = true; return }
            val source = when (level) {
                1 -> "info"
                2 -> "warning"
                3 -> "error"
                4 -> "debug"
                else -> "log"
            }
            entries.add(mapOf("source" to source, "message" to message))
        }

        @Synchronized fun snapshot(): List<Map<String, String>>? = if (overflow) null else entries.toList()
    }

    /** NNDevHooks.boot (debuggable builds that carry the test hooks): the activity's NNTestScript extra runs. */
    @JvmStatic
    fun boot() {
        NNDevHooks.testScript = { activity, json -> start(activity, json) }
        NNKeyboardTrace.boot()
    }

    private fun start(activity: Activity, json: String) {
        val steps = (try { NNJSON.asObjectList(NNJSON.parse(json)) } catch (e: Exception) { null }) ?: return
        // A private, one-launch file written by run-as. Never execute an intent extra as startup JS.
        val setup = File(activity.filesDir, "nn-test-init.json")
        if (setup.exists()) {
            val config = NNJSON.parse(setup.readText()) as Map<*, *>
            setup.delete()
            if (config["clock"] == true) {
                clockBase = android.os.SystemClock.uptimeMillis() / 1000.0
                dev.nextnative.nav.NNClientCache.testNow = clockBase
            }
            (config["cookie"] as? String)?.let {
                dev.nextnative.app.NNHttp.init(activity)
                dev.nextnative.app.NNHttp.cookies.put(java.net.URI("http://localhost/"), listOf(it))
            }
        }
        // Never replace a dev client's own listener.
        if (NNIslands.onLog == null || NNIslands.onLog is Console) {
            NNIslands.onLog = if (steps.any { it["inbox"] != null }) Console() else null
        }
        file = File(activity.getExternalFilesDir(null) ?: activity.filesDir, "nn-test.json").also { it.delete() }
        results.clear()
        inboxRead = 0
        streaming = false
        main.post { run(activity, steps, 0) }
    }

    /** The screen the hover step's mouse is over (its next move there is a move, not an enter). */
    private var mouseIn: android.view.View? = null

    private fun run(activity: Activity, steps: List<Map<String, Any?>>, i: Int) {
        val step = steps.getOrNull(i) ?: return
        val next = { delay: Long -> main.postDelayed({ run(activity, steps, i + 1) }, delay); Unit }
        // the page shown: a push whose answer is held (no content yet, hidden) has no document to read, and the user
        // still sees the page below (iOS: visibleScreen); waiting for it left every step unanswered (30 s timeouts)
        val screen = NNNavigator.shownTop
        if (screen == null || screen.document.root == null) { main.postDelayed({ run(activity, steps, i) }, 50); return }
        val result = LinkedHashMap<String, Any?>()
        result["step"] = step
        result["ms"] = NNBenchMarker.msSinceProcessStart()
        val record = { record(result) }
        when {
            step["wait"] != null -> { record(); next(NNJSON.asDouble(step["wait"])?.toLong() ?: 0) }
            step["waitFor"] is String -> {
                val text = step["waitFor"] as String
                val deadline = NNJSON.asDouble(step["deadline"]) ?: (NNBenchMarker.msSinceProcessStart() + (NNJSON.asDouble(step["timeout"]) ?: 5000.0))
                onCore { screen.document.root?.textContent?.contains(text) == true }.let { found ->
                    if (found || NNBenchMarker.msSinceProcessStart() > deadline) { result["found"] = found; record(); next(0) }
                    else main.postDelayed({ run(activity, steps.toMutableList().also { it[i] = step + ("deadline" to deadline) }, i) }, 50)
                }
            }
            step["tap"] is String -> {
                NNDeployments.userInput()
                NNNavigator.navigateGuard.userActivated() // (a tap: HTML's activation, the navigate listeners' `cancelable`)
                val text = step["tap"] as String
                val node = NNJSON.asInt(step["node"])?.toInt()
                val exact = step["exact"] == true
                val target = onCore { screen.document.root?.let { if (node != null) byId(node, it) else if (exact) deepestExact(text, it) else deepest(text, it) } }
                if (target == null) {
                    // a native view with that text; the Reload prompt's button also while a sheet covers the prompt
                    // (hidden there), as iOS's hook taps it under a presented sheet
                    val native = activity.window.decorView.let { findText(it, text) }
                        ?: findPrompt(activity.window.decorView)?.let { p -> findText(p, text, shown = false) }
                        ?: NNDeployments.dialogViewsForTests.firstNotNullOfOrNull { findText(it, text) } // the update card, G1's alert, the store's
                    if (node == null && native != null) { result["target"] = "native view"; native.performClick() }
                    else result["error"] = if (node != null) "no element $node" else "no element contains $text"
                    record(); return next(0)
                }
                result["target"] = "${target.tag}#${target.id}"
                record()
                // `reveal`: scrolled into view first when it is not (CSSOM's `nearest`), as Playwright's click does
                if (step["reveal"] == true) NNCore.post { screen.document.flushForRead(send = true); dev.nextnative.forms.NNFormsBridge.scrollIntoView(target, screen.document, "nearest", smooth = false) }
                NNCore.post { screen.document.setPressed(target, true) }
                main.postDelayed({
                    NNCore.post {
                        screen.document.setPressed(target, false)
                        screen.document.click(target, emptyMap())
                    }
                    next(0)
                }, 80)
            }
            step["fieldKey"] is String -> {
                // Page keyboard: a lost focus drops the keystroke. Never call type on an unfocused field.
                NNDeployments.userInput()
                val key = step["fieldKey"] as String
                result["fieldKey"] = key
                val el = onCore { screen.document.focusedElement }
                val view = el?.control?.let { findControl(NNNavigator.topView ?: activity.window.decorView, it) }
                val edit = view?.editText
                if (el != null && edit != null && edit.isEnabled && edit.hasFocus()) {
                    if (step["phase"] == "up") onCore {
                        if (screen.document.focusedElement === el) screen.document.dispatch("keyUp", el, mapOf("key" to key))
                    } else if (key == "Enter") view.type("\n")
                    else {
                        val apply = onCore {
                            val d = screen.document
                            if (d.focusedElement !== el) return@onCore false
                            val event = d.dispatch("keyDown", el, mapOf("key" to key))
                            event and NNDocument.PREVENT_DEFAULT == 0 && d.focusedElement === el &&
                                !NNForms.isDisabled(el) && el.props["readOnly"]?.bool != true
                        }
                        // The TextWatcher must send input/change, not another IME keyDown ("Unidentified").
                        if (apply && edit.hasFocus() && edit.isEnabled) {
                            val a = edit.selectionStart.coerceAtLeast(0)
                            val b = edit.selectionEnd.coerceAtLeast(0)
                            edit.replaying = true
                            try { edit.text.replace(minOf(a, b), maxOf(a, b), key) }
                            finally { edit.replaying = false }
                        }
                    }
                } else if (step["phase"] == "down") result["error"] = "no focused text field"
                record(); next(0)
            }
            step["type"] is String -> {
                NNDeployments.userInput()
                val name = step["name"] as? String
                val index = NNJSON.asInt(step["index"])?.toInt() ?: 0
                val node = NNJSON.asInt(step["node"])?.toInt()
                val fields = onCore { screen.document.root?.let { if (node != null) listOfNotNull(byId(node, it)) else elements(it) { e -> e.props["name"]?.string == name } } ?: emptyList() }
                val el = fields.getOrNull(if (node != null) 0 else index)
                val view = el?.control?.let { c -> findControl(NNNavigator.topView ?: activity.window.decorView, c) }
                if (view == null) result["error"] = "no field ${node ?: name}" else view.type(step["type"] as String)
                record(); next(0)
            }
            step["files"] is String -> { // files on the device picked into the file input with that name (forms/NNPickers.choose)
                val name = step["name"] as? String
                val c = onCore { screen.document.root?.let { elements(it) { e -> e.props["name"]?.string == name } }?.firstOrNull()?.control }
                if (c == null || c.kind != dev.nextnative.forms.NNControl.FILE) result["error"] = "no file input $name"
                else dev.nextnative.forms.NNPickers.choose(c, (step["files"] as String).split('|'))
                record(); next(0)
            }
            step["swipe"] != null -> {
                NNDeployments.userInput()
                result["route"] = screen.route
                if (Build.VERSION.SDK_INT < 34) result["error"] = "a held back gesture needs API 34 (predictive back)"
                else swipe(step["swipe"])
                record(); next(0)
            }
            step["dismiss"] != null -> {
                NNDeployments.userInput()
                if (dev.nextnative.js.NNWebDialog.answer(false)) result["dialog"] = "dismissed" // alert/confirm/prompt: Cancel
                else if (NNNavigator.isPresenting()) NNNavigator.back() else result["external"] = "back" // another activity: the harness
                record(); next(0)
            }
            step["snapshot"] != null -> {
                // the prompt is up (iOS: in the router's view, under whatever is presented); Android hides it while
                // something is presented: `promptShown`
                val prompt = findPrompt(activity.window.decorView)
                result["prompt"] = prompt != null
                result["promptShown"] = prompt?.isShown == true
                result["reloading"] = (prompt as? dev.nextnative.app.NNReloadPrompt)?.busy == true // a Reload tapped, its switch not yet run
                result["updates"] = NNDeployments.updatesForTests() // state, reason, banner, card, alert, handle, deferred (next-native/updates)
                result["presented"] = if (!activity.hasWindowFocus() && NNNavigator.presentedForTests.isEmpty()) "activity" else NNNavigator.presentedForTests
                result["route"] = screen.route
                dev.nextnative.js.NNWebDialog.current?.let { result["dialog"] = it.json } // alert/confirm/prompt waiting
                onCore {
                    val root = screen.document.root
                    result["text"] = root?.textContent ?: ""
                    result["fields"] = root?.let { elements(it) { e -> e.props["name"]?.string != null } }?.mapNotNull { e -> e.control?.let { (e.props["name"]?.string ?: "") to it.value } }?.toMap() ?: emptyMap<String, String>()
                    // the headings' colour / background (`:target` styling), as iOS's snapshot
                    fun rgb(c: dev.nextnative.style.NNColor?): String = if (c == null) "0,0,0,0.00" else
                        "${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${if (c.a == 1.0) "1" else String.format(java.util.Locale.US, "%.2f", c.a)}"
                    result["targets"] = root?.let { elements(it) { e -> e.tag == "h2" && e.props["id"]?.string != null } }?.associate { e ->
                        (e.props["id"]?.string ?: "") to (rgb(e.style?.get(dev.nextnative.style.NNProp.color)?.color) + " / " + rgb(e.style?.get(dev.nextnative.style.NNProp.backgroundColor)?.color))
                    } ?: emptyMap<String, String>()
                }
                // the page's scroll offset (CSS px from the top)
                activity.let { a -> (a as? dev.nextnative.runtime.MainActivity)?.screenView?.page?.let { p -> result["scrollY"] = Math.round(p.scrollY / p.resources.displayMetrics.density).toDouble() } }
                // the status bar's icons as the window asks for them (SPEC §10.5): "dark" (APPEARANCE_LIGHT_STATUS_BARS) or "light"
                if (Build.VERSION.SDK_INT >= 30) activity.window.insetsController?.let { c ->
                    result["statusBar"] = if ((c.systemBarsAppearance and android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS) != 0) "dark" else "light"
                }
                result["pages"] = NNNavigator.screens.map { it.route }
                result["entries"] = NNNavigator.entriesForTests
                if (screen.tabs != null) result["tabs"] = mapOf("current" to NNNavigator.shownTab)
                record(); next(0)
            }
            step["a11y"] != null -> { // the accessibility tree as dom/NNAccessibility.dump prints it (iOS: agent a11y)
                result["route"] = screen.route
                result["a11y"] = onCore { dev.nextnative.dom.NNAccessibility.dump(screen.document) }
                record(); next(0)
            }
            step["axNodes"] != null || step["axAction"] is Map<*, *> -> { // the platform's nodes (app/NNAccessibilityProvider), after an
                // optional action `{name, role?, action: "focus" | "forward" | "backward" | a platform action id}` and 1 s
                val host = (activity as? dev.nextnative.runtime.MainActivity)?.screenView
                val provider = host?.accessibility
                screen.accessibilityWanted() // a service asked: nn-core builds snapshots from here on
                (step["axAction"] as? Map<*, *>)?.let { a ->
                    val id = when (a["action"]) { "forward" -> android.view.accessibility.AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
                        "backward" -> android.view.accessibility.AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
                        else -> (a["action"] as? Number)?.toInt() ?: android.view.accessibility.AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS }
                    main.postDelayed({ result["performed"] = provider?.actionForTests(a["name"] as String, a["role"] as? String, id) }, 800)
                }
                main.postDelayed({
                    result["route"] = screen.route
                    result["nodes"] = provider?.nodesForTests()
                    record(); next(0)
                }, 2000)
            }
            step["hover"] == true -> { // Playwright's hover: a mouse moved to the middle of element `node` and left there,
                // through the same view dispatch as a real mouse (NNInput.hover); revealed first when it is not in view
                val node = NNJSON.asInt(step["node"])?.toInt()
                val target = onCore { screen.document.root?.let { r -> node?.let { byId(it, r) } } }
                val view = (activity as? dev.nextnative.runtime.MainActivity)?.screenView
                if (target == null || view == null) { result["error"] = "no element $node"; record(); return next(0) }
                NNCore.post { screen.document.flushForRead(send = true); dev.nextnative.forms.NNFormsBridge.scrollIntoView(target, screen.document, "nearest", smooth = false) }
                main.postDelayed({
                    val f = onCore { dev.nextnative.forms.NNFormsBridge.viewportFrame(target, screen.document) }
                    if (f == null) result["error"] = "element $node has no box" else {
                        val d = screen.bundle.fonts.density
                        val x = (f[0] + f[2] / 2) * d + view.insetLeft; val y = (f[1] + f[3] / 2) * d + view.insetTop
                        val t = android.os.SystemClock.uptimeMillis()
                        val props = arrayOf(android.view.MotionEvent.PointerProperties().apply { id = 0; toolType = android.view.MotionEvent.TOOL_TYPE_MOUSE })
                        val coords = arrayOf(android.view.MotionEvent.PointerCoords().apply { this.x = x; this.y = y })
                        val ev = android.view.MotionEvent.obtain(t, t, if (mouseIn === view) android.view.MotionEvent.ACTION_HOVER_MOVE else android.view.MotionEvent.ACTION_HOVER_ENTER,
                            1, props, coords, 0, 0, 1f, 1f, 0, 0, android.view.InputDevice.SOURCE_MOUSE, 0)
                        view.dispatchGenericMotionEvent(ev); ev.recycle(); mouseIn = view
                        result["at"] = listOf(x, y)
                    }
                    record(); next(0)
                }, 80)
            }
            step["hover"] is List<*> -> { // a mouse (`"tool": "stylus"`: a pen held above the screen) over screen points (px), 400 ms apart
                val pts = (step["hover"] as List<*>).map { p -> (p as List<*>).map { (it as Number).toFloat() } }
                val view = (activity as? dev.nextnative.runtime.MainActivity)?.screenView
                val pen = step["tool"] == "stylus"
                fun send(action: Int, p: List<Float>) {
                    val props = arrayOf(android.view.MotionEvent.PointerProperties().apply { id = 0; toolType = if (pen) android.view.MotionEvent.TOOL_TYPE_STYLUS else android.view.MotionEvent.TOOL_TYPE_MOUSE })
                    val coords = arrayOf(android.view.MotionEvent.PointerCoords().apply { x = p[0]; y = p[1] })
                    val t = android.os.SystemClock.uptimeMillis()
                    val ev = android.view.MotionEvent.obtain(t, t, action, 1, props, coords, 0, 0, 1f, 1f, 0, 0,
                        if (pen) android.view.InputDevice.SOURCE_STYLUS else android.view.InputDevice.SOURCE_MOUSE, 0)
                    view?.dispatchGenericMotionEvent(ev); ev.recycle() // (a pointer source's hover: dispatchHoverEvent)
                }
                pts.forEachIndexed { i, p -> main.postDelayed({ send(if (i == 0) android.view.MotionEvent.ACTION_HOVER_ENTER else android.view.MotionEvent.ACTION_HOVER_MOVE, p) }, i * 400L) }
                main.postDelayed({ send(android.view.MotionEvent.ACTION_HOVER_EXIT, pts.last()); result["route"] = screen.route; record(); next(0) }, pts.size * 400L)
            }
            step["axAt"] is List<*> -> { // the node TalkBack's explore by touch focuses at a screen point (px): {name, role, bounds}
                val p = (step["axAt"] as List<*>).map { (it as Number).toInt() }
                val provider = (activity as? dev.nextnative.runtime.MainActivity)?.screenView?.accessibility
                screen.accessibilityWanted()
                main.postDelayed({
                    result["route"] = screen.route
                    result["at"] = provider?.nodeAtForTests(p[0], p[1])
                    record(); next(0)
                }, 1000)
            }
            step["focus"] is Map<*, *> -> { // keyboard focus and live regions (iOS: agent focus): `{announce?, key?, shift?}`
                val p = step["focus"] as Map<*, *>
                (p["announce"] as? Boolean)?.let { dev.nextnative.dom.NNLiveRegions.forced = it }
                val key = p["key"] as? String
                val shift = p["shift"] == true
                if (key != null) NNCore.post {
                    val d = screen.document
                    if (key == "Tab") dev.nextnative.dom.NNFocus.move(d, !shift) else dev.nextnative.dom.NNFocus.key(key, shift, d)
                }
                main.postDelayed({
                    result.putAll(onCore { screen.document.flush(); dev.nextnative.dom.NNFocus.describe(screen.document) })
                    result["announced"] = dev.nextnative.dom.NNLiveRegions.log.toList()
                    dev.nextnative.dom.NNLiveRegions.log.clear()
                    result["route"] = screen.route
                    record(); next(0)
                }, 300)
            }
            step["tab"] is String -> {
                NNDeployments.userInput()
                val href = step["tab"] as String
                val link = onCore { screen.document.root?.let { elements(it) { e -> e.tag == "a" && e.props["href"]?.string == href }.lastOrNull() } }
                if (link == null) result["error"] = "no tab $href" else NNCore.post { screen.document.click(link, emptyMap()) }
                result["target"] = href
                record(); next(0)
            }
            step["open"] is String -> {
                // `nn-<id>://product/77` or a path: a deep link to the running app (NNNavigator.openDeepLink), as iOS's
                val link = step["open"] as String
                val path = if (link.contains("://")) NNNavigator.deepLinkRoute(android.net.Uri.parse(link), activity.packageName) else NNNavigator.route(link, "/")
                if (path == null) result["error"] = "not a link of the app: $link" else NNNavigator.openDeepLink(path)
                record(); next(0)
            }
            step["agent"] == "forward" -> { // the agent's forward: the page's next same-document entry, else the page a back left
                NNDeployments.userInput()
                if (!NNNavigator.forward()) result["error"] = "forward: nothing ahead"
                record(); next(0)
            }
            step["agent"] == "navigate" -> { // the agent's navigate (iOS NNAutomation): a soft navigation, `hard`: a deep link's
                NNDeployments.userInput()
                val p = step["params"] as? Map<*, *>
                val path = p?.get("path") as? String
                if (path == null) result["error"] = "navigate: missing path"
                else if (p["hard"] == true) NNNavigator.openDeepLink(path) else NNNavigator.navigate(screen, path, false)
                record(); next(0)
            }
            step["agent"] == "scroll" -> { // the agent's scroll (NNAutomation): the page by `params.dy` (dp), at once
                val page = dev.nextnative.runtime.MainActivity.current?.screenView?.page
                val dy = NNJSON.asDouble((step["params"] as? Map<*, *>)?.get("dy")) ?: 0.0
                if (page == null) result["error"] = "no page view" else {
                    val d = page.resources.displayMetrics.density
                    val max = maxOf(0, (page.getChildAt(0)?.height ?: 0) + page.paddingTop + page.paddingBottom - page.height)
                    page.scrollTo(page.scrollX, (page.scrollY + dy * d).toInt().coerceIn(0, max))
                    result["agent"] = mapOf("ok" to true, "y" to page.scrollY / d.toDouble())
                }
                record(); next(0)
            }
            step["islands"] != null -> { // the web islands on screen and how many show their page's content (iOS's twin);
                // `pending`: islands in the window not shown yet. With
                // {"islands": {"wait": ms}} it answers once none is pending and Chromium drew them (or after ms):
                // a fixed settle shot blank islands on a loaded emulator
                val wait = NNJSON.asDouble((step["islands"] as? Map<*, *>)?.get("wait")) ?: 0.0
                val deadline = NNJSON.asDouble(step["deadline"]) ?: (NNBenchMarker.msSinceProcessStart() + wait)
                // the screen's islands not mounted, or their commit not laid out yet, count one; an island whose view is not
                // made yet counts while its element has a box (a virtual list's row far away: until `wait` runs out)
                val (settling, islands) = onCore {
                    (!dev.nextnative.js.NNIslands.mounted(screen) || screen.document.commitPending) to
                        (screen.document.root?.let { r -> elements(r) { it.web?.isReleased == false } } ?: emptyList()).map { it.web!! to (it.box != null) }
                }
                val pending = (if (settling) 1 else 0) + islands.count { (island, boxed) -> island.view?.loading ?: boxed }
                if (pending > 0 && NNBenchMarker.msSinceProcessStart() < deadline) {
                    main.postDelayed({ run(activity, steps.toMutableList().also { it[i] = step + ("deadline" to deadline) }, i) }, 50); return
                }
                val shown = dev.nextnative.web.NNWebIslandView.live.filter { it.onScreen() }
                result["onScreen"] = shown.size
                result["showing"] = shown.count { it.showsContent }
                result["pending"] = pending
                val drawn = islands.mapNotNull { it.first.view }.filter { wait > 0 && pending == 0 && it.distanceToScreen() == 0 }
                if (drawn.isEmpty()) { record(); next(0); return }
                var left = drawn.size
                var answered = false
                val answer = { if (!answered) { answered = true; result["drawnMs"] = NNBenchMarker.msSinceProcessStart(); record(); next(0) } }
                drawn.forEach { it.afterPageDrawn { if (--left == 0) answer() } }
                main.postDelayed({ answer() }, maxOf(0.0, deadline - NNBenchMarker.msSinceProcessStart()).toLong() + 100)
            }
            step["agent"] == "back" -> { // the agent's back (iOS NNAutomation): the navigator's
                NNDeployments.userInput()
                if (!NNNavigator.back()) result["error"] = "back: already at the first screen"
                NNNavigator.endAnimations()
                record(); next(0)
            }
            step["scrollFrames"] is Map<*, *> -> { // {"scrollFrames": {"y": dp, "id": "el", "ms": 1500}}: the page's smooth
                // scroll to y (its computeScroll, as a fling's), then per frame for ms the page's offset and the x translation
                // of the element with that id (its animation matrix), both dp, as the frame drew them: read at the next
                // frame's start (juno-gap-scroll-driven-animations-fix: a scroll-driven box in step with the page)
                val a = step["scrollFrames"] as Map<*, *>
                val page = dev.nextnative.runtime.MainActivity.current?.screenView?.page
                val box = onCore { screen.document.root?.let { r -> elements(r) { it.props["id"]?.string == a["id"] }.firstOrNull()?.box } }
                val view = box?.view
                if (page == null || view == null) { result["error"] = "no page view or no view for #${a["id"]}"; record(); next(0); return }
                val d = page.resources.displayMetrics.density.toDouble()
                val frames = ArrayList<List<Double>>()
                val end = System.nanoTime() + ((NNJSON.asDouble(a["ms"]) ?: 1500.0) * 1e6).toLong()
                val m = FloatArray(9)
                page.smoothScrollTo(page.scrollX, ((NNJSON.asDouble(a["y"]) ?: 0.0) * d).toInt())
                android.view.Choreographer.getInstance().postFrameCallback(object : android.view.Choreographer.FrameCallback {
                    override fun doFrame(t: Long) {
                        (view.animationMatrix ?: android.graphics.Matrix()).getValues(m)
                        frames.add(listOf(page.scrollY / d, m[android.graphics.Matrix.MTRANS_X] / d))
                        if (System.nanoTime() < end) android.view.Choreographer.getInstance().postFrameCallback(this)
                        else { result["frames"] = frames; record(); next(0) }
                    }
                })
            }
            step["inbox"] != null -> { // steps as a harness appends them (complete lines only), polled every 50 ms
                streaming = true
                val text = try { File(file?.parentFile, "nn-test-in.jsonl").readText() } catch (e: Exception) { "" }
                val lines = text.split('\n').dropLast(1) // (the last piece is unterminated)
                val fresh = lines.drop(inboxRead).mapNotNull { try { NNJSON.parse(it) as? Map<String, Any?> } catch (e: Exception) { null } }
                inboxRead = maxOf(inboxRead, lines.size)
                main.postDelayed({ run(activity, fresh + step, 0) }, if (fresh.isEmpty()) 50L else 0L)
            }
            step["reloadIslands"] != null -> { // a new JS runtime for the screen (NNIslands.reload: the restart a dev
                // reload or an OTA adoption does): the old one's sockets and requests end with it (web-realtime-apis)
                result["ms"] = onCore { dev.nextnative.js.NNIslands.reload(screen) }
                record(); next(0)
            }
            step["logs"] != null -> {
                val console = NNIslands.onLog as? Console
                val logs = console?.snapshot()
                if (logs != null) result["logs"] = logs
                else result["error"] = if (console == null) "console capture unavailable" else "console capture overflow"
                record(); next(0)
            }
            step["eval"] is String -> { // a script in the islands' JS context (nn-core), as iOS's
                val js = "(function(){try{var v=(0,eval)(" + NNJSONWriter.write(listOf(step["eval"])) + "[0]);return JSON.stringify({value:v===undefined?null:v})}catch(e){return JSON.stringify({error:String(e)})}})()"
                val out = onCore { if (dev.nextnative.js.NNIslands.engine != null) dev.nextnative.js.NNIslands.callJS("eval", js) else false }
                val o = (out as? String)?.let { try { NNJSON.parse(it) as? Map<*, *> } catch (e: Exception) { null } }
                if (o == null) result["error"] = if (out == false) "no JS context" else "eval failed"
                else { result["value"] = o["value"]; o["error"]?.let { result["error"] = it } }
                record(); next(0)
            }
            step["computedStyle"] is Number -> {
                val node = (step["computedStyle"] as Number).toInt()
                val style = onCore {
                    screen.document.flushForRead()
                    screen.document.root?.let { byId(node, it) }?.let {
                        dev.nextnative.forms.NNFormsBridge.computedStyle(dev.nextnative.js.NNIslandScreen.lentChild(it) ?: it)
                    }
                }
                if (style == null) result["error"] = "no element $node" else result["style"] = style
                record(); next(0)
            }
            step["pageOffset"] != null -> {
                result["scrollY"] = onCore {
                    screen.document.flushForRead(send = false)
                    screen.document.pageScrollTop().toDouble()
                }
                record(); next(0)
            }
            step["dom"] != null -> { // the page's elements: {id, tag, attrs, children} (text: {tag "#text", text}), iOS's twin
                // Read the generation, stream state and tree in the same turn. A reload can commit between turns.
                onCore {
                    val id = step["lookupId"] as? String
                    if (id != null && screen.document.element(id) == null) screen.document.revealServerRow(id)
                    result["dom"] = screen.document.root?.let { withHead(dump(it), dev.nextnative.model.NNHeadItem.forDocument(screen.head)) }
                    // A launch waiting state is a complete *placeholder* tree even when
                    // the route response hasn't produced its first rows (NNLaunch.HOLD_MS).
                    result["complete"] = screen.source != "loading" && screen.payload?.isComplete == true
                    result["route"] = screen.route
                    result["reloadGeneration"] = screen.reloadGeneration
                    result["documentURL"] = screen.documents.url
                }
                record(); next(0)
            }
            step["url"] != null -> {
                result["documentURL"] = onCore { screen.documents.url }
                record(); next(0)
            }
            step["clearCookies"] != null -> {
                val jar = dev.nextnative.app.NNHttp.cookies
                jar.removeAll()
                result["cleared"] = jar.all().isEmpty()
                record(); next(0)
            }
            step["network"] is Boolean -> {
                val online = step["network"] as Boolean
                onCore { NNIslands.callJS("__nnWebEvent", "network", NNJSONWriter.write(mapOf("online" to online))) }
                result["online"] = online
                record(); next(0)
            }
            step["clock"] is Number -> { // the client cache's clock fixed at `clock` seconds after the first clock step
                // (Playwright's page.clock: install / setFixedTime / fastForward), iOS's twin
                val base = clockBase ?: (android.os.SystemClock.uptimeMillis() / 1000.0).also { clockBase = it }
                dev.nextnative.nav.NNClientCache.testNow = base + (step["clock"] as Number).toDouble()
                result["clock"] = step["clock"]
                record(); next(0)
            }
            step["prefetching"] != null -> { result["prefetching"] = dev.nextnative.app.NNPrefetch.running; record(); next(0) }
            else -> { result["error"] = "unknown step"; record(); next(0) }
        }
    }

    /** A back gesture held at `phase` (a fraction), or completed ("end") or cancelled ("cancel"), through the callback
     *  the navigator registered (API 34+). */
    @android.annotation.TargetApi(34)
    private fun swipe(phase: Any?) {
        val cb = NNNavigator.backCallbackForTests as? android.window.OnBackAnimationCallback ?: return
        when (phase) {
            "end" -> cb.onBackInvoked()
            "cancel" -> cb.onBackCancelled()
            else -> {
                val f = NNJSON.asDouble(phase)?.toFloat() ?: return
                cb.onBackStarted(android.window.BackEvent(0f, 1000f, 0f, android.window.BackEvent.EDGE_LEFT))
                cb.onBackProgressed(android.window.BackEvent(f * 1000, 1000f, f, android.window.BackEvent.EDGE_LEFT))
            }
        }
    }

    /** Runs `f` on nn-core and waits for its result (main; the DOM is nn-core's). While nn-core waits for an
     *  alert()/confirm()/prompt() answer (js/NNWebDialog) it cannot run `f`, and nothing changes the DOM: `f` runs
     *  here (main's wait polls for that, as the dialog may block nn-core after `f` was posted). */
    private fun <T> onCore(f: () -> T): T {
        if (dev.nextnative.js.NNWebDialog.isOpen) return f()
        val latch = java.util.concurrent.CountDownLatch(1)
        var out: Result<T>? = null
        val claimed = java.util.concurrent.atomic.AtomicBoolean(false)
        NNCore.post { if (claimed.compareAndSet(false, true)) { out = runCatching(f); latch.countDown() } }
        val deadline = android.os.SystemClock.uptimeMillis() + 10_000
        while (!latch.await(20, java.util.concurrent.TimeUnit.MILLISECONDS)) {
            if (dev.nextnative.js.NNWebDialog.isOpen && claimed.compareAndSet(false, true)) return f()
            if (android.os.SystemClock.uptimeMillis() < deadline) continue
            val core = Thread.getAllStackTraces().entries.firstOrNull { it.key.name == "nn-core" }?.value?.take(12)?.joinToString(" < ")
            throw IllegalStateException("nn-core did not answer in 10 s ($core)")
        }
        return out!!.getOrThrow() // (a null result is an answer: nothing found)
    }

    private fun byId(id: Int, el: NNElement): NNElement? {
        if (el.id == id) return el
        for (c in el.children) byId(id, c)?.let { return it }
        return null
    }

    /** `dom`'s shape (iOS's twin): string, number and true props as attributes (className → class, htmlFor → for;
     *  `data-` / `aria-` booleans as "true" / "false"), a
     *  style object as "name: value; …". */
    /** The dump with the page's head (inert elements, SPEC §4.2) as <html>'s first child and the inert <body> elements
     *  at <body>'s end; their ids (from 1 900 000 000) are their places in the head list. iOS's twin. */
    @Suppress("UNCHECKED_CAST")
    private fun withHead(html: Map<String, Any?>, head: List<dev.nextnative.model.NNHeadItem>): Map<String, Any?> {
        fun node(i: Int): Map<String, Any?> = mapOf("id" to 1_900_000_000 + i, "tag" to head[i].node.tag, "attrs" to head[i].plain["attrs"], "order" to head[i].plain["order"],
            "children" to if (head[i].text.isEmpty()) emptyList() else listOf(mapOf("tag" to "#text", "text" to head[i].text)))
        val children = (html["children"] as? List<Map<String, Any?>> ?: emptyList()).toMutableList()
        val b = children.indexOfFirst { it["tag"] == "body" }
        if (b >= 0) children[b] = children[b] + ("children" to (children[b]["children"] as? List<Any?> ?: emptyList()) + head.indices.filter { head[it].inBody }.map(::node))
        children.add(0, mapOf("id" to 1_899_999_999, "tag" to "head", "attrs" to emptyMap<String, String>(), "children" to head.indices.filter { !head[it].inBody }.map(::node)))
        return html + ("children" to children)
    }

    private fun dump(el: NNElement): Map<String, Any?> {
        if (el.isText) return mapOf("tag" to "#text", "text" to (el.text ?: ""))
        val attrs = LinkedHashMap<String, String>()
        fun plain(v: dev.nextnative.model.NNValue?): String? = when (v) {
            is dev.nextnative.model.NNValue.Str -> v.value
            is dev.nextnative.model.NNValue.Number -> if (v.value % 1.0 == 0.0 && Math.abs(v.value) < 1e15) v.value.toLong().toString() else v.value.toString()
            else -> null
        }
        for ((k, v) in el.props) {
            if (k == "children" || k.startsWith("$")) continue
            val name = when (k) { "className" -> "class"; "htmlFor" -> "for"; else -> k }
            when {
                // (a `data-` / `aria-` boolean is "true" / "false" in the DOM, React DOM's serialization; next-conformance-2)
                v is dev.nextnative.model.NNValue.Bool -> if (name.startsWith("data-") || name.startsWith("aria-")) attrs[name] = v.value.toString() else if (v.value) attrs[name] = ""
                v is dev.nextnative.model.NNValue.Obj && k == "style" -> attrs[name] = v.members.entries.mapNotNull { (n, x) -> plain(x)?.let { "$n: $it" } }.joinToString("; ")
                else -> plain(v)?.let { attrs[name] = it }
            }
        }
        if (el.isHidden) attrs["hidden"] = "" // (a kept boundary's content while its fallback shows: React's display: none)
        val out = linkedMapOf<String, Any?>("id" to el.id, "tag" to el.tag, "attrs" to attrs, "children" to el.children.map { dump(it) })
        // a form control's live state (an uncontrolled field's typed text is in no prop): Playwright's inputValue / isChecked
        el.control?.let { c ->
            val state = linkedMapOf<String, Any?>("value" to c.value, "checked" to c.checked)
            if (c.isText) { state["selectionStart"] = c.selectionStart; state["selectionEnd"] = c.selectionEnd }
            out["control"] = state
        }
        return out
    }

    private fun deepest(text: String, el: NNElement): NNElement? {
        if (el.isText || !el.textContent.contains(text)) return null
        for (c in el.children) deepest(text, c)?.let { return it }
        return el
    }

    /** `"exact": true`: the deepest element whose whole text is `text` (a button "Update" under a heading "Update to continue"). */
    private fun deepestExact(text: String, el: NNElement): NNElement? {
        if (el.isText || !el.textContent.contains(text)) return null
        for (c in el.children) deepestExact(text, c)?.let { return it }
        return el.takeIf { it.textContent.trim() == text }
    }

    private fun elements(el: NNElement, match: (NNElement) -> Boolean): List<NNElement> =
        (if (!el.isText && match(el)) listOf(el) else emptyList()) + el.children.flatMap { elements(it, match) }

    private fun findText(v: View, text: String, shown: Boolean = true): View? {
        if (v is TextView && v.text?.toString() == text && (v.isShown || !shown)) return v
        if (v is ViewGroup) for (i in 0 until v.childCount) findText(v.getChildAt(i), text, shown)?.let { return it }
        return null
    }

    private fun findPrompt(v: View): View? {
        if (v is dev.nextnative.app.NNReloadPrompt) return v
        if (v is ViewGroup) for (i in 0 until v.childCount) findPrompt(v.getChildAt(i))?.let { return it }
        return null
    }

    private fun findControl(v: View, c: dev.nextnative.forms.NNControl): NNControlView? {
        if (v is NNControlView && v.control === c) return v
        if (v is ViewGroup) for (i in 0 until v.childCount) findControl(v.getChildAt(i), c)?.let { return it }
        return null
    }

    private val writer = java.util.concurrent.Executors.newSingleThreadExecutor()

    private fun record(result: Map<String, Any?>) {
        val f = file ?: return
        if (streaming) {
            val line = NNJSONWriter.write(result) + "\n"
            writer.execute { try { File(f.parentFile, "nn-test-out.jsonl").appendText(line) } catch (e: Exception) {} }
            return
        }
        results.add(result)
        val text = NNJSONWriter.write(results)
        writer.execute { try { f.writeText(text) } catch (e: Exception) {} }
    }
}

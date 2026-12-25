// Web islands on Android (SPEC §12), the twin of ios/Runtime/WebIslands/NNWebIslands.swift: client components that
// need a DOM render in an android.webkit.WebView hosted in their `nn-web` element's box (NNWebIslandView). Every page
// is `https://appassets.androidplatform.net/__nn/web/index.html` (the host Android reserves for app content), served by
// shouldInterceptRequest: `/__nn/web/*` from the bundle's web/ files (dev: the companion), Next font URLs from
// its fonts/ (the TTFs Android bundles for next/font's WOFF2 urls), other paths from its public/ files, else the app's
// server through the runtime's HTTP stack (NNHttp: its cookies, `x-nn-runtime`), as the website's own urls.
// shouldInterceptRequest gets no request bodies: the page hands each body of a request to its origin to the shell over
// the bridge first (src/runtime/webview/bodies.js: fetch, XMLHttpRequest, form POSTs), keyed by the request's
// `x-nn-body` header (a form navigation: by `__nnBody` in its URL, taken out), and `forward` sends it with that body. Redirects are
// followed here (a WebResourceResponse cannot be one), as URLSession follows them on iOS: 307/308 resend the body; one to
// another origin is not served (its document would be the page's origin:).
// Only the page's own requests (its Origin and, but for GET/HEAD, its body's key; a GET/HEAD with its Referer) go as the page's: a frame's (an embed, a
// sandboxed frame: Origin `null`, no Referer) reach the server as a browser sends them to another site, with their own
// Origin and no cookies.
//
// One WebView per island, as one WKWebView per island on iOS; every WebView of the app shares Chromium's one renderer
// process (iOS needs window.open for that). The bridge: the page posts JSON to a MessagePort the shell hands its main
// frame once the page loaded (postWebMessage to this origin only, so iframes cannot reach the island's function props);
// the shell calls `__nnWebIsland.*` over that port too (send: bound to the document, never evaluateJavascript, which
// runs in whatever document the WebView shows by then). Main thread only.
//
// The first WebView of the process is the expensive one (Chromium's engine starts on main: 35-50 ms on the emulator,
// 226-286 ms on a Redmi 15C, §9.1): an island's view makes its WebView after the
// frame that shows its transaction and after the launch screen's islands commit (NNWebIslandView.apply,
// NNWebShell.afterLaunch), at launch as for a push, so neither is held up by it. An app with web islands warms Chromium
// off the critical path: WebView's provider and native library load on a
// background thread after the launch screen's first frame, and its engine starts on main (where it must) at the first
// idle after the launch screen's islands commit, no slide running (no page; Chromium starts its renderer process with
// it: on the emulator +33 MiB app PSS, most of it the WebView APK's mapped code, + an 11 MiB renderer). A push's first island then
// costs a later WebView's few ms; before the warm ran, its WebView waits for the slide's end. The manifest's
// `web.preload: "idle"` loads one page after the launch screen's islands are on screen instead, as on iOS. Apps and
// screens without web islands never touch WebView. The renderer is Chromium's, shared with every other WebView of the
// app (an SDK's, an app module's): it is never ended from here (terminate() kills the app through any WebView that does
// not handle onRenderProcessGone). Once no WebView is left on it, Chromium waives its priority (a cached app's: the
// system reclaims it under memory pressure); the default policy keeps it as important as the app while islands exist
// (RENDERER_PRIORITY_WAIVED would make a visible island's renderer as killable). When it ends, the islands get new
// pages (onRenderProcessGone).

package dev.nextnative.web

import android.annotation.SuppressLint
import dev.nextnative.model.waitLikeChrome
import android.content.Context
import android.content.pm.ApplicationInfo
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import dev.nextnative.app.NNBundle
import dev.nextnative.app.NNCore
import dev.nextnative.js.NNJSONWriter
import dev.nextnative.app.NNHttp
import dev.nextnative.app.NNNavigator
import dev.nextnative.app.NNPayloadFile
import dev.nextnative.app.NNRuntime
import dev.nextnative.bench.NNBenchMarker
import dev.nextnative.model.NNJSON
import java.io.ByteArrayInputStream
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.IdentityHashMap

object NNWebIslands {
    const val HOST = "appassets.androidplatform.net"
    const val ORIGIN = "https://$HOST"
    const val PAGE_PATH = "/__nn/web/index.html"
    private const val TAG = "next-native"

    /** The bundle whose web islands run, and dev's companion (NNWebShell). Read on Chromium's threads too. */
    val bundle: NNBundle? get() = NNWebShell.bundle
    private val devOrigin: String? get() = NNWebShell.devOrigin

    private val main = Handler(Looper.getMainLooper())
    // main
    /** A page loaded (or loading) for the next island: the idle preload's. */
    private val spares = ArrayDeque<WebView>()
    private val ready = IdentityHashMap<WebView, Boolean>()
    private val owners = IdentityHashMap<WebView, NNWebIslandView>()
    private val ports = IdentityHashMap<WebView, WebMessagePort>()
    /** WebViews whose main frame shows the island page's own document (served from the bundle, dev: the companion;
     *  never the app's server): only these reach native (SPEC §12 "Bridge"). Granted when that document commits
     *  (onPageStarted), revoked when any other does (a form's POST answer, a redirect, a history step); the page's port
     *  is the only way in, posted to that document once it loaded (connect) and closed with the revocation. iOS:
     *  NNWebIslands.swift `granted`. */
    private val granted = java.util.Collections.newSetFromMap(IdentityHashMap<WebView, Boolean>())

    /** Native may call into `w`'s document (props, replies, cookies, storage, window events). Main. */
    fun admits(w: WebView): Boolean = w in granted
    private var preloadAsked = false

    private var created = 0
    /** WebView could not be created (no WebView package): web islands stay empty. */
    private var unavailable = false
    val available: Boolean get() = !unavailable

    /** A WebView of an island's page has been created in this process (for the timings: the first is the expensive one). */
    val started: Boolean get() = created > 0

    /** `web.preload: "idle"` (the manifest): one page loads after the launch screen's islands are on screen, if none was
     *  asked for yet. `dev`: whatever `web.preload` says, as soon as the dev client has a bundle with web islands (its
     *  start on a cached one, a bundle check that brought one): the page loads while the islands download and run, and
     *  the first island takes it (dev-island-latency; iOS preloadIfIdle(dev:)). Main. */
    fun preloadIfIdle(context: Context, dev: Boolean = false) {
        val web = NNJSON.asObject(bundle?.manifest?.get("web")) ?: return
        if (preloadAsked || created > 0 || (!dev && web["preload"] != "idle")) return
        preloadAsked = true
        NNWebTimings.mark("preloadStart")
        main.post { if (spares.isEmpty() && created == 0) newPage(context)?.let { spares.addLast(it) } }
    }

    // MARK: warm: Chromium's start off the critical path

    private var providerAsked = false
    private var providerLoaded = false
    private var engineAsked = false
    private var engineWarm = false
    /** Chromium's engine runs in this process (a WebView was made, or warmEngine ran): a new WebView costs a few ms of
     *  main, not Chromium's start. Main. */
    val engineStarted: Boolean get() = created > 0 || engineWarm

    /** Loads WebView's provider (its APK's classes) and Chromium's native library on a background thread
     *  (CookieManager.getInstance: thread-safe, starts nothing on main), then lets warmEngine go. Main. */
    fun warmProvider() {
        if (providerAsked || created > 0) return
        providerAsked = true
        Thread({
            val t0 = SystemClock.elapsedRealtimeNanos()
            try { CookieManager.getInstance() } catch (e: Throwable) {} // no usable WebView: newPage finds out
            NNWebTimings.set("warmProviderMs", (SystemClock.elapsedRealtimeNanos() - t0) / 1e6)
            NNWebTimings.mark("warmProviderAt")
            main.post { providerLoaded = true; if (engineAsked) engineWhenIdle() }
        }, "nn-web-warm").start()
    }

    /** Starts Chromium's engine where it has to start, on main (WebSettings.getDefaultUserAgent starts it and its
     *  renderer process, no page), after the background step, when main is idle and the screen is still: the first
     *  island's WebView then costs what a later one does. Called once the launch screen's islands are on screen
     *  (NNWebShell.settle). Main. */
    fun warmEngine(context: Context) {
        if (engineAsked || created > 0 || unavailable) return
        engineAsked = true
        val app = context.applicationContext ?: context
        warmContext = app
        (context as? android.app.Activity ?: NNNavigator.activity)?.window?.decorView?.viewTreeObserver
            ?.let { it.addOnDrawListener(drawn); drawObserver = it }
        if (!providerAsked) warmProvider() else if (providerLoaded) engineWhenIdle()
    }
    private var warmContext: Context? = null

    // The engine's step blocks main ~30 ms on the emulator, ~100 ms on a low-end phone (the Redmi 15C): it waits for a
    // still screen, STILL_MS without a touch or a drawn frame and no finger down (a drag, a fling, a slide, an
    // animation), retried after the rest of that time; given up after STILL_TRIES (an endless animation: the first
    // island then starts Chromium itself, as with no warm).
    private const val STILL_MS = 200L
    private const val STILL_TRIES = 150
    private var stillTries = 0
    private var touchDown = false
    private var touchAt = 0L
    private var drawAt = 0L
    private var drawObserver: android.view.ViewTreeObserver? = null
    private val drawn = android.view.ViewTreeObserver.OnDrawListener { drawAt = SystemClock.uptimeMillis() }

    /** A touch in the activity's window (MainActivity.dispatchTouchEvent), until the engine runs. Main. */
    fun touched(ev: android.view.MotionEvent) {
        if (engineStarted) return
        touchAt = SystemClock.uptimeMillis()
        touchDown = ev.actionMasked != android.view.MotionEvent.ACTION_UP && ev.actionMasked != android.view.MotionEvent.ACTION_CANCEL
    }

    private fun engineWhenIdle(): Unit = Looper.myQueue().addIdleHandler {
        if (engineStarted || unavailable) return@addIdleHandler false.also { stopWatching() }
        val wait = if (touchDown || NNNavigator.sliding) STILL_MS
                   else maxOf(touchAt, drawAt) + STILL_MS - SystemClock.uptimeMillis()
        if (wait > 0) {
            if (++stillTries <= STILL_TRIES) main.postDelayed({ engineWhenIdle() }, wait) else stopWatching()
            return@addIdleHandler false
        }
        stopWatching()
        val t0 = SystemClock.elapsedRealtimeNanos()
        try { WebSettings.getDefaultUserAgent(warmContext) } catch (e: Throwable) { return@addIdleHandler false }
        engineWarm = true
        NNWebTimings.set("warmEngineMs", (SystemClock.elapsedRealtimeNanos() - t0) / 1e6)
        NNWebTimings.mark("warmEngineAt")
        if (stillTries > 0) NNWebTimings.set("warmEngineWaits", stillTries)
        false
    }
    private fun stopWatching() {
        drawObserver?.takeIf { it.isAlive }?.removeOnDrawListener(drawn)
        drawObserver = null
    }

    /** A page is waiting for an island (the idle preload's). Main. */
    val hasSpare: Boolean get() = spares.isNotEmpty()

    /** MainActivity.onDestroy: a spare page made with `a` goes with it (kept, it held `a` for the process and the next
     *  activity's first island would have shown a WebView of the ended one; that island makes its own page). Main. */
    fun activityDestroyed(a: android.app.Activity) {
        for (w in spares.filter { it.context === a }) { spares.remove(w); pageRetries.remove(w); forget(w) }
        if (spares.isEmpty()) spareLacks.clear()
    }

    /** The WebView for an island's view: the preloaded page, else a new one. `ready`: its page has loaded. Main. */
    fun webView(owner: NNWebIslandView): Pair<WebView, Boolean>? {
        preloadAsked = true
        val spare = spares.removeFirstOrNull()?.also { NNWebTimings.set("spareUsed", true) }
        if (spare != null && spareLacks.isNotEmpty()) {
            val lacking = owner.renders(spareLacks) // its page would run without them: loads the new one
            if (lacking) reloadSpare(spare) else owner.outdated.addAll(spareLacks)
            NNWebTimings.set("spareLacked", if (lacking) "reloaded" else "kept")
            spareLacks.clear()
        }
        val w = spare ?: newPage(owner.context) ?: return null
        owners[w] = owner
        return w to (ready[w] == true)
    }

    // MARK: the page pool: every page is a document with the whole web
    // islands bundle in Chromium's one renderer (~14 MB each on the emulator; base-ui-docs' 36 demos lost the renderer
    // over and over, the window black). Islands on screen always have a page; others only up to MAX_PAGES in all,
    // nearest first; a page more than a screen away goes back when a nearer island needs one (its island keeps its box
    // and mounts again, with its props, when it comes near: its own state starts over, as a virtualized list's rows).

    const val MAX_PAGES = 12
    private val islandViews = java.util.Collections.newSetFromMap(java.util.WeakHashMap<NNWebIslandView, Boolean>())
    private var rebalanceQueued = false
    private var scrollObserver: android.view.ViewTreeObserver? = null
    private val scrolled = android.view.ViewTreeObserver.OnScrollChangedListener { queueRebalance() }

    /** An island's view has a spec (its transactions). Main. */
    fun register(v: NNWebIslandView) {
        if (islandViews.add(v)) queueRebalance()
        val o = v.viewTreeObserver
        if (o.isAlive && o !== scrollObserver) {
            scrollObserver?.takeIf { it.isAlive }?.removeOnScrollChangedListener(scrolled)
            o.addOnScrollChangedListener(scrolled)
            scrollObserver = o
        }
    }

    fun unregister(v: NNWebIslandView) {
        if (islandViews.remove(v)) queueRebalance()
    }

    /** The island whose page reported a focused element last (focus.js), until it reports none. Main. */
    @Volatile private var focusedIsland: java.lang.ref.WeakReference<NNWebIslandView>? = null

    /** The island of `document` whose page has focus (dom/NNFocus.move: Tab goes on inside it). Any thread. */
    fun focusedIn(document: dev.nextnative.dom.NNDocument): NNWebIslandView? = focusedIsland?.get()?.takeIf { it.island.document === document }

    fun focused(v: NNWebIslandView, on: Boolean) {
        if (on) focusedIsland = java.lang.ref.WeakReference(v) else if (focusedIsland?.get() === v) focusedIsland = null
    }

    /** A click on native content (NNDocument.click; any thread): the focused island page's element blurs (SPEC §12:
     *  one page's focus rule, as Chrome's tap outside a field), its keyboard with it. */
    fun nativeClick() {
        if (focusedIsland == null) return // (read off main: a stale answer only costs one post)
        main.post { focusedIsland?.get()?.blurPage(); focusedIsland = null }
    }

    /** A page for `v` now: it is on screen, or the pool has room. Main. */
    fun mayAttach(v: NNWebIslandView): Boolean = (owners.size + spares.size < MAX_PAGES || v.onScreen() || v === unsized) && !holdFar(v)

    /** An island more than a screen away waits while islands on or near the screen are not shown (at most
     *  FAR_WAIT_MS): every island page loads and runs in WebView's one renderer process, so a docs page's eight demo
     *  islands loading at once left the one on screen at 0 px for 10+ s under load (corpus-resweep-3 §7 #13,
     *  android-island-input). An island not shown (out of the window, or in a `visibility: hidden` / gone box:
     *  MAX_VALUE) is not held: rebalance never ranks one without a page, so nothing would give it one later (it got
     *  one at once before holdFar, keeping its room for when its box is shown). Main. */
    private fun holdFar(v: NNWebIslandView): Boolean {
        val screen = v.rootView.height
        val d = v.distanceToScreen()
        if (d <= screen || d == Int.MAX_VALUE) return false
        val now = SystemClock.uptimeMillis()
        if (v.farSince == 0L) { v.farSince = now; main.postDelayed({ queueRebalance() }, FAR_WAIT_MS) }
        return now - v.farSince < FAR_WAIT_MS && islandViews.any { it !== v && it.wantsPage && !it.shown && it.distanceToScreen() <= screen }
    }
    private const val FAR_WAIT_MS = 4000L
    private var unsized: NNWebIslandView? = null

    /** An island went out of sight: its page goes if it still is after AWAY_MS (NNWebIslandView.releaseAway; a back
     *  gesture's peek keeps it). Main. iOS NNWebIslands.away. */
    const val AWAY_MS = 3000L
    fun awayLater(v: NNWebIslandView) { main.postDelayed({ v.releaseAway() }, AWAY_MS) }
    fun onMain(r: () -> Unit) { main.post(r) }
    /** The app's activity is started (appVisible). Main. */
    var appShown = true
        private set
    // (no spare page after a release, unlike iOS: a page made while the old renderer has not ended yet keeps it alive,
    // the released page's memory with it: juno-map-memory-skeptic §4.1, the same pid at 266 MiB; the island gets a page
    // when it is shown again, rebalance)

    fun queueRebalance() {
        if (rebalanceQueued || islandViews.isEmpty()) return
        rebalanceQueued = true
        main.post { rebalance() }
    }

    /** The nearest islands have the pages: on screen always, then up to MAX_PAGES; a page more than a screen away goes
     *  back for a nearer island. Islands that never asked yet keep their own path (NNWebIslandView.apply: after the
     *  launch and Chromium's start). Main. */
    private fun rebalance() {
        rebalanceQueued = false
        val screen = NNNavigator.activity?.window?.decorView?.height ?: return
        // pages of islands out of the window (a parked screen's: MAX_VALUE) rank farthest, so a pushed screen's get theirs
        val ranked = islandViews.filter { it.wantsPage }.map { it to it.distanceToScreen() }.filter { it.second != Int.MAX_VALUE || it.first.hasPage }.sortedBy { it.second }
        for ((v, d) in ranked) v.preRaster(d <= screen) // pages near the screen rasterize whole (NNWebIslandView.preRaster)
        if (ranked.size <= MAX_PAGES && ranked.none { it.first.pooled }) return // (an island gone while it waited: its page goes with it)
        val keep = HashSet<NNWebIslandView>()
        // on screen with a height: always; then the nearest (an island of no height yet, its page not loaded, is not known
        // to be on screen: 36 of them start at the screen's top)
        var room = MAX_PAGES - ranked.count { it.first.onScreen() }
        for ((v, _) in ranked) if (v.onScreen() || room-- > 0) keep.add(v)
        // pages go back from the farthest: those more than a screen away, and as many as islands on screen without one
        // need (an island near the screen, or of no height yet, takes a free page only)
        var short = ranked.count { it.first.onScreen() && !it.first.hasPage } - (MAX_PAGES - owners.size - spares.size)
        for ((v, d) in ranked.asReversed()) if (v !in keep && v.hasPage && !v.inOverlay && d > 0 && (d > screen || short-- > 0)) v.releaseToPool()
        for ((v, _) in ranked) if (v in keep && v.pooled && (v.onScreen() || owners.size + spares.size < MAX_PAGES) && !holdFar(v)) v.attachFromPool()
        for ((v, _) in ranked) if (v.pooled && !v.hasPage) v.island.reserveHeight() // as tall as its module's last page
        // a full pool still gives one page at a time (none loading) to an island at the screen of no height yet, its
        // module's not known (13+ distinct islands on a screen would wait for ever)
        if (owners.keys.all { ready[it] == true }) ranked.firstOrNull { (v, d) -> d == 0 && v.pooled && v.height <= 1 }?.first?.let { unsized = it; it.attachFromPool(); unsized = null }
    }

    /** A window event (src/runtime/window-events.js) of a page, or of native JS (`from` null): native JS and the other
     *  ready pages dispatch it, in the order sent. Main. iOS windowEvent. */
    fun windowEvent(json: String, from: NNWebIslandView?) {
        if (from != null) NNCore.post { dev.nextnative.js.NNIslands.web?.emitIslandEvent(json) }
        for ((w, owner) in IdentityHashMap(owners)) if (owner !== from && ready[w] == true) send(w, "__nnWebIsland.event", listOf(json))
    }

    /** Native JS's localStorage writes ({key, value}) for the pages' storage, which they share: one ready page takes
     *  them (the others get Chromium's `storage` event); kept, the last per key, until a page is ready. Main. */
    private val storageWrites = ArrayList<Pair<String?, String>>()
    fun nativeStorageWritten(key: String?, json: String) {
        if (key == null) storageWrites.clear() else storageWrites.removeAll { it.first == key }
        storageWrites.add(key to json)
        sendStorageWrites()
    }
    private fun sendStorageWrites() {
        val page = (spares + owners.keys).firstOrNull { ready[it] == true } ?: return
        for ((_, json) in storageWrites) send(page, "__nnWebIsland.storage", listOf(json))
        storageWrites.clear()
    }

    // MARK: sessionStorage (src/runtime/webview/window-events.js; edge-logged-in)

    /** The app's session area as NNWebBridge's changes made it (in its order): a page gets it whole when it is ready,
     *  before its island mounts (its own copy is its opener's at window.open). Main. */
    private val sessionArea = LinkedHashMap<String, String>()
    /** A change (key null: clear()) to every ready page, {key, value}, `own` with own: n (iOS NNWebIslands.sendSession,
     *  lockstep). Main. */
    fun sessionChanged(key: String?, value: String?, own: WebView?, n: Int) {
        if (key == null) sessionArea.clear() else if (value == null) sessionArea.remove(key) else sessionArea[key] = value
        val other = NNJSONWriter.write(mapOf("key" to key, "value" to value))
        val mine = if (own != null) NNJSONWriter.write(mapOf("key" to key, "value" to value, "own" to n)) else other
        for (w in (spares + owners.keys).distinct()) if (ready[w] == true) send(w, "__nnWebIsland.session", listOf(if (w === own) mine else other))
    }
    private fun sendSessionArea(w: WebView) = send(w, "__nnWebIsland.session", listOf(NNJSONWriter.write(sessionArea.map { (k, v) -> listOf(k, v) })))

    // MARK: document.cookie (src/runtime/webview/cookies.js)

    /** The copy of the app's cookies every ready page has for document.cookie (the jar's script view of the server
     *  origin's root, as a native island reads: NNWebBridge), and when its soonest cookie expires (sent again then).
     *  An app without a server (serverUrl null) has no such store: the copy is null and the page keeps its own jar
     *  (the WebView's, as before island-cookies; cookies.js). */
    private var cookiesSent: String? = null
    private var cookiesExpire = Long.MAX_VALUE
    @Volatile private var cookiesQueued = false

    private fun cookieURI() = NNHttp.origin(bundle)?.let { dev.nextnative.js.NNWebBridge.cookieURI(it) }
    private fun cookies() = cookieURI()?.let { NNHttp.cookies.header(it, script = true) }
    private fun sendCookies(w: WebView, value: String?, seq: Int) = send(w, "__nnWebIsland.cookies", listOf(value, seq))

    /** A page is ready: its copy, before its island mounts; the jar's changes from now on. Main. */
    private fun sendCookies(w: WebView) {
        if (NNHttp.cookies.onChange == null) NNHttp.cookies.onChange = {
            if (!cookiesQueued) { cookiesQueued = true; main.post { cookiesQueued = false; cookiesChanged() } }
        }
        sendCookies(w, cookies(), 0)
        cookiesChanged()
    }

    /** A page's `document.cookie = value`: stored as a native island's (a script cookie's checks), and the page's copy
     *  as the jar has it now is the answer to that write (`seq`). Only the page's main frame has the port (connect):
     *  a frame keeps its own jar. Main. */
    private fun pageWroteCookie(w: WebView, body: Map<String, Any?>) {
        val value = body["value"] as? String
        if (value != null) cookieURI()?.let { NNHttp.cookies.setFromScript(it, value) }
        sendCookies(w, cookies(), (body["seq"] as? Number)?.toInt() ?: 0)
    }

    /** The jar changed (NNCookieJar.onChange) or a cookie of the copy expired: every ready page gets the copy, when it
     *  differs from the last sent. Main. iOS cookiesChanged. */
    private fun cookiesChanged() {
        val now = cookies() ?: return
        val t = System.currentTimeMillis()
        val soonest = cookieURI()?.let { u -> NNHttp.cookies.matching(u, script = true).minOfOrNull { it.expiry } } ?: Long.MAX_VALUE
        if (soonest != cookiesExpire && soonest - t < 86_400_000L) {
            cookiesExpire = soonest
            main.postDelayed({ cookiesExpire = Long.MAX_VALUE; cookiesChanged() }, soonest - t + 100)
        }
        if (now == cookiesSent) return
        cookiesSent = now
        for (w in spares + owners.keys) if (ready[w] == true) sendCookies(w, now, 0)
    }

    /** The island's view went away: its page too. Main. */
    fun forget(webView: WebView) {
        granted.remove(webView)
        owners.remove(webView)
        ready.remove(webView)
        disconnect(webView)
        (webView.parent as? android.view.ViewGroup)?.removeView(webView)
        webView.destroy()
    }

    /** The activity stopped or started: the island pages' JS timers, layout and parsing pause in the background
     *  (`pauseTimers` is process-wide), as iOS suspends WebKit with the app. Main. */
    fun appVisible(visible: Boolean) {
        appShown = visible
        if (visible == !timersPaused) return
        val any = owners.keys.firstOrNull() ?: spares.firstOrNull() ?: return // resumed by the next page (newPage)
        if (visible) any.resumeTimers() else any.pauseTimers()
        timersPaused = !visible
    }
    /** `pauseTimers` was called and not undone. */
    private var timersPaused = false

    /** A screen is covered by another one, or shows again (NNScreen.setParked). Main. */
    fun setParked(screen: dev.nextnative.app.NNScreen, parked: Boolean) {
        for (owner in owners.values) if (owner.island.screen === screen) owner.setParked(parked)
    }

    /** Dev: the web islands page changed (companion `web`). Live islands load it again and mount again with their props;
     *  the spare pages load it again (reloadSpares). */
    fun reloadPages() {
        reloadSpares()
        for ((w, owner) in IdentityHashMap(owners)) reload(w, owner)
    }

    /** Dev: the page gained these modules (a new web island as an islands patch): the spares keep their page, lacking them
     *  (spareLacks), only their
     *  islands load the page again; the others keep theirs and their state. Main. iOS reloadPages(of:). */
    fun reloadPages(modules: Set<String>) {
        if (spares.isNotEmpty()) spareLacks.addAll(modules)
        for ((w, owner) in IdentityHashMap(owners)) if (owner.island.module in modules) reload(w, owner)
    }

    /** Dev: a save changed these of the page's modules (companion `web` with `changed`; also a route's first compile adding
     *  client deps: companion depsAdded). The spares keep their page, lacking them (spareLacks: a reload here made the
     *  first island of a dev run wait for a whole page load again, the demo's `/client`); an island loads
     *  the page again when it is one of them or its props name one (a server child, a component passed as a value, a
     *  provider re-created around it: web-proxy.js); the others keep their page and state until props naming one come
     *  (NNWebIslandView.outdated). Returns how many loaded again. Main. iOS reloadPages(changed:). */
    fun reloadChanged(changed: Set<String>): Int {
        if (spares.isNotEmpty()) spareLacks.addAll(changed)
        var reloaded = 0
        for ((w, owner) in IdentityHashMap(owners)) {
            if (owner.renders(changed)) { reload(w, owner); reloaded++ } else owner.outdated.addAll(changed)
        }
        return reloaded
    }

    /** Dev: the page's CSS changed (companion `web` with `css`): live pages take the new islands.css in place (island.js
     *  `css`) and keep their islands' state, the spare pages too. Main. iOS reloadCss. */
    fun reloadCss() {
        // the spares keep their page (dev preloads one as soon as the bundle names web islands, and the first route's CSS
        // comes right after); a page still loading takes the CSS once ready (cssMissed)
        for (w in spares + IdentityHashMap(owners).keys) if (ready.containsKey(w)) send(w, "__nnWebIsland.css") else cssMissed[w] = true
    }
    /** Dev: pages that were loading when the page's CSS changed (reloadCss): they may have read the islands.css from
     *  before, so they take the new one once ready (a spare, an island's page loading or loading again). Edge's /login came
     *  up unstyled: its island's page loaded again for a new module as the route's first compile brought its CSS. Main.
     *  iOS cssMissed. */
    private val cssMissed = java.util.WeakHashMap<WebView, Boolean>()
    /** Dev: modules the spare page may lack (a `web` push with `changed` or `modules` came while it loaded or waited: a
     *  route's first compile adds client deps right as the first island mounts): the island that takes it loads the page
     *  again only if it renders one, else keeps them as `outdated`, as a live island would (dev-island-latency fix). Main. */
    private val spareLacks = HashSet<String>()

    /** Dev: the session's first web island's first render (its content drawn, in its box or the overlay layer), in the dev log (and the CLI's terminal): how long after its mount,
     *  when since process start (dev-island-latency). Main. iOS NNWebIslands.devFirstRender. */
    fun devFirstRender(module: String, mount: Double, at: Double) {
        val log = dev.nextnative.app.NNDevHooks.log
        if (NNWebShell.devOrigin == null || log == null || toldVisible) return
        toldVisible = true
        log("info", String.format("next-native: web island %s rendered %.0f ms after its mount (%.0f ms since process start)", module, at - mount, at))
    }
    private var toldVisible = false

    /** Dev: the island's page loads again (props naming a module its page has old code of). Main. */
    fun reloadPage(owner: NNWebIslandView) {
        for ((w, o) in IdentityHashMap(owners)) if (o === owner) reload(w, o)
    }

    /** A new document of `screen` (a sign-in flow's hand-back, NNAuthSheet; an island's `location` to that page,
     *  `leave`): its islands load their pages again and mount again with their props, their client state (a session
     *  read once) started over, as everything is on the web's new document. Main. iOS reloadShownPages. */
    fun reloadPages(screen: dev.nextnative.app.NNScreen) {
        for ((w, owner) in IdentityHashMap(owners)) if (owner.island.screen === screen) reload(w, owner)
    }

    /** Dev: the page changed: a spare page loads it again in its WebView (warm, its renderer running) rather than going:
     *  dev preloads one before next dev's first compile of the route, whose client modules may rebuild the page
     *  (dev-island-latency). Main. iOS reloadSpare. */
    private fun reloadSpares() {
        for (w in spares) reloadSpare(w)
    }
    private fun reloadSpare(w: WebView) {
        cssMissed.remove(w) // (it loads the current file)
        spareLacks.clear()
        ready.remove(w)
        NNWebTimings.append("spareReloads", NNBenchMarker.msSinceProcessStart())
        w.loadUrl(ORIGIN + PAGE_PATH) // the island page (not whatever replaced it: a form's answer; its URL is the screen's, showScreenURL)
    }

    /** The page's document did not load (dev: the companion's answer failed while it built a cold first bundle; no bundle
     *  yet): it loads again a second later, up to 5 times, rather than leaving every island of the session unmounted.
     *  Main. iOS NNWebIslands.provisionalFailed (vela-readme-replay). */
    private val pageRetries = IdentityHashMap<WebView, Int>()
    private fun pageFailed(w: WebView, url: Uri, why: String) {
        val tries = pageRetries[w] ?: 0
        if (url.host != HOST || url.path != PAGE_PATH || tries >= 5) return
        pageRetries[w] = tries + 1
        Log.w(TAG, "web islands: the page did not load ($why); loading it again")
        main.postDelayed({
            ready.remove(w)
            owners[w]?.pageWillReload()
            w.loadUrl(ORIGIN + PAGE_PATH)
        }, 1000)
    }

    private fun reload(w: WebView, owner: NNWebIslandView) {
        ready.remove(w)
        owner.pageWillReload()
        w.loadUrl(ORIGIN + PAGE_PATH)
    }

    @SuppressLint("SetJavaScriptEnabled")
    /** A WebView loading the island page; null when the device has no usable WebView (its package disabled or being
     *  updated): the island then takes no room, and the app keeps running. */
    private fun newPage(context: Context): WebView? {
        if (unavailable) return null
        val t0 = SystemClock.elapsedRealtimeNanos()
        val w = try {
            if (created == 0 && context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) WebView.setWebContentsDebuggingEnabled(true)
            IslandWebView(context)
        } catch (e: Exception) { // MissingWebViewPackageException (a RuntimeException), AndroidRuntimeException
            unavailable = true
            Log.e(TAG, "web islands: no WebView on this device ($e); web islands stay empty")
            return null
        }
        NNWebShell.pages = true
        if (timersPaused) { w.resumeTimers(); timersPaused = false } // a page is wanted: the app shows
        val ms = (SystemClock.elapsedRealtimeNanos() - t0) / 1e6
        if (created == 0) { NNWebTimings.set("firstWebViewMs", ms); NNWebTimings.mark("firstWebViewAt") } else NNWebTimings.append("webViewMs", ms)
        created++
        w.setBackgroundColor(Color.TRANSPARENT)
        w.isVerticalScrollBarEnabled = false
        w.isHorizontalScrollBarEnabled = false
        w.overScrollMode = View.OVER_SCROLL_NEVER // the island is as tall as its content; the page scrolls
        w.isFocusableInTouchMode = true
        // a tap focuses the WebView, and the page's ScrollView would scroll its whole box into view (a tall island under
        // native content: to the island's top; while it scrolls with the page: elsewhere). Fields reveal through
        // Chromium's requestRectangleOnScreen, Tab through focus.js `reveal` (whole-page-island-scroll-fix)
        w.revealOnFocusHint = false
        w.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = false
            userAgentString = NNHttp.userAgent // the app's one user agent (the WebView's own: "Chrome WebView"), as iOS
            textZoom = 100 // CSS px are dp, as on the native page (which does not scale with the system font size either)
            setSupportZoom(false)
            // no "focus the first node" when the WebView gets the view focus back (out of touch mode after a hardware
            // key: Chromium moved the page's focus off the trigger a menu had just returned it to, to the island's
            // container, when the overlay move gave the view its focus back; web-island-focus-keyboard (d))
            setNeedInitialFocus(false)
            builtInZoomControls = false
            useWideViewPort = false
            loadWithOverviewMode = false
            setSupportMultipleWindows(false) // window.open loads in place: a link to elsewhere opens outside the app
            if (Build.VERSION.SDK_INT >= 33) isAlgorithmicDarkeningAllowed = false // the app's CSS decides dark mode
        }
        w.webViewClient = client
        w.webChromeClient = dev.nextnative.js.NNGeolocation.islandChrome // geolocation follows the app's permission
        w.loadUrl(ORIGIN + PAGE_PATH)
        return w
    }

    // MARK: messages from the page (main)

    private fun connect(w: WebView) {
        disconnect(w)
        val (local, remote) = w.createWebMessageChannel()
        local.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage?) { received(w, port, message?.data ?: return) }
        }, main)
        ports[w] = local
        // the main frame of this origin only (an iframe of the page never gets the port)
        w.postWebMessage(WebMessage("nn", arrayOf(remote)), Uri.parse(ORIGIN))
    }

    /** The page's port closes (its document is replaced or goes): what it was to answer is answered null. */
    private fun disconnect(w: WebView) {
        ports.remove(w)?.close()
        legacy.remove(w)
        for ((id, r) in HashMap(results)) if (r.first === w) { results.remove(id); r.second(null) }
    }

    /** native → page: `function(...args)` (a `__nnWebIsland` function) in `w`'s island page, posted to that document's
     *  end of its port: never a script evaluated in the WebView, which runs in whatever document it shows when it gets
     *  there (a module reply or a cookie push sent while a form's navigation was under way ran in its answer, which could
     *  define `__nnWebIsland`: the skeptic's /race). `result`: what the call returned (null: no page, or it went). Main.
     *  iOS NNWebIslands.send. */
    fun send(w: WebView, function: String, args: List<Any?> = emptyList(), result: ((Any?) -> Unit)? = null) {
        val port = ports[w]?.takeIf { admits(w) } ?: return run { result?.invoke(null) }
        if (w in legacy) return w.evaluateJavascript("$function(...${NNJSONWriter.write(args)})") { r -> result?.invoke(runCatching { NNJSON.parse(r ?: "null") }.getOrNull()) } // legacy page
        val call = if (result == null) listOf(function, args) else listOf(function, args, (++lastResult).also { results[it] = w to result })
        port.postMessage(WebMessage(NNJSONWriter.write(call)))
    }
    private val results = HashMap<Int, Pair<WebView, (Any?) -> Unit>>()
    /** Pages of content from before this channel (an update over the air built by an older next-native: their `ready`
     *  has no `calls`): their calls are evaluated, as then, rather than none. */
    private val legacy = java.util.Collections.newSetFromMap(IdentityHashMap<WebView, Boolean>())
    private var lastResult = 0

    /** The one check every message from a page passes before anything native acts on it (module calls, function props,
     *  cookies, request bodies, storage, layout): it came on the port of the web view's current document, which is the
     *  island page's (`granted`; an iframe never gets the port), and is a JSON object. */
    private fun received(w: WebView, port: WebMessagePort, data: String) {
        if (ports[w] !== port || !admits(w)) return
        @Suppress("UNCHECKED_CAST")
        val body = try { NNJSON.parse(data) as? Map<String, Any?> } catch (e: Exception) { null } ?: return
        if (body["type"] == "body") return stashBody(body)
        if (body["type"] == "result") return results.remove((body["id"] as? Number)?.toInt() ?: return)?.second?.invoke(body["value"]) ?: Unit
        if (body["type"] == "cookie") return pageWroteCookie(w, body) // document.cookie = … (cookies.js)
        if (body["type"] == "ready") {
            ready[w] = true
            if (body["calls"] == null) legacy.add(w) // content from before the call channel (send)
            pageRetries.remove(w)
            sendStorageWrites() // before its island mounts
            sendSessionArea(w)
            sendCookies(w)
            if (spares.contains(w)) NNWebTimings.mark("spareReady")
            if (cssMissed.remove(w) != null) send(w, "__nnWebIsland.css") // dev: CSS came while it loaded
        }
        owners[w]?.received(body)
    }

    private val client = object : WebViewClient() {
        /** The main frame committed another document than the island page (a form's POST into the app's server, one
         *  that got past shouldInterceptRequest): nothing of the app's (cookies, storage, props) goes to it any more. */
        override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
            if (url == ORIGIN + PAGE_PATH) { granted.add(view); return }
            disconnect(view)
            if (!granted.remove(view)) return
            Log.w(TAG, "web islands: the island page was replaced by another document (${Uri.parse(url ?: "").path}): it no longer reaches native")
            ready.remove(view)
            owners[view]?.pageWillReload()
        }

        override fun onPageFinished(view: WebView, url: String?) {
            if (url == ORIGIN + PAGE_PATH && admits(view)) connect(view)
            // `--ei NNWebEndRenderer <ms>` (a test): the renderer ends that long after the first page loaded, as when the
            // system reclaims it under memory pressure (onRenderProcessGone)
            val end = NNWebShell.endRendererAfterMs
            if (end > 0) { val r = view.webViewRenderProcess; main.postDelayed({ r?.terminate() }, end.toLong()); NNWebShell.endRendererAfterMs = 0 }
        }

        /** Island pages stay on the island's page: a navigation of their main frame elsewhere (a link, `location`,
         *  window.open: it loads in place, setSupportMultipleWindows(false)) is followed by the app (`leave`); iframes
         *  load as usual. */
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            val url = request.url
            if (url.scheme == "https" && url.host == HOST) {
                if (url.path == PAGE_PATH) return false // a reload
                val path = (url.encodedPath ?: "/") + (url.encodedQuery?.let { "?$it" } ?: "") + (url.encodedFragment?.let { "#$it" } ?: "")
                leave(view, path)
                return true
            }
            when (url.scheme?.lowercase()) {
                "http", "https" -> leave(view, url.toString())
                "mailto", "tel", "sms" -> NNNavigator.openExternal(url.toString())
            }
            return true
        }

        /** Where an island page's navigation goes, as a browser tab follows it: the app's URLs (a path of the island's
         *  origin, an absolute URL on the app's origin: Auth.js's signOut()) navigate the app, to the page on screen it
         *  loads again (a new document on the web: what a sign-out's redirect shows); another origin goes where the app's
         *  own links send it (NNNavigator.openExternal: the auth panel for a sign-in flow that returns to the app,
         *  NNAuthSheet, else outside the app). iOS NNWebIslands.leave. */
        private fun leave(view: WebView, href: String) {
            val screen = owners[view]?.island?.screen ?: NNNavigator.top
            if (screen != null && '#' !in href && NNNavigator.route(href, screen.route) == screen.route) {
                NNNavigator.markOthersStale(screen)
                NNNavigator.refresh(screen)
                reloadPages(screen)
                return
            }
            NNNavigator.navigate(screen, href, replace = false, NNNavigator.Origin.CONTENT)
        }

        /** The renderer ended (memory pressure, a crash): every page of the app went with it. The islands get new pages
         *  and mount again; without this the app would be killed with it. */
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail?): Boolean {
            Log.w(TAG, "web islands: the WebView renderer ended (crash: ${detail?.didCrash()}); their pages load again")
            NNWebTimings.append("rendererGone", NNBenchMarker.msSinceProcessStart())
            val owner = owners[view]
            if (spares.remove(view)) spareLacks.clear()
            forget(view)
            owner?.processGone()
            return true
        }

        /** A main-frame navigation to another origin that shouldOverrideUrlLoading never saw (Chromium asks it for GETs
         *  only: a form's POST, `http://127.0.0.1/…` from an app on `http://localhost`) is cancelled as on iOS (a 204
         *  leaves the island page where it is) and followed by the app: the island's main frame never shows another
         *  origin's document, which would get the pushes of the app's cookies and storage (island-cookies fix). */
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val url = request.url
            if (request.isForMainFrame && (url.scheme != "https" || url.host != HOST)) {
                main.post { if (url.scheme == "http" || url.scheme == "https") leave(view, url.toString()) }
                return status(204)
            }
            return serve(request)
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
            if (request.isForMainFrame) pageFailed(view, request.url, error.description.toString())
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
            if (request.isForMainFrame) pageFailed(view, request.url, "HTTP ${response.statusCode}")
        }
    }

    // MARK: request bodies (bodies.js)

    /** A request body from a page: its bytes and the content type the browser would send it with. */
    private class Body(val bytes: ByteArray, val type: String?, val at: Long = SystemClock.uptimeMillis())

    /** Bodies by key, filled from the bridge (main), taken by the request that names them (Chromium's IO threads). */
    private val bodies = java.util.concurrent.ConcurrentHashMap<String, java.util.concurrent.CompletableFuture<Body>>()

    private fun pending(key: String) = bodies.computeIfAbsent(key) { java.util.concurrent.CompletableFuture() }

    /** Main: `{type: "body", key, body (base64), contentType}`. Bodies no request took within a minute go. */
    private fun stashBody(m: Map<String, Any?>) {
        val key = m["key"] as? String ?: return
        val bytes = try { java.util.Base64.getDecoder().decode(m["body"] as? String ?: "") } catch (e: IllegalArgumentException) { return }
        pending(key).complete(Body(bytes, m["contentType"] as? String))
        val old = SystemClock.uptimeMillis() - 60_000
        bodies.entries.removeIf { (_, f) -> f.isDone && (f.getNow(null)?.at ?: 0) < old }
    }

    /** Chromium's thread: the body `key` names, waited for (the page posts it before the request goes out, but over
     *  another channel); null when it never came. */
    private fun takeBody(key: String, waitMs: Long): Body? = try {
        pending(key).get(waitMs, java.util.concurrent.TimeUnit.MILLISECONDS)
    } catch (e: Exception) { null } finally { bodies.remove(key) }

    // MARK: the page's requests (Chromium's threads)

    private fun serve(request: WebResourceRequest): WebResourceResponse? {
        val url = request.url
        if (url.scheme != "https" || url.host != HOST) return null // other origins: the network, as on the web
        val path = url.path ?: "/" // percent-decoded: `..%2F` is a `../` here
        if (path.split('/').contains("..")) return status(404) // nothing outside the bundle
        val bundle = bundle ?: return status(404)
        local(bundle, path)?.let { return it }
        // dev: only the island page's own files come from the companion (never its agent or log routes)
        if (path.startsWith("/__nn/") && (!path.startsWith("/__nn/web/") || request.method != "GET")) return status(404)
        val origin = (if (path.startsWith("/__nn/")) devOrigin else NNHttp.origin(bundle)) ?: return status(404)
        // only the page's own requests go as the page's (the user's cookies, the server's Origin, its bodies): those
        // with its Origin (Chromium gives every non-GET and CORS request one), and a GET/HEAD without one whose Referer
        // is the page's (WebView hands shouldInterceptRequest the Referer; a sandboxed frame or document sends none, an
        // embed its own origin). A frame's go as a browser sends another site's: its Origin, no cookies (CSRF checks,
        // SameSite; WebView's third-party cookies are off), never a body of the page's (bodies.js runs in the page).
        val incoming = request.requestHeaders.entries.firstOrNull { it.key.equals("Origin", true) }?.value
        val referer = request.requestHeaders.entries.firstOrNull { it.key.equals("Referer", true) }?.value
        // Any other method is the page's only with the body its main frame handed over (bodies.js keys every one, form
        // navigations too): an app page nested in an embed has the page's Origin, not its bridge.
        val own = if (incoming != null) incoming == ORIGIN else referer == ORIGIN || referer?.startsWith("$ORIGIN/") == true
        var body: Body? = null
        var query = url.encodedQuery
        // a phone on the LAN (Next Native Go): the companion asks for the session's token (NNWebShell.devToken)
        if (path.startsWith("/__nn/")) NNWebShell.devToken?.let { t -> query = (query?.let { "$it&" } ?: "") + "token=$t" }
        // a GET/HEAD the page sent right after its `document.cookie = …` (cookies.js pending) carries a key whose empty
        // body it posted after the write, on the same port: once it came, the jar has the write (bodies.js)
        if (own && (request.method == "GET" || request.method == "HEAD")) {
            request.requestHeaders.entries.firstOrNull { it.key.equals(BODY_HEADER, true) }?.value?.let { takeBody(it, 2_000) }
        }
        if (own && request.method != "GET" && request.method != "HEAD") {
            // the body the page handed over (bodies.js): by the request's key, or a form navigation's in its URL
            val form = url.getQueryParameter(FORM_PARAM)
            if (form != null) query = query?.split('&')?.filter { !it.startsWith("$FORM_PARAM=") }?.joinToString("&")?.ifEmpty { null }
            val key = request.requestHeaders.entries.firstOrNull { it.key.equals(BODY_HEADER, true) }?.value ?: form
            body = key?.let { takeBody(it, 10_000) }
            if (body == null) Log.w(TAG, "web islands: ${request.method} ${url.path}: " + (if (key == null) "no body key" else "its body never came over the bridge") + ": sent as a frame's")
        }
        if (!own || (request.method != "GET" && request.method != "HEAD" && body == null)) {
            val target = origin + (url.encodedPath ?: "/") + (query?.let { "?$it" } ?: "")
            return NNHttp.withoutCookies { forward(target, request, origin, null, foreign = true) }
        }
        return forward(origin + (url.encodedPath ?: "/") + (query?.let { "?$it" } ?: ""), request, origin, body)
    }

    private const val BODY_HEADER = "x-nn-body"
    private const val FORM_PARAM = "__nnBody"

    /** `/__nn/web/…` from the bundle's web/ (a release page's chunks from its islands.pack), Next font URLs
     *  from its fonts/ (Android's TTF for a WOFF2 url), other paths from its public/ (a release bundle's). */
    private fun local(bundle: NNBundle, path: String): WebResourceResponse? {
        if (path.startsWith(CHUNKS)) pack(bundle)?.chunk(path.removePrefix(CHUNKS))?.let {
            return WebResourceResponse("text/javascript", null, 200, "OK", mapOf("Cache-Control" to "no-cache"), ByteArrayInputStream(it))
        }
        val files = when {
            path.startsWith("/__nn/web/") -> listOf("web/" + path.removePrefix("/__nn/web/"))
            // a release bundle's TTF for the WOFF2 url; the dev cache keeps the TTF under the url's name
            // Next emits imported images in this same directory. Those use public/ below.
            (path.startsWith("/_next/static/media/") || path.startsWith("/_next/static/immutable/media/")) &&
                mimeType(path).startsWith("font/") -> path.substringAfterLast('/').let { listOf("fonts/" + it.replace(WOFF2, ".ttf"), "fonts/$it") }
            // a deployment whose public/ differs from the APK's (SPEC §15: `publicHash`): from the server
            bundle.dir == null && bundle.usesEmbeddedPublic -> listOf(bundle.staticHandler(path) ?: "public$path")
            else -> return null
        }
        for (file in files) {
            val stream = open(bundle, file) ?: continue
            return WebResourceResponse(mimeType(file), null, 200, "OK", mapOf("Cache-Control" to "no-cache"), stream)
        }
        return null
    }

    /** A file of the bundle: its directory's (dev), an adopted deployment's (the APK's copy of the same blob, or a
     *  verified one), or the APK's asset; null when it has none. */
    private fun open(bundle: NNBundle, file: String): InputStream? = try {
        val deployment = bundle.store != null && !file.startsWith("public/")
        when {
            bundle.dir != null -> File(bundle.dir, file).inputStream()
            deployment -> bundle.file(file)?.let { ref -> ref.file?.inputStream() ?: ref.embeddedPath?.let { bundle.assets.open("${bundle.root}/$it") } }
            else -> bundle.assets.open("${bundle.root}/$file")
        }
    } catch (e: java.io.IOException) { null }

    private const val CHUNKS = "/__nn/web/islands/"

    /** A release page's chunks (compiler web-islands.ts packChunks): `web/islands.pack`, their bytes in zlib blocks
     *  (stored in the APK, memory-mapped: NNPayloadFile), and `web/islands.index`, a line `name\toffset\tlength` each. */
    private class Pack(val bundle: NNBundle, val file: NNPayloadFile?, val index: Map<String, IntArray>) {
        fun chunk(name: String): ByteArray? = index[name]?.let { file?.read(it[0], it[0] + it[1]) }
    }

    /** The bundle's pack, opened on the first chunk request (Chromium's threads); an empty one when it has none. */
    @Volatile private var pack: Pack? = null

    private fun pack(bundle: NNBundle): Pack? = pack?.takeIf { it.bundle === bundle } ?: synchronized(this) {
        pack?.takeIf { it.bundle === bundle } ?: openPack(bundle).also { pack = it }
    }

    private fun openPack(bundle: NNBundle): Pack {
        val none = Pack(bundle, null, emptyMap())
        val name = "web/islands.pack"
        val file = try {
            val ref = if (bundle.dir == null && bundle.store != null) bundle.file(name) ?: return none else null
            when {
                bundle.dir != null -> NNPayloadFile.open(File(bundle.dir, name))
                ref?.file != null -> NNPayloadFile.open(ref.file)
                else -> NNPayloadFile.open(bundle.assets, "${bundle.root}/${ref?.embeddedPath ?: name}")
            }
        } catch (e: Exception) { null } ?: return none
        // ≤ 4 MiB of decoded 64 KiB blocks: a chunk is ~5 KB of a block, and every pooled page loads its islands' chunks
        // on its own; without them each page decodes the same blocks again (island-chunk-packing §4)
        file.cacheBlocks = 64
        val index = HashMap<String, IntArray>()
        val text = open(bundle, "web/islands.index")?.use { it.readBytes().toString(Charsets.UTF_8) } ?: return none
        for (line in text.split('\n')) {
            if (line.isEmpty()) continue
            val f = line.split('\t')
            val at = f.getOrNull(1)?.toIntOrNull() ?: return none
            val n = f.getOrNull(2)?.toIntOrNull() ?: return none
            if (at < 0 || n < 0 || at + n > file.count) return none
            index[f[0]] = intArrayOf(at, n)
        }
        return Pack(bundle, file, index)
    }

    /** A request of the page to the app's server (or the dev companion), with the runtime's cookies and headers and
     *  the page's body; redirects followed (303 and a POST's 301/302 as GET without the body, 307/308 with it).
     *  `foreign`: a frame's of another origin (inside NNHttp.withoutCookies), its own Origin kept. */
    private fun forward(target: String, request: WebResourceRequest, origin: String, body: Body?, foreign: Boolean = false): WebResourceResponse {
        var c: HttpURLConnection? = null
        return try {
            NNHttp.cookies // the process's cookie store, shared with fetch, Server Actions and route requests
            var url = target
            var method = request.method
            var bytes = body?.bytes
            var hops = 0
            while (true) {
                c = NNHttp.open(url) // Accept-Language: the WebView's requests name none (its own headers, below, win)
                c.requestMethod = method
                c.instanceFollowRedirects = false
                c.useCaches = false
                c.waitLikeChrome() // the page's request: no timeout, as Chrome's (model/NNIdleTimeout.kt)
                val server = url.startsWith(origin.trimEnd('/') + "/") || url == origin
                for ((k, v) in request.requestHeaders) {
                    when (k.lowercase()) {
                        "origin" -> c.setRequestProperty(k, if (foreign) v else NNHttp.originOf(origin)) // the page's: same-origin, as the website's page
                        // cookies come from the runtime's store; HttpURLConnection negotiates (and undoes) compression
                        // itself; the body's key is the shell's
                        "referer", "cookie", "host", "accept-encoding", BODY_HEADER, "content-length" -> {}
                        // WebView's revalidation of its cached copy (a boot script's src in a second island page): the
                        // shell reads without a cache and WebResourceResponse cannot carry a 304 (it threw: a network
                        // error, the page's boot stopped; runtime-script-ui-skeptic §2), so the full answer, as a 200
                        "if-none-match", "if-modified-since" -> {}
                        // the body's own type first (a form navigation's header names Chromium's multipart boundary,
                        // not the one bodies.js encoded); none after a redirect to GET
                        "content-type" -> if (bytes != null && body?.type == null) c.setRequestProperty(k, v)
                        "authorization" -> if (server) c.setRequestProperty(k, v)
                        else -> c.setRequestProperty(k, v)
                    }
                }
                val out = bytes
                if (out != null) body?.type?.let { c.setRequestProperty("Content-Type", it) }
                if (server) for ((k, v) in NNRuntime.serverHeaders) c.setRequestProperty(k, v)
                if (out != null) {
                    c.doOutput = true
                    c.setFixedLengthStreamingMode(out.size)
                    c.outputStream.use { it.write(out) }
                }
                val code = c.responseCode
                val location = c.getHeaderField("Location")
                if (code !in 300..399 || code == 304 || location == null || hops++ >= 20) break
                try { c.inputStream.use { } } catch (e: java.io.IOException) {} // the redirect's own body
                c.disconnect()
                url = URL(URL(url), location).toString()
                // another origin's document is never served as the page's origin (it would be the page's)
                if (NNHttp.originOf(url) != NNHttp.originOf(target)) {
                    Log.w(TAG, "web islands: ${request.url.path} redirected to another origin: not served")
                    return networkError()
                }
                if (code == 303 || ((code == 301 || code == 302) && method == "POST")) { method = if (method == "HEAD") "HEAD" else "GET"; bytes = null }
            }
            val code = c!!.responseCode
            val headers = LinkedHashMap<String, String>()
            for ((k, vs) in c.headerFields) {
                if (k == null || k.equals("set-cookie", true) || k.equals("content-length", true) ||
                    k.equals("content-encoding", true) || k.equals("transfer-encoding", true)) continue
                headers[k] = vs.joinToString(", ")
            }
            val type = c.contentType ?: "application/octet-stream"
            val stream = (if (code >= 400) c.errorStream else c.inputStream) ?: ByteArrayInputStream(ByteArray(0))
            WebResourceResponse(type.substringBefore(';').trim(), charset(type), code, c.responseMessage?.ifEmpty { null } ?: "OK", headers, stream)
        } catch (e: Exception) {
            c?.disconnect()
            Log.w(TAG, "web islands: ${request.url.path}: $e")
            networkError()
        }
    }

    private val WOFF2 = Regex("\\.woff2$", RegexOption.IGNORE_CASE)

    private fun charset(type: String): String? =
        Regex("charset=([^;]+)", RegexOption.IGNORE_CASE).find(type)?.groupValues?.get(1)?.trim()?.trim('"')

    /** A network error, as a browser's for a server it cannot reach: the page's fetch() rejects (TypeError), a document
     *  shows WebView's error page. A response whose body cannot be read: WebView fails the request before its head. */
    private fun networkError() = WebResourceResponse("text/plain", "utf-8", object : java.io.InputStream() {
        override fun available(): Int = throw java.io.IOException("network error")
        override fun read(): Int = throw java.io.IOException("network error")
    })

    private fun status(code: Int) =
        WebResourceResponse("text/plain", "utf-8", code, if (code == 404) "Not Found" else "Error", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    private fun mimeType(file: String): String = when (file.substringAfterLast('.', "").lowercase()) {
        "html" -> "text/html"
        "js", "mjs" -> "text/javascript"
        "css" -> "text/css"
        "json" -> "application/json"
        "svg" -> "image/svg+xml"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "webp" -> "image/webp"
        "gif" -> "image/gif"
        "avif" -> "image/avif"
        "ico" -> "image/x-icon"
        "bmp" -> "image/bmp"
        "ttf" -> "font/ttf"
        "otf" -> "font/otf"
        "woff2" -> "font/woff2"
        "woff" -> "font/woff"
        "txt" -> "text/plain"
        "wasm" -> "application/wasm" // WebAssembly.instantiateStreaming of an island's asset (web-islands.ts ASSETS_DIR)
        else -> "application/octet-stream"
    }
}

/** What the shell tells web islands before one exists (MainActivity, NNIslands, NNScreen, the dev client). It loads
 *  nothing of them: apps and screens without web islands never initialize NNWebIslands or touch WebView. */
object NNWebShell {
    /** The bundle whose web islands run (NNIslands; dev: also after a bundle change). */
    @Volatile @JvmField var bundle: NNBundle? = null
    /** Dev: where the page's own files (`/__nn/web/…`) come from when the bundle has no web/ files (the companion). */
    @Volatile @JvmField var devOrigin: String? = null
    /** Dev on the LAN (Next Native Go): the companion's session token, sent with those files. */
    @Volatile @JvmField var devToken: String? = null
    /** `--ei NNWebEndRenderer <ms>` (the recovery test). */
    @Volatile @JvmField var endRendererAfterMs = 0
    /** A page was made in this process. */
    @Volatile @JvmField var pages = false

    /** The activity started or stopped: the pages' timers. Main. */
    fun visible(visible: Boolean) { if (pages) NNWebIslands.appVisible(visible) }
    /** A screen is covered, or shows again: its pages pause. Main. */
    fun parked(screen: dev.nextnative.app.NNScreen, parked: Boolean) { if (pages) NNWebIslands.setParked(screen, parked) }
    /** `--es NNWebWarm off|provider` (measurements): no warm, or only its background step. */
    @Volatile @JvmField var warm = "on"

    private val main = Handler(Looper.getMainLooper())
    // main
    private var settled = false
    private val afterLaunch = ArrayList<Runnable>()

    /** `r` once the launch screen's islands are on screen (or it has none), at once after that: an island's first
     *  WebView (Chromium's start on main: 226-286 ms on a Redmi 15C) never holds up the launch screen's commit. Main. */
    fun afterLaunch(r: Runnable) {
        if (settled) return r.run()
        afterLaunch.add(r)
        if (afterLaunch.size == 1) main.postDelayed({ settle(null) }, 3000) // the launch's islands never committed (their JS failed)
    }

    /** The launch screen's first frame is on screen (MainActivity): an app with a web island near loads WebView's provider
     *  and native library on a background thread (NNWebIslands.warmProvider). Main. */
    fun contentShown(bundle: NNBundle, route: String) {
        if (wanted(bundle)) NNWebIslands.warmProvider() else near(bundle, route)
    }

    /** A page with a web island is near: a link to it was in view or pressed (`near`), or it is the launch page. Main. */
    @Volatile private var pageNear = false

    /** The warm waits for a near page where the manifest lists the pages with web islands (`web.pages`: release; none
     *  listed: never). Links in view are scanned with prefetching off too (NNNavigator.prefetch calls `near` first), so an
     *  app without a server warms once a link to such a page shows, not at launch (Redmi: PSS at rest -9 MB, first web
     *  island as fast:). */
    private fun wanted(b: NNBundle): Boolean {
        val web = b.manifest["web"] as? Map<*, *> ?: return false
        if (warm == "off") return false
        val pages = web["pages"] as? List<*> ?: return true
        if (pages.isEmpty()) return false
        return pageNear
    }

    /** Whether `route`'s page may have web islands (a bundle that does not say: yes). Any thread. */
    fun has(b: NNBundle, route: String): Boolean {
        val web = b.manifest["web"] as? Map<*, *> ?: return false
        val pages = web["pages"] as? List<*> ?: return true
        return dev.nextnative.nav.NNRoutes.of(b.manifest).match(route)?.page?.page in pages
    }

    /** A link to `route` is in view or pressed (NNNavigator.prefetch; iOS NNWebIslands.near), or the app launched on it. Any thread. */
    fun near(b: NNBundle, route: String) {
        if (pageNear || warm == "off") return
        val pages = (b.manifest["web"] as? Map<*, *>)?.get("pages") as? List<*> ?: return
        if (pages.isEmpty() || dev.nextnative.nav.NNRoutes.of(b.manifest).match(route)?.page?.page !in pages) return
        main.post {
            if (pageNear) return@post
            pageNear = true
            NNWebIslands.warmProvider()
            if (settled) settledWarm(null)
        }
    }

    /** The launch screen's islands are on screen, or it has none (NNIslands): pages may start, Chromium's engine starts
     *  at the next idle (NNWebIslands.warmEngine), and the manifest's `web.preload: "idle"` loads a page. Main. */
    fun settle(context: Context?) {
        if (settled) return
        settled = true
        for (r in afterLaunch) r.run()
        afterLaunch.clear()
        settledWarm(context)
    }

    private fun settledWarm(context: Context?) {
        val b = bundle ?: return
        val web = b.manifest["web"] as? Map<*, *> ?: return
        val c = context ?: NNNavigator.activity ?: return
        if (web["preload"] == "idle") NNWebIslands.preloadIfIdle(c)
        else if (warm == "on" && wanted(b)) NNWebIslands.warmEngine(c)
    }
}

/** Web island milestones and bridge latencies (ms since process start), written to nn-web.json in the external files
 *  dir when launched with `--ez NNWebTimings true` (the twin of iOS's NNWebTimings, -NNWebTimings YES). */
object NNWebTimings {
    @Volatile var enabled = false
        get() = dev.nextnative.app.NNDiagnostics.ON && field // NNDiagnostics: only
    @Volatile var dir: File? = null
    private val values = LinkedHashMap<String, Any?>()
    private var scheduled = false
    private val main = Handler(Looper.getMainLooper())

    fun mark(name: String) = set(name, NNBenchMarker.msSinceProcessStart())

    /** With `--ez NNTapProbe true` too: ms since the last tap's touch-up (a link to a screen with web islands). */
    fun sinceTap(name: String) {
        val up = dev.nextnative.app.NNTapProbe.upUptimeMs
        if (enabled && up > 0) append(name, (SystemClock.uptimeMillis() - up).toDouble())
    }

    fun set(name: String, value: Any?) {
        if (!enabled) return
        synchronized(values) { if (!values.containsKey(name)) values[name] = if (value is Double) Math.round(value * 10) / 10.0 else value }
        save()
    }

    fun append(name: String, ms: Double) {
        if (!enabled) return
        synchronized(values) {
            @Suppress("UNCHECKED_CAST")
            val list = (values[name] as? MutableList<Double>) ?: ArrayList<Double>().also { values[name] = it }
            list.add(Math.round(ms * 10) / 10.0)
        }
        save()
    }

    private fun save() {
        synchronized(values) { if (scheduled) return; scheduled = true }
        main.postDelayed({
            val json = synchronized(values) { scheduled = false; dev.nextnative.js.NNJSONWriter.write(values + ("pid" to android.os.Process.myPid())) }
            try { dir?.let { File(it, "nn-web.json").writeText(json) } } catch (e: Exception) { Log.w("next-native", "nn-web.json: $e") }
        }, 200)
    }
}

/** An island page's WebView: hardware Tab goes to the native order (NNNavigator.key → dom/NNFocus, the page's own stops
 *  through focus.js) before the IME, which otherwise takes it from a focused field of the page (Gboard restarts its input
 *  view and the key never reaches the Activity: two Tabs lost per field). */
private class IslandWebView(context: Context) : WebView(context) {
    override fun dispatchKeyEventPreIme(event: android.view.KeyEvent): Boolean =
        (event.keyCode == android.view.KeyEvent.KEYCODE_TAB && dev.nextnative.app.NNNavigator.key(event)) || super.dispatchKeyEventPreIme(event)
}

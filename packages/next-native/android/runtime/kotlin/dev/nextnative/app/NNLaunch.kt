// The launch path, the twin of ios/Runtime/App/NNLaunch.swift. No JavaScript and no
// network on it:
//   1. as soon as the activity has a context (attachBaseContext), nn-core loads libnn.so, maps manifest.json,
//      styles.json, module-map.json and the initial route's payload, parses it, loads the fonts and builds the DOM;
//   2. onCreate gives it the viewport (WindowMetrics, API 30+), it runs the cascade and layout and posts the first
//      mount transaction;
//   3. an OnPreDrawListener holds the first frame until that transaction is applied, so the first drawn frame is the
//      content (TTID ≈ TTFD); a launch route the bundle lacks is never waited for there (NNSplash holds the splash over
//      its waiting state until it paints:);
//   4. on the next Choreographer frame, NNBenchMarker.markContentReady() (reportFullyDrawn, logcat NNBench).
// `--ez NNLaunchTimings true` writes nn-launch.json (milestones in ms since process start) next to nn-bench.json.

package dev.nextnative.app

import android.content.Context
import android.content.res.AssetManager
import android.util.Log
import dev.nextnative.bench.NNBenchMarker
import dev.nextnative.flight.Flight
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.ota.NNDeploymentPolicy
import dev.nextnative.render.NNImages
import org.json.JSONObject
import java.io.File

object NNLaunch {
    @Volatile var screen: NNScreen? = null
        private set
    /** The route the launch opened (`open`'s, else the first screen's): a launch redirect moves the screen's route before
     *  the first frame's latest check (NNDeployments.launched), which asks this one as iOS's (NNAppShell.launchRoute). */
    @Volatile var route: String? = null
        private set
    /** Bench launches only (`--ez NNBench true`; debuggable builds always): NNBenchMarker's nn-bench.json, its logcat
     *  lines and the 2 s memory sample (Debug.getPss). A shipped app's launch only reports fully drawn (lean-audit #3);
     *  iOS's twin: NNLaunch.bench (`-NNBench YES`, DEBUG / NN_TEST_HOOKS). Set by MainActivity.onCreate. */
    @Volatile var bench = false
    @Volatile var error: Throwable? = null
        private set
    private var started = false
    private val loaded = java.util.concurrent.CountDownLatch(1)
    /** The viewport nn-core laid the first screen out for before the activity existed (null: it waits for onCreate's). */
    @Volatile var speculative: NNViewport? = null
        private set

    /** Waits (main) until the bundle is loaded or failed; the screen, or null. */
    fun awaitScreen(ms: Long): NNScreen? {
        loaded.await(ms, java.util.concurrent.TimeUnit.MILLISECONDS)
        // A second recreation can arrive while the first replacement's open is queued on nn-core.
        // The detached document drops every mount. Queue the bind behind that open instead.
        return screen?.takeUnless { it.isDetached }
    }
    private val marks = LinkedHashMap<String, Double>()

    /** Starts loading the bundle on nn-core (main, from attachBaseContext). `route`: a deep link's path, else the
     *  bundle's initial route. */
    @Synchronized
    fun start(context: Context, route: String? = null) {
        if (started) return
        started = true
        mark("start")
        val assets = context.applicationContext?.assets ?: context.assets
        val density = context.resources.displayMetrics.density
        NNRuntime.init(context) // `x-nn-runtime` (SPEC §15)
        NNHttp.init(context) // the cookie store's file
        val launchDirectory = File((context.applicationContext ?: context).filesDir, "next-native")
        dev.nextnative.js.NNLaunchSnapshot.dir = File((context.applicationContext ?: context).cacheDir, "next-native")
        NNCore.start()
        val spec = speculativeViewport(context)
        val app = context.applicationContext ?: context
        NNCore.post {
            NNLastLaunch.cache = NNLaunchCache(launchDirectory)
            NNMotion.read(app)
            load(app, assets, density, route, spec)
        }
    }

    /** The window the activity will get, before it exists: the display minus the system bars (WindowManager's maximum
     *  window metrics, API 30+). Laying out for it while the activity is created lets onCreate mount the content
     *  synchronously; when onCreate's real viewport differs, the screen lays out again. */
    private fun speculativeViewport(context: Context): NNViewport? {
        if (android.os.Build.VERSION.SDK_INT < 30) return null
        return try {
            val wm = context.getSystemService(android.view.WindowManager::class.java) ?: return null
            val m = wm.maximumWindowMetrics
            val i = m.windowInsets.getInsets(android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.displayCutout())
            val dark = (context.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
                android.content.res.Configuration.UI_MODE_NIGHT_YES
            NNViewport(m.bounds.width() - i.left - i.right, m.bounds.height() - i.top - i.bottom, i.top, i.bottom, i.left, i.right, dark)
        } catch (e: Throwable) {
            null
        }
    }

    /** nn-core, after `start` (from onCreate): a route other than the bundle's initial one (the `NNRoute` launch extra,
     *  later deep links) replaces the screen's tree before its first layout. A route the bundle does not embed (`bake`,
     *  SPEC §4.1) shows its loading state in the first frame and its page from the server after it (NNNavigator.
     *  firstFrameShown), or without a loading state comes from the server first, the first frame held for its first rows
     *  (the page with its Suspense fallbacks) or its whole answer, as for an embedded one. */
    fun open(requested: String, force: Boolean = false, fragment: String? = null) {
        val s = screen ?: return
        val route = dev.nextnative.nav.NNBasePath.routeIfBelow(requested) // (a server path below next.config basePath too)
        if (route == s.route && !force && fragment == null) return
        val other = NNScreen(s.bundle, route)
        if (fragment != null) NNNavigator.opensAt(other, fragment) // (a deep link's `#…`: before its first render)
        this.route = route
        s.bundle.styles.resetSheets() // a launch at `route` is its full load: the speculative screen's sheets are not loaded
        if (!show(other, s.bundle, route, NNNavigator.viewport ?: speculative)) { Log.w("next-native", "route $route: not in the bundle, and no server"); return }
        screen = other
    }

    /** nn-core: renders `route`'s first payload into `s` (`payloadOf`; its loading state first when the bundle has one and
     *  the app a server); false when there is none. `v`: the viewport it will lay out for (an error page's top inset). */
    private fun show(s: NNScreen, bundle: NNBundle, route: String, v: NNViewport?): Boolean {
        if (bundle.payload(route) == null && NNHttp.origin(bundle) != null) {
            val page = dev.nextnative.nav.NNRoutes.of(bundle.manifest).match(route)?.page
            val from = page?.loadingFrom?.let { bundle.payload(it) }
            val loading = from?.let { try { Flight.parseLoadingState(it, bundle.payloadMap, page.loadingDepth) } catch (e: Exception) { null } }
            if (loading != null) {
                mark("loadingState")
                s.source = "loading"
                s.render(loading)
                return true
            }
        }
        waiting = false
        awaitsServer = false
        servedBy = null
        live = false
        held = null
        failed = null
        stored = false
        val payload = payloadOf(bundle, route, v) ?: return false
        if (waiting) s.source = "loading" // the first frame's fetch asks again (NNNavigator.firstFrameShown): rule 1
        else {
            s.renderedBy = servedBy
            s.answeredLive = live
            s.source = if (live) "server" else "bundle"
        }
        // offline: the launch route's page of an earlier session (stale, loaded again once online), else the error page
        // (NNNavigator.firstFrameShown watches the network for both)
        if (stored) s.source = "stored"
        failed?.let { s.source = "error"; s.errorShown = it to null }
        NNNavigator.adoptRedirect(s, payload) // (an HTTP redirect answered the launch route: its URL is the page's)
        s.render(payload)
        return true
    }

    /** The last `payloadOf` was answered by another deployment (its payload never rendered). */
    private var waiting = false
    /** The deployment whose server output the last `payloadOf` was (NNScreen.renderedBy): the embedded one for a
     *  prerender, the running one for the server's payload (rule 1 checked it), null for an error page. */
    private var servedBy: String? = null
    /** The last `payloadOf` was the server's own answer of this launch (NNScreen.answeredLive). */
    private var live = false
    /** The message of the error page the last `payloadOf` gave (null: none, or the stored page, NNLastLaunch). */
    private var failed: String? = null
    /** The last `payloadOf` gave the page an earlier session got (NNLastLaunch). */
    private var stored = false
    /** The launch screen shows the route's waiting state (nothing of its own): the server's answer is still to come
     *  (NNSplash holds the splash until it paints, iOS NNAppShell.launchAwaitsServer). */
    @Volatile var awaitsServer = false
        private set

    /** The launch route painted, or its splash's deadline passed (NNSplash): no longer awaited. */
    fun served() { awaitsServer = false }

    /** nn-core: `route`'s embedded payload, else the server's (NNRouteRequest, its first rows or whole answer waited for
     *  at most `HOLD_MS`; an error
     *  page in the app's layouts when it fails: NNNavigator.errorPage), else null (no server). */
    private fun payloadOf(bundle: NNBundle, route: String, v: NNViewport?): NNRoutePayload? {
        bundle.payload(route)?.let { servedBy = bundle.embeddedKey; return Flight.parse(it, bundle.payloadMap) }
        if (NNHttp.origin(bundle) == null) return null
        mark("routeRequest")
        val request = Held(bundle, route)
        NNRouteRequest.fetch(bundle, route, stream = request.stream, partial = request::partial, inline = request::holding,
                             navigation = request.navigation, done = request::answered)
        // The answer streams: the first frame shows its first rows that render everything outside Suspense boundaries
        // (the page with its fallbacks, as iOS and Chrome show it), or the whole answer when that comes first; the rest
        // shows as it arrives (NNNavigator.firstFrameShown: `takeHeld`, never asking the server again). The request has no
        // idle timeout (as Chrome's: fetch-idle-timeout), so the first frame is held for a bounded time only: a server
        // that stalls shows the page's waiting state (the app's layouts) until its rows come. That bound is 0 since
        // launch-splash-hold: the first frame never waits on the network (Android's SplashScreen guidance: the pre-draw
        // hold is for local work); NNSplash keeps the splash over the waiting state until the route paints, as iOS
        val answer = request.await(HOLD_MS)
        if (answer == null) {
            held = request
            waiting = true
            request.firstRows?.let { mark("routeFirstRows"); return it }
            mark("routeHeld")
            awaitsServer = true
            return NNNavigator.waitingState(bundle, route, null)
        }
        mark("routeResponse")
        val (payload, error, other) = answer
        payload?.let { NNRouteRequest.noteSkew(bundle, route, it) }
        // another deployment's page is never rendered (SPEC §15.1): the page's waiting state (the app's layouts,
        // nothing in its place); the first frame's fetch asks again and adopts that deployment
        // (NNNavigator.firstFrameShown → NNDeployments.answered), or shows the error with a retry
        if (payload != null) { servedBy = bundle.key; live = true }
        if (payload != null) return payload
        if (other != null) { waiting = true; awaitsServer = true; return NNNavigator.waitingState(bundle, route, null) }
        NNLastLaunch.payload(bundle, route)?.let { Log.i("next-native", "launch $route: $error: the page an earlier session got"); stored = true; servedBy = bundle.key; return it }
        val message = NNNavigator.failure(bundle, error)
        failed = message
        return NNNavigator.errorPage(bundle, route, message, v = v)
    }

    /** How long a launch holds its first frame for a server page's first rows (NNHttp's 15 s connect, the read timeout it had). */
    private const val HOLD_MS = 0L // (15 s, NNHttp's connect timeout, before launch-splash-hold: NNSplash.PAINT_DEADLINE_MS bounds the wait now)

    /** The launch's route request: its answer, or who takes it (any thread; `done` runs once, on the taker's call or
     *  the network pool's), and its snapshots: the first one that shows (`firstRows`, while nn-core holds the first
     *  frame: NNRouteRequest's Feeder parses on the network thread meanwhile, `holding`), then the later ones for the
     *  page's navigator (`follow`). */
    class Held(val bundle: NNBundle, val route: String) {
        val navigation = NNRouteRequest.Attempt()
        val stream = dev.nextnative.nav.NNStreamSnapshots(bundle.moduleMap)
        private var answer: Triple<NNRoutePayload?, String?, NNDeployments.Other?>? = null
        private var taker: ((NNRoutePayload?, String?, NNDeployments.Other?) -> Unit)? = null
        @Volatile private var hold = true
        /** The first snapshot the first frame shows (nothing outside a Suspense boundary still to come). */
        var firstRows: NNRoutePayload? = null
            private set
        private var latest: NNRoutePayload? = null
        private var follower: ((NNRoutePayload) -> Unit)? = null
        private val lock = Object()
        fun holding(): Boolean = hold
        fun answered(payload: NNRoutePayload?, error: String?, other: NNDeployments.Other?) {
            val t = synchronized(lock) { answer = Triple(payload, error, other); lock.notifyAll(); taker } ?: return
            t(payload, error, other)
        }
        /** A snapshot (the network thread while holding, else nn-core). */
        fun partial(p: NNRoutePayload) {
            val f = synchronized(lock) {
                if (answer != null) return
                if (hold && firstRows == null) {
                    if (stream.shows(p, null, loading = true)) { firstRows = p; stream.streamed = true; lock.notifyAll() }
                    return
                }
                follower ?: run { latest = p; null }
            } ?: return
            NNCore.post { f(p) } // (a part fed just before the hold ended reaches here on the network thread)
        }
        /** The answer within `ms`, else null (the request goes on; `firstRows` when they came). Ends the hold. */
        fun await(ms: Long): Triple<NNRoutePayload?, String?, NNDeployments.Other?>? = synchronized(lock) {
            val end = System.nanoTime() + ms * 1_000_000
            while (answer == null && firstRows == null) { val left = (end - System.nanoTime()) / 1_000_000; if (left <= 0) break; lock.wait(left) }
            hold = false
            answer
        }
        fun then(done: (NNRoutePayload?, String?, NNDeployments.Other?) -> Unit) {
            val a = synchronized(lock) { answer ?: run { taker = done; null } } ?: return
            done(a.first, a.second, a.third)
        }
        /** The snapshots after the first frame's (the latest one that came meanwhile at once). nn-core. */
        fun follow(shows: (NNRoutePayload) -> Unit) {
            val p = synchronized(lock) { follower = shows; latest.also { latest = null } } ?: return
            shows(p)
        }
    }

    /** The launch request still running after the hold, for the first frame's fetch. */
    @Volatile private var held: Held? = null

    /** `screen`'s launch request when it is still `HOLD_MS`'s (taken once): its answer shows the page (NNNavigator.fetch). */
    fun takeHeld(screen: NNScreen): Held? {
        val h = held ?: return null
        held = null
        return h.takeIf { it.bundle === screen.bundle && it.route == screen.route }
    }

    /** What a launch on `bundle` runs before its crash guard is armed (SPEC §15.3): the first frame's payload parsed (an
     *  adopted deployment's stored shell with its module map, else the embedded prerender with the embedded map) and
     *  the fonts warmed. A deployment's prepare runs the same on its bundle before it can become pending (the dry run,
     *  NNDeployments.ready), so files that make any of it throw never reach an unguarded launch. Any thread. */
    fun firstFrame(bundle: NNBundle, route: String): NNRoutePayload? {
        val payload = firstPayload(bundle, route)
        bundle.fonts.warmUp(payload?.resources?.fonts.orEmpty())
        return payload
    }

    /** The deployment whose server output the last `firstPayload` was (NNScreen.renderedBy). */
    private var firstFrom: String? = null

    private fun firstPayload(bundle: NNBundle, route: String): NNRoutePayload? {
        NNDeployments.initialPayload(route, bundle)?.let {
            val page = Flight.parse(it, bundle.moduleMap)
            check(!NNDeploymentPolicy.blankShell(page)) { "empty OTA initial shell" }
            firstFrom = bundle.key
            return page
        }
        bundle.payload(route)?.let { firstFrom = bundle.embeddedKey; return Flight.parse(it, bundle.payloadMap) }
        firstFrom = null
        return null
    }

    private fun load(app: Context, assets: AssetManager, density: Float, requested: String?, spec: NNViewport?) {
        try {
            mark("loadStart")
            NNYogaNative.load(density)
            // the embedded deployment, or the one adopted over the air (SPEC §15, NNDeployments)
            val devBundle = NNDevHooks.bundle?.invoke(assets, density) // the last dev session's bundle (debug builds)
            // Next Native Go: no bundle of its own (its home shows: MainActivity.showError → NNDevHooks.noBundle)
            if (devBundle == null && NNDevHooks.noEmbeddedBundle) { NNImages.assets = assets; NNImages.cacheDir = app.cacheDir; mark("noBundle"); return }
            var bundle = devBundle ?: NNDeployments.launchBundle(app, assets, density)
            NNImages.assets = assets
            NNImages.cacheDir = app.cacheDir
            NNImages.origin = bundle.origin
            mark("bundleRead")
            // a route the bundle does not embed comes from the server (payloadOf); a requested one without a server: the launch route
            // (a server path below next.config basePath too: `/docs/x` is `/x`; the bundle set it: nav/NNBasePath)
            val route = requested?.let { dev.nextnative.nav.NNBasePath.routeIfBelow(it) }?.takeIf { bundle.routes.containsKey(it.substringBefore('?')) || devBundle != null || NNHttp.origin(bundle) != null }
                ?: bundle.initialRoute
            var payload = try { firstPayload(bundle, route) } catch (e: Exception) {
                // a stored shell or file that does not read never fails the launch: the deployment falls back
                if (bundle.store == null) throw e
                bundle = NNDeployments.fallBack(bundle, e)
                firstPayload(bundle, route)
            }
            mark("parsed")
            bundle.fonts.warmUp(payload?.resources?.fonts.orEmpty())
            mark("fontsWarm")
            // SPEC §15: the crash guard, armed before the first render (a full disk: the embedded deployment, unguarded)
            if (!NNDeployments.armLaunch()) NNDeployments.runEmbedded()?.let { e ->
                bundle = e
                payload = firstPayload(e, route)
                e.fonts.warmUp(payload?.resources?.fonts.orEmpty())
            }
            var s = NNScreen(bundle, route)
            this.route = route
            s.renderedBy = firstFrom
            // firstPayload reads either the embedded page or a stored deployment shell. A failed
            // request for its missing content must enter the same retry path as a later navigation.
            if (payload != null) try { s.source = "bundle"; s.render(payload) } catch (e: Exception) {
                // an adopted deployment whose first render throws: reverted, a strike (as the crash guard would record
                // at the next launch), and this launch runs the deployment it reverts to
                if (bundle.store == null) throw e
                bundle = NNDeployments.renderFailed(bundle, e)
                payload = firstPayload(bundle, route)
                bundle.fonts.warmUp(payload?.resources?.fonts.orEmpty())
                s = NNScreen(bundle, route)
                s.renderedBy = firstFrom
                if (payload != null) { s.source = "bundle"; s.render(payload) }
            }
            // dev: nothing until next dev answers; the dev client streams the route like Chrome's reload (its loading.tsx
            // first: NNDevClient.refresh), never a stale page of the last session
            else if (devBundle != null) s.render(dev.nextnative.nav.NNRoutes.waitingPayload(route))
            // a launch route the bundle does not embed (bake "none"): its loading state or the server's page, else what
            // says why there is none (nothing would ever be drawn)
            else if (!show(s, bundle, route, spec)) s.render(NNNavigator.errorPage(bundle, route, "not in this app's bundle, and the app has no server (serverUrl)", v = spec))
            mark("rendered")
            screen = s
            loaded.countDown()
            if (spec != null) {
                speculative = spec
                s.applyViewport(spec)
            }
        } catch (e: Throwable) {
            Log.e("next-native", "launch: could not load the app bundle", e)
            error = e
        } finally {
            loaded.countDown()
        }
    }

    /** A milestone recorded so far (ms since process start), or null. */
    fun markValue(name: String): Double? = synchronized(marks) { marks[name] }

    fun mark(name: String) {
        synchronized(marks) { if (!marks.containsKey(name)) marks[name] = NNBenchMarker.msSinceProcessStart() }
    }

    /** Writes the milestones to nn-launch.json beside nn-bench.json (`--ez NNLaunchTimings true`). */
    fun writeTimings(context: Context) {
        val json = JSONObject()
        synchronized(marks) { for ((k, v) in marks) json.put(k, Math.round(v * 10) / 10.0) }
        Thread {
            try {
                val dir = context.getExternalFilesDir(null) ?: context.filesDir
                File(dir, "nn-launch.json").writeText(json.toString())
            } catch (e: Throwable) {}
        }.start()
    }
}

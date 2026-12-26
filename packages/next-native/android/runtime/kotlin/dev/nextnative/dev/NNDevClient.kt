// The dev client (SPEC §4.5), the twin of ios/Runtime/Dev/NNDevClient.swift: downloads
// the dev bundle from the companion into the dev cache, renders the route live from `next dev` (NNRouteStream over
// HttpURLConnection), follows Next's HMR socket (server component edits → refetch the route) and the companion's socket
// (styles / islands / Fast Refresh patches / reload / navigate pushes, agent requests), forwards logs, and shows the
// error overlay. Debug builds only.
//
// Threads (android.md §1.6): the sockets read on their own threads; bundle operations run one at a time, in arrival
// order, on the `nn-dev` thread (network there, DOM work handed to nn-core and awaited); route payloads stream on a net
// thread and parse and render on nn-core; the overlay lives on main.

package dev.nextnative.dev

import android.app.Activity
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import dev.nextnative.app.NNBundle
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNDevHooks
import dev.nextnative.app.NNLaunch
import dev.nextnative.app.NNNavigator
import dev.nextnative.app.NNPrefetch
import dev.nextnative.app.NNScreen
import dev.nextnative.bench.NNBenchMarker
import dev.nextnative.flight.NNModuleMap
import dev.nextnative.js.NNIslands
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.nav.NNBasePath
import dev.nextnative.nav.NNRouteStream
import dev.nextnative.nav.NNRoutes
import dev.nextnative.render.NNImages
import dev.nextnative.runtime.MainActivity
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

class NNDevClient private constructor(val config: NNDevConfig, val activity: Activity) {
    companion object {
        @Volatile var shared: NNDevClient? = null
            private set

        /** Next Native Go's "Go home": the session ends (sockets, overlay, error sheet). */
        fun stopShared() { shared?.stop(); shared = null }

        fun start(config: NNDevConfig, activity: Activity) {
            shared?.stop()
            // exact-rules: a client module the module map lacks is recognised by its shape (FlightTreeBuilder): say so
            dev.nextnative.flight.FlightTreeBuilder.recognisedByShape = { id, exportName ->
                android.util.Log.w("next-native", "client module $id (export $exportName) is not in the module map: recognised by its props / export name, not Next's client reference manifest")
            }
            val c = NNDevClient(config, activity)
            shared = c
            c.start()
        }

        /** The agent's answer while the dev bundle has not loaded (iOS NNDevClient.noBundle says the same). */
        fun noBundle(why: String) =
            "the app has no dev bundle ($why): it loads it again when the companion has it (the islands build is done), or on `reload`"

        /** Why the dev servers could not be reached, with the fix (iOS NNDevClient.unreachable), from a failed request's
         *  message, or null (another error). The shell reaches both through `adb reverse`, so a refused or dropped
         *  connection means nothing listens on the Mac: next dev (or next-native dev, with the companion) is not running,
         *  or a USB phone was disconnected (its reverse ports end with it). */
        fun unreachable(message: String?, server: String, companion: Boolean = false): String? {
            val m = message ?: return null
            val refused = listOf("Failed to connect", "ECONNREFUSED", "Connection refused", "unexpected end of stream", "Connection reset", "ECONNRESET")
            if (refused.none { m.contains(it, ignoreCase = true) }) return null
            val origin = server.substringBefore("/?").trimEnd('/')
            val phone = if (isEmulator) "" else " A phone over USB: is it still connected (adb reverse ends with the connection)?"
            return if (companion) "next-native dev is not running (no companion at $origin). Start it with $devCommand.$phone"
            else "next dev at $origin is not running. Start it with $devCommand (or npm run dev).$phone"
        }

        /** Stable per install: the companion replaces a reconnecting device's socket by this id. */
        fun deviceId(context: Context): String {
            val p = context.getSharedPreferences("next-native-dev", Context.MODE_PRIVATE)
            p.getString("deviceId", null)?.let { return it }
            val id = "android-" + java.util.UUID.randomUUID().toString().take(8)
            p.edit().putString("deviceId", id).apply()
            return id
        }

        /** React's debug rows for the inspector (SPEC §13.3): next dev sends those of route requests naming this session
         *  (the launch request's too) to the HMR socket that connected with it (NNDebugChannel, nav/NNRouteStream.debugIds). */
        val debugChannel: NNDebugChannel by lazy {
            NNDebugChannel().also { c ->
                NNInspectorSource.channel = c
                NNRouteStream.debugIds = { c.session to c.nextRequestId() }
            }
        }

        val isEmulator: Boolean get() = Build.FINGERPRINT.contains("generic") || Build.HARDWARE == "ranchu" || Build.HARDWARE == "goldfish" || Build.PRODUCT.startsWith("sdk_")
        private val devCommand: String get() = if (isEmulator) "npx next-native dev android" else "npx next-native dev android --device"

        /** The launch route's request, sent before nn-core makes the dev cache's bundle (NNDev.boot): its style table
         *  parses for a second or more in a JIT-run dev shell, and the client starts after it. The client's first refresh
         *  adopts it (iOS's client starts after the first frame and asks at once). nn-core. */
        private var launchRequest: LaunchRequest? = null

        /** nn-core, before the dev cache's bundle is made: the cache's initial route, with its module map. */
        fun requestLaunchRoute(server: String) {
            debugChannel
            launchRequest = try {
                val manifest = NNJSON.asObject(NNJSON.parse(NNDevCache.read("manifest.json") ?: return)) ?: return
                val map = NNDevCache.read(manifest["moduleMap"] as? String ?: "module-map.json")?.let { NNModuleMap.json(it) }
                // next.config basePath: the route is asked below it (the cache's bundle sets the same right after)
                NNJSON.asObject(manifest["basePath"]).let { b -> NNBasePath.path = b?.get("path") as? String ?: ""; NNBasePath.trailingSlash = b?.get("trailingSlash") == true }
                LaunchRequest(server, manifest["initialRoute"] as? String ?: "/", map)
            } catch (e: Exception) {
                null
            }
        }
    }

    /** A request started before the client: its rows and outcome wait for the client's callbacks (nn-core). */
    private class LaunchRequest(val server: String, val route: String, moduleMap: NNModuleMap?) {
        val at = NNBenchMarker.msSinceProcessStart()
        private var latest: NNRoutePayload? = null
        private var result: Result<NNRouteStream.Outcome>? = null
        private var partial: ((NNRoutePayload) -> Unit)? = null
        private var done: ((Result<NNRouteStream.Outcome>) -> Unit)? = null
        val stream = NNRouteStream.start(route, server, hmr = true, moduleMap = moduleMap,
            partial = { p -> partial?.invoke(p) ?: run { latest = p } }, done = { r -> done?.invoke(r) ?: run { result = r } })

        fun adopt(partial: ((NNRoutePayload) -> Unit)?, done: (Result<NNRouteStream.Outcome>) -> Unit): NNRouteStream {
            this.partial = partial ?: {}
            this.done = done
            result?.let(done) ?: latest?.let { partial?.invoke(it) }
            return stream
        }
    }

    private val main = Handler(Looper.getMainLooper())
    /** The companion's token for a phone on the LAN (Next Native Go: `?token=` in its address), sent as `X-NN-Token`. */
    private val companionToken: String? get() = config.companion?.substringAfter("token=", "")?.substringBefore('&')?.ifEmpty { null }
    private val companionBase: String? = config.companion?.substringBefore("/?")?.trimEnd('/')
        // web islands: the page's files come from the companion (the dev bundle has no web/). Set now, as iOS's
        // NNDevClient does: syncBundle sets the bundle only when it changed, so an app relaunched on an unchanged dev
        // cache had no origin and its island pages answered 404 (a blank web island: shadcn-leftovers)
        .also { dev.nextnative.web.NNWebShell.devOrigin = it; dev.nextnative.web.NNWebShell.devToken = companionToken }
    /** next dev's HMR socket, below next.config basePath (`/docs/_next/hmr`: NNBasePath, set when the bundle loads) */
    private val debugSession = debugChannel.session // (set up now: the client's first route request names it)
    private val hmr = NNSocket({ ws(config.server) + NNBasePath.path + "/_next/hmr?id=" + debugSession }, "hmr")
    private val companion: NNSocket? = config.companion?.let { c ->
        val token = c.substringAfter("/?", "").takeIf { it.isNotEmpty() }?.let { "$it&" } ?: ""
        // `app`: the app directory it was launched for (the companion refuses another one's shell: otherApp)
        NNSocket(ws(companionBase!!) + "/__nn/ws?${token}role=device&id=${deviceId(activity)}" + (config.app?.let { "&app=" + URLEncoder.encode(it, "UTF-8") } ?: ""), "companion")
    }
    val overlay = NNDevOverlay(activity)
    private val errorWeb = NNDevErrorWeb(activity).also { w -> w.stackFrames = companionBase?.let { "$it/__nn/stack-frames" + (companionToken?.let { t -> "?token=$t" } ?: "") } }
    /** The last `built` had errors (next dev sends a clean `built` after every request, too). Main. */
    private var buildFailed = false
    /** The build error last logged (next dev repeats it with every compile while it stays). */
    @Volatile private var loggedBuildError: String? = null
    private val serialThread: ExecutorService = Executors.newSingleThreadExecutor { r -> Thread(r, "nn-dev").apply { isDaemon = true } }
    @Volatile private var stopped = false
    /** A bundle download or route fetch failed (servers down): the next socket that connects reloads. */
    @Volatile private var failed = false
    /** Why the dev bundle did not load (reload), null once it did: agent calls answer this instead of acting on a screen
     *  that shows the error (juno-gap-tooling: `navigate` and `tap` answered ok there on a loaded Mac). */
    @Volatile private var bundleFailure: String? = null
    private var sentLogs = 0
    /** next dev is compiling (its HMR `building` until `built`), and the routes the app waits on it for (oldest
     *  first). Main. */
    private var building = false
    /** next dev's last compiles (`building` → `built`, uptime ms, main) and the one running: their time in a held tap's
     *  wait is not the app's (`NNDevHooks.heldTap`; iOS NNDevClient.compiles). */
    private var compiles: List<Pair<Long, Long>> = emptyList()
    private var compileStart = 0L
    private val waits = ArrayList<String>()
    /** The pages (route patterns) next dev answered this session: a wait for another is its first, which compiles it.
     *  Main. */
    private val visited = HashSet<String>()
    /** The route whose first answer's headers came and whose page shows nothing of it yet. Main. */
    private var unshown: String? = null
    private var devWait = NNDevWait()
    /** A repeat navigation, timed through the first visible rows (headers can arrive much earlier). */
    private var pending: String? = null
    private var pendingSince = 0L
    private var pillRoute: String? = null
    private val openPill = Runnable { if (!stopped) overlay.compiling = pillRoute }
    private val recheck = Runnable { if (!stopped) showCompiling() }
    /** The links the screens showed this session, told to the CLI once each ([linked]). Main. */
    private val links = HashSet<String>()

    // nn-core
    /** The screen dev renders into: the one on top of the navigator's stack (an in-app link pushed it), else the launch
     *  screen or one made from the first dev bundle. */
    val screen: NNScreen? get() = NNNavigator.top ?: root
    @Volatile private var root: NNScreen? = null
    /** Where the screen's content came from: embedded (the APK's bundle), cache (the last dev session), live, loading. */
    @Volatile var source = "embedded"
        private set
    /** `source` before a pushed page's load: the page Back returned to's again when that load is dropped (refresh's `left`). */
    private var sourceBelow = "live"
    /** ms since 1970 of the last live render (agent tree's `renderedAt`). */
    @Volatile var renderedAt: Double? = null
        private set
    private var manifestJSON: ByteArray? = null
    private var styles: ByteArray? = null
    /** The islands file's tag (NNDevDownload): the file itself stays on disk (Edge's is 71 MB, more than the heap takes). */
    private var islandsTag: String? = null
    private var moduleMap: ByteArray? = null
    /** The stylesheets the payloads shown so far link; null before the first one (the launch route's: the style table the
     *  launch downloaded has them). A first page without CSS must not hide the next page's sheets (npm-package-build-bugs).
     *  An href goes in once the sync that converts it has returned (`didLoad`), so a swap held on it stays held until then.
     *  nn-core. */
    private var cssHrefs: HashSet<String>? = null
    /** The stylesheets `didLoad` asked the style table for whose sync has not returned yet (asked once). nn-core. */
    private val cssConverting = HashSet<String>()
    /** Client modules the web islands page is being built again for (companion `web-pending`): a held swap whose payload
     *  names one waits for the new page (missingParts), rather than showing its web islands blank meanwhile. iOS:
     *  NNDevClient.webPending. */
    @Volatile private var webPending: Set<String> = emptySet()
    private var stream: NNRouteStream? = null
    private var generation = 0
    /** A launch from the dev cache: what its early route request brings waits here until the bundle check (reload), as
     *  the cache's islands may be older than the companion's (a Fast Refresh patches only the running JS; an edit made
     *  while the app was closed): rendered with them, the page would show stale client components. nn-core. */
    private var held: ArrayList<() -> Unit>? = null

    private fun gated(f: () -> Unit) { held?.add(f) ?: f() }

    /** The bundle check is done: what the early request brought renders (a refresh since, after other islands, drops it:
     *  `generation`). nn-core. */
    private fun release() { val h = held ?: return; held = null; h.forEach { it() } }
    /** The launch's cached bundle was built for another app directory (NN_DEV_APP: another copy of the app with this id,
     *  whose client modules differ): none of its files count as downloaded, and the held route waits for this session's
     *  bundle even when the first download fails (skill-eval-real-apps §4.2). iOS: NNDevClient.foreignCache. */
    @Volatile private var foreignCache = false
    /** The companion serves another app directory (its 409: this shell reopened without the CLI's extras while another
     *  app's session runs on the ports it remembers): the page says so and nothing of that session renders (its routes,
     *  HMR), until this app's session answers (the companion socket connects: reload). iOS: NNDevClient.otherApp. */
    @Volatile private var otherApp = false

    /** The companion's 409 (otherApp): why, and the command that starts this app's own session. */
    private class OtherApp(message: String) : IOException(message)
    /** The launch's milestones in ms since process start, until its route's content: one dev log line says where a dev
     *  launch's wait went (`client` started, `request` sent, `bundle` checked, first `rows`, `content`; iOS's twin). */
    private var launchMarks: ArrayList<Pair<String, Double>>? = ArrayList()

    /** True when this is the launch's first `name` mark. */
    private fun mark(name: String, note: String = "", at: Double? = null): Boolean = synchronized(this) {
        val m = launchMarks ?: return@synchronized false
        if (m.any { it.first.startsWith(name) }) return@synchronized false
        m.add(name + note to (at ?: NNBenchMarker.msSinceProcessStart()))
        onLaunchStep?.let { f -> main.post { if (!stopped) f(name) } }
        true
    }

    private var goShown = false

    /** Next Native Go's loading screen comes down (step `content`) at the launch's first render of its own: the first
     *  streamed rows (a streaming page's shell and its Suspense / loading.tsx fallback show as they arrive, as in `dev
     *  android`) or the final payload, once that render's client components mounted (a page that is one client
     *  component, as Reels, is blank until its islands mount). Once per client. nn-core. */
    private fun goShows(s: NNScreen, route: String, at: String) {
        if (goShown || onLaunchStep == null) return
        goShown = true
        whenIslandsMounted(s, SystemClock.uptimeMillis() + 15_000) {
            NNDevLog.add("info", String.format("next-native: Go shows %s: islands mounted %.0f ms since process start (its %s)", route, NNBenchMarker.msSinceProcessStart(), at))
            // on main, the frame after the page is laid out and applied: through main first, behind MainActivity.show
            // (it lays the first screen out on nn-core from main; the fade began over an empty page). It used to take
            // nn-core's Choreographer: the step, and the loading screen's views, ran on nn-core
            main.post { afterFrame { if (!stopped) onLaunchStep?.invoke("content") } }
        }
    }

    /** Main: the launch's milestones as they come (`client`, `bundle`, `request`, `rows`, then `content` once the route
     *  shows, or `failed`): Next Native Go's loading screen follows them (null once it is down; meanwhile no pill). */
    @Volatile var onLaunchStep: ((String) -> Unit)? = null

    /** Next Native Go's client before its first bundle: every project opened starts a fresh islands engine on its bundle,
     *  also when the cache had that bundle already (nothing changed: no engine restart otherwise). nn-core. */
    private var goFresh = NNGo.enabled

    /** Called once the current refresh rendered its final payload (agent `navigate` / `reload` settle on it). */
    private val loaded = ArrayList<() -> Unit>()

    private fun start() {
        mark("client")
        overlay.fps.screen = { screen }
        overlay.install()
        NNRouteStream.devWait = { route, waiting -> main.post { if (!stopped) wait(route, waiting) } }
        NNDevHooks.quietPending = { overlay.buttonVisible && (overlay.isPill || pending != null || pillRoute != null) }
        dev.nextnative.app.NNPrefetch.devLink = { route -> main.post { if (!stopped) linked(route) } }
        // a push held with nothing to show for over 300 ms, next dev not compiling meanwhile: the CLI decides whether the
        // route lacks a loading.tsx and sends the dev button's hint (compiler/tap-waits.ts; iOS router(_:heldPage:since:))
        NNDevHooks.heldTap = { route, page, segments, depth, waited ->
            if (pending == route) { pending = null; showCompiling() }
            // next dev's HMR says `building` around every request, a compile or not: only its compiles' time counts out
            val now = SystemClock.uptimeMillis()
            val since = now - waited
            val compiling = (compiles + if (building) listOf(compileStart to now) else emptyList()).sumOf { (a, b) -> maxOf(0L, minOf(b, now) - maxOf(a, since)) }
            val ms = waited - compiling
            if (!stopped && ms > 300) {
                companion?.send(mapOf("type" to "tap-wait", "route" to route, "page" to page, "segments" to segments, "depth" to depth, "ms" to ms))
            }
        }
        NNInspectorPanel.Touches.install(activity) { dev.nextnative.automation.NNAutomation.toggleInspector() } // the in-app inspector's gesture
        overlay.onTap = { errorWeb.reopen() }
        overlay.onReload = { serial { reload() } }
        overlay.onHighlight = { NNHighlight.toggle(activity) }
        overlay.highlighted = { NNHighlight.isOn }
        overlay.onInspect = { dev.nextnative.automation.NNAutomation.toggleInspector() }
        overlay.inspecting = { NNInspectorOverlay.picking }
        NNHighlight.exclude = { overlay.surfaces }
        NNHighlight.raise = { overlay.raise() }
        NNHighlight.onChange = { overlay.changed() }
        NNInspectorOverlay.onPicking = { overlay.changed() }
        overlay.covered = { errorWeb.isShown }
        overlay.bottomOcclusion = { NNNavigator.bottomOcclusion(held = true) }
        overlay.changed()
        NNDevLog.forward = { flushLogs() }
        hmr.onMessage = { hmrMessage(it) }
        hmr.onData = { debugChannel.receive(it) } // (the companion's `debugChannel`: set up before the first request)
        hmr.onOpen = { reconnected ->
            if (failed) serial { reload() }
            // another session on these ports, maybe another app's (its companion's 409 says so before its routes render: otherApp)
            else if (reconnected && companion?.isOpen == false) serial { reload() }
            else if (reconnected && !otherApp) NNCore.post { refresh() } // `next dev` restarted: the route may have changed
        }
        companion?.onOpen = { reconnected ->
            if (webPending.isNotEmpty()) { webPending = emptySet(); retryHeld() } // (another companion: its own build, if any)
            hello()
            if (reconnected || failed) serial { reload() }
        }
        companion?.onMessage = { companionMessage(it) }
        NNCore.post {
            val s = NNLaunch.screen
            root = s
            val cached = s != null && s.bundle.dir == NNDevCache.root
            if (cached) {
                source = "loading" // its bundle only: the route streams in (refresh)
                main.post { overlay.busy = true } // nothing on screen until next dev answers (show)
                if (config.companion != null) held = ArrayList()
            }
            s?.route?.let { r -> main.post { visited.add(page(r)) } } // (the CLI warmed the launch's)
            s?.bundle?.origin = config.server
            NNImages.origin = config.server
            config.initialRoute?.let { r -> if (s != null && r != s.route) s.route = r }
            // a launch on a bundle asks next dev for its route first, as Chrome's reload requests the page: the bundle is
            // checked meanwhile (reload)
            if (s != null) refresh()
            foreignCache = cached && config.app != null && NNDevCache.app != config.app
            if (cached && !foreignCache) { // launched from the cache: compare with it
                manifestJSON = NNDevCache.read("manifest.json")
                styles = NNDevCache.read(s!!.bundle.manifest["styles"] as? String ?: "styles.json")
                moduleMap = NNDevCache.read(s.bundle.manifest["moduleMap"] as? String ?: "module-map.json")
                islandsTag = (s.bundle.manifest["islands"] as? String)?.let { NNDevDownload.tag(NNDevCache.file(it)) }
            } else if (s == null && config.app != null && NNDevCache.app == config.app) {
                // Next Native Go opening a project the cache holds (the last one opened, again): its files are sent as
                // ETags, so an unchanged bundle comes back as 304s instead of megabytes (the engine starts fresh: goFresh)
                val m = NNDevCache.read("manifest.json")?.let { NNJSON.asObject(NNJSON.parse(it)) }
                if (m != null) {
                    styles = NNDevCache.read(m["styles"] as? String ?: "styles.json")
                    moduleMap = NNDevCache.read(m["moduleMap"] as? String ?: "module-map.json")
                    islandsTag = (m["islands"] as? String)?.let { NNDevDownload.tag(NNDevCache.file(it)) }
                }
            }
            main.post { dev.nextnative.web.NNWebIslands.preloadIfIdle(activity, dev = true) } // a cached bundle with web islands: their page loads meanwhile
            Log.i(NNDevLog.TAG, "dev: ${config.server} companion ${config.companion ?: "none"}, launched from $source")
        }
        hmr.start()
        companion?.start()
        serial { reload(early = onCore { root != null }) }
    }

    private fun stop() {
        stopped = true
        NNRouteStream.devWait = null
        NNDevHooks.heldTap = null
        NNDevHooks.quietPending = null
        dev.nextnative.app.NNPrefetch.devLink = null
        hmr.stop()
        companion?.stop()
        serialThread.shutdownNow()
        // (its button and panels leave the window: the next client, another project's or Go's home, has its own)
        main.post { overlay.hide(); errorWeb.hide(); NNHighlight.set(activity, false); (overlay.stage.parent as? android.view.ViewGroup)?.removeView(overlay.stage) }
    }

    /** A web island joined or left the window (main): the dev button lists the screen's islands the DOM scan made (not
     *  "use web" or config ones: those were chosen; NNWebIslandView.notice logs each). */
    fun webIslandsChanged() {
        if (islandsPending) return
        islandsPending = true
        main.post {
            islandsPending = false
            val modules = dev.nextnative.model.NNJSON.asObject(dev.nextnative.model.NNJSON.asObject(dev.nextnative.web.NNWebIslands.bundle?.manifest?.get("web"))?.get("modules"))
            val islands = LinkedHashMap<String, NNDevOverlay.Island>()
            for (v in dev.nextnative.web.NNWebIslandView.live) {
                if (!v.isAttachedToWindow) continue
                val why = modules?.get(v.island.module) as? String ?: continue
                if (!why.startsWith("auto: ")) continue
                val name = v.island.module.removePrefix("[project]/")
                islands.getOrPut(name) { NNDevOverlay.Island(name, "needs a DOM: " + why.removePrefix("auto: ")) }
            }
            overlay.update(islands.values.sortedBy { it.name })
        }
    }

    private var islandsPending = false

    /** The launch had no bundle at all (a dev shell before its first session): say so until the bundle arrives. */
    fun noBundle() {
        main.post { overlay.show(NNDevOverlay.Kind.NOTICE, "Connecting…", "Loading the dev bundle from ${config.companion ?: config.server}"); overlay.busy = true }
    }

    // MARK: bundle and routes

    /** Re-downloads the bundle (when there is a companion) and refetches the current route. `early`: the launch asked for
     *  the route already (start), so it is asked again only if the bundle brought other Flight ids (module map,
     *  islands). nn-dev thread. */
    fun reload(early: Boolean = false) {
        failed = false
        if (!early) main.post { overlay.clearHints() } // (a tap's wait is measured again)
        if (config.companion != null) {
            try {
                val changed = syncBundle(onCore { screen?.route } ?: config.initialRoute ?: "/", full = true)
                bundleFailure = null
                // this app's session is back on those ports: what the other one's answered never shows
                if (otherApp) { otherApp = false; NNCore.post { held = null } }
                NNCore.post { if (changed && early) refresh(); release() }
            } catch (e: OtherApp) {
                otherApp = true
                bundleFailure = e.message
                report(NNDevOverlay.Kind.FETCH, "Another app's dev session", e)
                NNCore.post {
                    if (held != null) held = ArrayList() // (the launch's early request went to the other app's next dev: dropped, held on)
                    val s = screen ?: return@post
                    stream?.cancel()
                    stream = null
                    show(s, NNNavigator.errorPage(s.bundle, s.route, e.message!!, retry = false), "error")
                }
                main.post { overlay.busy = false }
                return
            } catch (e: Exception) {
                bundleFailure = e.message ?: e.toString()
                report(NNDevOverlay.Kind.FETCH, "Could not load the dev bundle from ${config.companion}", e, config.companion)
                // the cache's bundle is all there is; the launch's own route request still answers (held until now):
                // with the servers down its error page says why (a launcher start showed a blank page). Not another
                // app directory's bundle: the next reload (the companion's socket reconnecting) releases it.
                if (!foreignCache) NNCore.post { release() }
            }
        }
        if (!early) NNCore.post { refresh() }
    }

    /** Downloads the companion's bundle files into the cache and swaps in a bundle built from them when they changed:
     *  a new style table restyles the screen in place, new islands (`full`) reload the JS runtime. Files the cache
     *  already has come back as 304 (their hash as ETag), not megabytes again. True when the module map or the islands
     *  changed (a payload parsed before has other Flight ids), or next.config basePath (another server path). nn-dev thread. */
    private fun syncBundle(route: String, full: Boolean, push: Boolean = false): Boolean {
        try { return sync(route, full, push) } finally { main.post { overlay.progress = null } } // (the companion's 202s: get)
    }

    private fun sync(route: String, full: Boolean, push: Boolean): Boolean {
        val t0 = SystemClock.elapsedRealtimeNanos()
        val manifestData = get("manifest.json") // also on a push: it carries the route table an edit may change
        val manifest = NNJSON.asObject(NNJSON.parse(manifestData)) ?: throw IOException("manifest.json is not an object")
        val stylesPath = manifest["styles"] as? String ?: "styles.json"
        val mapPath = manifest["moduleMap"] as? String ?: "module-map.json"
        val islandsPath = manifest["islands"] as? String
        val (oldStyles, oldMap, oldIslands, oldManifest, hasScreen) = onCore { Five(styles, moduleMap, islandsTag, manifestJSON, screen != null) }
        val newStyles = get("$stylesPath?route=" + URLEncoder.encode(route, "UTF-8") + (if (push) "&push=1" else ""), oldStyles)
        val newMap = if (full) get(mapPath, oldMap) else null
        // the engine named: the companion answers with bytecode for this Hermes (no compile of megabytes on the device);
        // streamed into the cache (a new file only on a 200: the cache has the same bytes on a 304)
        val newIslands = if (full && islandsPath != null) getFile(islandsPath + engineQuery, oldIslands, NNDevCache.file(islandsPath)) else null
        val stylesChanged = !newStyles.contentEquals(oldStyles)
        val islandsChanged = full && (!(newMap ?: ByteArray(0)).contentEquals(oldMap ?: ByteArray(0)) ||
            newIslands != oldIslands)
        mark("bundle", if (stylesChanged || islandsChanged) " (changed)" else " (unchanged)")
        if (!stylesChanged && !islandsChanged && manifestData.contentEquals(oldManifest) && hasScreen) return false
        if (stylesChanged) {
            downloadFonts(newStyles)
            NNDevCache.write(stylesPath, newStyles)
        }
        if (islandsChanged) {
            newMap?.let { NNDevCache.write(mapPath, it) }
        }
        NNDevCache.write("manifest.json", manifestData)
        config.app?.let { NNDevCache.write("app", it.toByteArray()) }
        foreignCache = false
        val fetched = SystemClock.elapsedRealtimeNanos()
        val base = NNBasePath.path to NNBasePath.trailingSlash
        onCore {
            val density = activity.resources.displayMetrics.density
            val bundle = NNBundle(activity.assets, density, "nn", NNDevCache.root)
            bundle.origin = config.server
            // the run-time stylesheets the islands inserted (NNStyleTable.setRuntimeSheets): the new table has them too,
            // unless the islands reload (they insert them again). iOS: NNDevClient.syncBundle
            val sheets = dev.nextnative.style.NNStyleTable.lastRuntimeSheets
            if (stylesChanged && !islandsChanged && sheets != null) bundle.styles.setRuntimeSheets(sheets)
            if (islandsChanged) dev.nextnative.style.NNStyleTable.lastRuntimeSheets = null
            // web islands: the page's files come from the companion (the dev bundle has no web/), the rest from `next dev`
            dev.nextnative.web.NNWebShell.devOrigin = companionBase
            dev.nextnative.web.NNWebShell.bundle = bundle
            manifestJSON = manifestData
            styles = newStyles
            if (islandsChanged) { moduleMap = newMap; islandsTag = newIslands }
            val s = screen ?: NNScreen(bundle, config.initialRoute ?: bundle.initialRoute).also { root = it }
            // every screen on the stack takes the new bundle (styles restyle in place); reloaded islands too: the
            // previous JS context's run-time sheets leave with the old table (iOS: NNDevClient.syncBundle)
            val all = (NNNavigator.screens + s).distinct()
            for (x in all) if (stylesChanged || islandsChanged) x.apply(bundle) else x.bundle = bundle
            if (islandsChanged) hold.reset()
            // a screen with nothing rendered yet (a fresh client: Next Native Go's project switch) and an engine still
            // running: that engine is the previous project's (its module code, JS globals, localStorage file and
            // IndexedDB connections): it goes, the first render starts the new bundle's. iOS reloads here in both cases.
            if (islandsChanged && s.payload != null) NNIslands.reload(s)
            else if (goFresh || (islandsChanged && NNIslands.engine != null)) NNIslands.adopt(bundle)
            goFresh = false
            for (x in all) x.document.setNeedsFlush()
        }
        main.post { dev.nextnative.web.NNWebIslands.preloadIfIdle(activity, dev = true) } // web islands: their page loads while the islands run
        val what = listOfNotNull("styles".takeIf { stylesChanged }, "islands".takeIf { islandsChanged }).joinToString(" and ").ifEmpty { "route table" }
        NNDevLog.add("info", String.format("next-native: dev bundle %s updated in %.0f ms (download %.0f)", what,
            (SystemClock.elapsedRealtimeNanos() - t0) / 1e6, (fetched - t0) / 1e6))
        // another next.config basePath (the bundle set it): the route asked before is another server path, and the HMR
        // socket another URL (one opened before the bundle loaded waits on an upgrade next dev never answers)
        val baseChanged = (NNBasePath.path to NNBasePath.trailingSlash) != base
        if (baseChanged) hmr.reconnect()
        return islandsChanged || baseChanged
    }

    private val engineQuery by lazy { dev.nextnative.js.NNJSEngine.engineName?.let { "?engine=" + URLEncoder.encode(it, "UTF-8") } ?: "" }

    private data class Five<A, B, C, D, E>(val a: A, val b: B, val c: C, val d: D, val e: E)

    /** The style table's font files (`fonts/x.woff2`): the companion converts them to TTF for Android (Font.Builder
     *  rejects WOFF2); kept under the style table's name. */
    private fun downloadFonts(styleTable: ByteArray) {
        val names = Regex("\"fonts/([^\"/?#]+)\"").findAll(String(styleTable, Charsets.UTF_8)).map { it.groupValues[1] }.toSet()
        for (name in names) {
            if (NNDevCache.file("fonts/$name").isFile) continue
            NNDevCache.write("fonts/$name", get("fonts/" + URLEncoder.encode(name, "UTF-8") + "?format=ttf"))
        }
    }

    /** Fetches the screen's route from `next dev` and renders it; a screen with nothing (or a loading state) shows
     *  the rows as they stream in. nn-core. */
    fun refresh() {
        val s = screen ?: return
        stream?.cancel()
        val gen = ++generation
        val route = s.route
        val entry = s.documents.render
        val t0 = SystemClock.elapsedRealtimeNanos()
        val requestedAt = NNNavigator.clock()
        // a navigation (something on screen): no rows that leave its content pending outside every Suspense boundary
        // (a page without loading.tsx: what shows stays, the spinner over it, as Chrome and the release path keep it:
        // nav/NNStreamSnapshots.shows; iOS NNRouter's `hasPendingOutsideSuspense`). A pushed screen, a tab's first page too:
        // the page it leaves shows until its first rows (only the launch's screen has nothing to keep)
        val navigating = s.payload != null || s !== root
        // the screen left this route before its answer: Back undid a pushed page (a segment entry or a screen) that had not
        // committed yet (no loading.tsx). Its answer shows nothing, as the release path's (a superseded swap, NNNavigator.show
        // on a detached screen); it took over the page Back returned to (app-router-conformance-22-fix §3)
        fun left() = s.isDetached || !s.acceptsAnswer(route, entry)
        val partial: ((NNRoutePayload) -> Unit)? = if (s.payload == null || source == "loading") { p ->
            // (nothing before next dev's `_revealAfter` row: nav/NNStreamSnapshots.shows, iOS NNRouter)
            gated {
                if (gen == generation && !left() && !p.awaitsReveal && !(navigating && dev.nextnative.nav.NNStreamSnapshots.holdsSwap(p, s.pendingSwap?.depth ?: 0))) show(s, p, "loading")
            }
        } else null
        fun fetchFailed(title: String, e: Throwable, reason: String = e.message ?: e.toString()) {
            stream = null
            report(NNDevOverlay.Kind.FETCH, title, e)
            // a page that shows nothing yet says why on the page too, with a tap to retry (iOS NNRouter.showError)
            if (s.payload == null || source == "loading") {
                show(s, NNNavigator.errorPage(s.bundle, route, unreachable(reason, config.server) ?: reason), "error")
            }
            main.post {
                overlay.busy = false
                if (unshown == route) unshown = null
                if (pending == route) pending = null
                showCompiling()
            }
            // next dev answers a route it cannot compile or render with 500: its page shows why
            if (Regex("→ 5\\d\\d").containsMatchIn(e.message ?: "")) showWeb(NNDevErrorWeb.Kind.ROUTE, e.message ?: "")
            val waiting = ArrayList(loaded)
            loaded.clear()
            waiting.forEach { it() }
        }
        fun finished(r: Result<NNRouteStream.Outcome>) {
            if (gen != generation) return
            // Until the gesture ends, the requested page may be parked while the previous page is mounted.
            // On cancel it needs this exact response. On commit the normal left() check discards it.
            if (s.document.restoringPreview) {
                s.afterPreview = { if (!stopped) finished(r) }
                return
            }
            if (left()) {
                stream = null
                if (source == "loading") source = sourceBelow
                main.post { overlay.busy = holding.get() > 0 }
                val waiting = ArrayList(loaded)
                loaded.clear()
                waiting.forEach { it() }
                return
            }
            r.onSuccess { o ->
                when (o) {
                    is NNRouteStream.Outcome.Redirect -> {
                        // (a server path: the route below next.config basePath, NNBasePath; outside it is not the app's)
                        val location = NNRouteStream.withoutRSCQuery(o.location).let { if (it.startsWith(config.server)) it.removePrefix(config.server) else it }
                        val target = location.takeIf { it.startsWith("/") }?.let { NNBasePath.route(it) }
                        // (the route, its history entry and next/navigation follow, as a release build's NNNavigator.adoptRedirect)
                        if (target != null) { if (target != s.route) NNNavigator.landed(s, target); refresh() } else {
                            // End the held navigation too. Keep the Location detail in the dev tools.
                            fetchFailed("$route redirects off the app", IOException(location), "This page redirects outside the app.")
                        }
                    }
                    is NNRouteStream.Outcome.Payload -> {
                        val done = stream
                        stream = null
                        // the app's proxy rewrote the route (or did not): the route table learns it before the payload shows,
                        // as the release path's requests (NNRouteRequest) and iOS's router do. Without it a launch on `/` that
                        // the proxy rewrites into another root layout's page kept that root's layouts on the first link to a
                        // page the table places under the layouts of `/`'s own page (Edge: the landing's, over /login)
                        if (s.interception == null) dev.nextnative.app.NNRouteRequest.learn(s.bundle, route.substringBefore('?'), done?.rewrittenPath)
                        show(s, o.payload, "live")
                        if (s.interception == null && s.route == route) NNNavigator.visited(s.bundle, route, o.payload, requestedAt)
                        renderedAt = System.currentTimeMillis().toDouble()
                        main.post { overlay.hide(NNDevOverlay.Kind.FETCH) }
                        val thrown = thrown(o.payload.tree)
                        if (thrown != null) {
                            main.post { overlay.show(NNDevOverlay.Kind.FETCH, "Server error", thrown) } // a tap reopens the panel once closed
                            showWeb(NNDevErrorWeb.Kind.ROUTE, thrown)
                        } else main.post { errorWeb.hide(NNDevErrorWeb.Kind.ROUTE) }
                        val marks = synchronized(this@NNDevClient) { launchMarks.also { launchMarks = null } }
                        if (marks != null) goShows(s, route, "content")
                        if (marks != null) NNDevLog.add("info", "next-native: dev launch $route: " + (marks + ("content" to NNBenchMarker.msSinceProcessStart()))
                            .joinToString(", ") { String.format("%s %.0f", it.first, it.second) } + " ms since process start")
                        NNDevLog.add("info", String.format("next-native: %s live in %.0f ms (response headers %.0f, body %.0f)", route,
                            (SystemClock.elapsedRealtimeNanos() - t0) / 1e6, done?.headersMs ?: 0.0, done?.bodyMs ?: 0.0))
                        didLoad(o.payload)
                        val waiting = ArrayList(loaded)
                        loaded.clear()
                        waiting.forEach { it() }
                    }
                }
            }.onFailure { fetchFailed("Could not refresh $route", it) }
        }
        val onDone: (Result<NNRouteStream.Outcome>) -> Unit = { r -> gated { finished(r) } }
        val launch = launchRequest?.takeIf { it.route == route && it.server == config.server }
        launchRequest?.takeIf { it !== launch }?.stream?.cancel()
        launchRequest = null
        mark("request", at = launch?.at)
        stream = launch?.adopt(partial, onDone)
            ?: NNRouteStream.start(route, config.server, hmr = true, moduleMap = s.bundle.moduleMap, partial = partial, done = onDone)
    }

    /** `path` as a link's soft navigation (dev and agent `navigate`; iOS: router.navigate): a history entry, the page
     *  segment swapped, the layouts kept. It used to be rendered over the page shown as a refresh is, whose patch kept the
     *  client components both pages render (sibling-page-remount). */
    fun navigate(path: String, done: (() -> Unit)? = null) = main.post {
        val from = NNNavigator.top
        if (from == null) { // the launch screen, not on the stack yet: its route
            NNCore.post {
                val s = root ?: return@post
                s.route = path
                source = "loading"
                done?.let { loaded.add(it) }
                refresh()
            }
            return@post
        }
        NNNavigator.navigate(from, path, false)
        if (done != null) main.post { NNCore.post { whenShown(SystemClock.uptimeMillis() + 15_000, done) } } // (after its load)
    }

    /** `done` once the page on top shows its route's answer (iOS: NNAutomation.settle), 15 s at most (the CLI's own wait). nn-core. */
    private fun whenShown(deadline: Long, done: () -> Unit) {
        val s = screen
        if (s != null && s.payload != null && s.pendingSwap == null && source != "loading" || SystemClock.uptimeMillis() > deadline) return done()
        NNCore.postDelayed({ whenShown(deadline, done) }, 16)
    }

    /** `done` once `s`'s islands mounted (nothing pending: NNIslands.mounted), or at `deadline` (uptime ms). nn-core. */
    private fun whenIslandsMounted(s: NNScreen, deadline: Long, done: () -> Unit) {
        if (stopped) return
        if (NNIslands.mounted(s) || SystemClock.uptimeMillis() > deadline) return done()
        NNCore.postDelayed({ whenIslandsMounted(s, deadline, done) }, 16)
    }

    /** A screen the navigator pushed (an in-app link): its route comes live from `next dev` like any refresh, and a
     *  later `navigate` or refresh supersedes it (one stream at a time). nn-core. */
    fun loadPushed(s: NNScreen): Boolean {
        if (s !== screen) return false
        if (source != "loading") sourceBelow = source
        source = "loading"
        refresh()
        return true
    }

    /** A file the companion serves under `/__nn/` (the inspector's `styles-debug.json`); blocks: not on main or nn-core. */
    fun companionData(path: String): ByteArray = get(path)

    /** A message to the companion (inspector: `dom-changed`, `inspect-node`). */
    fun sendToCompanion(message: Map<String, Any?>) { companion?.send(message) }

    /** `reload` for agents: bundle and route again; `done` runs on nn-core once the route rendered. */
    fun reloadForAgent(done: () -> Unit) {
        NNCore.post { loaded.add(done) }
        serial { reload() }
    }

    /** Renders a payload into the screen (nn-core): its islands are adopted or mounted (NNIslands.render). A screen the
     *  activity does not show yet (the launch had no bundle) is shown with its first content. */
    private fun show(s: NNScreen, payload: NNRoutePayload, source: String) {
        val first = s.payload == null
        NNNavigator.announceRoute(s) // (a link's segment push: its route, as a release build's NNNavigator.show)
        NNIslands.render(s, payload)
        val rows = source == "loading" && mark("rows")
        this.source = source
        main.post { overlay.busy = holding.get() > 0 } // a held screen still waits for its client components (ensure)
        if (first) main.post { if (stopped) return@post; MainActivity.current?.let { a -> if (a.currentScreen !== s && !NNNavigator.contains(s)) a.show(s) }; overlay.hide(NNDevOverlay.Kind.NOTICE) }
        if (rows) goShows(s, s.route, "rows") // (after the screen is shown)
    }

    /** A route with stylesheets the style table has not seen yet: let the companion convert them. They count as seen only
     *  once that sync returned: a held swap retried before (the islands rebuilt, web-pending cleared) stays held rather
     *  than going in with the old table (island-page-white-flash fix). nn-core. iOS: NNDevClient.router(_:didLoad:for:). */
    private fun didLoad(payload: NNRoutePayload) {
        val hrefs = payload.resources.css.toSet()
        val seen = cssHrefs ?: run { cssHrefs = HashSet(hrefs); return }
        val fresh = hrefs - seen - cssConverting
        if (fresh.isEmpty()) return
        val route = screen?.route ?: run { seen.addAll(fresh); return }
        cssConverting.addAll(fresh)
        serial {
            try { syncBundle(route, false) } catch (e: Exception) { report(NNDevOverlay.Kind.FETCH, "Could not reload styles", e) }
            NNCore.post { cssConverting.removeAll(fresh); cssHrefs?.addAll(fresh) }
            retryHeld() // (a swap held on them; posted after the line above)
        }
    }

    /** NNDevHooks.missingParts: `payload`'s stylesheets the style table has not seen (`didLoad` asks for them) or its client
     *  modules the loaded islands lack (asked now). nn-core. iOS: NNDevClient.router(_:isMissingPartsOf:). */
    fun missingParts(payload: NNRoutePayload): Boolean {
        val css = cssHrefs?.let { !it.containsAll(payload.resources.css) } ?: false
        val pending = webPending
        val web = pending.isNotEmpty() && payload.clientModules.any { pending.contains(it.modulePath ?: it.id) }
        return NNIslands.lacksModules(payload) || css || web
    }

    /** The screens' held swaps try again (a part they waited for came). */
    private fun retryHeld() = NNCore.post { for (x in (NNNavigator.screens + listOfNotNull(screen)).distinct()) x.retryHeldRender() }

    /** A route request waits on next dev (`waiting`) or got its answer: the CLI's prewarmer holds off meanwhile
     *  (dev/prewarm.ts), and the dev button says `Compiling <route>…` while next dev builds (its indicator's word).
     *  Main. iOS: NNDevClient.wait. */
    private fun wait(route: String, waiting: Boolean) {
        if (waiting) {
            waits.add(route)
            if (page(route) in visited && NNNavigator.awaitsContent(route)) {
                pending = route
                pendingSince = SystemClock.uptimeMillis()
            }
        } else if (waits.remove(route) && visited.add(page(route)) && NNNavigator.awaitsContent(route)) unshown = route
        companion?.send(mapOf("type" to "route-fetch", "route" to route, "waiting" to waits.isNotEmpty())) // (`route`: the one that changed)
        showCompiling()
    }

    /** A link on the screen: the CLI's prewarmer compiles its page next (dev/prewarm.ts), as a release build
     *  prefetches it. Main. */
    private fun linked(route: String) {
        if (links.add(route)) companion?.send(mapOf("type" to "link", "route" to route))
    }

    private fun page(route: String): String =
        screen?.bundle?.let { NNRoutes.of(it.manifest).match(route)?.page?.page } ?: route.substringBefore('?')

    /** The pill: while next dev builds, and on a page's first visit: next dev compiles a page on its first request, and
     *  with a warm `.next` it says so late or never (Turbopack's `building` comes ~130 ms into a compile; loading its
     *  modules and their first render are not part of it). 0.1 s in, so that a page the prewarmer compiled does not flash
     *  it. iOS: NNDevClient.showCompiling. */
    private fun showCompiling() {
        unshown?.let { if (!NNNavigator.awaitsContent(it)) unshown = null }
        pending?.let { if (!NNNavigator.awaitsContent(it)) pending = null }
        val compiling = if (building) waits.lastOrNull() else null
        val first = waits.lastOrNull { page(it) !in visited } ?: unshown
        val manifest = screen?.bundle?.manifest
        val indicator = devWait.indicator(onLaunchStep == null && overlay.buttonVisible, compiling != null, first != null,
            pending, pending?.let(::page), manifest?.get("cacheComponents") == true || manifest?.get("staticExport") != null)
        if (indicator == NNDevWait.Indicator.SPINNER) pending = null
        overlay.loading = indicator == NNDevWait.Indicator.RING && SystemClock.uptimeMillis() - pendingSince >= 150 && !overlay.isPill
        pillRoute = if (indicator == NNDevWait.Indicator.PILL) (compiling ?: first)?.substringBefore('?') else null
        main.removeCallbacks(openPill)
        main.removeCallbacks(recheck)
        if (pillRoute != null && !building && overlay.compiling == null) main.postDelayed(openPill, 100) else overlay.compiling = pillRoute
        if (pending != null) {
            val remaining = pendingSince + 150 - SystemClock.uptimeMillis()
            main.postDelayed(recheck, if (remaining > 0) remaining else 50)
        } else if (unshown != null) main.postDelayed(recheck, 250) // (until the page's first rows show, or another page is on top)
    }

    // MARK: sockets

    /** `next dev`'s HMR socket (devloop.md §3.3): no events arrive while the build has errors. Socket thread. */
    private fun hmrMessage(m: Map<String, Any?>) {
        if (otherApp) return
        when (m["type"]) {
            "isrManifest" -> main.post {
                val data = m["data"] as? Map<*, *> ?: return@post
                devWait.observe(data, ::page)
            }
            "serverComponentChanges" -> {
                main.post { devWait = NNDevWait() }
                NNPrefetch.invalidate() // the pages navigations loaded (Next's HMR refresh clears its cache)
                NNNavigator.markOthersStale(NNNavigator.top) // the other entries load again when shown (iOS markStale)
                NNCore.post { refresh() }
            }
"building" -> main.post { if (!building) compileStart = SystemClock.uptimeMillis(); building = true; showCompiling() }
            "built" -> {
                main.post {
                    if (building) compiles = (compiles + (compileStart to SystemClock.uptimeMillis())).takeLast(16)
                    building = false
                    showCompiling()
                }
                @Suppress("UNCHECKED_CAST")
                val errors = (m["errors"] as? List<Map<String, Any?>>)?.mapNotNull { it["message"] as? String } ?: emptyList()
                val first = errors.firstOrNull()?.replace(Regex("\u001B\\[[0-9;]*m"), "")
                if (first != null) {
                    main.post { overlay.show(NNDevOverlay.Kind.BUILD, "Build error", first) }
                    // next dev sends it again with every compile while it stays: logged once (iOS loggedBuildError)
                    if (first != loggedBuildError) NNDevLog.add("error", first)
                    loggedBuildError = first
                    main.post { buildFailed = true }
                    showWeb(NNDevErrorWeb.Kind.BUILD, first)
                } else main.post {
                    loggedBuildError = null
                    overlay.hide(NNDevOverlay.Kind.BUILD)
                    val fixed = buildFailed
                    buildFailed = false
                    // fixed: the panel goes and the route renders again (a route error goes once it loads cleanly)
                    if (fixed && (errorWeb.kind == NNDevErrorWeb.Kind.BUILD || errorWeb.kind == NNDevErrorWeb.Kind.ROUTE)) {
                        errorWeb.hide(NNDevErrorWeb.Kind.BUILD)
                        NNCore.post { refresh() }
                    }
                }
            }
            "serverError" -> {
                val json = (m["errorJSON"] as? String)?.let { NNJSON.asObject(try { NNJSON.parse(it) } catch (e: Exception) { null }) }
                val text = json?.get("message") as? String ?: "see the terminal"
                main.post { overlay.show(NNDevOverlay.Kind.BUILD, "Server error", text) }
                showWeb(NNDevErrorWeb.Kind.BUILD, text)
            }
            "reloadPage" -> serial { reload() }
        }
    }

    /** The companion's socket. Socket thread. */
    private fun companionMessage(m: Map<String, Any?>) {
        when (m["type"]) {
            "styles" -> serial {
                try { syncBundle(onCore { screen?.route } ?: "/", false, push = true) } catch (e: Exception) { report(NNDevOverlay.Kind.FETCH, "Could not reload styles", e) }
            }
            "islands" -> serial { reloadIslands() }
            "islands-patch" -> {
                val code = m["code"] as? String ?: return
                @Suppress("UNCHECKED_CAST")
                val modules = (m["modules"] as? List<String>) ?: return
                val received = SystemClock.elapsedRealtimeNanos()
                val url = m["url"] as? String // the patch's own name in error frames (the companion maps them by it)
                serial { applyHotUpdate(code, modules, received, url) }
            }
            "islands-error" -> main.post { overlay.show(NNDevOverlay.Kind.ISLANDS, "Build error", m["message"] as? String ?: "") }
            // web/: no Fast Refresh inside web islands; `modules`: only these are new (the others keep their pages)
            "web-pending" -> {
                webPending = (m["modules"] as? List<*>)?.filterIsInstance<String>()?.toSet() ?: emptySet()
                if (webPending.isEmpty()) retryHeld()
            }
            "web" -> main.post {
                // a save (`changed`): the islands that render a changed module; new web islands (`modules`): theirs
                if (!dev.nextnative.web.NNWebShell.pages) return@post
                if (m["css"] == true) return@post dev.nextnative.web.NNWebIslands.reloadCss() // the page's CSS only: in place
                val changed = (m["changed"] as? List<*>)?.filterIsInstance<String>()?.toSet()
                if (changed != null) {
                    val n = dev.nextnative.web.NNWebIslands.reloadChanged(changed)
                    if (n > 0) Log.i("next-native", "next-native: web islands page changed, $n web island(s) reloaded")
                    return@post
                }
                (m["modules"] as? List<*>)?.let { dev.nextnative.web.NNWebIslands.reloadPages(it.filterIsInstance<String>().toSet()) }
                    ?: dev.nextnative.web.NNWebIslands.reloadPages()
            }
            "reload" -> serial { reload() }
            "navigate" -> (m["path"] as? String)?.let { navigate(it) }
            "hint" -> {
                val key = m["key"] as? String
                val title = m["title"] as? String
                if (key != null && title != null) main.post { overlay.hint(key, title, m["message"] as? String ?: "") }
            }
            "agent" -> {
                val reqId = m["reqId"] ?: return
                val method = m["method"] as? String ?: ""
                @Suppress("UNCHECKED_CAST")
                val params = m["params"] as? Map<String, Any?> ?: emptyMap()
                // no bundle (the error on screen): a call would act on nothing; screenshot shows the error, reload retries it
                val why = bundleFailure
                if (why != null && method != "screenshot" && method != "reload") {
                    companion?.send(mapOf("type" to "agent-result", "reqId" to reqId, "ok" to false, "error" to noBundle(why)))
                    return
                }
                dev.nextnative.automation.NNAutomation.perform(method, params) { ok, value ->
                    companion?.send(if (ok) mapOf("type" to "agent-result", "reqId" to reqId, "ok" to true, "result" to value)
                    else mapOf("type" to "agent-result", "reqId" to reqId, "ok" to false, "error" to value))
                }
            }
        }
    }

    // MARK: Fast Refresh

    /** A client-component edit: React Fast Refresh in the running engine, else a full islands reload. nn-dev thread. */
    private fun applyHotUpdate(code: String, modules: List<String>, received: Long, url: String?) {
        main.post { overlay.hide(NNDevOverlay.Kind.ISLANDS) } // before: errors the update's renders log stay up
        val t0 = SystemClock.elapsedRealtimeNanos()
        when (val r = onCore { NNIslands.applyHotUpdate(code, modules, url) }) {
            is NNIslands.HotUpdate.Applied -> {
                main.post { errorWeb.hide(NNDevErrorWeb.Kind.RUNTIME) }
                // the app's error.tsx / global-error.js shown for an island's error: the page again (React remounts the
                // failed boundary at a refresh in Chrome; the fix's save is such a refresh)
                val reset = onCore { NNIslands.resetIslandError() } == true
                // new client modules (a patch, no new bundle): the screens they held mount now, the holds are asked again
                if (r.added) {
                    hold.reset()
                    onCore { NNIslands.mountHeld() }
                }
                val ms = (SystemClock.elapsedRealtimeNanos() - t0) / 1e6
                val note = (if (r.remounted > 0) ", ${r.remounted} component(s) remounted: hooks changed" else "") +
                    (if (r.added) ", new client modules: held screens mounted" else "") +
                    if (reset) ", the error's segment rendered again" else ""
                // logged on the frame after the commit's transaction is on screen
                afterFrame {
                    val shown = (SystemClock.elapsedRealtimeNanos() - received) / 1e6
                    NNDevLog.add("info", String.format("next-native: fast refresh %s applied in %.1f ms, on screen %.1f ms after the patch arrived%s",
                        modules.joinToString(", "), ms, shown, note))
                }
            }
            is NNIslands.HotUpdate.Failed -> {
                main.post { overlay.show(NNDevOverlay.Kind.ISLANDS, "Runtime error", r.message) }
                showWeb(NNDevErrorWeb.Kind.RUNTIME, r.message, NNDevErrorWeb.JSError("Error", r.message, null))
                NNDevLog.add("error", "next-native: fast refresh ${modules.joinToString(", ")}: ${r.message}")
            }
            is NNIslands.HotUpdate.Reload -> {
                NNDevLog.add("info", "next-native: full reload of the client components: ${r.reason}")
                reloadIslands()
            }
        }
    }

    private fun reloadIslands() {
        main.post { overlay.hide(NNDevOverlay.Kind.ISLANDS); errorWeb.hide(NNDevErrorWeb.Kind.RUNTIME) }
        try {
            syncBundle(onCore { screen?.route } ?: "/", full = true)
            bundleFailure = null
        } catch (e: Exception) {
            report(NNDevOverlay.Kind.FETCH, "Could not reload client components", e)
        }
    }

    /** Runs `action` on main on the frame after the transactions nn-core has queued so far are applied. */
    fun afterFrame(action: () -> Unit) = NNCore.post {
        val s = screen
        if (s == null) main.post(action) else s.afterApplied { Choreographer.getInstance().postFrameCallback { action() } }
    }

    // MARK: logs, hello, errors

    /** JS console output (any level): JS asking for a DOM is a known, explained failure (runtime/dom-errors.js). */
    fun jsLogged(level: Int, msg: String) {
        if (msg.startsWith("[native compatibility] ")) main.post { overlay.hint(msg, "Native compatibility", msg.removePrefix("[native compatibility] ")) }
        if (msg.startsWith("next-native: client component ") && msg.contains("needs a DOM")) main.post { overlay.show(NNDevOverlay.Kind.ISLANDS, "Needs a DOM", msg) }
        if (level == 3) uncaught(msg)?.let { (e, caught) ->
            val title = if (caught) "Caught error" else if (e.rejection) "Unhandled rejection" else "Runtime error"
            main.post { overlay.show(NNDevOverlay.Kind.ISLANDS, title, "${e.name}: ${e.message}", open = !caught) }
            showWeb(NNDevErrorWeb.Kind.RUNTIME, e.message, e, popUp = !caught)
        }
    }

    // MARK: Next's error overlay (NNDevErrorWeb)

    /** Next's overlay for the current route in a panel; the dev button's panel keeps the error behind it. Any thread. */
    private fun showWeb(kind: NNDevErrorWeb.Kind, message: String, error: NNDevErrorWeb.JSError? = null, popUp: Boolean = true) = NNCore.post {
        val route = screen?.route ?: return@post
        val url = config.server.trimEnd('/') + NNBasePath.server(route)
        main.post { errorWeb.show(kind, url, error, "$kind:$message", popUp) }
    }

    /** A server component's thrown error in the payload (not Next's `notFound()`/`redirect()` signals and bailouts). */
    private fun thrown(nodes: List<NNNode>): String? {
        for (n in nodes) {
            val m = when (n) {
                is NNNode.Error -> if (n.digest != null && listOf("NEXT_", "BAILOUT_", "DYNAMIC_SERVER_USAGE").any { n.digest.startsWith(it) }) null
                    else n.message ?: n.digest ?: "Error"
                is NNNode.Element -> thrown(n.children)
                is NNNode.Client -> thrown(n.children)
                is NNNode.Suspense -> thrown(n.children) ?: thrown(n.fallback)
                else -> null
            }
            if (m != null) return m
        }
        return null
    }

    /** An error the islands runtime threw: React's uncaught render errors, event handlers, timers (runtime/islands.js,
     *  prelude.js log them as `[island uncaught] Name: message\nstack`, an island's own boundary as `[island <module>] …`).
     *  One the app's own error boundary caught (`[caught <Boundary>] …`) only turns the dev button red (its badge counts
     *  it), as Chrome shows the app's fallback and only the issues badge; a tap on it in the button's panel opens Next's
     *  overlay as a tap on the badge does. A promise rejection nothing handled (`[unhandled rejection] …`: Hermes's
     *  tracker, NNIslands.unhandledRejection) reaches Next as the browser's `unhandledrejection` event.
     *  The error and whether an error boundary of the app caught it; null for other lines. */
    private fun uncaught(msg: String): Pair<NNDevErrorWeb.JSError, Boolean>? {
        // `[island uncaught]`, `[uncaught]`, `[island <module>]` (the island's own boundary caught it), `[caught <Boundary>]`
        val prefix = Regex("^\\[(island .+?|uncaught|caught .+?|unhandled rejection)\\] ").find(msg) ?: return null
        val caught = msg.startsWith("[caught ")
        val rejection = msg.startsWith("[unhandled rejection] ")
        val text = msg.substring(prefix.range.last + 1)
        val head = text.substringBefore('\n')
        val colon = head.indexOf(": ")
        if (colon < 0) return NNDevErrorWeb.JSError("Error", head, null, rejection) to caught
        return NNDevErrorWeb.JSError(head.substring(0, colon), head.substring(colon + 2), text, rejection) to caught
    }

    private fun hello() {
        companion?.send(mapOf(
            "type" to "hello",
            "device" to Build.MODEL + if (isEmulator) " (Emulator)" else "",
            "os" to "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})",
            "app" to activity.packageName,
            "route" to (screen?.route ?: "/"),
            "native" to nativeHash,
        ))
        flushLogs()
    }

    /** The hash of the app's own Kotlin this shell was built with (`NNGenerated.kt`, written by `next-native dev
     *  android`); null in a shell without app Kotlin. */
    private val nativeHash: String? by lazy {
        try { Class.forName("dev.nextnative.generated.NNGenerated").getField("NATIVE_HASH").get(null) as? String } catch (e: Throwable) { null }
    }

    /** Sends the log entries the companion has not seen (also those logged before it connected). Any thread. */
    @Synchronized
    private fun flushLogs() {
        val c = companion ?: return
        if (!c.isOpen) return
        val total = NNDevLog.total
        val missing = total - sentLogs
        if (missing <= 0) return
        for (e in NNDevLog.last(minOf(missing, 500))) c.send(mapOf("type" to "log", "level" to e.level, "msg" to e.msg))
        sentLogs = total
    }

    /** `companion`: the dev bundle's requests (default: next dev's). */
    private fun report(kind: NNDevOverlay.Kind, title: String, e: Throwable, companion: String? = null) {
        failed = true
        val raw = e.message ?: e.toString()
        val message = (if (companion != null) unreachable(raw, companion, companion = true) else unreachable(raw, config.server)) ?: raw
        main.post { overlay.show(kind, title, message) }
        NNDevLog.add("error", "$title: $message")
        if (launchMarks != null) onLaunchStep?.let { f -> main.post { if (!stopped) f("failed") } }
    }

    @Volatile private var actionIds: Map<String, String> = emptyMap()

    /** Client modules a screen needs and the loaded islands lack (NNModuleHold); `holding`: companion answers awaited. */
    private val hold = NNModuleHold()
    private val holding = java.util.concurrent.atomic.AtomicInteger()

    /** islands.js `load` (any thread): "" holds the module's island; the companion is asked once per islands generation. */
    fun missingModule(ref: String): String = hold.answer(ref) { generation -> Thread({ ensure(ref, generation) }, "nn-dev-ensure").start() }

    /** A held module: the companion answers once the islands rebuild next dev's new manifest started is done. With it,
     *  the islands reload once (as on its `islands` message: whichever comes first; the other finds nothing new).
     *  Without it, or when the reloaded islands still lack it, the held islands mount again and show the error with the
     *  companion's reason (the build error). The dev button spins meanwhile: a held screen whose page is all client
     *  components (a "use client" layout) has no server content to show. iOS: NNDevClient.ensure. */
    private fun ensure(ref: String, generation: Int) {
        holding.incrementAndGet()
        main.post { overlay.busy = true }
        var patch = false
        val answer: String? = try {
            val o = NNJSON.asObject(NNJSON.parse(get("islands/ensure?module=" + URLEncoder.encode(ref, "UTF-8"), timeout = 600_000)))
            patch = o?.get("patch") == true
            if (o?.get("present") == true) null else o?.get("error") as? String ?: "the companion does not have it"
        } catch (e: Exception) {
            "the companion did not answer: ${e.message}"
        }
        serial {
            try { held(ref, generation, answer, patch) } finally { holding.decrementAndGet(); main.post { overlay.busy = holding.get() > 0 } }
        }
    }

    /** The companion's answer for a held module (`answer` null = present). `patch`: it came as a patch, sent over the
     *  socket before this answer: applied, it mounts the screen (applyHotUpdate) and this generation is over; not
     *  applied 2 s later, the islands reload as without one. nn-dev thread. */
    private fun held(ref: String, generation: Int, answer: String?, patch: Boolean = false) {
        if (hold.generation != generation) return // the islands changed meanwhile (a bundle, or the patch with it)
        if (answer == null && patch) {
            holding.incrementAndGet()
            main.postDelayed({
                serial { try { held(ref, generation, null) } finally { holding.decrementAndGet(); main.post { overlay.busy = holding.get() > 0 } } }
            }, 2_000)
            return
        }
        var why = answer
        if (why == null) {
            reloadIslands()
            if (hold.generation != generation) return
            why = "the companion's islands bundle has it, the one this app loaded does not"
        }
        hold.fail(ref, why)
        onCore { screen?.let { if (it.payload != null) NNIslands.reload(it) } }
    }

    /** A Server Action name of the dev bundle -> its id: the companion's copy of next dev's server reference manifest,
     *  asked again for a name it does not know yet (a route compiled since). Off main. iOS: NNServerActions.resolve. */
    fun actionId(name: String): String? {
        actionIds[name]?.let { return it }
        val m = NNJSON.asObject(NNJSON.parse(get("server-references.json"))) ?: return null
        actionIds = m.entries.mapNotNull { (k, v) -> (v as? String)?.let { k to it } }.toMap()
        return actionIds[name]
    }

    // MARK: plumbing

    /** A file the companion serves under `/__nn/`. */
    /** `cached`: the bytes the cache has, sent as `If-None-Match` (the companion's ETag: their SHA-256's first 16 bytes
     *  in hex); a 304 returns them. A big app's first build outlasts the timeout: asked with `X-NN-Wait: progress`, the
     *  companion answers within a second, a 202 saying what it builds (cli/dev/companion.ts `patient`); the dev button's
     *  pill shows it and the file is asked again. A read that times out is asked again too: the companion took the
     *  connection, its build holds its event loop. Only a companion that is gone (the connection refused) or answers an
     *  error is an error. iOS: NNDevClient.get */
    private fun get(path: String, cached: ByteArray? = null, timeout: Int = 60_000): ByteArray =
        fetch(path, cached?.let { NNDevDownload.tag(it) }, timeout, null).second ?: cached!!

    /** `get` into a file (NNDevDownload: a big file never sits in the Java heap): `tag` is the file's the cache has (a
     *  304 leaves it); the file's new tag. */
    private fun getFile(path: String, tag: String?, dest: java.io.File): String = fetch(path, tag, 60_000, dest).first!!

    /** (tag, bytes): into `dest` only the tag, else the bytes; a 304 gives (`tag`, null). */
    private fun fetch(path: String, tag: String?, timeout: Int, dest: java.io.File?): Pair<String?, ByteArray?> {
        while (true) {
            val base = companionBase ?: throw IOException("no companion")
            val c = URL("$base/__nn/$path").openConnection() as HttpURLConnection
            c.setRequestProperty("X-NN-Wait", "progress")
            companionToken?.let { c.setRequestProperty("X-NN-Token", it) }
            config.app?.let { c.setRequestProperty("X-NN-App", it) }
            c.useCaches = false
            c.connectTimeout = 5_000
            c.readTimeout = timeout // the first islands build can take seconds
            if (tag != null) c.setRequestProperty("If-None-Match", "\"$tag\"")
            try {
                c.connect() // (a connect timeout: no companion there, an error)
                val status = try { c.responseCode } catch (_: java.net.SocketTimeoutException) { continue }
                if (status == 304 && tag != null) return tag to null
                if (status == 409) throw OtherApp(String(c.errorStream?.use { it.readBytes() } ?: ByteArray(0)) +
                    ". Start this app's own session in its folder: $devCommand.")
                if (status == 202) {
                    val wait = (NNJSON.asObject(NNJSON.parse(c.inputStream.use { it.readBytes() })))?.get("wait") as? String
                    if (wait != null) main.post { overlay.progress = wait }
                    continue
                }
                if (status != 200) throw IOException("GET $base/__nn/$path → $status")
                return if (dest != null) c.inputStream.use { NNDevDownload.save(it, dest, c.contentLengthLong) } to null
                else null to c.inputStream.use { it.readBytes() }
            } finally {
                c.disconnect()
            }
        }
    }

    /** One bundle operation at a time, in arrival order. */
    private fun serial(work: () -> Unit) {
        if (stopped) return
        serialThread.execute {
            try { work() } catch (e: Throwable) { Log.e(NNDevLog.TAG, "dev: $e", e) }
        }
    }

    /** Runs `block` on nn-core and waits for it (from the nn-dev thread; inline on nn-core). */
    private fun <T> onCore(block: () -> T): T {
        if (NNCore.isCurrent) return block()
        val latch = CountDownLatch(1)
        var result: Result<T>? = null
        NNCore.post { result = runCatching(block); latch.countDown() }
        latch.await()
        return result!!.getOrThrow()
    }

    private fun ws(origin: String): String = origin.replaceFirst(Regex("^http"), "ws").trimEnd('/')
}

/** A client module a screen needs and the loaded dev islands lack: a route's first visit races the islands rebuild
 *  next dev's new manifest started (a package's client component). Its island holds (renders nothing) while the
 *  companion waits for that rebuild (NNDevClient.ensure); asked again once that failed, it says why. Any thread.
 *  iOS: NNModuleHold. */
internal class NNModuleHold {
    private val asked = HashSet<String>()
    private val failed = HashMap<String, String>()
    /** Bumped when the islands change: what was asked and failed before is asked again. */
    @Volatile var generation = 0
        private set

    /** "" = hold; `ask` runs once per module and islands generation. Else why it fails. */
    fun answer(ref: String, ask: (Int) -> Unit): String {
        val (why, gen, first) = synchronized(this) { Triple(failed[ref], generation, asked.add(ref)) }
        if (why != null) return why
        if (first) ask(gen)
        return ""
    }

    fun fail(ref: String, why: String) = synchronized(this) { failed[ref] = why.ifEmpty { "it did not come" } }

    fun reset() = synchronized(this) { asked.clear(); failed.clear(); generation++ }
}

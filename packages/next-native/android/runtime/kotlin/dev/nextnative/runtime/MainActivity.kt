// The next-native shell's activity (framework Activity, no AndroidX). It hands the
// window's viewport to nn-core, holds the first frame until the first mount transaction is on screen, and marks
// content-ready on the frame after (NNBenchMarker). Dark mode changes restyle in place (the manifest's configChanges
// include uiMode), as on iOS. Extras: --ez NNBench true (NNBenchMarker writes nn-bench.json and its logcat lines: bench
// launches only, debuggable builds always; NNLaunch.bench), --ez NNSampler true (the probe's sampler), --ez NNLaunchTimings true,
// --es NNRoute /path (another route: embedded, else its loading state, else from the server with the first frame held
// for it; content-ready is marked when its page shows), --ez NNPrefetch false (no link prefetch), --ei NNPrefetchBytes
// <n> (the prefetch cache's byte budget), --ez NNDumpTree true
// (nn-tree.json + nn-page.png, debugging), --ei NNScrollTo <css px>,
// --es NNJSBench feed|search|small (dev.nextnative.js.NNJSBench after the islands mount), --es NNServerUrl <url> (the
// server for Server Actions, fetch and pages the bundle lacks; through `adb reverse`), --ez NNTapProbe true (tap → pixels,
// app/NNTapFrames), --ez NNWebTimings true (web islands' milestones and bridge latencies → nn-web.json), --ez NNWebPrewarm
// false, --ei NNWebEndRenderer <ms> (the WebView renderer ends that long after the first island page loaded: the
// recovery test), --ez NNAnimTrace true (CSS animation values per frame, logcat NNAnim: render/NNAnimator), --ez NNLayoutTrace true (the frames main applies, logcat NNLayout); OTA by
// deployment (SPEC §15, app/NNDeployment.kt): --es NNResumeMinutes <m> (a resume checks after m minutes in the background),
// --es NNStoreLookup <url> (the update gate's store answer), --es NNUpdateGateSeen "<versionCode> <seconds>".
// NNServerUrl, NNResumeMinutes, NNStoreLookup, NNUpdateGateSeen, NNDumpTree and NNInspector: debuggable builds only
// (`debuggable` below); NNPrefetch, NNPrefetchBytes, NNSegmentNavigation, NNViewTransitions, NNVTBack, NNVirtualization:
// builds with diagnostics (NNDiagnostics.ON); NNBench (timings in logcat) and NNRoute (a path only: what a link of the
// app's scheme opens) in every build: the launch benches measure plain release builds. The activity
// hosts the navigator's stack of screens (app/NNNavigator), routes activity results (app/NNActivityResults), back
// (predictive back on API 33+, onBackPressed below), the user's input and its lifecycle to OTA (the launch and resume
// windows) and the web APIs.

package dev.nextnative.runtime

import dev.nextnative.app.NNSystemBars
import android.app.Activity
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Choreographer
import android.view.View
import android.view.ViewTreeObserver
import android.view.WindowInsets
import android.widget.FrameLayout
import android.widget.TextView
import dev.nextnative.app.NNActivityResults
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNDiagnostics
import dev.nextnative.app.NNHttp
import dev.nextnative.app.NNNavigator
import dev.nextnative.app.NNTapFrames
import dev.nextnative.app.NNLaunch
import dev.nextnative.app.NNScreen
import dev.nextnative.app.NNScreenView
import dev.nextnative.app.NNSplash
import dev.nextnative.app.NNViewport
import dev.nextnative.bench.NNBenchMarker

/** `open`: Next Native Go opens each project in its own activity over Go's home (dev/NNGoProject.kt). */
open class MainActivity : Activity() {
    private var host: NNScreenView? = null
    private var container: FrameLayout? = null
    private var started = false
    private var screen: NNScreen? = null
    @Volatile private var mounted = false
    private var marked = false
    private var firstDraw: ViewTreeObserver.OnPreDrawListener? = null
    /** When the first draw began waiting for the launch screen's client components (uptime ms; 0: not yet). */
    private var holdSince = 0L
    private var viewport: NNViewport? = null
    private val main = Handler(Looper.getMainLooper())

    companion object {
        /** The activity on screen (the dev layer and automation reach the screen through it). */
        @Volatile private var ref: java.lang.ref.WeakReference<MainActivity>? = null
        val current: MainActivity? get() = ref?.get()
        /** The route a relaunched activity opens (NNNavigator.closeForRelaunch), set by the one the system ended. */
        private var relaunchRoute: String? = null
        /** The last activity finished (Back at the root) in this live process: its screens were closed (onDestroy), the
         *  next one opens the bundle's initial route as a new document, as a cold start does. */
        private var reopen = false
    }

    /** The view of the screen on top of the navigator's stack (main; the launch screen's at the root), the launch
     *  screen, and the viewport screens lay out for. */
    val screenView: NNScreenView? get() = NNNavigator.topView ?: host
    val currentScreen: NNScreen? get() = screen

    /** Shows `s` (main): the dev layer's screen when the launch had no bundle, or a new one. It lays out for the
     *  activity's viewport on nn-core. */
    fun show(s: NNScreen) {
        if (screen === s) return
        val v = viewport ?: return
        bind(s)
        NNCore.post { s.applyViewport(v) }
        dev.nextnative.js.NNIslands.firstFrameShown(s) // islands mount once JS is ready (the launch frame is long gone)
    }

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(newBase)
        NNLaunch.start(newBase) // nn-core starts reading the bundle while the activity is created
    }

    /** The extras that steer the server, the update gate, adoption, dumps and the JS inspector are read in debuggable
     *  builds only: the activity is exported (any app, and through its BROWSABLE deep-link filter any web page with an
     *  `intent:` link, can send extras; security-review F1). Release harnesses build with NN_DEBUGGABLE=1. */
    private val debuggable get() = applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        NNLaunch.mark("onCreate")
        dev.nextnative.app.NNSystemSignIn.restore(savedInstanceState) // a sign-in pending when the old process ended
        dev.nextnative.modules.NNAppHookRegistry.launch(this, intent, savedInstanceState != null) // modules' lifecycle hooks (modules/NNAppHooks.kt)
        // the density and font size the screens are made at (an activity made again in a live process at a new one: they
        // lay out again)
        NNNavigator.checkDensity(resources.configuration.densityDpi, resources.displayMetrics.density)
        dev.nextnative.app.NNWakeLock.apply(this) // navigator.wakeLock's flag on a window made again
        fontScale = resources.configuration.fontScale
        NNCore.post { dev.nextnative.dom.NNDocument.textScale(fontScale) } // the text-scale opt-in's initial font size
        NNLaunch.bench = debuggable || intent?.getBooleanExtra("NNBench", false) == true
        dev.nextnative.app.NNDeployments.benchLaunch = intent?.getBooleanExtra("NNBench", false) == true
        if (debuggable) dev.nextnative.js.NNAudioCapture.tone = dev.nextnative.model.NNTestTone.parse( // (test tone: web-audio.js)
            intent?.getStringExtra("NNTestAudio") ?: if (intent?.getBooleanExtra("NNTestMicTone", false) == true) "tone:1000,ramp:3" else null)
        if (NNDiagnostics.ON) NNBenchMarker.startSamplerIfRequested(this) // NNDiagnostics: only
        // the JS bridge's storage (localStorage, IndexedDB, OPFS) lives under the app's files: known before any bundle (a
        // dev shell's first launch has none, and `bind` waits for the dev session's)
        dev.nextnative.js.NNIslands.useContext(this)
        // Register inbox log capture before preparing JS. The script itself is posted to main.
        if (NNDiagnostics.ON) intent?.getStringExtra("NNTestScript")?.let { dev.nextnative.app.NNDevHooks.testScript?.invoke(this, it) }
        // A/B toggles of the benches: builds that keep their diagnostics only (bench / test builds; NNDiagnostics), as any
        // app or web page can send extras to this exported activity (antigravity-security M8)
        if (NNDiagnostics.ON) {
            if (intent?.getBooleanExtra("NNPrefetch", true) == false) dev.nextnative.app.NNPrefetch.disabled = true
            // a new screen per page, as before segment navigation (measurements: A/B in one build)
            if (intent?.getBooleanExtra("NNSegmentNavigation", true) == false) dev.nextnative.app.NNNavigator.segmentNavigation = false
            intent?.getIntExtra("NNPrefetchBytes", 0)?.takeIf { it > 0 }?.let { dev.nextnative.app.NNPrefetch.maxBytes = it }
            // view transitions (render/NNViewTransition): off for the zero-cost A/B (NNVTTrace below: the Chrome comparison)
            if (intent?.getBooleanExtra("NNViewTransitions", true) == false) dev.nextnative.render.NNViewTransition.enabled = false
            if (intent?.getBooleanExtra("NNVTBack", false) == true) dev.nextnative.render.NNViewTransition.animatesBack = true
            // the launch frame's wait for its client components (client-first-frame; 0: off, as before)
            if (intent?.hasExtra("NNClientFirstFrameMs") == true) dev.nextnative.js.NNIslands.launchHoldOverrideMs = intent.getIntExtra("NNClientFirstFrameMs", 0).toLong()
        }
        if (!NNDiagnostics.ON) dev.nextnative.dom.NNGridCpp.setCache(null)
        else { // NNDiagnostics: only (a plain release build drops these probes)
            dev.nextnative.js.NNIslands.bench = intent?.getStringExtra("NNJSBench")
            if (dev.nextnative.js.NNIslands.bench == "animmount") dev.nextnative.js.NNFrameLog.start(this)
            dev.nextnative.js.NNIslands.probe = intent?.getBooleanExtra("NNJSProbe", false) == true
            dev.nextnative.js.NNIslands.inspect = debuggable && intent?.getBooleanExtra("NNInspector", false) == true
            dev.nextnative.js.NNIslands.jit = intent?.getBooleanExtra("NNJSJit", false) == true
            if (debuggable) intent?.getStringExtra("NNServerUrl")?.let { NNHttp.serverOverride = it.trimEnd('/') }
            if (intent?.hasExtra("NNFlexBench") == true) dev.nextnative.layout.NNLayoutBench.benchRuns = intent?.getIntExtra("NNFlexBench", 0) ?: 0
            dev.nextnative.dom.NNGridCpp.requested = intent?.hasExtra("NNGridBench") == true
            dev.nextnative.dom.NNGridCpp.benchRuns = intent?.getIntExtra("NNGridBench", 0) ?: 0
            dev.nextnative.dom.NNGridCpp.setCache(intent?.getStringExtra("NNGridCache"), intent?.getStringExtra("NNGridOnce")) // its measurement cache: 0, direct, else on; compute-once: 0 off, else on
            if (intent?.getBooleanExtra("NNTapProbe", false) == true) NNTapFrames.install(this)
            if (intent?.getBooleanExtra("NNFlushTrace", false) == true) dev.nextnative.dom.NNDocument.flushTrace = true
            if (intent?.getBooleanExtra("NNVTTrace", false) == true) dev.nextnative.render.NNViewTransition.trace = true
            if (intent?.getBooleanExtra("NNAnimTrace", false) == true) dev.nextnative.render.NNAnimator.traceToLog()
            if (intent?.getBooleanExtra("NNLayoutTrace", false) == true) dev.nextnative.render.NNAnimator.layoutTrace = true
            if (debuggable) intent?.getStringExtra("NNResumeMinutes")?.toDoubleOrNull()?.let { dev.nextnative.app.NNDeployments.resumeMinutesOverride = it }
            if (debuggable) intent?.getStringExtra("NNFirstLaunch")?.let { dev.nextnative.app.NNDeployments.firstLaunchOverride = it }
            if (debuggable) intent?.getStringExtra("NNFirstLaunchTimeout")?.toDoubleOrNull()?.let { dev.nextnative.app.NNDeployments.firstLaunchTimeoutOverride = it }
            if (debuggable) intent?.getStringExtra("NNStoreLookup")?.let { dev.nextnative.app.NNUpdateGate.lookupOverride = it }
            if (debuggable) intent?.getStringExtra("NNUpdateGateSeen")?.let { dev.nextnative.app.NNUpdateGate.seenOverride = it }
            intent?.getStringExtra("NNKeyboardTrace")?.let { dev.nextnative.app.NNDevHooks.keyboardTraceStart?.invoke(it) } // per-frame keyboard log (test hooks only: testing/NNKeyboardTrace)
            if (intent?.getBooleanExtra("NNWebTimings", false) == true) { // web islands' milestones → nn-web.json
                dev.nextnative.web.NNWebTimings.dir = getExternalFilesDir(null) ?: filesDir
                dev.nextnative.web.NNWebTimings.enabled = true
            }
            dev.nextnative.web.NNWebShell.endRendererAfterMs = intent?.getIntExtra("NNWebEndRenderer", 0) ?: 0
            intent?.getStringExtra("NNWebWarm")?.let { dev.nextnative.web.NNWebShell.warm = it }
            if (debuggable && intent?.getBooleanExtra("NNDumpTree", false) == true) dev.nextnative.render.NNImages.softwareBitmaps = true
            intent?.getFloatExtra("NNBackdropMinScale", 0f)?.let { if (it > 0f) dev.nextnative.render.NNBackdrop.minScale = it }
        }
        val h = NNScreenView(this)
        host = h
        val c = object : FrameLayout(this) {
            // every invalidation in the app's views passes here: a backdrop re-records only when what is behind it may have changed
            override fun onDescendantInvalidated(child: View, target: View) {
                super.onDescendantInvalidated(child, target)
                dev.nextnative.render.NNBackdrop.invalidated(target)
            }
        }
        container = c
        c.addView(h)
        dev.nextnative.app.NNToastLayer.install(c) // toasts above every screen (its Z: above the screens added later)
        NNSystemBars.drawBehind(window)
        setContentView(c)
        val v = measureViewport()
        windowW = v.width + v.left + v.right
        windowH = v.height + v.top + v.bottom
        bars = intArrayOf(v.left, v.top, v.right, v.bottom)
        viewport = v
        NNNavigator.viewport = v
        h.setInsets(v.left, v.top, v.right, v.bottom)
        applyBarAppearance(v.dark)
        // a deep link's route (`nn-<application id>://…`, as iOS opens it at a cold launch), else the NNRoute extra; a
        // URL a module claims (NNAppHooks.onNewIntent, asked for the launch intent's too, as iOS asks open(_:)) is not routed
        // made again by the system in this process (Color contrast, Bold text): the top page's route, a new document
        val again = relaunchRoute.also { relaunchRoute = null }
        // an activity finished (Back at the root) whose onDestroy has not come yet: the system holds it until the new one
        // is idle (~10 s) when the app is started again right away. Its screens close here, as its onDestroy would have
        // (that one then finds another activity on the navigator and leaves them), and this one reopens.
        (NNNavigator.activity as? MainActivity)?.takeIf { it !== this && it.isFinishing && !it.isChangingConfigurations }?.let { ended ->
            NNNavigator.closeForRelaunch()
            NNNavigator.detach(ended)
            reopen = true
        }
        val reopened = reopen.also { reopen = false }
        dev.nextnative.app.NNUniversalLinks.load(this) // `links`: which https links of the app's domains open a route
        val link = if (again != null) null else intent?.takeIf { it.data != null && !dev.nextnative.modules.NNAppHookRegistry.newIntent(this, it) &&
            !(it.action == android.content.Intent.ACTION_VIEW && dev.nextnative.app.NNSystemSignIn.newIntent(it.data)) }?.data // (a Custom Tab's sign-in answer)
        // NNRoute: a path only (`//host/x` would load another server's page: NNHttp.resolve), as iOS NNRouter.route
        val linked = again ?: dev.nextnative.modules.NNAppLinks.takePending() /* a module opened it (NNAppLinks.open) */ ?: intent?.getStringExtra("NNRoute")?.takeIf { it.startsWith("/") && !it.startsWith("//") && !it.startsWith("/\\") }
            ?: NNNavigator.deepLinkRoute(link, packageName)
        // a link's `#fragment`: the first screen opens scrolled to it (NNNavigator.opensAt); a link of the app's domains it
        // does not open (`links.exclude`): the browser, and this task ends (below); not again when the system makes the
        // activity again after it ended the process (the task's first intent comes back: Chrome would open over the app
        // at every return to it, as NNAppHooks.onLaunch `restored`)
        val fragment = linked?.takeIf { again == null && '#' in it }?.substringAfter('#')
        val route = linked?.substringBefore('#')
        // (the task was made for the link: it ends once the browser has it, in its own task, so Back there returns to
        // where the link was tapped, not to this app's first screen; the screen below is still built and goes with the
        // activity's finish, as after Back at the root)
        if (savedInstanceState == null && linked == null && link != null && dev.nextnative.app.NNUniversalLinks.covers(link.toString()) &&
            dev.nextnative.app.NNUniversalLinks.openOutside(this, link.toString(), newTask = true)) finishAndRemoveTask()
        // measurement baseline: every row of long lists as views (the launch screen renders again without virtual lists)
        val unvirtualized = NNDiagnostics.ON && intent?.getBooleanExtra("NNVirtualization", true) == false
        if (unvirtualized) dev.nextnative.dom.NNDocument.virtualization = false
        val ready = if (route == null && !unvirtualized && !reopened) NNLaunch.awaitScreen(150) else null
        // the splash overlay of an app that has one (app/NNSplash), in the first frame: before the bind, whose first mount
        // may lift a Splash.Root into it
        NNSplash.install(this, c)
        if (ready != null) {
            // the usual launch: nn-core laid the page out for the expected window while the activity was created, so
            // its first transaction is mounted here, before the first traversal (no frame is held for it)
            bind(ready)
            val sync = !NNDiagnostics.ON || intent?.getStringExtra("NNExp")?.contains("async") != true // (NNExp async: an experiment)
            if (sync && NNLaunch.speculative == v && ready.awaitFirst(120)) ready.drain()
            NNCore.post { if (ready.laidOutFor != v) ready.applyViewport(v) }
        } else NNCore.post {
            // a deep link to a route presented `overInitial` (SPEC §10.6a; the bundle is loaded here): the usual launch,
            // the link presented over its first screen once that has mounted (`bind`)
            val initial = if (reopened) NNLaunch.screen?.bundle?.initialRoute else NNLaunch.screen?.route
            if (route != null && again == null && link != null && NNNavigator.presentsOverInitial(route)) {
                presentAfterMount = linked // (its #fragment too: openDeepLink)
                if (reopened) NNLaunch.open(initial ?: "/", force = true)
            } else if (route != null || unvirtualized || reopened) NNLaunch.open(route ?: initial ?: "/", force = unvirtualized || again != null || reopened, fragment = fragment)
            val s = NNLaunch.screen
            if (s == null) {
                main.post { showError() }
                return@post
            }
            main.post { bind(s) }
            s.applyViewport(v) // its transaction is posted after the bind
            // a link's `#fragment` (NNLaunch.open set it): scrolled to after the first frame (before it the page's scroll
            // view has no size, and clamps any offset to 0)
            if (fragment != null && presentAfterMount == null) launchFragment = try { java.net.URLDecoder.decode(fragment.replace("+", "%2B"), "UTF-8") } catch (e: Exception) { fragment }
        }
        // The window's size comes from WindowMetrics where it changes (onCreate, onConfigurationChanged: the views still
        // have the old size there, and so does the container in the first insets dispatch after a resize) and from the
        // container's layout; the insets come with each dispatch (no WindowManager call on the launch path).
        c.setOnApplyWindowInsetsListener { _, insets ->
            val i = NNSystemBars.insets(insets)
            val ime = NNSystemBars.keyboardHeight(insets)
            bars = intArrayOf(i.left, i.top, i.right, i.bottom)
            resize(fromWindow())
            dev.nextnative.app.NNDevHooks.keyboardTrace?.invoke("insets ime=$ime", ime)
            NNNavigator.setKeyboardInset(ime)
            insets
        }
        // the IME's animation frame by frame (API 30+): a page with `interactive-widget=resizes-content` moves its new
        // layout with it (NNNavigator.keyboardAnimation*, render/NNKeyboardMotion)
        if (Build.VERSION.SDK_INT >= 30) c.setWindowInsetsAnimationCallback(object : android.view.WindowInsetsAnimation.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
            private fun ime(a: android.view.WindowInsetsAnimation) = a.typeMask and WindowInsets.Type.ime() != 0
            override fun onPrepare(a: android.view.WindowInsetsAnimation) { if (ime(a)) { dev.nextnative.app.NNDevHooks.keyboardTrace?.invoke("prepare", -1); NNNavigator.keyboardAnimationPrepare() } }
            override fun onStart(a: android.view.WindowInsetsAnimation, b: android.view.WindowInsetsAnimation.Bounds): android.view.WindowInsetsAnimation.Bounds {
                if (ime(a)) {
                    dev.nextnative.app.NNDevHooks.keyboardTrace?.invoke("start to=${c.rootWindowInsets?.getInsets(WindowInsets.Type.ime())?.bottom} duration=${a.durationMillis}", -1)
                    NNNavigator.keyboardAnimationStart(c.rootWindowInsets?.getInsets(WindowInsets.Type.ime())?.bottom ?: 0)
                }
                return b
            }
            override fun onProgress(insets: WindowInsets, running: MutableList<android.view.WindowInsetsAnimation>): WindowInsets {
                if (running.any { ime(it) }) {
                    val px = insets.getInsets(WindowInsets.Type.ime()).bottom
                    dev.nextnative.app.NNDevHooks.keyboardTrace?.invoke("progress $px", px)
                    NNNavigator.keyboardAnimationProgress(px)
                }
                return insets
            }
            override fun onEnd(a: android.view.WindowInsetsAnimation) { if (ime(a)) { dev.nextnative.app.NNDevHooks.keyboardTrace?.invoke("end", -1); NNNavigator.keyboardAnimationEnd() } }
        })
        // a resize the insets and the configuration did not report (a freeform window dragged within one size bucket)
        c.addOnLayoutChangeListener { _, l, t, r, b, ol, ot, or, ob ->
            if ((r - l != or - ol || b - t != ob - ot) && (r - l != windowW || b - t != windowH)) {
                windowW = r - l
                windowH = b - t
                main.post { resize(fromWindow()) }
            }
        }
        // Hold the first frame until the content is in the view tree (TTID = TTFD), then mark on the next frame.
        h.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
            override fun onPreDraw(): Boolean {
                if (!mounted) return false
                // Recheck client progress each frame. A commit can extend the limit but never reset the clock.
                val limit = dev.nextnative.js.NNIslands.launchFrameWaitMs()
                if (!marked && limit > 0) {
                    val now = android.os.SystemClock.uptimeMillis()
                    if (holdSince == 0L) holdSince = now
                    // (a cancelled draw does not always come back: ask for the next frame, checked again there)
                    if (now - holdSince < limit) { h.postInvalidateOnAnimation(); return false }
                }
                h.viewTreeObserver.removeOnPreDrawListener(this)
                firstDraw = null
                if (!marked) {
                    marked = true
                    NNLaunch.mark("firstDraw")
                    Choreographer.getInstance().postFrameCallback {
                        if (isDestroyed) return@postFrameCallback
                        NNSplash.firstFrame()
                        val contentReady = {
                            if (NNLaunch.bench) {
                                // Attest to the mounted screen only for an explicit smoke request.
                                // Keep links, queries and unexpected redirect destinations out of logcat.
                                val path = screen?.route
                                val request = intent?.getStringExtra("NNRoute")
                                val label = if (intent?.getBooleanExtra("NNRouteSmoke", false) == true &&
                                    request != null && path != null &&
                                    path == (intent?.getStringExtra("NNExpectedRoute") ?: request) &&
                                    path.none { it == '?' || it == '#' || it.isWhitespace() }) "route:$path" else "home"
                                NNBenchMarker.markContentReady(this@MainActivity, label)
                                dev.nextnative.app.NNScreenMarks.launched(screen)
                            }
                            else try { reportFullyDrawn() } catch (_: Throwable) {} // (NNBenchMarker's TTFD mark, without its files)
                            NNLaunch.mark("contentReady")
                            NNSplash.contentShown(screen)
                            dev.nextnative.dom.NNGridCpp.afterLaunch()
                            dev.nextnative.layout.NNLayoutBench.afterLaunch()
                        }
                        // a route shown with its loading state first (not embedded): content-ready once its page is
                        val s = screen
                        if (s?.source == "loading") s.onContent = contentReady else contentReady()
                        screen?.let { dev.nextnative.js.NNIslands.firstFrameShown(it) } // islands mount after the first frame
                        screen?.let { dev.nextnative.web.NNWebShell.contentShown(it.bundle, it.route) } // an app with web islands: WebView's provider loads off main
                        dev.nextnative.app.NNMotion.observe(this@MainActivity) // prefers-reduced-motion follows the setting
                        // folds and hinges (foldables), well after the first frame (the sensor service and the window
                        // extensions are not the launch's: reportFullyDrawn counts the frame after it): the screens'
                        // viewport segments, as Chromium reports them (app/NNDisplayFeatures)
                        main.postDelayed({
                            if (!isDestroyed) dev.nextnative.app.NNDisplayFeatures.observe(this@MainActivity) { folds -> NNNavigator.setFolds(folds) }
                        }, 500)
                        // a launch link's `#fragment`: its element now, else (a loading state) the server's render scrolls to it
                        launchFragment?.let { f -> launchFragment = null; screen?.let { s -> NNCore.post { if (!dev.nextnative.forms.NNFormsBridge.scrollToFragment(s.document, f, true)) s.pendingFragment = f } } }
                        screen?.let { NNNavigator.firstFrameShown(it) } // a prerendered shell's dynamic holes, from the server
                        screen?.let { dev.nextnative.app.NNDeployments.launched(this@MainActivity, it, NNLaunch.route ?: it.route) } // SPEC §15: the latest check
                        if (NNDiagnostics.ON) { // NNDiagnostics: only
                            if (intent?.getBooleanExtra("NNLaunchTimings", false) == true) NNLaunch.writeTimings(this@MainActivity)
                            if (debuggable && intent?.getBooleanExtra("NNDumpTree", false) == true) main.postDelayed({ screen?.dump(this@MainActivity) }, 1500)
                            val scrollTo = intent?.getIntExtra("NNScrollTo", -1) ?: -1 // debugging: CSS px
                            if (scrollTo >= 0) h.page.scrollTo(0, (scrollTo * resources.displayMetrics.density).toInt())
                        }
                    }
                }
                return true
            }
        }.also { firstDraw = it })
        ref = java.lang.ref.WeakReference(this)
        dev.nextnative.app.NNDevHooks.activity?.invoke(this, intent, false) // debug builds: the dev client starts
    }

    /** A cold launch's deep link to an `overInitial` route: presented over the first screen once it has mounted. */
    @Volatile private var presentAfterMount: String? = null
    /** A cold launch's link `#fragment` (decoded), scrolled to after the first frame. */
    @Volatile private var launchFragment: String? = null

    private fun bind(s: NNScreen) {
        // A preload can finish during activity recreation. This activity's queued bind would take
        // the screen back from its replacement and send subsequent mounts to the old window.
        if (isDestroyed) return
        val h = host ?: return
        container?.let { dev.nextnative.app.NNSplash.installLate(this, it) } // (before the screen's first frame)
        screen = s
        container?.let { NNNavigator.start(this, it, s, h) }
        s.onMounted = onMounted
        s.attach(h) // applies what is queued already
        dev.nextnative.js.NNIslands.prepare(this, s) // JS starts on nn-core after the queued layout, while main draws
    }

    /** The bound screens' mount callback (a screen outlives the activity: NNLaunch.screen, NNIslands.launchScreen;
     *  onDestroy takes it back, or it held this activity for the process). */
    private val onMounted: (NNScreen) -> Unit = {
        if (!mounted) {
            mounted = true
            NNLaunch.mark("mounted")
            NNSplash.mounted(this) // a Splash.Root lifted over the first frame; API 29–30: the splash window background goes
            host?.invalidate()
            presentAfterMount?.let { r -> presentAfterMount = null; main.post { NNNavigator.openDeepLink(r) } }
        }
        it.applyWindowBackground(window)
    }

    private fun showError() {
        mounted = true
        host?.invalidate()
        if (dev.nextnative.app.NNDevHooks.noBundle?.invoke(this) == true) return // dev: connecting to the servers
        val t = TextView(this)
        // a dev shell `next-native dev` never launched (later launches reconnect to the one that did: NNDevConfig.remembered)
        t.text = if (NNLaunch.error is java.io.FileNotFoundException && dev.nextnative.app.NNDevHooks.noBundle != null) "This dev shell is not connected to a dev server yet.\n\nRun `npx next-native dev android`: it opens this app connected, and later launches reconnect to it."
            else "next-native: could not load the app bundle\n\n${NNLaunch.error ?: "no assets/nn/manifest.json in this APK"}"
        t.setPadding(48, 160, 48, 48)
        t.setTextColor(if (isDark()) Color.WHITE else Color.BLACK)
        setContentView(t)
    }

    /** Rotation, a fold or unfold, a split-screen or freeform resize, dark mode (the manifest's configChanges: the
     *  activity is never recreated, so forms, scroll positions, open sheets and islands keep their state): the screens
     *  restyle and lay out for the new viewport in place (NNNavigator.updateViewport). The window's new size is read from
     *  its WindowMetrics: the views still have the old one here. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val scaled = newConfig.fontScale != fontScale
        fontScale = newConfig.fontScale
        if (scaled) { val s = fontScale; NNCore.post { dev.nextnative.dom.NNDocument.textScale(s) } }
        val old = viewport ?: return
        val h = host ?: return
        val dark = isDark()
        val v = windowViewport()
            ?: NNViewport(if (h.width > 0) h.width - old.left - old.right else old.width,
                if (h.height > 0) h.height - old.top - old.bottom else old.height, old.top, old.bottom, old.left, old.right, dark)
        // Display size (or a display of another density): laid out again at it in place, the frames held until the top
        // screen's new layout shows (as a resize: NNResize)
        if (mounted && v == old && newConfig.densityDpi != NNNavigator.densityDpi) dev.nextnative.app.NNResize.begin(this, old, v)
        if (!NNNavigator.checkDensity(newConfig.densityDpi, resources.displayMetrics.density) && scaled) NNNavigator.textScaleChanged()
        if (dark != old.dark) applyBarAppearance(dark)
        windowW = v.width + v.left + v.right
        windowH = v.height + v.top + v.bottom
        bars = intArrayOf(v.left, v.top, v.right, v.bottom)
        resize(v)
    }

    /** A new viewport (main): every screen lays out for it, the visible ones first; the frames in between are held
     *  until the visible screen's new layout is on screen (NNResize, at most 250 ms), so a rotation or a fold never
     *  shows the old layout at the new size (Chromium waits for the renderer's frame at the new size the same way). */
    private fun resize(v: NNViewport?) {
        val old = viewport
        if (v == null || v == old) return
        viewport = v
        val sized = old == null || old.width != v.width || old.height != v.height
        // the keyboard resizing the window (adjustResize before API 35's edge-to-edge: only the height changes, as the
        // keyboard shows or hides) is not a resize to hold frames and settle for: the focused field is to be shown
        // (ScrollView's onSizeChanged, the field's own request; NNPageScrollView)
        val ime = imeVisible()
        val keyboard = sized && old != null && old.width == v.width && ime != imeAtSize
        if (sized) imeAtSize = ime
        if (sized && mounted && !keyboard) dev.nextnative.app.NNResize.begin(this, old, v)
        NNNavigator.updateViewport(v, keyboard)
    }

    /** The OS font size the native views were made at (Configuration.fontScale). */
    private var fontScale = 0f

    /** Whether the keyboard showed at the last change of the viewport's size. */
    private var imeAtSize = false

    private fun imeVisible(): Boolean =
        Build.VERSION.SDK_INT >= 30 && container?.rootWindowInsets?.isVisible(WindowInsets.Type.ime()) == true

    /** The window's size (px) as last known, and its bars (left, top, right, bottom). */
    private var windowW = 0
    private var windowH = 0
    private var bars = IntArray(4)

    /** The viewport from the window's last known size and bars. */
    private fun fromWindow(): NNViewport? {
        if (windowW <= 0 || windowH <= 0) return null
        val b = bars
        return NNViewport(windowW - b[0] - b[2], windowH - b[1] - b[3], b[1], b[3], b[0], b[2], isDark())
    }

    /** The window's size and bars now (WindowMetrics, API 30+), or null before API 30. */
    private fun windowViewport(): NNViewport? {
        if (Build.VERSION.SDK_INT < 30) return null
        val m = windowManager.currentWindowMetrics
        val i = m.windowInsets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
        return NNViewport(m.bounds.width() - i.left - i.right, m.bounds.height() - i.top - i.bottom, i.top, i.bottom, i.left, i.right, isDark())
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        dev.nextnative.app.NNSystemSignIn.save(outState) // the process may end while the sign-in tab is in front
    }

    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: android.content.Intent?) {
        if (!NNActivityResults.deliver(requestCode, resultCode, data)) super.onActivityResult(requestCode, resultCode, data)
    }

    /** Runtime permission prompts (app/NNPermissions: navigator.geolocation, modules' NNModuleContext.requestPermissions) */
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        if (!dev.nextnative.app.NNPermissions.deliver(requestCode, permissions, grantResults)) super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    }

    /** API 29–32 (no OnBackInvokedCallback): back pops the navigator's stack before finishing. */
    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (!NNNavigator.back()) super.onBackPressed()
    }

    override fun onStart() {
        super.onStart()
        if (started) dev.nextnative.js.NNWebBridge.lifecycle("start")
        started = true
        dev.nextnative.web.NNWebShell.visible(true)
        dev.nextnative.modules.NNAppHookRegistry.foreground(this)
    }

    override fun onResume() {
        super.onResume()
        dev.nextnative.app.NNDeployments.resumedActivity()
        dev.nextnative.app.NNDeployments.foregrounded() // SPEC §15: a resume after `resumeMinutes` checks again (once resumed)
        dev.nextnative.js.NNWebBridge.lifecycle("resume")
        dev.nextnative.app.NNSystemSignIn.resumed() // a sign-in tab closed without an answer
        NNNavigator.resumed() // error pages asked again, their backoff (E1's offline blocker)
    }

    override fun onPause() {
        super.onPause()
        dev.nextnative.app.NNDeployments.paused() // it left the foreground normally: not a crash (the crash guard)
        NNNavigator.paused()
        dev.nextnative.js.NNWebBridge.lifecycle("pause")
        dev.nextnative.app.NNCore.post { dev.nextnative.js.NNIslands.keepLaunchRender() } // launchSnapshot: also here, as iOS at resign-active (Recents)
    }

    override fun onStop() {
        super.onStop()
        // a finished activity's stop the system held until the next one was on screen (started again right after Back at
        // the root): the app is not in the background
        if (current.let { it != null && it !== this }) return
        dev.nextnative.app.NNDeployments.backgrounded()
        dev.nextnative.js.NNWebBridge.lifecycle("stop")
        dev.nextnative.web.NNWebShell.visible(false)
        dev.nextnative.app.NNCore.post { dev.nextnative.render.NNMedia.background() } // box-less media too (SPEC: video/audio)
        dev.nextnative.app.NNCore.post { dev.nextnative.js.NNIslands.keepLaunchRender() } // launchSnapshot (js/NNLaunchSnapshot)
        dev.nextnative.modules.NNAppHookRegistry.background(this)
    }

    // The user's input in the activity's window (touches, keys, a mouse wheel) ends OTA's launch or resume window
    // (SPEC §15.1: no automatic switch after the first input); back gestures and the keyboard report through NNNavigator.
    private var touchX = 0f
    private var touchY = 0f
    private var dragged = false

    override fun dispatchTouchEvent(ev: android.view.MotionEvent): Boolean {
        if (ev.actionMasked == android.view.MotionEvent.ACTION_DOWN) dev.nextnative.app.NNDeployments.userInput()
        // HTML's activation for the navigate listeners: a tap lifted (a touch that moved past the slop is a drag or a
        // scroll, none: Chrome's pointercancel; a second route-sheet drag leaves)
        when (ev.actionMasked) {
            android.view.MotionEvent.ACTION_DOWN -> { touchX = ev.rawX; touchY = ev.rawY; dragged = false }
            android.view.MotionEvent.ACTION_MOVE -> if (!dragged && Math.hypot((ev.rawX - touchX).toDouble(), (ev.rawY - touchY).toDouble()) >
                android.view.ViewConfiguration.get(this).scaledTouchSlop) dragged = true
            android.view.MotionEvent.ACTION_UP -> {
                if (!dragged) NNNavigator.navigateGuard.userActivated()
                dev.nextnative.app.NNScreenMarks.lastTouchUp = ev.eventTime // (bench launches: a screen mark's start)
            }
        }
        dev.nextnative.web.NNWebIslands.touched(ev) // the engine warm waits for a still screen
        NNNavigator.touched(ev) // (so do the tabs made ahead)
        return super.dispatchTouchEvent(ev)
    }

    override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
        if (event.action == android.view.KeyEvent.ACTION_DOWN) dev.nextnative.app.NNDeployments.userInput()
        if (event.action == android.view.KeyEvent.ACTION_DOWN && event.keyCode != android.view.KeyEvent.KEYCODE_BACK &&
            event.keyCode != android.view.KeyEvent.KEYCODE_ESCAPE) NNNavigator.navigateGuard.userActivated()
        // Escape closes the topmost overlay as back does (a sheet, a modal <dialog> or auto popover, an inline overlay)
        if (event.keyCode == android.view.KeyEvent.KEYCODE_ESCAPE && event.action == android.view.KeyEvent.ACTION_DOWN && NNNavigator.escape()) return true
        // Tab / Shift-Tab, and Enter / Space on a focused element that is not a field (dom/NNFocus), before the views
        if (NNNavigator.key(event)) return true
        return super.dispatchKeyEvent(event)
    }

    override fun dispatchGenericMotionEvent(ev: android.view.MotionEvent): Boolean {
        if (ev.actionMasked == android.view.MotionEvent.ACTION_SCROLL) dev.nextnative.app.NNDeployments.userInput()
        return super.dispatchGenericMotionEvent(ev)
    }

    /** Debugging: `am start … --ez NNDumpTree true` while running dumps the screen on top now (nn-tree.json, nn-page.png). */
    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        // singleTask clears the chooser for any new intent, including links and taps claimed by a module.
        dev.nextnative.js.NNWebAuthn.relaunched()
        if (NNDiagnostics.ON && debuggable && intent.getBooleanExtra("NNDumpTree", false)) {
            dev.nextnative.render.NNImages.softwareBitmaps = true
            NNNavigator.dumpVisible(this)
        }
        dev.nextnative.app.NNDevHooks.activity?.invoke(this, intent, true) // `am start -n` with dev extras while it runs (not a deep link: NNDevConfig.from)
        if (dev.nextnative.modules.NNAppHookRegistry.newIntent(this, intent)) return // a module handled it
        // a sign-in in a Custom Tab coming back (app/NNSystemSignIn: the Auth Tab's comes as the activity result)
        if (intent.action == android.content.Intent.ACTION_VIEW && dev.nextnative.app.NNSystemSignIn.newIntent(intent.data)) return
        // a deep link to the running app opens its route (NNNavigator.openDeepLink; iOS NNAppShell.open); before the first
        // screen (an activity the system made again after it ended the process gets the link here, after onCreate took
        // the task's first intent's route) it opens once the screen is on the stack (NNAppLinks' pending route)
        // (a link of the app's domains it does not open, `links.exclude`: the browser)
        if (intent.action == android.content.Intent.ACTION_VIEW) intent.data?.let {
            if (!dev.nextnative.modules.NNAppLinks.open(it.toString()) && dev.nextnative.app.NNUniversalLinks.covers(it.toString())) dev.nextnative.app.NNUniversalLinks.openOutside(this, it.toString())
        }
    }

    /** The system wants memory back: the pages kept for forward go (Next's back/forward cache, NNNavigator). */
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        // (not UI_HIDDEN: the app only went to the background; API 34+ sends that and BACKGROUND only)
        if (level >= android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW && level != android.content.ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) NNNavigator.dropKeptPages()
    }

    override fun onDestroy() {
        // Android can preserve the window across recreation. A still-unmounted host must stop
        // vetoing that window's draws before the next activity takes over.
        firstDraw?.let { host?.viewTreeObserver?.removeOnPreDrawListener(it) }
        firstDraw = null
        if (ref?.get() === this) ref = null
        dev.nextnative.js.NNWebDialog.activityDestroyed(this) // JS waiting for an answer gets "dismissed"
        // what process-lived objects hold of this activity goes (stability-native droid-b: each kept it, its window's
        // views and its document alive after Back, a relaunch in the process found 2 activities alive)
        screen?.takeIf { it.onMounted === onMounted }?.onMounted = null
        NNSplash.activityDestroyed(this)
        dev.nextnative.app.NNResize.activityDestroyed(this)
        dev.nextnative.web.NNWebIslands.activityDestroyed(this)
        dev.nextnative.js.NNWebBridge.activityDestroyed(this) // a share sheet it was under settles as dismissed
        dev.nextnative.app.NNDisplayFeatures.stop(this) // (a late onDestroy: not the next activity's folds)
        dev.nextnative.app.NNToastLayer.uninstall(this)
        // the screens go with the activity (their views are in its window; kept, they held it and nothing showed them
        // again: the next activity waited on a mount that never came, the system splash stayed): made again by the system
        // (a configuration it does not take in place, `Don't keep activities`) it opens the top page's route, after a
        // finish (Back at the root) the initial route, both as new documents
        if (NNNavigator.activity === this) {
            val top = NNNavigator.closeForRelaunch()
            if (isChangingConfigurations || !isFinishing) relaunchRoute = top else reopen = true
        }
        NNNavigator.detach(this)
        super.onDestroy()
    }

    private fun isDark(): Boolean =
        (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

    /** The window's size minus the system bars and cutout, before the first layout (WindowMetrics, API 30+). */
    private fun measureViewport(): NNViewport {
        val dark = isDark()
        if (Build.VERSION.SDK_INT >= 30) {
            val m = windowManager.currentWindowMetrics
            val i = m.windowInsets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            return NNViewport(m.bounds.width() - i.left - i.right, m.bounds.height() - i.top - i.bottom, i.top, i.bottom, i.left, i.right, dark)
        }
        val dm = resources.displayMetrics
        val status = resources.getIdentifier("status_bar_height", "dimen", "android").let { if (it > 0) resources.getDimensionPixelSize(it) else 0 }
        val nav = resources.getIdentifier("navigation_bar_height", "dimen", "android").let { if (it > 0) resources.getDimensionPixelSize(it) else 0 }
        return NNViewport(dm.widthPixels, dm.heightPixels - status - nav, status, nav, 0, 0, dark)
    }

    private fun applyBarAppearance(dark: Boolean) {
        if (NNNavigator.activity === this) return NNNavigator.applyBarAppearance() // the top screen's theme-color strip
        NNSystemBars.icons(window, dark, dark)
    }
}
